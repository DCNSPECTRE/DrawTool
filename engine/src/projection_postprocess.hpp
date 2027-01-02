#pragma once

#include "cad_engine/projection_pipeline.hpp"

#include <TopoDS_Shape.hxx>
#include <gp_Trsf.hxx>

#include <array>
#include <atomic>
#include <cstdint>
#include <filesystem>
#include <string>
#include <unordered_set>
#include <vector>

namespace drawtool::detail {

struct Mat3Basis {
  std::array<double, 3> u{1.0, 0.0, 0.0};
  std::array<double, 3> v{0.0, 1.0, 0.0};
  std::array<double, 3> w{0.0, 0.0, 1.0};
};

Mat3Basis orthonormalizeMatrixRows(const std::array<double, 16>& m);

bool makeInstanceTrsf(const std::array<double, 16>& m, gp_Trsf& out_trsf);

bool makeLocatedOrTransformedShape(const TopoDS_Shape& proto_shape,
                                   const std::array<double, 16>& m,
                                   TopoDS_Shape& out_shape);

bool shapeHasCurvedFaces(const TopoDS_Shape& shape);

std::unordered_set<uint32_t> buildHiddenNodeSet(
    const CachedScene& scene,
    const std::vector<uint32_t>& explicit_hidden);

std::unordered_set<uint32_t> buildHiddenNodeSet(
    const XcafScene& scene,
    const std::vector<uint32_t>& explicit_hidden);

void ensurePrototypeMeshed(const TopoDS_Shape& shape,
                           double lin_def = 0.0,
                           double ang_def = 0.35,
                           bool large_assembly = false);

void ensurePrototypeMeshed(const ShapeProtoData& proto,
                           double lin_def = 0.0,
                           double ang_def = 0.35,
                           bool large_assembly = false);

struct SegmentWithZ {
  format::Segment2DRecord seg{};
  double z0 = 0.0;
  double z1 = 0.0;
  double view_z_min = 0.0;
  double view_z_max = 0.0;
};

struct RawShadeTri {
  double x0 = 0.0, y0 = 0.0, z0 = 0.0;
  double x1 = 0.0, y1 = 0.0, z1 = 0.0;
  double x2 = 0.0, y2 = 0.0, z2 = 0.0;
  double z_avg = 0.0;
  double area2 = 0.0;
  uint32_t rgba = 0xFFD0D5DDu;
  uint32_t entity_id = 0;
  uint32_t layer_id = 0;
  bool face_primary = false;
};

void clipSegmentsDetailCircle(std::vector<format::Segment2DRecord>& segs,
                              const DetailClipParams& clip);

void applyBreakViewCompression(std::vector<format::Segment2DRecord>& segs,
                               const BreakViewParams& brk);

void clipTrianglesDetailCircle(std::vector<RawShadeTri>& tris,
                               const DetailClipParams& clip);

void applyBreakViewCompressionToTriangles(std::vector<RawShadeTri>& tris,
                                          const BreakViewParams& brk);

void applyBreakViewCompressionToCutLoops(std::vector<CutSectionLoop>& loops,
                                         const BreakViewParams& brk);

void extractZCutLoops(const ProjectionOptions& options,
                      const std::unordered_set<uint32_t>& hidden_set,
                      const std::atomic<bool>& cancel_flag,
                      std::vector<CutSectionLoop>& out_cut_loops,
                      std::string& out_cut_loops_json);

bool runSectionProjection(const CachedScene& scene,
                          const ProjectionOptions& options,
                          const std::unordered_set<uint32_t>& hidden_set,
                          const std::atomic<bool>& cancel_flag,
                          std::vector<format::Segment2DRecord>& out_segments,
                          std::vector<CutSectionLoop>& out_cut_loops,
                          std::string& out_cut_loops_json,
                          bool& out_cancelled,
                          std::vector<RawShadeTri>* out_shaded_tris = nullptr);

std::string serializeCutLoopsJson(const std::vector<CutSectionLoop>& loops);

void dedupAndWriteEd2d(uint32_t view_id,
                       std::vector<format::Segment2DRecord>& segments,
                       const std::filesystem::path& output_ed2d_path,
                       ProjectionResult& result,
                       double elapsed_ms);

void buildShadedTriangles(const ProjectionOptions& options,
                          const std::unordered_set<uint32_t>& hidden_set,
                          const std::atomic<bool>& cancel_flag,
                          std::vector<RawShadeTri>& out_tris,
                          bool for_zbuffer_only = false,
                          bool apply_post_clips = true);

void extractCurvedSilhouettes(
    const ProjectionOptions& options,
    const std::unordered_set<uint32_t>& hidden_set,
    const std::atomic<bool>& cancel_flag,
    std::vector<SegmentWithZ>& out_segs_z,
    const std::unordered_set<size_t>* only_instance_indices = nullptr);

void classifyHiddenSegmentsWithZBuffer(
    std::vector<SegmentWithZ>& segs_with_z,
    const std::vector<RawShadeTri>& tris,
    std::vector<format::Segment2DRecord>& out_segments);

void writeShadedMeshFromTriangles(uint32_t view_id,
                                  std::vector<RawShadeTri>& tris,
                                  const std::filesystem::path& output_ed2d_path);

void writeShadedMeshCompanion(const ProjectionOptions& options,
                              const std::unordered_set<uint32_t>& hidden_set,
                              const std::filesystem::path& output_ed2d_path,
                              const std::atomic<bool>& cancel_flag);

}  // namespace drawtool::detail
