#include "projection_postprocess.hpp"

#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRepTools.hxx>
#include <BRepTools_WireExplorer.hxx>
#include <BRep_Tool.hxx>
#include <Bnd_Box.hxx>
#include <GeomAbs_SurfaceType.hxx>
#include <Poly_Triangulation.hxx>
#include <Standard_Failure.hxx>
#include <TopAbs_ShapeEnum.hxx>
#include <TopExp_Explorer.hxx>
#include <TopLoc_Location.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Wire.hxx>
#include <gp_Cone.hxx>
#include <gp_Cylinder.hxx>
#include <gp_Pnt.hxx>
#include <gp_Sphere.hxx>
#include <gp_Torus.hxx>

#include <tbb/blocked_range.h>
#include <tbb/parallel_for.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstring>
#include <fstream>
#include <limits>
#include <map>
#include <memory>
#include <unordered_map>
#include <utility>
#ifdef _WIN32
#include <windows.h>
#else
#include <unistd.h>
#endif

namespace drawtool::detail {
namespace {

using Vec3 = std::array<double, 3>;

std::filesystem::path makeUniqueTempPath(const std::filesystem::path& target) {
  static std::atomic<uint64_t> seq{0};
  const uint64_t id = ++seq;
#ifdef _WIN32
  const unsigned long pid = static_cast<unsigned long>(GetCurrentProcessId());
#else
  const unsigned long pid = static_cast<unsigned long>(::getpid());
#endif
  return target.string() + "." + std::to_string(pid) + "." + std::to_string(id) + ".tmp";
}

inline double dot3(const Vec3& a, const Vec3& b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

inline Vec3 cross3(const Vec3& a, const Vec3& b) {
  return {
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
  };
}

inline Vec3 sub3(const Vec3& a, const Vec3& b) {
  return {a[0] - b[0], a[1] - b[1], a[2] - b[2]};
}

inline Vec3 add3(const Vec3& a, const Vec3& b) {
  return {a[0] + b[0], a[1] + b[1], a[2] + b[2]};
}

inline Vec3 scale3(const Vec3& a, double s) {
  return {a[0] * s, a[1] * s, a[2] * s};
}

inline double norm3(const Vec3& a) {
  return std::sqrt(dot3(a, a));
}

inline Vec3 normalize3(const Vec3& a, const Vec3& fallback) {
  const double len = norm3(a);
  if (len < 1e-12) return fallback;
  return scale3(a, 1.0 / len);
}

inline Vec3 transformPoint(const double m[16], double x, double y, double z) {
  return {
      m[0] * x + m[1] * y + m[2] * z + m[3],
      m[4] * x + m[5] * y + m[6] * z + m[7],
      m[8] * x + m[9] * y + m[10] * z + m[11],
  };
}

struct DedupSegKey {
  int64_t x0, y0, x1, y1;
  uint32_t style_low;

  bool operator==(const DedupSegKey& o) const noexcept {
    return x0 == o.x0 && y0 == o.y0 && x1 == o.x1 && y1 == o.y1 &&
           style_low == o.style_low;
  }
};

struct DedupSegKeyHash {
  size_t operator()(const DedupSegKey& k) const noexcept {
    auto mix = [](uint64_t v) -> uint64_t {
      v ^= v >> 30u;
      v *= 0xbf58476d1ce4e5b9ULL;
      v ^= v >> 27u;
      v *= 0x94d049bb133111ebULL;
      v ^= v >> 31u;
      return v;
    };
    uint64_t h = mix(static_cast<uint64_t>(k.x0));
    h ^= mix(static_cast<uint64_t>(k.y0) + 0x9e3779b97f4a7c15ULL);
    h ^= mix(static_cast<uint64_t>(k.x1) + 0x517cc1b727220a95ULL);
    h ^= mix(static_cast<uint64_t>(k.y1) + 0x2545f4914f6cdd1dULL);
    h ^= mix(static_cast<uint64_t>(k.style_low) + 0x6a09e667f3bcc908ULL);
    return static_cast<size_t>(h);
  }
};

inline DedupSegKey makeDedupKey(const format::Segment2DRecord& s) {
  int64_t qx0 = static_cast<int64_t>(std::llround(s.x0 * 20.0));
  int64_t qy0 = static_cast<int64_t>(std::llround(s.y0 * 20.0));
  int64_t qx1 = static_cast<int64_t>(std::llround(s.x1 * 20.0));
  int64_t qy1 = static_cast<int64_t>(std::llround(s.y1 * 20.0));
  if (qx1 < qx0 || (qx1 == qx0 && qy1 < qy0)) {
    std::swap(qx0, qx1);
    std::swap(qy0, qy1);
  }
  return {qx0, qy0, qx1, qy1, s.style_flags & 0x7u};
}

struct QPoint2 {
  int64_t x, y;
  bool operator==(const QPoint2& o) const noexcept { return x == o.x && y == o.y; }
};

struct QPoint2Hash {
  size_t operator()(const QPoint2& p) const noexcept {
    uint64_t h = static_cast<uint64_t>(p.x) * 0x9e3779b97f4a7c15ULL;
    h ^= static_cast<uint64_t>(p.y) + 0x517cc1b727220a95ULL + (h << 6u) + (h >> 2u);
    return static_cast<size_t>(h);
  }
};

struct RawCutSeg2D {
  std::array<double, 2> a;
  std::array<double, 2> b;
};

template <typename NodeContainer>
std::unordered_set<uint32_t> propagateHidden(
    const NodeContainer& nodes,
    const std::vector<uint32_t>& explicit_hidden) {
  std::unordered_set<uint32_t> hidden;
  if (explicit_hidden.empty()) return hidden;

  std::unordered_map<uint32_t, std::vector<uint32_t>> children;
  children.reserve(nodes.size());
  for (const auto& n : nodes) {
    if (n.parent_id != format::kInvalidNodeId) {
      children[n.parent_id].push_back(n.node_id);
    }
  }

  std::vector<uint32_t> stack;
  stack.reserve(explicit_hidden.size());
  for (uint32_t id : explicit_hidden) {
    if (hidden.insert(id).second) {
      stack.push_back(id);
    }
  }

  while (!stack.empty()) {
    const uint32_t cur = stack.back();
    stack.pop_back();
    if (auto it = children.find(cur); it != children.end()) {
      for (uint32_t child_id : it->second) {
        if (hidden.insert(child_id).second) {
          stack.push_back(child_id);
        }
      }
    }
  }
  return hidden;
}

bool clipSegmentAgainstHalfSpace(Vec3& a,
                                  Vec3& b,
                                  const Vec3& origin,
                                  const Vec3& normal,
                                  double min_dist,
                                  bool has_max,
                                  double max_dist) {
  const double da = dot3(sub3(a, origin), normal);
  const double db = dot3(sub3(b, origin), normal);
  const double dd = db - da;

  double t0 = 0.0;
  double t1 = 1.0;

  auto clipMin = [&](double d0, double d_delta, double bound) -> bool {
    if (std::abs(d_delta) < 1e-12) {
      return d0 >= bound - 1e-9;
    }
    const double t = (bound - d0) / d_delta;
    if (d_delta > 0.0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };

  auto clipMax = [&](double d0, double d_delta, double bound) -> bool {
    if (std::abs(d_delta) < 1e-12) {
      return d0 <= bound + 1e-9;
    }
    const double t = (bound - d0) / d_delta;
    if (d_delta > 0.0) {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    } else {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    }
    return true;
  };

  if (!clipMin(da, dd, min_dist)) return false;
  if (has_max && !clipMax(da, dd, max_dist)) return false;
  if (t1 < t0 - 1e-9) return false;

  const Vec3 orig_a = a;
  const Vec3 orig_b = b;
  const Vec3 delta = sub3(orig_b, orig_a);
  a = add3(orig_a, scale3(delta, t0));
  b = add3(orig_a, scale3(delta, t1));
  return true;
}

bool clip2DSegmentU(std::array<double, 2>& a,
                    std::array<double, 2>& b,
                    double u_min,
                    double u_max) {
  const double du = b[0] - a[0];
  double t0 = 0.0;
  double t1 = 1.0;
  if (std::abs(du) < 1e-12) {
    return a[0] >= u_min - 1e-6 && a[0] <= u_max + 1e-6;
  }
  double ta = (u_min - a[0]) / du;
  double tb = (u_max - a[0]) / du;
  if (ta > tb) std::swap(ta, tb);
  t0 = std::max(t0, ta);
  t1 = std::min(t1, tb);
  if (t1 <= t0 + 1e-9) return false;

  const auto oa = a;
  const auto ob = b;
  a = {oa[0] + t0 * (ob[0] - oa[0]), oa[1] + t0 * (ob[1] - oa[1])};
  b = {oa[0] + t1 * (ob[0] - oa[0]), oa[1] + t1 * (ob[1] - oa[1])};
  return true;
}

bool intersectTriangleWithPlane(const Vec3& v0,
                                const Vec3& v1,
                                const Vec3& v2,
                                const Vec3& origin,
                                const Vec3& normal,
                                Vec3& out_p0,
                                Vec3& out_p1) {
  constexpr double kEps = 1e-7;
  const double d[3] = {
      dot3(sub3(v0, origin), normal),
      dot3(sub3(v1, origin), normal),
      dot3(sub3(v2, origin), normal),
  };
  const Vec3 pts[3] = {v0, v1, v2};

  // Reject triangles fully on one side or strictly coplanar
  int pos = 0;
  int neg = 0;
  for (double val : d) {
    if (val > kEps) ++pos;
    else if (val < -kEps) ++neg;
  }
  if (pos == 0 || neg == 0) return false;

  Vec3 hits[4]{};
  int hit_count = 0;
  auto pushUnique = [&](const Vec3& p) {
    for (int i = 0; i < hit_count; ++i) {
      if (norm3(sub3(p, hits[i])) < 1e-5) return;
    }
    if (hit_count < 4) hits[hit_count++] = p;
  };

  const int edges[3][2] = {{0, 1}, {1, 2}, {2, 0}};
  for (const auto& e : edges) {
    const double da = d[e[0]];
    const double db = d[e[1]];
    if (std::abs(da) <= kEps) {
      pushUnique(pts[e[0]]);
    }
    if (std::abs(db) <= kEps) {
      pushUnique(pts[e[1]]);
    }
    if ((da > kEps && db < -kEps) || (da < -kEps && db > kEps)) {
      const double t = da / (da - db);
      pushUnique(add3(pts[e[0]], scale3(sub3(pts[e[1]], pts[e[0]]), t)));
    }
  }

  if (hit_count < 2) return false;
  out_p0 = hits[0];
  out_p1 = hits[1];
  return norm3(sub3(out_p1, out_p0)) > 1e-4;
}

double computePolygonArea(const std::vector<std::array<double, 2>>& pts) {
  if (pts.size() < 3) return 0.0;
  double sum = 0.0;
  for (size_t i = 0; i < pts.size(); ++i) {
    const auto& a = pts[i];
    const auto& b = pts[(i + 1) % pts.size()];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return 0.5 * sum;
}

std::vector<CutSectionLoop> stitchCutLoops(
    const std::map<std::pair<uint32_t, uint32_t>, std::vector<RawCutSeg2D>>& grouped) {
  std::vector<CutSectionLoop> loops;

  auto quantize = [](const std::array<double, 2>& p) -> QPoint2 {
    return {
        static_cast<int64_t>(std::llround(p[0] * 20.0)),
        static_cast<int64_t>(std::llround(p[1] * 20.0)),
    };
  };
  auto quantizeTol = [](const std::array<double, 2>& p) -> QPoint2 {
    constexpr double kInvCell = 1.0 / 0.15;
    return {
        static_cast<int64_t>(std::llround(p[0] * kInvCell)),
        static_cast<int64_t>(std::llround(p[1] * kInvCell)),
    };
  };
  auto dist2 = [](const std::array<double, 2>& a, const std::array<double, 2>& b) -> double {
    const double dx = a[0] - b[0];
    const double dy = a[1] - b[1];
    return dx * dx + dy * dy;
  };
  auto emitLoop = [&](uint32_t node_id, uint32_t rgba,
                      const std::vector<std::array<double, 2>>& poly) {
    if (poly.size() < 3) return;
    // Remove near-colinear consecutive vertices (< 0.05 mm perpendicular deviation)
    std::vector<std::array<double, 2>> simplified;
    simplified.reserve(poly.size());
    const size_t n = poly.size();
    for (size_t i = 0; i < n; ++i) {
      const auto& prev = poly[(i + n - 1) % n];
      const auto& cur = poly[i];
      const auto& next = poly[(i + 1) % n];
      const double vx = next[0] - prev[0];
      const double vy = next[1] - prev[1];
      const double vlen = std::hypot(vx, vy);
      if (vlen > 1e-6) {
        const double perp =
            std::abs((cur[0] - prev[0]) * vy - (cur[1] - prev[1]) * vx) / vlen;
        if (perp < 0.05) continue;
      }
      simplified.push_back(cur);
    }
    const auto& final_poly = simplified.size() >= 3 ? simplified : poly;
    if (std::abs(computePolygonArea(final_poly)) > 1e-2) {
      CutSectionLoop loop;
      loop.node_id = node_id;
      loop.rgba = rgba;
      loop.points = final_poly;
      loops.push_back(std::move(loop));
    }
  };

  for (const auto& [key, raw_segs] : grouped) {
    const uint32_t node_id = key.first;
    const uint32_t rgba = key.second;

    // Deduplicate undirected quantized segments
    std::vector<RawCutSeg2D> segs;
    std::unordered_set<DedupSegKey, DedupSegKeyHash> seen;
    segs.reserve(raw_segs.size());
    for (const auto& s : raw_segs) {
      QPoint2 qa = quantize(s.a);
      QPoint2 qb = quantize(s.b);
      if (qa == qb) continue;
      if (qb.x < qa.x || (qb.x == qa.x && qb.y < qa.y)) std::swap(qa, qb);
      DedupSegKey sk{qa.x, qa.y, qb.x, qb.y, 0};
      if (seen.insert(sk).second) {
        segs.push_back(s);
      }
    }
    if (segs.size() < 3) continue;

    std::unordered_map<QPoint2, std::vector<size_t>, QPoint2Hash> adj;
    adj.reserve(segs.size() * 2);
    for (size_t i = 0; i < segs.size(); ++i) {
      adj[quantize(segs[i].a)].push_back(i);
      adj[quantize(segs[i].b)].push_back(i);
    }

    std::vector<std::vector<std::array<double, 2>>> open_chains;
    std::vector<uint8_t> used(segs.size(), 0);
    for (size_t start_idx = 0; start_idx < segs.size(); ++start_idx) {
      if (used[start_idx]) continue;
      used[start_idx] = 1;

      const QPoint2 start_q = quantize(segs[start_idx].a);
      QPoint2 cur_q = quantize(segs[start_idx].b);

      std::vector<std::array<double, 2>> poly;
      poly.push_back(segs[start_idx].a);
      poly.push_back(segs[start_idx].b);

      bool closed = false;
      for (size_t step = 0; step < segs.size() + 2; ++step) {
        if (cur_q == start_q) {
          closed = true;
          break;
        }
        auto it = adj.find(cur_q);
        if (it == adj.end()) break;

        size_t next_idx = segs.size();
        for (size_t cand : it->second) {
          if (!used[cand]) {
            next_idx = cand;
            break;
          }
        }
        if (next_idx == segs.size()) break;

        used[next_idx] = 1;
        const QPoint2 qa = quantize(segs[next_idx].a);
        const QPoint2 qb = quantize(segs[next_idx].b);
        if (qa == cur_q) {
          cur_q = qb;
          if (!(cur_q == start_q)) {
            poly.push_back(segs[next_idx].b);
          }
        } else {
          cur_q = qa;
          if (!(cur_q == start_q)) {
            poly.push_back(segs[next_idx].a);
          }
        }
      }

      if (closed && poly.size() >= 3) {
        emitLoop(node_id, rgba, poly);
      } else if (poly.size() >= 2) {
        open_chains.push_back(std::move(poly));
      }
    }

    // 0.15 mm spatial-tolerance fallback stitching for fragmented open chains
    if (!open_chains.empty()) {
      constexpr double kJoinTol2 = 0.15 * 0.15;
      constexpr double kCloseTol2 = 0.25 * 0.25;
      std::unordered_map<QPoint2, std::vector<std::pair<size_t, uint8_t>>, QPoint2Hash> end_grid;
      end_grid.reserve(open_chains.size() * 2);
      for (size_t ci = 0; ci < open_chains.size(); ++ci) {
        end_grid[quantizeTol(open_chains[ci].front())].push_back({ci, 0});
        end_grid[quantizeTol(open_chains[ci].back())].push_back({ci, 1});
      }

      std::vector<uint8_t> chain_used(open_chains.size(), 0);
      for (size_t ci = 0; ci < open_chains.size(); ++ci) {
        if (chain_used[ci]) continue;
        chain_used[ci] = 1;
        std::vector<std::array<double, 2>> merged = std::move(open_chains[ci]);
        bool merged_closed = false;

        while (true) {
          if (merged.size() >= 3 && dist2(merged.front(), merged.back()) <= kJoinTol2) {
            merged_closed = true;
            break;
          }
          const auto& tail = merged.back();
          const QPoint2 tq = quantizeTol(tail);
          double best_d2 = kJoinTol2 + 1e-12;
          size_t best_ci = open_chains.size();
          uint8_t best_end = 0;

          for (int64_t dy = -1; dy <= 1; ++dy) {
            for (int64_t dx = -1; dx <= 1; ++dx) {
              auto it = end_grid.find({tq.x + dx, tq.y + dy});
              if (it == end_grid.end()) continue;
              for (const auto& [cand_ci, cand_end] : it->second) {
                if (chain_used[cand_ci]) continue;
                const auto& cand = open_chains[cand_ci];
                const auto& ep = cand_end == 0 ? cand.front() : cand.back();
                const double d2 = dist2(tail, ep);
                if (d2 <= kJoinTol2 && d2 < best_d2) {
                  best_d2 = d2;
                  best_ci = cand_ci;
                  best_end = cand_end;
                }
              }
            }
          }

          if (best_ci == open_chains.size()) break;
          chain_used[best_ci] = 1;
          auto& next_chain = open_chains[best_ci];
          if (best_end == 0) {
            const size_t start_k = dist2(merged.back(), next_chain.front()) < 1e-6 ? 1 : 0;
            for (size_t k = start_k; k < next_chain.size(); ++k) {
              merged.push_back(next_chain[k]);
            }
          } else {
            const size_t start_off = dist2(merged.back(), next_chain.back()) < 1e-6 ? 1 : 0;
            for (size_t k = start_off; k < next_chain.size(); ++k) {
              merged.push_back(next_chain[next_chain.size() - 1 - k]);
            }
          }
        }

        if (merged.size() < 3) continue;
        const double end_dx = std::abs(merged.front()[0] - merged.back()[0]);
        const double end_dy = std::abs(merged.front()[1] - merged.back()[1]);
        const bool close_gap = dist2(merged.front(), merged.back()) <= kCloseTol2;
        const bool clip_boundary = (end_dx < 0.25 || end_dy < 0.25) &&
                                   std::abs(computePolygonArea(merged)) > 1e-2;
        if (merged_closed || close_gap || clip_boundary) {
          emitLoop(node_id, rgba, merged);
        }
      }
    }
  }
  return loops;
}

}  // namespace

void extractFaceFallbackTriangles(const TopoDS_Face& face,
                                  std::vector<std::array<gp_Pnt, 3>>& out_tris) {
  out_tris.clear();
  try {
    const TopoDS_Wire outer = BRepTools::OuterWire(face);
    if (outer.IsNull()) return;

    std::vector<gp_Pnt> ring;
    auto pushUniquePt = [&](const gp_Pnt& p) {
      if (ring.empty() || ring.back().Distance(p) > 1e-3) {
        ring.push_back(p);
      }
    };

    for (BRepTools_WireExplorer wexp(outer, face); wexp.More(); wexp.Next()) {
      const TopoDS_Edge edge = wexp.Current();
      if (BRep_Tool::Degenerated(edge)) continue;
      try {
        BRepAdaptor_Curve curve(edge);
        const double u0 = curve.FirstParameter();
        const double u1 = curve.LastParameter();
        if (!std::isfinite(u0) || !std::isfinite(u1)) continue;
        const bool reversed = (edge.Orientation() == TopAbs_REVERSED);
        const double a = reversed ? u1 : u0;
        const double b = reversed ? u0 : u1;
        const int steps = (curve.GetType() == GeomAbs_Line) ? 1 : 8;
        for (int s = 0; s < steps; ++s) {
          const double t = static_cast<double>(s) / static_cast<double>(steps);
          pushUniquePt(curve.Value(a + t * (b - a)));
        }
      } catch (const Standard_Failure&) {
        continue;
      }
    }

    if (ring.size() >= 2 && ring.front().Distance(ring.back()) <= 1e-3) {
      ring.pop_back();
    }
    if (ring.size() < 3) return;

    if (ring.size() <= 4) {
      for (size_t i = 1; i + 1 < ring.size(); ++i) {
        out_tris.push_back({ring[0], ring[i], ring[i + 1]});
      }
      return;
    }

    double cx = 0.0, cy = 0.0, cz = 0.0;
    for (const auto& p : ring) {
      cx += p.X();
      cy += p.Y();
      cz += p.Z();
    }
    const double inv_n = 1.0 / static_cast<double>(ring.size());
    const gp_Pnt centroid(cx * inv_n, cy * inv_n, cz * inv_n);
    out_tris.reserve(ring.size());
    for (size_t i = 0; i < ring.size(); ++i) {
      out_tris.push_back({centroid, ring[i], ring[(i + 1) % ring.size()]});
    }
  } catch (const Standard_Failure&) {
    out_tris.clear();
  }
}

Mat3Basis orthonormalizeMatrixRows(const std::array<double, 16>& m) {
  Vec3 u = normalize3({m[0], m[1], m[2]}, {1.0, 0.0, 0.0});
  Vec3 v_raw{m[4], m[5], m[6]};
  v_raw = sub3(v_raw, scale3(u, dot3(v_raw, u)));
  Vec3 v_fallback{0.0, 1.0, 0.0};
  if (std::abs(dot3(u, v_fallback)) > 0.9) {
    v_fallback = {0.0, 0.0, 1.0};
  }
  v_fallback = normalize3(sub3(v_fallback, scale3(u, dot3(v_fallback, u))), {0.0, 1.0, 0.0});
  Vec3 v = normalize3(v_raw, v_fallback);
  Vec3 w = normalize3(cross3(u, v), {0.0, 0.0, 1.0});
  v = normalize3(cross3(w, u), v);
  return {u, v, w};
}

bool makeInstanceTrsf(const std::array<double, 16>& m, gp_Trsf& out_trsf) {
  const double det =
      m[0] * (m[5] * m[10] - m[6] * m[9]) -
      m[1] * (m[4] * m[10] - m[6] * m[8]) +
      m[2] * (m[4] * m[9] - m[5] * m[8]);
  try {
    out_trsf.SetValues(
        m[0], m[1], m[2], m[3],
        m[4], m[5], m[6], m[7],
        m[8], m[9], m[10], m[11]);
    return true;
  } catch (const Standard_Failure&) {
    try {
      const Mat3Basis b = orthonormalizeMatrixRows(m);
      const double w_sign = (det < 0.0) ? -1.0 : 1.0;
      out_trsf.SetValues(
          b.u[0], b.u[1], b.u[2], m[3],
          b.v[0], b.v[1], b.v[2], m[7],
          b.w[0] * w_sign, b.w[1] * w_sign, b.w[2] * w_sign, m[11]);
      return true;
    } catch (const Standard_Failure&) {
      return false;
    }
  }
}

bool makeLocatedOrTransformedShape(const TopoDS_Shape& proto_shape,
                                   const std::array<double, 16>& m,
                                   TopoDS_Shape& out_shape) {
  out_shape.Nullify();
  if (proto_shape.IsNull()) return false;
  const double det =
      m[0] * (m[5] * m[10] - m[6] * m[9]) -
      m[1] * (m[4] * m[10] - m[6] * m[8]) +
      m[2] * (m[4] * m[9] - m[5] * m[8]);
  gp_Trsf trsf;
  if (!makeInstanceTrsf(m, trsf)) return false;

  if (det >= 0.0 && !trsf.IsNegative()) {
    try {
      out_shape = proto_shape.Located(TopLoc_Location(trsf));
      if (!out_shape.IsNull()) return true;
    } catch (const Standard_Failure&) {
      out_shape.Nullify();
    }
  }

  try {
    BRepBuilderAPI_Transform xform(proto_shape, trsf, Standard_True);
    if (xform.IsDone()) {
      out_shape = xform.Shape();
      return !out_shape.IsNull();
    }
  } catch (const Standard_Failure&) {
    out_shape.Nullify();
  }
  return false;
}

bool shapeHasCurvedFaces(const TopoDS_Shape& shape) {
  if (shape.IsNull()) return false;
  try {
    for (TopExp_Explorer exp(shape, TopAbs_FACE); exp.More(); exp.Next()) {
      try {
        BRepAdaptor_Surface surf(TopoDS::Face(exp.Current()), Standard_False);
        if (surf.GetType() != GeomAbs_Plane) return true;
      } catch (const Standard_Failure&) {
        continue;
      }
    }
  } catch (const Standard_Failure&) {
    return false;
  }
  return false;
}

std::unordered_set<uint32_t> buildHiddenNodeSet(
    const CachedScene& scene,
    const std::vector<uint32_t>& explicit_hidden) {
  return propagateHidden(scene.nodes, explicit_hidden);
}

std::unordered_set<uint32_t> buildHiddenNodeSet(
    const XcafScene& scene,
    const std::vector<uint32_t>& explicit_hidden) {
  return propagateHidden(scene.nodes, explicit_hidden);
}

namespace {

void ensurePrototypeMeshedImpl(const TopoDS_Shape& shape,
                               const BBox3D* local_bbox,
                               double lin_def,
                               double ang_def,
                               bool large_assembly,
                               bool* out_has_curved,
                               bool* out_curved_scanned,
                               double* out_eff_lin) {
  if (out_curved_scanned != nullptr) *out_curved_scanned = false;
  if (shape.IsNull()) return;
  bool needs_mesh = false;
  try {
    for (TopExp_Explorer exp(shape, TopAbs_FACE); exp.More(); exp.Next()) {
      const TopoDS_Face face = TopoDS::Face(exp.Current());
      TopLoc_Location loc;
      auto tri = BRep_Tool::Triangulation(face, loc);
      if (tri.IsNull() || tri->NbTriangles() == 0) {
        needs_mesh = true;
        break;
      }
    }
  } catch (const Standard_Failure&) {
    return;
  }
  if (!needs_mesh) {
    if (out_eff_lin != nullptr) *out_eff_lin = std::max(0.0, lin_def);
    return;
  }

  bool has_curved = false;
  bool has_organic = false;
  double min_curved_radius = std::numeric_limits<double>::infinity();
  constexpr double kTwoPi = 6.28318530717958647692;
  bool scanned_all_faces = true;

  try {
    for (TopExp_Explorer exp(shape, TopAbs_FACE); exp.More(); exp.Next()) {
      const TopoDS_Face face = TopoDS::Face(exp.Current());
      try {
        BRepAdaptor_Surface surf(face, Standard_False);
        const GeomAbs_SurfaceType stype = surf.GetType();
        if (stype == GeomAbs_Plane) continue;
        has_curved = true;
        if (stype == GeomAbs_Cylinder) {
          const double r = surf.Cylinder().Radius();
          if (std::isfinite(r) && r > 1e-3) min_curved_radius = std::min(min_curved_radius, r);
        } else if (stype == GeomAbs_Torus) {
          const double r = surf.Torus().MinorRadius();
          if (std::isfinite(r) && r > 1e-3) min_curved_radius = std::min(min_curved_radius, r);
        } else if (stype == GeomAbs_Sphere) {
          const double r = surf.Sphere().Radius();
          if (std::isfinite(r) && r > 1e-3) min_curved_radius = std::min(min_curved_radius, r);
        } else if (stype == GeomAbs_Cone) {
          const double r = std::max(surf.Cone().RefRadius(), 0.5);
          if (std::isfinite(r) && r > 1e-3) min_curved_radius = std::min(min_curved_radius, r);
        } else {
          has_organic = true;
          const double u0 = surf.FirstUParameter();
          const double u1 = surf.LastUParameter();
          const double v0 = surf.FirstVParameter();
          const double v1 = surf.LastVParameter();
          if (std::isfinite(u0) && std::isfinite(u1) && std::isfinite(v0) && std::isfinite(v1) &&
              u1 > u0 + 1e-9 && v1 > v0 + 1e-9 &&
              (u1 - u0) < 1e6 && (v1 - v0) < 1e6) {
            const double um = 0.5 * (u0 + u1);
            const double vm = 0.5 * (v0 + v1);
            double u_len = 0.0;
            double v_len = 0.0;
            gp_Pnt prev_u = surf.Value(u0, vm);
            gp_Pnt prev_v = surf.Value(um, v0);
            for (int k = 1; k <= 4; ++k) {
              const double frac = static_cast<double>(k) * 0.25;
              const gp_Pnt pu = surf.Value(u0 + frac * (u1 - u0), vm);
              const gp_Pnt pv = surf.Value(um, v0 + frac * (v1 - v0));
              u_len += prev_u.Distance(pu);
              v_len += prev_v.Distance(pv);
              prev_u = pu;
              prev_v = pv;
            }
            const double min_span = std::min(u_len, v_len);
            if (std::isfinite(min_span) && min_span > 1e-3) {
              min_curved_radius = std::min(min_curved_radius, min_span / kTwoPi);
            }
          }
        }
      } catch (const Standard_Failure&) {
        scanned_all_faces = false;
        continue;
      }
    }
  } catch (const Standard_Failure&) {
    scanned_all_faces = false;
  }

  if (scanned_all_faces) {
    if (out_has_curved != nullptr) *out_has_curved = has_curved;
    if (out_curved_scanned != nullptr) *out_curved_scanned = true;
  }

  double eff_lin = lin_def;
  if (eff_lin <= 0.0) {
    double diag = 500.0;
    if (local_bbox != nullptr && local_bbox->valid) {
      const double sx = local_bbox->max[0] - local_bbox->min[0];
      const double sy = local_bbox->max[1] - local_bbox->min[1];
      const double sz = local_bbox->max[2] - local_bbox->min[2];
      const double d = std::sqrt(sx * sx + sy * sy + sz * sz);
      if (std::isfinite(d) && d > 1e-3) diag = d;
    } else {
      try {
        Bnd_Box box;
        BRepBndLib::Add(shape, box, Standard_False);
        if (!box.IsVoid()) {
          Standard_Real xmin, ymin, zmin, xmax, ymax, zmax;
          box.Get(xmin, ymin, zmin, xmax, ymax, zmax);
          const double d = std::sqrt((xmax - xmin) * (xmax - xmin) +
                                     (ymax - ymin) * (ymax - ymin) +
                                     (zmax - zmin) * (zmax - zmin));
          if (d > 1e-3) diag = d;
        }
      } catch (const Standard_Failure&) {
        // Fallback to default diag
      }
    }
    const double diag_lin = large_assembly ? std::clamp(diag * 0.006, 0.35, 30.0)
                                           : std::clamp(diag * 0.004, 0.25, 25.0);
    if (has_curved) {
      if (std::isfinite(min_curved_radius) && min_curved_radius > 1e-3) {
        const double r_lin = large_assembly
                                 ? std::clamp(min_curved_radius * 0.06, 0.25, 2.5)
                                 : std::clamp(min_curved_radius * 0.05, 0.15, 2.5);
        eff_lin = std::min(diag_lin, r_lin);
      } else {
        eff_lin = std::min(diag_lin, large_assembly ? 2.0 : 1.0);
      }
    } else {
      eff_lin = diag_lin;
    }
  }

  eff_lin = std::max(0.05, eff_lin);
  if (out_eff_lin != nullptr) *out_eff_lin = eff_lin;

  double default_ang = large_assembly ? 0.48 : 0.35;
  if (has_organic) {
    default_ang = large_assembly ? 0.25 : 0.20;
  } else if (has_curved) {
    default_ang = large_assembly ? 0.30 : 0.24;
  }
  const double eff_ang = std::max(0.1, ang_def > 0.0 ? ang_def : default_ang);

  try {
    BRepMesh_IncrementalMesh mesher(shape, eff_lin,
                                    Standard_False, eff_ang,
                                    Standard_True);
    (void)mesher;
  } catch (const Standard_Failure&) {
    // Fall through to per-face fallback meshing
  }

  // Per-face retry pass for STEP structural profiles/slivers skipped by whole-shape meshing
  try {
    for (TopExp_Explorer exp(shape, TopAbs_FACE); exp.More(); exp.Next()) {
      const TopoDS_Face face = TopoDS::Face(exp.Current());
      TopLoc_Location loc;
      auto tri = BRep_Tool::Triangulation(face, loc);
      if (!tri.IsNull() && tri->NbTriangles() > 0) continue;

      try {
        BRepMesh_IncrementalMesh retry1(face, std::max(0.1, eff_lin),
                                        Standard_True, 0.6, Standard_False);
        (void)retry1;
      } catch (const Standard_Failure&) {
        // Proceed to coarser retry
      }
      tri = BRep_Tool::Triangulation(face, loc);
      if (!tri.IsNull() && tri->NbTriangles() > 0) continue;

      try {
        BRepMesh_IncrementalMesh retry2(face, std::max(1.0, eff_lin * 4.0),
                                        Standard_False, 0.85, Standard_False);
        (void)retry2;
      } catch (const Standard_Failure&) {
        // Wire-polygon fallback will handle this face during extraction
      }
    }
  } catch (const Standard_Failure&) {
    // Leave whatever faces succeeded meshed intact
  }
}

}  // namespace

void ensurePrototypeMeshed(const TopoDS_Shape& shape,
                           double lin_def,
                           double ang_def,
                           bool large_assembly) {
  ensurePrototypeMeshedImpl(shape, nullptr, lin_def, ang_def, large_assembly, nullptr, nullptr,
                            nullptr);
}

void ensurePrototypeMeshed(const ShapeProtoData& proto,
                           double lin_def,
                           double ang_def,
                           bool large_assembly) {
  if (proto.shape.IsNull()) return;
  if (proto.mesh_attempted &&
      (lin_def <= 0.0 || (proto.meshed_lin_defl > 0.0 && proto.meshed_lin_defl <= lin_def + 1e-9))) {
    return;
  }
  bool has_curved_val = proto.has_curved_faces;
  bool* has_curved_ptr = proto.curved_checked ? nullptr : &has_curved_val;
  bool curved_scanned = false;
  double eff_lin = 0.0;
  ensurePrototypeMeshedImpl(proto.shape, &proto.local_bbox, lin_def, ang_def, large_assembly,
                            has_curved_ptr, &curved_scanned, &eff_lin);
  if (has_curved_ptr != nullptr && !proto.curved_checked && curved_scanned) {
    proto.has_curved_faces = has_curved_val;
    proto.curved_checked = true;
  }
  proto.mesh_attempted = true;
  if (eff_lin > 0.0) {
    proto.meshed_lin_defl =
        proto.meshed_lin_defl > 0.0 ? std::min(proto.meshed_lin_defl, eff_lin) : eff_lin;
  }
}

void clipSegmentsDetailCircle(std::vector<format::Segment2DRecord>& segs,
                              const DetailClipParams& clip) {
  if (!clip.enabled || clip.radius_mm <= 1e-6) return;

  const double cx = clip.center_x_mm;
  const double cy = clip.center_y_mm;
  const double r2 = clip.radius_mm * clip.radius_mm;

  std::vector<format::Segment2DRecord> out;
  out.reserve(segs.size());
  for (const auto& s : segs) {
    const double dx = s.x1 - s.x0;
    const double dy = s.y1 - s.y0;
    const double fx = s.x0 - cx;
    const double fy = s.y0 - cy;
    const double a = dx * dx + dy * dy;
    if (a < 1e-12) continue;

    const double b = 2.0 * (fx * dx + fy * dy);
    const double c = fx * fx + fy * fy - r2;
    const double disc = b * b - 4.0 * a * c;
    if (disc < 0.0) continue;

    const double sqrt_d = std::sqrt(std::max(0.0, disc));
    const double t_enter = std::max(0.0, (-b - sqrt_d) / (2.0 * a));
    const double t_exit = std::min(1.0, (-b + sqrt_d) / (2.0 * a));
    if (t_exit <= t_enter + 1e-9) continue;

    format::Segment2DRecord clipped = s;
    clipped.x0 = s.x0 + t_enter * dx;
    clipped.y0 = s.y0 + t_enter * dy;
    clipped.x1 = s.x0 + t_exit * dx;
    clipped.y1 = s.y0 + t_exit * dy;
    const double ndx = clipped.x1 - clipped.x0;
    const double ndy = clipped.y1 - clipped.y0;
    if ((ndx * ndx + ndy * ndy) < 1e-6) continue;
    out.push_back(clipped);
  }
  segs = std::move(out);
}

void applyBreakViewCompression(std::vector<format::Segment2DRecord>& segs,
                               const BreakViewParams& brk) {
  if (brk.axis == BreakAxis::None || brk.intervals.empty()) return;

  std::vector<BreakInterval> intervals;
  intervals.reserve(brk.intervals.size());
  for (const auto& iv : brk.intervals) {
    if (std::isfinite(iv.start_mm) && std::isfinite(iv.end_mm) &&
        iv.end_mm > iv.start_mm + 1e-6) {
      intervals.push_back(iv);
    }
  }
  if (intervals.empty()) return;

  std::sort(intervals.begin(), intervals.end(),
            [](const BreakInterval& a, const BreakInterval& b) {
              return a.start_mm < b.start_mm;
            });

  std::vector<BreakInterval> merged;
  for (const auto& iv : intervals) {
    if (merged.empty() || iv.start_mm > merged.back().end_mm) {
      merged.push_back(iv);
    } else {
      merged.back().end_mm = std::max(merged.back().end_mm, iv.end_mm);
    }
  }

  const double gap = std::max(0.0, brk.gap_mm);
  const bool axis_x = (brk.axis == BreakAxis::X);

  auto shiftCoord = [&](double v, bool is_right_edge_of_break) -> double {
    double shift = 0.0;
    for (const auto& iv : merged) {
      if (v > iv.end_mm + 1e-9 ||
          (is_right_edge_of_break && std::abs(v - iv.end_mm) <= 1e-9)) {
        const double eff_gap = std::min(gap, iv.end_mm - iv.start_mm);
        shift += (iv.end_mm - iv.start_mm) - eff_gap;
      } else {
        break;
      }
    }
    return v - shift;
  };

  std::vector<format::Segment2DRecord> out;
  out.reserve(segs.size());

  for (const auto& s : segs) {
    double c0 = axis_x ? s.x0 : s.y0;
    double c1 = axis_x ? s.x1 : s.y1;
    double o0 = axis_x ? s.y0 : s.x0;
    double o1 = axis_x ? s.y1 : s.x1;

    if (c1 < c0) {
      std::swap(c0, c1);
      std::swap(o0, o1);
    }

    const double span = c1 - c0;
    if (span < 1e-9) {
      bool inside = false;
      for (const auto& iv : merged) {
        if (c0 > iv.start_mm + 1e-9 && c0 < iv.end_mm - 1e-9) {
          inside = true;
          break;
        }
      }
      if (!inside) {
        format::Segment2DRecord kept = s;
        const bool right_side = std::any_of(
            merged.begin(), merged.end(),
            [&](const BreakInterval& iv) { return std::abs(c0 - iv.end_mm) <= 1e-9; });
        const double sc = shiftCoord(c0, right_side);
        if (axis_x) {
          kept.x0 = kept.x1 = sc;
        } else {
          kept.y0 = kept.y1 = sc;
        }
        out.push_back(kept);
      }
      continue;
    }

    // Build surviving parameter sub-intervals outside all break intervals
    double cur = c0;
    bool cur_is_right = false;
    for (const auto& iv : merged) {
      if (iv.end_mm <= cur + 1e-9) {
        if (std::abs(cur - iv.end_mm) <= 1e-9) cur_is_right = true;
        continue;
      }
      if (iv.start_mm >= c1 - 1e-9) break;

      if (iv.start_mm > cur + 1e-9) {
        const double t0 = (cur - c0) / span;
        const double t1 = (iv.start_mm - c0) / span;
        format::Segment2DRecord piece = s;
        const double nc0 = shiftCoord(cur, cur_is_right);
        const double nc1 = shiftCoord(iv.start_mm, false);
        const double no0 = o0 + t0 * (o1 - o0);
        const double no1 = o0 + t1 * (o1 - o0);
        if (axis_x) {
          piece.x0 = nc0; piece.y0 = no0;
          piece.x1 = nc1; piece.y1 = no1;
        } else {
          piece.x0 = no0; piece.y0 = nc0;
          piece.x1 = no1; piece.y1 = nc1;
        }
        out.push_back(piece);
      }
      cur = iv.end_mm;
      cur_is_right = true;
    }

    if (cur < c1 - 1e-9) {
      const double t0 = (cur - c0) / span;
      format::Segment2DRecord piece = s;
      const double nc0 = shiftCoord(cur, cur_is_right);
      const double nc1 = shiftCoord(c1, false);
      const double no0 = o0 + t0 * (o1 - o0);
      if (axis_x) {
        piece.x0 = nc0; piece.y0 = no0;
        piece.x1 = nc1; piece.y1 = o1;
      } else {
        piece.x0 = no0; piece.y0 = nc0;
        piece.x1 = o1; piece.y1 = nc1;
      }
      out.push_back(piece);
    }
  }

  segs = std::move(out);
}

namespace {

struct SectionPlaneSeg {
  Vec3 origin;
  Vec3 tangent_u;
  Vec3 normal;
  Vec3 up_v;
  double length;
  double u_offset;
};

struct SectionBasis {
  bool upright_vertical = false;
  Vec3 sec_u{1.0, 0.0, 0.0};
  Vec3 sec_v{0.0, 1.0, 0.0};
  Vec3 sec_w{0.0, 0.0, 1.0};
};

void evalInstanceWorldCorners(const BBox3D& lb, const double m[16], Vec3 out[8]) {
  int k = 0;
  for (int ix = 0; ix < 2; ++ix) {
    const double x = ix ? lb.max[0] : lb.min[0];
    for (int iy = 0; iy < 2; ++iy) {
      const double y = iy ? lb.max[1] : lb.min[1];
      for (int iz = 0; iz < 2; ++iz) {
        const double z = iz ? lb.max[2] : lb.min[2];
        out[k++] = {
            m[0] * x + m[1] * y + m[2] * z + m[3],
            m[4] * x + m[5] * y + m[6] * z + m[7],
            m[8] * x + m[9] * y + m[10] * z + m[11],
        };
      }
    }
  }
}

bool instanceStraddlesAnySectionPlane(const BBox3D& lb,
                                      const double m[16],
                                      const std::vector<SectionPlaneSeg>& planes) {
  if (!lb.valid) return true;
  Vec3 corners[8];
  evalInstanceWorldCorners(lb, m, corners);
  for (const auto& pl : planes) {
    double min_d = std::numeric_limits<double>::infinity();
    double max_d = -std::numeric_limits<double>::infinity();
    for (int c = 0; c < 8; ++c) {
      const double d = dot3(sub3(corners[c], pl.origin), pl.normal);
      min_d = std::min(min_d, d);
      max_d = std::max(max_d, d);
    }
    if (min_d <= 1e-3 && max_d >= -1e-3) return true;
  }
  return false;
}

bool instanceInSectionHalfSpace(const BBox3D& lb,
                                const double m[16],
                                const std::vector<SectionPlaneSeg>& planes,
                                bool has_depth,
                                double depth_mm,
                                bool is_half) {
  if (!lb.valid || is_half) return true;
  Vec3 corners[8];
  evalInstanceWorldCorners(lb, m, corners);
  for (const auto& pl : planes) {
    double min_d = std::numeric_limits<double>::infinity();
    double max_d = -std::numeric_limits<double>::infinity();
    for (int c = 0; c < 8; ++c) {
      const double d = dot3(sub3(corners[c], pl.origin), pl.normal);
      min_d = std::min(min_d, d);
      max_d = std::max(max_d, d);
    }
    if (max_d >= -1e-3 && (!has_depth || min_d <= depth_mm + 1e-3)) return true;
  }
  return false;
}

std::vector<SectionPlaneSeg> buildSectionPlanes(const Mat3Basis& parent,
                                                const SectionPlaneParams& sec) {
  const double ptx = sec.parent_view_matrix[3];
  const double pty = sec.parent_view_matrix[7];
  const double ptz = sec.parent_view_matrix[11];

  auto parentToWorld = [&](double px, double py) -> Vec3 {
    return add3(add3(scale3(parent.u, px - ptx), scale3(parent.v, py - pty)),
                scale3(parent.w, -ptz));
  };

  // Pass 1: select longest valid segment as dominant cut direction (ignores short leading jogs)
  double best_len = 0.0;
  Vec3 dominant_tw{1.0, 0.0, 0.0};
  for (size_t i = 0; i + 1 < sec.cutting_polyline.size(); ++i) {
    const auto& p0 = sec.cutting_polyline[i];
    const auto& p1 = sec.cutting_polyline[i + 1];
    const double dx = p1[0] - p0[0];
    const double dy = p1[1] - p0[1];
    const double len = std::hypot(dx, dy);
    if (len < 1e-6) continue;
    if (len > best_len) {
      best_len = len;
      dominant_tw = normalize3(add3(scale3(parent.u, dx), scale3(parent.v, dy)), parent.u);
    }
  }
  if (best_len < 1e-6) return {};

  // Pass 2: build parallel section segments aligned consistently along dominant_tw
  std::vector<SectionPlaneSeg> planes;
  double u_cursor = 0.0;
  for (size_t i = 0; i + 1 < sec.cutting_polyline.size(); ++i) {
    const auto& p0 = sec.cutting_polyline[i];
    const auto& p1 = sec.cutting_polyline[i + 1];
    const double dx = p1[0] - p0[0];
    const double dy = p1[1] - p0[1];
    const double len = std::hypot(dx, dy);
    if (len < 1e-6) continue;

    Vec3 tw = normalize3(add3(scale3(parent.u, dx), scale3(parent.v, dy)), parent.u);
    const double align = dot3(tw, dominant_tw);
    if (std::abs(align) < 0.25) {
      // Skip perpendicular jog/step segments in offset sections so no sideways panel is unfolded
      continue;
    }

    Vec3 seg_start = parentToWorld(p0[0], p0[1]);
    if (align < 0.0) {
      // Flip reversed segment orientation so offset section normals never invert mid-cut
      seg_start = parentToWorld(p1[0], p1[1]);
      tw = scale3(tw, -1.0);
    }

    // Right-handed section normal matching buildSectionCalloutGeometry arrow direction (-uy, ux)
    Vec3 nw = normalize3(cross3(parent.w, tw), parent.v);
    if (sec.flip) {
      nw = scale3(nw, -1.0);
    }
    planes.push_back({seg_start, tw, nw, parent.w, len, u_cursor});
    u_cursor += len;
  }
  return planes;
}

SectionBasis computeSectionFrame(const Mat3Basis& parent,
                                 const std::vector<SectionPlaneSeg>& planes,
                                 const SectionPlaneParams& sec) {
  SectionBasis basis;
  if (planes.size() != 1 || sec.cutting_polyline.size() < 2) {
    return basis;
  }
  const auto& p0 = sec.cutting_polyline.front();
  const auto& p1 = sec.cutting_polyline.back();
  const double dx = p1[0] - p0[0];
  const double dy = p1[1] - p0[1];
  const bool vertical_cut = std::abs(dy) > std::abs(dx);
  const bool upright_elevation =
      std::abs(parent.w[2]) < 0.5 && std::abs(parent.v[2]) > 0.7;
  if (vertical_cut && upright_elevation) {
    basis.upright_vertical = true;
    basis.sec_v = (parent.v[2] >= 0.0) ? parent.v : scale3(parent.v, -1.0);
    basis.sec_w = scale3(planes[0].normal, -1.0);  // toward viewer
    basis.sec_u = normalize3(cross3(basis.sec_v, basis.sec_w), parent.w);
  }
  return basis;
}

Vec3 projectPointToSectionView(const Vec3& wp,
                               const SectionPlaneSeg& pl,
                               const SectionBasis& basis,
                               double x_sign) {
  const Vec3 rel = sub3(wp, pl.origin);
  if (basis.upright_vertical) {
    return {
        dot3(rel, basis.sec_u),
        dot3(rel, basis.sec_v),
        -dot3(rel, pl.normal),
    };
  }
  return {
      (dot3(rel, pl.tangent_u) + pl.u_offset) * x_sign,
      dot3(rel, pl.up_v),
      -dot3(rel, pl.normal),
  };
}

}  // namespace

bool runSectionProjection(const CachedScene& scene,
                          const ProjectionOptions& options,
                          const std::unordered_set<uint32_t>& hidden_set,
                          const std::atomic<bool>& cancel_flag,
                          std::vector<format::Segment2DRecord>& out_segments,
                          std::vector<CutSectionLoop>& out_cut_loops,
                          std::string& out_cut_loops_json,
                          bool& out_cancelled,
                          std::vector<RawShadeTri>* out_shaded_tris) {
  out_segments.clear();
  out_cut_loops.clear();
  out_cut_loops_json.clear();
  if (out_shaded_tris != nullptr) out_shaded_tris->clear();
  out_cancelled = false;

  const auto& sec = options.section;
  if (sec.kind == SectionKind::None || sec.cutting_polyline.size() < 2) {
    return false;
  }

  const Mat3Basis parent = orthonormalizeMatrixRows(sec.parent_view_matrix);
  const auto planes = buildSectionPlanes(parent, sec);
  if (planes.empty()) return false;

  const SectionBasis basis = computeSectionFrame(parent, planes, sec);
  double u_cursor = 0.0;
  for (const auto& pl : planes) u_cursor += pl.length;

  const bool is_multi_seg = planes.size() > 1;
  const bool has_depth = sec.depth_mm > 1e-6;
  const bool is_half = (sec.kind == SectionKind::Half);
  const double half_split_u = 0.5 * u_cursor;
  const double x_sign = sec.flip ? -1.0 : 1.0;

  std::map<std::pair<uint32_t, uint32_t>, std::vector<RawCutSeg2D>> cut_groups;
  std::vector<SegmentWithZ> segs_z;

  // 1) Zero-TKBO cut-face intersection using lazy Poly_Triangulation on live_scene
  if (options.live_scene != nullptr) {
    const auto& live = *options.live_scene;
    const bool large_assembly = live.instances.size() > 300;
    if (options.on_progress) {
      options.on_progress(15.0f, "Meshing visible prototypes for section cut...");
    }
    // Mesh only unique visible prototypes that straddle any cutting plane (sequentially for OCCT safety)
    std::unordered_set<uint32_t> meshed_protos;
    for (const auto& inst : live.instances) {
      if (cancel_flag.load(std::memory_order_relaxed)) {
        out_cancelled = true;
        return true;
      }
      if (hidden_set.count(inst.node_id) > 0) continue;
      if (inst.proto_id >= live.protos.size()) continue;
      const auto& proto = live.protos[inst.proto_id];
      if (proto.shape.IsNull()) continue;
      if (!instanceStraddlesAnySectionPlane(proto.local_bbox, inst.matrix.data(), planes)) continue;
      if (meshed_protos.insert(inst.proto_id).second) {
        ensurePrototypeMeshed(proto, 0.0, 0.0, large_assembly);
      }
    }

    if (options.on_progress) {
      options.on_progress(45.0f, "Intersecting cutting plane with triangles...");
    }

    const size_t n_live = live.instances.size();
    std::vector<std::vector<RawCutSeg2D>> per_inst_cut(n_live);
    std::vector<std::vector<SegmentWithZ>> per_inst_cut_segs_z(n_live);

    tbb::parallel_for(tbb::blocked_range<size_t>(0, n_live),
                      [&](const tbb::blocked_range<size_t>& range) {
                        for (size_t idx = range.begin(); idx != range.end(); ++idx) {
                          if (cancel_flag.load(std::memory_order_relaxed)) return;
                          const auto& inst = live.instances[idx];
                          if (hidden_set.count(inst.node_id) > 0) continue;
                          if (inst.proto_id >= live.protos.size()) continue;
                          const auto& proto = live.protos[inst.proto_id];
                          if (proto.shape.IsNull()) continue;
                          if (!instanceStraddlesAnySectionPlane(proto.local_bbox,
                                                                inst.matrix.data(), planes)) {
                            continue;
                          }

                          auto& local_cuts = per_inst_cut[idx];
                          auto& local_segs = per_inst_cut_segs_z[idx];

                          auto intersectTri = [&](const Vec3& v0, const Vec3& v1, const Vec3& v2) {
                            for (const auto& pl : planes) {
                              Vec3 hp0{}, hp1{};
                              if (!intersectTriangleWithPlane(v0, v1, v2, pl.origin, pl.normal,
                                                              hp0, hp1)) {
                                continue;
                              }
                              if (is_multi_seg || is_half) {
                                const double u0 = dot3(sub3(hp0, pl.origin), pl.tangent_u);
                                const double u1 = dot3(sub3(hp1, pl.origin), pl.tangent_u);
                                const double u_lo = is_half ? (half_split_u - pl.u_offset) : 0.0;
                                const double u_hi = is_multi_seg ? pl.length : 1e12;
                                double t0 = 0.0, t1 = 1.0;
                                const double du = u1 - u0;
                                if (std::abs(du) < 1e-12) {
                                  if (u0 < u_lo - 1e-6 || u0 > u_hi + 1e-6) continue;
                                } else {
                                  double ta = (u_lo - u0) / du;
                                  double tb = (u_hi - u0) / du;
                                  if (ta > tb) std::swap(ta, tb);
                                  t0 = std::max(t0, ta);
                                  t1 = std::min(t1, tb);
                                  if (t1 <= t0 + 1e-9) continue;
                                }
                                const Vec3 d = sub3(hp1, hp0);
                                const Vec3 nhp0 = add3(hp0, scale3(d, t0));
                                const Vec3 nhp1 = add3(hp0, scale3(d, t1));
                                hp0 = nhp0;
                                hp1 = nhp1;
                              }

                              const Vec3 pr0 = projectPointToSectionView(hp0, pl, basis, x_sign);
                              const Vec3 pr1 = projectPointToSectionView(hp1, pl, basis, x_sign);
                              const std::array<double, 2> q0{pr0[0], pr0[1]};
                              const std::array<double, 2> q1{pr1[0], pr1[1]};

                              local_cuts.push_back({q0, q1});

                              format::Segment2DRecord seg{};
                              seg.x0 = q0[0];
                              seg.y0 = q0[1];
                              seg.x1 = q1[0];
                              seg.y1 = q1[1];
                              seg.rgba = inst.rgba;
                              seg.layer_id = inst.layer_id;
                              seg.entity_id = inst.node_id;
                              seg.style_flags =
                                  format::kStyleFlagSectionCut | (5u << format::kStyleLineweightShift);
                              local_segs.push_back({seg, 0.0, 0.0, 0.0, 0.0});
                            }
                          };

                          const double* m = inst.matrix.data();
                          try {
                            for (TopExp_Explorer exp(proto.shape, TopAbs_FACE); exp.More(); exp.Next()) {
                              const TopoDS_Face face = TopoDS::Face(exp.Current());
                              try {
                                TopLoc_Location face_loc;
                                const auto tri = BRep_Tool::Triangulation(face, face_loc);
                                if (!tri.IsNull() && tri->NbTriangles() > 0 && tri->NbNodes() > 0) {
                                  const gp_Trsf face_trsf = face_loc.Transformation();
                                  const Standard_Integer nb_tris = tri->NbTriangles();
                                  const Standard_Integer nb_nodes = tri->NbNodes();
                                  for (Standard_Integer ti = 1; ti <= nb_tris; ++ti) {
                                    Standard_Integer i1 = 0, i2 = 0, i3 = 0;
                                    tri->Triangle(ti).Get(i1, i2, i3);
                                    if (i1 < 1 || i1 > nb_nodes || i2 < 1 || i2 > nb_nodes ||
                                        i3 < 1 || i3 > nb_nodes) {
                                      continue;
                                    }
                                    const gp_Pnt p1 = tri->Node(i1).Transformed(face_trsf);
                                    const gp_Pnt p2 = tri->Node(i2).Transformed(face_trsf);
                                    const gp_Pnt p3 = tri->Node(i3).Transformed(face_trsf);
                                    intersectTri(
                                        transformPoint(m, p1.X(), p1.Y(), p1.Z()),
                                        transformPoint(m, p2.X(), p2.Y(), p2.Z()),
                                        transformPoint(m, p3.X(), p3.Y(), p3.Z()));
                                  }
                                } else {
                                  std::vector<std::array<gp_Pnt, 3>> fb_tris;
                                  extractFaceFallbackTriangles(face, fb_tris);
                                  for (const auto& ft : fb_tris) {
                                    intersectTri(
                                        transformPoint(m, ft[0].X(), ft[0].Y(), ft[0].Z()),
                                        transformPoint(m, ft[1].X(), ft[1].Y(), ft[1].Z()),
                                        transformPoint(m, ft[2].X(), ft[2].Y(), ft[2].Z()));
                                  }
                                }
                              } catch (const Standard_Failure&) {
                                continue;
                              }
                            }
                          } catch (const Standard_Failure&) {
                            continue;
                          }
                        }
                      });

    if (cancel_flag.load(std::memory_order_relaxed)) {
      out_cancelled = true;
      return true;
    }

    size_t cut_seg_total = 0;
    for (const auto& c : per_inst_cut_segs_z) cut_seg_total += c.size();
    segs_z.reserve(cut_seg_total);
    for (size_t idx = 0; idx < n_live; ++idx) {
      if (!per_inst_cut[idx].empty()) {
        const auto& inst = live.instances[idx];
        auto& group = cut_groups[{inst.node_id, inst.rgba}];
        group.insert(group.end(), per_inst_cut[idx].begin(), per_inst_cut[idx].end());
      }
      if (!per_inst_cut_segs_z[idx].empty()) {
        segs_z.insert(segs_z.end(), per_inst_cut_segs_z[idx].begin(),
                      per_inst_cut_segs_z[idx].end());
      }
    }
  }

  // 2) Project background 3D edges behind the cut plane (parallelized across cached instances)
  if (options.on_progress) {
    options.on_progress(75.0f, "Projecting section background edges...");
  }
  auto clip3DAlongU = [&](Vec3& a, Vec3& b, const SectionPlaneSeg& pl,
                          double u_lo, double u_hi) -> bool {
    const double u0 = dot3(sub3(a, pl.origin), pl.tangent_u);
    const double u1 = dot3(sub3(b, pl.origin), pl.tangent_u);
    const double du = u1 - u0;
    if (std::abs(du) < 1e-12) {
      return u0 >= u_lo - 1e-6 && u0 <= u_hi + 1e-6;
    }
    double ta = (u_lo - u0) / du;
    double tb = (u_hi - u0) / du;
    if (ta > tb) std::swap(ta, tb);
    const double t0 = std::max(0.0, ta);
    const double t1 = std::min(1.0, tb);
    if (t1 <= t0 + 1e-9) return false;
    const Vec3 oa = a;
    const Vec3 d = sub3(b, oa);
    a = add3(oa, scale3(d, t0));
    b = add3(oa, scale3(d, t1));
    return true;
  };

  const size_t n_cached = scene.instances.size();
  std::vector<std::vector<SegmentWithZ>> per_inst_bg(n_cached);
  tbb::parallel_for(tbb::blocked_range<size_t>(0, n_cached),
                    [&](const tbb::blocked_range<size_t>& range) {
                      for (size_t idx = range.begin(); idx != range.end(); ++idx) {
                        if (cancel_flag.load(std::memory_order_relaxed)) return;
                        const auto& inst = scene.instances[idx];
                        if (hidden_set.count(inst.node_id) > 0) continue;
                        if (inst.proto_id >= scene.protos.size()) continue;
                        const auto& proto = scene.protos[inst.proto_id];
                        auto& out_vec = per_inst_bg[idx];
                        out_vec.reserve(proto.edge_count);

                        auto pushProjectedEdge = [&](const Vec3& a3, const Vec3& b3,
                                                     const SectionPlaneSeg& pl) {
                          const Vec3 pr0 = projectPointToSectionView(a3, pl, basis, x_sign);
                          const Vec3 pr1 = projectPointToSectionView(b3, pl, basis, x_sign);
                          const double dx = pr1[0] - pr0[0];
                          const double dy = pr1[1] - pr0[1];
                          if ((dx * dx + dy * dy) < 1e-4) return;
                          format::Segment2DRecord seg{};
                          seg.x0 = pr0[0];
                          seg.y0 = pr0[1];
                          seg.x1 = pr1[0];
                          seg.y1 = pr1[1];
                          seg.rgba = inst.rgba;
                          seg.layer_id = inst.layer_id;
                          seg.entity_id = inst.node_id;
                          seg.style_flags = 3u << format::kStyleLineweightShift;
                          out_vec.push_back({seg, pr0[2], pr1[2], 0.0, 0.0});
                        };

                        const uint32_t end_edge = proto.edge_start + proto.edge_count;
                        for (uint32_t e = proto.edge_start;
                             e < end_edge && e < scene.edges.size(); ++e) {
                          const auto& edge = scene.edges[e];
                          if (options.live_scene != nullptr &&
                              (edge.flags & format::kEdgeFlagSeam) != 0) {
                            continue;
                          }
                          const Vec3 orig_w0 =
                              transformPoint(inst.matrix, edge.p0[0], edge.p0[1], edge.p0[2]);
                          const Vec3 orig_w1 =
                              transformPoint(inst.matrix, edge.p1[0], edge.p1[1], edge.p1[2]);

                          for (const auto& pl : planes) {
                            if (is_half) {
                              Vec3 uw0 = orig_w0;
                              Vec3 uw1 = orig_w1;
                              if (clip3DAlongU(uw0, uw1, pl, is_multi_seg ? 0.0 : -1e12,
                                               half_split_u - pl.u_offset)) {
                                pushProjectedEdge(uw0, uw1, pl);
                              }
                              Vec3 cw0 = orig_w0;
                              Vec3 cw1 = orig_w1;
                              if (clipSegmentAgainstHalfSpace(cw0, cw1, pl.origin, pl.normal, 0.0,
                                                              has_depth, sec.depth_mm) &&
                                  clip3DAlongU(cw0, cw1, pl, half_split_u - pl.u_offset,
                                               is_multi_seg ? pl.length : 1e12)) {
                                pushProjectedEdge(cw0, cw1, pl);
                              }
                            } else {
                              Vec3 w0 = orig_w0;
                              Vec3 w1 = orig_w1;
                              if (!clipSegmentAgainstHalfSpace(w0, w1, pl.origin, pl.normal, 0.0,
                                                               has_depth, sec.depth_mm)) {
                                continue;
                              }
                              if (is_multi_seg && !clip3DAlongU(w0, w1, pl, 0.0, pl.length)) {
                                continue;
                              }
                              pushProjectedEdge(w0, w1, pl);
                            }
                          }
                        }
                      }
                    });

  if (cancel_flag.load(std::memory_order_relaxed)) {
    out_cancelled = true;
    return true;
  }

  size_t bg_total = 0;
  for (const auto& chunk : per_inst_bg) bg_total += chunk.size();
  segs_z.reserve(segs_z.size() + bg_total);
  for (const auto& chunk : per_inst_bg) {
    segs_z.insert(segs_z.end(), chunk.begin(), chunk.end());
  }

  if (options.live_scene != nullptr && !cancel_flag.load(std::memory_order_relaxed)) {
    std::vector<SegmentWithZ> sil_segs_z;
    extractCurvedSilhouettes(options, hidden_set, cancel_flag, sil_segs_z);
    if (!sil_segs_z.empty()) {
      segs_z.insert(segs_z.end(), sil_segs_z.begin(), sil_segs_z.end());
    }
  }

  // 3) Build shaded section triangles in raw section space and run Z-buffer hidden-line classification
  const bool has_break = (options.break_view.axis != BreakAxis::None &&
                          !options.break_view.intervals.empty());
  const bool preclip_detail =
      !has_break && options.detail_clip.enabled && options.detail_clip.radius_mm > 1e-6;
  if (options.live_scene != nullptr && !cancel_flag.load(std::memory_order_relaxed)) {
    std::vector<RawShadeTri> tris;
    buildShadedTriangles(options, hidden_set, cancel_flag, tris, false, /*apply_post_clips=*/false);
    if (preclip_detail) {
      const double dcx = options.detail_clip.center_x_mm;
      const double dcy = options.detail_clip.center_y_mm;
      const double pad_r = options.detail_clip.radius_mm * 1.08;
      const double pad_r2 = pad_r * pad_r;
      std::vector<SegmentWithZ> clipped_z;
      clipped_z.reserve(segs_z.size() / 4 + 16);
      for (const auto& swz : segs_z) {
        const auto& s = swz.seg;
        const double dx = s.x1 - s.x0;
        const double dy = s.y1 - s.y0;
        const double fx = s.x0 - dcx;
        const double fy = s.y0 - dcy;
        const double a = dx * dx + dy * dy;
        if (a < 1e-12) continue;
        const double b = 2.0 * (fx * dx + fy * dy);
        const double c = fx * fx + fy * fy - pad_r2;
        const double disc = b * b - 4.0 * a * c;
        if (disc < 0.0) continue;
        const double sq = std::sqrt(std::max(0.0, disc));
        const double t0 = std::max(0.0, (-b - sq) / (2.0 * a));
        const double t1 = std::min(1.0, (-b + sq) / (2.0 * a));
        if (t1 <= t0 + 1e-9) continue;
        SegmentWithZ ns = swz;
        ns.seg.x0 = s.x0 + t0 * dx;
        ns.seg.y0 = s.y0 + t0 * dy;
        ns.seg.x1 = s.x0 + t1 * dx;
        ns.seg.y1 = s.y0 + t1 * dy;
        ns.z0 = swz.z0 + t0 * (swz.z1 - swz.z0);
        ns.z1 = swz.z0 + t1 * (swz.z1 - swz.z0);
        clipped_z.push_back(ns);
      }
      segs_z.swap(clipped_z);
      clipTrianglesDetailCircle(tris, {true, dcx, dcy, pad_r});
    }
    if (!cancel_flag.load(std::memory_order_relaxed) && !tris.empty()) {
      classifyHiddenSegmentsWithZBuffer(segs_z, tris, out_segments);
    } else {
      out_segments.reserve(segs_z.size());
      for (const auto& s : segs_z) out_segments.push_back(s.seg);
    }
    if (out_shaded_tris != nullptr) {
      *out_shaded_tris = std::move(tris);
    }
  } else {
    out_segments.reserve(segs_z.size());
    for (const auto& s : segs_z) out_segments.push_back(s.seg);
  }

  out_cut_loops = stitchCutLoops(cut_groups);
  if (preclip_detail && !out_cut_loops.empty()) {
    const double dcx = options.detail_clip.center_x_mm;
    const double dcy = options.detail_clip.center_y_mm;
    const double r = options.detail_clip.radius_mm;
    std::vector<CutSectionLoop> kept;
    kept.reserve(out_cut_loops.size());
    for (auto& loop : out_cut_loops) {
      if (loop.points.empty()) continue;
      double lminx = loop.points[0][0], lmaxx = loop.points[0][0];
      double lminy = loop.points[0][1], lmaxy = loop.points[0][1];
      for (const auto& p : loop.points) {
        lminx = std::min(lminx, p[0]);
        lmaxx = std::max(lmaxx, p[0]);
        lminy = std::min(lminy, p[1]);
        lmaxy = std::max(lmaxy, p[1]);
      }
      if (lmaxx >= dcx - r && lminx <= dcx + r && lmaxy >= dcy - r && lminy <= dcy + r) {
        kept.push_back(std::move(loop));
      }
    }
    out_cut_loops.swap(kept);
  }
  out_cut_loops_json = serializeCutLoopsJson(out_cut_loops);
  return true;
}

namespace {

struct BreakBand {
  double lo;
  double hi;
  double shift;
};

std::vector<BreakBand> buildBreakBands(const BreakViewParams& brk) {
  std::vector<BreakInterval> intervals;
  intervals.reserve(brk.intervals.size());
  for (const auto& iv : brk.intervals) {
    if (std::isfinite(iv.start_mm) && std::isfinite(iv.end_mm) &&
        iv.end_mm > iv.start_mm + 1e-6) {
      intervals.push_back(iv);
    }
  }
  if (intervals.empty()) return {};

  std::sort(intervals.begin(), intervals.end(),
            [](const BreakInterval& a, const BreakInterval& b) {
              return a.start_mm < b.start_mm;
            });

  std::vector<BreakInterval> merged;
  for (const auto& iv : intervals) {
    if (merged.empty() || iv.start_mm > merged.back().end_mm) {
      merged.push_back(iv);
    } else {
      merged.back().end_mm = std::max(merged.back().end_mm, iv.end_mm);
    }
  }

  const double gap = std::max(0.0, brk.gap_mm);
  const double neg_inf = -std::numeric_limits<double>::infinity();
  const double pos_inf = std::numeric_limits<double>::infinity();
  std::vector<BreakBand> bands;
  bands.reserve(merged.size() + 1);

  double cur_lo = neg_inf;
  double cum_shift = 0.0;
  for (const auto& iv : merged) {
    bands.push_back({cur_lo, iv.start_mm, cum_shift});
    cur_lo = iv.end_mm;
    const double eff_gap = std::min(gap, iv.end_mm - iv.start_mm);
    cum_shift += (iv.end_mm - iv.start_mm) - eff_gap;
  }
  bands.push_back({cur_lo, pos_inf, cum_shift});
  return bands;
}

}  // namespace

void applyBreakViewCompressionToCutLoops(std::vector<CutSectionLoop>& loops,
                                         const BreakViewParams& brk) {
  if (brk.axis == BreakAxis::None || brk.intervals.empty() || loops.empty()) return;
  const std::vector<BreakBand> bands = buildBreakBands(brk);
  if (bands.empty()) return;

  const int axis_idx = (brk.axis == BreakAxis::X) ? 0 : 1;

  auto clipBandVec = [&](std::vector<std::array<double, 2>>& poly, double bound, bool keep_greater) {
    if (poly.empty()) return;
    std::vector<std::array<double, 2>> res;
    res.reserve(poly.size() + 2);
    auto eval = [&](const std::array<double, 2>& p) -> double {
      return keep_greater ? (p[axis_idx] - bound) : (bound - p[axis_idx]);
    };
    auto prev = poly.back();
    double prev_d = eval(prev);
    bool prev_in = prev_d >= -1e-7;
    for (const auto& cur : poly) {
      const double cur_d = eval(cur);
      const bool cur_in = cur_d >= -1e-7;
      if (cur_in != prev_in) {
        const double denom = prev_d - cur_d;
        const double t = std::abs(denom) > 1e-12 ? std::clamp(prev_d / denom, 0.0, 1.0) : 0.0;
        res.push_back({prev[0] + t * (cur[0] - prev[0]), prev[1] + t * (cur[1] - prev[1])});
      }
      if (cur_in) res.push_back(cur);
      prev = cur;
      prev_d = cur_d;
      prev_in = cur_in;
    }
    poly.swap(res);
  };

  auto clipBandStack = [&](const std::array<double, 2>* src, size_t src_n,
                           std::array<double, 2>* dst, size_t dst_cap,
                           double bound, bool keep_greater, size_t& out_n) -> bool {
    out_n = 0;
    if (src_n == 0) return true;
    auto eval = [&](const std::array<double, 2>& p) -> double {
      return keep_greater ? (p[axis_idx] - bound) : (bound - p[axis_idx]);
    };
    auto prev = src[src_n - 1];
    double prev_d = eval(prev);
    bool prev_in = prev_d >= -1e-7;
    for (size_t i = 0; i < src_n; ++i) {
      const auto& cur = src[i];
      const double cur_d = eval(cur);
      const bool cur_in = cur_d >= -1e-7;
      if (cur_in != prev_in) {
        if (out_n >= dst_cap) return false;
        const double denom = prev_d - cur_d;
        const double t = std::abs(denom) > 1e-12 ? std::clamp(prev_d / denom, 0.0, 1.0) : 0.0;
        dst[out_n++] = {prev[0] + t * (cur[0] - prev[0]), prev[1] + t * (cur[1] - prev[1])};
      }
      if (cur_in) {
        if (out_n >= dst_cap) return false;
        dst[out_n++] = cur;
      }
      prev = cur;
      prev_d = cur_d;
      prev_in = cur_in;
    }
    return true;
  };

  std::vector<CutSectionLoop> out;
  out.reserve(loops.size());
  for (const auto& loop : loops) {
    if (loop.points.size() < 3) continue;
    double lmin = loop.points[0][axis_idx];
    double lmax = lmin;
    for (const auto& p : loop.points) {
      const double c = p[axis_idx];
      if (c < lmin) lmin = c;
      if (c > lmax) lmax = c;
    }

    for (const auto& b : bands) {
      if (lmax < b.lo - 1e-7 || lmin > b.hi + 1e-7) continue;

      if (loop.points.size() <= 64) {
        std::array<double, 2> buf0[64];
        std::array<double, 2> buf1[64];
        size_t n = loop.points.size();
        for (size_t i = 0; i < n; ++i) buf0[i] = loop.points[i];
        std::array<double, 2>* cur = buf0;
        std::array<double, 2>* nxt = buf1;
        bool ok = true;
        if (ok && std::isfinite(b.lo)) {
          size_t nn = 0;
          ok = clipBandStack(cur, n, nxt, 64, b.lo, true, nn);
          n = nn;
          std::swap(cur, nxt);
        }
        if (ok && std::isfinite(b.hi)) {
          size_t nn = 0;
          ok = clipBandStack(cur, n, nxt, 64, b.hi, false, nn);
          n = nn;
          std::swap(cur, nxt);
        }
        if (ok) {
          if (n < 3) continue;
          std::vector<std::array<double, 2>> clipped(n);
          for (size_t i = 0; i < n; ++i) {
            clipped[i] = cur[i];
            clipped[i][axis_idx] -= b.shift;
          }
          if (std::abs(computePolygonArea(clipped)) > 1e-2) {
            out.push_back({loop.node_id, loop.rgba, std::move(clipped)});
          }
          continue;
        }
      }

      std::vector<std::array<double, 2>> poly = loop.points;
      if (std::isfinite(b.lo)) clipBandVec(poly, b.lo, true);
      if (std::isfinite(b.hi)) clipBandVec(poly, b.hi, false);
      if (poly.size() < 3) continue;
      for (auto& p : poly) p[axis_idx] -= b.shift;
      if (std::abs(computePolygonArea(poly)) > 1e-2) {
        out.push_back({loop.node_id, loop.rgba, std::move(poly)});
      }
    }
  }
  loops.swap(out);
}

void extractZCutLoops(const ProjectionOptions& options,
                      const std::unordered_set<uint32_t>& hidden_set,
                      const std::atomic<bool>& cancel_flag,
                      std::vector<CutSectionLoop>& out_cut_loops,
                      std::string& out_cut_loops_json) {
  out_cut_loops.clear();
  out_cut_loops_json.clear();
  if (!options.z_cut.enabled || options.live_scene == nullptr) return;
  if (cancel_flag.load(std::memory_order_relaxed)) return;

  const auto& live = *options.live_scene;
  if (live.instances.empty() || live.protos.empty()) return;

  const double z_plane =
      (std::isfinite(options.z_cut.z_max_mm) && options.z_cut.z_max_mm < 1e8)
          ? options.z_cut.z_max_mm
          : options.z_cut.z_min_mm;
  if (!std::isfinite(z_plane)) return;

  const Vec3 plane_origin{0.0, 0.0, z_plane};
  const Vec3 plane_normal{0.0, 0.0, 1.0};
  const bool large_assembly = live.instances.size() > 300;

  std::vector<size_t> straddling;
  straddling.reserve(live.instances.size());
  std::unordered_set<uint32_t> meshed_protos;
  for (size_t idx = 0; idx < live.instances.size(); ++idx) {
    if (cancel_flag.load(std::memory_order_relaxed)) return;
    const auto& inst = live.instances[idx];
    if (hidden_set.count(inst.node_id) > 0 || inst.proto_id >= live.protos.size()) continue;
    const auto& proto = live.protos[inst.proto_id];
    if (proto.shape.IsNull()) continue;
    if (proto.local_bbox.valid) {
      Vec3 corners[8];
      evalInstanceWorldCorners(proto.local_bbox, inst.matrix.data(), corners);
      double zmin = corners[0][2], zmax = corners[0][2];
      for (int c = 1; c < 8; ++c) {
        zmin = std::min(zmin, corners[c][2]);
        zmax = std::max(zmax, corners[c][2]);
      }
      if (zmax < z_plane - 1e-3 || zmin > z_plane + 1e-3) continue;
    }
    if (meshed_protos.insert(inst.proto_id).second) {
      ensurePrototypeMeshed(proto, 0.0, 0.0, large_assembly);
    }
    straddling.push_back(idx);
  }
  if (straddling.empty() || cancel_flag.load(std::memory_order_relaxed)) return;

  const double* vm = options.view_matrix.data();
  std::vector<std::vector<RawCutSeg2D>> per_inst_cut(straddling.size());
  tbb::parallel_for(
      tbb::blocked_range<size_t>(0, straddling.size()),
      [&](const tbb::blocked_range<size_t>& range) {
        for (size_t si = range.begin(); si != range.end(); ++si) {
          if (cancel_flag.load(std::memory_order_relaxed)) return;
          const auto& inst = live.instances[straddling[si]];
          const auto& proto = live.protos[inst.proto_id];
          const double* m = inst.matrix.data();
          auto& local_cuts = per_inst_cut[si];

          auto intersectTri = [&](const Vec3& v0, const Vec3& v1, const Vec3& v2) {
            Vec3 hp0{}, hp1{};
            if (!intersectTriangleWithPlane(v0, v1, v2, plane_origin, plane_normal, hp0, hp1)) {
              return;
            }
            const Vec3 p0 = transformPoint(vm, hp0[0], hp0[1], hp0[2]);
            const Vec3 p1 = transformPoint(vm, hp1[0], hp1[1], hp1[2]);
            local_cuts.push_back({{p0[0], p0[1]}, {p1[0], p1[1]}});
          };

          try {
            for (TopExp_Explorer exp(proto.shape, TopAbs_FACE); exp.More(); exp.Next()) {
              const TopoDS_Face face = TopoDS::Face(exp.Current());
              try {
                TopLoc_Location face_loc;
                const auto tri = BRep_Tool::Triangulation(face, face_loc);
                if (!tri.IsNull() && tri->NbTriangles() > 0 && tri->NbNodes() > 0) {
                  const gp_Trsf face_trsf = face_loc.Transformation();
                  const Standard_Integer nb_tris = tri->NbTriangles();
                  const Standard_Integer nb_nodes = tri->NbNodes();
                  for (Standard_Integer ti = 1; ti <= nb_tris; ++ti) {
                    Standard_Integer i1 = 0, i2 = 0, i3 = 0;
                    tri->Triangle(ti).Get(i1, i2, i3);
                    if (i1 < 1 || i1 > nb_nodes || i2 < 1 || i2 > nb_nodes ||
                        i3 < 1 || i3 > nb_nodes) {
                      continue;
                    }
                    const gp_Pnt p1 = tri->Node(i1).Transformed(face_trsf);
                    const gp_Pnt p2 = tri->Node(i2).Transformed(face_trsf);
                    const gp_Pnt p3 = tri->Node(i3).Transformed(face_trsf);
                    intersectTri(transformPoint(m, p1.X(), p1.Y(), p1.Z()),
                                 transformPoint(m, p2.X(), p2.Y(), p2.Z()),
                                 transformPoint(m, p3.X(), p3.Y(), p3.Z()));
                  }
                } else {
                  std::vector<std::array<gp_Pnt, 3>> fb_tris;
                  extractFaceFallbackTriangles(face, fb_tris);
                  for (const auto& ft : fb_tris) {
                    intersectTri(transformPoint(m, ft[0].X(), ft[0].Y(), ft[0].Z()),
                                 transformPoint(m, ft[1].X(), ft[1].Y(), ft[1].Z()),
                                 transformPoint(m, ft[2].X(), ft[2].Y(), ft[2].Z()));
                  }
                }
              } catch (const Standard_Failure&) {
                continue;
              }
            }
          } catch (const Standard_Failure&) {
            continue;
          }
        }
      });

  if (cancel_flag.load(std::memory_order_relaxed)) return;

  std::map<std::pair<uint32_t, uint32_t>, std::vector<RawCutSeg2D>> cut_groups;
  for (size_t si = 0; si < straddling.size(); ++si) {
    if (per_inst_cut[si].empty()) continue;
    const auto& inst = live.instances[straddling[si]];
    auto& grp = cut_groups[{inst.node_id, inst.rgba}];
    grp.insert(grp.end(), per_inst_cut[si].begin(), per_inst_cut[si].end());
  }
  if (cut_groups.empty()) return;

  out_cut_loops = stitchCutLoops(cut_groups);
  const bool has_break = (options.break_view.axis != BreakAxis::None &&
                          !options.break_view.intervals.empty());
  if (!has_break && options.detail_clip.enabled && options.detail_clip.radius_mm > 1e-6 &&
      !out_cut_loops.empty()) {
    const double dcx = options.detail_clip.center_x_mm;
    const double dcy = options.detail_clip.center_y_mm;
    const double r = options.detail_clip.radius_mm;
    std::vector<CutSectionLoop> kept;
    kept.reserve(out_cut_loops.size());
    for (auto& loop : out_cut_loops) {
      if (loop.points.empty()) continue;
      double lminx = loop.points[0][0], lmaxx = loop.points[0][0];
      double lminy = loop.points[0][1], lmaxy = loop.points[0][1];
      for (const auto& p : loop.points) {
        lminx = std::min(lminx, p[0]);
        lmaxx = std::max(lmaxx, p[0]);
        lminy = std::min(lminy, p[1]);
        lmaxy = std::max(lmaxy, p[1]);
      }
      if (lmaxx >= dcx - r && lminx <= dcx + r && lmaxy >= dcy - r && lminy <= dcy + r) {
        kept.push_back(std::move(loop));
      }
    }
    out_cut_loops.swap(kept);
  }
  out_cut_loops_json = serializeCutLoopsJson(out_cut_loops);
}

std::string serializeCutLoopsJson(const std::vector<CutSectionLoop>& loops) {
  if (loops.empty()) return "[]";
  constexpr size_t kMaxSerializedLoops = 2000;
  constexpr size_t kMaxSerializedVerts = 80000;

  std::vector<double> areas(loops.size(), 0.0);
  std::vector<size_t> order(loops.size());
  for (size_t i = 0; i < loops.size(); ++i) {
    order[i] = i;
    areas[i] = std::abs(computePolygonArea(loops[i].points));
  }
  std::sort(order.begin(), order.end(), [&](size_t a, size_t b) {
    return areas[a] > areas[b];
  });

  nlohmann::json arr = nlohmann::json::array();
  size_t emitted_loops = 0;
  size_t emitted_verts = 0;
  auto round2 = [](double v) -> double { return std::round(v * 100.0) / 100.0; };

  for (size_t idx : order) {
    if (emitted_loops >= kMaxSerializedLoops) break;
    const auto& loop = loops[idx];
    if (loop.points.size() < 3) continue;
    if (emitted_verts + loop.points.size() > kMaxSerializedVerts) {
      if (emitted_loops == 0) {
        // Keep a decimated version of the single largest loop rather than returning empty
        const size_t step = std::max<size_t>(1, loop.points.size() / kMaxSerializedVerts + 1);
        nlohmann::json pts = nlohmann::json::array();
        for (size_t k = 0; k < loop.points.size(); k += step) {
          pts.push_back({round2(loop.points[k][0]), round2(loop.points[k][1])});
        }
        if (pts.size() >= 3) {
          arr.push_back({
              {"nodeId", loop.node_id},
              {"rgba", loop.rgba},
              {"points", std::move(pts)},
          });
        }
      }
      break;
    }
    nlohmann::json pts = nlohmann::json::array();
    for (const auto& p : loop.points) {
      pts.push_back({round2(p[0]), round2(p[1])});
    }
    arr.push_back({
        {"nodeId", loop.node_id},
        {"rgba", loop.rgba},
        {"points", std::move(pts)},
    });
    ++emitted_loops;
    emitted_verts += loop.points.size();
  }
  return arr.dump();
}

void dedupAndWriteEd2d(uint32_t view_id,
                       std::vector<format::Segment2DRecord>& segments,
                       const std::filesystem::path& output_ed2d_path,
                       ProjectionResult& result,
                       double elapsed_ms) {
  struct SortEntry {
    DedupSegKey key;
    size_t idx;
  };
  std::vector<SortEntry> entries;
  entries.reserve(segments.size());
  for (size_t i = 0; i < segments.size(); ++i) {
    const auto& s = segments[i];
    const double dx = s.x1 - s.x0;
    const double dy = s.y1 - s.y0;
    if ((dx * dx + dy * dy) < 1e-4) continue;
    entries.push_back({makeDedupKey(s), i});
  }

  std::sort(entries.begin(), entries.end(), [](const SortEntry& a, const SortEntry& b) {
    if (a.key.x0 != b.key.x0) return a.key.x0 < b.key.x0;
    if (a.key.y0 != b.key.y0) return a.key.y0 < b.key.y0;
    if (a.key.x1 != b.key.x1) return a.key.x1 < b.key.x1;
    if (a.key.y1 != b.key.y1) return a.key.y1 < b.key.y1;
    if (a.key.style_low != b.key.style_low) return a.key.style_low < b.key.style_low;
    return a.idx < b.idx;
  });

  std::vector<size_t> kept_hidden;
  std::vector<size_t> kept_visible;
  std::vector<size_t> kept_section;
  kept_hidden.reserve(entries.size() / 4 + 16);
  kept_visible.reserve(entries.size());
  kept_section.reserve(entries.size() / 8 + 16);

  double min_x = std::numeric_limits<double>::infinity();
  double min_y = std::numeric_limits<double>::infinity();
  double max_x = -std::numeric_limits<double>::infinity();
  double max_y = -std::numeric_limits<double>::infinity();

  for (size_t i = 0; i < entries.size(); ++i) {
    if (i > 0 && entries[i].key == entries[i - 1].key) continue;
    const size_t orig_idx = entries[i].idx;
    const auto& s = segments[orig_idx];
    min_x = std::min({min_x, s.x0, s.x1});
    min_y = std::min({min_y, s.y0, s.y1});
    max_x = std::max({max_x, s.x0, s.x1});
    max_y = std::max({max_y, s.y0, s.y1});
    if ((s.style_flags & format::kStyleFlagHidden) != 0) {
      kept_hidden.push_back(orig_idx);
    } else if ((s.style_flags & format::kStyleFlagSectionCut) != 0) {
      kept_section.push_back(orig_idx);
    } else {
      kept_visible.push_back(orig_idx);
    }
  }

  // Deterministic draw order: hidden first, visible next, section-cut on top
  std::sort(kept_hidden.begin(), kept_hidden.end());
  std::sort(kept_visible.begin(), kept_visible.end());
  std::sort(kept_section.begin(), kept_section.end());

  std::vector<format::Segment2DRecord> deduped;
  deduped.reserve(kept_hidden.size() + kept_visible.size() + kept_section.size());
  for (size_t idx : kept_hidden) deduped.push_back(segments[idx]);
  for (size_t idx : kept_visible) deduped.push_back(segments[idx]);
  for (size_t idx : kept_section) deduped.push_back(segments[idx]);

  if (deduped.empty()) {
    min_x = min_y = max_x = max_y = 0.0;
  }

  format::Projection2DHeader header{};
  std::memcpy(header.magic, format::kProj2DMagic, 4);
  header.version = format::kProj2DVersion;
  header.view_id = view_id;
  header.segment_count = static_cast<uint32_t>(deduped.size());
  header.origin_x_mm = 0.5 * (min_x + max_x);
  header.origin_y_mm = 0.5 * (min_y + max_y);
  header.bbox_2d[0] = min_x;
  header.bbox_2d[1] = min_y;
  header.bbox_2d[2] = max_x;
  header.bbox_2d[3] = max_y;

  std::error_code ec;
  if (output_ed2d_path.has_parent_path()) {
    std::filesystem::create_directories(output_ed2d_path.parent_path(), ec);
  }
  const std::filesystem::path tmp_path = makeUniqueTempPath(output_ed2d_path);

  {
    std::ofstream ofs(tmp_path, std::ios::binary | std::ios::trunc);
    if (!ofs.is_open()) {
      result.ok = false;
      result.error_message =
          "Failed to open ED2D temp file: " + tmp_path.string();
      return;
    }
    ofs.write(reinterpret_cast<const char*>(&header), sizeof(header));
    if (!deduped.empty()) {
      ofs.write(reinterpret_cast<const char*>(deduped.data()),
                static_cast<std::streamsize>(
                    deduped.size() * sizeof(format::Segment2DRecord)));
    }
    ofs.flush();
    if (!ofs.good()) {
      result.ok = false;
      result.error_message = "I/O failure writing ED2D buffer";
      return;
    }
  }

  std::filesystem::rename(tmp_path, output_ed2d_path, ec);
  if (ec) {
    result.ok = false;
    result.error_message = "Failed renaming ED2D buffer: " + ec.message();
    return;
  }

  result.ok = true;
  result.segment_count = header.segment_count;
  result.bbox_2d_mm = {min_x, min_y, max_x, max_y};
  result.elapsed_ms = elapsed_ms;
}

#pragma pack(push, 1)
struct ShadeHeader {
  char magic[4];
  uint32_t version;
  uint32_t view_id;
  uint32_t triangle_count;
  double origin_x_mm;
  double origin_y_mm;
};
static_assert(sizeof(ShadeHeader) == 32, "ShadeHeader must be 32 bytes");

struct ShadeTriRecordV2 {
  float x0, y0, z0;
  float x1, y1, z1;
  float x2, y2, z2;
  uint32_t rgba;
  uint32_t entity_id;
  uint32_t layer_id;
};
static_assert(sizeof(ShadeTriRecordV2) == 48, "ShadeTriRecordV2 must be 48 bytes");
#pragma pack(pop)

namespace {

// Sutherland-Hodgman clip a 3D polygon against signed half-space dot(p - origin, normal) >= bound (or <= bound)
void clipPoly3DHalfSpace(std::vector<Vec3>& poly,
                         const Vec3& origin,
                         const Vec3& normal,
                         double bound,
                         bool keep_greater) {
  if (poly.empty()) return;
  std::vector<Vec3> out;
  out.reserve(poly.size() + 2);
  const auto eval = [&](const Vec3& p) -> double {
    const double d = dot3(sub3(p, origin), normal) - bound;
    return keep_greater ? d : -d;
  };
  constexpr double kEps = 1e-8;
  Vec3 prev = poly.back();
  double prev_d = eval(prev);
  bool prev_in = prev_d >= -kEps;
  for (const auto& cur : poly) {
    const double cur_d = eval(cur);
    const bool cur_in = cur_d >= -kEps;
    if (cur_in != prev_in) {
      const double denom = prev_d - cur_d;
      const double t = std::abs(denom) > 1e-12 ? std::clamp(prev_d / denom, 0.0, 1.0) : 0.0;
      out.push_back(add3(prev, scale3(sub3(cur, prev), t)));
    }
    if (cur_in) out.push_back(cur);
    prev = cur;
    prev_d = cur_d;
    prev_in = cur_in;
  }
  poly.swap(out);
}

// Sutherland-Hodgman clip a 2D+Z polygon against a regular 24-gon circumscribed around (cx, cy) with radius R
int clipPoly2DCircleApproxStack(Vec3 buf[2][32], int n, double cx, double cy, double r, int& out_slot) {
  constexpr int kSides = 24;
  constexpr double kPi = 3.14159265358979323846;
  const double apothem = r;
  int cur_slot = 0;
  for (int i = 0; i < kSides && n >= 3; ++i) {
    const double ang = (2.0 * kPi * static_cast<double>(i)) / static_cast<double>(kSides);
    const double nx = -std::cos(ang);
    const double ny = -std::sin(ang);
    const double px = cx + apothem * std::cos(ang);
    const double py = cy + apothem * std::sin(ang);

    const int nxt_slot = 1 - cur_slot;
    int out_n = 0;
    Vec3 prev = buf[cur_slot][n - 1];
    double prev_d = (prev[0] - px) * nx + (prev[1] - py) * ny;
    bool prev_in = prev_d >= -1e-7;
    for (int k = 0; k < n; ++k) {
      const Vec3& cur = buf[cur_slot][k];
      const double cur_d = (cur[0] - px) * nx + (cur[1] - py) * ny;
      const bool cur_in = cur_d >= -1e-7;
      if (cur_in != prev_in && out_n < 32) {
        const double denom = prev_d - cur_d;
        const double t = std::abs(denom) > 1e-12 ? std::clamp(prev_d / denom, 0.0, 1.0) : 0.0;
        buf[nxt_slot][out_n++] = {
            prev[0] + t * (cur[0] - prev[0]),
            prev[1] + t * (cur[1] - prev[1]),
            prev[2] + t * (cur[2] - prev[2]),
        };
      }
      if (cur_in && out_n < 32) buf[nxt_slot][out_n++] = cur;
      prev = cur;
      prev_d = cur_d;
      prev_in = cur_in;
    }
    cur_slot = nxt_slot;
    n = out_n;
  }
  out_slot = cur_slot;
  return n;
}

uint32_t applyMatteLighting(uint32_t base_rgba, const Vec3& v0, const Vec3& v1, const Vec3& v2) {
  const double base_r = static_cast<double>(base_rgba & 0xFFu);
  const double base_g = static_cast<double>((base_rgba >> 8u) & 0xFFu);
  const double base_b = static_cast<double>((base_rgba >> 16u) & 0xFFu);
  const uint32_t base_a = (base_rgba >> 24u) & 0xFFu;

  // Soft 3-point matte CAD studio lighting matching Autodesk Inventor
  static const Vec3 kKey = normalize3({0.35, 0.45, 0.82}, {0.0, 0.0, 1.0});
  static const Vec3 kFill = normalize3({-0.40, -0.20, 0.90}, {0.0, 0.0, 1.0});

  const Vec3 e1 = sub3(v1, v0);
  const Vec3 e2 = sub3(v2, v0);
  const Vec3 n = cross3(e1, e2);
  const double nlen = norm3(n);
  double diffuse = 0.88;
  if (nlen > 1e-12) {
    const Vec3 un = scale3(n, 1.0 / nlen);
    const double key_ndl = std::abs(dot3(un, kKey));
    const double fill_ndl = std::abs(dot3(un, kFill));
    diffuse = std::clamp(0.62 + 0.30 * key_ndl + 0.08 * fill_ndl, 0.62, 1.0);
  }

  const uint32_t r = static_cast<uint32_t>(std::clamp(std::lround(base_r * diffuse), 0L, 255L));
  const uint32_t g = static_cast<uint32_t>(std::clamp(std::lround(base_g * diffuse), 0L, 255L));
  const uint32_t b = static_cast<uint32_t>(std::clamp(std::lround(base_b * diffuse), 0L, 255L));
  const uint32_t a = base_a > 0 ? base_a : 255u;
  return r | (g << 8u) | (b << 16u) | (a << 24u);
}

}  // namespace

void clipTrianglesDetailCircle(std::vector<RawShadeTri>& tris,
                               const DetailClipParams& clip) {
  if (!clip.enabled || clip.radius_mm <= 1e-6 || tris.empty()) return;
  const double cx = clip.center_x_mm;
  const double cy = clip.center_y_mm;
  const double r = clip.radius_mm;
  const double r2 = r * r;

  std::vector<RawShadeTri> out;
  out.reserve(tris.size());
  Vec3 buf[2][32];
  for (const auto& t : tris) {
    const double tminx = std::min({t.x0, t.x1, t.x2});
    const double tmaxx = std::max({t.x0, t.x1, t.x2});
    const double tminy = std::min({t.y0, t.y1, t.y2});
    const double tmaxy = std::max({t.y0, t.y1, t.y2});
    if (tmaxx < cx - r || tminx > cx + r || tmaxy < cy - r || tminy > cy + r) {
      continue;
    }
    const double d0 = (t.x0 - cx) * (t.x0 - cx) + (t.y0 - cy) * (t.y0 - cy);
    const double d1 = (t.x1 - cx) * (t.x1 - cx) + (t.y1 - cy) * (t.y1 - cy);
    const double d2 = (t.x2 - cx) * (t.x2 - cx) + (t.y2 - cy) * (t.y2 - cy);
    if (d0 <= r2 && d1 <= r2 && d2 <= r2) {
      out.push_back(t);
      continue;
    }
    buf[0][0] = {t.x0, t.y0, t.z0};
    buf[0][1] = {t.x1, t.y1, t.z1};
    buf[0][2] = {t.x2, t.y2, t.z2};
    int out_slot = 0;
    const int n = clipPoly2DCircleApproxStack(buf, 3, cx, cy, r, out_slot);
    for (int k = 1; k + 1 < n; ++k) {
      const auto& a = buf[out_slot][0];
      const auto& b = buf[out_slot][k];
      const auto& c = buf[out_slot][k + 1];
      const double area2 =
          std::abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]));
      if (area2 < 1e-4) continue;
      out.push_back({a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2],
                     (a[2] + b[2] + c[2]) / 3.0, area2, t.rgba, t.entity_id, t.layer_id});
    }
  }
  tris.swap(out);
}

void applyBreakViewCompressionToTriangles(std::vector<RawShadeTri>& tris,
                                          const BreakViewParams& brk) {
  if (brk.axis == BreakAxis::None || brk.intervals.empty() || tris.empty()) return;
  const std::vector<BreakBand> bands = buildBreakBands(brk);
  if (bands.empty()) return;

  const int axis_idx = (brk.axis == BreakAxis::X) ? 0 : 1;

  auto clipBand = [&](const Vec3* src, int src_n, Vec3* dst, double bound, bool keep_greater) -> int {
    if (src_n <= 0) return 0;
    int out_n = 0;
    const auto eval = [&](const Vec3& p) -> double {
      return keep_greater ? (p[axis_idx] - bound) : (bound - p[axis_idx]);
    };
    Vec3 prev = src[src_n - 1];
    double prev_d = eval(prev);
    bool prev_in = prev_d >= -1e-7;
    for (int i = 0; i < src_n; ++i) {
      const Vec3& cur = src[i];
      const double cur_d = eval(cur);
      const bool cur_in = cur_d >= -1e-7;
      if (cur_in != prev_in && out_n < 32) {
        const double denom = prev_d - cur_d;
        const double t = std::abs(denom) > 1e-12 ? std::clamp(prev_d / denom, 0.0, 1.0) : 0.0;
        dst[out_n++] = add3(prev, scale3(sub3(cur, prev), t));
      }
      if (cur_in && out_n < 32) dst[out_n++] = cur;
      prev = cur;
      prev_d = cur_d;
      prev_in = cur_in;
    }
    return out_n;
  };

  std::vector<RawShadeTri> out;
  out.reserve(tris.size());
  Vec3 buf[2][32];
  for (const auto& t : tris) {
    const double c0 = axis_idx == 0 ? t.x0 : t.y0;
    const double c1 = axis_idx == 0 ? t.x1 : t.y1;
    const double c2 = axis_idx == 0 ? t.x2 : t.y2;
    const double tri_min = std::min({c0, c1, c2});
    const double tri_max = std::max({c0, c1, c2});

    for (const auto& b : bands) {
      if (tri_max < b.lo - 1e-7 || tri_min > b.hi + 1e-7) continue;
      int cur_slot = 0;
      int n = 3;
      buf[0][0] = {t.x0, t.y0, t.z0};
      buf[0][1] = {t.x1, t.y1, t.z1};
      buf[0][2] = {t.x2, t.y2, t.z2};
      if (std::isfinite(b.lo)) {
        n = clipBand(buf[cur_slot], n, buf[1 - cur_slot], b.lo, true);
        cur_slot = 1 - cur_slot;
      }
      if (n >= 3 && std::isfinite(b.hi)) {
        n = clipBand(buf[cur_slot], n, buf[1 - cur_slot], b.hi, false);
        cur_slot = 1 - cur_slot;
      }
      if (n < 3) continue;
      for (int i = 0; i < n; ++i) buf[cur_slot][i][axis_idx] -= b.shift;
      for (int k = 1; k + 1 < n; ++k) {
        const auto& p0 = buf[cur_slot][0];
        const auto& p1 = buf[cur_slot][k];
        const auto& p2 = buf[cur_slot][k + 1];
        const double area2 = std::abs(
            (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1]));
        if (area2 < 1e-4) continue;
        out.push_back({p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2],
                       (p0[2] + p1[2] + p2[2]) / 3.0, area2, t.rgba, t.entity_id, t.layer_id});
      }
    }
  }
  tris.swap(out);
}

void buildShadedTriangles(const ProjectionOptions& options,
                          const std::unordered_set<uint32_t>& hidden_set,
                          const std::atomic<bool>& cancel_flag,
                          std::vector<RawShadeTri>& out_tris,
                          bool /*for_zbuffer_only*/,
                          bool apply_post_clips) {
  out_tris.clear();
  if (!options.live_scene) return;
  if (cancel_flag.load(std::memory_order_relaxed)) return;

  const auto& scene = *options.live_scene;
  if (scene.instances.empty() || scene.protos.empty()) return;

  const bool large_assembly = scene.instances.size() > 300;

  // Ensure every referenced visible prototype has an adaptively meshed Poly_Triangulation
  std::unordered_set<uint32_t> needed_protos;
  for (const auto& inst : scene.instances) {
    if (hidden_set.count(inst.node_id) > 0) continue;
    if (inst.proto_id < scene.protos.size()) needed_protos.insert(inst.proto_id);
  }
  for (uint32_t pid : needed_protos) {
    if (cancel_flag.load(std::memory_order_relaxed)) return;
    ensurePrototypeMeshed(scene.protos[pid], 0.0, 0.0, large_assembly);
  }

  const double* vm = options.view_matrix.data();
  auto xform = [](const double m[16], double x, double y, double z) -> Vec3 {
    return {
        m[0] * x + m[1] * y + m[2] * z + m[3],
        m[4] * x + m[5] * y + m[6] * z + m[7],
        m[8] * x + m[9] * y + m[10] * z + m[11],
    };
  };

  // Optional true 3D section cutting planes (shared helper matching runSectionProjection)
  const auto& sec = options.section;
  const bool use_section = (sec.kind != SectionKind::None && sec.cutting_polyline.size() >= 2);
  const bool has_break = (options.break_view.axis != BreakAxis::None &&
                          !options.break_view.intervals.empty());
  const bool cull_detail = !use_section && !has_break && options.detail_clip.enabled &&
                           options.detail_clip.radius_mm > 1e-6;
  const double dcx = options.detail_clip.center_x_mm;
  const double dcy = options.detail_clip.center_y_mm;
  const double dcr = options.detail_clip.radius_mm;
  const bool sec_has_depth = sec.depth_mm > 1e-6;
  const bool is_half = (sec.kind == SectionKind::Half);
  const double sec_x_sign = sec.flip ? -1.0 : 1.0;
  std::vector<SectionPlaneSeg> sec_planes;
  SectionBasis sec_basis;
  double half_split_u = 0.0;
  if (use_section) {
    const Mat3Basis parent = orthonormalizeMatrixRows(sec.parent_view_matrix);
    sec_planes = buildSectionPlanes(parent, sec);
    sec_basis = computeSectionFrame(parent, sec_planes, sec);
    double u_cursor = 0.0;
    for (const auto& pl : sec_planes) u_cursor += pl.length;
    half_split_u = 0.5 * u_cursor;
  }
  const bool is_multi_seg = sec_planes.size() > 1;

  constexpr size_t kMaxTris = 900000;
  const size_t n_inst = scene.instances.size();

  // Pass 1: fast metadata count with AABB culling so every visible body receives a fair budget
  std::vector<uint8_t> inst_active(n_inst, 0);
  std::vector<size_t> inst_raw_tris(n_inst, 0);
  std::unordered_map<uint32_t, size_t> proto_tri_est;
  proto_tri_est.reserve(needed_protos.size());
  for (uint32_t pid : needed_protos) {
    const auto& proto = scene.protos[pid];
    if (proto.shape.IsNull()) {
      proto_tri_est[pid] = 0;
      continue;
    }
    size_t est = 0;
    try {
      for (TopExp_Explorer exp(proto.shape, TopAbs_FACE); exp.More(); exp.Next()) {
        TopLoc_Location face_loc;
        const auto tri = BRep_Tool::Triangulation(TopoDS::Face(exp.Current()), face_loc);
        if (!tri.IsNull() && tri->NbTriangles() > 0) {
          est += static_cast<size_t>(tri->NbTriangles());
        } else {
          est += 4;
        }
      }
    } catch (const Standard_Failure&) {
      est = 0;
    }
    proto_tri_est[pid] = est;
  }

  size_t total_raw_tris = 0;
  size_t visible_nonempty_count = 0;
  for (size_t idx = 0; idx < n_inst; ++idx) {
    if (cancel_flag.load(std::memory_order_relaxed)) return;
    const auto& inst = scene.instances[idx];
    if (hidden_set.count(inst.node_id) > 0 || inst.proto_id >= scene.protos.size()) continue;
    const auto& proto = scene.protos[inst.proto_id];
    if (proto.shape.IsNull()) continue;

    if ((!use_section && (options.z_cut.enabled || cull_detail)) && proto.local_bbox.valid) {
      Vec3 corners[8];
      evalInstanceWorldCorners(proto.local_bbox, inst.matrix.data(), corners);
      if (options.z_cut.enabled) {
        double zmin = corners[0][2];
        double zmax = corners[0][2];
        for (int c = 1; c < 8; ++c) {
          zmin = std::min(zmin, corners[c][2]);
          zmax = std::max(zmax, corners[c][2]);
        }
        if (zmax < options.z_cut.z_min_mm || zmin > options.z_cut.z_max_mm) continue;
      }
      if (cull_detail) {
        double pminx = std::numeric_limits<double>::infinity();
        double pmaxx = -std::numeric_limits<double>::infinity();
        double pminy = std::numeric_limits<double>::infinity();
        double pmaxy = -std::numeric_limits<double>::infinity();
        for (int c = 0; c < 8; ++c) {
          const Vec3 vp = xform(vm, corners[c][0], corners[c][1], corners[c][2]);
          pminx = std::min(pminx, vp[0]);
          pmaxx = std::max(pmaxx, vp[0]);
          pminy = std::min(pminy, vp[1]);
          pmaxy = std::max(pmaxy, vp[1]);
        }
        if (pmaxx < dcx - dcr || pminx > dcx + dcr || pmaxy < dcy - dcr || pminy > dcy + dcr) {
          continue;
        }
      }
    }

    if (use_section && !sec_planes.empty() &&
        !instanceInSectionHalfSpace(proto.local_bbox, inst.matrix.data(), sec_planes,
                                    sec_has_depth, sec.depth_mm, is_half)) {
      continue;
    }

    const size_t est = proto_tri_est[inst.proto_id];
    if (est == 0) continue;
    inst_active[idx] = 1;
    inst_raw_tris[idx] = est;
    total_raw_tris += est;
    ++visible_nonempty_count;
  }

  std::vector<size_t> inst_budget(n_inst, std::numeric_limits<size_t>::max());
  if (total_raw_tris > kMaxTris && visible_nonempty_count > 0) {
    const size_t floor_per_inst = std::max<size_t>(
        4, std::min<size_t>(24, kMaxTris / std::max<size_t>(1, visible_nonempty_count)));
    size_t sum_base = 0;
    size_t sum_excess = 0;
    for (size_t idx = 0; idx < n_inst; ++idx) {
      if (!inst_active[idx]) continue;
      const size_t b = std::min(inst_raw_tris[idx], floor_per_inst);
      inst_budget[idx] = b;
      sum_base += b;
      sum_excess += (inst_raw_tris[idx] - b);
    }
    const size_t remaining = kMaxTris > sum_base ? (kMaxTris - sum_base) : 0;
    if (remaining > 0 && sum_excess > 0) {
      for (size_t idx = 0; idx < n_inst; ++idx) {
        if (!inst_active[idx]) continue;
        const size_t excess = inst_raw_tris[idx] - inst_budget[idx];
        if (excess == 0) continue;
        const double share = static_cast<double>(excess) / static_cast<double>(sum_excess);
        const size_t extra = static_cast<size_t>(std::floor(share * static_cast<double>(remaining)));
        inst_budget[idx] = std::min(inst_raw_tris[idx], inst_budget[idx] + extra);
      }
    }
  }

  // Pass 2: parallel projection across ALL visible instances with per-face primary retention
  auto triPriorityGreater = [](const RawShadeTri& a, const RawShadeTri& b) {
    if (a.face_primary != b.face_primary) return a.face_primary;
    return a.area2 > b.area2;
  };

  std::vector<std::vector<RawShadeTri>> per_inst_tris(n_inst);
  tbb::parallel_for(tbb::blocked_range<size_t>(0, n_inst),
                    [&](const tbb::blocked_range<size_t>& range) {
                      for (size_t idx = range.begin(); idx != range.end(); ++idx) {
                        if (cancel_flag.load(std::memory_order_relaxed)) return;
                        if (!inst_active[idx]) continue;
                        const auto& inst = scene.instances[idx];
                        const auto& proto = scene.protos[inst.proto_id];
                        auto& inst_tris = per_inst_tris[idx];
                        inst_tris.reserve(std::min<size_t>(inst_raw_tris[idx], 4096));

                        auto processWorldTri = [&](const Vec3& w0, const Vec3& w1, const Vec3& w2,
                                                   auto&& pushTri) {
                          if (!use_section && options.z_cut.enabled) {
                            const double wz_min = std::min({w0[2], w1[2], w2[2]});
                            const double wz_max = std::max({w0[2], w1[2], w2[2]});
                            if (wz_max < options.z_cut.z_min_mm || wz_min > options.z_cut.z_max_mm) {
                              return;
                            }
                          }
                          if (use_section && !sec_planes.empty()) {
                            for (const auto& pl : sec_planes) {
                              if (is_half) {
                                std::vector<Vec3> uncut{w0, w1, w2};
                                clipPoly3DHalfSpace(uncut, pl.origin, pl.tangent_u,
                                                    half_split_u - pl.u_offset, false);
                                if (is_multi_seg) {
                                  clipPoly3DHalfSpace(uncut, pl.origin, pl.tangent_u, 0.0, true);
                                }
                                if (uncut.size() >= 3) {
                                  const Vec3 p0 =
                                      projectPointToSectionView(uncut[0], pl, sec_basis, sec_x_sign);
                                  for (size_t k = 1; k + 1 < uncut.size(); ++k) {
                                    pushTri(p0,
                                            projectPointToSectionView(uncut[k], pl, sec_basis, sec_x_sign),
                                            projectPointToSectionView(uncut[k + 1], pl, sec_basis, sec_x_sign));
                                  }
                                }
                                std::vector<Vec3> cut{w0, w1, w2};
                                clipPoly3DHalfSpace(cut, pl.origin, pl.normal, 0.0, true);
                                if (sec_has_depth) {
                                  clipPoly3DHalfSpace(cut, pl.origin, pl.normal, sec.depth_mm, false);
                                }
                                clipPoly3DHalfSpace(cut, pl.origin, pl.tangent_u,
                                                    half_split_u - pl.u_offset, true);
                                if (is_multi_seg) {
                                  clipPoly3DHalfSpace(cut, pl.origin, pl.tangent_u, pl.length, false);
                                }
                                if (cut.size() >= 3) {
                                  const Vec3 p0 =
                                      projectPointToSectionView(cut[0], pl, sec_basis, sec_x_sign);
                                  for (size_t k = 1; k + 1 < cut.size(); ++k) {
                                    pushTri(p0,
                                            projectPointToSectionView(cut[k], pl, sec_basis, sec_x_sign),
                                            projectPointToSectionView(cut[k + 1], pl, sec_basis, sec_x_sign));
                                  }
                                }
                              } else {
                                std::vector<Vec3> poly{w0, w1, w2};
                                clipPoly3DHalfSpace(poly, pl.origin, pl.normal, 0.0, true);
                                if (sec_has_depth) {
                                  clipPoly3DHalfSpace(poly, pl.origin, pl.normal, sec.depth_mm, false);
                                }
                                if (is_multi_seg) {
                                  clipPoly3DHalfSpace(poly, pl.origin, pl.tangent_u, 0.0, true);
                                  clipPoly3DHalfSpace(poly, pl.origin, pl.tangent_u, pl.length, false);
                                }
                                if (poly.size() < 3) continue;
                                const Vec3 p0 =
                                    projectPointToSectionView(poly[0], pl, sec_basis, sec_x_sign);
                                for (size_t k = 1; k + 1 < poly.size(); ++k) {
                                  pushTri(p0,
                                          projectPointToSectionView(poly[k], pl, sec_basis, sec_x_sign),
                                          projectPointToSectionView(poly[k + 1], pl, sec_basis, sec_x_sign));
                                }
                              }
                            }
                          } else {
                            pushTri(xform(vm, w0[0], w0[1], w0[2]),
                                    xform(vm, w1[0], w1[1], w1[2]),
                                    xform(vm, w2[0], w2[1], w2[2]));
                          }
                        };

                        try {
                          for (TopExp_Explorer exp(proto.shape, TopAbs_FACE); exp.More(); exp.Next()) {
                            const TopoDS_Face face = TopoDS::Face(exp.Current());
                            size_t best0 = std::numeric_limits<size_t>::max();
                            size_t best1 = std::numeric_limits<size_t>::max();
                            double best0_area = -1.0;
                            double best1_area = -1.0;

                            auto pushTri = [&](const Vec3& v0, const Vec3& v1, const Vec3& v2) {
                              const double area2 =
                                  std::abs((v1[0] - v0[0]) * (v2[1] - v0[1]) -
                                           (v2[0] - v0[0]) * (v1[1] - v0[1]));
                              if (area2 < 1e-6) return;
                              const uint32_t lit_rgba = applyMatteLighting(inst.rgba, v0, v1, v2);
                              const size_t ti = inst_tris.size();
                              inst_tris.push_back({v0[0], v0[1], v0[2], v1[0], v1[1], v1[2],
                                                   v2[0], v2[1], v2[2],
                                                   (v0[2] + v1[2] + v2[2]) / 3.0, area2,
                                                   lit_rgba, inst.node_id, inst.layer_id, false});
                              if (area2 > best0_area) {
                                best1 = best0;
                                best1_area = best0_area;
                                best0 = ti;
                                best0_area = area2;
                              } else if (area2 > best1_area) {
                                best1 = ti;
                                best1_area = area2;
                              }
                            };

                            try {
                              TopLoc_Location face_loc;
                              const auto tri = BRep_Tool::Triangulation(face, face_loc);
                              if (!tri.IsNull() && tri->NbTriangles() > 0 && tri->NbNodes() > 0) {
                                const gp_Trsf face_trsf = face_loc.Transformation();
                                const Standard_Integer n_tri = tri->NbTriangles();
                                const Standard_Integer n_nodes = tri->NbNodes();
                                for (Standard_Integer t = 1; t <= n_tri; ++t) {
                                  Standard_Integer n1 = 0, n2 = 0, n3 = 0;
                                  tri->Triangle(t).Get(n1, n2, n3);
                                  if (n1 < 1 || n1 > n_nodes || n2 < 1 || n2 > n_nodes ||
                                      n3 < 1 || n3 > n_nodes) {
                                    continue;
                                  }
                                  const gp_Pnt lp0 = tri->Node(n1).Transformed(face_trsf);
                                  const gp_Pnt lp1 = tri->Node(n2).Transformed(face_trsf);
                                  const gp_Pnt lp2 = tri->Node(n3).Transformed(face_trsf);
                                  const Vec3 w0 = xform(inst.matrix.data(), lp0.X(), lp0.Y(), lp0.Z());
                                  const Vec3 w1 = xform(inst.matrix.data(), lp1.X(), lp1.Y(), lp1.Z());
                                  const Vec3 w2 = xform(inst.matrix.data(), lp2.X(), lp2.Y(), lp2.Z());
                                  processWorldTri(w0, w1, w2, pushTri);
                                }
                              } else {
                                std::vector<std::array<gp_Pnt, 3>> fb_tris;
                                extractFaceFallbackTriangles(face, fb_tris);
                                for (const auto& ft : fb_tris) {
                                  const Vec3 w0 = xform(inst.matrix.data(), ft[0].X(), ft[0].Y(), ft[0].Z());
                                  const Vec3 w1 = xform(inst.matrix.data(), ft[1].X(), ft[1].Y(), ft[1].Z());
                                  const Vec3 w2 = xform(inst.matrix.data(), ft[2].X(), ft[2].Y(), ft[2].Z());
                                  processWorldTri(w0, w1, w2, pushTri);
                                }
                              }
                            } catch (const Standard_Failure&) {
                              continue;
                            }

                            if (best0 < inst_tris.size()) inst_tris[best0].face_primary = true;
                            if (best1 < inst_tris.size()) inst_tris[best1].face_primary = true;
                          }
                        } catch (const Standard_Failure&) {
                          // Skip malformed shape gracefully
                        }

                        const size_t budget = inst_budget[idx];
                        if (inst_tris.size() > budget) {
                          std::nth_element(inst_tris.begin(),
                                           inst_tris.begin() + static_cast<ptrdiff_t>(budget),
                                           inst_tris.end(), triPriorityGreater);
                          inst_tris.resize(budget);
                        }
                      }
                    });

  if (cancel_flag.load(std::memory_order_relaxed)) return;

  size_t merged_total = 0;
  for (const auto& chunk : per_inst_tris) merged_total += chunk.size();
  std::vector<RawShadeTri> tris;
  tris.reserve(merged_total);
  for (auto& chunk : per_inst_tris) {
    tris.insert(tris.end(), chunk.begin(), chunk.end());
  }

  if (apply_post_clips) {
    clipTrianglesDetailCircle(tris, options.detail_clip);
    applyBreakViewCompressionToTriangles(tris, options.break_view);
  }

  if (tris.size() > kMaxTris) {
    std::nth_element(tris.begin(), tris.begin() + static_cast<ptrdiff_t>(kMaxTris), tris.end(),
                     triPriorityGreater);
    tris.resize(kMaxTris);
  }

  out_tris = std::move(tris);
}

void extractCurvedSilhouettes(
    const ProjectionOptions& options,
    const std::unordered_set<uint32_t>& hidden_set,
    const std::atomic<bool>& cancel_flag,
    std::vector<SegmentWithZ>& out_segs_z,
    const std::unordered_set<size_t>* only_instance_indices) {
  out_segs_z.clear();
  if (options.live_scene == nullptr) return;
  if (cancel_flag.load(std::memory_order_relaxed)) return;

  const auto& scene = *options.live_scene;
  if (scene.instances.empty() || scene.protos.empty()) return;

  const bool large_assembly = scene.instances.size() > 300;
  const auto& sec = options.section;
  const bool use_section = (sec.kind != SectionKind::None && sec.cutting_polyline.size() >= 2);
  const bool sec_has_depth = sec.depth_mm > 1e-6;
  const bool is_half = (sec.kind == SectionKind::Half);
  const double sec_x_sign = sec.flip ? -1.0 : 1.0;

  std::vector<SectionPlaneSeg> sec_planes;
  SectionBasis sec_basis;
  double half_split_u = 0.0;
  if (use_section) {
    const Mat3Basis parent = orthonormalizeMatrixRows(sec.parent_view_matrix);
    sec_planes = buildSectionPlanes(parent, sec);
    sec_basis = computeSectionFrame(parent, sec_planes, sec);
    double u_cursor = 0.0;
    for (const auto& pl : sec_planes) u_cursor += pl.length;
    half_split_u = 0.5 * u_cursor;
  }
  const bool is_multi_seg = sec_planes.size() > 1;

  const bool has_break = (options.break_view.axis != BreakAxis::None &&
                          !options.break_view.intervals.empty());
  const bool cull_detail = !use_section && !has_break && options.detail_clip.enabled &&
                           options.detail_clip.radius_mm > 1e-6;
  const double dcx = options.detail_clip.center_x_mm;
  const double dcy = options.detail_clip.center_y_mm;
  const double dcr = options.detail_clip.radius_mm;
  const double* vm = options.view_matrix.data();

  // Gather active visible instances and their unique prototypes
  std::vector<size_t> active_indices;
  active_indices.reserve(only_instance_indices ? only_instance_indices->size()
                                               : scene.instances.size());
  std::unordered_set<uint32_t> needed_protos;
  for (size_t idx = 0; idx < scene.instances.size(); ++idx) {
    if (only_instance_indices != nullptr && only_instance_indices->count(idx) == 0) continue;
    const auto& inst = scene.instances[idx];
    if (hidden_set.count(inst.node_id) > 0 || inst.proto_id >= scene.protos.size()) continue;
    const auto& proto = scene.protos[inst.proto_id];
    if (proto.shape.IsNull()) continue;
    if (proto.curved_checked && !proto.has_curved_faces) continue;

    if ((!use_section && (options.z_cut.enabled || cull_detail)) && proto.local_bbox.valid) {
      Vec3 corners[8];
      evalInstanceWorldCorners(proto.local_bbox, inst.matrix.data(), corners);
      if (options.z_cut.enabled) {
        double zmin = corners[0][2];
        double zmax = corners[0][2];
        for (int c = 1; c < 8; ++c) {
          zmin = std::min(zmin, corners[c][2]);
          zmax = std::max(zmax, corners[c][2]);
        }
        if (zmax < options.z_cut.z_min_mm || zmin > options.z_cut.z_max_mm) continue;
      }
      if (cull_detail) {
        double pminx = std::numeric_limits<double>::infinity();
        double pmaxx = -std::numeric_limits<double>::infinity();
        double pminy = std::numeric_limits<double>::infinity();
        double pmaxy = -std::numeric_limits<double>::infinity();
        for (int c = 0; c < 8; ++c) {
          const Vec3 vp = transformPoint(vm, corners[c][0], corners[c][1], corners[c][2]);
          pminx = std::min(pminx, vp[0]);
          pmaxx = std::max(pmaxx, vp[0]);
          pminy = std::min(pminy, vp[1]);
          pmaxy = std::max(pmaxy, vp[1]);
        }
        if (pmaxx < dcx - dcr || pminx > dcx + dcr || pmaxy < dcy - dcr || pminy > dcy + dcr) {
          continue;
        }
      }
    }

    if (use_section && !sec_planes.empty() &&
        !instanceInSectionHalfSpace(proto.local_bbox, inst.matrix.data(), sec_planes,
                                    sec_has_depth, sec.depth_mm, is_half)) {
      continue;
    }

    active_indices.push_back(idx);
    needed_protos.insert(inst.proto_id);
  }
  if (active_indices.empty() || needed_protos.empty()) return;

  std::vector<uint32_t> proto_list(needed_protos.begin(), needed_protos.end());
  for (uint32_t pid : proto_list) {
    if (cancel_flag.load(std::memory_order_relaxed)) return;
    ensurePrototypeMeshed(scene.protos[pid], 0.0, 0.0, large_assembly);
  }

  struct CurvedProtoMesh {
    std::vector<Vec3> positions;
    std::vector<Vec3> normals;
    std::vector<std::array<uint32_t, 3>> tris;
  };

  struct WeldKey {
    int64_t x = 0;
    int64_t y = 0;
    int64_t z = 0;
    bool operator<(const WeldKey& o) const {
      if (x != o.x) return x < o.x;
      if (y != o.y) return y < o.y;
      return z < o.z;
    }
    bool operator==(const WeldKey& o) const {
      return x == o.x && y == o.y && z == o.z;
    }
  };

  // Reuse cached smooth angle-weighted curved-surface meshes or build missing ones in parallel
  std::vector<std::shared_ptr<CurvedProtoMesh>> proto_meshes(proto_list.size());
  std::vector<size_t> missing_proto_indices;
  missing_proto_indices.reserve(proto_list.size());
  for (size_t i = 0; i < proto_list.size(); ++i) {
    const auto& proto = scene.protos[proto_list[i]];
    if (proto.cached_curved_mesh) {
      proto_meshes[i] = std::static_pointer_cast<CurvedProtoMesh>(proto.cached_curved_mesh);
    } else {
      missing_proto_indices.push_back(i);
    }
  }

  if (!missing_proto_indices.empty()) {
    tbb::parallel_for(
        tbb::blocked_range<size_t>(0, missing_proto_indices.size()),
        [&](const tbb::blocked_range<size_t>& range) {
          for (size_t mi = range.begin(); mi != range.end(); ++mi) {
            if (cancel_flag.load(std::memory_order_relaxed)) return;
            const size_t pi = missing_proto_indices[mi];
            const auto& proto = scene.protos[proto_list[pi]];
            auto mesh = std::make_shared<CurvedProtoMesh>();

            struct RawCorner {
              WeldKey key;
              uint32_t tri_idx;
              uint8_t corner;
              Vec3 pos;
              Vec3 tri_n;
              double angle;
            };
            std::vector<RawCorner> corners;
            size_t tri_count = 0;

            try {
              for (TopExp_Explorer exp(proto.shape, TopAbs_FACE); exp.More(); exp.Next()) {
                const TopoDS_Face face = TopoDS::Face(exp.Current());
                try {
                  BRepAdaptor_Surface surf(face, Standard_False);
                  if (surf.GetType() == GeomAbs_Plane) continue;

                  TopLoc_Location face_loc;
                  const auto tri = BRep_Tool::Triangulation(face, face_loc);
                  if (tri.IsNull() || tri->NbTriangles() == 0 || tri->NbNodes() == 0) continue;

                  const gp_Trsf face_trsf = face_loc.Transformation();
                  const bool reversed = (face.Orientation() == TopAbs_REVERSED);
                  const Standard_Integer n_tri = tri->NbTriangles();
                  const Standard_Integer n_nodes = tri->NbNodes();

                  for (Standard_Integer t = 1; t <= n_tri; ++t) {
                    Standard_Integer n1 = 0, n2 = 0, n3 = 0;
                    tri->Triangle(t).Get(n1, n2, n3);
                    if (reversed) std::swap(n2, n3);
                    if (n1 < 1 || n1 > n_nodes || n2 < 1 || n2 > n_nodes || n3 < 1 || n3 > n_nodes) {
                      continue;
                    }
                    const gp_Pnt gp0 = tri->Node(n1).Transformed(face_trsf);
                    const gp_Pnt gp1 = tri->Node(n2).Transformed(face_trsf);
                    const gp_Pnt gp2 = tri->Node(n3).Transformed(face_trsf);
                    const Vec3 p0{gp0.X(), gp0.Y(), gp0.Z()};
                    const Vec3 p1{gp1.X(), gp1.Y(), gp1.Z()};
                    const Vec3 p2{gp2.X(), gp2.Y(), gp2.Z()};

                    const Vec3 e01 = sub3(p1, p0);
                    const Vec3 e02 = sub3(p2, p0);
                    const Vec3 raw_n = cross3(e01, e02);
                    const double nlen = norm3(raw_n);
                    if (nlen < 1e-9) continue;
                    const Vec3 tri_n = scale3(raw_n, 1.0 / nlen);

                    const Vec3 u01 = normalize3(e01, {1.0, 0.0, 0.0});
                    const Vec3 u02 = normalize3(e02, {0.0, 1.0, 0.0});
                    const Vec3 u12 = normalize3(sub3(p2, p1), {0.0, 1.0, 0.0});
                    const double a0 = std::acos(std::clamp(dot3(u01, u02), -1.0, 1.0));
                    const double a1 = std::acos(std::clamp(dot3(scale3(u01, -1.0), u12), -1.0, 1.0));
                    const double a2 = std::max(0.0, 3.14159265358979323846 - a0 - a1);

                    const uint32_t ti = static_cast<uint32_t>(tri_count++);
                    auto pushCorner = [&](uint8_t c, const Vec3& p, double ang) {
                      const WeldKey key{
                          static_cast<int64_t>(std::llround(p[0] * 100.0)),
                          static_cast<int64_t>(std::llround(p[1] * 100.0)),
                          static_cast<int64_t>(std::llround(p[2] * 100.0)),
                      };
                      corners.push_back({key, ti, c, p, tri_n, std::max(ang, 1e-6)});
                    };
                    pushCorner(0, p0, a0);
                    pushCorner(1, p1, a1);
                    pushCorner(2, p2, a2);
                  }
                } catch (const Standard_Failure&) {
                  continue;
                }
              }
            } catch (const Standard_Failure&) {
              corners.clear();
              tri_count = 0;
            }

            if (tri_count > 0) {
              std::vector<size_t> order(corners.size());
              for (size_t k = 0; k < corners.size(); ++k) order[k] = k;
              std::sort(order.begin(), order.end(), [&](size_t a, size_t b) {
                return corners[a].key < corners[b].key;
              });

              mesh->tris.resize(tri_count);
              mesh->positions.reserve(corners.size() / 3 + 16);
              mesh->normals.reserve(corners.size() / 3 + 16);

              std::vector<uint32_t> bucket;
              size_t pos = 0;
              while (pos < order.size()) {
                const WeldKey cur_key = corners[order[pos]].key;
                bucket.clear();
                while (pos < order.size() && corners[order[pos]].key == cur_key) {
                  const auto& rc = corners[order[pos]];
                  uint32_t chosen = UINT32_MAX;
                  for (uint32_t vid : bucket) {
                    const Vec3 unit_acc = normalize3(mesh->normals[vid], rc.tri_n);
                    if (dot3(rc.tri_n, unit_acc) > 0.5) {
                      mesh->normals[vid] = add3(mesh->normals[vid], scale3(rc.tri_n, rc.angle));
                      chosen = vid;
                      break;
                    }
                  }
                  if (chosen == UINT32_MAX) {
                    chosen = static_cast<uint32_t>(mesh->positions.size());
                    mesh->positions.push_back(rc.pos);
                    mesh->normals.push_back(scale3(rc.tri_n, rc.angle));
                    bucket.push_back(chosen);
                  }
                  mesh->tris[rc.tri_idx][rc.corner] = chosen;
                  ++pos;
                }
              }

              for (auto& n : mesh->normals) {
                const double len = norm3(n);
                if (len > 1e-12) {
                  n = scale3(n, 1.0 / len);
                } else {
                  n = {0.0, 0.0, 0.0};
                }
              }
            }
            proto_meshes[pi] = std::move(mesh);
          }
        });

    if (cancel_flag.load(std::memory_order_relaxed)) return;
    for (size_t pi : missing_proto_indices) {
      if (proto_meshes[pi]) {
        scene.protos[proto_list[pi]].cached_curved_mesh = proto_meshes[pi];
      }
    }
  }

  if (cancel_flag.load(std::memory_order_relaxed)) return;

  std::unordered_map<uint32_t, size_t> proto_to_mesh_idx;
  proto_to_mesh_idx.reserve(proto_list.size());
  for (size_t i = 0; i < proto_list.size(); ++i) {
    if (proto_meshes[i] && !proto_meshes[i]->tris.empty()) {
      proto_to_mesh_idx[proto_list[i]] = i;
    }
  }
  if (proto_to_mesh_idx.empty()) return;

  // Exact 3x3 inverse * d_world handles rotation, non-uniform scale, and reflection (det < 0)
  auto transformDirInverse = [](const double m[16], const Vec3& d_world) -> Vec3 {
    const double a00 = m[0], a01 = m[1], a02 = m[2];
    const double a10 = m[4], a11 = m[5], a12 = m[6];
    const double a20 = m[8], a21 = m[9], a22 = m[10];
    const double c00 = a11 * a22 - a12 * a21;
    const double c01 = a12 * a20 - a10 * a22;
    const double c02 = a10 * a21 - a11 * a20;
    const double c10 = a02 * a21 - a01 * a22;
    const double c11 = a00 * a22 - a02 * a20;
    const double c12 = a01 * a20 - a00 * a21;
    const double c20 = a01 * a12 - a02 * a11;
    const double c21 = a02 * a10 - a00 * a12;
    const double c22 = a00 * a11 - a01 * a10;
    const double det = a00 * c00 + a01 * c01 + a02 * c02;
    if (std::abs(det) < 1e-12) {
      return normalize3({
          a00 * d_world[0] + a10 * d_world[1] + a20 * d_world[2],
          a01 * d_world[0] + a11 * d_world[1] + a21 * d_world[2],
          a02 * d_world[0] + a12 * d_world[1] + a22 * d_world[2],
      }, {0.0, 0.0, 1.0});
    }
    const double inv_det = 1.0 / det;
    return normalize3({
        (c00 * d_world[0] + c10 * d_world[1] + c20 * d_world[2]) * inv_det,
        (c01 * d_world[0] + c11 * d_world[1] + c21 * d_world[2]) * inv_det,
        (c02 * d_world[0] + c12 * d_world[1] + c22 * d_world[2]) * inv_det,
    }, {0.0, 0.0, 1.0});
  };

  auto clipAlongU = [](Vec3& a, Vec3& b, const SectionPlaneSeg& pl,
                       double u_lo, double u_hi) -> bool {
    const double u0 = dot3(sub3(a, pl.origin), pl.tangent_u);
    const double u1 = dot3(sub3(b, pl.origin), pl.tangent_u);
    const double du = u1 - u0;
    if (std::abs(du) < 1e-12) {
      return u0 >= u_lo - 1e-6 && u0 <= u_hi + 1e-6;
    }
    double ta = (u_lo - u0) / du;
    double tb = (u_hi - u0) / du;
    if (ta > tb) std::swap(ta, tb);
    const double t0 = std::max(0.0, ta);
    const double t1 = std::min(1.0, tb);
    if (t1 <= t0 + 1e-9) return false;
    const Vec3 oa = a;
    const Vec3 d = sub3(b, oa);
    a = add3(oa, scale3(d, t0));
    b = add3(oa, scale3(d, t1));
    return true;
  };

  auto clipWorldZ = [](Vec3& a, Vec3& b, double z_min, double z_max, bool& out_clipped) -> bool {
    out_clipped = false;
    double t0 = 0.0;
    double t1 = 1.0;
    const double dz = b[2] - a[2];
    if (std::abs(dz) < 1e-12) {
      return a[2] >= z_min && a[2] <= z_max;
    }
    auto upd = [&](double p, double q) -> bool {
      const double r = q / p;
      if (p < 0.0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
      return true;
    };
    if (!upd(-dz, a[2] - z_min) || !upd(dz, z_max - a[2])) return false;
    if (t0 > 0.0 || t1 < 1.0) {
      out_clipped = true;
      const Vec3 oa = a;
      const Vec3 d = sub3(b, oa);
      a = add3(oa, scale3(d, t0));
      b = add3(oa, scale3(d, t1));
    }
    return true;
  };

  const Vec3 normal_view_w = normalize3({vm[8], vm[9], vm[10]}, {0.0, 0.0, 1.0});

  std::vector<std::vector<SegmentWithZ>> per_active(active_indices.size());
  tbb::parallel_for(
      tbb::blocked_range<size_t>(0, active_indices.size()),
      [&](const tbb::blocked_range<size_t>& range) {
        thread_local std::vector<double> f;
        for (size_t ai = range.begin(); ai != range.end(); ++ai) {
          if (cancel_flag.load(std::memory_order_relaxed)) return;
          const auto& inst = scene.instances[active_indices[ai]];
          auto mit = proto_to_mesh_idx.find(inst.proto_id);
          if (mit == proto_to_mesh_idx.end()) continue;
          const auto& mesh = *proto_meshes[mit->second];
          auto& out_vec = per_active[ai];

          auto runPass = [&](const Vec3& view_w, const SectionPlaneSeg* sec_pl) {
            const Vec3 d_local = transformDirInverse(inst.matrix.data(), view_w);
            f.resize(mesh.normals.size());
            for (size_t v = 0; v < mesh.normals.size(); ++v) {
              f[v] = dot3(mesh.normals[v], d_local);
            }

            for (const auto& tri : mesh.tris) {
              double fa = f[tri[0]];
              double fb = f[tri[1]];
              double fc = f[tri[2]];
              if (std::max({std::abs(fa), std::abs(fb), std::abs(fc)}) < 1e-3) continue;
              if (fa == 0.0) fa = 1e-9;
              if (fb == 0.0) fb = 1e-9;
              if (fc == 0.0) fc = 1e-9;
              if ((fa > 0.0 && fb > 0.0 && fc > 0.0) || (fa < 0.0 && fb < 0.0 && fc < 0.0)) {
                continue;
              }

              Vec3 hits[2]{};
              int nh = 0;
              auto checkEdge = [&](uint32_t i0, double f0, uint32_t i1, double f1) {
                if (nh >= 2) return;
                if ((f0 > 0.0 && f1 < 0.0) || (f0 < 0.0 && f1 > 0.0)) {
                  const double t = f0 / (f0 - f1);
                  const Vec3& p0 = mesh.positions[i0];
                  const Vec3& p1 = mesh.positions[i1];
                  hits[nh++] = add3(p0, scale3(sub3(p1, p0), t));
                }
              };
              checkEdge(tri[0], fa, tri[1], fb);
              checkEdge(tri[1], fb, tri[2], fc);
              checkEdge(tri[2], fc, tri[0], fa);
              if (nh < 2) continue;

              const Vec3 w0 = transformPoint(inst.matrix.data(), hits[0][0], hits[0][1], hits[0][2]);
              const Vec3 w1 = transformPoint(inst.matrix.data(), hits[1][0], hits[1][1], hits[1][2]);

              if (sec_pl != nullptr) {
                auto emitSec = [&](const Vec3& a3, const Vec3& b3) {
                  const Vec3 pr0 = projectPointToSectionView(a3, *sec_pl, sec_basis, sec_x_sign);
                  const Vec3 pr1 = projectPointToSectionView(b3, *sec_pl, sec_basis, sec_x_sign);
                  const double dx = pr1[0] - pr0[0];
                  const double dy = pr1[1] - pr0[1];
                  if ((dx * dx + dy * dy) < 1e-4) return;
                  format::Segment2DRecord seg{};
                  seg.x0 = pr0[0];
                  seg.y0 = pr0[1];
                  seg.x1 = pr1[0];
                  seg.y1 = pr1[1];
                  seg.rgba = inst.rgba;
                  seg.layer_id = inst.layer_id;
                  seg.entity_id = inst.node_id;
                  seg.style_flags = format::kStyleFlagSilhouette | (3u << format::kStyleLineweightShift);
                  out_vec.push_back({seg, pr0[2], pr1[2], 0.0, 0.0});
                };

                if (is_half) {
                  Vec3 uw0 = w0, uw1 = w1;
                  if (clipAlongU(uw0, uw1, *sec_pl, is_multi_seg ? 0.0 : -1e12,
                                 half_split_u - sec_pl->u_offset)) {
                    emitSec(uw0, uw1);
                  }
                  Vec3 cw0 = w0, cw1 = w1;
                  if (clipSegmentAgainstHalfSpace(cw0, cw1, sec_pl->origin, sec_pl->normal, 0.0,
                                                  sec_has_depth, sec.depth_mm) &&
                      clipAlongU(cw0, cw1, *sec_pl, half_split_u - sec_pl->u_offset,
                                 is_multi_seg ? sec_pl->length : 1e12)) {
                    emitSec(cw0, cw1);
                  }
                } else {
                  Vec3 cw0 = w0, cw1 = w1;
                  if (!clipSegmentAgainstHalfSpace(cw0, cw1, sec_pl->origin, sec_pl->normal, 0.0,
                                                   sec_has_depth, sec.depth_mm)) {
                    continue;
                  }
                  if (is_multi_seg && !clipAlongU(cw0, cw1, *sec_pl, 0.0, sec_pl->length)) {
                    continue;
                  }
                  emitSec(cw0, cw1);
                }
              } else {
                Vec3 cw0 = w0, cw1 = w1;
                bool cut_clipped = false;
                if (options.z_cut.enabled) {
                  if (!clipWorldZ(cw0, cw1, options.z_cut.z_min_mm, options.z_cut.z_max_mm,
                                  cut_clipped)) {
                    continue;
                  }
                }
                const Vec3 v0 = transformPoint(vm, cw0[0], cw0[1], cw0[2]);
                const Vec3 v1 = transformPoint(vm, cw1[0], cw1[1], cw1[2]);
                const double dx = v1[0] - v0[0];
                const double dy = v1[1] - v0[1];
                if ((dx * dx + dy * dy) < 1e-4) continue;
                format::Segment2DRecord seg{};
                seg.x0 = v0[0];
                seg.y0 = v0[1];
                seg.x1 = v1[0];
                seg.y1 = v1[1];
                seg.rgba = inst.rgba;
                seg.layer_id = inst.layer_id;
                seg.entity_id = inst.node_id;
                seg.style_flags = format::kStyleFlagSilhouette |
                                  (3u << format::kStyleLineweightShift);
                (void)cut_clipped;
                out_vec.push_back({seg, v0[2], v1[2], 0.0, 0.0});
              }
            }
          };

          if (use_section && !sec_planes.empty()) {
            for (const auto& pl : sec_planes) {
              runPass(scale3(pl.normal, -1.0), &pl);
            }
          } else {
            runPass(normal_view_w, nullptr);
          }
        }
      });

  if (cancel_flag.load(std::memory_order_relaxed)) return;

  size_t total = 0;
  for (const auto& chunk : per_active) total += chunk.size();
  out_segs_z.reserve(total);
  for (auto& chunk : per_active) {
    out_segs_z.insert(out_segs_z.end(), chunk.begin(), chunk.end());
  }
}

void classifyHiddenSegmentsWithZBuffer(
    std::vector<SegmentWithZ>& segs_with_z,
    const std::vector<RawShadeTri>& tris,
    std::vector<format::Segment2DRecord>& out_segments) {
  out_segments.clear();
  if (segs_with_z.empty()) return;
  if (tris.empty()) {
    out_segments.reserve(segs_with_z.size());
    for (const auto& s : segs_with_z) out_segments.push_back(s.seg);
    return;
  }

  double min_x = std::numeric_limits<double>::infinity();
  double min_y = std::numeric_limits<double>::infinity();
  double max_x = -std::numeric_limits<double>::infinity();
  double max_y = -std::numeric_limits<double>::infinity();
  double min_z = std::numeric_limits<double>::infinity();
  double max_z = -std::numeric_limits<double>::infinity();

  for (const auto& t : tris) {
    min_x = std::min({min_x, t.x0, t.x1, t.x2});
    min_y = std::min({min_y, t.y0, t.y1, t.y2});
    max_x = std::max({max_x, t.x0, t.x1, t.x2});
    max_y = std::max({max_y, t.y0, t.y1, t.y2});
    min_z = std::min({min_z, t.z0, t.z1, t.z2});
    max_z = std::max({max_z, t.z0, t.z1, t.z2});
  }
  for (const auto& s : segs_with_z) {
    min_x = std::min({min_x, s.seg.x0, s.seg.x1});
    min_y = std::min({min_y, s.seg.y0, s.seg.y1});
    max_x = std::max({max_x, s.seg.x0, s.seg.x1});
    max_y = std::max({max_y, s.seg.y0, s.seg.y1});
    min_z = std::min({min_z, s.z0, s.z1});
    max_z = std::max({max_z, s.z0, s.z1});
  }

  const double raw_w = std::max(max_x - min_x, 1e-3);
  const double raw_h = std::max(max_y - min_y, 1e-3);
  const double pad_x = raw_w * 0.02;
  const double pad_y = raw_h * 0.02;
  min_x -= pad_x; max_x += pad_x;
  min_y -= pad_y; max_y += pad_y;
  const double span_x = max_x - min_x;
  const double span_y = max_y - min_y;
  const double z_span = std::max(max_z - min_z, 1.0);

  constexpr int kRes = 2048;
  const double scale = static_cast<double>(kRes - 1) / std::max(span_x, span_y);
  const int W = std::clamp(static_cast<int>(std::ceil(span_x * scale)) + 1, 16, kRes);
  const int H = std::clamp(static_cast<int>(std::ceil(span_y * scale)) + 1, 16, kRes);

  const float neg_inf = -std::numeric_limits<float>::infinity();
  std::vector<float> zbuf(static_cast<size_t>(W) * static_cast<size_t>(H), neg_inf);
  std::vector<uint32_t> ebuf(static_cast<size_t>(W) * static_cast<size_t>(H), 0u);

  for (const auto& t : tris) {
    const double sx0 = (t.x0 - min_x) * scale;
    const double sy0 = (t.y0 - min_y) * scale;
    const double sx1 = (t.x1 - min_x) * scale;
    const double sy1 = (t.y1 - min_y) * scale;
    const double sx2 = (t.x2 - min_x) * scale;
    const double sy2 = (t.y2 - min_y) * scale;

    const double denom = (sy1 - sy2) * (sx0 - sx2) + (sx2 - sx1) * (sy0 - sy2);
    if (std::abs(denom) < 1e-4) continue;
    const double inv_d = 1.0 / denom;

    const int ix0 = std::clamp(static_cast<int>(std::floor(std::min({sx0, sx1, sx2}))), 0, W - 1);
    const int ix1 = std::clamp(static_cast<int>(std::ceil(std::max({sx0, sx1, sx2}))), 0, W - 1);
    const int iy0 = std::clamp(static_cast<int>(std::floor(std::min({sy0, sy1, sy2}))), 0, H - 1);
    const int iy1 = std::clamp(static_cast<int>(std::ceil(std::max({sy0, sy1, sy2}))), 0, H - 1);
    if (static_cast<int64_t>(ix1 - ix0 + 1) * static_cast<int64_t>(iy1 - iy0 + 1) >
        static_cast<int64_t>(kRes) * static_cast<int64_t>(kRes)) {
      continue;
    }

    for (int py = iy0; py <= iy1; ++py) {
      const double y = static_cast<double>(py) + 0.5;
      const size_t row_off = static_cast<size_t>(py) * static_cast<size_t>(W);
      for (int px = ix0; px <= ix1; ++px) {
        const double x = static_cast<double>(px) + 0.5;
        const double w0 = ((sy1 - sy2) * (x - sx2) + (sx2 - sx1) * (y - sy2)) * inv_d;
        if (w0 < -1e-4) continue;
        const double w1 = ((sy2 - sy0) * (x - sx2) + (sx0 - sx2) * (y - sy2)) * inv_d;
        if (w1 < -1e-4) continue;
        const double w2 = 1.0 - w0 - w1;
        if (w2 < -1e-4) continue;

        const float z = static_cast<float>(w0 * t.z0 + w1 * t.z1 + w2 * t.z2);
        const size_t idx = row_off + static_cast<size_t>(px);
        if (z > zbuf[idx]) {
          zbuf[idx] = z;
          ebuf[idx] = t.entity_id;
        }
      }
    }
  }

  const double px_mm = 1.0 / std::max(scale, 1e-9);
  const double base_bias = std::clamp(std::max(z_span * 0.0012, px_mm * 0.6), 0.25, 6.0);
  const double same_bias_edge = std::clamp(std::max(base_bias * 2.5, px_mm * 2.0), 0.6, 16.0);
  const double same_bias_sil = std::clamp(std::max(base_bias * 4.5, px_mm * 5.0), 2.0, 40.0);
  out_segments.reserve(segs_with_z.size() + segs_with_z.size() / 4);

  auto isSampleHidden = [&](double wx, double wy, double wz,
                            uint32_t entity_id, bool is_silhouette) -> bool {
    const int cx = std::clamp(static_cast<int>(std::floor((wx - min_x) * scale)), 0, W - 1);
    const int cy = std::clamp(static_cast<int>(std::floor((wy - min_y) * scale)), 0, H - 1);
    // 1) Center pixel empty -> sample is unoccluded (prevents hiding silhouette edges against background)
    const size_t cidx = static_cast<size_t>(cy) * static_cast<size_t>(W) + static_cast<size_t>(cx);
    if (zbuf[cidx] == neg_inf) return false;

    static constexpr int kCrossDx[5] = {0, -1, 1, 0, 0};
    static constexpr int kCrossDy[5] = {0, 0, 0, -1, 1};

    // 2) Open-air boundary guard for thin cables & silhouettes belonging to the front-most entity
    if (ebuf[cidx] == entity_id) {
      for (int k = 1; k < 5; ++k) {
        const int px = cx + kCrossDx[k];
        const int py = cy + kCrossDy[k];
        if (px < 0 || px >= W || py < 0 || py >= H) return false;
        const size_t idx = static_cast<size_t>(py) * static_cast<size_t>(W) + static_cast<size_t>(px);
        if (zbuf[idx] == neg_inf) return false;
      }
    }

    // 3) 3x3 same-entity check prevents self-occlusion acne on front edges and grazing curved silhouettes
    const double same_bias = is_silhouette ? same_bias_sil : same_bias_edge;
    for (int dy = -1; dy <= 1; ++dy) {
      const int py = cy + dy;
      if (py < 0 || py >= H) continue;
      const size_t row_off = static_cast<size_t>(py) * static_cast<size_t>(W);
      for (int dx = -1; dx <= 1; ++dx) {
        const int px = cx + dx;
        if (px < 0 || px >= W) continue;
        const size_t idx = row_off + static_cast<size_t>(px);
        if (ebuf[idx] == entity_id && wz + same_bias >= static_cast<double>(zbuf[idx])) {
          return false;
        }
      }
    }

    // 4) 4-connected cross check against any front surface (ignores diagonal 1-px louver slits)
    for (int k = 0; k < 5; ++k) {
      const int px = cx + kCrossDx[k];
      const int py = cy + kCrossDy[k];
      if (px < 0 || px >= W || py < 0 || py >= H) continue;
      const size_t idx = static_cast<size_t>(py) * static_cast<size_t>(W) + static_cast<size_t>(px);
      const float dz = zbuf[idx];
      if (dz != neg_inf && wz + base_bias >= static_cast<double>(dz)) return false;
    }
    return true;
  };

  const size_t n_segs = segs_with_z.size();
  const size_t n_chunks = std::min<size_t>(std::max<size_t>(1, n_segs / 256), 128);
  const size_t chunk_size = (n_segs + n_chunks - 1) / n_chunks;
  std::vector<std::vector<format::Segment2DRecord>> per_chunk(n_chunks);

  tbb::parallel_for(tbb::blocked_range<size_t>(0, n_chunks),
                    [&](const tbb::blocked_range<size_t>& range) {
                      for (size_t ci = range.begin(); ci != range.end(); ++ci) {
                        const size_t begin = ci * chunk_size;
                        const size_t end = std::min(n_segs, begin + chunk_size);
                        if (begin >= end) continue;
                        auto& chunk_out = per_chunk[ci];
                        chunk_out.reserve((end - begin) + (end - begin) / 4);

                        for (size_t si = begin; si < end; ++si) {
                          const auto& swz = segs_with_z[si];
                          const auto& s = swz.seg;
                          if ((s.style_flags & format::kStyleFlagSectionCut) != 0) {
                            chunk_out.push_back(s);
                            continue;
                          }
                          const bool is_sil = (s.style_flags & format::kStyleFlagSilhouette) != 0;
                          const double len_px = std::hypot((s.x1 - s.x0) * scale, (s.y1 - s.y0) * scale);
                          const int samples = std::clamp(static_cast<int>(std::ceil(len_px / 4.0)), 3, 32);

                          bool run_hidden = isSampleHidden(
                              s.x0 + 0.5 / static_cast<double>(samples) * (s.x1 - s.x0),
                              s.y0 + 0.5 / static_cast<double>(samples) * (s.y1 - s.y0),
                              swz.z0 + 0.5 / static_cast<double>(samples) * (swz.z1 - swz.z0),
                              s.entity_id,
                              is_sil);
                          int run_start = 0;

                          for (int i = 1; i < samples; ++i) {
                            const double tm = (static_cast<double>(i) + 0.5) / static_cast<double>(samples);
                            const bool h = isSampleHidden(
                                s.x0 + tm * (s.x1 - s.x0),
                                s.y0 + tm * (s.y1 - s.y0),
                                swz.z0 + tm * (swz.z1 - swz.z0),
                                s.entity_id,
                                is_sil);
                            if (h != run_hidden) {
                              const double t0 = static_cast<double>(run_start) / static_cast<double>(samples);
                              const double t1 = static_cast<double>(i) / static_cast<double>(samples);
                              format::Segment2DRecord piece = s;
                              piece.x0 = s.x0 + t0 * (s.x1 - s.x0);
                              piece.y0 = s.y0 + t0 * (s.y1 - s.y0);
                              piece.x1 = s.x0 + t1 * (s.x1 - s.x0);
                              piece.y1 = s.y0 + t1 * (s.y1 - s.y0);
                              if (run_hidden) piece.style_flags |= format::kStyleFlagHidden;
                              else piece.style_flags &= ~format::kStyleFlagHidden;
                              chunk_out.push_back(piece);
                              run_start = i;
                              run_hidden = h;
                            }
                          }

                          const double t0 = static_cast<double>(run_start) / static_cast<double>(samples);
                          format::Segment2DRecord piece = s;
                          piece.x0 = s.x0 + t0 * (s.x1 - s.x0);
                          piece.y0 = s.y0 + t0 * (s.y1 - s.y0);
                          piece.x1 = s.x1;
                          piece.y1 = s.y1;
                          if (run_hidden) piece.style_flags |= format::kStyleFlagHidden;
                          else piece.style_flags &= ~format::kStyleFlagHidden;
                          chunk_out.push_back(piece);
                        }
                      }
                    });

  size_t total_out = 0;
  for (const auto& c : per_chunk) total_out += c.size();
  out_segments.reserve(total_out);
  for (const auto& c : per_chunk) {
    out_segments.insert(out_segments.end(), c.begin(), c.end());
  }
}

void writeShadedMeshFromTriangles(uint32_t view_id,
                                  std::vector<RawShadeTri>& tris,
                                  const std::filesystem::path& output_ed2d_path) {
  const std::filesystem::path shade_path = output_ed2d_path.string() + ".shade";
  if (tris.empty()) {
    std::error_code rm_ec;
    std::filesystem::remove(shade_path, rm_ec);
    return;
  }

  double min_x = std::numeric_limits<double>::infinity();
  double min_y = std::numeric_limits<double>::infinity();
  double max_x = -std::numeric_limits<double>::infinity();
  double max_y = -std::numeric_limits<double>::infinity();
  double min_z = std::numeric_limits<double>::infinity();
  double max_z = -std::numeric_limits<double>::infinity();
  std::vector<std::pair<float, uint32_t>> order;
  order.reserve(tris.size());
  for (size_t i = 0; i < tris.size(); ++i) {
    const auto& t = tris[i];
    min_x = std::min({min_x, t.x0, t.x1, t.x2});
    min_y = std::min({min_y, t.y0, t.y1, t.y2});
    max_x = std::max({max_x, t.x0, t.x1, t.x2});
    max_y = std::max({max_y, t.y0, t.y1, t.y2});
    min_z = std::min({min_z, t.z0, t.z1, t.z2});
    max_z = std::max({max_z, t.z0, t.z1, t.z2});
    order.emplace_back(static_cast<float>(t.z_avg), static_cast<uint32_t>(i));
  }

  // Always preserve back-to-front painter's order (used by PDF/SVG shaded export & runtime translucency overrides)
  // while sorting compact 8-byte index pairs instead of moving 88-byte RawShadeTri structs.
  std::sort(order.begin(), order.end(),
            [](const std::pair<float, uint32_t>& a, const std::pair<float, uint32_t>& b) {
              return a.first < b.first;
            });

  const double ox = 0.5 * (min_x + max_x);
  const double oy = 0.5 * (min_y + max_y);
  const double z_span = std::max(max_z - min_z, 1e-6);
  auto normZ = [&](double z) -> float {
    // 0.0 = nearest (max_z), 1.0 = farthest (min_z)
    return static_cast<float>(std::clamp((max_z - z) / z_span, 0.0, 1.0));
  };

  ShadeHeader hdr{};
  std::memcpy(hdr.magic, "EDSH", 4);
  hdr.version = 2;
  hdr.view_id = view_id;
  hdr.triangle_count = static_cast<uint32_t>(tris.size());
  hdr.origin_x_mm = ox;
  hdr.origin_y_mm = oy;

  std::vector<ShadeTriRecordV2> packed;
  packed.reserve(tris.size());
  for (const auto& entry : order) {
    const auto& t = tris[entry.second];
    packed.push_back({
        static_cast<float>(t.x0 - ox), static_cast<float>(t.y0 - oy), normZ(t.z0),
        static_cast<float>(t.x1 - ox), static_cast<float>(t.y1 - oy), normZ(t.z1),
        static_cast<float>(t.x2 - ox), static_cast<float>(t.y2 - oy), normZ(t.z2),
        t.rgba, t.entity_id, t.layer_id,
    });
  }

  const std::filesystem::path tmp_path = makeUniqueTempPath(shade_path);
  {
    std::ofstream ofs(tmp_path, std::ios::binary | std::ios::trunc);
    if (!ofs.is_open()) return;
    ofs.write(reinterpret_cast<const char*>(&hdr), sizeof(hdr));
    ofs.write(reinterpret_cast<const char*>(packed.data()),
              static_cast<std::streamsize>(packed.size() * sizeof(ShadeTriRecordV2)));
    ofs.flush();
    if (!ofs.good()) return;
  }
  std::error_code ec;
  std::filesystem::rename(tmp_path, shade_path, ec);
}

void writeShadedMeshCompanion(const ProjectionOptions& options,
                              const std::unordered_set<uint32_t>& hidden_set,
                              const std::filesystem::path& output_ed2d_path,
                              const std::atomic<bool>& cancel_flag) {
  std::vector<RawShadeTri> tris;
  buildShadedTriangles(options, hidden_set, cancel_flag, tris);
  if (cancel_flag.load(std::memory_order_relaxed)) return;
  writeShadedMeshFromTriangles(options.view_id, tris, output_ed2d_path);
}

}  // namespace drawtool::detail
