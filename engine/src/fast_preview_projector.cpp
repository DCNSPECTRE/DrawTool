#include "cad_engine/projection_pipeline.hpp"

#include <tbb/blocked_range.h>
#include <tbb/parallel_for.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstring>
#include <fstream>
#include <limits>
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

    const size_t n_inst = scene.instances.size();
    std::vector<std::vector<format::Segment2DRecord>> per_instance(n_inst);

    tbb::parallel_for(tbb::blocked_range<size_t>(0, n_inst),
                      [&](const tbb::blocked_range<size_t>& range) {
                        for (size_t idx = range.begin(); idx != range.end(); ++idx) {
                          if (cancel_flag.load(std::memory_order_relaxed)) return;
                          const auto& inst = scene.instances[idx];
                          if (inst.proto_id >= scene.protos.size()) continue;
                          const auto& proto = scene.protos[inst.proto_id];

                          auto& out = per_instance[idx];
                          out.reserve(proto.edge_count);

                          const uint32_t end_edge = proto.edge_start + proto.edge_count;
                          for (uint32_t e = proto.edge_start;
                               e < end_edge && e < scene.edges.size(); ++e) {
                            const auto& edge = scene.edges[e];
                            Point3D w0 = transformPoint(inst.matrix, edge.p0[0],
                                                        edge.p0[1], edge.p0[2]);
                            Point3D w1 = transformPoint(inst.matrix, edge.p1[0],
                                                        edge.p1[1], edge.p1[2]);

                            bool cut_clipped = false;
                            if (options.z_cut.enabled) {
                              if (!clipSegmentZ(w0, w1, options.z_cut.z_min_mm,
                                                options.z_cut.z_max_mm, cut_clipped)) {
                                continue;
                              }
                            }

                            const Point3D v0 =
                                transformPoint(options.view_matrix.data(), w0.x, w0.y, w0.z);
                            const Point3D v1 =
                                transformPoint(options.view_matrix.data(), w1.x, w1.y, w1.z);

                            const double dx = v1.x - v0.x;
                            const double dy = v1.y - v0.y;
                            if ((dx * dx + dy * dy) < 1e-10) {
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
                            // Default ISO lineweight index 3 (0.25 mm)
                            seg.style_flags =
                                (3u << format::kStyleLineweightShift) |
                                (cut_clipped ? format::kStyleFlagSectionCut : 0u);
                            out.push_back(seg);
                          }
                        }
                      });

    if (cancel_flag.load(std::memory_order_relaxed)) {
      result.error_message = "Projection job cancelled";
      return result;
    }

    size_t total_segments = 0;
    for (const auto& chunk : per_instance) total_segments += chunk.size();

    std::vector<format::Segment2DRecord> all_segments;
    all_segments.reserve(total_segments);

    double min_x = std::numeric_limits<double>::infinity();
    double min_y = std::numeric_limits<double>::infinity();
    double max_x = -std::numeric_limits<double>::infinity();
    double max_y = -std::numeric_limits<double>::infinity();

    for (auto& chunk : per_instance) {
      for (const auto& s : chunk) {
        min_x = std::min({min_x, s.x0, s.x1});
        min_y = std::min({min_y, s.y0, s.y1});
        max_x = std::max({max_x, s.x0, s.x1});
        max_y = std::max({max_y, s.y0, s.y1});
        all_segments.push_back(s);
      }
    }

    if (all_segments.empty()) {
      min_x = min_y = max_x = max_y = 0.0;
    }

    format::Projection2DHeader header{};
    std::memcpy(header.magic, format::kProj2DMagic, 4);
    header.version = format::kProj2DVersion;
    header.view_id = options.view_id;
    header.segment_count = static_cast<uint32_t>(all_segments.size());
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
        result.error_message =
            "Failed to open ED2D temp file: " + tmp_path.string();
        return result;
      }
      ofs.write(reinterpret_cast<const char*>(&header), sizeof(header));
      if (!all_segments.empty()) {
        ofs.write(reinterpret_cast<const char*>(all_segments.data()),
                  static_cast<std::streamsize>(
                      all_segments.size() * sizeof(format::Segment2DRecord)));
      }
      ofs.flush();
      if (!ofs.good()) {
        result.error_message = "I/O failure writing ED2D buffer";
        return result;
      }
    }

    std::filesystem::rename(tmp_path, output_ed2d_path, ec);
    if (ec) {
      result.error_message = "Failed renaming ED2D buffer: " + ec.message();
      return result;
    }

    const auto t_end = std::chrono::steady_clock::now();
    result.ok = true;
    result.segment_count = header.segment_count;
    result.bbox_2d_mm = {min_x, min_y, max_x, max_y};
    result.elapsed_ms =
        std::chrono::duration<double, std::milli>(t_end - t_start).count();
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
