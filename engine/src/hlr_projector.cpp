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
  size_t scene_inst_idx = 0;
  uint32_t proto_id = 0;
  bool has_curved = false;
  uint32_t node_id = 0;
  uint32_t rgba = 0xFFD0D5DDu;
  uint32_t layer_id = 0;
  double bbox2d[4]{0.0, 0.0, 0.0, 0.0};
  double z_min = 0.0;
  double z_max = 0.0;
  bool bbox_valid = false;
  bool mirrored = false;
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
                            bool& out_valid,
                            double* out_z_min = nullptr,
                            double* out_z_max = nullptr) {
  out_valid = proto.local_bbox.valid;
  if (!out_valid) return;
  double min_x = std::numeric_limits<double>::infinity();
  double min_y = std::numeric_limits<double>::infinity();
  double max_x = -std::numeric_limits<double>::infinity();
  double max_y = -std::numeric_limits<double>::infinity();
  double min_z = std::numeric_limits<double>::infinity();
  double max_z = -std::numeric_limits<double>::infinity();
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
        const double vz = view_m[8] * wx + view_m[9] * wy + view_m[10] * wz + view_m[11];
        min_x = std::min(min_x, vx);
        min_y = std::min(min_y, vy);
        max_x = std::max(max_x, vx);
        max_y = std::max(max_y, vy);
        min_z = std::min(min_z, vz);
        max_z = std::max(max_z, vz);
      }
    }
  }
  out_bbox[0] = min_x;
  out_bbox[1] = min_y;
  out_bbox[2] = max_x;
  out_bbox[3] = max_y;
  if (out_z_min) *out_z_min = min_z;
  if (out_z_max) *out_z_max = max_z;
}

bool bboxesOverlap2D(const double a[4], const double b[4], double eps = 1e-2) {
  return !(a[2] + eps < b[0] || b[2] + eps < a[0] ||
           a[3] + eps < b[1] || b[3] + eps < a[1]);
}

bool detailClipOverlapsBBox2D(const DetailClipParams& clip, const double bbox[4]) {
  if (!clip.enabled || clip.radius_mm <= 1e-6) return true;
  const double pad = clip.radius_mm * 1.10;
  const double db[4] = {
      clip.center_x_mm - pad,
      clip.center_y_mm - pad,
      clip.center_x_mm + pad,
      clip.center_y_mm + pad,
  };
  return bboxesOverlap2D(bbox, db, 1e-2);
}

bool segmentsOverlapDetailBBox(const std::vector<format::Segment2DRecord>& segs,
                               const DetailClipParams& clip) {
  if (!clip.enabled || clip.radius_mm <= 1e-6) return !segs.empty();
  const double min_x = clip.center_x_mm - clip.radius_mm;
  const double max_x = clip.center_x_mm + clip.radius_mm;
  const double min_y = clip.center_y_mm - clip.radius_mm;
  const double max_y = clip.center_y_mm + clip.radius_mm;
  for (const auto& s : segs) {
    const double sx0 = std::min(s.x0, s.x1);
    const double sx1 = std::max(s.x0, s.x1);
    const double sy0 = std::min(s.y0, s.y1);
    const double sy1 = std::max(s.y0, s.y1);
    if (sx1 >= min_x && sx0 <= max_x && sy1 >= min_y && sy0 <= max_y) {
      return true;
    }
  }
  return false;
}

void extractCompoundSegments(const TopoDS_Shape& compound,
                             uint32_t rgba,
                             uint32_t layer_id,
                             uint32_t entity_id,
                             uint32_t style_flags,
                             std::vector<format::Segment2DRecord>& out) {
  if (compound.IsNull()) return;
  bool built_compound = false;
  try {
    BRepLib::BuildCurves3d(compound);
    built_compound = true;
  } catch (const Standard_Failure&) {
    built_compound = false;
  }

  for (TopExp_Explorer exp(compound, TopAbs_EDGE); exp.More(); exp.Next()) {
    const TopoDS_Edge& edge = TopoDS::Edge(exp.Current());
    if (BRep_Tool::Degenerated(edge)) continue;

    try {
      if (!built_compound) {
        BRepLib::BuildCurves3d(edge);
      }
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
        GCPnts_TangentialDeflection tess(curve, 0.12, 0.25, 2);
        const Standard_Integer npts = tess.NbPoints();
        if (npts < 2) continue;

        constexpr int kMaxSegs = 256;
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

void projectFallbackCachedEdges(const CachedScene& scene,
                                const ProjectionOptions& options,
                                const std::unordered_set<size_t>& fallback_live_indices,
                                std::vector<detail::SegmentWithZ>& out_segs_z) {
  if (fallback_live_indices.empty() || options.live_scene == nullptr) return;
  const auto& live = *options.live_scene;
  std::unordered_set<uint32_t> fallback_node_ids;
  fallback_node_ids.reserve(fallback_live_indices.size());
  for (size_t idx : fallback_live_indices) {
    if (idx < live.instances.size()) {
      fallback_node_ids.insert(live.instances[idx].node_id);
    }
  }
  if (fallback_node_ids.empty()) return;

  const double* vm = options.view_matrix.data();
  auto xform = [](const double m[16], double x, double y, double z) -> std::array<double, 3> {
    return {
        m[0] * x + m[1] * y + m[2] * z + m[3],
        m[4] * x + m[5] * y + m[6] * z + m[7],
        m[8] * x + m[9] * y + m[10] * z + m[11],
    };
  };

  for (const auto& inst : scene.instances) {
    if (fallback_node_ids.count(inst.node_id) == 0) continue;
    if (inst.proto_id >= scene.protos.size()) continue;
    const auto& proto = scene.protos[inst.proto_id];
    const uint32_t end_edge = proto.edge_start + proto.edge_count;
    for (uint32_t e = proto.edge_start; e < end_edge && e < scene.edges.size(); ++e) {
      const auto& edge = scene.edges[e];
      if ((edge.flags & format::kEdgeFlagSeam) != 0) continue;
      auto w0 = xform(inst.matrix, edge.p0[0], edge.p0[1], edge.p0[2]);
      auto w1 = xform(inst.matrix, edge.p1[0], edge.p1[1], edge.p1[2]);
      bool cut_clipped = false;
      if (options.z_cut.enabled) {
        const double dz = w1[2] - w0[2];
        double t0 = 0.0, t1 = 1.0;
        if (std::abs(dz) < 1e-12) {
          if (w0[2] < options.z_cut.z_min_mm || w0[2] > options.z_cut.z_max_mm) continue;
        } else {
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
          if (!upd(-dz, w0[2] - options.z_cut.z_min_mm) ||
              !upd(dz, options.z_cut.z_max_mm - w0[2])) {
            continue;
          }
          if (t0 > 0.0 || t1 < 1.0) {
            cut_clipped = true;
            const auto oa = w0, ob = w1;
            for (int k = 0; k < 3; ++k) {
              w0[k] = oa[k] + t0 * (ob[k] - oa[k]);
              w1[k] = oa[k] + t1 * (ob[k] - oa[k]);
            }
          }
        }
      }
      const auto v0 = xform(vm, w0[0], w0[1], w0[2]);
      const auto v1 = xform(vm, w1[0], w1[1], w1[2]);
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
      seg.style_flags = (3u << format::kStyleLineweightShift) |
                        (cut_clipped ? format::kStyleFlagSectionCut : 0u);
      out_segs_z.push_back({seg, v0[2], v1[2], 0.0, 0.0});
    }
  }
}

void supplementMissingHlrGeometry(
    const CachedScene& scene,
    const ProjectionOptions& options,
    const std::unordered_set<uint32_t>& hidden_set,
    const std::unordered_set<size_t>& missing_sil_indices,
    const std::unordered_set<size_t>& fallback_inst_indices,
    const std::atomic<bool>& cancel_flag,
    std::vector<detail::RawShadeTri>& shaded_tris,
    std::vector<format::Segment2DRecord>& out_segments) {
  if (missing_sil_indices.empty() && fallback_inst_indices.empty()) return;
  if (cancel_flag.load(std::memory_order_relaxed)) return;

  std::unordered_set<size_t> sil_targets = missing_sil_indices;
  sil_targets.insert(fallback_inst_indices.begin(), fallback_inst_indices.end());

  std::vector<detail::SegmentWithZ> supp_z;
  detail::extractCurvedSilhouettes(options, hidden_set, cancel_flag, supp_z, &sil_targets);
  if (!fallback_inst_indices.empty()) {
    projectFallbackCachedEdges(scene, options, fallback_inst_indices, supp_z);
  }
  if (supp_z.empty() || cancel_flag.load(std::memory_order_relaxed)) return;

  std::vector<detail::RawShadeTri> zbuf_tris_storage;
  const std::vector<detail::RawShadeTri>* zbuf_tris = &shaded_tris;
  if (options.detail_clip.enabled && options.detail_clip.radius_mm > 1e-6) {
    const double dcx = options.detail_clip.center_x_mm;
    const double dcy = options.detail_clip.center_y_mm;
    const double pad_r = options.detail_clip.radius_mm * 1.08;
    const double pad_r2 = pad_r * pad_r;
    std::vector<detail::SegmentWithZ> clipped_z;
    clipped_z.reserve(supp_z.size());
    for (const auto& swz : supp_z) {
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
    supp_z.swap(clipped_z);
    zbuf_tris_storage = shaded_tris;
    detail::clipTrianglesDetailCircle(zbuf_tris_storage, {true, dcx, dcy, pad_r});
    zbuf_tris = &zbuf_tris_storage;
  }

  if (supp_z.empty()) return;
  std::vector<format::Segment2DRecord> supp_segs;
  if (!zbuf_tris->empty()) {
    detail::classifyHiddenSegmentsWithZBuffer(supp_z, *zbuf_tris, supp_segs);
  } else {
    supp_segs.reserve(supp_z.size());
    for (const auto& s : supp_z) supp_segs.push_back(s.seg);
  }
  out_segments.insert(out_segments.end(), supp_segs.begin(), supp_segs.end());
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
  const bool large_assembly = options.live_scene->instances.size() > 300;
  const bool has_break = (options.break_view.axis != BreakAxis::None &&
                          !options.break_view.intervals.empty());
  const bool cull_detail =
      !has_break && options.detail_clip.enabled && options.detail_clip.radius_mm > 1e-6;

  auto matDet3x3 = [](const std::array<double, 16>& m) -> double {
    return m[0] * (m[5] * m[10] - m[6] * m[9]) -
           m[1] * (m[4] * m[10] - m[6] * m[8]) +
           m[2] * (m[4] * m[9] - m[5] * m[8]);
  };

  std::vector<size_t> candidate_indices;
  candidate_indices.reserve(options.live_scene->instances.size());
  std::unordered_set<uint32_t> unique_protos;
  for (size_t idx = 0; idx < options.live_scene->instances.size(); ++idx) {
    if (cancel_flag.load(std::memory_order_relaxed)) {
      result.ok = true;
      result.cancelled = true;
      return result;
    }
    const auto& inst = options.live_scene->instances[idx];
    if (hidden_set.count(inst.node_id) > 0) continue;
    if (inst.proto_id >= options.live_scene->protos.size()) continue;
    const auto& proto = options.live_scene->protos[inst.proto_id];
    if (proto.shape.IsNull()) continue;
    if (!instanceIntersectsZCut(proto, inst.matrix, options.z_cut)) continue;
    if (cull_detail) {
      double inst_bbox2d[4]{0.0, 0.0, 0.0, 0.0};
      bool inst_bbox_valid = false;
      computeProjectedBBox2D(proto, inst.matrix, options.view_matrix, inst_bbox2d,
                             inst_bbox_valid);
      if (inst_bbox_valid && !detailClipOverlapsBBox2D(options.detail_clip, inst_bbox2d)) {
        continue;
      }
    }
    candidate_indices.push_back(idx);
    unique_protos.insert(inst.proto_id);
  }

  // Lazy curvature-aware prototype triangulation BEFORE makeLocatedOrTransformedShape
  if (options.on_progress && !unique_protos.empty()) {
    options.on_progress(10.0f, "Triangulating visible prototypes for HLR Poly...");
  }
  size_t meshed_count = 0;
  for (uint32_t pid : unique_protos) {
    if (cancel_flag.load(std::memory_order_relaxed)) {
      result.ok = true;
      result.cancelled = true;
      return result;
    }
    detail::ensurePrototypeMeshed(options.live_scene->protos[pid], 0.0, 0.0, large_assembly);
    ++meshed_count;
    if (options.on_progress && (meshed_count % 8 == 0 || meshed_count == unique_protos.size())) {
      const float pct = 10.0f + 25.0f * static_cast<float>(meshed_count) /
                                    static_cast<float>(std::max<size_t>(1, unique_protos.size()));
      options.on_progress(pct, "Triangulating visible prototypes...");
    }
  }

  std::vector<HlrInstanceRec> visible_instances;
  visible_instances.reserve(candidate_indices.size());
  std::unordered_set<size_t> fallback_inst_indices;
  std::unordered_set<size_t> missing_sil_indices;

  for (size_t idx : candidate_indices) {
    if (cancel_flag.load(std::memory_order_relaxed)) {
      result.ok = true;
      result.cancelled = true;
      return result;
    }
    const auto& inst = options.live_scene->instances[idx];
    const auto& proto = options.live_scene->protos[inst.proto_id];
    double inst_bbox2d[4]{0.0, 0.0, 0.0, 0.0};
    bool inst_bbox_valid = false;
    if (cull_detail) {
      computeProjectedBBox2D(proto, inst.matrix, options.view_matrix, inst_bbox2d,
                             inst_bbox_valid);
    }

    TopoDS_Shape placed;
    if (!detail::makeLocatedOrTransformedShape(proto.shape, inst.matrix, placed)) {
      fallback_inst_indices.insert(idx);
      continue;
    }
    const bool mirrored = matDet3x3(inst.matrix) < 0.0;
    if (mirrored) {
      // Mirrored (det < 0) shapes are deep-copied by BRepBuilderAPI_Transform and need meshing
      detail::ensurePrototypeMeshed(placed, 0.0, 0.0, large_assembly);
    }

    if (!proto.curved_checked) {
      proto.has_curved_faces = detail::shapeHasCurvedFaces(proto.shape);
      proto.curved_checked = true;
    }

    HlrInstanceRec rec;
    rec.shape = std::move(placed);
    rec.scene_inst_idx = idx;
    rec.proto_id = inst.proto_id;
    rec.has_curved = proto.has_curved_faces;
    rec.node_id = inst.node_id;
    rec.rgba = inst.rgba;
    rec.layer_id = inst.layer_id;
    rec.mirrored = mirrored;
    if (inst_bbox_valid) {
      for (int k = 0; k < 4; ++k) rec.bbox2d[k] = inst_bbox2d[k];
      rec.bbox_valid = true;
    }
    visible_instances.push_back(std::move(rec));
  }

  if (visible_instances.empty() && fallback_inst_indices.empty()) {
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
  if (!visible_instances.empty()) {
    try {
      Handle(HLRBRep_PolyAlgo) poly_algo = new HLRBRep_PolyAlgo();
      std::vector<HlrInstanceRec> loaded_instances;
      loaded_instances.reserve(visible_instances.size());
      for (auto& rec : visible_instances) {
        try {
          poly_algo->Load(rec.shape);
          loaded_instances.push_back(std::move(rec));
        } catch (const Standard_Failure&) {
          fallback_inst_indices.insert(rec.scene_inst_idx);
        }
      }
      if (!loaded_instances.empty()) {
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

        const size_t total = loaded_instances.size();
        for (size_t i = 0; i < total; ++i) {
          if (cancel_flag.load(std::memory_order_relaxed)) {
            result.ok = true;
            result.cancelled = true;
            return result;
          }
          const auto& rec = loaded_instances[i];
          extractCompoundSegments(
              hlr_to_shape.VCompound(rec.shape), rec.rgba, rec.layer_id, rec.node_id,
              3u << format::kStyleLineweightShift, segments);
          extractCompoundSegments(
              hlr_to_shape.Rg1LineVCompound(rec.shape), rec.rgba, rec.layer_id, rec.node_id,
              2u << format::kStyleLineweightShift, segments);
          extractCompoundSegments(
              hlr_to_shape.RgNLineVCompound(rec.shape), rec.rgba, rec.layer_id, rec.node_id,
              2u << format::kStyleLineweightShift, segments);
          const size_t before_out = segments.size();
          extractCompoundSegments(
              hlr_to_shape.OutLineVCompound(rec.shape), rec.rgba, rec.layer_id, rec.node_id,
              format::kStyleFlagSilhouette | (4u << format::kStyleLineweightShift), segments);
          extractCompoundSegments(
              hlr_to_shape.HCompound(rec.shape), rec.rgba, rec.layer_id, rec.node_id,
              format::kStyleFlagHidden | (2u << format::kStyleLineweightShift), segments);
          extractCompoundSegments(
              hlr_to_shape.RgNLineHCompound(rec.shape), rec.rgba, rec.layer_id, rec.node_id,
              format::kStyleFlagHidden | (2u << format::kStyleLineweightShift), segments);
          extractCompoundSegments(
              hlr_to_shape.OutLineHCompound(rec.shape), rec.rgba, rec.layer_id, rec.node_id,
              format::kStyleFlagHidden | format::kStyleFlagSilhouette |
                  (2u << format::kStyleLineweightShift),
              segments);
          if (rec.has_curved) {
            bool got_outline = false;
            for (size_t k = before_out; k < segments.size(); ++k) {
              if ((segments[k].style_flags & format::kStyleFlagSilhouette) != 0) {
                got_outline = true;
                break;
              }
            }
            if (!got_outline) {
              missing_sil_indices.insert(rec.scene_inst_idx);
            }
          }

          if (options.on_progress && (i % 16 == 0 || i + 1 == total)) {
            const float pct = 60.0f + 35.0f * static_cast<float>(i + 1) /
                                          static_cast<float>(total);
            options.on_progress(pct, "Extracting HLR Poly contours...");
          }
        }
        if (cull_detail && !segmentsOverlapDetailBBox(segments, options.detail_clip)) {
          for (const auto& rec : loaded_instances) {
            fallback_inst_indices.insert(rec.scene_inst_idx);
          }
        }
      }
    } catch (const Standard_Failure&) {
      return dispatchSectionOrFallbackFast(scene, options, output_ed2d_path, cancel_flag);
    }
  }

  std::vector<detail::RawShadeTri> shaded_tris;
  if (!cancel_flag.load(std::memory_order_relaxed)) {
    detail::buildShadedTriangles(options, hidden_set, cancel_flag, shaded_tris,
                                 false, /*apply_post_clips=*/false);
    supplementMissingHlrGeometry(scene, options, hidden_set, missing_sil_indices,
                                 fallback_inst_indices, cancel_flag, shaded_tris, segments);
    if (options.z_cut.enabled && options.live_scene != nullptr &&
        !cancel_flag.load(std::memory_order_relaxed)) {
      detail::extractZCutLoops(options, hidden_set, cancel_flag,
                               result.cut_loops, result.cut_loops_json);
    }
  }
  if (cancel_flag.load(std::memory_order_relaxed)) {
    result.cancelled = true;
    result.ok = false;
    return result;
  }

  detail::applyBreakViewCompression(segments, options.break_view);
  detail::clipSegmentsDetailCircle(segments, options.detail_clip);
  if (!result.cut_loops.empty() && options.break_view.axis != BreakAxis::None &&
      !options.break_view.intervals.empty()) {
    detail::applyBreakViewCompressionToCutLoops(result.cut_loops, options.break_view);
    result.cut_loops_json = detail::serializeCutLoopsJson(result.cut_loops);
  }
  detail::applyBreakViewCompressionToTriangles(shaded_tris, options.break_view);
  detail::clipTrianglesDetailCircle(shaded_tris, options.detail_clip);

  const double elapsed_ms = std::chrono::duration<double, std::milli>(
                                std::chrono::steady_clock::now() - t_start)
                                .count();
  detail::dedupAndWriteEd2d(options.view_id, segments, output_ed2d_path, result,
                            elapsed_ms);
  if (result.ok && !result.cancelled) {
    detail::writeShadedMeshFromTriangles(options.view_id, shaded_tris, output_ed2d_path);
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

  // Exact analytic HLR is O(N^2); auto-route large assemblies (>800 instances) to Poly HLR
  if (options.live_scene->instances.size() > 800) {
    return PolyHlrProjector{}.projectToBuffer(scene, options, output_ed2d_path, cancel_flag);
  }

  const auto hidden_set =
      detail::buildHiddenNodeSet(*options.live_scene, options.hidden_node_ids);
  const bool has_break = (options.break_view.axis != BreakAxis::None &&
                          !options.break_view.intervals.empty());
  const bool cull_detail =
      !has_break && options.detail_clip.enabled && options.detail_clip.radius_mm > 1e-6;

  std::vector<HlrInstanceRec> visible_instances;
  visible_instances.reserve(options.live_scene->instances.size());
  std::unordered_set<size_t> fallback_inst_indices;
  std::unordered_set<size_t> missing_sil_indices;

  for (size_t idx = 0; idx < options.live_scene->instances.size(); ++idx) {
    if (cancel_flag.load(std::memory_order_relaxed)) {
      result.ok = true;
      result.cancelled = true;
      return result;
    }
    const auto& inst = options.live_scene->instances[idx];
    if (hidden_set.count(inst.node_id) > 0) continue;
    if (inst.proto_id >= options.live_scene->protos.size()) continue;
    const auto& proto = options.live_scene->protos[inst.proto_id];
    if (proto.shape.IsNull()) continue;
    if (!instanceIntersectsZCut(proto, inst.matrix, options.z_cut)) continue;

    double inst_bbox2d[4]{0.0, 0.0, 0.0, 0.0};
    double z_min = 0.0, z_max = 0.0;
    bool inst_bbox_valid = false;
    computeProjectedBBox2D(proto, inst.matrix, options.view_matrix, inst_bbox2d,
                           inst_bbox_valid, &z_min, &z_max);
    if (cull_detail && inst_bbox_valid &&
        !detailClipOverlapsBBox2D(options.detail_clip, inst_bbox2d)) {
      continue;
    }

    TopoDS_Shape placed;
    if (!detail::makeLocatedOrTransformedShape(proto.shape, inst.matrix, placed)) {
      fallback_inst_indices.insert(idx);
      continue;
    }

    if (!proto.curved_checked) {
      proto.has_curved_faces = detail::shapeHasCurvedFaces(proto.shape);
      proto.curved_checked = true;
    }

    HlrInstanceRec rec;
    rec.shape = std::move(placed);
    rec.scene_inst_idx = idx;
    rec.proto_id = inst.proto_id;
    rec.has_curved = proto.has_curved_faces;
    rec.node_id = inst.node_id;
    rec.rgba = inst.rgba;
    rec.layer_id = inst.layer_id;
    rec.z_min = z_min;
    rec.z_max = z_max;
    if (inst_bbox_valid) {
      for (int k = 0; k < 4; ++k) rec.bbox2d[k] = inst_bbox2d[k];
      rec.bbox_valid = true;
    }
    visible_instances.push_back(std::move(rec));
  }

  if (visible_instances.empty() && fallback_inst_indices.empty()) {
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
  if (!visible_instances.empty()) {
    try {
      Handle(HLRBRep_Algo) hlr = new HLRBRep_Algo();
      std::vector<HlrInstanceRec> loaded_instances;
      loaded_instances.reserve(visible_instances.size());
      for (auto& rec : visible_instances) {
        try {
          hlr->Add(rec.shape);
          loaded_instances.push_back(std::move(rec));
        } catch (const Standard_Failure&) {
          fallback_inst_indices.insert(rec.scene_inst_idx);
        }
      }
      if (!loaded_instances.empty()) {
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

          const auto& rec_i = loaded_instances[static_cast<size_t>(i - 1)];
          try {
            hlr->Hide(i);
          } catch (const Standard_Failure&) {
            fallback_inst_indices.insert(rec_i.scene_inst_idx);
            continue;
          }

          for (Standard_Integer j = 1; j <= nb; ++j) {
            if (i == j) continue;
            if (cancel_flag.load(std::memory_order_relaxed)) {
              result.ok = true;
              result.cancelled = true;
              return result;
            }
            const auto& rec_j = loaded_instances[static_cast<size_t>(j - 1)];
            if (rec_i.bbox_valid && rec_j.bbox_valid) {
              if (!bboxesOverlap2D(rec_i.bbox2d, rec_j.bbox2d)) continue;
              // Skip if occluder j lies completely behind shape i
              if (rec_j.z_max <= rec_i.z_min - 1e-2) continue;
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
              hlr_to_shape.RgNLineVCompound(rec_i.shape), rec_i.rgba, rec_i.layer_id, rec_i.node_id,
              2u << format::kStyleLineweightShift, segments);
          const size_t before_out = segments.size();
          extractCompoundSegments(
              hlr_to_shape.OutLineVCompound(rec_i.shape), rec_i.rgba, rec_i.layer_id, rec_i.node_id,
              format::kStyleFlagSilhouette | (4u << format::kStyleLineweightShift), segments);
          extractCompoundSegments(
              hlr_to_shape.HCompound(rec_i.shape), rec_i.rgba, rec_i.layer_id, rec_i.node_id,
              format::kStyleFlagHidden | (2u << format::kStyleLineweightShift), segments);
          extractCompoundSegments(
              hlr_to_shape.RgNLineHCompound(rec_i.shape), rec_i.rgba, rec_i.layer_id, rec_i.node_id,
              format::kStyleFlagHidden | (2u << format::kStyleLineweightShift), segments);
          extractCompoundSegments(
              hlr_to_shape.OutLineHCompound(rec_i.shape), rec_i.rgba, rec_i.layer_id, rec_i.node_id,
              format::kStyleFlagHidden | format::kStyleFlagSilhouette |
                  (2u << format::kStyleLineweightShift),
              segments);
          if (rec_i.has_curved) {
            bool got_outline = false;
            for (size_t k = before_out; k < segments.size(); ++k) {
              if ((segments[k].style_flags & format::kStyleFlagSilhouette) != 0) {
                got_outline = true;
                break;
              }
            }
            if (!got_outline) {
              missing_sil_indices.insert(rec_i.scene_inst_idx);
            }
          }
        }
        if (cull_detail && !segmentsOverlapDetailBBox(segments, options.detail_clip)) {
          for (const auto& rec : loaded_instances) {
            fallback_inst_indices.insert(rec.scene_inst_idx);
          }
        }
      }
    } catch (const Standard_Failure&) {
      return PolyHlrProjector{}.projectToBuffer(scene, options, output_ed2d_path, cancel_flag);
    }
  }

  std::vector<detail::RawShadeTri> shaded_tris;
  if (!cancel_flag.load(std::memory_order_relaxed)) {
    detail::buildShadedTriangles(options, hidden_set, cancel_flag, shaded_tris,
                                 false, /*apply_post_clips=*/false);
    supplementMissingHlrGeometry(scene, options, hidden_set, missing_sil_indices,
                                 fallback_inst_indices, cancel_flag, shaded_tris, segments);
    if (options.z_cut.enabled && options.live_scene != nullptr &&
        !cancel_flag.load(std::memory_order_relaxed)) {
      detail::extractZCutLoops(options, hidden_set, cancel_flag,
                               result.cut_loops, result.cut_loops_json);
    }
  }
  if (cancel_flag.load(std::memory_order_relaxed)) {
    result.cancelled = true;
    result.ok = false;
    return result;
  }

  detail::applyBreakViewCompression(segments, options.break_view);
  detail::clipSegmentsDetailCircle(segments, options.detail_clip);
  if (!result.cut_loops.empty() && options.break_view.axis != BreakAxis::None &&
      !options.break_view.intervals.empty()) {
    detail::applyBreakViewCompressionToCutLoops(result.cut_loops, options.break_view);
    result.cut_loops_json = detail::serializeCutLoopsJson(result.cut_loops);
  }
  detail::applyBreakViewCompressionToTriangles(shaded_tris, options.break_view);
  detail::clipTrianglesDetailCircle(shaded_tris, options.detail_clip);

  const double elapsed_ms = std::chrono::duration<double, std::milli>(
                                std::chrono::steady_clock::now() - t_start)
                                .count();
  detail::dedupAndWriteEd2d(options.view_id, segments, output_ed2d_path, result,
                            elapsed_ms);
  if (result.ok && !result.cancelled) {
    detail::writeShadedMeshFromTriangles(options.view_id, shaded_tris, output_ed2d_path);
  }
  return result;
}

}  // namespace drawtool
