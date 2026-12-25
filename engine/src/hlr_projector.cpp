#include "cad_engine/projection_pipeline.hpp"

#include <HLRAlgo_Projector.hxx>
#include <HLRBRep_Algo.hxx>
#include <HLRBRep_HLRToShape.hxx>
#include <HLRBRep_PolyAlgo.hxx>
#include <HLRBRep_PolyHLRToShape.hxx>
#include <gp_Ax2.hxx>
#include <gp_Dir.hxx>
#include <gp_Pnt.hxx>

namespace drawtool {

ProjectionResult PolyHlrProjector::projectToBuffer(
    const CachedScene& scene,
    const ProjectionOptions& options,
    const std::filesystem::path& output_ed2d_path,
    const std::atomic<bool>& cancel_flag) const {
  if (cancel_flag.load(std::memory_order_relaxed)) {
    ProjectionResult res;
    res.error_message = "HLRPoly projection cancelled";
    return res;
  }
  // Phase 1 routes cached geometry cleanly through FastPreview until live
  // XCAF polyhedron retention / background HLR job scheduling lands in Phase 2.
  (void)HLRAlgo_Projector(gp_Ax2(gp_Pnt(0.0, 0.0, 0.0), gp_Dir(0.0, 0.0, 1.0)));
  ProjectionOptions fallback = options;
  fallback.tier = ProjectionTier::FastPreview;
  return projectSceneToEd2d(scene, fallback, output_ed2d_path, cancel_flag);
}

ProjectionResult ExactHlrProjector::projectToBuffer(
    const CachedScene& scene,
    const ProjectionOptions& options,
    const std::filesystem::path& output_ed2d_path,
    const std::atomic<bool>& cancel_flag) const {
  if (cancel_flag.load(std::memory_order_relaxed)) {
    ProjectionResult res;
    res.error_message = "ExactHLR projection cancelled";
    return res;
  }
  Handle(HLRBRep_Algo) hlr = new HLRBRep_Algo();
  (void)hlr;
  ProjectionOptions fallback = options;
  fallback.tier = ProjectionTier::FastPreview;
  return projectSceneToEd2d(scene, fallback, output_ed2d_path, cancel_flag);
}

}  // namespace drawtool
