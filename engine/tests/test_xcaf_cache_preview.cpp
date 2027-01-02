#include "cad_engine/cache_io.hpp"
#include "cad_engine/model_importer.hpp"
#include "cad_engine/projection_pipeline.hpp"
#include "cad_engine/vector_exporter.hpp"
#include "edrawcache_format.hpp"

#include <Bnd_Box.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepPrimAPI_MakeBox.hxx>
#include <BRepPrimAPI_MakeCylinder.hxx>
#include <GeomAPI_PointsToBSpline.hxx>
#include <GeomFill_Pipe.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Interface_Static.hxx>
#include <Quantity_Color.hxx>
#include <Quantity_TypeOfColor.hxx>
#include <STEPCAFControl_Writer.hxx>
#include <TCollection_ExtendedString.hxx>
#include <TColgp_Array1OfPnt.hxx>
#include <TDataStd_Name.hxx>
#include <TDF_Label.hxx>
#include <TDocStd_Document.hxx>
#include <TopLoc_Location.hxx>
#include <XCAFApp_Application.hxx>
#include <XCAFDoc_ColorTool.hxx>
#include <XCAFDoc_DocumentTool.hxx>
#include <XCAFDoc_ShapeTool.hxx>
#include <gp_Trsf.hxx>
#include <gp_Vec.hxx>

#include <nlohmann/json.hpp>

#include <atomic>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <sstream>
#include <unordered_set>
#include <vector>

#define CHECK(cond)                                                          \
  do {                                                                       \
    if (!(cond)) {                                                           \
      std::cerr << "CHECK FAILED at " << __FILE__ << ":" << __LINE__ << ": " \
                << #cond << "\n";                                            \
      std::exit(1);                                                          \
    }                                                                        \
  } while (0)

namespace {

std::filesystem::path createTestStepAssembly(const std::filesystem::path& dir) {
  std::filesystem::create_directories(dir);
  const std::filesystem::path step_path = dir / "facility_bay.step";

  Interface_Static::SetCVal("xstep.cascade.unit", "MM");
  Handle(XCAFApp_Application) app = XCAFApp_Application::GetApplication();
  Handle(TDocStd_Document) doc;
  app->NewDocument(TCollection_ExtendedString("MDTV-XCAF"), doc);

  Handle(XCAFDoc_ShapeTool) shape_tool = XCAFDoc_DocumentTool::ShapeTool(doc->Main());
  Handle(XCAFDoc_ColorTool) color_tool = XCAFDoc_DocumentTool::ColorTool(doc->Main());

  // 1) Shared cylindrical column prototype (radius 150 mm, height 4000 mm) to test circle tessellation
  TopoDS_Shape column_shape = BRepPrimAPI_MakeCylinder(150.0, 4000.0).Shape();
  TDF_Label col_proto = shape_tool->AddShape(column_shape, Standard_False);
  TDataStd_Name::Set(col_proto, TCollection_ExtendedString("SteelColumn_C300"));
  Quantity_Color steel_blue(0.15, 0.45, 0.85, Quantity_TOC_sRGB);
  color_tool->SetColor(col_proto, steel_blue, XCAFDoc_ColorGen);

  // 2) Floor slab prototype (10000 x 6000 x 200 mm) at z=0..200
  TopoDS_Shape slab_shape = BRepPrimAPI_MakeBox(10000.0, 6000.0, 200.0).Shape();
  TDF_Label slab_proto = shape_tool->AddShape(slab_shape, Standard_False);
  TDataStd_Name::Set(slab_proto, TCollection_ExtendedString("ConcreteSlab"));
  Quantity_Color slab_grey(0.60, 0.62, 0.65, Quantity_TOC_sRGB);
  color_tool->SetColor(slab_proto, slab_grey, XCAFDoc_ColorGen);

  // 3) Mezzanine girder prototype (8700 x 300 x 200 mm) placed at z=1400..1600
  TopoDS_Shape girder_shape = BRepPrimAPI_MakeBox(8700.0, 300.0, 200.0).Shape();
  TDF_Label girder_proto = shape_tool->AddShape(girder_shape, Standard_False);
  TDataStd_Name::Set(girder_proto, TCollection_ExtendedString("MezzanineGirder"));
  Quantity_Color girder_amber(0.90, 0.55, 0.15, Quantity_TOC_sRGB);
  color_tool->SetColor(girder_proto, girder_amber, XCAFDoc_ColorGen);

  // 4) Root assembly referencing 4 column instances + 1 slab + 1 mezzanine girder (6 instances, 3 protos)
  TDF_Label root_asm = shape_tool->NewShape();
  TDataStd_Name::Set(root_asm, TCollection_ExtendedString("FacilityBay_01"));

  const double col_xy[4][2] = {
      {650.0, 650.0},
      {9350.0, 650.0},
      {650.0, 5350.0},
      {9350.0, 5350.0},
  };
  for (int i = 0; i < 4; ++i) {
    gp_Trsf t;
    t.SetTranslation(gp_Vec(col_xy[i][0], col_xy[i][1], 200.0));
    TDF_Label comp = shape_tool->AddComponent(root_asm, col_proto, TopLoc_Location(t));
    TDataStd_Name::Set(comp, TCollection_ExtendedString(("Col_" + std::to_string(i + 1)).c_str()));
  }
  {
    gp_Trsf t;
    TDF_Label slab_comp = shape_tool->AddComponent(root_asm, slab_proto, TopLoc_Location(t));
    TDataStd_Name::Set(slab_comp, TCollection_ExtendedString("Slab_Base"));
  }
  {
    gp_Trsf t;
    t.SetTranslation(gp_Vec(650.0, 2850.0, 1400.0));
    TDF_Label girder_comp = shape_tool->AddComponent(root_asm, girder_proto, TopLoc_Location(t));
    TDataStd_Name::Set(girder_comp, TCollection_ExtendedString("Girder_Mid"));
  }
  shape_tool->UpdateAssemblies();

  STEPCAFControl_Writer writer;
  writer.SetColorMode(Standard_True);
  writer.SetNameMode(Standard_True);
  CHECK(writer.Transfer(doc, STEPControl_AsIs));
  CHECK(writer.Write(step_path.string().c_str()) == IFSelect_RetDone);

  app->Close(doc);
  return step_path;
}

std::string slurp(const std::filesystem::path& p) {
  std::ifstream ifs(p, std::ios::binary);
  std::ostringstream oss;
  oss << ifs.rdbuf();
  return oss.str();
}

std::vector<drawtool::format::Segment2DRecord> readEd2dSegments(
    const std::filesystem::path& p) {
  std::ifstream ifs(p, std::ios::binary);
  CHECK(ifs.is_open());
  drawtool::format::Projection2DHeader hdr{};
  ifs.read(reinterpret_cast<char*>(&hdr), sizeof(hdr));
  CHECK(std::memcmp(hdr.magic, drawtool::format::kProj2DMagic, 4) == 0);
  std::vector<drawtool::format::Segment2DRecord> segs(hdr.segment_count);
  if (hdr.segment_count > 0) {
    ifs.read(reinterpret_cast<char*>(segs.data()),
             static_cast<std::streamsize>(
                 segs.size() * sizeof(drawtool::format::Segment2DRecord)));
  }
  CHECK(ifs.good());
  return segs;
}

}  // namespace

int main() {
  const std::filesystem::path work_dir =
      std::filesystem::temp_directory_path() / "drawtool_engine_test";
  std::filesystem::remove_all(work_dir);

  const auto step_path = createTestStepAssembly(work_dir);
  CHECK(std::filesystem::exists(step_path));

  // 1) Import STEP with XCAF instancing & RGB preservation (and precomputed SHA-256)
  std::array<uint8_t, 32> sha_bytes{};
  std::string sha_hex;
  CHECK(drawtool::computeFileSha256(step_path, sha_bytes, sha_hex));
  CHECK(sha_hex.size() == 64);

  drawtool::ImporterRegistry registry;
  drawtool::ImportOptions import_opts;
  import_opts.source_path = step_path;
  import_opts.precomputed_sha256 = sha_bytes;
  import_opts.precomputed_sha256_hex = sha_hex;
  auto imported = registry.importFile(import_opts);
  CHECK(imported.ok);
  CHECK(imported.scene.protos.size() == 3);
  CHECK(imported.scene.instances.size() == 6);
  CHECK(imported.scene.bbox.valid);
  CHECK(imported.scene.bbox.max[0] >= 9999.0);
  CHECK(imported.scene.bbox.max[2] >= 4199.0);

  // 2) Write .edrawcache populating in-memory CachedScene, and also verify disk reload parity
  const auto cache_path = work_dir / "facility_bay.edrawcache";
  drawtool::CachedScene in_mem_cached;
  auto written = drawtool::writeSceneCache(imported.scene, cache_path, {}, &in_mem_cached);
  CHECK(written.ok);
  CHECK(written.total_edges >= 36);
  CHECK(in_mem_cached.protos.size() == 3);
  CHECK(in_mem_cached.instances.size() == 6);
  CHECK(in_mem_cached.edges.size() == written.total_edges);

  auto reloaded = drawtool::readSceneCache(cache_path);
  CHECK(reloaded.ok);
  CHECK(reloaded.scene.protos.size() == in_mem_cached.protos.size());
  CHECK(reloaded.scene.instances.size() == in_mem_cached.instances.size());
  CHECK(reloaded.scene.edges.size() == in_mem_cached.edges.size());

  // 3) FastPreview Top Projection -> ED2D (verifies vertical-duplicate deduplication + curved cylinder)
  std::atomic<bool> cancel{false};
  drawtool::ProjectionOptions top_opts;
  top_opts.view_id = 1;
  top_opts.tier = drawtool::ProjectionTier::FastPreview;
  const auto ed2d_top = work_dir / "top_view.ed2d";
  auto proj_top = drawtool::projectSceneToEd2d(in_mem_cached, top_opts, ed2d_top, cancel);
  CHECK(proj_top.ok);
  CHECK(proj_top.segment_count > 0);
  CHECK(proj_top.bbox_2d_mm[2] >= 9999.0);

  // 4) Z-elevation horizontal floorplan cut plane (z_min=1000..z_max=2000 hits girder + cuts columns, omits slab)
  drawtool::ProjectionOptions cut_opts;
  cut_opts.view_id = 2;
  cut_opts.z_cut.enabled = true;
  cut_opts.z_cut.z_min_mm = 1000.0;
  cut_opts.z_cut.z_max_mm = 2000.0;
  const auto ed2d_cut = work_dir / "floorplan_cut.ed2d";
  auto proj_cut = drawtool::projectSceneToEd2d(reloaded.scene, cut_opts, ed2d_cut, cancel);
  CHECK(proj_cut.ok);
  CHECK(proj_cut.segment_count > 0);
  CHECK(proj_cut.segment_count < proj_top.segment_count);

  // 5) Zero-GPL DXF R2010, SVG, and PDF exports (legacy no-overlay mode)
  const auto dxf_path = work_dir / "top_view.dxf";
  const auto svg_path = work_dir / "top_view.svg";
  const auto pdf_path = work_dir / "top_view.pdf";

  CHECK(drawtool::exportEd2dToVector(ed2d_top, drawtool::VectorFormat::Dxf, dxf_path).ok);
  CHECK(drawtool::exportEd2dToVector(ed2d_top, drawtool::VectorFormat::Svg, svg_path).ok);
  CHECK(drawtool::exportEd2dToVector(ed2d_top, drawtool::VectorFormat::Pdf, pdf_path).ok);

  const std::string dxf_text = slurp(dxf_path);
  const std::string svg_text = slurp(svg_path);
  const std::string pdf_text = slurp(pdf_path);
  CHECK(dxf_text.find("AC1024") != std::string::npos);
  CHECK(dxf_text.find("420\n") != std::string::npos);
  CHECK(svg_text.find("<svg") != std::string::npos);
  CHECK(pdf_text.find("%PDF-1.4") == 0);

  // 6) Phase 2: Fusion .meta.json BOM metadata + atomic .bom.json sidecar
  const auto meta_path = work_dir / "facility_bay.meta.json";
  {
    nlohmann::json meta = {
        {"schemaVersion", 1},
        {"designName", "FacilityBay_01"},
        {"units", "mm"},
        {"occurrences",
         nlohmann::json::array({
             {
                 {"name", "Girder_Mid"},
                 {"partNumber", "PN-GIRDER-8700"},
                 {"description", "Mezzanine Steel Girder"},
                 {"material", "A36 Structural Steel"},
                 {"massKg", 312.5},
                 {"suppressed", false},
                 {"customProperties", {{"Vendor", "AcmeSteel"}, {"Finish", "Primer"}}},
             },
         })},
    };
    std::ofstream mofs(meta_path);
    mofs << meta.dump(2);
  }
  drawtool::ImportOptions meta_import_opts = import_opts;
  meta_import_opts.meta_json_path = meta_path;
  auto meta_imported = registry.importFile(meta_import_opts);
  CHECK(meta_imported.ok);
  const auto meta_cache_path = work_dir / "facility_bay_meta.edrawcache";
  CHECK(drawtool::writeSceneCache(meta_imported.scene, meta_cache_path).ok);
  const auto bom_path = std::filesystem::path(meta_cache_path.string() + ".bom.json");
  CHECK(std::filesystem::exists(bom_path));
  const auto bom_json = nlohmann::json::parse(slurp(bom_path));
  CHECK(bom_json["schemaVersion"] == 1);
  bool found_girder_bom = false;
  for (const auto& [nid, entry] : bom_json["nodes"].items()) {
    (void)nid;
    if (entry.value("partNumber", "") == "PN-GIRDER-8700") {
      found_girder_bom = true;
      CHECK(entry["description"] == "Mezzanine Steel Girder");
      CHECK(entry["material"] == "A36 Structural Steel");
      CHECK(std::abs(entry["massKg"].get<double>() - 312.5) < 1e-6);
      CHECK(entry["customProperties"]["Vendor"] == "AcmeSteel");
      CHECK(entry["fullPath"].get<std::string>().find("Girder_Mid") != std::string::npos);
    }
  }
  CHECK(found_girder_bom);

  // 7) Phase 2: Tier 2 HLRBRep_PolyAlgo (Top, Front, Isometric) + hidden node exclusion
  drawtool::ProjectionOptions poly_top_opts;
  poly_top_opts.view_id = 10;
  poly_top_opts.tier = drawtool::ProjectionTier::HlrPoly;
  poly_top_opts.live_scene = &imported.scene;
  const auto ed2d_poly_top = work_dir / "poly_top.ed2d";
  auto proj_poly_top =
      drawtool::projectSceneToEd2d(in_mem_cached, poly_top_opts, ed2d_poly_top, cancel);
  CHECK(proj_poly_top.ok);
  CHECK(!proj_poly_top.cancelled);
  CHECK(proj_poly_top.segment_count > 0);
  CHECK(proj_poly_top.bbox_2d_mm[2] >= 9999.0);
  const auto poly_top_segs = readEd2dSegments(ed2d_poly_top);
  bool poly_has_styled = false;
  for (const auto& s : poly_top_segs) {
    if ((s.style_flags & (drawtool::format::kStyleFlagHidden |
                          drawtool::format::kStyleFlagSilhouette)) != 0) {
      poly_has_styled = true;
      break;
    }
  }
  CHECK(poly_has_styled);

  // Front view (world Z maps to +Y)
  drawtool::ProjectionOptions poly_front_opts = poly_top_opts;
  poly_front_opts.view_id = 11;
  poly_front_opts.view_matrix = {
      1.0, 0.0, 0.0, 0.0,
      0.0, 0.0, 1.0, 0.0,
      0.0, -1.0, 0.0, 0.0,
      0.0, 0.0, 0.0, 1.0,
  };
  auto proj_poly_front = drawtool::projectSceneToEd2d(
      in_mem_cached, poly_front_opts, work_dir / "poly_front.ed2d", cancel);
  CHECK(proj_poly_front.ok);
  CHECK(proj_poly_front.segment_count > 0);
  CHECK(proj_poly_front.bbox_2d_mm[3] >= 4199.0);

  // Isometric view
  const double c45 = 0.7071067811865476;
  const double s35 = 0.5773502691896258;
  drawtool::ProjectionOptions poly_iso_opts = poly_top_opts;
  poly_iso_opts.view_id = 12;
  poly_iso_opts.view_matrix = {
      c45, -c45, 0.0, 0.0,
      0.5 * s35, 0.5 * s35, 0.816496580927726, 0.0,
      0.5, 0.5, -0.7071067811865476, 0.0,
      0.0, 0.0, 0.0, 1.0,
  };
  auto proj_poly_iso = drawtool::projectSceneToEd2d(
      in_mem_cached, poly_iso_opts, work_dir / "poly_iso.ed2d", cancel);
  CHECK(proj_poly_iso.ok);
  CHECK(proj_poly_iso.segment_count > 0);

  // Hidden node exclusion (hide first column instance)
  const uint32_t hidden_col_id = imported.scene.instances[0].node_id;
  drawtool::ProjectionOptions hidden_opts = poly_top_opts;
  hidden_opts.hidden_node_ids = {hidden_col_id};
  auto proj_hidden = drawtool::projectSceneToEd2d(
      in_mem_cached, hidden_opts, work_dir / "poly_hidden.ed2d", cancel);
  CHECK(proj_hidden.ok);
  CHECK(proj_hidden.segment_count > 0);
  CHECK(proj_hidden.segment_count < proj_poly_top.segment_count);
  for (const auto& s : readEd2dSegments(work_dir / "poly_hidden.ed2d")) {
    CHECK(s.entity_id != hidden_col_id);
  }

  // 8) Phase 2: Tier 3 HLRBRep_Algo + cancellation check
  drawtool::ProjectionOptions exact_opts;
  exact_opts.view_id = 20;
  exact_opts.tier = drawtool::ProjectionTier::HlrExact;
  exact_opts.live_scene = &imported.scene;
  const auto ed2d_exact = work_dir / "exact_top.ed2d";
  auto proj_exact =
      drawtool::projectSceneToEd2d(in_mem_cached, exact_opts, ed2d_exact, cancel);
  CHECK(proj_exact.ok);
  CHECK(!proj_exact.cancelled);
  CHECK(proj_exact.segment_count >= 24);
  CHECK(proj_exact.bbox_2d_mm[2] >= 9999.0);
  bool exact_has_styled = false;
  for (const auto& s : readEd2dSegments(ed2d_exact)) {
    if ((s.style_flags & (drawtool::format::kStyleFlagHidden |
                          drawtool::format::kStyleFlagSilhouette)) != 0) {
      exact_has_styled = true;
      break;
    }
  }
  CHECK(exact_has_styled);

  std::atomic<bool> pre_cancelled{true};
  auto proj_cancel = drawtool::projectSceneToEd2d(
      in_mem_cached, exact_opts, work_dir / "exact_cancel.ed2d", pre_cancelled);
  CHECK(proj_cancel.ok);
  CHECK(proj_cancel.cancelled);

  // 9) Phase 2C: Zero-TKBO Section View slicing slab + girder at Y = 2950 mm
  drawtool::ProjectionOptions sec_opts;
  sec_opts.view_id = 30;
  sec_opts.tier = drawtool::ProjectionTier::FastPreview;
  sec_opts.live_scene = &imported.scene;
  sec_opts.section.kind = drawtool::SectionKind::Full;
  sec_opts.section.cutting_polyline = {{0.0, 2950.0}, {10000.0, 2950.0}};
  const auto ed2d_sec = work_dir / "section_aa.ed2d";
  auto proj_sec =
      drawtool::projectSceneToEd2d(in_mem_cached, sec_opts, ed2d_sec, cancel);
  CHECK(proj_sec.ok);
  CHECK(proj_sec.segment_count > 0);
  CHECK(!proj_sec.cut_loops.empty());
  CHECK(proj_sec.cut_loops_json.find("points") != std::string::npos);
  bool sec_has_cut_flag = false;
  for (const auto& s : readEd2dSegments(ed2d_sec)) {
    if ((s.style_flags & drawtool::format::kStyleFlagSectionCut) != 0) {
      sec_has_cut_flag = true;
      break;
    }
  }
  CHECK(sec_has_cut_flag);

  // 10) Phase 2C: Detail View circular clip around Col_1 (650, 650, r=500)
  drawtool::ProjectionOptions det_opts;
  det_opts.view_id = 31;
  det_opts.tier = drawtool::ProjectionTier::FastPreview;
  det_opts.detail_clip = {true, 650.0, 650.0, 500.0};
  const auto ed2d_det = work_dir / "detail_b.ed2d";
  auto proj_det =
      drawtool::projectSceneToEd2d(in_mem_cached, det_opts, ed2d_det, cancel);
  CHECK(proj_det.ok);
  CHECK(proj_det.segment_count > 0);
  for (const auto& s : readEd2dSegments(ed2d_det)) {
    CHECK(std::hypot(s.x0 - 650.0, s.y0 - 650.0) <= 501.0);
    CHECK(std::hypot(s.x1 - 650.0, s.y1 - 650.0) <= 501.0);
  }

  // 11) Phase 2C: Break View compressing X span [2500, 7500] with 200 mm gap
  drawtool::ProjectionOptions brk_opts;
  brk_opts.view_id = 32;
  brk_opts.tier = drawtool::ProjectionTier::FastPreview;
  brk_opts.break_view.axis = drawtool::BreakAxis::X;
  brk_opts.break_view.intervals = {{2500.0, 7500.0}};
  brk_opts.break_view.gap_mm = 200.0;
  auto proj_brk = drawtool::projectSceneToEd2d(
      in_mem_cached, brk_opts, work_dir / "break_x.ed2d", cancel);
  CHECK(proj_brk.ok);
  CHECK(proj_brk.segment_count > 0);
  const double brk_span_x = proj_brk.bbox_2d_mm[2] - proj_brk.bbox_2d_mm[0];
  CHECK(brk_span_x < 6000.0);

  // 12) Phase 2: Composite DXF/SVG/PDF export with rich overlay JSON
  nlohmann::json overlay = {
      {"schemaVersion", 1},
      {"mode", "sheet"},
      {"sheet",
       {{"paperStandard", "ISO_A1"},
        {"widthMm", 841.0},
        {"heightMm", 594.0},
        {"marginLeftMm", 20.0},
        {"marginMm", 10.0},
        {"sheetNumber", "1/1"},
        {"sheetName", "Bay 01 Plan"}}},
      {"viewTransform",
       {{"originMm", {80.0, 120.0}},
        {"scale", 0.05},
        {"clipRectMm", {20.0, 10.0, 831.0, 584.0}}}},
      {"layers",
       nlohmann::json::array({
           {{"id", 0}, {"name", "Concrete Slab"}, {"visible", true}, {"frozen", false}, {"plottable", true}, {"colorOverrideRgba", nullptr}, {"lineweightMm", 0.35}, {"linetype", "Continuous"}},
           {{"id", 1}, {"name", "Hidden Overhead"}, {"visible", true}, {"frozen", false}, {"plottable", true}, {"colorOverrideRgba", 4286578688u}, {"lineweightMm", 0.25}, {"linetype", "Hidden"}},
       })},
      {"hiddenNodeIds", nlohmann::json::array()},
      {"lines",
       nlohmann::json::array({
           {{"x0", 20.0}, {"y0", 10.0}, {"x1", 831.0}, {"y1", 10.0}, {"rgba", 4278190080u}, {"layerId", 0}, {"lineweightMm", 0.5}, {"linetype", "Continuous"}},
       })},
      {"polylines",
       nlohmann::json::array({
           {{"points", {{20.0, 10.0}, {831.0, 10.0}, {831.0, 584.0}, {20.0, 584.0}}}, {"closed", true}, {"rgba", 4278190080u}, {"layerId", 0}, {"lineweightMm", 0.5}, {"linetype", "Continuous"}},
       })},
      {"circles",
       nlohmann::json::array({
           {{"cx", 700.0}, {"cy", 100.0}, {"radius", 12.0}, {"rgba", 4278190080u}, {"layerId", 1}, {"lineweightMm", 0.25}, {"linetype", "Hidden"}},
       })},
      {"arcs",
       nlohmann::json::array({
           {{"cx", 200.0}, {"cy", 200.0}, {"radius", 20.0}, {"startDeg", 0.0}, {"endDeg", 90.0}, {"rgba", 4278190080u}, {"layerId", 0}, {"lineweightMm", 0.25}, {"linetype", "Center"}},
       })},
      {"polygons",
       nlohmann::json::array({
           {{"points", {{100.0, 100.0}, {110.0, 100.0}, {105.0, 108.0}}}, {"fillRgba", 4280361249u}, {"strokeRgba", 4278190080u}, {"layerId", 0}},
       })},
      {"texts",
       nlohmann::json::array({
           {{"x", 650.0}, {"y", 35.0}, {"text", "BAY 01 (SHEET 1/1)"}, {"heightMm", 5.0}, {"rotationDeg", 0.0}, {"align", "center"}, {"rgba", 4278190080u}, {"layerId", 0}},
       })},
  };
  const std::string overlay_str = overlay.dump();
  const auto cdxf = work_dir / "composite.dxf";
  const auto csvg = work_dir / "composite.svg";
  const auto cpdf = work_dir / "composite.pdf";
  CHECK(drawtool::exportEd2dToVector(ed2d_poly_top, drawtool::VectorFormat::Dxf, cdxf, overlay_str).ok);
  CHECK(drawtool::exportEd2dToVector(ed2d_poly_top, drawtool::VectorFormat::Svg, csvg, overlay_str).ok);
  CHECK(drawtool::exportEd2dToVector(ed2d_poly_top, drawtool::VectorFormat::Pdf, cpdf, overlay_str).ok);

  const std::string cdxf_text = slurp(cdxf);
  CHECK(cdxf_text.find("AC1024") != std::string::npos);
  CHECK(cdxf_text.find("LTYPE") != std::string::npos);
  CHECK(cdxf_text.find("DASHED") != std::string::npos);
  CHECK(cdxf_text.find("370\n") != std::string::npos);
  CHECK(cdxf_text.find("LWPOLYLINE") != std::string::npos);
  CHECK(cdxf_text.find("CIRCLE") != std::string::npos);
  CHECK(cdxf_text.find("ARC") != std::string::npos);
  CHECK(cdxf_text.find("HATCH") != std::string::npos);
  CHECK(cdxf_text.find("MTEXT") != std::string::npos);

  const std::string csvg_text = slurp(csvg);
  CHECK(csvg_text.find("width=\"841") != std::string::npos);
  CHECK(csvg_text.find("<clipPath") != std::string::npos);
  CHECK(csvg_text.find("<circle") != std::string::npos);
  CHECK(csvg_text.find("<text") != std::string::npos);
  CHECK(csvg_text.find("stroke-dasharray") != std::string::npos);

  const std::string cpdf_text = slurp(cpdf);
  CHECK(cpdf_text.find("%PDF-1.4") == 0);
  CHECK(cpdf_text.find("/BaseFont /Helvetica") != std::string::npos);
  CHECK(cpdf_text.find("/MediaBox") != std::string::npos);
  CHECK(cpdf_text.find("xref\n") != std::string::npos);
  CHECK(cpdf_text.find("%%EOF") != std::string::npos);

  // 13) Optional IfcConvert importer gracefully reports missing binary
  const auto dummy_ifc = work_dir / "sample.ifc";
  {
    std::ofstream iofs(dummy_ifc);
    iofs << "ISO-10303-21;\nEND-ISO-10303-21;\n";
  }
  drawtool::ImportOptions ifc_opts;
  ifc_opts.source_path = dummy_ifc;
  auto ifc_res = registry.importFile(ifc_opts);
  CHECK(!ifc_res.ok);
  CHECK(ifc_res.error_message.find("IfcConvert") != std::string::npos);

  // 14) Phase 5: EDSH v2 depth-sorted shade, section-clipped shade, FastPreview Z-buffer HLR, circular clip, opacity & explicit color priority
  auto verifyShadeV2 = [](const std::filesystem::path& ed2d_file) -> uint32_t {
    const std::filesystem::path sp = ed2d_file.string() + ".shade";
    CHECK(std::filesystem::exists(sp));
    std::ifstream ifs(sp, std::ios::binary | std::ios::ate);
    CHECK(ifs.is_open());
    const auto fsize = static_cast<size_t>(ifs.tellg());
    CHECK(fsize >= 32);
    ifs.seekg(0, std::ios::beg);
    std::vector<uint8_t> buf(fsize);
    ifs.read(reinterpret_cast<char*>(buf.data()), static_cast<std::streamsize>(fsize));
    CHECK(std::memcmp(buf.data(), "EDSH", 4) == 0);
    uint32_t version = 0, tri_count = 0;
    std::memcpy(&version, buf.data() + 4, 4);
    std::memcpy(&tri_count, buf.data() + 12, 4);
    CHECK(version == 2);
    CHECK(tri_count > 0);
    CHECK(fsize == 32 + static_cast<size_t>(tri_count) * 48);
    for (uint32_t i = 0; i < tri_count; ++i) {
      const size_t base = 32 + static_cast<size_t>(i) * 48;
      float z0 = 0.0f, z1 = 0.0f, z2 = 0.0f;
      std::memcpy(&z0, buf.data() + base + 8, 4);
      std::memcpy(&z1, buf.data() + base + 20, 4);
      std::memcpy(&z2, buf.data() + base + 32, 4);
      CHECK(z0 >= 0.0f && z0 <= 1.0f);
      CHECK(z1 >= 0.0f && z1 <= 1.0f);
      CHECK(z2 >= 0.0f && z2 <= 1.0f);
    }
    return tri_count;
  };
  const uint32_t poly_tris = verifyShadeV2(ed2d_poly_top);
  const uint32_t sec_tris = verifyShadeV2(ed2d_sec);
  CHECK(poly_tris > 0);
  CHECK(sec_tris > 0);

  // FastPreview with live_scene activates 1536x1536 Z-buffer hidden-edge classification + EDSH v2
  drawtool::ProjectionOptions fp_zb_opts = top_opts;
  fp_zb_opts.view_id = 40;
  fp_zb_opts.live_scene = &imported.scene;
  fp_zb_opts.view_matrix = poly_front_opts.view_matrix;
  const auto ed2d_fp_zb = work_dir / "fp_zbuf.ed2d";
  auto proj_fp_zb = drawtool::projectSceneToEd2d(in_mem_cached, fp_zb_opts, ed2d_fp_zb, cancel);
  CHECK(proj_fp_zb.ok);
  CHECK(proj_fp_zb.segment_count > 0);
  const auto fp_zb_segs = readEd2dSegments(ed2d_fp_zb);
  bool fp_has_hidden = false;
  for (const auto& s : fp_zb_segs) {
    if ((s.style_flags & drawtool::format::kStyleFlagHidden) != 0) {
      fp_has_hidden = true;
      break;
    }
  }
  CHECK(fp_has_hidden);
  CHECK(verifyShadeV2(ed2d_fp_zb) > 0);

  // Export circular detail clip + B/W HLR style with explicit Conduit Green color override & 0.35 opacity
  uint32_t override_node_id = 0;
  for (const auto& s : poly_top_segs) {
    if ((s.style_flags & drawtool::format::kStyleFlagHidden) != 0) continue;
    const double mx = 120.0 + 0.5 * (s.x0 + s.x1) * 0.05;
    const double my = 120.0 + 0.5 * (s.y0 + s.y1) * 0.05;
    if (std::hypot(mx - 360.0, my - 260.0) <= 170.0) {
      override_node_id = s.entity_id;
      break;
    }
  }
  CHECK(override_node_id != 0);
  nlohmann::json p5_overlay = {
      {"schemaVersion", 1},
      {"mode", "sheet"},
      {"sheet",
       {{"paperStandard", "ISO_A1"},
        {"widthMm", 841.0},
        {"heightMm", 594.0},
        {"marginLeftMm", 18.0},
        {"marginMm", 10.0},
        {"sheetNumber", "1/1"},
        {"sheetName", "Phase 5 Detail"}}},
      {"viewTransform",
       {{"originMm", {120.0, 120.0}},
        {"scale", 0.05},
        {"displayStyle", "wireframe_no_hidden_bw"},
        {"clipCircleMm", {360.0, 260.0, 180.0}}}},
      {"layers",
       nlohmann::json::array({
           {{"id", 0}, {"name", "Visible"}, {"visible", true}, {"frozen", false}, {"plottable", true}, {"colorOverrideRgba", nullptr}, {"lineweightMm", 0.25}, {"linetype", "Continuous"}},
       })},
      {"hiddenNodeIds", nlohmann::json::array()},
      {"nodeColorOverrides", {{std::to_string(override_node_id), 0xFF4AA316u}}},
      {"nodeOpacityOverrides", {{std::to_string(override_node_id), 0.35}}},
      {"lines", nlohmann::json::array()},
      {"polylines", nlohmann::json::array()},
      {"circles", nlohmann::json::array()},
      {"arcs", nlohmann::json::array()},
      {"polygons", nlohmann::json::array()},
      {"texts", nlohmann::json::array()},
  };
  const std::string p5_overlay_str = p5_overlay.dump();
  const auto p5_svg = work_dir / "phase5_detail.svg";
  const auto p5_pdf = work_dir / "phase5_detail.pdf";
  CHECK(drawtool::exportEd2dToVector(ed2d_poly_top, drawtool::VectorFormat::Svg, p5_svg, p5_overlay_str).ok);
  CHECK(drawtool::exportEd2dToVector(ed2d_poly_top, drawtool::VectorFormat::Pdf, p5_pdf, p5_overlay_str).ok);

  const std::string p5_svg_text = slurp(p5_svg);
  CHECK(p5_svg_text.find("<clipPath") != std::string::npos);
  CHECK(p5_svg_text.find("<circle") != std::string::npos);
  CHECK(p5_svg_text.find("stroke-opacity=\"0.349") != std::string::npos);
  CHECK(p5_svg_text.find("rgb(22,163,74)") != std::string::npos);
  CHECK(p5_svg_text.find("rgb(15,23,42)") != std::string::npos);

  const std::string p5_pdf_text = slurp(p5_pdf);
  CHECK(p5_pdf_text.find("c h W n\n") != std::string::npos);
  CHECK(p5_pdf_text.find("/ExtGState") != std::string::npos);
  CHECK(p5_pdf_text.find("/GS35") != std::string::npos);
  CHECK(p5_pdf_text.find("0.086 0.639 0.290 RG") != std::string::npos);

  // 15) Phase 6: Mixed per-body wireframe/shaded display style, fill opacity, 9 linetypes & custom fonts
  nlohmann::json p6_overlay = {
      {"schemaVersion", 1},
      {"mode", "sheet"},
      {"sheet",
       {{"paperStandard", "ISO_A1"},
        {"widthMm", 841.0},
        {"heightMm", 594.0},
        {"marginLeftMm", 18.0},
        {"marginMm", 10.0},
        {"sheetNumber", "1/1"},
        {"sheetName", "Phase 6 Mixed"}}},
      {"viewTransform",
       {{"originMm", {100.0, 100.0}},
        {"scale", 0.05},
        {"displayStyle", "wireframe_color"},
        {"clipRectMm", {20.0, 10.0, 820.0, 580.0}},
        {"nodeDisplayStyleOverrides", {{std::to_string(override_node_id), "shaded_color"}}},
        {"nodeFillOpacityOverrides", {{std::to_string(override_node_id), 0.40}}}}},
      {"layers",
       nlohmann::json::array({
           {{"id", 0}, {"name", "Visible"}, {"visible", true}, {"frozen", false}, {"plottable", true}, {"colorOverrideRgba", nullptr}, {"lineweightMm", 0.25}, {"linetype", "Continuous"}},
       })},
      {"hiddenNodeIds", nlohmann::json::array()},
      {"lines",
       nlohmann::json::array({
           {{"x0", 20.0}, {"y0", 20.0}, {"x1", 120.0}, {"y1", 20.0}, {"rgba", 0xFF000000u}, {"layerId", 0}, {"lineweightMm", 0.5}, {"linetype", "Dotted"}},
           {{"x0", 20.0}, {"y0", 30.0}, {"x1", 120.0}, {"y1", 30.0}, {"rgba", 0xFF000000u}, {"layerId", 0}, {"lineweightMm", 0.5}, {"linetype", "DashDot"}},
           {{"x0", 20.0}, {"y0", 40.0}, {"x1", 120.0}, {"y1", 40.0}, {"rgba", 0xFF000000u}, {"layerId", 0}, {"lineweightMm", 0.5}, {"linetype", "LongDash"}},
           {{"x0", 20.0}, {"y0", 50.0}, {"x1", 120.0}, {"y1", 50.0}, {"rgba", 0xFF000000u}, {"layerId", 0}, {"lineweightMm", 0.5}, {"linetype", "Dashed"}},
       })},
      {"polylines", nlohmann::json::array()},
      {"circles", nlohmann::json::array()},
      {"arcs", nlohmann::json::array()},
      {"polygons", nlohmann::json::array()},
      {"texts",
       nlohmann::json::array({
           {{"x", 200.0}, {"y", 100.0}, {"text", "CUSTOM FONT NOTE"}, {"heightMm", 4.0}, {"rotationDeg", 0.0}, {"align", "left"}, {"rgba", 0xFF000000u}, {"layerId", 0}, {"fontFamily", "Times New Roman, serif"}, {"bold", true}, {"italic", true}},
       })},
  };
  const std::string p6_overlay_str = p6_overlay.dump();
  const auto p6_dxf = work_dir / "phase6_mixed.dxf";
  const auto p6_svg = work_dir / "phase6_mixed.svg";
  const auto p6_pdf = work_dir / "phase6_mixed.pdf";
  CHECK(drawtool::exportEd2dToVector(ed2d_poly_top, drawtool::VectorFormat::Dxf, p6_dxf, p6_overlay_str).ok);
  CHECK(drawtool::exportEd2dToVector(ed2d_poly_top, drawtool::VectorFormat::Svg, p6_svg, p6_overlay_str).ok);
  CHECK(drawtool::exportEd2dToVector(ed2d_poly_top, drawtool::VectorFormat::Pdf, p6_pdf, p6_overlay_str).ok);

  const std::string p6_dxf_text = slurp(p6_dxf);
  CHECK(p6_dxf_text.find("DOTTED") != std::string::npos);
  CHECK(p6_dxf_text.find("DASHDOT") != std::string::npos);
  CHECK(p6_dxf_text.find("LONGDASH") != std::string::npos);
  CHECK(p6_dxf_text.find("DASHED") != std::string::npos);
  CHECK(p6_dxf_text.find("\\fTimes New Roman|b1|i1;") != std::string::npos);

  const std::string p6_svg_text = slurp(p6_svg);
  CHECK(p6_svg_text.find("<polygon ") != std::string::npos);
  CHECK(p6_svg_text.find("fill-opacity=\"0.400\"") != std::string::npos);
  CHECK(p6_svg_text.find("stroke-dasharray=\"0.60,1.10\"") != std::string::npos);
  CHECK(p6_svg_text.find("stroke-dasharray=\"3.00,1.00,0.60,1.00\"") != std::string::npos);
  CHECK(p6_svg_text.find("stroke-dasharray=\"5.00,1.50\"") != std::string::npos);
  CHECK(p6_svg_text.find("stroke-dasharray=\"2.50,1.25\"") != std::string::npos);
  CHECK(p6_svg_text.find("font-family=\"Times New Roman, serif\"") != std::string::npos);
  CHECK(p6_svg_text.find("font-weight=\"700\"") != std::string::npos);
  CHECK(p6_svg_text.find("font-style=\"italic\"") != std::string::npos);

  const std::string p6_pdf_text = slurp(p6_pdf);
  CHECK(p6_pdf_text.find("/GS40 gs") != std::string::npos);
  CHECK(p6_pdf_text.find("[1 2.2] 0 d") != std::string::npos);
  CHECK(p6_pdf_text.find("[6 2 1.2 2] 0 d") != std::string::npos);
  CHECK(p6_pdf_text.find("[10 3] 0 d") != std::string::npos);
  CHECK(p6_pdf_text.find("[5 2.5] 0 d") != std::string::npos);
  CHECK(p6_pdf_text.find("/F8 ") != std::string::npos);
  CHECK(p6_pdf_text.find("/BaseFont /Times-BoldItalic") != std::string::npos);

  // 16) Phase 8: Section handedness/HLR, upright vertical cut, break shade gap, stale .shade removal & Continuous section cut export
  {
    const auto sec_segs = readEd2dSegments(ed2d_sec);
    const uint32_t col1_id = imported.scene.instances[0].node_id;  // (650, 650) -> y < 2950, excluded
    const uint32_t col2_id = imported.scene.instances[1].node_id;  // (9350, 650) -> y < 2950, excluded
    const uint32_t col3_id = imported.scene.instances[2].node_id;  // (650, 5350) -> u < 2000
    const uint32_t col4_id = imported.scene.instances[3].node_id;  // (9350, 5350) -> u > 5000
    bool saw_col3 = false;
    bool saw_col4 = false;
    for (const auto& s : sec_segs) {
      CHECK(s.entity_id != col1_id);
      CHECK(s.entity_id != col2_id);
      if (s.entity_id == col3_id) {
        saw_col3 = true;
        CHECK(s.x0 < 2000.0 && s.x1 < 2000.0);
      }
      if (s.entity_id == col4_id) {
        saw_col4 = true;
        CHECK(s.x0 > 5000.0 && s.x1 > 5000.0);
      }
    }
    CHECK(saw_col3);
    CHECK(saw_col4);

    // Cut at y=100 keeps Col_1 directly in front of Col_3 across z=200..4200 -> Z-buffer HLR marks hidden edges
    drawtool::ProjectionOptions sec_occ_opts = sec_opts;
    sec_occ_opts.view_id = 44;
    sec_occ_opts.section.cutting_polyline = {{0.0, 100.0}, {10000.0, 100.0}};
    const auto ed2d_sec_occ = work_dir / "section_occ.ed2d";
    auto proj_sec_occ =
        drawtool::projectSceneToEd2d(in_mem_cached, sec_occ_opts, ed2d_sec_occ, cancel);
    CHECK(proj_sec_occ.ok);
    bool sec_has_hidden = false;
    for (const auto& s : readEd2dSegments(ed2d_sec_occ)) {
      if ((s.style_flags & drawtool::format::kStyleFlagHidden) != 0) {
        sec_has_hidden = true;
        break;
      }
    }
    CHECK(sec_has_hidden);

    // Exported section DXF/SVG must emit cut lines as Continuous (never dashed "Section" linetype)
    const auto sec_dxf = work_dir / "section_aa.dxf";
    const auto sec_svg = work_dir / "section_aa.svg";
    CHECK(drawtool::exportEd2dToVector(ed2d_sec, drawtool::VectorFormat::Dxf, sec_dxf).ok);
    CHECK(drawtool::exportEd2dToVector(ed2d_sec, drawtool::VectorFormat::Svg, sec_svg).ok);
    const std::string sec_dxf_text = slurp(sec_dxf);
    CHECK(sec_dxf_text.find("\nSECTION\n") == std::string::npos ||
          sec_dxf_text.find("6\nSection\n") == std::string::npos);
    CHECK(sec_dxf_text.find("6\nContinuous\n") != std::string::npos ||
          sec_dxf_text.find("BYLAYER") == std::string::npos);

    // Verify break view companion .shade has zero triangles inside or crossing the removed gap (2501, 2699)
    drawtool::ProjectionOptions brk_shade_opts = brk_opts;
    brk_shade_opts.view_id = 41;
    brk_shade_opts.live_scene = &imported.scene;
    const auto ed2d_brk_shade = work_dir / "break_x_shade.ed2d";
    auto proj_brk_shade =
        drawtool::projectSceneToEd2d(in_mem_cached, brk_shade_opts, ed2d_brk_shade, cancel);
    CHECK(proj_brk_shade.ok);
    CHECK(verifyShadeV2(ed2d_brk_shade) > 0);
    {
      const std::filesystem::path sp = ed2d_brk_shade.string() + ".shade";
      std::ifstream ifs(sp, std::ios::binary | std::ios::ate);
      CHECK(ifs.is_open());
      const auto fsize = static_cast<size_t>(ifs.tellg());
      ifs.seekg(0, std::ios::beg);
      std::vector<uint8_t> buf(fsize);
      ifs.read(reinterpret_cast<char*>(buf.data()), static_cast<std::streamsize>(fsize));
      uint32_t tri_count = 0;
      double origin_x = 0.0;
      std::memcpy(&tri_count, buf.data() + 12, 4);
      std::memcpy(&origin_x, buf.data() + 16, 8);
      for (uint32_t i = 0; i < tri_count; ++i) {
        const size_t base = 32 + static_cast<size_t>(i) * 48;
        float x0 = 0.0f, x1 = 0.0f, x2 = 0.0f;
        std::memcpy(&x0, buf.data() + base + 0, 4);
        std::memcpy(&x1, buf.data() + base + 12, 4);
        std::memcpy(&x2, buf.data() + base + 24, 4);
        const double wx0 = origin_x + static_cast<double>(x0);
        const double wx1 = origin_x + static_cast<double>(x1);
        const double wx2 = origin_x + static_cast<double>(x2);
        CHECK(!(wx0 > 2501.0 && wx0 < 2699.0));
        CHECK(!(wx1 > 2501.0 && wx1 < 2699.0));
        CHECK(!(wx2 > 2501.0 && wx2 < 2699.0));
        const double tmin = std::min({wx0, wx1, wx2});
        const double tmax = std::max({wx0, wx1, wx2});
        CHECK(!(tmin < 2501.0 && tmax > 2699.0));
      }
    }

    // Upright vertical section cut on Front view keeps world +Z upright (height ~4200, depth ~6000)
    drawtool::ProjectionOptions vsec_opts;
    vsec_opts.view_id = 42;
    vsec_opts.tier = drawtool::ProjectionTier::FastPreview;
    vsec_opts.live_scene = &imported.scene;
    vsec_opts.section.kind = drawtool::SectionKind::Full;
    vsec_opts.section.parent_view_matrix = poly_front_opts.view_matrix;
    vsec_opts.section.cutting_polyline = {{5000.0, 0.0}, {5000.0, 4200.0}};
    const auto ed2d_vsec = work_dir / "section_vert_front.ed2d";
    auto proj_vsec = drawtool::projectSceneToEd2d(in_mem_cached, vsec_opts, ed2d_vsec, cancel);
    CHECK(proj_vsec.ok);
    CHECK(proj_vsec.segment_count > 0);
    const double vsec_h = proj_vsec.bbox_2d_mm[3] - proj_vsec.bbox_2d_mm[1];
    const double vsec_w = proj_vsec.bbox_2d_mm[2] - proj_vsec.bbox_2d_mm[0];
    CHECK(vsec_h >= 4100.0 && vsec_h <= 4300.0);
    CHECK(vsec_w >= 5900.0 && vsec_w <= 6100.0);

    // Stale .shade file is removed when projection yields empty triangles
    const auto ed2d_empty = work_dir / "empty_shade.ed2d";
    const auto stale_shade = std::filesystem::path(ed2d_empty.string() + ".shade");
    {
      std::ofstream ofs(stale_shade, std::ios::binary);
      ofs << "STALE";
    }
    CHECK(std::filesystem::exists(stale_shade));
    drawtool::ProjectionOptions empty_opts = top_opts;
    empty_opts.view_id = 43;
    empty_opts.live_scene = &imported.scene;
    for (const auto& inst : imported.scene.instances) {
      empty_opts.hidden_node_ids.push_back(inst.node_id);
    }
    auto proj_empty = drawtool::projectSceneToEd2d(in_mem_cached, empty_opts, ed2d_empty, cancel);
    CHECK(proj_empty.ok);
    CHECK(!std::filesystem::exists(stale_shade));
  }

  // 17) PR #10 follow-up regression tests: mirrored section instances, fair per-body shading,
  //     detail-circle high-res Z-buffer occlusion, and offset section dominant-segment selection
  {
    auto readShadeEntityIds = [](const std::filesystem::path& ed2d_file) {
      std::unordered_set<uint32_t> ids;
      const std::filesystem::path sp = ed2d_file.string() + ".shade";
      std::ifstream ifs(sp, std::ios::binary | std::ios::ate);
      CHECK(ifs.is_open());
      const auto fsize = static_cast<size_t>(ifs.tellg());
      CHECK(fsize >= 32);
      ifs.seekg(0, std::ios::beg);
      std::vector<uint8_t> buf(fsize);
      ifs.read(reinterpret_cast<char*>(buf.data()), static_cast<std::streamsize>(fsize));
      uint32_t tri_count = 0;
      std::memcpy(&tri_count, buf.data() + 12, 4);
      CHECK(fsize == 32 + static_cast<size_t>(tri_count) * 48);
      for (uint32_t i = 0; i < tri_count; ++i) {
        const size_t base = 32 + static_cast<size_t>(i) * 48;
        uint32_t eid = 0;
        std::memcpy(&eid, buf.data() + base + 40, 4);
        ids.insert(eid);
      }
      return ids;
    };

    auto makeBoxEdges = [](double dx, double dy, double dz) {
      const double v[8][3] = {
          {0.0, 0.0, 0.0}, {dx, 0.0, 0.0}, {dx, dy, 0.0}, {0.0, dy, 0.0},
          {0.0, 0.0, dz},  {dx, 0.0, dz},  {dx, dy, dz},  {0.0, dy, dz},
      };
      const int e[12][2] = {
          {0, 1}, {1, 2}, {2, 3}, {3, 0},
          {4, 5}, {5, 6}, {6, 7}, {7, 4},
          {0, 4}, {1, 5}, {2, 6}, {3, 7},
      };
      std::vector<drawtool::format::Edge3DRecord> out;
      out.reserve(12);
      for (const auto& pair : e) {
        drawtool::format::Edge3DRecord rec{};
        std::memcpy(rec.p0, v[pair[0]], sizeof(rec.p0));
        std::memcpy(rec.p1, v[pair[1]], sizeof(rec.p1));
        out.push_back(rec);
      }
      return out;
    };

    // Test A: Mirrored (det < 0) STEP instance in section view
    {
      drawtool::XcafScene mirror_scene = imported.scene;
      drawtool::CachedScene mirror_cached = in_mem_cached;
      const auto& girder_inst = imported.scene.instances.back();
      const uint32_t mirror_node_id = 999001u;

      drawtool::XcafNodeData mnode;
      mnode.node_id = mirror_node_id;
      mnode.name = "Girder_Mirrored";
      mnode.rgba = 0xFFE05020u;
      mirror_scene.nodes.push_back(mnode);

      drawtool::format::XcafNodeRecord mnode_rec{};
      mnode_rec.node_id = mirror_node_id;
      mnode_rec.parent_id = drawtool::format::kInvalidNodeId;
      mnode_rec.rgba = 0xFFE05020u;
      mirror_cached.nodes.push_back(mnode_rec);

      // Reflect X across 0 and translate +12000 so girder [0..8700] maps to [3300..12000]
      drawtool::SceneInstanceData minst;
      minst.proto_id = girder_inst.proto_id;
      minst.node_id = mirror_node_id;
      minst.rgba = 0xFFE05020u;
      minst.layer_id = 0;
      minst.matrix = {
          -1.0, 0.0, 0.0, 12000.0,
          0.0,  1.0, 0.0, 2850.0,
          0.0,  0.0, 1.0, 1400.0,
          0.0,  0.0, 0.0, 1.0,
      };
      mirror_scene.instances.push_back(minst);
      mirror_scene.bbox.expand(12000.0, 3150.0, 1600.0);

      drawtool::format::InstanceRecord minst_rec{};
      minst_rec.proto_id = girder_inst.proto_id;
      minst_rec.node_id = mirror_node_id;
      minst_rec.rgba = 0xFFE05020u;
      minst_rec.layer_id = 0;
      std::memcpy(minst_rec.matrix, minst.matrix.data(), sizeof(minst_rec.matrix));
      mirror_cached.instances.push_back(minst_rec);

      drawtool::ProjectionOptions mirror_sec_opts = sec_opts;
      mirror_sec_opts.view_id = 50;
      mirror_sec_opts.live_scene = &mirror_scene;
      mirror_sec_opts.section.cutting_polyline = {{0.0, 2950.0}, {12500.0, 2950.0}};
      const auto ed2d_msec = work_dir / "section_mirrored.ed2d";
      auto proj_msec =
          drawtool::projectSceneToEd2d(mirror_cached, mirror_sec_opts, ed2d_msec, cancel);
      CHECK(proj_msec.ok);
      CHECK(proj_msec.segment_count > 0);
      bool saw_mirror_cut = false;
      bool saw_mirror_far_x = false;
      for (const auto& s : readEd2dSegments(ed2d_msec)) {
        if (s.entity_id == mirror_node_id) {
          if ((s.style_flags & drawtool::format::kStyleFlagSectionCut) != 0) {
            saw_mirror_cut = true;
          }
          if (s.x0 > 11900.0 || s.x1 > 11900.0) {
            saw_mirror_far_x = true;
          }
        }
      }
      CHECK(saw_mirror_cut);
      CHECK(saw_mirror_far_x);
      bool saw_mirror_loop = false;
      for (const auto& loop : proj_msec.cut_loops) {
        if (loop.node_id == mirror_node_id && loop.points.size() >= 3) {
          saw_mirror_loop = true;
          break;
        }
      }
      CHECK(saw_mirror_loop);
      CHECK(verifyShadeV2(ed2d_msec) > 0);
      const auto msec_shade_ids = readShadeEntityIds(ed2d_msec);
      CHECK(msec_shade_ids.count(mirror_node_id) == 1);
    }

    // Test B: Fair per-body shading keeps all bodies (large slab + 40 slender beams)
    {
      drawtool::XcafScene fair_scene;
      drawtool::CachedScene fair_cached;

      drawtool::ShapeProtoData slab_p;
      slab_p.proto_id = 0;
      slab_p.shape_key = "slab";
      slab_p.shape = BRepPrimAPI_MakeBox(10000.0, 6000.0, 200.0).Shape();
      slab_p.edges = makeBoxEdges(10000.0, 6000.0, 200.0);
      slab_p.local_bbox.expand(0.0, 0.0, 0.0);
      slab_p.local_bbox.expand(10000.0, 6000.0, 200.0);
      fair_scene.protos.push_back(slab_p);

      drawtool::ShapeProtoData beam_p;
      beam_p.proto_id = 1;
      beam_p.shape_key = "beam";
      beam_p.shape = BRepPrimAPI_MakeBox(2000.0, 30.0, 30.0).Shape();
      beam_p.edges = makeBoxEdges(2000.0, 30.0, 30.0);
      beam_p.local_bbox.expand(0.0, 0.0, 0.0);
      beam_p.local_bbox.expand(2000.0, 30.0, 30.0);
      fair_scene.protos.push_back(beam_p);

      drawtool::format::ShapeProtoRecord slab_pr{};
      slab_pr.proto_id = 0;
      slab_pr.edge_start = 0;
      slab_pr.edge_count = static_cast<uint32_t>(slab_p.edges.size());
      fair_cached.protos.push_back(slab_pr);
      fair_cached.edges.insert(fair_cached.edges.end(), slab_p.edges.begin(), slab_p.edges.end());

      drawtool::format::ShapeProtoRecord beam_pr{};
      beam_pr.proto_id = 1;
      beam_pr.edge_start = static_cast<uint32_t>(fair_cached.edges.size());
      beam_pr.edge_count = static_cast<uint32_t>(beam_p.edges.size());
      fair_cached.protos.push_back(beam_pr);
      fair_cached.edges.insert(fair_cached.edges.end(), beam_p.edges.begin(), beam_p.edges.end());

      auto addInst = [&](uint32_t nid, uint32_t pid, double tx, double ty, double tz, uint32_t rgba) {
        drawtool::XcafNodeData n;
        n.node_id = nid;
        n.rgba = rgba;
        fair_scene.nodes.push_back(n);

        drawtool::format::XcafNodeRecord nr{};
        nr.node_id = nid;
        nr.parent_id = drawtool::format::kInvalidNodeId;
        nr.rgba = rgba;
        fair_cached.nodes.push_back(nr);

        drawtool::SceneInstanceData inst;
        inst.proto_id = pid;
        inst.node_id = nid;
        inst.rgba = rgba;
        inst.matrix = {
            1.0, 0.0, 0.0, tx,
            0.0, 1.0, 0.0, ty,
            0.0, 0.0, 1.0, tz,
            0.0, 0.0, 0.0, 1.0,
        };
        fair_scene.instances.push_back(inst);

        drawtool::format::InstanceRecord ir{};
        ir.proto_id = pid;
        ir.node_id = nid;
        ir.rgba = rgba;
        std::memcpy(ir.matrix, inst.matrix.data(), sizeof(ir.matrix));
        fair_cached.instances.push_back(ir);
      };

      addInst(1u, 0u, 0.0, 0.0, 0.0, 0xFF999999u);
      fair_scene.bbox.expand(0.0, 0.0, 0.0);
      fair_scene.bbox.expand(10000.0, 6000.0, 200.0);
      for (uint32_t i = 0; i < 40u; ++i) {
        const double ty = 150.0 + static_cast<double>(i) * 140.0;
        addInst(100u + i, 1u, 500.0 + static_cast<double>(i % 5) * 1500.0, ty, 220.0, 0xFF3377CCu);
        fair_scene.bbox.expand(9500.0, ty + 30.0, 250.0);
      }

      drawtool::ProjectionOptions fair_opts;
      fair_opts.view_id = 51;
      fair_opts.tier = drawtool::ProjectionTier::FastPreview;
      fair_opts.live_scene = &fair_scene;
      const auto ed2d_fair = work_dir / "fair_shading.ed2d";
      auto proj_fair = drawtool::projectSceneToEd2d(fair_cached, fair_opts, ed2d_fair, cancel);
      CHECK(proj_fair.ok);
      CHECK(verifyShadeV2(ed2d_fair) > 0);
      const auto fair_ids = readShadeEntityIds(ed2d_fair);
      CHECK(fair_ids.count(1u) == 1);
      for (uint32_t i = 0; i < 40u; ++i) {
        CHECK(fair_ids.count(100u + i) == 1);
      }
    }

    // Test C: Detail view high-res Z-buffer occlusion in a large 12 m assembly
    {
      drawtool::XcafScene occ_scene;
      drawtool::CachedScene occ_cached;

      drawtool::ShapeProtoData wall_p;
      wall_p.proto_id = 0;
      wall_p.shape_key = "front_wall";
      wall_p.shape = BRepPrimAPI_MakeBox(12000.0, 6000.0, 20.0).Shape();
      wall_p.edges = makeBoxEdges(12000.0, 6000.0, 20.0);
      wall_p.local_bbox.expand(0.0, 0.0, 0.0);
      wall_p.local_bbox.expand(12000.0, 6000.0, 20.0);
      occ_scene.protos.push_back(wall_p);

      drawtool::ShapeProtoData pipe_p;
      pipe_p.proto_id = 1;
      pipe_p.shape_key = "behind_pipe";
      pipe_p.shape = BRepPrimAPI_MakeBox(200.0, 200.0, 20.0).Shape();
      pipe_p.edges = makeBoxEdges(200.0, 200.0, 20.0);
      pipe_p.local_bbox.expand(0.0, 0.0, 0.0);
      pipe_p.local_bbox.expand(200.0, 200.0, 20.0);
      occ_scene.protos.push_back(pipe_p);

      drawtool::format::ShapeProtoRecord wall_pr{};
      wall_pr.proto_id = 0;
      wall_pr.edge_start = 0;
      wall_pr.edge_count = static_cast<uint32_t>(wall_p.edges.size());
      occ_cached.protos.push_back(wall_pr);
      occ_cached.edges.insert(occ_cached.edges.end(), wall_p.edges.begin(), wall_p.edges.end());

      drawtool::format::ShapeProtoRecord pipe_pr{};
      pipe_pr.proto_id = 1;
      pipe_pr.edge_start = static_cast<uint32_t>(occ_cached.edges.size());
      pipe_pr.edge_count = static_cast<uint32_t>(pipe_p.edges.size());
      occ_cached.protos.push_back(pipe_pr);
      occ_cached.edges.insert(occ_cached.edges.end(), pipe_p.edges.begin(), pipe_p.edges.end());

      auto addOccInst = [&](uint32_t nid, uint32_t pid, double tx, double ty, double tz) {
        drawtool::XcafNodeData n;
        n.node_id = nid;
        occ_scene.nodes.push_back(n);
        drawtool::format::XcafNodeRecord nr{};
        nr.node_id = nid;
        nr.parent_id = drawtool::format::kInvalidNodeId;
        nr.rgba = 0xFFD0D5DDu;
        occ_cached.nodes.push_back(nr);
        drawtool::SceneInstanceData inst;
        inst.proto_id = pid;
        inst.node_id = nid;
        inst.matrix = {
            1.0, 0.0, 0.0, tx,
            0.0, 1.0, 0.0, ty,
            0.0, 0.0, 1.0, tz,
            0.0, 0.0, 0.0, 1.0,
        };
        occ_scene.instances.push_back(inst);
        drawtool::format::InstanceRecord ir{};
        ir.proto_id = pid;
        ir.node_id = nid;
        ir.rgba = 0xFFD0D5DDu;
        std::memcpy(ir.matrix, inst.matrix.data(), sizeof(ir.matrix));
        occ_cached.instances.push_back(ir);
      };

      // Front wall at z=[100,120], small pipe completely behind it at z=[40,60]
      addOccInst(1001u, 0u, 0.0, 0.0, 100.0);
      addOccInst(1002u, 1u, 5900.0, 2900.0, 40.0);
      occ_scene.bbox.expand(0.0, 0.0, 40.0);
      occ_scene.bbox.expand(12000.0, 6000.0, 120.0);

      drawtool::ProjectionOptions det_occ_opts;
      det_occ_opts.view_id = 52;
      det_occ_opts.tier = drawtool::ProjectionTier::FastPreview;
      det_occ_opts.live_scene = &occ_scene;
      det_occ_opts.detail_clip = {true, 6000.0, 3000.0, 300.0};
      const auto ed2d_det_occ = work_dir / "detail_occ.ed2d";
      auto proj_det_occ =
          drawtool::projectSceneToEd2d(occ_cached, det_occ_opts, ed2d_det_occ, cancel);
      CHECK(proj_det_occ.ok);
      CHECK(proj_det_occ.segment_count > 0);
      size_t pipe_segs = 0;
      for (const auto& s : readEd2dSegments(ed2d_det_occ)) {
        if (s.entity_id == 1002u) {
          ++pipe_segs;
          CHECK((s.style_flags & drawtool::format::kStyleFlagHidden) != 0);
        }
      }
      CHECK(pipe_segs > 0);
    }

    // Test D: Offset section with short leading jog picks dominant segment & emits valid rounded JSON
    {
      drawtool::ProjectionOptions off_opts = sec_opts;
      off_opts.view_id = 53;
      off_opts.section.kind = drawtool::SectionKind::Offset;
      off_opts.section.cutting_polyline = {{0.0, 2900.0}, {0.0, 2950.0}, {10000.0, 2950.0}};
      const auto ed2d_off = work_dir / "section_offset_jog.ed2d";
      auto proj_off = drawtool::projectSceneToEd2d(in_mem_cached, off_opts, ed2d_off, cancel);
      CHECK(proj_off.ok);
      CHECK(proj_off.segment_count > 0);
      CHECK(!proj_off.cut_loops.empty());
      const double off_w = proj_off.bbox_2d_mm[2] - proj_off.bbox_2d_mm[0];
      const double off_h = proj_off.bbox_2d_mm[3] - proj_off.bbox_2d_mm[1];
      CHECK(off_w >= 9900.0);
      CHECK(off_h >= 4100.0 && off_h <= 4300.0);
      const auto loops_json = nlohmann::json::parse(proj_off.cut_loops_json);
      CHECK(loops_json.is_array());
      CHECK(!loops_json.empty());
      CHECK(loops_json[0].contains("points"));
    }
  }

  // 18) Organic/swept STEP shapes (Fusion-style BSpline pipe, thin hanging cable, mast, mirrored pipe)
  {
    auto countShadeEntityTris = [](const std::filesystem::path& ed2d_file, uint32_t target_id) -> size_t {
      const std::filesystem::path sp = ed2d_file.string() + ".shade";
      std::ifstream ifs(sp, std::ios::binary | std::ios::ate);
      CHECK(ifs.is_open());
      const auto fsize = static_cast<size_t>(ifs.tellg());
      CHECK(fsize >= 32);
      ifs.seekg(0, std::ios::beg);
      std::vector<uint8_t> buf(fsize);
      ifs.read(reinterpret_cast<char*>(buf.data()), static_cast<std::streamsize>(fsize));
      uint32_t tri_count = 0;
      std::memcpy(&tri_count, buf.data() + 12, 4);
      CHECK(fsize == 32 + static_cast<size_t>(tri_count) * 48);
      size_t count = 0;
      for (uint32_t i = 0; i < tri_count; ++i) {
        uint32_t eid = 0;
        std::memcpy(&eid, buf.data() + 32 + static_cast<size_t>(i) * 48 + 40, 4);
        if (eid == target_id) ++count;
      }
      return count;
    };

    TColgp_Array1OfPnt pts(1, 6);
    pts.SetValue(1, gp_Pnt(0.0, 0.0, 1000.0));
    pts.SetValue(2, gp_Pnt(800.0, 0.0, 400.0));
    pts.SetValue(3, gp_Pnt(1600.0, 0.0, 1600.0));
    pts.SetValue(4, gp_Pnt(2400.0, 0.0, 300.0));
    pts.SetValue(5, gp_Pnt(3200.0, 0.0, 1400.0));
    pts.SetValue(6, gp_Pnt(4000.0, 0.0, 1000.0));
    Handle(Geom_BSplineCurve) path = GeomAPI_PointsToBSpline(pts).Curve();
    GeomFill_Pipe pipe(path, 35.0);
    pipe.Perform(1e-2, Standard_False, GeomAbs_C1, 8, 24);
    TopoDS_Shape hose_shape = BRepBuilderAPI_MakeFace(pipe.Surface(), 1e-4).Shape();
    TopoDS_Shape cable_shape = BRepPrimAPI_MakeCylinder(3.0, 2000.0).Shape();
    TopoDS_Shape mast_shape = BRepPrimAPI_MakeCylinder(40.0, 1000.0).Shape();
    TopoDS_Shape box_shape = BRepPrimAPI_MakeBox(1000.0, 100.0, 1800.0).Shape();

    auto makeProto = [](uint32_t pid, const std::string& key, const TopoDS_Shape& shape) {
      drawtool::ShapeProtoData p;
      p.proto_id = pid;
      p.shape_key = key;
      p.shape = shape;
      Bnd_Box bb;
      BRepBndLib::Add(shape, bb, Standard_False);
      if (!bb.IsVoid()) {
        Standard_Real xmin, ymin, zmin, xmax, ymax, zmax;
        bb.Get(xmin, ymin, zmin, xmax, ymax, zmax);
        p.local_bbox.expand(xmin, ymin, zmin);
        p.local_bbox.expand(xmax, ymax, zmax);
      }
      return p;
    };

    drawtool::XcafScene org_scene;
    org_scene.protos.push_back(makeProto(0u, "bspline_hose", hose_shape));
    org_scene.protos.push_back(makeProto(1u, "thin_cable", cable_shape));
    org_scene.protos.push_back(makeProto(2u, "mast", mast_shape));
    org_scene.protos.push_back(makeProto(3u, "occluder", box_shape));

    auto addOrgInst = [&](uint32_t nid, uint32_t pid, const std::array<double, 16>& mat, uint32_t rgba) {
      drawtool::XcafNodeData n;
      n.node_id = nid;
      n.rgba = rgba;
      org_scene.nodes.push_back(n);
      drawtool::SceneInstanceData inst;
      inst.proto_id = pid;
      inst.node_id = nid;
      inst.rgba = rgba;
      inst.matrix = mat;
      org_scene.instances.push_back(inst);
    };

    constexpr uint32_t kHoseId = 2001u;
    constexpr uint32_t kMirrorHoseId = 2002u;
    constexpr uint32_t kCableId = 2003u;
    constexpr uint32_t kMastId = 2004u;
    constexpr uint32_t kOccluderId = 2005u;

    addOrgInst(kHoseId, 0u, {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1}, 0xFFC0C0B8u);
    addOrgInst(kMirrorHoseId, 0u, {-1, 0, 0, 4000, 0, 1, 0, 0, 0, 0, 1, 2000, 0, 0, 0, 1}, 0xFFA0C8E0u);
    addOrgInst(kCableId, 1u, {1, 0, 0, 4600, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1}, 0xFF333333u);
    addOrgInst(kMastId, 2u, {1, 0, 0, 5200, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1}, 0xFF556677u);
    // Front view has view_z = -y, so y=[-300,-200] sits in front of the hose at y=0
    addOrgInst(kOccluderId, 3u, {1, 0, 0, 1500, 0, 1, 0, -300, 0, 0, 1, 0, 0, 0, 0, 1}, 0xFF8899AAu);
    org_scene.bbox.expand(-50.0, -350.0, 0.0);
    org_scene.bbox.expand(5300.0, 100.0, 3700.0);

    drawtool::CachedScene org_cached;
    const auto org_cache_path = work_dir / "organic_pipes.edrawcache";
    CHECK(drawtool::writeSceneCache(org_scene, org_cache_path, {}, &org_cached).ok);

    // Verify UV seam edges were tagged and BSpline curve resolution exceeds old 32-seg cap
    size_t seam_edge_count = 0;
    for (uint32_t e = org_cached.protos[0].edge_start;
         e < org_cached.protos[0].edge_start + org_cached.protos[0].edge_count; ++e) {
      if ((org_cached.edges[e].flags & drawtool::format::kEdgeFlagSeam) != 0) {
        ++seam_edge_count;
      }
    }
    CHECK(seam_edge_count > 32);

    // 18a) FastPreview (Front view)
    drawtool::ProjectionOptions fp_org_opts;
    fp_org_opts.view_id = 60;
    fp_org_opts.tier = drawtool::ProjectionTier::FastPreview;
    fp_org_opts.live_scene = &org_scene;
    fp_org_opts.view_matrix = poly_front_opts.view_matrix;
    const auto ed2d_fp_org = work_dir / "org_fp_front.ed2d";
    auto proj_fp_org = drawtool::projectSceneToEd2d(org_cached, fp_org_opts, ed2d_fp_org, cancel);
    CHECK(proj_fp_org.ok);
    const auto fp_org_segs = readEd2dSegments(ed2d_fp_org);

    size_t hose_vis_sil = 0;
    size_t hose_hid_behind_box = 0;
    double hose_min_x = 1e9, hose_max_x = -1e9;
    size_t mirror_vis_sil = 0;
    size_t cable_hid = 0;
    double cable_min_y = 1e9, cable_max_y = -1e9;
    double mast_min_x = 1e9, mast_max_x = -1e9;

    for (const auto& s : fp_org_segs) {
      const bool is_hid = (s.style_flags & drawtool::format::kStyleFlagHidden) != 0;
      const bool is_sil = (s.style_flags & drawtool::format::kStyleFlagSilhouette) != 0;
      if (s.entity_id == kHoseId) {
        hose_min_x = std::min({hose_min_x, s.x0, s.x1});
        hose_max_x = std::max({hose_max_x, s.x0, s.x1});
        if (!is_hid && is_sil) ++hose_vis_sil;
        const double mx = 0.5 * (s.x0 + s.x1);
        if (is_hid && mx > 1650.0 && mx < 2350.0) ++hose_hid_behind_box;
      } else if (s.entity_id == kMirrorHoseId) {
        if (!is_hid && is_sil) ++mirror_vis_sil;
      } else if (s.entity_id == kCableId) {
        if (is_hid) ++cable_hid;
        cable_min_y = std::min({cable_min_y, s.y0, s.y1});
        cable_max_y = std::max({cable_max_y, s.y0, s.y1});
      } else if (s.entity_id == kMastId && is_sil && !is_hid) {
        mast_min_x = std::min({mast_min_x, s.x0, s.x1});
        mast_max_x = std::max({mast_max_x, s.x0, s.x1});
      }
    }
    CHECK(hose_vis_sil >= 40);
    CHECK(hose_min_x < 100.0 && hose_max_x > 3900.0);
    CHECK(hose_hid_behind_box > 0);
    CHECK(mirror_vis_sil >= 40);
    CHECK(cable_hid == 0);
    CHECK((cable_max_y - cable_min_y) > 1800.0);
    CHECK(mast_min_x < 5175.0 && mast_max_x > 5225.0);
    CHECK(countShadeEntityTris(ed2d_fp_org, kHoseId) >= 200);

    // 18b) FastPreview (Top view) - mast must produce zero spurious interior silhouette segments
    drawtool::ProjectionOptions fp_top_opts = fp_org_opts;
    fp_top_opts.view_id = 61;
    fp_top_opts.view_matrix = {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1};
    const auto ed2d_fp_top = work_dir / "org_fp_top.ed2d";
    CHECK(drawtool::projectSceneToEd2d(org_cached, fp_top_opts, ed2d_fp_top, cancel).ok);
    size_t mast_top_sil = 0;
    for (const auto& s : readEd2dSegments(ed2d_fp_top)) {
      if (s.entity_id == kMastId && (s.style_flags & drawtool::format::kStyleFlagSilhouette) != 0) {
        ++mast_top_sil;
      }
    }
    CHECK(mast_top_sil == 0);

    // 18c) HlrPoly (Front view) including mirrored BSpline hose
    drawtool::ProjectionOptions poly_org_opts = fp_org_opts;
    poly_org_opts.view_id = 62;
    poly_org_opts.tier = drawtool::ProjectionTier::HlrPoly;
    const auto ed2d_poly_org = work_dir / "org_poly_front.ed2d";
    auto proj_poly_org = drawtool::projectSceneToEd2d(org_cached, poly_org_opts, ed2d_poly_org, cancel);
    CHECK(proj_poly_org.ok);
    double ph_min_x = 1e9, ph_max_x = -1e9, pm_min_x = 1e9, pm_max_x = -1e9;
    size_t ph_vis = 0, pm_vis = 0;
    for (const auto& s : readEd2dSegments(ed2d_poly_org)) {
      if ((s.style_flags & drawtool::format::kStyleFlagHidden) != 0) continue;
      if (s.entity_id == kHoseId) {
        ++ph_vis;
        ph_min_x = std::min({ph_min_x, s.x0, s.x1});
        ph_max_x = std::max({ph_max_x, s.x0, s.x1});
      } else if (s.entity_id == kMirrorHoseId) {
        ++pm_vis;
        pm_min_x = std::min({pm_min_x, s.x0, s.x1});
        pm_max_x = std::max({pm_max_x, s.x0, s.x1});
      }
    }
    CHECK(ph_vis >= 20 && ph_min_x < 100.0 && ph_max_x > 3900.0);
    CHECK(pm_vis >= 20 && pm_min_x < 100.0 && pm_max_x > 3900.0);

    // 18d) HlrExact (Front view) including mirrored BSpline hose
    drawtool::ProjectionOptions exact_org_opts = fp_org_opts;
    exact_org_opts.view_id = 63;
    exact_org_opts.tier = drawtool::ProjectionTier::HlrExact;
    const auto ed2d_exact_org = work_dir / "org_exact_front.ed2d";
    auto proj_exact_org = drawtool::projectSceneToEd2d(org_cached, exact_org_opts, ed2d_exact_org, cancel);
    CHECK(proj_exact_org.ok);
    double eh_min_x = 1e9, eh_max_x = -1e9, em_min_x = 1e9, em_max_x = -1e9;
    size_t eh_vis = 0, em_vis = 0;
    for (const auto& s : readEd2dSegments(ed2d_exact_org)) {
      if ((s.style_flags & drawtool::format::kStyleFlagHidden) != 0) continue;
      if (s.entity_id == kHoseId) {
        ++eh_vis;
        eh_min_x = std::min({eh_min_x, s.x0, s.x1});
        eh_max_x = std::max({eh_max_x, s.x0, s.x1});
      } else if (s.entity_id == kMirrorHoseId) {
        ++em_vis;
        em_min_x = std::min({em_min_x, s.x0, s.x1});
        em_max_x = std::max({em_max_x, s.x0, s.x1});
      }
    }
    CHECK(eh_vis >= 20 && eh_min_x < 100.0 && eh_max_x > 3900.0);
    CHECK(em_vis >= 20 && em_min_x < 100.0 && em_max_x > 3900.0);

    // 18e) Section view looking at the S-curved hose behind the cutting plane
    drawtool::ProjectionOptions sec_org_opts;
    sec_org_opts.view_id = 64;
    sec_org_opts.tier = drawtool::ProjectionTier::FastPreview;
    sec_org_opts.live_scene = &org_scene;
    sec_org_opts.section.kind = drawtool::SectionKind::Full;
    sec_org_opts.section.cutting_polyline = {{-500.0, -500.0}, {6000.0, -500.0}};
    const auto ed2d_sec_org = work_dir / "org_section.ed2d";
    CHECK(drawtool::projectSceneToEd2d(org_cached, sec_org_opts, ed2d_sec_org, cancel).ok);
    size_t sec_hose_sil = 0;
    for (const auto& s : readEd2dSegments(ed2d_sec_org)) {
      if (s.entity_id == kHoseId &&
          (s.style_flags & drawtool::format::kStyleFlagHidden) == 0 &&
          (s.style_flags & drawtool::format::kStyleFlagSilhouette) != 0) {
        ++sec_hose_sil;
      }
    }
    CHECK(sec_hose_sil >= 40);

    // 18f) Cache-only fallback (live_scene = nullptr) preserves smooth hose seam edges
    drawtool::ProjectionOptions cache_only_opts = fp_org_opts;
    cache_only_opts.view_id = 65;
    cache_only_opts.live_scene = nullptr;
    const auto ed2d_cache_only = work_dir / "org_cache_only.ed2d";
    CHECK(drawtool::projectSceneToEd2d(org_cached, cache_only_opts, ed2d_cache_only, cancel).ok);
    double co_min_x = 1e9, co_max_x = -1e9;
    size_t co_count = 0;
    for (const auto& s : readEd2dSegments(ed2d_cache_only)) {
      if (s.entity_id == kHoseId) {
        ++co_count;
        co_min_x = std::min({co_min_x, s.x0, s.x1});
        co_max_x = std::max({co_max_x, s.x0, s.x1});
      }
    }
    CHECK(co_count >= 40 && co_min_x < 100.0 && co_max_x > 3900.0);
  }

  // 19) Detail-of-Section, Detail-of-Break, and HlrPoly/HlrExact Detail spatial culling
  {
    // 19a) Detail-of-Section: project full section first to pick a real midpoint, then clip with detail_clip
    drawtool::ProjectionOptions sec_ref_opts;
    sec_ref_opts.view_id = 70;
    sec_ref_opts.tier = drawtool::ProjectionTier::FastPreview;
    sec_ref_opts.live_scene = &imported.scene;
    sec_ref_opts.section.kind = drawtool::SectionKind::Full;
    sec_ref_opts.section.cutting_polyline = {{0.0, 2950.0}, {10000.0, 2950.0}};
    const auto ed2d_sec_ref = work_dir / "sec_ref_19.ed2d";
    auto sec_ref_res = drawtool::projectSceneToEd2d(in_mem_cached, sec_ref_opts, ed2d_sec_ref, cancel);
    CHECK(sec_ref_res.ok && sec_ref_res.segment_count > 0);
    const double s_cx = 0.5 * (sec_ref_res.bbox_2d_mm[0] + sec_ref_res.bbox_2d_mm[2]);
    const double s_cy = 0.5 * (sec_ref_res.bbox_2d_mm[1] + sec_ref_res.bbox_2d_mm[3]);
    const double s_r = 1200.0;

    drawtool::ProjectionOptions det_sec_opts = sec_ref_opts;
    det_sec_opts.view_id = 71;
    det_sec_opts.detail_clip = {true, s_cx, s_cy, s_r};
    const auto ed2d_det_sec = work_dir / "det_sec_19.ed2d";
    auto det_sec_res = drawtool::projectSceneToEd2d(in_mem_cached, det_sec_opts, ed2d_det_sec, cancel);
    CHECK(det_sec_res.ok && det_sec_res.segment_count > 0);
    for (const auto& s : readEd2dSegments(ed2d_det_sec)) {
      CHECK(std::hypot(s.x0 - s_cx, s.y0 - s_cy) <= s_r + 1.0);
      CHECK(std::hypot(s.x1 - s_cx, s.y1 - s_cy) <= s_r + 1.0);
    }
    // Check companion .shade triangles stay inside the circumscribed 24-gon around (s_cx, s_cy, s_r)
    const std::string shade_path = ed2d_det_sec.string() + ".shade";
    if (std::filesystem::exists(shade_path)) {
      std::ifstream sfs(shade_path, std::ios::binary);
      char magic[4]{};
      uint32_t ver = 0, vid = 0, tri_count = 0;
      double ox = 0.0, oy = 0.0;
      sfs.read(magic, 4);
      sfs.read(reinterpret_cast<char*>(&ver), sizeof(ver));
      sfs.read(reinterpret_cast<char*>(&vid), sizeof(vid));
      sfs.read(reinterpret_cast<char*>(&tri_count), sizeof(tri_count));
      sfs.read(reinterpret_cast<char*>(&ox), sizeof(ox));
      sfs.read(reinterpret_cast<char*>(&oy), sizeof(oy));
      const double max_r = s_r / std::cos(3.14159265358979323846 / 24.0) + 1.5;
      for (uint32_t t = 0; t < tri_count && sfs.good(); ++t) {
        float coords[9]{};
        uint32_t meta[3]{};
        sfs.read(reinterpret_cast<char*>(coords), sizeof(coords));
        sfs.read(reinterpret_cast<char*>(meta), sizeof(meta));
        for (int k = 0; k < 3; ++k) {
          const double vx = ox + coords[k * 3 + 0];
          const double vy = oy + coords[k * 3 + 1];
          CHECK(std::hypot(vx - s_cx, vy - s_cy) <= max_r);
        }
      }
    }

    // 19b) Detail-of-Break: break along X removing [2500, 7500] leaving gap 200, then detail circle in compressed coords
    drawtool::ProjectionOptions brk_det_opts;
    brk_det_opts.view_id = 72;
    brk_det_opts.tier = drawtool::ProjectionTier::FastPreview;
    brk_det_opts.live_scene = &imported.scene;
    brk_det_opts.break_view.axis = drawtool::BreakAxis::X;
    brk_det_opts.break_view.gap_mm = 200.0;
    brk_det_opts.break_view.intervals = {{2500.0, 7500.0}};
    const auto ed2d_brk_ref = work_dir / "brk_ref_19.ed2d";
    auto brk_ref_res = drawtool::projectSceneToEd2d(in_mem_cached, brk_det_opts, ed2d_brk_ref, cancel);
    CHECK(brk_ref_res.ok && brk_ref_res.segment_count > 0);
    const double b_cx = brk_ref_res.bbox_2d_mm[2] - 400.0;
    const double b_cy = 0.5 * (brk_ref_res.bbox_2d_mm[1] + brk_ref_res.bbox_2d_mm[3]);
    const double b_r = 1200.0;
    brk_det_opts.view_id = 73;
    brk_det_opts.detail_clip = {true, b_cx, b_cy, b_r};
    const auto ed2d_det_brk = work_dir / "det_brk_19.ed2d";
    auto det_brk_res = drawtool::projectSceneToEd2d(in_mem_cached, brk_det_opts, ed2d_det_brk, cancel);
    CHECK(det_brk_res.ok && det_brk_res.segment_count > 0);
    for (const auto& s : readEd2dSegments(ed2d_det_brk)) {
      CHECK(std::hypot(s.x0 - b_cx, s.y0 - b_cy) <= b_r + 1.0);
      CHECK(std::hypot(s.x1 - b_cx, s.y1 - b_cy) <= b_r + 1.0);
    }

    // 19c) HlrPoly and HlrExact detail view spatial culling
    drawtool::ProjectionOptions hlr_det_opts;
    hlr_det_opts.view_id = 74;
    hlr_det_opts.tier = drawtool::ProjectionTier::HlrPoly;
    hlr_det_opts.live_scene = &imported.scene;
    hlr_det_opts.detail_clip = {true, 650.0, 650.0, 500.0};
    const auto ed2d_hlr_poly_det = work_dir / "det_hlr_poly_19.ed2d";
    auto poly_det_res = drawtool::projectSceneToEd2d(in_mem_cached, hlr_det_opts, ed2d_hlr_poly_det, cancel);
    CHECK(poly_det_res.ok && poly_det_res.segment_count > 0);
    for (const auto& s : readEd2dSegments(ed2d_hlr_poly_det)) {
      CHECK(std::hypot(s.x0 - 650.0, s.y0 - 650.0) <= 501.0);
      CHECK(std::hypot(s.x1 - 650.0, s.y1 - 650.0) <= 501.0);
    }

    hlr_det_opts.view_id = 75;
    hlr_det_opts.tier = drawtool::ProjectionTier::HlrExact;
    const auto ed2d_hlr_exact_det = work_dir / "det_hlr_exact_19.ed2d";
    auto exact_det_res = drawtool::projectSceneToEd2d(in_mem_cached, hlr_det_opts, ed2d_hlr_exact_det, cancel);
    CHECK(exact_det_res.ok && exact_det_res.segment_count > 0);
    for (const auto& s : readEd2dSegments(ed2d_hlr_exact_det)) {
      CHECK(std::hypot(s.x0 - 650.0, s.y0 - 650.0) <= 501.0);
      CHECK(std::hypot(s.x1 - 650.0, s.y1 - 650.0) <= 501.0);
    }
  }

  // 20) Phase 10: FlateDecode PDF quality tiers, upgraded R2010 DXF handles/tables, and R12 MicroStation profile
  {
    nlohmann::json base_pdf_overlay = {
        {"schemaVersion", 1},
        {"mode", "sheet"},
        {"sheet",
         {{"paperStandard", "ISO_A1"},
          {"widthMm", 841.0},
          {"heightMm", 594.0},
          {"marginLeftMm", 14.0},
          {"marginMm", 12.0},
          {"sheetNumber", "1/1"},
          {"sheetName", "Phase 10 Export"}}},
        {"viewTransform",
         {{"originMm", {120.0, 120.0}},
          {"scale", 0.05},
          {"displayStyle", "shaded_color"}}},
        {"layers",
         nlohmann::json::array({
             {{"id", 0}, {"name", "Very Long Layer Name Exceeding MicroStation Thirty One Char Limit"}, {"visible", true}, {"frozen", false}, {"plottable", true}, {"colorOverrideRgba", nullptr}, {"lineweightMm", 0.25}, {"linetype", "Continuous"}},
             {{"id", 1}, {"name", "Hidden Lines For MicroStation Export Verification"}, {"visible", true}, {"frozen", false}, {"plottable", true}, {"colorOverrideRgba", nullptr}, {"lineweightMm", 0.18}, {"linetype", "Dashed"}},
         })},
        {"hiddenNodeIds", nlohmann::json::array()},
        {"lines", nlohmann::json::array()},
        {"polylines", nlohmann::json::array()},
        {"circles", nlohmann::json::array()},
        {"arcs", nlohmann::json::array()},
        {"polygons", nlohmann::json::array()},
        {"texts",
         nlohmann::json::array({
             {{"x", 200.0}, {"y", 100.0}, {"text", "EQUIPMENT DESIGNATION"}, {"heightMm", 4.0}, {"rotationDeg", 0.0}, {"align", "left"}, {"rgba", 0xFF0F172Au}, {"layerId", 0}, {"bold", true}},
         })},
    };

    const auto fileSize = [](const std::filesystem::path& p) {
      return std::filesystem::file_size(p);
    };

    // Uncompressed baseline (maximum quality, compress=false)
    nlohmann::json raw_ov = base_pdf_overlay;
    raw_ov["pdfOptions"] = {{"quality", "maximum"}, {"compress", false}, {"includeShading", true}};
    const auto pdf_raw = work_dir / "phase10_raw.pdf";
    CHECK(drawtool::exportEd2dToVector(ed2d_poly_top, drawtool::VectorFormat::Pdf, pdf_raw, raw_ov.dump()).ok);
    const std::string raw_text = slurp(pdf_raw);
    CHECK(raw_text.find("/Filter /FlateDecode") == std::string::npos);

    // Compressed quality tiers
    std::vector<std::pair<std::string, uintmax_t>> tier_sizes;
    for (const std::string& q : {"draft", "standard", "high", "maximum"}) {
      nlohmann::json ov = base_pdf_overlay;
      ov["pdfOptions"] = {{"quality", q}, {"compress", true}, {"includeShading", true}};
      const auto p = work_dir / ("phase10_" + q + ".pdf");
      CHECK(drawtool::exportEd2dToVector(ed2d_poly_top, drawtool::VectorFormat::Pdf, p, ov.dump()).ok);
      const std::string txt = slurp(p);
      CHECK(txt.find("/Filter /FlateDecode") != std::string::npos);
      tier_sizes.emplace_back(q, fileSize(p));
    }
    CHECK(tier_sizes[0].second < fileSize(pdf_raw));  // draft compressed < uncompressed baseline
    CHECK(tier_sizes[3].second < fileSize(pdf_raw));  // maximum compressed < uncompressed baseline

    // Shading disabled should produce an even smaller or equal draft PDF
    nlohmann::json noshade_ov = base_pdf_overlay;
    noshade_ov["pdfOptions"] = {{"quality", "draft"}, {"compress", true}, {"includeShading", false}};
    const auto pdf_noshade = work_dir / "phase10_draft_noshade.pdf";
    CHECK(drawtool::exportEd2dToVector(ed2d_poly_top, drawtool::VectorFormat::Pdf, pdf_noshade, noshade_ov.dump()).ok);
    const std::string noshade_text = slurp(pdf_noshade);
    CHECK(noshade_text.find("/Filter /FlateDecode") != std::string::npos);
    CHECK(fileSize(pdf_noshade) <= tier_sizes[0].second);

    // Optionally keep one compressed PDF for external Python zlib inspection
    if (const char* keep = std::getenv("DRAWTOOL_KEEP_TEST_PDF"); keep && *keep) {
      std::filesystem::copy_file(
          work_dir / "phase10_standard.pdf",
          keep,
          std::filesystem::copy_options::overwrite_existing);
    }

    // Upgraded R2010 (AC1024) DXF: handles, tables, objects, $HANDSEED, $MEASUREMENT
    nlohmann::json dxf2010_ov = base_pdf_overlay;
    dxf2010_ov["dxfOptions"] = {{"version", "R2010"}, {"profile", "autocad"}};
    const auto dxf_r2010 = work_dir / "phase10_r2010.dxf";
    CHECK(drawtool::exportEd2dToVector(ed2d_poly_top, drawtool::VectorFormat::Dxf, dxf_r2010, dxf2010_ov.dump()).ok);
    const std::string dxf2010_text = slurp(dxf_r2010);
    CHECK(dxf2010_text.find("AC1024") != std::string::npos);
    CHECK(dxf2010_text.find("\n5\n") != std::string::npos);
    CHECK(dxf2010_text.find("BLOCK_RECORD") != std::string::npos);
    CHECK(dxf2010_text.find("STYLE") != std::string::npos);
    CHECK(dxf2010_text.find("APPID") != std::string::npos);
    CHECK(dxf2010_text.find("VPORT") != std::string::npos);
    CHECK(dxf2010_text.find("ACAD_GROUP") != std::string::npos);
    CHECK(dxf2010_text.find("$HANDSEED") != std::string::npos);
    CHECK(dxf2010_text.find("$MEASUREMENT") != std::string::npos);

    // R12 (AC1009) + MicroStation profile DXF: sanitized layer names <= 31 chars, AC1009 header, POLYLINE/TEXT
    nlohmann::json dxf12_ov = base_pdf_overlay;
    dxf12_ov["polylines"].push_back({
        {"points", nlohmann::json::array({{10.0, 10.0}, {40.0, 10.0}, {40.0, 30.0}})},
        {"closed", true},
        {"rgba", 0xFF0F172Au},
        {"layerId", 0},
        {"lineweightMm", 0.35},
        {"linetype", "Continuous"},
    });
    dxf12_ov["dxfOptions"] = {{"version", "R12"}, {"profile", "microstation"}};
    const auto dxf_r12 = work_dir / "phase10_r12_ustn.dxf";
    CHECK(drawtool::exportEd2dToVector(ed2d_poly_top, drawtool::VectorFormat::Dxf, dxf_r12, dxf12_ov.dump()).ok);
    const std::string dxf12_text = slurp(dxf_r12);
    CHECK(dxf12_text.find("AC1009") != std::string::npos);
    CHECK(dxf12_text.find("POLYLINE") != std::string::npos);
    CHECK(dxf12_text.find("TEXT") != std::string::npos);
    CHECK(dxf12_text.find("Very Long Layer Name Exceeding MicroStation") == std::string::npos);
    // Verify all LAYER table names (group code 2 right after "0\nLAYER\n") are <= 31 chars
    size_t scan_pos = 0;
    while ((scan_pos = dxf12_text.find("\nLAYER\n", scan_pos)) != std::string::npos) {
      size_t end_pos = dxf12_text.find("\n0\n", scan_pos + 7);
      if (end_pos == std::string::npos) end_pos = dxf12_text.size();
      const std::string rec = dxf12_text.substr(scan_pos, end_pos - scan_pos);
      const size_t code2 = rec.find("\n2\n");
      if (code2 != std::string::npos) {
        const size_t ns = code2 + 3;
        const size_t ne = rec.find('\n', ns);
        const std::string lname = rec.substr(ns, (ne == std::string::npos ? rec.size() : ne) - ns);
        CHECK(lname.size() <= 31);
      }
      scan_pos += 7;
    }
  }

  // 18) Phase 11: PDF exporter (fonts, transparency, GD&T vector glyph, raster XObject, null JSON),
  // Z-cut cut_loops, mirrored HLR meshing, and ensurePrototypeMeshed caching/large-diag floor
  {
    auto slurp11 = [](const std::filesystem::path& p) -> std::string {
      std::ifstream ifs(p, std::ios::binary);
      return std::string((std::istreambuf_iterator<char>(ifs)),
                         std::istreambuf_iterator<char>());
    };

    nlohmann::json p11_ov = {
        {"sheet", {{"widthMm", 297.0}, {"heightMm", 210.0}}},
        {"layers", nlohmann::json::array({
            {{"id", 0}, {"name", "Default"}, {"visible", true}, {"lineweightMm", 0.25}, {"linetype", "Continuous"}, {"opacity", 0.6}},
            {{"id", 1}, {"name", "Section"}, {"visible", true}, {"lineweightMm", 0.50}, {"linetype", "Section"}, {"opacity", 1.0}},
            {{"id", 2}, {"name", "NullTest"}, {"visible", true}, {"colorOverrideRgba", nullptr}, {"lineweightMm", nullptr}, {"linetype", nullptr}},
        })},
        {"viewPlacement", {{"originMm", {20.0, 20.0}}, {"scale", 1.0}}},
        {"lines", nlohmann::json::array({
            {{"x0", 10.0}, {"y0", 10.0}, {"x1", 90.0}, {"y1", 10.0}, {"rgba", 0xFF0F172Au}, {"layerId", 1}, {"lineweightMm", 0.50}, {"linetype", "Section"}},
            {{"x0", 10.0}, {"y0", 20.0}, {"x1", 90.0}, {"y1", 20.0}, {"rgba", 0x8022AA44u}, {"layerId", 0}, {"lineweightMm", 0.25}, {"linetype", "Continuous"}},
        })},
        {"polygons", nlohmann::json::array({
            {{"points", nlohmann::json::array({{15.0, 15.0}, {45.0, 15.0}, {45.0, 35.0}, {15.0, 35.0}})}, {"fillRgba", 0x6094A3B8u}, {"strokeRgba", 0xFF000000u}, {"layerId", 0}},
        })},
        {"texts", nlohmann::json::array({
            {{"x", 20.0}, {"y", 180.0}, {"text", "Bold Italic Note"}, {"heightMm", 5.0}, {"fontFamily", "Times New Roman"}, {"bold", true}, {"italic", true}, {"vAlign", "middle"}, {"rgba", 0xFF000000u}},
            {{"x", 20.0}, {"y", 170.0}, {"text", "Dia \xC3\x98" "25 \xC2\xB1" "0.1 \xE2\x8C\x96" "0.05"}, {"heightMm", 4.0}, {"fontFamily", "Arial"}, {"rgba", 0xFF000000u}},
            {{"x", 20.0}, {"y", 160.0}, {"text", nullptr}, {"heightMm", nullptr}, {"rotationDeg", nullptr}},
        })},
        {"images", nlohmann::json::array({
            {{"x", 200.0}, {"y", 150.0}, {"width", 20.0}, {"height", 20.0},
             {"format", "rgb_flate"}, {"pixelWidth", 1}, {"pixelHeight", 1},
             {"dataBase64", "/wAA"}},
        })},
        {"pdfOptions", {{"quality", "high"}, {"compress", false}, {"includeShading", true}}},
    };

    const auto p11_pdf = work_dir / "phase11.pdf";
    auto p11_res = drawtool::exportEd2dToVector(ed2d_poly_top, drawtool::VectorFormat::Pdf, p11_pdf, p11_ov.dump());
    CHECK(p11_res.ok);
    const std::string p11_text = slurp11(p11_pdf);
    CHECK(p11_text.find("/BaseFont /Times-BoldItalic") != std::string::npos);
    CHECK(p11_text.find("/Type /Group /S /Transparency") != std::string::npos);
    CHECK(p11_text.find("1 J 1 j") != std::string::npos);
    CHECK(p11_text.find("[12 3.5 2 3.5] 0 d") != std::string::npos);
    CHECK(p11_text.find("/Subtype /Image") != std::string::npos);
    CHECK(p11_text.find("/GSf") != std::string::npos || p11_text.find("/GSs") != std::string::npos);

    // Z-cut cut_loops extraction on live scene (horizontal slice mid-height through boxes)
    const double z_mid = 0.5 * (imported.scene.bbox.min[2] + imported.scene.bbox.max[2]);
    drawtool::ProjectionOptions zcut_opts = top_opts;
    zcut_opts.view_id = 110;
    zcut_opts.tier = drawtool::ProjectionTier::FastPreview;
    zcut_opts.live_scene = &imported.scene;
    zcut_opts.z_cut = {true, imported.scene.bbox.min[2] - 1.0, z_mid};
    const auto ed2d_zcut_loops = work_dir / "phase11_zcut_loops.ed2d";
    auto proj_zc_loops = drawtool::projectSceneToEd2d(in_mem_cached, zcut_opts, ed2d_zcut_loops, cancel);
    CHECK(proj_zc_loops.ok);
    CHECK(!proj_zc_loops.cut_loops.empty());
    CHECK(!proj_zc_loops.cut_loops_json.empty());
    const auto parsed_zc = nlohmann::json::parse(proj_zc_loops.cut_loops_json, nullptr, false);
    CHECK(!parsed_zc.is_discarded());
    CHECK(parsed_zc.is_array() && !parsed_zc.empty());

    // Mirrored instance (det < 0) in HlrPoly
    drawtool::XcafScene mirror_scene;
    drawtool::XcafNodeData mn;
    mn.node_id = 1;
    mn.name = "MirroredBox";
    mn.rgba = 0xFF336699u;
    mirror_scene.nodes.push_back(mn);
    drawtool::ShapeProtoData mp;
    mp.proto_id = 0;
    mp.shape = BRepPrimAPI_MakeBox(20.0, 30.0, 40.0).Shape();
    mp.local_bbox.expand(0.0, 0.0, 0.0);
    mp.local_bbox.expand(20.0, 30.0, 40.0);
    mirror_scene.protos.push_back(mp);
    drawtool::SceneInstanceData mi;
    mi.proto_id = 0;
    mi.node_id = 1;
    mi.rgba = 0xFF336699u;
    mi.matrix = {-1.0, 0.0, 0.0, 0.0,
                 0.0, 1.0, 0.0, 0.0,
                 0.0, 0.0, 1.0, 0.0,
                 0.0, 0.0, 0.0, 1.0};
    mirror_scene.instances.push_back(mi);
    mirror_scene.bbox.expand(-20.0, 0.0, 0.0);
    mirror_scene.bbox.expand(0.0, 30.0, 40.0);

    drawtool::ProjectionOptions mirror_opts = top_opts;
    mirror_opts.view_id = 111;
    mirror_opts.tier = drawtool::ProjectionTier::HlrPoly;
    mirror_opts.live_scene = &mirror_scene;
    const auto ed2d_mirror = work_dir / "phase11_mirror.ed2d";
    auto proj_mirror = drawtool::projectSceneToEd2d(in_mem_cached, mirror_opts, ed2d_mirror, cancel);
    CHECK(proj_mirror.ok);
    CHECK(proj_mirror.segment_count > 0);
    CHECK(mirror_scene.protos[0].mesh_attempted);

    // ensurePrototypeMeshed caching & deflection (curved keeps r_lin, planar scales with diag)
    drawtool::XcafScene large_scene;
    large_scene.nodes.push_back(mn);
    drawtool::XcafNodeData bn;
    bn.node_id = 2;
    bn.name = "LargePlanarBox";
    bn.rgba = 0xFF8899AAu;
    large_scene.nodes.push_back(bn);

    drawtool::ShapeProtoData lp;
    lp.proto_id = 0;
    lp.shape = BRepPrimAPI_MakeCylinder(15.0, 2000.0).Shape();
    lp.local_bbox.expand(-15.0, -15.0, 0.0);
    lp.local_bbox.expand(15.0, 15.0, 2000.0);
    large_scene.protos.push_back(lp);

    drawtool::ShapeProtoData bp;
    bp.proto_id = 1;
    bp.shape = BRepPrimAPI_MakeBox(2000.0, 500.0, 500.0).Shape();
    bp.local_bbox.expand(0.0, 0.0, 0.0);
    bp.local_bbox.expand(2000.0, 500.0, 500.0);
    large_scene.protos.push_back(bp);

    drawtool::SceneInstanceData li;
    li.proto_id = 0;
    li.node_id = 1;
    li.rgba = 0xFF8899AAu;
    large_scene.instances.push_back(li);

    drawtool::SceneInstanceData bi;
    bi.proto_id = 1;
    bi.node_id = 2;
    bi.rgba = 0xFF8899AAu;
    bi.matrix = {1.0, 0.0, 0.0, 100.0,
                 0.0, 1.0, 0.0, 0.0,
                 0.0, 0.0, 1.0, 0.0,
                 0.0, 0.0, 0.0, 1.0};
    large_scene.instances.push_back(bi);

    large_scene.bbox = lp.local_bbox;
    large_scene.bbox.expand(2100.0, 500.0, 500.0);

    drawtool::ProjectionOptions large_opts = top_opts;
    large_opts.view_id = 112;
    large_opts.tier = drawtool::ProjectionTier::HlrPoly;
    large_opts.live_scene = &large_scene;
    const auto ed2d_large = work_dir / "phase11_large.ed2d";
    auto proj_large = drawtool::projectSceneToEd2d(in_mem_cached, large_opts, ed2d_large, cancel);
    CHECK(proj_large.ok);
    CHECK(large_scene.protos[0].mesh_attempted);
    CHECK(large_scene.protos[0].curved_checked);
    CHECK(large_scene.protos[0].has_curved_faces);
    CHECK(large_scene.protos[0].meshed_lin_defl > 0.0 && large_scene.protos[0].meshed_lin_defl <= 1.0);
    CHECK(large_scene.protos[1].mesh_attempted);
    CHECK(large_scene.protos[1].curved_checked);
    CHECK(!large_scene.protos[1].has_curved_faces);
    CHECK(large_scene.protos[1].meshed_lin_defl >= 2.0);

    // Embedded subsetted TrueType Type0/CIDFontType2 font & clipRectMm verification
    nlohmann::json font_ov = {
        {"mode", "sheet"},
        {"sheet", {{"widthMm", 297.0}, {"heightMm", 210.0}}},
        {"layers", nlohmann::json::array({
            {{"id", 0}, {"name", "Default"}, {"visible", true}, {"lineweightMm", 0.25}, {"linetype", "Continuous"}, {"opacity", 1.0}},
        })},
        {"texts", nlohmann::json::array({
            {{"x", 20.0}, {"y", 180.0}, {"text", "Sans Reg \xC3\x98" "25 \xC2\xB1" "0.1 \xE2\x89\xA4 0.5 \xCE\xA9 \xE2\x8C\x96"}, {"heightMm", 4.0}, {"fontFamily", "Arial, Helvetica, sans-serif"}, {"bold", false}, {"italic", false}, {"vAlign", "middle"}, {"rgba", 0xFF000000u}, {"clipRectMm", nlohmann::json::array({10.0, 10.0, 50.0, 10.0})}},
            {{"x", 20.0}, {"y", 165.0}, {"text", "Serif Bold"}, {"heightMm", 4.5}, {"fontFamily", "'Times New Roman', Georgia, serif"}, {"bold", true}, {"italic", false}, {"rgba", 0xFF000000u}},
            {{"x", 20.0}, {"y", 150.0}, {"text", "Mono Italic"}, {"heightMm", 4.0}, {"fontFamily", "'Courier New', Courier, monospace"}, {"bold", false}, {"italic", true}, {"rgba", 0xFF000000u}},
            {{"x", 20.0}, {"y", 135.0}, {"text", "Alt BoldItalic"}, {"heightMm", 4.0}, {"fontFamily", "DejaVu Sans, Georgia, sans-serif"}, {"bold", true}, {"italic", true}, {"rgba", 0xFF000000u}},
        })},
        {"pdfOptions", {{"quality", "high"}, {"compress", false}, {"includeShading", false}}},
    };
    const auto p11_fonts_pdf = work_dir / "phase11_fonts.pdf";
    auto pf_res = drawtool::exportEd2dToVector(ed2d_poly_top, drawtool::VectorFormat::Pdf, p11_fonts_pdf, font_ov.dump());
    CHECK(pf_res.ok);
    const std::string pf_text = slurp11(p11_fonts_pdf);
    CHECK(pf_text.find("/Subtype /Type0") != std::string::npos);
    CHECK(pf_text.find("/Subtype /CIDFontType2") != std::string::npos);
    CHECK(pf_text.find("/Encoding /Identity-H") != std::string::npos);
    CHECK(pf_text.find("/CIDToGIDMap /Identity") != std::string::npos);
    CHECK(pf_text.find("/FontFile2") != std::string::npos);
    CHECK(pf_text.find("/ToUnicode") != std::string::npos);
    CHECK(pf_text.find("/W [") != std::string::npos);
    CHECK(pf_text.find("re W n") != std::string::npos);
    CHECK(pf_text.find("/E1 ") != std::string::npos);
    CHECK(pf_text.find("/E2 ") != std::string::npos);
    CHECK(pf_text.find("/E3 ") != std::string::npos);
    CHECK(pf_text.find("/E4 ") != std::string::npos);
#if !defined(__APPLE__) && !defined(_WIN32)
    CHECK(pf_text.find("LiberationSans") != std::string::npos);
    CHECK(pf_text.find("LiberationSerif") != std::string::npos);
    CHECK(pf_text.find("LiberationMono") != std::string::npos);
    CHECK(pf_text.find("DejaVuSans") != std::string::npos);
#endif

    // Validate every non-free xref entry points directly to "<obj_num> 0 obj "
    const size_t xref_pos = pf_text.rfind("xref\n0 ");
    CHECK(xref_pos != std::string::npos);
    std::istringstream xss(pf_text.substr(xref_pos));
    std::string kw;
    int first_obj = 0, obj_count = 0;
    xss >> kw >> first_obj >> obj_count;
    CHECK(kw == "xref" && first_obj == 0 && obj_count >= 38);
    for (int oi = 0; oi < obj_count; ++oi) {
      size_t off = 0;
      int gen = 0;
      std::string flag;
      xss >> off >> gen >> flag;
      if (oi == 0) {
        CHECK(flag == "f");
      } else {
        CHECK(flag == "n");
        const std::string hdr = std::to_string(oi) + " 0 obj ";
        CHECK(off + hdr.size() <= pf_text.size());
        CHECK(pf_text.compare(off, hdr.size(), hdr) == 0);
      }
    }
  }

  std::cout << "test_xcaf_cache_preview PASSED: protos=" << reloaded.scene.protos.size()
            << " instances=" << reloaded.scene.instances.size()
            << " total_edges=" << written.total_edges
            << " fast=" << proj_top.segment_count
            << " zcut=" << proj_cut.segment_count
            << " hlr_poly=" << proj_poly_top.segment_count
            << " hlr_exact=" << proj_exact.segment_count
            << " section=" << proj_sec.segment_count
            << " cut_loops=" << proj_sec.cut_loops.size()
            << " detail=" << proj_det.segment_count
            << " poly_tris=" << poly_tris
            << " sec_tris=" << sec_tris
            << " break_span_x=" << brk_span_x << "\n";

  std::filesystem::remove_all(work_dir);
  return 0;
}
