#include "cad_engine/cache_io.hpp"
#include "cad_engine/ipc_server.hpp"
#include "cad_engine/model_importer.hpp"
#include "cad_engine/occt_compat.hpp"
#include "cad_engine/projection_pipeline.hpp"
#include "cad_engine/vector_exporter.hpp"

#include <atomic>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string>
#include <thread>

int main(int argc, char* argv[]) {
  std::string ipc_endpoint;
  std::string import_path;
  std::string meta_path;
  std::string out_cache_path;
  std::string out_ed2d_path;
  std::string out_dxf_path;
  std::string out_svg_path;
  std::string out_pdf_path;
  std::string overlay_json_path;
  std::string mode_str = "fast";
  bool has_z_cut = false;
  double z_min_mm = -1e9;
  double z_max_mm = 1e9;
  bool ping = false;

  for (int i = 1; i < argc; ++i) {
    const std::string arg = argv[i];
    if (arg == "--ping") {
      ping = true;
    } else if (arg == "--ipc-endpoint" && i + 1 < argc) {
      ipc_endpoint = argv[++i];
    } else if (arg == "--import" && i + 1 < argc) {
      import_path = argv[++i];
    } else if (arg == "--meta" && i + 1 < argc) {
      meta_path = argv[++i];
    } else if (arg == "--out-cache" && i + 1 < argc) {
      out_cache_path = argv[++i];
    } else if (arg == "--project-top" && i + 1 < argc) {
      out_ed2d_path = argv[++i];
    } else if (arg == "--mode" && i + 1 < argc) {
      mode_str = argv[++i];
    } else if (arg == "--z-min" && i + 1 < argc) {
      z_min_mm = std::strtod(argv[++i], nullptr);
      has_z_cut = true;
    } else if (arg == "--z-max" && i + 1 < argc) {
      z_max_mm = std::strtod(argv[++i], nullptr);
      has_z_cut = true;
    } else if (arg == "--export-dxf" && i + 1 < argc) {
      out_dxf_path = argv[++i];
    } else if (arg == "--export-svg" && i + 1 < argc) {
      out_svg_path = argv[++i];
    } else if (arg == "--export-pdf" && i + 1 < argc) {
      out_pdf_path = argv[++i];
    } else if (arg == "--overlay-json" && i + 1 < argc) {
      overlay_json_path = argv[++i];
    }
  }

  if (ping) {
    std::cout << "cad-engine " << DRAWTOOL_ENGINE_VERSION
              << " occt=" << drawtool::occt::versionString()
              << " threads=" << std::thread::hardware_concurrency() << "\n";
    return 0;
  }

  if (!ipc_endpoint.empty()) {
    return drawtool::runIpcServer(ipc_endpoint);
  }

  if (!import_path.empty()) {
    drawtool::ImporterRegistry registry;
    drawtool::ImportOptions opts;
    opts.source_path = std::filesystem::path(import_path);
    if (!meta_path.empty()) {
      opts.meta_json_path = std::filesystem::path(meta_path);
    }
    auto imported = registry.importFile(opts);
    if (!imported.ok) {
      std::cerr << "Import failed: " << imported.error_message << "\n";
      return 2;
    }

    if (out_cache_path.empty()) {
      out_cache_path = opts.source_path.string() + ".edrawcache";
    }
    auto cw = drawtool::writeSceneCache(
        imported.scene, std::filesystem::path(out_cache_path));
    if (!cw.ok) {
      std::cerr << "Cache write failed: " << cw.error_message << "\n";
      return 3;
    }

    if (!out_ed2d_path.empty()) {
      auto cr = drawtool::readSceneCache(std::filesystem::path(out_cache_path));
      if (!cr.ok) {
        std::cerr << "Cache reload failed: " << cr.error_message << "\n";
        return 4;
      }
      std::atomic<bool> cancel{false};
      drawtool::ProjectionOptions popts;
      if (mode_str == "poly" || mode_str == "HlrPoly") {
        popts.tier = drawtool::ProjectionTier::HlrPoly;
      } else if (mode_str == "exact" || mode_str == "HlrExact") {
        popts.tier = drawtool::ProjectionTier::HlrExact;
      } else {
        popts.tier = drawtool::ProjectionTier::FastPreview;
      }
      if (has_z_cut) {
        popts.z_cut.enabled = true;
        popts.z_cut.z_min_mm = z_min_mm;
        popts.z_cut.z_max_mm = z_max_mm;
      }
      popts.live_scene = &imported.scene;

      auto proj = drawtool::projectSceneToEd2d(
          cr.scene, popts, std::filesystem::path(out_ed2d_path), cancel);
      if (!proj.ok) {
        std::cerr << "Projection failed: " << proj.error_message << "\n";
        return 5;
      }

      std::string overlay_json;
      if (!overlay_json_path.empty()) {
        std::ifstream ifs(overlay_json_path, std::ios::binary);
        if (!ifs.is_open()) {
          std::cerr << "Failed to open overlay JSON: " << overlay_json_path << "\n";
          return 6;
        }
        std::ostringstream oss;
        oss << ifs.rdbuf();
        overlay_json = oss.str();
      }

      if (!out_dxf_path.empty()) {
        auto exp = drawtool::exportEd2dToVector(
            std::filesystem::path(out_ed2d_path), drawtool::VectorFormat::Dxf,
            std::filesystem::path(out_dxf_path), overlay_json);
        if (!exp.ok) {
          std::cerr << "DXF export failed: " << exp.error_message << "\n";
          return 6;
        }
      }
      if (!out_svg_path.empty()) {
        auto exp = drawtool::exportEd2dToVector(
            std::filesystem::path(out_ed2d_path), drawtool::VectorFormat::Svg,
            std::filesystem::path(out_svg_path), overlay_json);
        if (!exp.ok) {
          std::cerr << "SVG export failed: " << exp.error_message << "\n";
          return 6;
        }
      }
      if (!out_pdf_path.empty()) {
        auto exp = drawtool::exportEd2dToVector(
            std::filesystem::path(out_ed2d_path), drawtool::VectorFormat::Pdf,
            std::filesystem::path(out_pdf_path), overlay_json);
        if (!exp.ok) {
          std::cerr << "PDF export failed: " << exp.error_message << "\n";
          return 6;
        }
      }
    }
    return 0;
  }

  std::cerr << "Usage: cad-engine [--ping | --ipc-endpoint <endpoint> | "
               "--import <file> [--meta <file>] --out-cache <file> "
               "[--project-top <ed2d> --mode <fast|poly|exact>]]\n";
  return 1;
}
