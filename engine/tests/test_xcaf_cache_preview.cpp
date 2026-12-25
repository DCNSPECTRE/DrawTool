#include "cad_engine/cache_io.hpp"
#include "cad_engine/model_importer.hpp"
#include "cad_engine/projection_pipeline.hpp"
#include "cad_engine/vector_exporter.hpp"

#include <BRepPrimAPI_MakeBox.hxx>
#include <BRepPrimAPI_MakeCylinder.hxx>
#include <Interface_Static.hxx>
#include <Quantity_Color.hxx>
#include <Quantity_TypeOfColor.hxx>
#include <STEPCAFControl_Writer.hxx>
#include <TCollection_ExtendedString.hxx>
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

#include <atomic>
#include <cmath>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <sstream>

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

  // 5) Zero-GPL DXF R2010, SVG, and PDF exports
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

  std::cout << "test_xcaf_cache_preview PASSED: protos=" << reloaded.scene.protos.size()
            << " instances=" << reloaded.scene.instances.size()
            << " total_edges=" << written.total_edges
            << " top_segments=" << proj_top.segment_count
            << " zcut_segments=" << proj_cut.segment_count << "\n";

  std::filesystem::remove_all(work_dir);
  return 0;
}
