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

std::unordered_set<uint32_t> buildHiddenNodeSet(
    const CachedScene& scene,
    const std::vector<uint32_t>& explicit_hidden);

std::unordered_set<uint32_t> buildHiddenNodeSet(
    const XcafScene& scene,
    const std::vector<uint32_t>& explicit_hidden);

void ensurePrototypeMeshed(const TopoDS_Shape& shape,
                           double lin_def = 0.5,
                           double ang_def = 0.35);

void clipSegmentsDetailCircle(std::vector<format::Segment2DRecord>& segs,
                              const DetailClipParams& clip);

void applyBreakViewCompression(std::vector<format::Segment2DRecord>& segs,
                               const BreakViewParams& brk);

bool runSectionProjection(const CachedScene& scene,
                          const ProjectionOptions& options,
                          const std::unordered_set<uint32_t>& hidden_set,
                          const std::atomic<bool>& cancel_flag,
                          std::vector<format::Segment2DRecord>& out_segments,
                          std::vector<CutSectionLoop>& out_cut_loops,
                          std::string& out_cut_loops_json,
                          bool& out_cancelled);

std::string serializeCutLoopsJson(const std::vector<CutSectionLoop>& loops);

void dedupAndWriteEd2d(uint32_t view_id,
                       std::vector<format::Segment2DRecord>& segments,
                       const std::filesystem::path& output_ed2d_path,
                       ProjectionResult& result,
                       double elapsed_ms);

void writeShadedMeshCompanion(const ProjectionOptions& options,
                              const std::unordered_set<uint32_t>& hidden_set,
                              const std::filesystem::path& output_ed2d_path,
                              const std::atomic<bool>& cancel_flag);

}  // namespace drawtool::detail
