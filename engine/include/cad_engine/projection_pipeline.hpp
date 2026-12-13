#pragma once

#include "xcaf_scene.hpp"

#include <array>
#include <atomic>
#include <cstdint>
#include <filesystem>
#include <string>

namespace drawtool {

enum class ProjectionTier {
  FastPreview = 0,
  HlrPoly = 1,
  HlrExact = 2,
};

struct ZCutPlaneParams {
  bool enabled = false;
  double z_min_mm = -1e9;
  double z_max_mm = 1e9;
};

struct ProjectionOptions {
  uint32_t view_id = 1;
  ProjectionTier tier = ProjectionTier::FastPreview;
  // Row-major 4x4 transformation matrix mapping world mm -> view space mm (XY plane)
  std::array<double, 16> view_matrix{
      1.0, 0.0, 0.0, 0.0,
      0.0, 1.0, 0.0, 0.0,
      0.0, 0.0, 1.0, 0.0,
      0.0, 0.0, 0.0, 1.0,
  };
  ZCutPlaneParams z_cut{};
};

struct ProjectionResult {
  bool ok = false;
  std::string error_message;
  uint32_t segment_count = 0;
  std::array<double, 4> bbox_2d_mm{0.0, 0.0, 0.0, 0.0};
  double elapsed_ms = 0.0;
};

class IProjector {
 public:
  virtual ~IProjector() = default;
  virtual ProjectionResult projectToBuffer(
      const CachedScene& scene,
      const ProjectionOptions& options,
      const std::filesystem::path& output_ed2d_path,
      const std::atomic<bool>& cancel_flag) const = 0;
};

ProjectionResult projectSceneToEd2d(
    const CachedScene& scene,
    const ProjectionOptions& options,
    const std::filesystem::path& output_ed2d_path,
    const std::atomic<bool>& cancel_flag);

// Tier 2/3 OCCT HLR helpers (usable when TopoDS_Shape is resident or reconstructed)
class PolyHlrProjector : public IProjector {
 public:
  ProjectionResult projectToBuffer(
      const CachedScene& scene,
      const ProjectionOptions& options,
      const std::filesystem::path& output_ed2d_path,
      const std::atomic<bool>& cancel_flag) const override;
};

class ExactHlrProjector : public IProjector {
 public:
  ProjectionResult projectToBuffer(
      const CachedScene& scene,
      const ProjectionOptions& options,
      const std::filesystem::path& output_ed2d_path,
      const std::atomic<bool>& cancel_flag) const override;
};

}  // namespace drawtool
