#include "cad_engine/cache_io.hpp"
#include "cad_engine/model_importer.hpp"
#include "cad_engine/projection_pipeline.hpp"
#include "cad_engine/vector_exporter.hpp"

#include <BRepPrimAPI_MakeBox.hxx>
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
#include <cassert>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <sstream>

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

  // 1) Shared column prototype (300 x 300 x 4000 mm)
  TopoDS_Shape column_shape = BRepPrimAPI_MakeBox(300.0, 300.0, 4000.0).Shape();
  TDF_Label col_proto = shape_tool->AddShape(column_shape, Standard_False);
  TDataStd_Name::Set(col_proto, TCollection_ExtendedString("SteelColumn_W300"));
  Quantity_Color steel_blue(0.15, 0.45, 0.85, Quantity_TOC_sRGB);
  color_tool->SetColor(col_proto, steel_blue, XCAFDoc_ColorGen);

  // 2) Floor slab prototype (10000 x 6000 x 200 mm)
  TopoDS_Shape slab_shape = BRepPrimAPI_MakeBox(10000.0, 6000.0, 200.0).Shape();
  TDF_Label slab_proto = shape_tool->AddShape(slab_shape, Standard_False);
  TDataStd_Name::Set(slab_proto, TCollection_ExtendedString("ConcreteSlab"));
  Quantity_Color slab_grey(0.60, 0.62, 0.65, Quantity_TOC_sRGB);
  color_tool->SetColor(slab_proto, slab_grey, XCAFDoc_ColorGen);

  // 3) Root assembly referencing 4 column instances + 1 slab instance
  TDF_Label root_asm = shape_tool->NewShape();
  TDataStd_Name::Set(root_asm, TCollection_ExtendedString("FacilityBay_01"));

  const double col_xy[4][2] = {
      {500.0, 500.0},
      {9200.0, 500.0},
      {500.0, 5200.0},
      {9200.0, 5200.0},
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
  shape_tool->UpdateAssemblies();

  STEPCAFControl_Writer writer;
  writer.SetColorMode(Standard_True);
  writer.SetNameMode(Standard_True);
  assert(writer.Transfer(doc, STEPControl_AsIs));
  assert(writer.Write(step_path.string().c_str()) == IFSelect_RetDone);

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
  assert(std::filesystem::exists(step_path));

  // 1) Import STEP with XCAF instancing & RGB preservation
  drawtool::ImporterRegistry registry;
  drawtool::ImportOptions import_opts;
  import_opts.source_path = step_path;
  auto imported = registry.importFile(import_opts);
  assert(imported.ok);
  assert(imported.scene.protos.size() == 2);
  assert(imported.scene.instances.size() == 5);
  assert(imported.scene.bbox.valid);
  assert(imported.scene.bbox.max[0] >= 9999.0);
  assert(imported.scene.bbox.max[2] >= 4199.0);

  // 2) Write & reload .edrawcache
  const auto cache_path = work_dir / "facility_bay.edrawcache";
  auto written = drawtool::writeSceneCache(imported.scene, cache_path);
  assert(written.ok);
  assert(written.total_edges >= 24);

  auto reloaded = drawtool::readSceneCache(cache_path);
  assert(reloaded.ok);
  assert(reloaded.scene.protos.size() == 2);
  assert(reloaded.scene.instances.size() == 5);
  assert(reloaded.scene.edges.size() == written.total_edges);

  // 3) FastPreview Top Projection -> ED2D
  std::atomic<bool> cancel{false};
  drawtool::ProjectionOptions top_opts;
  top_opts.view_id = 1;
  top_opts.tier = drawtool::ProjectionTier::FastPreview;
  const auto ed2d_top = work_dir / "top_view.ed2d";
  auto proj_top = drawtool::projectSceneToEd2d(reloaded.scene, top_opts, ed2d_top, cancel);
  assert(proj_top.ok);
  assert(proj_top.segment_count > 0);
  assert(proj_top.bbox_2d_mm[2] >= 9999.0);

  // 4) Z-elevation horizontal floorplan cut plane (z_min=1000..z_max=2000 cuts columns, omits slab)
  drawtool::ProjectionOptions cut_opts;
  cut_opts.view_id = 2;
  cut_opts.z_cut.enabled = true;
  cut_opts.z_cut.z_min_mm = 1000.0;
  cut_opts.z_cut.z_max_mm = 2000.0;
  const auto ed2d_cut = work_dir / "floorplan_cut.ed2d";
  auto proj_cut = drawtool::projectSceneToEd2d(reloaded.scene, cut_opts, ed2d_cut, cancel);
  assert(proj_cut.ok);
  assert(proj_cut.segment_count > 0);
  assert(proj_cut.segment_count < proj_top.segment_count);

  // 5) Zero-GPL DXF R2010, SVG, and PDF exports
  const auto dxf_path = work_dir / "top_view.dxf";
  const auto svg_path = work_dir / "top_view.svg";
  const auto pdf_path = work_dir / "top_view.pdf";

  assert(drawtool::exportEd2dToVector(ed2d_top, drawtool::VectorFormat::Dxf, dxf_path).ok);
  assert(drawtool::exportEd2dToVector(ed2d_top, drawtool::VectorFormat::Svg, svg_path).ok);
  assert(drawtool::exportEd2dToVector(ed2d_top, drawtool::VectorFormat::Pdf, pdf_path).ok);

  const std::string dxf_text = slurp(dxf_path);
  const std::string svg_text = slurp(svg_path);
  const std::string pdf_text = slurp(pdf_path);
  assert(dxf_text.find("AC1024") != std::string::npos);
  assert(dxf_text.find("420\n") != std::string::npos);
  assert(svg_text.find("<svg") != std::string::npos);
  assert(pdf_text.find("%PDF-1.4") == 0);

  std::cout << "test_xcaf_cache_preview PASSED: protos=" << reloaded.scene.protos.size()
            << " instances=" << reloaded.scene.instances.size()
            << " top_segments=" << proj_top.segment_count
            << " zcut_segments=" << proj_cut.segment_count << "\n";

  std::filesystem::remove_all(work_dir);
  return 0;
}
