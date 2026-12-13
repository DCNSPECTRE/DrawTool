#pragma once

#include <cstdint>
#include <filesystem>
#include <string>

namespace drawtool {

enum class VectorFormat {
  Dxf = 0,
  Svg = 1,
  Pdf = 2,
};

struct ExportResult {
  bool ok = false;
  std::string error_message;
  uint64_t bytes_written = 0;
};

// Proprietary-safe zero-GPL writers reading ED2D binary buffers and writing
// DXF R2010 (AC1024), SVG, or PDF 1.4 vector documents.
ExportResult exportEd2dToVector(const std::filesystem::path& ed2d_path,
                                VectorFormat format,
                                const std::filesystem::path& output_path);

}  // namespace drawtool
