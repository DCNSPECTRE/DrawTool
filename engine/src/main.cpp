#include "cad_engine/cache_io.hpp"
#include "cad_engine/ipc_server.hpp"
#include "cad_engine/model_importer.hpp"
#include "cad_engine/occt_compat.hpp"
#include "cad_engine/projection_pipeline.hpp"
#include "cad_engine/vector_exporter.hpp"

#include <atomic>
#include <filesystem>
#include <iostream>
#include <string>
#include <thread>

int main(int argc, char* argv[]) {
  std::string ipc_endpoint;
  std::string import_path;
  std::string out_cache_path;
  std::string out_ed2d_path;
  std::string out_dxf_path;
  bool ping = false;

  for (int i = 1; i < argc; ++i) {
    const std::string arg = argv[i];
    if (arg == "--ping") {
      ping = true;
    } else if (arg == "--ipc-endpoint" && i + 1 < argc) {
      ipc_endpoint = argv[++i];
    } else if (arg == "--import" && i + 1 < argc) {
      import_path = argv[++i];
    } else if (arg == "--out-cache" && i + 1 < argc) {
      out_cache_path = argv[++i];
    } else if (arg == "--project-top" && i + 1 < argc) {
      out_ed2d_path = argv[++i];
    } else if (arg == "--export-dxf" && i + 1 < argc) {
      out_dxf_path = argv[++i];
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
      auto proj = drawtool::projectSceneToEd2d(
          cr.scene, popts, std::filesystem::path(out_ed2d_path), cancel);
      if (!proj.ok) {
        std::cerr << "Projection failed: " << proj.error_message << "\n";
        return 5;
      }
      if (!out_dxf_path.empty()) {
        auto exp = drawtool::exportEd2dToVector(
            std::filesystem::path(out_ed2d_path), drawtool::VectorFormat::Dxf,
            std::filesystem::path(out_dxf_path));
        if (!exp.ok) {
          std::cerr << "DXF export failed: " << exp.error_message << "\n";
          return 6;
        }
      }
    }
    return 0;
  }

  std::cerr << "Usage: cad-engine [--ping | --ipc-endpoint <endpoint> | "
               "--import <file> --out-cache <file>]\n";
  return 1;
}
