#include "projection_postprocess.hpp"

#include <BRepBndLib.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRep_Tool.hxx>
#include <Bnd_Box.hxx>
#include <Poly_Triangulation.hxx>
#include <Standard_Failure.hxx>
#include <TopAbs_ShapeEnum.hxx>
#include <TopExp_Explorer.hxx>
#include <TopLoc_Location.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Face.hxx>
#include <gp_Pnt.hxx>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <fstream>
#include <limits>
#include <map>
#include <unordered_map>
#include <utility>

namespace drawtool::detail {
namespace {

using Vec3 = std::array<double, 3>;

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

      if (closed && poly.size() >= 3 && std::abs(computePolygonArea(poly)) > 1e-2) {
        CutSectionLoop loop;
        loop.node_id = node_id;
        loop.rgba = rgba;
        loop.points = std::move(poly);
        loops.push_back(std::move(loop));
      }
    }
  }
  return loops;
}

}  // namespace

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
  try {
    out_trsf.SetValues(
        m[0], m[1], m[2], m[3],
        m[4], m[5], m[6], m[7],
        m[8], m[9], m[10], m[11]);
    return true;
  } catch (const Standard_Failure&) {
    try {
      const Mat3Basis b = orthonormalizeMatrixRows(m);
      out_trsf.SetValues(
          b.u[0], b.u[1], b.u[2], m[3],
          b.v[0], b.v[1], b.v[2], m[7],
          b.w[0], b.w[1], b.w[2], m[11]);
      return true;
    } catch (const Standard_Failure&) {
      return false;
    }
  }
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

void ensurePrototypeMeshed(const TopoDS_Shape& shape,
                           double lin_def,
                           double ang_def) {
  if (shape.IsNull()) return;
  bool needs_mesh = false;
  for (TopExp_Explorer exp(shape, TopAbs_FACE); exp.More(); exp.Next()) {
    TopLoc_Location loc;
    auto tri = BRep_Tool::Triangulation(TopoDS::Face(exp.Current()), loc);
    if (tri.IsNull() || tri->NbTriangles() == 0) {
      needs_mesh = true;
      break;
    }
  }
  if (!needs_mesh) return;
  double eff_lin = lin_def;
  if (eff_lin <= 0.0) {
    double diag = 500.0;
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
    eff_lin = std::clamp(diag * 0.004, 0.25, 25.0);
  }
  const double eff_ang = std::max(0.1, ang_def > 0.0 ? ang_def : 0.35);
  try {
    BRepMesh_IncrementalMesh mesher(shape, std::max(0.05, eff_lin),
                                    Standard_False, eff_ang,
                                    Standard_True);
    (void)mesher;
  } catch (const Standard_Failure&) {
    // Graceful skip if an individual face fails meshing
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
        shift += (iv.end_mm - iv.start_mm) - gap;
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

bool runSectionProjection(const CachedScene& scene,
                          const ProjectionOptions& options,
                          const std::unordered_set<uint32_t>& hidden_set,
                          const std::atomic<bool>& cancel_flag,
                          std::vector<format::Segment2DRecord>& out_segments,
                          std::vector<CutSectionLoop>& out_cut_loops,
                          std::string& out_cut_loops_json,
                          bool& out_cancelled) {
  out_segments.clear();
  out_cut_loops.clear();
  out_cut_loops_json.clear();
  out_cancelled = false;

  const auto& sec = options.section;
  if (sec.kind == SectionKind::None || sec.cutting_polyline.size() < 2) {
    return false;
  }

  const Mat3Basis parent = orthonormalizeMatrixRows(sec.parent_view_matrix);
  const double ptx = sec.parent_view_matrix[3];
  const double pty = sec.parent_view_matrix[7];
  const double ptz = sec.parent_view_matrix[11];

  auto parentToWorld = [&](double px, double py) -> Vec3 {
    // Inverse of parent view transform assuming zero elevation on cutting line
    return add3(add3(scale3(parent.u, px - ptx), scale3(parent.v, py - pty)),
                scale3(parent.w, -ptz));
  };

  struct SectionPlaneSeg {
    Vec3 origin;
    Vec3 tangent_u;
    Vec3 normal;
    Vec3 up_v;
    double length;
    double u_offset;
  };

  std::vector<SectionPlaneSeg> planes;
  double u_cursor = 0.0;
  for (size_t i = 0; i + 1 < sec.cutting_polyline.size(); ++i) {
    const auto& p0 = sec.cutting_polyline[i];
    const auto& p1 = sec.cutting_polyline[i + 1];
    const double dx = p1[0] - p0[0];
    const double dy = p1[1] - p0[1];
    const double len = std::hypot(dx, dy);
    if (len < 1e-6) continue;

    Vec3 o = parentToWorld(p0[0], p0[1]);
    Vec3 tw = normalize3(add3(scale3(parent.u, dx), scale3(parent.v, dy)), parent.u);
    Vec3 nw = normalize3(cross3(tw, parent.w), parent.v);
    if (sec.flip) {
      nw = scale3(nw, -1.0);
    }
    planes.push_back({o, tw, nw, parent.w, len, u_cursor});
    u_cursor += len;
  }

  if (planes.empty()) return false;

  const bool is_multi_seg = planes.size() > 1;
  const bool has_depth = sec.depth_mm > 1e-6;
  const bool is_half = (sec.kind == SectionKind::Half);
  const double half_split_u = 0.5 * u_cursor;
  const double x_sign = sec.flip ? -1.0 : 1.0;

  std::map<std::pair<uint32_t, uint32_t>, std::vector<RawCutSeg2D>> cut_groups;

  // 1) Zero-TKBO cut-face intersection using lazy Poly_Triangulation on live_scene
  if (options.live_scene != nullptr) {
    if (options.on_progress) {
      options.on_progress(15.0f, "Meshing visible prototypes for section cut...");
    }
    std::unordered_set<uint32_t> meshed_protos;
    for (const auto& inst : options.live_scene->instances) {
      if (cancel_flag.load(std::memory_order_relaxed)) {
        out_cancelled = true;
        return true;
      }
      if (hidden_set.count(inst.node_id) > 0) continue;
      if (inst.proto_id >= options.live_scene->protos.size()) continue;
      if (meshed_protos.insert(inst.proto_id).second) {
        ensurePrototypeMeshed(options.live_scene->protos[inst.proto_id].shape);
      }
    }

    if (options.on_progress) {
      options.on_progress(45.0f, "Intersecting cutting plane with triangles...");
    }

    for (const auto& inst : options.live_scene->instances) {
      if (cancel_flag.load(std::memory_order_relaxed)) {
        out_cancelled = true;
        return true;
      }
      if (hidden_set.count(inst.node_id) > 0) continue;
      if (inst.proto_id >= options.live_scene->protos.size()) continue;

      const auto& proto = options.live_scene->protos[inst.proto_id];
      gp_Trsf inst_trsf;
      if (!makeInstanceTrsf(inst.matrix, inst_trsf)) continue;

      auto& group = cut_groups[{inst.node_id, inst.rgba}];

      for (TopExp_Explorer exp(proto.shape, TopAbs_FACE); exp.More(); exp.Next()) {
        TopLoc_Location face_loc;
        auto tri = BRep_Tool::Triangulation(TopoDS::Face(exp.Current()), face_loc);
        if (tri.IsNull() || tri->NbTriangles() == 0) continue;

        const gp_Trsf face_to_world = inst_trsf * face_loc.Transformation();
        const Standard_Integer nb_tris = tri->NbTriangles();

        for (Standard_Integer ti = 1; ti <= nb_tris; ++ti) {
          Standard_Integer i1 = 0, i2 = 0, i3 = 0;
          tri->Triangle(ti).Get(i1, i2, i3);
          const gp_Pnt p1 = tri->Node(i1).Transformed(face_to_world);
          const gp_Pnt p2 = tri->Node(i2).Transformed(face_to_world);
          const gp_Pnt p3 = tri->Node(i3).Transformed(face_to_world);
          const Vec3 v0{p1.X(), p1.Y(), p1.Z()};
          const Vec3 v1{p2.X(), p2.Y(), p2.Z()};
          const Vec3 v2{p3.X(), p3.Y(), p3.Z()};

          for (const auto& pl : planes) {
            Vec3 hp0{}, hp1{};
            if (!intersectTriangleWithPlane(v0, v1, v2, pl.origin, pl.normal,
                                            hp0, hp1)) {
              continue;
            }
            std::array<double, 2> q0{
                dot3(sub3(hp0, pl.origin), pl.tangent_u),
                dot3(sub3(hp0, pl.origin), pl.up_v),
            };
            std::array<double, 2> q1{
                dot3(sub3(hp1, pl.origin), pl.tangent_u),
                dot3(sub3(hp1, pl.origin), pl.up_v),
            };
            if (is_multi_seg) {
              if (!clip2DSegmentU(q0, q1, 0.0, pl.length)) continue;
            }
            q0[0] += pl.u_offset;
            q1[0] += pl.u_offset;

            if (is_half) {
              if (!clip2DSegmentU(q0, q1, half_split_u, 1e12)) continue;
            }

            q0[0] *= x_sign;
            q1[0] *= x_sign;

            group.push_back({q0, q1});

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
            out_segments.push_back(seg);
          }
        }
      }
    }
  }

  // 2) Project background 3D edges behind the cut plane (cached edges work even without live_scene)
  if (options.on_progress) {
    options.on_progress(75.0f, "Projecting section background edges...");
  }
  for (const auto& inst : scene.instances) {
    if (cancel_flag.load(std::memory_order_relaxed)) {
      out_cancelled = true;
      return true;
    }
    if (hidden_set.count(inst.node_id) > 0) continue;
    if (inst.proto_id >= scene.protos.size()) continue;

    const auto& proto = scene.protos[inst.proto_id];
    const uint32_t end_edge = proto.edge_start + proto.edge_count;
    for (uint32_t e = proto.edge_start; e < end_edge && e < scene.edges.size(); ++e) {
      const auto& edge = scene.edges[e];
      const Vec3 orig_w0 = transformPoint(inst.matrix, edge.p0[0], edge.p0[1], edge.p0[2]);
      const Vec3 orig_w1 = transformPoint(inst.matrix, edge.p1[0], edge.p1[1], edge.p1[2]);

      for (const auto& pl : planes) {
        Vec3 w0 = orig_w0;
        Vec3 w1 = orig_w1;

        if (!is_half) {
          if (!clipSegmentAgainstHalfSpace(w0, w1, pl.origin, pl.normal, 0.0,
                                           has_depth, sec.depth_mm)) {
            continue;
          }
        }

        std::array<double, 2> q0{
            dot3(sub3(w0, pl.origin), pl.tangent_u),
            dot3(sub3(w0, pl.origin), pl.up_v),
        };
        std::array<double, 2> q1{
            dot3(sub3(w1, pl.origin), pl.tangent_u),
            dot3(sub3(w1, pl.origin), pl.up_v),
        };

        if (is_multi_seg) {
          if (!clip2DSegmentU(q0, q1, 0.0, pl.length)) continue;
        }
        q0[0] += pl.u_offset;
        q1[0] += pl.u_offset;

        if (is_half) {
          // For Half section, keep full exterior on u < half_split_u and sectioned half on u >= half_split_u
          std::array<double, 2> uncut0 = q0;
          std::array<double, 2> uncut1 = q1;
          if (clip2DSegmentU(uncut0, uncut1, -1e12, half_split_u)) {
            const double dx = uncut1[0] - uncut0[0];
            const double dy = uncut1[1] - uncut0[1];
            if ((dx * dx + dy * dy) >= 1e-4) {
              format::Segment2DRecord seg{};
              seg.x0 = uncut0[0] * x_sign;
              seg.y0 = uncut0[1];
              seg.x1 = uncut1[0] * x_sign;
              seg.y1 = uncut1[1];
              seg.rgba = inst.rgba;
              seg.layer_id = inst.layer_id;
              seg.entity_id = inst.node_id;
              seg.style_flags = 3u << format::kStyleLineweightShift;
              out_segments.push_back(seg);
            }
          }

          Vec3 cw0 = orig_w0;
          Vec3 cw1 = orig_w1;
          if (!clipSegmentAgainstHalfSpace(cw0, cw1, pl.origin, pl.normal, 0.0,
                                           has_depth, sec.depth_mm)) {
            continue;
          }
          std::array<double, 2> cq0{
              pl.u_offset + dot3(sub3(cw0, pl.origin), pl.tangent_u),
              dot3(sub3(cw0, pl.origin), pl.up_v),
          };
          std::array<double, 2> cq1{
              pl.u_offset + dot3(sub3(cw1, pl.origin), pl.tangent_u),
              dot3(sub3(cw1, pl.origin), pl.up_v),
          };
          if (!clip2DSegmentU(cq0, cq1, half_split_u, 1e12)) continue;
          q0 = cq0;
          q1 = cq1;
        }

        const double dx = q1[0] - q0[0];
        const double dy = q1[1] - q0[1];
        if ((dx * dx + dy * dy) < 1e-4) continue;

        format::Segment2DRecord seg{};
        seg.x0 = q0[0] * x_sign;
        seg.y0 = q0[1];
        seg.x1 = q1[0] * x_sign;
        seg.y1 = q1[1];
        seg.rgba = inst.rgba;
        seg.layer_id = inst.layer_id;
        seg.entity_id = inst.node_id;
        seg.style_flags = 3u << format::kStyleLineweightShift;
        out_segments.push_back(seg);
      }
    }
  }

  out_cut_loops = stitchCutLoops(cut_groups);
  out_cut_loops_json = serializeCutLoopsJson(out_cut_loops);
  return true;
}

std::string serializeCutLoopsJson(const std::vector<CutSectionLoop>& loops) {
  nlohmann::json arr = nlohmann::json::array();
  for (const auto& loop : loops) {
    nlohmann::json pts = nlohmann::json::array();
    for (const auto& p : loop.points) {
      pts.push_back({p[0], p[1]});
    }
    arr.push_back({
        {"nodeId", loop.node_id},
        {"rgba", loop.rgba},
        {"points", std::move(pts)},
    });
  }
  return arr.dump();
}

void dedupAndWriteEd2d(uint32_t view_id,
                       std::vector<format::Segment2DRecord>& segments,
                       const std::filesystem::path& output_ed2d_path,
                       ProjectionResult& result,
                       double elapsed_ms) {
  std::unordered_set<DedupSegKey, DedupSegKeyHash> seen;
  seen.reserve(segments.size());

  std::vector<format::Segment2DRecord> deduped;
  deduped.reserve(segments.size());

  double min_x = std::numeric_limits<double>::infinity();
  double min_y = std::numeric_limits<double>::infinity();
  double max_x = -std::numeric_limits<double>::infinity();
  double max_y = -std::numeric_limits<double>::infinity();

  for (const auto& s : segments) {
    const double dx = s.x1 - s.x0;
    const double dy = s.y1 - s.y0;
    if ((dx * dx + dy * dy) < 1e-4) continue;
    if (!seen.insert(makeDedupKey(s)).second) continue;

    min_x = std::min({min_x, s.x0, s.x1});
    min_y = std::min({min_y, s.y0, s.y1});
    max_x = std::max({max_x, s.x0, s.x1});
    max_y = std::max({max_y, s.y0, s.y1});
    deduped.push_back(s);
  }

  // Draw order: hidden edges first, visible edges next, section-cut edges on top so solid lines always paint cleanly over coincident dashes
  std::stable_sort(deduped.begin(), deduped.end(),
                   [](const format::Segment2DRecord& a, const format::Segment2DRecord& b) {
                     const bool ah = (a.style_flags & format::kStyleFlagHidden) != 0;
                     const bool bh = (b.style_flags & format::kStyleFlagHidden) != 0;
                     if (ah != bh) return ah;
                     const bool as = (a.style_flags & format::kStyleFlagSectionCut) != 0;
                     const bool bs = (b.style_flags & format::kStyleFlagSectionCut) != 0;
                     return !as && bs;
                   });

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
  const std::filesystem::path tmp_path = output_ed2d_path.string() + ".tmp";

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

// Sutherland-Hodgman clip a 2D+Z triangle against a regular 24-gon circumscribed around (cx, cy) with radius R
void clipPoly2DCircleApprox(std::vector<Vec3>& poly, double cx, double cy, double r) {
  constexpr int kSides = 24;
  constexpr double kPi = 3.14159265358979323846;
  const double apothem = r;
  for (int i = 0; i < kSides && poly.size() >= 3; ++i) {
    const double ang = (2.0 * kPi * static_cast<double>(i)) / static_cast<double>(kSides);
    const double nx = -std::cos(ang);
    const double ny = -std::sin(ang);
    const double px = cx + apothem * std::cos(ang);
    const double py = cy + apothem * std::sin(ang);

    std::vector<Vec3> out;
    out.reserve(poly.size() + 2);
    Vec3 prev = poly.back();
    double prev_d = (prev[0] - px) * nx + (prev[1] - py) * ny;
    bool prev_in = prev_d >= -1e-7;
    for (const auto& cur : poly) {
      const double cur_d = (cur[0] - px) * nx + (cur[1] - py) * ny;
      const bool cur_in = cur_d >= -1e-7;
      if (cur_in != prev_in) {
        const double denom = prev_d - cur_d;
        const double t = std::abs(denom) > 1e-12 ? std::clamp(prev_d / denom, 0.0, 1.0) : 0.0;
        out.push_back({
            prev[0] + t * (cur[0] - prev[0]),
            prev[1] + t * (cur[1] - prev[1]),
            prev[2] + t * (cur[2] - prev[2]),
        });
      }
      if (cur_in) out.push_back(cur);
      prev = cur;
      prev_d = cur_d;
      prev_in = cur_in;
    }
    poly.swap(out);
  }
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

void buildShadedTriangles(const ProjectionOptions& options,
                          const std::unordered_set<uint32_t>& hidden_set,
                          const std::atomic<bool>& cancel_flag,
                          std::vector<RawShadeTri>& out_tris,
                          bool /*for_zbuffer_only*/) {
  out_tris.clear();
  if (!options.live_scene) return;
  if (cancel_flag.load(std::memory_order_relaxed)) return;

  const auto& scene = *options.live_scene;
  if (scene.instances.empty() || scene.protos.empty()) return;

  // Ensure every referenced visible prototype has an adaptively meshed Poly_Triangulation
  std::unordered_set<uint32_t> needed_protos;
  for (const auto& inst : scene.instances) {
    if (hidden_set.count(inst.node_id) > 0) continue;
    if (inst.proto_id < scene.protos.size()) needed_protos.insert(inst.proto_id);
  }
  for (uint32_t pid : needed_protos) {
    if (cancel_flag.load(std::memory_order_relaxed)) return;
    ensurePrototypeMeshed(scene.protos[pid].shape, 0.0, 0.35);
  }

  const double* vm = options.view_matrix.data();
  auto xform = [](const double m[16], double x, double y, double z) -> Vec3 {
    return {
        m[0] * x + m[1] * y + m[2] * z + m[3],
        m[4] * x + m[5] * y + m[6] * z + m[7],
        m[8] * x + m[9] * y + m[10] * z + m[11],
    };
  };

  // Optional true 3D section cutting planes (matching runSectionProjection)
  struct ShadeSectionPlane {
    Vec3 origin;
    Vec3 tangent_u;
    Vec3 normal;
    Vec3 up_v;
    double length;
    double u_offset;
  };
  const auto& sec = options.section;
  const bool use_section = (sec.kind != SectionKind::None && sec.cutting_polyline.size() >= 2);
  const bool sec_has_depth = sec.depth_mm > 1e-6;
  const double sec_x_sign = sec.flip ? -1.0 : 1.0;
  std::vector<ShadeSectionPlane> sec_planes;
  if (use_section) {
    const Mat3Basis parent = orthonormalizeMatrixRows(sec.parent_view_matrix);
    const double ptx = sec.parent_view_matrix[3];
    const double pty = sec.parent_view_matrix[7];
    const double ptz = sec.parent_view_matrix[11];
    auto parentToWorld = [&](double px, double py) -> Vec3 {
      return add3(add3(scale3(parent.u, px - ptx), scale3(parent.v, py - pty)),
                  scale3(parent.w, -ptz));
    };
    double u_cursor = 0.0;
    for (size_t i = 0; i + 1 < sec.cutting_polyline.size(); ++i) {
      const auto& p0 = sec.cutting_polyline[i];
      const auto& p1 = sec.cutting_polyline[i + 1];
      const double dx = p1[0] - p0[0];
      const double dy = p1[1] - p0[1];
      const double len = std::hypot(dx, dy);
      if (len < 1e-6) continue;
      Vec3 o = parentToWorld(p0[0], p0[1]);
      Vec3 tw = normalize3(add3(scale3(parent.u, dx), scale3(parent.v, dy)), parent.u);
      Vec3 nw = normalize3(cross3(tw, parent.w), parent.v);
      if (sec.flip) nw = scale3(nw, -1.0);
      sec_planes.push_back({o, tw, nw, parent.w, len, u_cursor});
      u_cursor += len;
    }
  }
  const bool is_multi_seg = sec_planes.size() > 1;

  const bool use_detail = options.detail_clip.enabled && options.detail_clip.radius_mm > 1e-6;
  const double det_cx = options.detail_clip.center_x_mm;
  const double det_cy = options.detail_clip.center_y_mm;
  const double det_r = options.detail_clip.radius_mm;
  const double det_r2 = det_r * det_r;

  const bool use_break = options.break_view.axis != BreakAxis::None &&
                         !options.break_view.intervals.empty();
  auto shiftBreakCoord = [&](double coord) -> double {
    double shift = 0.0;
    for (const auto& iv : options.break_view.intervals) {
      const double lo = std::min(iv.start_mm, iv.end_mm);
      const double hi = std::max(iv.start_mm, iv.end_mm);
      const double span = hi - lo;
      if (span > options.break_view.gap_mm && coord > hi) {
        shift += (span - options.break_view.gap_mm);
      }
    }
    return coord - shift;
  };

  constexpr size_t kMaxTris = 600000;
  constexpr size_t kCollectCap = 1200000;

  std::vector<RawShadeTri> tris;
  tris.reserve(8192);

  auto emitProjectedTri = [&](const Vec3& p0, const Vec3& p1, const Vec3& p2,
                              uint32_t base_rgba, uint32_t node_id, uint32_t layer_id) {
    if (tris.size() >= kCollectCap) return;

    Vec3 v0 = p0, v1 = p1, v2 = p2;
    if (use_break) {
      if (options.break_view.axis == BreakAxis::X) {
        v0[0] = shiftBreakCoord(v0[0]);
        v1[0] = shiftBreakCoord(v1[0]);
        v2[0] = shiftBreakCoord(v2[0]);
      } else {
        v0[1] = shiftBreakCoord(v0[1]);
        v1[1] = shiftBreakCoord(v1[1]);
        v2[1] = shiftBreakCoord(v2[1]);
      }
    }

    if (use_detail) {
      const double tminx = std::min({v0[0], v1[0], v2[0]});
      const double tmaxx = std::max({v0[0], v1[0], v2[0]});
      const double tminy = std::min({v0[1], v1[1], v2[1]});
      const double tmaxy = std::max({v0[1], v1[1], v2[1]});
      if (tmaxx < det_cx - det_r || tminx > det_cx + det_r ||
          tmaxy < det_cy - det_r || tminy > det_cy + det_r) {
        return;
      }
      const double d0 = (v0[0] - det_cx) * (v0[0] - det_cx) + (v0[1] - det_cy) * (v0[1] - det_cy);
      const double d1 = (v1[0] - det_cx) * (v1[0] - det_cx) + (v1[1] - det_cy) * (v1[1] - det_cy);
      const double d2 = (v2[0] - det_cx) * (v2[0] - det_cx) + (v2[1] - det_cy) * (v2[1] - det_cy);
      if (d0 > det_r2 || d1 > det_r2 || d2 > det_r2) {
        const uint32_t lit_rgba = applyMatteLighting(base_rgba, v0, v1, v2);
        std::vector<Vec3> poly{v0, v1, v2};
        clipPoly2DCircleApprox(poly, det_cx, det_cy, det_r);
        for (size_t k = 1; k + 1 < poly.size() && tris.size() < kCollectCap; ++k) {
          const auto& a = poly[0];
          const auto& b = poly[k];
          const auto& c = poly[k + 1];
          const double area2 = std::abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]));
          if (area2 < 1e-4) continue;
          tris.push_back({a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2],
                          (a[2] + b[2] + c[2]) / 3.0, area2, lit_rgba, node_id, layer_id});
        }
        return;
      }
    }

    const double area2 = std::abs((v1[0] - v0[0]) * (v2[1] - v0[1]) - (v2[0] - v0[0]) * (v1[1] - v0[1]));
    if (area2 < 1e-4) return;
    const uint32_t lit_rgba = applyMatteLighting(base_rgba, v0, v1, v2);
    tris.push_back({v0[0], v0[1], v0[2], v1[0], v1[1], v1[2], v2[0], v2[1], v2[2],
                    (v0[2] + v1[2] + v2[2]) / 3.0, area2, lit_rgba, node_id, layer_id});
  };

  for (const auto& inst : scene.instances) {
    if (cancel_flag.load(std::memory_order_relaxed)) return;
    if (hidden_set.count(inst.node_id) > 0 || inst.proto_id >= scene.protos.size()) continue;
    const auto& proto = scene.protos[inst.proto_id];
    if (proto.shape.IsNull()) continue;

    for (TopExp_Explorer exp(proto.shape, TopAbs_FACE); exp.More(); exp.Next()) {
      TopLoc_Location face_loc;
      const auto tri = BRep_Tool::Triangulation(TopoDS::Face(exp.Current()), face_loc);
      if (tri.IsNull() || tri->NbTriangles() == 0) continue;
      const gp_Trsf face_trsf = face_loc.Transformation();
      const Standard_Integer n_tri = tri->NbTriangles();

      for (Standard_Integer t = 1; t <= n_tri; ++t) {
        if (tris.size() >= kCollectCap) break;
        Standard_Integer n1 = 0, n2 = 0, n3 = 0;
        tri->Triangle(t).Get(n1, n2, n3);
        const gp_Pnt lp0 = tri->Node(n1).Transformed(face_trsf);
        const gp_Pnt lp1 = tri->Node(n2).Transformed(face_trsf);
        const gp_Pnt lp2 = tri->Node(n3).Transformed(face_trsf);

        const Vec3 w0 = xform(inst.matrix.data(), lp0.X(), lp0.Y(), lp0.Z());
        const Vec3 w1 = xform(inst.matrix.data(), lp1.X(), lp1.Y(), lp1.Z());
        const Vec3 w2 = xform(inst.matrix.data(), lp2.X(), lp2.Y(), lp2.Z());

        if (options.z_cut.enabled) {
          const double wz_min = std::min({w0[2], w1[2], w2[2]});
          const double wz_max = std::max({w0[2], w1[2], w2[2]});
          if (wz_max < options.z_cut.z_min_mm || wz_min > options.z_cut.z_max_mm) continue;
        }

        if (use_section && !sec_planes.empty()) {
          for (const auto& pl : sec_planes) {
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
            auto toSecView = [&](const Vec3& wp) -> Vec3 {
              const Vec3 rel = sub3(wp, pl.origin);
              const double u = (dot3(rel, pl.tangent_u) + pl.u_offset) * sec_x_sign;
              const double v = dot3(rel, pl.up_v);
              const double d = dot3(rel, pl.normal);
              return {u, v, -d};  // Larger z = closer to cut plane (viewer)
            };
            const Vec3 p0 = toSecView(poly[0]);
            for (size_t k = 1; k + 1 < poly.size(); ++k) {
              emitProjectedTri(p0, toSecView(poly[k]), toSecView(poly[k + 1]),
                               inst.rgba, inst.node_id, inst.layer_id);
            }
          }
        } else {
          const Vec3 v0 = xform(vm, w0[0], w0[1], w0[2]);
          const Vec3 v1 = xform(vm, w1[0], w1[1], w1[2]);
          const Vec3 v2 = xform(vm, w2[0], w2[1], w2[2]);
          emitProjectedTri(v0, v1, v2, inst.rgba, inst.node_id, inst.layer_id);
        }
      }
      if (tris.size() >= kCollectCap) break;
    }
    if (tris.size() >= kCollectCap) break;
  }

  // Area-prioritized budget: NEVER drop random triangles via stride; keep largest faces!
  if (tris.size() > kMaxTris) {
    std::nth_element(tris.begin(), tris.begin() + static_cast<ptrdiff_t>(kMaxTris), tris.end(),
                     [](const RawShadeTri& a, const RawShadeTri& b) { return a.area2 > b.area2; });
    tris.resize(kMaxTris);
  }

  out_tris = std::move(tris);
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

  constexpr int kRes = 1536;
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

  const double base_bias = std::max(1.0, z_span * 0.003);
  out_segments.reserve(segs_with_z.size() + segs_with_z.size() / 4);

  auto isSampleHidden = [&](double wx, double wy, double wz, uint32_t entity_id) -> bool {
    const int cx = std::clamp(static_cast<int>(std::floor((wx - min_x) * scale)), 0, W - 1);
    const int cy = std::clamp(static_cast<int>(std::floor((wy - min_y) * scale)), 0, H - 1);
    // If ANY pixel in the 3x3 neighborhood shows this edge unoccluded, keep sample visible (prevents edge acne)
    for (int dy = -1; dy <= 1; ++dy) {
      const int py = cy + dy;
      if (py < 0 || py >= H) continue;
      const size_t row_off = static_cast<size_t>(py) * static_cast<size_t>(W);
      for (int dx = -1; dx <= 1; ++dx) {
        const int px = cx + dx;
        if (px < 0 || px >= W) continue;
        const size_t idx = row_off + static_cast<size_t>(px);
        const float dz = zbuf[idx];
        if (dz == neg_inf) return false;
        const double bias = (ebuf[idx] == entity_id) ? (base_bias * 2.5) : base_bias;
        if (wz + bias >= static_cast<double>(dz)) return false;
      }
    }
    return true;
  };

  for (const auto& swz : segs_with_z) {
    const auto& s = swz.seg;
    if ((s.style_flags & format::kStyleFlagSectionCut) != 0) {
      out_segments.push_back(s);
      continue;
    }
    const double len_px = std::hypot((s.x1 - s.x0) * scale, (s.y1 - s.y0) * scale);
    const int samples = std::clamp(static_cast<int>(std::ceil(len_px / 6.0)), 3, 12);

    bool run_hidden = isSampleHidden(
        s.x0 + 0.5 / static_cast<double>(samples) * (s.x1 - s.x0),
        s.y0 + 0.5 / static_cast<double>(samples) * (s.y1 - s.y0),
        swz.z0 + 0.5 / static_cast<double>(samples) * (swz.z1 - swz.z0),
        s.entity_id);
    int run_start = 0;

    for (int i = 1; i < samples; ++i) {
      const double tm = (static_cast<double>(i) + 0.5) / static_cast<double>(samples);
      const bool h = isSampleHidden(
          s.x0 + tm * (s.x1 - s.x0),
          s.y0 + tm * (s.y1 - s.y0),
          swz.z0 + tm * (swz.z1 - swz.z0),
          s.entity_id);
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
        out_segments.push_back(piece);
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
    out_segments.push_back(piece);
  }
}

void writeShadedMeshFromTriangles(uint32_t view_id,
                                  std::vector<RawShadeTri>& tris,
                                  const std::filesystem::path& output_ed2d_path) {
  if (tris.empty()) return;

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

  // Painter's order: farthest (smallest view Z) first -> nearest last (for clean translucent blending)
  std::sort(tris.begin(), tris.end(),
            [](const RawShadeTri& a, const RawShadeTri& b) { return a.z_avg < b.z_avg; });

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
  for (const auto& t : tris) {
    packed.push_back({
        static_cast<float>(t.x0 - ox), static_cast<float>(t.y0 - oy), normZ(t.z0),
        static_cast<float>(t.x1 - ox), static_cast<float>(t.y1 - oy), normZ(t.z1),
        static_cast<float>(t.x2 - ox), static_cast<float>(t.y2 - oy), normZ(t.z2),
        t.rgba, t.entity_id, t.layer_id,
    });
  }

  const std::filesystem::path shade_path = output_ed2d_path.string() + ".shade";
  const std::filesystem::path tmp_path = shade_path.string() + ".tmp";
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
  if (cancel_flag.load(std::memory_order_relaxed) || tris.empty()) return;
  writeShadedMeshFromTriangles(options.view_id, tris, output_ed2d_path);
}

}  // namespace drawtool::detail
