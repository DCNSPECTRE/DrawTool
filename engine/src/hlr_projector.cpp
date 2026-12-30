#include "cad_engine/projection_pipeline.hpp"
#include "projection_postprocess.hpp"

#include <BRepAdaptor_Curve.hxx>
#include <BRepLib.hxx>
#include <BRep_Tool.hxx>
#include <GCPnts_TangentialDeflection.hxx>
#include <GeomAbs_CurveType.hxx>
#include <HLRAlgo_Projector.hxx>
#include <HLRBRep_Algo.hxx>
#include <HLRBRep_HLRToShape.hxx>
#include <HLRBRep_PolyAlgo.hxx>
#include <HLRBRep_PolyHLRToShape.hxx>
#include <Standard_Failure.hxx>
#include <TopExp_Explorer.hxx>
#include <TopLoc_Location.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <gp_Pnt.hxx>
#include <gp_Trsf.hxx>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <limits>
#include <unordered_set>
#include <vector>

namespace drawtool {
namespace {

struct HlrInstanceRec {
  TopoDS_Shape shape;
  uint32_t node_id = 0;
  uint32_t rgba = 0xFFD0D5DDu;
  uint32_t layer_id = 0;
  double bbox2d[4]{0.0, 0.0, 0.0, 0.0};
  bool bbox_valid = false;
};

HLRAlgo_Projector buildHlrProjector(const std::array<double, 16>& m) {
  const detail::Mat3Basis b = detail::orthonormalizeMatrixRows(m);
  gp_Trsf trsf;
  trsf.SetValues(
      b.u[0], b.u[1], b.u[2], m[3],
      b.v[0], b.v[1], b.v[2], m[7],
      b.w[0], b.w[1], b.w[2], m[11]);
  return HLRAlgo_Projector(trsf, Standard_False, 0.0);
}

bool instanceIntersectsZCut(const ShapeProtoData& proto,
                            const std::array<double, 16>& m,
                            const ZCutPlaneParams& z_cut) {
  if (!z_cut.enabled || !proto.local_bbox.valid) return true;
  double z_min = std::numeric_limits<double>::infinity();
  double z_max = -std::numeric_limits<double>::infinity();
  for (int ix = 0; ix < 2; ++ix) {
    const double x = ix ? proto.local_bbox.max[0] : proto.local_bbox.min[0];
    for (int iy = 0; iy < 2; ++iy) {
      const double y = iy ? proto.local_bbox.max[1] : proto.local_bbox.min[1];
      for (int iz = 0; iz < 2; ++iz) {
        const double z = iz ? proto.local_bbox.max[2] : proto.local_bbox.min[2];
        const double wz = m[8] * x + m[9] * y + m[10] * z + m[11];
        z_min = std::min(z_min, wz);
        z_max = std::max(z_max, wz);
      }
    }
  }
  return !(z_max < z_cut.z_min_mm || z_min > z_cut.z_max_mm);
}

void computeProjectedBBox2D(const ShapeProtoData& proto,
                            const std::array<double, 16>& inst_m,
                            const std::array<double, 16>& view_m,
                            double out_bbox[4],
                            bool& out_valid) {
  out_valid = proto.local_bbox.valid;
  if (!out_valid) return;
  double min_x = std::numeric_limits<double>::infinity();
  double min_y = std::numeric_limits<double>::infinity();
  double max_x = -std::numeric_limits<double>::infinity();
  double max_y = -std::numeric_limits<double>::infinity();
  for (int ix = 0; ix < 2; ++ix) {
    const double x = ix ? proto.local_bbox.max[0] : proto.local_bbox.min[0];
    for (int iy = 0; iy < 2; ++iy) {
      const double y = iy ? proto.local_bbox.max[1] : proto.local_bbox.min[1];
      for (int iz = 0; iz < 2; ++iz) {
        const double z = iz ? proto.local_bbox.max[2] : proto.local_bbox.min[2];
        const double wx = inst_m[0] * x + inst_m[1] * y + inst_m[2] * z + inst_m[3];
        const double wy = inst_m[4] * x + inst_m[5] * y + inst_m[6] * z + inst_m[7];
        const double wz = inst_m[8] * x + inst_m[9] * y + inst_m[10] * z + inst_m[11];
        const double vx = view_m[0] * wx + view_m[1] * wy + view_m[2] * wz + view_m[3];
        const double vy = view_m[4] * wx + view_m[5] * wy + view_m[6] * wz + view_m[7];
        min_x = std::min(min_x, vx);
        min_y = std::min(min_y, vy);
        max_x = std::max(max_x, vx);
        max_y = std::max(max_y, vy);
      }
    }
  }
  out_bbox[0] = min_x;
  out_bbox[1] = min_y;
  out_bbox[2] = max_x;
  out_bbox[3] = max_y;
}

bool bboxesOverlap2D(const double a[4], const double b[4], double eps = 1e-2) {
  return !(a[2] + eps < b[0] || b[2] + eps < a[0] ||
           a[3] + eps < b[1] || b[3] + eps < a[1]);
}

void extractCompoundSegments(const TopoDS_Shape& compound,
                             uint32_t rgba,
                             uint32_t layer_id,
                             uint32_t entity_id,
                             uint32_t style_flags,
                             std::vector<format::Segment2DRecord>& out) {
  if (compound.IsNull()) return;
  try {
    BRepLib::BuildCurves3d(compound);
  } catch (const Standard_Failure&) {
    return;
  }

  for (TopExp_Explorer exp(compound, TopAbs_EDGE); exp.More(); exp.Next()) {
    const TopoDS_Edge& edge = TopoDS::Edge(exp.Current());
    if (BRep_Tool::Degenerated(edge)) continue;

    try {
      BRepAdaptor_Curve curve(edge);
      const GeomAbs_CurveType ctype = curve.GetType();
      if (ctype == GeomAbs_Line) {
        const gp_Pnt p0 = curve.Value(curve.FirstParameter());
        const gp_Pnt p1 = curve.Value(curve.LastParameter());
        const double dx = p1.X() - p0.X();
        const double dy = p1.Y() - p0.Y();
        if ((dx * dx + dy * dy) < 1e-4) continue;
        format::Segment2DRecord seg{};
        seg.x0 = p0.X();
        seg.y0 = p0.Y();
        seg.x1 = p1.X();
        seg.y1 = p1.Y();
        seg.rgba = rgba;
        seg.layer_id = layer_id;
        seg.entity_id = entity_id;
        seg.style_flags = style_flags;
        out.push_back(seg);
      } else {
        GCPnts_TangentialDeflection tess(curve, 0.2, 0.5, 2);
        const Standard_Integer npts = tess.NbPoints();
        if (npts < 2) continue;

        constexpr int kMaxSegs = 32;
        auto pushSeg = [&](const gp_Pnt& p0, const gp_Pnt& p1) {
          const double dx = p1.X() - p0.X();
          const double dy = p1.Y() - p0.Y();
          if ((dx * dx + dy * dy) < 1e-4) return;
          format::Segment2DRecord seg{};
          seg.x0 = p0.X();
          seg.y0 = p0.Y();
          seg.x1 = p1.X();
          seg.y1 = p1.Y();
          seg.rgba = rgba;
          seg.layer_id = layer_id;
          seg.entity_id = entity_id;
          seg.style_flags = style_flags;
          out.push_back(seg);
        };

        if (npts <= kMaxSegs + 1) {
          for (Standard_Integer j = 1; j < npts; ++j) {
            pushSeg(tess.Value(j), tess.Value(j + 1));
          }
        } else {
          gp_Pnt prev = tess.Value(1);
          for (int s = 1; s <= kMaxSegs; ++s) {
            const Standard_Integer pt_idx =
                (s == kMaxSegs)
                    ? npts
                    : (1 + static_cast<Standard_Integer>(
                               (static_cast<int64_t>(s) * (npts - 1)) / kMaxSegs));
            const gp_Pnt curr = tess.Value(pt_idx);
            pushSeg(prev, curr);
            prev = curr;
          }
        }
      }
    } catch (const Standard_Failure&) {
      continue;
    }
  }
}

ProjectionResult dispatchSectionOrFallbackFast(
    const CachedScene& scene,
    const ProjectionOptions& options,
    const std::filesystem::path& output_ed2d_path,
    const std::atomic<bool>& cancel_flag) {
  ProjectionOptions fast_opts = options;
  fast_opts.tier = ProjectionTier::FastPreview;
  return projectSceneToEd2d(scene, fast_opts, output_ed2d_path, cancel_flag);
}

}  // namespace

ProjectionResult PolyHlrProjector::projectToBuffer(
    const CachedScene& scene,
    const ProjectionOptions& options,
    const std::filesystem::path& output_ed2d_path,
    const std::atomic<bool>& cancel_flag) const {
  const auto t_start = std::chrono::steady_clock::now();
  ProjectionResult result;

  if (cancel_flag.load(std::memory_order_relaxed)) {
    result.ok = true;
    result.cancelled = true;
    return result;
  }

  // Cutting-plane section views always use zero-TKBO triangle-plane intersection
  if (options.section.kind != SectionKind::None &&
      options.section.cutting_polyline.size() >= 2) {
    return dispatchSectionOrFallbackFast(scene, options, output_ed2d_path, cancel_flag);
  }

  // If live B-Rep scene is unavailable (e.g., cache-only reopen without source_path),
  // fall back cleanly to FastPreview so viewport stays usable.
  if (options.live_scene == nullptr || options.live_scene->instances.empty()) {
    return dispatchSectionOrFallbackFast(scene, options, output_ed2d_path, cancel_flag);
  }

  const auto hidden_set =
      detail::buildHiddenNodeSet(*options.live_scene, options.hidden_node_ids);

  std::vector<HlrInstanceRec> visible_instances;
  visible_instances.reserve(options.live_scene->instances.size());
  std::unordered_set<uint32_t> unique_protos;

  for (const auto& inst : options.live_scene->instances) {
    if (cancel_flag.load(std::memory_order_relaxed)) {
      result.ok = true;
      result.cancelled = true;
      return result;
    }
    if (hidden_set.count(inst.node_id) > 0) continue;
    if (inst.proto_id >= options.live_scene->protos.size()) continue;
    const auto& proto = options.live_scene->protos[inst.proto_id];
    if (proto.shape.IsNull()) continue;
    if (!instanceIntersectsZCut(proto, inst.matrix, options.z_cut)) continue;

    gp_Trsf trsf;
    if (!detail::makeInstanceTrsf(inst.matrix, trsf)) continue;

    HlrInstanceRec rec;
    rec.shape = proto.shape.Located(TopLoc_Location(trsf));
    rec.node_id = inst.node_id;
    rec.rgba = inst.rgba;
    rec.layer_id = inst.layer_id;
    visible_instances.push_back(std::move(rec));
    unique_protos.insert(inst.proto_id);
  }

  if (visible_instances.empty()) {
    std::vector<format::Segment2DRecord> empty;
    const double elapsed_ms = std::chrono::duration<double, std::milli>(
                                  std::chrono::steady_clock::now() - t_start)
                                  .count();
    detail::dedupAndWriteEd2d(options.view_id, empty, output_ed2d_path, result,
                              elapsed_ms);
    std::error_code rm_ec;
    std::filesystem::remove(output_ed2d_path.string() + ".shade", rm_ec);
    return result;
  }

  // Lazy prototype triangulation ONLY when Tier 2 HLR Poly runs
  if (options.on_progress) {
    options.on_progress(10.0f, "Triangulating visible prototypes for HLR Poly...");
  }
  size_t meshed_count = 0;
  for (uint32_t pid : unique_protos) {
    if (cancel_flag.load(std::memory_order_relaxed)) {
      result.ok = true;
      result.cancelled = true;
      return result;
    }
    detail::ensurePrototypeMeshed(options.live_scene->protos[pid].shape);
    ++meshed_count;
    if (options.on_progress && (meshed_count % 8 == 0 || meshed_count == unique_protos.size())) {
      const float pct = 10.0f + 25.0f * static_cast<float>(meshed_count) /
                                    static_cast<float>(unique_protos.size());
      options.on_progress(pct, "Triangulating visible prototypes...");
    }
  }

  std::vector<format::Segment2DRecord> segments;
  try {
    Handle(HLRBRep_PolyAlgo) poly_algo = new HLRBRep_PolyAlgo();
    for (const auto& rec : visible_instances) {
      poly_algo->Load(rec.shape);
    }
    poly_algo->Projector(buildHlrProjector(options.view_matrix));

    if (options.on_progress) {
      options.on_progress(45.0f, "Running HLRBRep_PolyAlgo hidden-line pass...");
    }
    poly_algo->Update();

    if (cancel_flag.load(std::memory_order_relaxed)) {
      result.ok = true;
      result.cancelled = true;
      return result;
    }

    HLRBRep_PolyHLRToShape hlr_to_shape;
    hlr_to_shape.Update(poly_algo);
    hlr_to_shape.Hide();

    const size_t total = visible_instances.size();
    for (size_t i = 0; i < total; ++i) {
      if (cancel_flag.load(std::memory_order_relaxed)) {
        result.ok = true;
        result.cancelled = true;
        return result;
      }
      const auto& rec = visible_instances[i];
      extractCompoundSegments(
          hlr_to_shape.VCompound(rec.shape), rec.rgba, rec.layer_id, rec.node_id,
          3u << format::kStyleLineweightShift, segments);
      extractCompoundSegments(
          hlr_to_shape.Rg1LineVCompound(rec.shape), rec.rgba, rec.layer_id, rec.node_id,
          2u << format::kStyleLineweightShift, segments);
      extractCompoundSegments(
          hlr_to_shape.OutLineVCompound(rec.shape), rec.rgba, rec.layer_id, rec.node_id,
          format::kStyleFlagSilhouette | (4u << format::kStyleLineweightShift), segments);
      extractCompoundSegments(
          hlr_to_shape.HCompound(rec.shape), rec.rgba, rec.layer_id, rec.node_id,
          format::kStyleFlagHidden | (2u << format::kStyleLineweightShift), segments);
      extractCompoundSegments(
          hlr_to_shape.OutLineHCompound(rec.shape), rec.rgba, rec.layer_id, rec.node_id,
          format::kStyleFlagHidden | format::kStyleFlagSilhouette |
              (2u << format::kStyleLineweightShift),
          segments);

      if (options.on_progress && (i % 16 == 0 || i + 1 == total)) {
        const float pct = 60.0f + 35.0f * static_cast<float>(i + 1) /
                                      static_cast<float>(total);
        options.on_progress(pct, "Extracting HLR Poly contours...");
      }
    }
  } catch (const Standard_Failure& ex) {
    result.ok = false;
    result.error_message = std::string("HLRBRep_PolyAlgo failed: ") +
                           (ex.GetMessageString() ? ex.GetMessageString() : "OCCT exception");
    return result;
  }

  detail::clipSegmentsDetailCircle(segments, options.detail_clip);
  detail::applyBreakViewCompression(segments, options.break_view);

  const double elapsed_ms = std::chrono::duration<double, std::milli>(
                                std::chrono::steady_clock::now() - t_start)
                                .count();
  detail::dedupAndWriteEd2d(options.view_id, segments, output_ed2d_path, result,
                            elapsed_ms);
  if (result.ok && !result.cancelled && options.live_scene != nullptr) {
    detail::writeShadedMeshCompanion(options, hidden_set, output_ed2d_path,
                                     cancel_flag);
  }
  return result;
}

ProjectionResult ExactHlrProjector::projectToBuffer(
    const CachedScene& scene,
    const ProjectionOptions& options,
    const std::filesystem::path& output_ed2d_path,
    const std::atomic<bool>& cancel_flag) const {
  const auto t_start = std::chrono::steady_clock::now();
  ProjectionResult result;

  if (cancel_flag.load(std::memory_order_relaxed)) {
    result.ok = true;
    result.cancelled = true;
    return result;
  }

  if (options.section.kind != SectionKind::None &&
      options.section.cutting_polyline.size() >= 2) {
    return dispatchSectionOrFallbackFast(scene, options, output_ed2d_path, cancel_flag);
  }

  if (options.live_scene == nullptr || options.live_scene->instances.empty()) {
    return dispatchSectionOrFallbackFast(scene, options, output_ed2d_path, cancel_flag);
  }

  const auto hidden_set =
      detail::buildHiddenNodeSet(*options.live_scene, options.hidden_node_ids);

  std::vector<HlrInstanceRec> visible_instances;
  visible_instances.reserve(options.live_scene->instances.size());

  for (const auto& inst : options.live_scene->instances) {
    if (cancel_flag.load(std::memory_order_relaxed)) {
      result.ok = true;
      result.cancelled = true;
      return result;
    }
    if (hidden_set.count(inst.node_id) > 0) continue;
    if (inst.proto_id >= options.live_scene->protos.size()) continue;
    const auto& proto = options.live_scene->protos[inst.proto_id];
    if (proto.shape.IsNull()) continue;
    if (!instanceIntersectsZCut(proto, inst.matrix, options.z_cut)) continue;

    gp_Trsf trsf;
    if (!detail::makeInstanceTrsf(inst.matrix, trsf)) continue;

    HlrInstanceRec rec;
    rec.shape = proto.shape.Located(TopLoc_Location(trsf));
    rec.node_id = inst.node_id;
    rec.rgba = inst.rgba;
    rec.layer_id = inst.layer_id;
    computeProjectedBBox2D(proto, inst.matrix, options.view_matrix, rec.bbox2d,
                           rec.bbox_valid);
    visible_instances.push_back(std::move(rec));
  }

  if (visible_instances.empty()) {
    std::vector<format::Segment2DRecord> empty;
    const double elapsed_ms = std::chrono::duration<double, std::milli>(
                                  std::chrono::steady_clock::now() - t_start)
                                  .count();
    detail::dedupAndWriteEd2d(options.view_id, empty, output_ed2d_path, result,
                              elapsed_ms);
    std::error_code rm_ec;
    std::filesystem::remove(output_ed2d_path.string() + ".shade", rm_ec);
    return result;
  }

  std::vector<format::Segment2DRecord> segments;
  try {
    Handle(HLRBRep_Algo) hlr = new HLRBRep_Algo();
    for (const auto& rec : visible_instances) {
      hlr->Add(rec.shape);
    }
    hlr->Projector(buildHlrProjector(options.view_matrix));

    if (options.on_progress) {
      options.on_progress(10.0f, "Building exact analytic HLR structures...");
    }
    hlr->Update();

    HLRBRep_HLRToShape hlr_to_shape(hlr);
    const Standard_Integer nb = hlr->NbShapes();
    for (Standard_Integer i = 1; i <= nb; ++i) {
      if (cancel_flag.load(std::memory_order_relaxed)) {
        result.ok = true;
        result.cancelled = true;
        return result;
      }
      if (options.on_progress) {
        const float pct = 15.0f + 80.0f * static_cast<float>(i) /
                                      static_cast<float>(std::max(nb, 1));
        options.on_progress(pct, "Exact HLR hiding and extracting...");
      }

      try {
        hlr->Hide(i);
      } catch (const Standard_Failure&) {
        continue;
      }

      const auto& rec_i = visible_instances[static_cast<size_t>(i - 1)];
      for (Standard_Integer j = 1; j <= nb; ++j) {
        if (i == j) continue;
        if (cancel_flag.load(std::memory_order_relaxed)) {
          result.ok = true;
          result.cancelled = true;
          return result;
        }
        const auto& rec_j = visible_instances[static_cast<size_t>(j - 1)];
        if (rec_i.bbox_valid && rec_j.bbox_valid &&
            !bboxesOverlap2D(rec_i.bbox2d, rec_j.bbox2d)) {
          continue;
        }
        try {
          hlr->Hide(i, j);
        } catch (const Standard_Failure&) {
          continue;
        }
      }

      // OCCT's Hide(i)/Hide(i,j) leaves only shape i's edge visibility selection
      // active in the internal HLR data structure, so extract compounds immediately.
      extractCompoundSegments(
          hlr_to_shape.VCompound(rec_i.shape), rec_i.rgba, rec_i.layer_id, rec_i.node_id,
          3u << format::kStyleLineweightShift, segments);
      extractCompoundSegments(
          hlr_to_shape.Rg1LineVCompound(rec_i.shape), rec_i.rgba, rec_i.layer_id, rec_i.node_id,
          2u << format::kStyleLineweightShift, segments);
      extractCompoundSegments(
          hlr_to_shape.OutLineVCompound(rec_i.shape), rec_i.rgba, rec_i.layer_id, rec_i.node_id,
          format::kStyleFlagSilhouette | (4u << format::kStyleLineweightShift), segments);
      extractCompoundSegments(
          hlr_to_shape.HCompound(rec_i.shape), rec_i.rgba, rec_i.layer_id, rec_i.node_id,
          format::kStyleFlagHidden | (2u << format::kStyleLineweightShift), segments);
      extractCompoundSegments(
          hlr_to_shape.OutLineHCompound(rec_i.shape), rec_i.rgba, rec_i.layer_id, rec_i.node_id,
          format::kStyleFlagHidden | format::kStyleFlagSilhouette |
              (2u << format::kStyleLineweightShift),
          segments);
    }
  } catch (const Standard_Failure& ex) {
    result.ok = false;
    result.error_message = std::string("HLRBRep_Algo failed: ") +
                           (ex.GetMessageString() ? ex.GetMessageString() : "OCCT exception");
    return result;
  }

  detail::clipSegmentsDetailCircle(segments, options.detail_clip);
  detail::applyBreakViewCompression(segments, options.break_view);

  const double elapsed_ms = std::chrono::duration<double, std::milli>(
                                std::chrono::steady_clock::now() - t_start)
                                .count();
  detail::dedupAndWriteEd2d(options.view_id, segments, output_ed2d_path, result,
                            elapsed_ms);
  if (result.ok && !result.cancelled && options.live_scene != nullptr) {
    detail::writeShadedMeshCompanion(options, hidden_set, output_ed2d_path,
                                     cancel_flag);
  }
  return result;
}

}  // namespace drawtool
