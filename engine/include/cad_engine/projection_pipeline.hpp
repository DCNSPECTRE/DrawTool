#pragma once

#include "xcaf_scene.hpp"

#include <array>
#include <atomic>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <string>
#include <vector>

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

// Matches shared/schemas/ipc.fbs ProjectViewRequest.section_kind values
enum class SectionKind : uint8_t {
  None = 0,
  Full = 1,
  Half = 2,
  Offset = 3,
  BrokenOut = 4,
};

struct SectionPlaneParams {
  SectionKind kind = SectionKind::None;
  // Cutting-line polyline vertices in parent view space (mm): [(x0, y0), ...]
  std::vector<std::array<double, 2>> cutting_polyline;
  // Row-major 4x4 parent view matrix (world mm -> parent view mm); defaults to identity (Top)
  std::array<double, 16> parent_view_matrix{
      1.0, 0.0, 0.0, 0.0,
      0.0, 1.0, 0.0, 0.0,
      0.0, 0.0, 1.0, 0.0,
      0.0, 0.0, 0.0, 1.0,
  };
  bool flip = false;
  // Positive depth limits section thickness (or BrokenOut pocket depth) in mm; 0.0 = unlimited
  double depth_mm = 0.0;
};

struct DetailClipParams {
  bool enabled = false;
  double center_x_mm = 0.0;
  double center_y_mm = 0.0;
  double radius_mm = 0.0;
};

// Matches shared/schemas/ipc.fbs ProjectViewRequest.break_axis values
enum class BreakAxis : uint8_t {
  None = 0,
  X = 1,
  Y = 2,
};

struct BreakInterval {
  double start_mm = 0.0;
  double end_mm = 0.0;
};

struct BreakViewParams {
  BreakAxis axis = BreakAxis::None;
  std::vector<BreakInterval> intervals;
  double gap_mm = 5.0;
};

struct CutSectionLoop {
  uint32_t node_id = 0;
  uint32_t rgba = 0xFFD0D5DDu;
  // Closed 2D polygon vertices in view space (mm) for cut-fill hatching
  std::vector<std::array<double, 2>> points;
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
  // Optional source paths for lazy B-Rep rehydration on cache-only reopen
  std::filesystem::path source_path;
  std::filesystem::path meta_json_path;
  // Optional assembly node IDs excluded from projected 2D output
  std::vector<uint32_t> hidden_node_ids;
  // Phase 2C derived view parameters
  SectionPlaneParams section{};
  DetailClipParams detail_clip{};
  BreakViewParams break_view{};
  // Optional non-owning pointer to resident XcafScene (TopoDS_Shape prototypes) for Tier 2/3 HLR & Sections
  const XcafScene* live_scene = nullptr;
  // Optional progress callback (matches ImportOptions::on_progress)
  std::function<void(float percent, const std::string& message)> on_progress;
};

struct ProjectionResult {
  bool ok = false;
  std::string error_message;
  uint32_t segment_count = 0;
  std::array<double, 4> bbox_2d_mm{0.0, 0.0, 0.0, 0.0};
  double elapsed_ms = 0.0;
  std::vector<CutSectionLoop> cut_loops;
  std::string cut_loops_json;
  bool cancelled = false;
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
