#include "cad_engine/vector_exporter.hpp"
#include "edrawcache_format.hpp"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <fstream>
#include <iomanip>
#include <sstream>
#include <unordered_set>
#include <vector>

namespace drawtool {
namespace {

struct LoadedEd2d {
  bool ok = false;
  std::string error;
  format::Projection2DHeader header{};
  std::vector<format::Segment2DRecord> segments;
};

LoadedEd2d readEd2d(const std::filesystem::path& path) {
  LoadedEd2d out;
  std::ifstream ifs(path, std::ios::binary | std::ios::ate);
  if (!ifs.is_open()) {
    out.error = "Unable to open ED2D buffer: " + path.string();
    return out;
  }
  const auto sz = static_cast<uint64_t>(ifs.tellg());
  if (sz < sizeof(format::Projection2DHeader)) {
    out.error = "Truncated ED2D header";
    return out;
  }
  ifs.seekg(0, std::ios::beg);
  ifs.read(reinterpret_cast<char*>(&out.header), sizeof(out.header));
  if (std::memcmp(out.header.magic, format::kProj2DMagic, 4) != 0 ||
      out.header.version != format::kProj2DVersion) {
    out.error = "Invalid ED2D header magic/version";
    return out;
  }
  const uint64_t expected =
      sizeof(format::Projection2DHeader) +
      static_cast<uint64_t>(out.header.segment_count) *
          sizeof(format::Segment2DRecord);
  if (sz < expected) {
    out.error = "Truncated ED2D segment payload";
    return out;
  }
  out.segments.resize(out.header.segment_count);
  if (out.header.segment_count > 0) {
    ifs.read(reinterpret_cast<char*>(out.segments.data()),
             static_cast<std::streamsize>(
                 out.segments.size() * sizeof(format::Segment2DRecord)));
  }
  out.ok = ifs.good();
  if (!out.ok) out.error = "Failed reading ED2D segments";
  return out;
}

uint32_t dxfTrueColor24(uint32_t rgba) {
  const uint32_t r = rgba & 0xFFu;
  const uint32_t g = (rgba >> 8u) & 0xFFu;
  const uint32_t b = (rgba >> 16u) & 0xFFu;
  return (r << 16u) | (g << 8u) | b;
}

ExportResult exportDxfR2010(const LoadedEd2d& data,
                            const std::filesystem::path& out_path) {
  ExportResult res;
  std::ostringstream dxf;
  dxf << std::fixed << std::setprecision(4);

  // HEADER section (AC1024 = AutoCAD 2010, supports 24-bit true color group 420)
  dxf << "0\nSECTION\n2\nHEADER\n";
  dxf << "9\n$ACADVER\n1\nAC1024\n";
  dxf << "9\n$INSUNITS\n70\n4\n";  // 4 = Millimeters
  dxf << "0\nENDSEC\n";

  // TABLES / LAYER section
  std::unordered_set<uint32_t> layers;
  for (const auto& s : data.segments) layers.insert(s.layer_id);
  if (layers.empty()) layers.insert(0);

  dxf << "0\nSECTION\n2\nTABLES\n0\nTABLE\n2\nLAYER\n70\n"
      << layers.size() << "\n";
  for (uint32_t lid : layers) {
    dxf << "0\nLAYER\n2\nL_" << lid << "\n70\n0\n62\n7\n6\nCONTINUOUS\n";
  }
  dxf << "0\nENDTAB\n0\nENDSEC\n";

  // ENTITIES section
  dxf << "0\nSECTION\n2\nENTITIES\n";
  for (const auto& seg : data.segments) {
    const bool hidden = (seg.style_flags & format::kStyleFlagHidden) != 0;
    dxf << "0\nLINE\n"
        << "8\nL_" << seg.layer_id << "\n"
        << "6\n" << (hidden ? "DASHED" : "CONTINUOUS") << "\n"
        << "420\n" << dxfTrueColor24(seg.rgba) << "\n"
        << "10\n" << seg.x0 << "\n"
        << "20\n" << seg.y0 << "\n"
        << "30\n0.0\n"
        << "11\n" << seg.x1 << "\n"
        << "21\n" << seg.y1 << "\n"
        << "31\n0.0\n";
  }
  dxf << "0\nENDSEC\n0\nEOF\n";

  const std::string content = dxf.str();
  std::ofstream ofs(out_path, std::ios::binary | std::ios::trunc);
  if (!ofs.is_open()) {
    res.error_message = "Failed to open DXF output: " + out_path.string();
    return res;
  }
  ofs.write(content.data(), static_cast<std::streamsize>(content.size()));
  ofs.flush();
  res.ok = ofs.good();
  res.bytes_written = content.size();
  return res;
}

ExportResult exportSvg(const LoadedEd2d& data,
                       const std::filesystem::path& out_path) {
  ExportResult res;
  const double min_x = data.header.bbox_2d[0];
  const double min_y = data.header.bbox_2d[1];
  const double max_x = data.header.bbox_2d[2];
  const double max_y = data.header.bbox_2d[3];
  const double width = std::max(max_x - min_x, 10.0);
  const double height = std::max(max_y - min_y, 10.0);
  const double stroke_w = std::max(std::max(width, height) * 0.0012, 0.25);

  std::ostringstream svg;
  svg << std::fixed << std::setprecision(3);
  svg << "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"" << min_x
      << " " << -max_y << " " << width << " " << height
      << "\" width=\"100%\" height=\"100%\">\n";
  svg << "  <rect x=\"" << min_x << "\" y=\"" << -max_y << "\" width=\"" << width
      << "\" height=\"" << height << "\" fill=\"#0d1117\"/>\n";
  svg << "  <g stroke-linecap=\"round\" fill=\"none\" stroke-width=\""
      << stroke_w << "\">\n";

  for (const auto& seg : data.segments) {
    const uint32_t r = seg.rgba & 0xFFu;
    const uint32_t g = (seg.rgba >> 8u) & 0xFFu;
    const uint32_t b = (seg.rgba >> 16u) & 0xFFu;
    const bool hidden = (seg.style_flags & format::kStyleFlagHidden) != 0;
    svg << "    <line x1=\"" << seg.x0 << "\" y1=\"" << -seg.y0 << "\" x2=\""
        << seg.x1 << "\" y2=\"" << -seg.y1 << "\" stroke=\"rgb(" << r << ","
        << g << "," << b << ")\"";
    if (hidden) {
      svg << " stroke-dasharray=\"" << (stroke_w * 4.0) << ","
          << (stroke_w * 2.5) << "\"";
    }
    svg << "/>\n";
  }

  svg << "  </g>\n</svg>\n";
  const std::string content = svg.str();
  std::ofstream ofs(out_path, std::ios::binary | std::ios::trunc);
  if (!ofs.is_open()) {
    res.error_message = "Failed to open SVG output: " + out_path.string();
    return res;
  }
  ofs.write(content.data(), static_cast<std::streamsize>(content.size()));
  ofs.flush();
  res.ok = ofs.good();
  res.bytes_written = content.size();
  return res;
}

ExportResult exportPdf(const LoadedEd2d& data,
                       const std::filesystem::path& out_path) {
  ExportResult res;
  // Minimal compliant PDF 1.4 vector sheet (zero external GPL/PDF library deps)
  constexpr double kPageW = 841.89;  // A3 landscape points
  constexpr double kPageH = 595.28;
  constexpr double kMargin = 24.0;

  const double min_x = data.header.bbox_2d[0];
  const double min_y = data.header.bbox_2d[1];
  const double max_x = data.header.bbox_2d[2];
  const double max_y = data.header.bbox_2d[3];
  const double span_x = std::max(max_x - min_x, 1.0);
  const double span_y = std::max(max_y - min_y, 1.0);
  const double scale =
      std::min((kPageW - 2 * kMargin) / span_x, (kPageH - 2 * kMargin) / span_y);

  std::ostringstream stream;
  stream << std::fixed << std::setprecision(3) << "0.5 w\n";
  for (const auto& seg : data.segments) {
    const double r = static_cast<double>(seg.rgba & 0xFFu) / 255.0;
    const double g = static_cast<double>((seg.rgba >> 8u) & 0xFFu) / 255.0;
    const double b = static_cast<double>((seg.rgba >> 16u) & 0xFFu) / 255.0;
    const double x0 = kMargin + (seg.x0 - min_x) * scale;
    const double y0 = kMargin + (seg.y0 - min_y) * scale;
    const double x1 = kMargin + (seg.x1 - min_x) * scale;
    const double y1 = kMargin + (seg.y1 - min_y) * scale;
    stream << r << " " << g << " " << b << " RG " << x0 << " " << y0 << " m "
           << x1 << " " << y1 << " l S\n";
  }
  const std::string content_stream = stream.str();

  std::ostringstream pdf;
  std::vector<size_t> offsets;
  pdf << "%PDF-1.4\n";
  offsets.push_back(pdf.str().size());
  pdf << "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n";
  offsets.push_back(pdf.str().size());
  pdf << "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n";
  offsets.push_back(pdf.str().size());
  pdf << "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 " << kPageW
      << " " << kPageH << "] /Contents 4 0 R >> endobj\n";
  offsets.push_back(pdf.str().size());
  pdf << "4 0 obj << /Length " << content_stream.size() << " >> stream\n"
      << content_stream << "endstream endobj\n";

  const size_t xref_offset = pdf.str().size();
  pdf << "xref\n0 " << (offsets.size() + 1) << "\n";
  pdf << "0000000000 65535 f \n";
  for (size_t off : offsets) {
    pdf << std::setw(10) << std::setfill('0') << off << " 00000 n \n";
  }
  pdf << "trailer << /Size " << (offsets.size() + 1)
      << " /Root 1 0 R >>\nstartxref\n"
      << xref_offset << "\n%%EOF\n";

  const std::string out_bytes = pdf.str();
  std::ofstream ofs(out_path, std::ios::binary | std::ios::trunc);
  if (!ofs.is_open()) {
    res.error_message = "Failed to open PDF output: " + out_path.string();
    return res;
  }
  ofs.write(out_bytes.data(), static_cast<std::streamsize>(out_bytes.size()));
  ofs.flush();
  res.ok = ofs.good();
  res.bytes_written = out_bytes.size();
  return res;
}

}  // namespace

ExportResult exportEd2dToVector(const std::filesystem::path& ed2d_path,
                                VectorFormat format,
                                const std::filesystem::path& output_path,
                                std::string_view overlay_json) {
  (void)overlay_json;
  const auto loaded = readEd2d(ed2d_path);
  if (!loaded.ok) {
    ExportResult err;
    err.error_message = loaded.error;
    return err;
  }

  std::error_code ec;
  if (output_path.has_parent_path()) {
    std::filesystem::create_directories(output_path.parent_path(), ec);
  }

  switch (format) {
    case VectorFormat::Dxf:
      return exportDxfR2010(loaded, output_path);
    case VectorFormat::Svg:
      return exportSvg(loaded, output_path);
    case VectorFormat::Pdf:
      return exportPdf(loaded, output_path);
  }
  ExportResult unknown;
  unknown.error_message = "Unsupported vector export format";
  return unknown;
}

}  // namespace drawtool
