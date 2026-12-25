#pragma once

#include "xcaf_scene.hpp"

#include <filesystem>
#include <string>

namespace drawtool {

struct CacheWriteOptions {
  double linear_deflection = 0.5;
  double angular_deflection = 0.5;
};

struct CacheWriteResult {
  bool ok = false;
  std::string error_message;
  uint32_t total_edges = 0;
};

struct CacheReadResult {
  bool ok = false;
  std::string error_message;
  CachedScene scene;
};

// Tessellates unique ShapeProtoData entries in parallel via oneTBB and writes
// an aligned EDRW v1 .edrawcache file atomically.
CacheWriteResult writeSceneCache(XcafScene& scene,
                                 const std::filesystem::path& cache_path,
                                 const CacheWriteOptions& options = {},
                                 CachedScene* out_cached_scene = nullptr);

// Reads and validates an EDRW v1 .edrawcache file into memory.
CacheReadResult readSceneCache(const std::filesystem::path& cache_path);

}  // namespace drawtool
