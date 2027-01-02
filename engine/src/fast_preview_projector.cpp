#include "cad_engine/projection_pipeline.hpp"
#include "projection_postprocess.hpp"

#include <tbb/blocked_range.h>
#include <tbb/parallel_for.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <unordered_set>
#include <vector>

namespace drawtool {
namespace {

struct Point3D {
  double x, y, z;
};

inline Point3D transformPoint(const double m[16], double x, double y, double z) {
  return {
      m[0] * x + m[1] * y + m[2] * z + m[3],
      m[4] * x + m[5] * y + m[6] * z + m[7],
      m[8] * x + m[9] * y + m[10] * z + m[11],
  };
}

inline void multiplyMatrix4x4(const double a[16], const double b[16], double out[16]) {
  for (int r = 0; r < 4; ++r) {
    for (int c = 0; c < 4; ++c) {
      out[r * 4 + c] =
          a[r * 4 + 0] * b[0 * 4 + c] +
          a[r * 4 + 1] * b[1 * 4 + c] +
          a[r * 4 + 2] * b[2 * 4 + c] +
          a[r * 4 + 3] * b[3 * 4 + c];
    }
  }
}

// Clips a 3D world-space segment against [z_min, z_max].
// Sets clipped=true if either endpoint was truncated by the horizontal cut plane.
inline bool clipSegmentZ(Point3D& a,
                         Point3D& b,
                         double z_min,
                         double z_max,
                         bool& out_clipped) {
  out_clipped = false;
  double t0 = 0.0;
  double t1 = 1.0;
  const double dz = b.z - a.z;

  if (std::abs(dz) < 1e-12) {
    if (a.z < z_min || a.z > z_max) return false;
    return true;
  }

  double p_min = -dz;
  double q_min = a.z - z_min;
  double p_max = dz;
  double q_max = z_max - a.z;

  auto updateClip = [&](double p, double q) -> bool {
    double r = q / p;
    if (p < 0.0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };

  if (!updateClip(p_min, q_min) || !updateClip(p_max, q_max)) {
    return false;
  }

  if (t0 > 0.0 || t1 < 1.0) {
    out_clipped = true;
    Point3D orig_a = a;
    Point3D orig_b = b;
    a = {
        orig_a.x + t0 * (orig_b.x - orig_a.x),
        orig_a.y + t0 * (orig_b.y - orig_a.y),
        orig_a.z + t0 * (orig_b.z - orig_a.z),
    };
    b = {
        orig_a.x + t1 * (orig_b.x - orig_a.x),
        orig_a.y + t1 * (orig_b.y - orig_a.y),
        orig_a.z + t1 * (orig_b.z - orig_a.z),
    };
  }
  return true;
}

class FastPreviewProjector final : public IProjector {
 public:
  ProjectionResult projectToBuffer(
      const CachedScene& scene,
      const ProjectionOptions& options,
      const std::filesystem::path& output_ed2d_path,
      const std::atomic<bool>& cancel_flag) const override {
    const auto t_start = std::chrono::steady_clock::now();
    ProjectionResult result;

    if (cancel_flag.load(std::memory_order_relaxed)) {
      result.ok = true;
      result.cancelled = true;
      return result;
    }

    const auto hidden_set = detail::buildHiddenNodeSet(scene, options.hidden_node_ids);

    std::vector<format::Segment2DRecord> all_segments;
    std::vector<detail::RawShadeTri> shaded_tris;
    bool built_shade = false;

    if (options.section.kind != SectionKind::None &&
        options.section.cutting_polyline.size() >= 2) {
      bool cancelled = false;
      detail::runSectionProjection(scene, options, hidden_set, cancel_flag,
                                   all_segments, result.cut_loops,
                                   result.cut_loops_json, cancelled,
                                   options.live_scene != nullptr ? &shaded_tris : nullptr);
      built_shade = (options.live_scene != nullptr);
      if (cancelled || cancel_flag.load(std::memory_order_relaxed)) {
        result.ok = true;
        result.cancelled = true;
        return result;
      }
    } else {
      const size_t n_inst = scene.instances.size();
      const bool use_zbuf = (options.live_scene != nullptr);
      std::vector<std::vector<format::Segment2DRecord>> per_instance(use_zbuf ? 0 : n_inst);
      std::vector<std::vector<detail::SegmentWithZ>> per_instance_z(use_zbuf ? n_inst : 0);
      const double* view_mat = options.view_matrix.data();

      tbb::parallel_for(tbb::blocked_range<size_t>(0, n_inst),
                        [&](const tbb::blocked_range<size_t>& range) {
                          for (size_t idx = range.begin(); idx != range.end(); ++idx) {
                            if (cancel_flag.load(std::memory_order_relaxed)) return;
                            const auto& inst = scene.instances[idx];
                            if (hidden_set.count(inst.node_id) > 0) continue;
                            if (inst.proto_id >= scene.protos.size()) continue;
                            const auto& proto = scene.protos[inst.proto_id];

                            double combined[16]{};
                            if (!options.z_cut.enabled) {
                              multiplyMatrix4x4(view_mat, inst.matrix, combined);
                            }

                            if (use_zbuf) {
                              per_instance_z[idx].reserve(proto.edge_count);
                            } else {
                              per_instance[idx].reserve(proto.edge_count);
                            }

                            const uint32_t end_edge = proto.edge_start + proto.edge_count;
                            for (uint32_t e = proto.edge_start;
                                 e < end_edge && e < scene.edges.size(); ++e) {
                              const auto& edge = scene.edges[e];
                              if (use_zbuf && (edge.flags & format::kEdgeFlagSeam) != 0) {
                                continue;
                              }
                              Point3D v0{};
                              Point3D v1{};
                              bool cut_clipped = false;

                              if (options.z_cut.enabled) {
                                Point3D w0 = transformPoint(inst.matrix, edge.p0[0],
                                                            edge.p0[1], edge.p0[2]);
                                Point3D w1 = transformPoint(inst.matrix, edge.p1[0],
                                                            edge.p1[1], edge.p1[2]);
                                if (!clipSegmentZ(w0, w1, options.z_cut.z_min_mm,
                                                  options.z_cut.z_max_mm, cut_clipped)) {
                                  continue;
                                }
                                v0 = transformPoint(view_mat, w0.x, w0.y, w0.z);
                                v1 = transformPoint(view_mat, w1.x, w1.y, w1.z);
                              } else {
                                v0 = transformPoint(combined, edge.p0[0], edge.p0[1], edge.p0[2]);
                                v1 = transformPoint(combined, edge.p1[0], edge.p1[1], edge.p1[2]);
                              }

                              const double dx = v1.x - v0.x;
                              const double dy = v1.y - v0.y;
                              if ((dx * dx + dy * dy) < 1e-4) {
                                continue;
                              }

                              format::Segment2DRecord seg{};
                              seg.x0 = v0.x;
                              seg.y0 = v0.y;
                              seg.x1 = v1.x;
                              seg.y1 = v1.y;
                              seg.rgba = inst.rgba;
                              seg.layer_id = inst.layer_id;
                              seg.entity_id = inst.node_id;
                              // Default ISO lineweight index 3 (0.25 mm); avoid kStyleFlagSectionCut on Z-cut clipped edges so Z-buffer occlusion still runs
                              seg.style_flags = (3u << format::kStyleLineweightShift);
                              if (use_zbuf) {
                                per_instance_z[idx].push_back({seg, v0.z, v1.z, 0.0, 0.0});
                              } else {
                                per_instance[idx].push_back(seg);
                              }
                            }
                          }
                        });

      if (cancel_flag.load(std::memory_order_relaxed)) {
        result.ok = true;
        result.cancelled = true;
        return result;
      }

      if (use_zbuf) {
        size_t total_segments = 0;
        for (const auto& chunk : per_instance_z) total_segments += chunk.size();
        std::vector<detail::SegmentWithZ> segs_z;
        segs_z.reserve(total_segments);
        for (auto& chunk : per_instance_z) {
          segs_z.insert(segs_z.end(), chunk.begin(), chunk.end());
        }
        // Build triangles in raw projected coordinates so Z-buffer classification matches segs_z
        detail::buildShadedTriangles(options, hidden_set, cancel_flag, shaded_tris,
                                     false, /*apply_post_clips=*/false);
        built_shade = true;

        // Add smooth marching silhouettes for curved/swept STEP faces (pipes, hoses, cylinders)
        if (!cancel_flag.load(std::memory_order_relaxed)) {
          std::vector<detail::SegmentWithZ> sil_segs_z;
          detail::extractCurvedSilhouettes(options, hidden_set, cancel_flag, sil_segs_z);
          if (!sil_segs_z.empty()) {
            segs_z.insert(segs_z.end(), sil_segs_z.begin(), sil_segs_z.end());
          }
        }

        // Pre-clip to a padded detail circle before Z-buffer rasterization so the full 2048x2048
        // depth buffer focuses on the detail region instead of the whole assembly.
        // Skip when break compression is active because detail_clip coordinates are in compressed space.
        const bool has_break = (options.break_view.axis != BreakAxis::None &&
                                !options.break_view.intervals.empty());
        if (!has_break && options.detail_clip.enabled && options.detail_clip.radius_mm > 1e-6) {
          const double dcx = options.detail_clip.center_x_mm;
          const double dcy = options.detail_clip.center_y_mm;
          const double pad_r = options.detail_clip.radius_mm * 1.08;
          const double pad_r2 = pad_r * pad_r;
          std::vector<detail::SegmentWithZ> clipped_z;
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
            detail::SegmentWithZ ns = swz;
            ns.seg.x0 = s.x0 + t0 * dx;
            ns.seg.y0 = s.y0 + t0 * dy;
            ns.seg.x1 = s.x0 + t1 * dx;
            ns.seg.y1 = s.y0 + t1 * dy;
            ns.z0 = swz.z0 + t0 * (swz.z1 - swz.z0);
            ns.z1 = swz.z0 + t1 * (swz.z1 - swz.z0);
            clipped_z.push_back(ns);
          }
          segs_z.swap(clipped_z);
          detail::clipTrianglesDetailCircle(shaded_tris, {true, dcx, dcy, pad_r});
        }

        if (!cancel_flag.load(std::memory_order_relaxed) && !shaded_tris.empty()) {
          detail::classifyHiddenSegmentsWithZBuffer(segs_z, shaded_tris, all_segments);
        } else {
          all_segments.reserve(segs_z.size());
          for (const auto& s : segs_z) all_segments.push_back(s.seg);
        }
      } else {
        size_t total_segments = 0;
        for (const auto& chunk : per_instance) total_segments += chunk.size();
        all_segments.reserve(total_segments);
        for (auto& chunk : per_instance) {
          all_segments.insert(all_segments.end(), chunk.begin(), chunk.end());
        }
      }

      if (options.z_cut.enabled && options.live_scene != nullptr &&
          !cancel_flag.load(std::memory_order_relaxed)) {
        detail::extractZCutLoops(options, hidden_set, cancel_flag,
                                 result.cut_loops, result.cut_loops_json);
      }
    }

    // Apply break compression BEFORE detail circular clip so detail views taken on a break view
    // clip accurately against the break-compressed coordinates.
    detail::applyBreakViewCompression(all_segments, options.break_view);
    detail::clipSegmentsDetailCircle(all_segments, options.detail_clip);
    if (!result.cut_loops.empty() && options.break_view.axis != BreakAxis::None &&
        !options.break_view.intervals.empty()) {
      detail::applyBreakViewCompressionToCutLoops(result.cut_loops, options.break_view);
      result.cut_loops_json = detail::serializeCutLoopsJson(result.cut_loops);
    }
    if (built_shade) {
      detail::applyBreakViewCompressionToTriangles(shaded_tris, options.break_view);
      detail::clipTrianglesDetailCircle(shaded_tris, options.detail_clip);
    }

    const auto t_end = std::chrono::steady_clock::now();
    const double elapsed_ms =
        std::chrono::duration<double, std::milli>(t_end - t_start).count();
    detail::dedupAndWriteEd2d(options.view_id, all_segments, output_ed2d_path,
                              result, elapsed_ms);
    if (result.ok && !result.cancelled) {
      if (options.live_scene != nullptr) {
        if (built_shade) {
          detail::writeShadedMeshFromTriangles(options.view_id, shaded_tris, output_ed2d_path);
        } else {
          detail::writeShadedMeshCompanion(options, hidden_set, output_ed2d_path,
                                           cancel_flag);
        }
      } else {
        std::error_code rm_ec;
        std::filesystem::remove(output_ed2d_path.string() + ".shade", rm_ec);
      }
    }
    return result;
  }
};

}  // namespace

ProjectionResult projectSceneToEd2d(const CachedScene& scene,
                                    const ProjectionOptions& options,
                                    const std::filesystem::path& output_ed2d_path,
                                    const std::atomic<bool>& cancel_flag) {
  if (options.tier == ProjectionTier::HlrPoly) {
    return PolyHlrProjector{}.projectToBuffer(scene, options, output_ed2d_path,
                                              cancel_flag);
  }
  if (options.tier == ProjectionTier::HlrExact) {
    return ExactHlrProjector{}.projectToBuffer(scene, options, output_ed2d_path,
                                               cancel_flag);
  }
  return FastPreviewProjector{}.projectToBuffer(scene, options, output_ed2d_path,
                                                cancel_flag);
}

}  // namespace drawtool
