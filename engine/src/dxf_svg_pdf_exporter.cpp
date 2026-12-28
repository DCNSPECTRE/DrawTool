#include "cad_engine/vector_exporter.hpp"
#include "edrawcache_format.hpp"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <iomanip>
#include <locale>
#include <sstream>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace drawtool {
namespace {

constexpr double kPi = 3.14159265358979323846;
constexpr double kMmToPt = 72.0 / 25.4;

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

struct OverlayLayer {
  uint32_t id = 0;
  std::string name;
  bool visible = true;
  bool frozen = false;
  bool plottable = true;
  bool has_color_override = false;
  uint32_t color_override_rgba = 0;
  double lineweight_mm = 0.25;
  std::string linetype = "Continuous";
};

struct OverlaySheet {
  bool present = false;
  std::string paper_standard = "ISO_A1";
  double width_mm = 841.0;
  double height_mm = 594.0;
  double margin_left_mm = 20.0;
  double margin_mm = 10.0;
  std::string sheet_number;
  std::string sheet_name;
};

struct OverlayViewTransform {
  bool present = false;
  double origin_x_mm = 0.0;
  double origin_y_mm = 0.0;
  double scale = 1.0;
  bool has_clip = false;
  std::array<double, 4> clip_rect_mm{0.0, 0.0, 0.0, 0.0};
};

struct OverlayLine {
  double x0 = 0.0, y0 = 0.0, x1 = 0.0, y1 = 0.0;
  uint32_t rgba = 0xFF000000u;
  uint32_t layer_id = 0;
  double lineweight_mm = 0.25;
  std::string linetype = "Continuous";
};

struct OverlayPolyline {
  std::vector<std::array<double, 2>> points;
  bool closed = false;
  uint32_t rgba = 0xFF000000u;
  uint32_t layer_id = 0;
  double lineweight_mm = 0.25;
  std::string linetype = "Continuous";
};

struct OverlayCircle {
  double cx = 0.0, cy = 0.0, radius = 0.0;
  uint32_t rgba = 0xFF000000u;
  uint32_t layer_id = 0;
  double lineweight_mm = 0.25;
  std::string linetype = "Continuous";
};

struct OverlayArc {
  double cx = 0.0, cy = 0.0, radius = 0.0;
  double start_deg = 0.0, end_deg = 90.0;
  uint32_t rgba = 0xFF000000u;
  uint32_t layer_id = 0;
  double lineweight_mm = 0.25;
  std::string linetype = "Continuous";
};

struct OverlayPolygon {
  std::vector<std::array<double, 2>> points;
  bool has_fill = false;
  uint32_t fill_rgba = 0xFF000000u;
  bool has_stroke = false;
  uint32_t stroke_rgba = 0xFF000000u;
  uint32_t layer_id = 0;
};

struct OverlayText {
  double x = 0.0, y = 0.0;
  std::string text;
  double height_mm = 3.5;
  double rotation_deg = 0.0;
  std::string align = "left";
  uint32_t rgba = 0xFF000000u;
  uint32_t layer_id = 0;
};

struct OverlayData {
  bool has_overlay = false;
  std::string mode = "model";
  OverlaySheet sheet;
  OverlayViewTransform view_transform;
  std::unordered_map<uint32_t, OverlayLayer> layers;
  std::unordered_set<uint32_t> hidden_node_ids;
  std::unordered_map<uint32_t, uint32_t> node_layer_overrides;
  std::unordered_map<uint32_t, uint32_t> node_color_overrides;
  std::vector<OverlayLine> lines;
  std::vector<OverlayPolyline> polylines;
  std::vector<OverlayCircle> circles;
  std::vector<OverlayArc> arcs;
  std::vector<OverlayPolygon> polygons;
  std::vector<OverlayText> texts;
};

bool parseOverlayJson(std::string_view raw, OverlayData& out, std::string& err) {
  if (raw.empty()) return true;
  nlohmann::json doc;
  try {
    doc = nlohmann::json::parse(raw.begin(), raw.end());
  } catch (const std::exception& ex) {
    err = std::string("Invalid export overlay JSON: ") + ex.what();
    return false;
  }
  if (!doc.is_object()) {
    err = "Export overlay JSON root must be an object";
    return false;
  }

  out.has_overlay = true;
  if (doc.contains("mode") && doc["mode"].is_string()) {
    out.mode = doc["mode"].get<std::string>();
  }

  if (doc.contains("sheet") && doc["sheet"].is_object()) {
    const auto& s = doc["sheet"];
    out.sheet.present = true;
    out.sheet.paper_standard = s.value("paperStandard", "ISO_A1");
    out.sheet.width_mm = std::max(10.0, s.value("widthMm", 841.0));
    out.sheet.height_mm = std::max(10.0, s.value("heightMm", 594.0));
    out.sheet.margin_left_mm = s.value("marginLeftMm", 20.0);
    out.sheet.margin_mm = s.value("marginMm", 10.0);
    out.sheet.sheet_number = s.value("sheetNumber", "");
    out.sheet.sheet_name = s.value("sheetName", "");
  }

  if (doc.contains("viewTransform") && doc["viewTransform"].is_object()) {
    const auto& vt = doc["viewTransform"];
    out.view_transform.present = true;
    if (vt.contains("originMm") && vt["originMm"].is_array() &&
        vt["originMm"].size() >= 2) {
      out.view_transform.origin_x_mm = vt["originMm"][0].get<double>();
      out.view_transform.origin_y_mm = vt["originMm"][1].get<double>();
    }
    out.view_transform.scale = vt.value("scale", 1.0);
    if (vt.contains("clipRectMm") && vt["clipRectMm"].is_array() &&
        vt["clipRectMm"].size() >= 4) {
      out.view_transform.has_clip = true;
      for (size_t i = 0; i < 4; ++i) {
        out.view_transform.clip_rect_mm[i] = vt["clipRectMm"][i].get<double>();
      }
    }
  }

  if (doc.contains("layers") && doc["layers"].is_array()) {
    for (const auto& l : doc["layers"]) {
      if (!l.is_object()) continue;
      OverlayLayer layer;
      layer.id = l.value("id", 0u);
      layer.name = l.value("name", "L_" + std::to_string(layer.id));
      layer.visible = l.value("visible", true);
      layer.frozen = l.value("frozen", false);
      layer.plottable = l.value("plottable", true);
      if (l.contains("colorOverrideRgba") && l["colorOverrideRgba"].is_number()) {
        layer.has_color_override = true;
        layer.color_override_rgba = l["colorOverrideRgba"].get<uint32_t>();
      }
      layer.lineweight_mm = std::max(0.05, l.value("lineweightMm", 0.25));
      layer.linetype = l.value("linetype", "Continuous");
      out.layers[layer.id] = std::move(layer);
    }
  }

  if (doc.contains("hiddenNodeIds") && doc["hiddenNodeIds"].is_array()) {
    for (const auto& id : doc["hiddenNodeIds"]) {
      if (id.is_number_unsigned() || id.is_number_integer()) {
        out.hidden_node_ids.insert(id.get<uint32_t>());
      }
    }
  }

  if (doc.contains("nodeLayerOverrides") && doc["nodeLayerOverrides"].is_object()) {
    for (const auto& [k, v] : doc["nodeLayerOverrides"].items()) {
      if (v.is_number_unsigned() || v.is_number_integer()) {
        try {
          out.node_layer_overrides[static_cast<uint32_t>(std::stoul(k))] = v.get<uint32_t>();
        } catch (...) {}
      }
    }
  }

  if (doc.contains("nodeColorOverrides") && doc["nodeColorOverrides"].is_object()) {
    for (const auto& [k, v] : doc["nodeColorOverrides"].items()) {
      if (v.is_number_unsigned() || v.is_number_integer()) {
        try {
          out.node_color_overrides[static_cast<uint32_t>(std::stoul(k))] = v.get<uint32_t>();
        } catch (...) {}
      }
    }
  }

  if (doc.contains("lines") && doc["lines"].is_array()) {
    for (const auto& item : doc["lines"]) {
      if (!item.is_object()) continue;
      out.lines.push_back({
          item.value("x0", 0.0),
          item.value("y0", 0.0),
          item.value("x1", 0.0),
          item.value("y1", 0.0),
          item.value("rgba", 0xFF000000u),
          item.value("layerId", 0u),
          std::max(0.05, item.value("lineweightMm", 0.25)),
          item.value("linetype", "Continuous"),
      });
    }
  }

  if (doc.contains("polylines") && doc["polylines"].is_array()) {
    for (const auto& item : doc["polylines"]) {
      if (!item.is_object() || !item.contains("points") || !item["points"].is_array()) {
        continue;
      }
      OverlayPolyline pl;
      for (const auto& pt : item["points"]) {
        if (pt.is_array() && pt.size() >= 2) {
          pl.points.push_back({pt[0].get<double>(), pt[1].get<double>()});
        }
      }
      if (pl.points.size() < 2) continue;
      pl.closed = item.value("closed", false);
      pl.rgba = item.value("rgba", 0xFF000000u);
      pl.layer_id = item.value("layerId", 0u);
      pl.lineweight_mm = std::max(0.05, item.value("lineweightMm", 0.25));
      pl.linetype = item.value("linetype", "Continuous");
      out.polylines.push_back(std::move(pl));
    }
  }

  if (doc.contains("circles") && doc["circles"].is_array()) {
    for (const auto& item : doc["circles"]) {
      if (!item.is_object()) continue;
      const double r = item.value("radius", 0.0);
      if (r <= 1e-6) continue;
      out.circles.push_back({
          item.value("cx", 0.0),
          item.value("cy", 0.0),
          r,
          item.value("rgba", 0xFF000000u),
          item.value("layerId", 0u),
          std::max(0.05, item.value("lineweightMm", 0.25)),
          item.value("linetype", "Continuous"),
      });
    }
  }

  if (doc.contains("arcs") && doc["arcs"].is_array()) {
    for (const auto& item : doc["arcs"]) {
      if (!item.is_object()) continue;
      const double r = item.value("radius", 0.0);
      if (r <= 1e-6) continue;
      out.arcs.push_back({
          item.value("cx", 0.0),
          item.value("cy", 0.0),
          r,
          item.value("startDeg", 0.0),
          item.value("endDeg", 90.0),
          item.value("rgba", 0xFF000000u),
          item.value("layerId", 0u),
          std::max(0.05, item.value("lineweightMm", 0.25)),
          item.value("linetype", "Continuous"),
      });
    }
  }

  if (doc.contains("polygons") && doc["polygons"].is_array()) {
    for (const auto& item : doc["polygons"]) {
      if (!item.is_object() || !item.contains("points") || !item["points"].is_array()) {
        continue;
      }
      OverlayPolygon poly;
      for (const auto& pt : item["points"]) {
        if (pt.is_array() && pt.size() >= 2) {
          poly.points.push_back({pt[0].get<double>(), pt[1].get<double>()});
        }
      }
      if (poly.points.size() < 3) continue;
      if (item.contains("fillRgba") && item["fillRgba"].is_number()) {
        poly.has_fill = true;
        poly.fill_rgba = item["fillRgba"].get<uint32_t>();
      }
      if (item.contains("strokeRgba") && item["strokeRgba"].is_number()) {
        poly.has_stroke = true;
        poly.stroke_rgba = item["strokeRgba"].get<uint32_t>();
      }
      poly.layer_id = item.value("layerId", 0u);
      if (poly.has_fill || poly.has_stroke) {
        out.polygons.push_back(std::move(poly));
      }
    }
  }

  if (doc.contains("texts") && doc["texts"].is_array()) {
    for (const auto& item : doc["texts"]) {
      if (!item.is_object()) continue;
      out.texts.push_back({
          item.value("x", 0.0),
          item.value("y", 0.0),
          item.value("text", ""),
          std::max(0.5, item.value("heightMm", 3.5)),
          item.value("rotationDeg", 0.0),
          item.value("align", "left"),
          item.value("rgba", 0xFF000000u),
          item.value("layerId", 0u),
      });
    }
  }
  return true;
}

bool clipLineRect(double& x0,
                  double& y0,
                  double& x1,
                  double& y1,
                  const std::array<double, 4>& rect) {
  const double xmin = std::min(rect[0], rect[2]);
  const double ymin = std::min(rect[1], rect[3]);
  const double xmax = std::max(rect[0], rect[2]);
  const double ymax = std::max(rect[1], rect[3]);

  const double dx = x1 - x0;
  const double dy = y1 - y0;
  double t0 = 0.0;
  double t1 = 1.0;

  auto clip = [&](double p, double q) -> bool {
    if (std::abs(p) < 1e-12) return q >= 0.0;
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

  if (!clip(-dx, x0 - xmin) || !clip(dx, xmax - x0) ||
      !clip(-dy, y0 - ymin) || !clip(dy, ymax - y0)) {
    return false;
  }

  const double ox0 = x0, oy0 = y0;
  x0 = ox0 + t0 * dx;
  y0 = oy0 + t0 * dy;
  x1 = ox0 + t1 * dx;
  y1 = oy0 + t1 * dy;
  return true;
}

std::string sanitizeDxfLayerName(const std::string& raw, uint32_t fallback_id) {
  std::string out;
  out.reserve(std::min<size_t>(raw.size(), 64));
  for (char ch : raw) {
    if (out.size() >= 64) break;
    const unsigned char uc = static_cast<unsigned char>(ch);
    if ((uc >= 'a' && uc <= 'z') || (uc >= 'A' && uc <= 'Z') ||
        (uc >= '0' && uc <= '9') || ch == '_' || ch == '-') {
      out.push_back(ch);
    } else {
      out.push_back('_');
    }
  }
  if (out.empty()) {
    return "L_" + std::to_string(fallback_id);
  }
  return out;
}

std::string dxfLinetypeName(const std::string& lt) {
  if (lt == "Hidden" || lt == "DASHED") return "DASHED";
  if (lt == "Center" || lt == "CENTER") return "CENTER";
  if (lt == "Phantom" || lt == "PHANTOM") return "PHANTOM";
  if (lt == "Section" || lt == "SECTION") return "SECTION";
  return "CONTINUOUS";
}

uint32_t dxfTrueColor24(uint32_t rgba) {
  const uint32_t r = rgba & 0xFFu;
  const uint32_t g = (rgba >> 8u) & 0xFFu;
  const uint32_t b = (rgba >> 16u) & 0xFFu;
  return (r << 16u) | (g << 8u) | b;
}

int dxfLineweight100(double lw_mm) {
  static constexpr int kStd[] = {13, 18, 25, 35, 50, 70, 100, 140, 200};
  const int target = static_cast<int>(std::lround(lw_mm * 100.0));
  int best = kStd[2];
  int best_diff = std::abs(target - best);
  for (int v : kStd) {
    const int d = std::abs(target - v);
    if (d < best_diff) {
      best_diff = d;
      best = v;
    }
  }
  return best;
}

std::string xmlEscape(const std::string& s) {
  std::string out;
  out.reserve(s.size() + 8);
  for (char ch : s) {
    switch (ch) {
      case '&': out += "&amp;"; break;
      case '<': out += "&lt;"; break;
      case '>': out += "&gt;"; break;
      case '"': out += "&quot;"; break;
      default: out.push_back(ch); break;
    }
  }
  return out;
}

std::string pdfEscapeText(const std::string& s) {
  std::string out;
  out.reserve(s.size() + 12);
  for (size_t i = 0; i < s.size(); ++i) {
    const unsigned char ch = static_cast<unsigned char>(s[i]);
    if (ch == '\\' || ch == '(' || ch == ')') {
      out.push_back('\\');
      out.push_back(static_cast<char>(ch));
    } else if (ch >= 32 && ch <= 126) {
      out.push_back(static_cast<char>(ch));
    } else if (ch == '\t' || ch == '\n') {
      out.push_back(' ');
    } else if (ch == 0xC2 && i + 1 < s.size()) {
      const unsigned char c2 = static_cast<unsigned char>(s[i + 1]);
      ++i;
      if (c2 == 0xB0) out += "\\260";       // degree °
      else if (c2 == 0xB1) out += "\\261";  // plus-minus ±
      else if (c2 == 0xB2) out += "\\262";  // ²
      else if (c2 == 0xB3) out += "\\263";  // ³
      else if (c2 == 0xB5) out += "\\265";  // µ
      else out.push_back(' ');
    } else if (ch == 0xC3 && i + 1 < s.size()) {
      const unsigned char c2 = static_cast<unsigned char>(s[i + 1]);
      ++i;
      if (c2 == 0x98) out += "\\330";       // Ø
      else if (c2 == 0xB8) out += "\\370";  // ø
      else if (c2 == 0x97) out += "\\327";  // ×
      else out.push_back(' ');
    } else if (ch == 0xE2 && i + 2 < s.size()) {
      const unsigned char c2 = static_cast<unsigned char>(s[i + 1]);
      const unsigned char c3 = static_cast<unsigned char>(s[i + 2]);
      i += 2;
      if (c2 == 0x80 && c3 == 0x94) out += "\\227";       // em dash —
      else if (c2 == 0x80 && c3 == 0x93) out += "\\226";  // en dash –
      else if (c2 == 0x80 && c3 == 0xA2) out += "\\225";  // bullet •
      else out.push_back('-');
    } else if (ch < 0x80) {
      out.push_back(' ');
    }
  }
  return out;
}

std::string dxfMtextEscape(const std::string& s) {
  std::string out;
  out.reserve(s.size() + 4);
  for (char ch : s) {
    if (ch == '\n') {
      out += "\\P";
    } else if (ch == '\r') {
      continue;
    } else {
      out.push_back(ch);
    }
  }
  return out;
}

std::vector<OverlayLine> buildResolvedModelLines(const LoadedEd2d& data,
                                                 const OverlayData& overlay) {
  std::vector<OverlayLine> lines;
  lines.reserve(data.segments.size());

  const bool has_vt = overlay.view_transform.present;
  const double ox = overlay.view_transform.origin_x_mm;
  const double oy = overlay.view_transform.origin_y_mm;
  const double sc = overlay.view_transform.scale;

  for (const auto& seg : data.segments) {
    if (overlay.hidden_node_ids.count(seg.entity_id) > 0) continue;

    uint32_t layer_id = seg.layer_id;
    if (auto lit = overlay.node_layer_overrides.find(seg.entity_id);
        lit != overlay.node_layer_overrides.end()) {
      layer_id = lit->second;
    }

    uint32_t rgba = seg.rgba;
    double lw_mm = 0.25;
    std::string linetype = "Continuous";

    if (auto it = overlay.layers.find(layer_id); it != overlay.layers.end()) {
      const auto& l = it->second;
      if (!l.visible || l.frozen || !l.plottable) continue;
      if (l.has_color_override) rgba = l.color_override_rgba;
      lw_mm = l.lineweight_mm;
      linetype = l.linetype;
    }

    if (auto cit = overlay.node_color_overrides.find(seg.entity_id);
        cit != overlay.node_color_overrides.end()) {
      rgba = cit->second;
    }

    if ((seg.style_flags & format::kStyleFlagHidden) != 0) {
      linetype = "Hidden";
    } else if ((seg.style_flags & format::kStyleFlagSectionCut) != 0) {
      linetype = "Section";
      lw_mm = std::max(lw_mm, 0.5);
    } else if ((seg.style_flags & format::kStyleFlagSilhouette) != 0) {
      lw_mm = std::max(lw_mm, 0.35);
    }

    double x0 = seg.x0;
    double y0 = seg.y0;
    double x1 = seg.x1;
    double y1 = seg.y1;
    if (has_vt) {
      x0 = ox + x0 * sc;
      y0 = oy + y0 * sc;
      x1 = ox + x1 * sc;
      y1 = oy + y1 * sc;
      if (overlay.view_transform.has_clip) {
        if (!clipLineRect(x0, y0, x1, y1, overlay.view_transform.clip_rect_mm)) {
          continue;
        }
      }
    }

    lines.push_back({x0, y0, x1, y1, rgba, layer_id, lw_mm, std::move(linetype)});
  }
  return lines;
}

std::string svgDashArray(const std::string& lt, double sw) {
  if (lt == "Hidden" || lt == "DASHED") {
    std::ostringstream oss;
    oss << std::fixed << std::setprecision(2) << (sw * 4.0) << "," << (sw * 2.5);
    return oss.str();
  }
  if (lt == "Center" || lt == "CENTER") {
    std::ostringstream oss;
    oss << std::fixed << std::setprecision(2) << (sw * 8.0) << "," << (sw * 2.0)
        << "," << (sw * 2.0) << "," << (sw * 2.0);
    return oss.str();
  }
  if (lt == "Phantom" || lt == "PHANTOM") {
    std::ostringstream oss;
    oss << std::fixed << std::setprecision(2) << (sw * 8.0) << "," << (sw * 2.0)
        << "," << (sw * 2.0) << "," << (sw * 2.0) << "," << (sw * 2.0) << ","
        << (sw * 2.0);
    return oss.str();
  }
  if (lt == "Section" || lt == "SECTION") {
    std::ostringstream oss;
    oss << std::fixed << std::setprecision(2) << (sw * 6.0) << "," << (sw * 2.0);
    return oss.str();
  }
  return {};
}

std::string pdfDashCommand(const std::string& lt) {
  if (lt == "Hidden" || lt == "DASHED") return "[4 2.5] 0 d\n";
  if (lt == "Center" || lt == "CENTER") return "[8 2 2 2] 0 d\n";
  if (lt == "Phantom" || lt == "PHANTOM") return "[8 2 2 2 2 2] 0 d\n";
  if (lt == "Section" || lt == "SECTION") return "[6 2] 0 d\n";
  return "[] 0 d\n";
}

ExportResult writeOutputFile(const std::filesystem::path& out_path,
                             const std::string& content,
                             const char* label) {
  ExportResult res;
  std::ofstream ofs(out_path, std::ios::binary | std::ios::trunc);
  if (!ofs.is_open()) {
    res.error_message = std::string("Failed to open ") + label + " output: " +
                        out_path.string();
    return res;
  }
  ofs.write(content.data(), static_cast<std::streamsize>(content.size()));
  ofs.flush();
  res.ok = ofs.good();
  if (!res.ok) {
    res.error_message = std::string("I/O failure writing ") + label + " output";
  }
  res.bytes_written = content.size();
  return res;
}

ExportResult exportDxfR2010(const LoadedEd2d& data,
                            const OverlayData& overlay,
                            const std::filesystem::path& out_path) {
  const auto model_lines = buildResolvedModelLines(data, overlay);

  std::unordered_map<uint32_t, std::string> layer_names;
  std::unordered_map<uint32_t, OverlayLayer> layer_defs = overlay.layers;

  auto registerLayerId = [&](uint32_t lid) {
    if (layer_defs.find(lid) == layer_defs.end()) {
      OverlayLayer def;
      def.id = lid;
      def.name = "L_" + std::to_string(lid);
      layer_defs[lid] = def;
    }
  };

  for (const auto& l : model_lines) registerLayerId(l.layer_id);
  for (const auto& l : overlay.lines) registerLayerId(l.layer_id);
  for (const auto& p : overlay.polylines) registerLayerId(p.layer_id);
  for (const auto& c : overlay.circles) registerLayerId(c.layer_id);
  for (const auto& a : overlay.arcs) registerLayerId(a.layer_id);
  for (const auto& pg : overlay.polygons) registerLayerId(pg.layer_id);
  for (const auto& t : overlay.texts) registerLayerId(t.layer_id);
  if (layer_defs.empty()) registerLayerId(0);

  std::unordered_set<std::string> used_names;
  for (const auto& [lid, def] : layer_defs) {
    std::string nm = sanitizeDxfLayerName(def.name, lid);
    if (!used_names.insert(nm).second) {
      nm = nm + "_" + std::to_string(lid);
      used_names.insert(nm);
    }
    layer_names[lid] = nm;
  }

  auto getLayerName = [&](uint32_t lid) -> const std::string& {
    return layer_names.at(lid);
  };

  std::ostringstream dxf;
  dxf.imbue(std::locale::classic());
  dxf << std::fixed << std::setprecision(4);

  // Compute extents for AutoCAD / Fusion / Inventor / LibreCAD compatibility
  double ext_min_x = 1e30, ext_min_y = 1e30, ext_max_x = -1e30, ext_max_y = -1e30;
  auto growExt = [&](double x, double y) {
    if (x < ext_min_x) ext_min_x = x;
    if (y < ext_min_y) ext_min_y = y;
    if (x > ext_max_x) ext_max_x = x;
    if (y > ext_max_y) ext_max_y = y;
  };
  for (const auto& l : model_lines) { growExt(l.x0, l.y0); growExt(l.x1, l.y1); }
  for (const auto& l : overlay.lines) { growExt(l.x0, l.y0); growExt(l.x1, l.y1); }
  for (const auto& pl : overlay.polylines) for (const auto& p : pl.points) growExt(p[0], p[1]);
  for (const auto& c : overlay.circles) { growExt(c.cx - c.radius, c.cy - c.radius); growExt(c.cx + c.radius, c.cy + c.radius); }
  for (const auto& a : overlay.arcs) { growExt(a.cx - a.radius, a.cy - a.radius); growExt(a.cx + a.radius, a.cy + a.radius); }
  for (const auto& pg : overlay.polygons) for (const auto& p : pg.points) growExt(p[0], p[1]);
  if (ext_min_x > ext_max_x) { ext_min_x = 0.0; ext_min_y = 0.0; ext_max_x = 100.0; ext_max_y = 100.0; }

  // HEADER (AC1024 = AutoCAD 2010 R2010, supports 24-bit true color 420 & lineweights 370)
  dxf << "0\nSECTION\n2\nHEADER\n";
  dxf << "9\n$ACADVER\n1\nAC1024\n";
  dxf << "9\n$INSUNITS\n70\n4\n";
  dxf << "9\n$LTSCALE\n40\n1.0\n";
  dxf << "9\n$EXTMIN\n10\n" << ext_min_x << "\n20\n" << ext_min_y << "\n30\n0.0\n";
  dxf << "9\n$EXTMAX\n10\n" << ext_max_x << "\n20\n" << ext_max_y << "\n30\n0.0\n";
  dxf << "9\n$HANDSEED\n5\nFFFF\n";
  dxf << "0\nENDSEC\n";

  // TABLES: LTYPE + LAYER
  dxf << "0\nSECTION\n2\nTABLES\n";
  dxf << "0\nTABLE\n2\nLTYPE\n100\nAcDbSymbolTable\n70\n5\n";
  dxf << "0\nLTYPE\n100\nAcDbSymbolTableRecord\n100\nAcDbLinetypeTableRecord\n2\nCONTINUOUS\n70\n0\n3\nSolid line\n72\n65\n73\n0\n40\n0.0\n";
  dxf << "0\nLTYPE\n100\nAcDbSymbolTableRecord\n100\nAcDbLinetypeTableRecord\n2\nDASHED\n70\n0\n3\nHidden __ __ __\n72\n65\n73\n2\n40\n4.5\n49\n3.0\n49\n-1.5\n";
  dxf << "0\nLTYPE\n100\nAcDbSymbolTableRecord\n100\nAcDbLinetypeTableRecord\n2\nCENTER\n70\n0\n3\nCenter ____ _ ____\n72\n65\n73\n4\n40\n10.5\n49\n6.0\n49\n-1.5\n49\n1.5\n49\n-1.5\n";
  dxf << "0\nLTYPE\n100\nAcDbSymbolTableRecord\n100\nAcDbLinetypeTableRecord\n2\nPHANTOM\n70\n0\n3\nPhantom ____ _ _ ____\n72\n65\n73\n6\n40\n13.5\n49\n6.0\n49\n-1.5\n49\n1.5\n49\n-1.5\n49\n1.5\n49\n-1.5\n";
  dxf << "0\nLTYPE\n100\nAcDbSymbolTableRecord\n100\nAcDbLinetypeTableRecord\n2\nSECTION\n70\n0\n3\nSection ___ _ ___\n72\n65\n73\n2\n40\n10.0\n49\n8.0\n49\n-2.0\n";
  dxf << "0\nENDTAB\n";

  dxf << "0\nTABLE\n2\nLAYER\n100\nAcDbSymbolTable\n70\n" << layer_defs.size() << "\n";
  for (const auto& [lid, def] : layer_defs) {
    const uint32_t col = def.has_color_override ? def.color_override_rgba : 0xFFFFFFFFu;
    dxf << "0\nLAYER\n100\nAcDbSymbolTableRecord\n100\nAcDbLayerTableRecord\n"
        << "2\n" << layer_names[lid] << "\n"
        << "70\n0\n"
        << "62\n7\n"
        << "420\n" << dxfTrueColor24(col) << "\n"
        << "6\n" << dxfLinetypeName(def.linetype) << "\n"
        << "370\n" << dxfLineweight100(def.lineweight_mm) << "\n"
        << "290\n" << (def.plottable ? 1 : 0) << "\n";
  }
  dxf << "0\nENDTAB\n0\nENDSEC\n";

  // BLOCKS section (*Model_Space & *Paper_Space required by AutoCAD/ODA)
  dxf << "0\nSECTION\n2\nBLOCKS\n";
  dxf << "0\nBLOCK\n100\nAcDbEntity\n8\n0\n100\nAcDbBlockBegin\n2\n*Model_Space\n70\n0\n10\n0.0\n20\n0.0\n30\n0.0\n3\n*Model_Space\n1\n\n";
  dxf << "0\nENDBLK\n100\nAcDbEntity\n8\n0\n100\nAcDbBlockEnd\n";
  dxf << "0\nBLOCK\n100\nAcDbEntity\n8\n0\n100\nAcDbBlockBegin\n2\n*Paper_Space\n70\n0\n10\n0.0\n20\n0.0\n30\n0.0\n3\n*Paper_Space\n1\n\n";
  dxf << "0\nENDBLK\n100\nAcDbEntity\n8\n0\n100\nAcDbBlockEnd\n";
  dxf << "0\nENDSEC\n";

  auto emitLine = [&](const OverlayLine& l) {
    dxf << "0\nLINE\n100\nAcDbEntity\n"
        << "8\n" << getLayerName(l.layer_id) << "\n"
        << "6\n" << dxfLinetypeName(l.linetype) << "\n"
        << "370\n" << dxfLineweight100(l.lineweight_mm) << "\n"
        << "420\n" << dxfTrueColor24(l.rgba) << "\n"
        << "100\nAcDbLine\n"
        << "10\n" << l.x0 << "\n20\n" << l.y0 << "\n30\n0.0\n"
        << "11\n" << l.x1 << "\n21\n" << l.y1 << "\n31\n0.0\n";
  };

  dxf << "0\nSECTION\n2\nENTITIES\n";
  for (const auto& l : model_lines) emitLine(l);
  for (const auto& l : overlay.lines) emitLine(l);

  for (const auto& pl : overlay.polylines) {
    dxf << "0\nLWPOLYLINE\n100\nAcDbEntity\n"
        << "8\n" << getLayerName(pl.layer_id) << "\n"
        << "6\n" << dxfLinetypeName(pl.linetype) << "\n"
        << "370\n" << dxfLineweight100(pl.lineweight_mm) << "\n"
        << "420\n" << dxfTrueColor24(pl.rgba) << "\n"
        << "100\nAcDbPolyline\n"
        << "90\n" << pl.points.size() << "\n"
        << "70\n" << (pl.closed ? 1 : 0) << "\n";
    for (const auto& pt : pl.points) {
      dxf << "10\n" << pt[0] << "\n20\n" << pt[1] << "\n";
    }
  }

  for (const auto& c : overlay.circles) {
    dxf << "0\nCIRCLE\n100\nAcDbEntity\n"
        << "8\n" << getLayerName(c.layer_id) << "\n"
        << "6\n" << dxfLinetypeName(c.linetype) << "\n"
        << "370\n" << dxfLineweight100(c.lineweight_mm) << "\n"
        << "420\n" << dxfTrueColor24(c.rgba) << "\n"
        << "100\nAcDbCircle\n"
        << "10\n" << c.cx << "\n20\n" << c.cy << "\n30\n0.0\n"
        << "40\n" << c.radius << "\n";
  }

  for (const auto& a : overlay.arcs) {
    dxf << "0\nARC\n100\nAcDbEntity\n"
        << "8\n" << getLayerName(a.layer_id) << "\n"
        << "6\n" << dxfLinetypeName(a.linetype) << "\n"
        << "370\n" << dxfLineweight100(a.lineweight_mm) << "\n"
        << "420\n" << dxfTrueColor24(a.rgba) << "\n"
        << "100\nAcDbCircle\n"
        << "10\n" << a.cx << "\n20\n" << a.cy << "\n30\n0.0\n"
        << "40\n" << a.radius << "\n"
        << "100\nAcDbArc\n"
        << "50\n" << a.start_deg << "\n"
        << "51\n" << a.end_deg << "\n";
  }

  for (const auto& poly : overlay.polygons) {
    if (poly.has_fill) {
      dxf << "0\nHATCH\n100\nAcDbEntity\n"
          << "8\n" << getLayerName(poly.layer_id) << "\n"
          << "420\n" << dxfTrueColor24(poly.fill_rgba) << "\n"
          << "100\nAcDbHatch\n"
          << "10\n0.0\n20\n0.0\n30\n0.0\n"
          << "210\n0.0\n220\n0.0\n230\n1.0\n"
          << "2\nSOLID\n70\n1\n71\n0\n91\n1\n92\n2\n72\n0\n73\n1\n"
          << "93\n" << poly.points.size() << "\n";
      for (const auto& pt : poly.points) {
        dxf << "10\n" << pt[0] << "\n20\n" << pt[1] << "\n";
      }
      dxf << "97\n0\n75\n0\n76\n1\n98\n1\n10\n0.0\n20\n0.0\n";
    }
    if (poly.has_stroke) {
      dxf << "0\nLWPOLYLINE\n100\nAcDbEntity\n"
          << "8\n" << getLayerName(poly.layer_id) << "\n"
          << "420\n" << dxfTrueColor24(poly.stroke_rgba) << "\n"
          << "100\nAcDbPolyline\n"
          << "90\n" << poly.points.size() << "\n70\n1\n";
      for (const auto& pt : poly.points) {
        dxf << "10\n" << pt[0] << "\n20\n" << pt[1] << "\n";
      }
    }
  }

  for (const auto& t : overlay.texts) {
    const int attach = (t.align == "center") ? 2 : (t.align == "right" ? 3 : 1);
    dxf << "0\nMTEXT\n100\nAcDbEntity\n"
        << "8\n" << getLayerName(t.layer_id) << "\n"
        << "420\n" << dxfTrueColor24(t.rgba) << "\n"
        << "100\nAcDbMText\n"
        << "10\n" << t.x << "\n20\n" << t.y << "\n30\n0.0\n"
        << "40\n" << t.height_mm << "\n"
        << "71\n" << attach << "\n"
        << "50\n" << t.rotation_deg << "\n"
        << "1\n" << dxfMtextEscape(t.text) << "\n";
  }

  dxf << "0\nENDSEC\n";
  // OBJECTS root dictionary (required for AutoCAD / DWG converters)
  dxf << "0\nSECTION\n2\nOBJECTS\n";
  dxf << "0\nDICTIONARY\n100\nAcDbDictionary\n281\n1\n3\nACAD_GROUP\n350\n100\n";
  dxf << "0\nDICTIONARY\n100\nAcDbDictionary\n281\n1\n";
  dxf << "0\nENDSEC\n0\nEOF\n";
  return writeOutputFile(out_path, dxf.str(), "DXF");
}

ExportResult exportSvg(const LoadedEd2d& data,
                       const OverlayData& overlay,
                       const std::filesystem::path& out_path) {
  const auto model_lines = buildResolvedModelLines(data, overlay);
  const bool sheet_mode = (overlay.mode == "sheet" && overlay.sheet.present);

  std::ostringstream svg;
  svg.imbue(std::locale::classic());
  svg << std::fixed << std::setprecision(3);

  double default_sw = 0.25;
  auto mapY = [&](double y) -> double {
    return sheet_mode ? (overlay.sheet.height_mm - y) : -y;
  };

  if (sheet_mode) {
    const double W = overlay.sheet.width_mm;
    const double H = overlay.sheet.height_mm;
    svg << "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"" << W
        << "mm\" height=\"" << H << "mm\" viewBox=\"0 0 " << W << " " << H
        << "\">\n";
    if (overlay.view_transform.has_clip) {
      const auto& r = overlay.view_transform.clip_rect_mm;
      const double cx = std::min(r[0], r[2]);
      const double cy_max = std::max(r[1], r[3]);
      const double cw = std::abs(r[2] - r[0]);
      const double ch = std::abs(r[3] - r[1]);
      svg << "  <defs><clipPath id=\"vp-clip\"><rect x=\"" << cx << "\" y=\""
          << (H - cy_max) << "\" width=\"" << cw << "\" height=\"" << ch
          << "\"/></clipPath></defs>\n";
    }
    svg << "  <rect x=\"0\" y=\"0\" width=\"" << W << "\" height=\"" << H
        << "\" fill=\"#ffffff\"/>\n";
  } else {
    const double min_x = data.header.bbox_2d[0];
    const double min_y = data.header.bbox_2d[1];
    const double max_x = data.header.bbox_2d[2];
    const double max_y = data.header.bbox_2d[3];
    const double width = std::max(max_x - min_x, 10.0);
    const double height = std::max(max_y - min_y, 10.0);
    default_sw = std::max(std::max(width, height) * 0.0012, 0.25);
    svg << "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"" << min_x
        << " " << -max_y << " " << width << " " << height
        << "\" width=\"100%\" height=\"100%\">\n";
    svg << "  <rect x=\"" << min_x << "\" y=\"" << -max_y << "\" width=\"" << width
        << "\" height=\"" << height << "\" fill=\"#0d1117\"/>\n";
  }

  auto rgbStr = [](uint32_t rgba) -> std::string {
    const uint32_t r = rgba & 0xFFu;
    const uint32_t g = (rgba >> 8u) & 0xFFu;
    const uint32_t b = (rgba >> 16u) & 0xFFu;
    return "rgb(" + std::to_string(r) + "," + std::to_string(g) + "," +
           std::to_string(b) + ")";
  };

  auto emitLine = [&](const OverlayLine& l) {
    const double sw = sheet_mode ? l.lineweight_mm : std::max(default_sw, l.lineweight_mm);
    svg << "    <line x1=\"" << l.x0 << "\" y1=\"" << mapY(l.y0) << "\" x2=\""
        << l.x1 << "\" y2=\"" << mapY(l.y1) << "\" stroke=\"" << rgbStr(l.rgba)
        << "\" stroke-width=\"" << sw << "\"";
    const std::string dash = svgDashArray(l.linetype, sw);
    if (!dash.empty()) {
      svg << " stroke-dasharray=\"" << dash << "\"";
    }
    svg << "/>\n";
  };

  if (sheet_mode && overlay.view_transform.has_clip) {
    svg << "  <g stroke-linecap=\"round\" fill=\"none\" clip-path=\"url(#vp-clip)\">\n";
  } else {
    svg << "  <g stroke-linecap=\"round\" fill=\"none\">\n";
  }
  for (const auto& l : model_lines) emitLine(l);
  svg << "  </g>\n";

  // Overlay polygons (fills/hatches beneath crisp overlay strokes)
  for (const auto& poly : overlay.polygons) {
    svg << "  <polygon points=\"";
    for (size_t i = 0; i < poly.points.size(); ++i) {
      if (i > 0) svg << " ";
      svg << poly.points[i][0] << "," << mapY(poly.points[i][1]);
    }
    svg << "\" fill=\"" << (poly.has_fill ? rgbStr(poly.fill_rgba) : "none")
        << "\" stroke=\"" << (poly.has_stroke ? rgbStr(poly.stroke_rgba) : "none")
        << "\" stroke-width=\"" << (sheet_mode ? 0.18 : default_sw) << "\"/>\n";
  }

  svg << "  <g stroke-linecap=\"round\" fill=\"none\">\n";
  for (const auto& l : overlay.lines) emitLine(l);

  for (const auto& pl : overlay.polylines) {
    const double sw = sheet_mode ? pl.lineweight_mm : std::max(default_sw, pl.lineweight_mm);
    svg << "    <" << (pl.closed ? "polygon" : "polyline") << " points=\"";
    for (size_t i = 0; i < pl.points.size(); ++i) {
      if (i > 0) svg << " ";
      svg << pl.points[i][0] << "," << mapY(pl.points[i][1]);
    }
    svg << "\" stroke=\"" << rgbStr(pl.rgba) << "\" stroke-width=\"" << sw << "\"";
    const std::string dash = svgDashArray(pl.linetype, sw);
    if (!dash.empty()) svg << " stroke-dasharray=\"" << dash << "\"";
    svg << "/>\n";
  }

  for (const auto& c : overlay.circles) {
    const double sw = sheet_mode ? c.lineweight_mm : std::max(default_sw, c.lineweight_mm);
    svg << "    <circle cx=\"" << c.cx << "\" cy=\"" << mapY(c.cy) << "\" r=\""
        << c.radius << "\" stroke=\"" << rgbStr(c.rgba) << "\" stroke-width=\""
        << sw << "\"";
    const std::string dash = svgDashArray(c.linetype, sw);
    if (!dash.empty()) svg << " stroke-dasharray=\"" << dash << "\"";
    svg << "/>\n";
  }

  for (const auto& a : overlay.arcs) {
    const double sw = sheet_mode ? a.lineweight_mm : std::max(default_sw, a.lineweight_mm);
    double delta = a.end_deg - a.start_deg;
    if (std::abs(delta) >= 359.99) {
      svg << "    <circle cx=\"" << a.cx << "\" cy=\"" << mapY(a.cy) << "\" r=\""
          << a.radius << "\" stroke=\"" << rgbStr(a.rgba) << "\" stroke-width=\""
          << sw << "\"/>\n";
      continue;
    }
    const double a0 = a.start_deg * kPi / 180.0;
    const double a1 = a.end_deg * kPi / 180.0;
    const double sx = a.cx + a.radius * std::cos(a0);
    const double sy = mapY(a.cy + a.radius * std::sin(a0));
    const double ex = a.cx + a.radius * std::cos(a1);
    const double ey = mapY(a.cy + a.radius * std::sin(a1));
    const int large_arc = (std::abs(delta) > 180.0) ? 1 : 0;
    const int sweep = (delta >= 0.0) ? 0 : 1;
    svg << "    <path d=\"M " << sx << " " << sy << " A " << a.radius << " "
        << a.radius << " 0 " << large_arc << " " << sweep << " " << ex << " "
        << ey << "\" stroke=\"" << rgbStr(a.rgba) << "\" stroke-width=\"" << sw
        << "\"";
    const std::string dash = svgDashArray(a.linetype, sw);
    if (!dash.empty()) svg << " stroke-dasharray=\"" << dash << "\"";
    svg << "/>\n";
  }
  svg << "  </g>\n";

  for (const auto& t : overlay.texts) {
    const std::string anchor =
        (t.align == "center") ? "middle" : (t.align == "right" ? "end" : "start");
    const double tx = t.x;
    const double ty = mapY(t.y);
    svg << "  <text x=\"" << tx << "\" y=\"" << ty << "\" fill=\""
        << rgbStr(t.rgba) << "\" font-family=\"Helvetica, Arial, sans-serif\" "
        << "font-size=\"" << t.height_mm << "\" text-anchor=\"" << anchor << "\"";
    if (std::abs(t.rotation_deg) > 1e-4) {
      svg << " transform=\"rotate(" << -t.rotation_deg << " " << tx << " " << ty << ")\"";
    }
    svg << ">" << xmlEscape(t.text) << "</text>\n";
  }

  svg << "</svg>\n";
  return writeOutputFile(out_path, svg.str(), "SVG");
}

void appendPdfArcBezier(std::ostringstream& stream,
                        double cx,
                        double cy,
                        double r,
                        double a0_rad,
                        double a1_rad) {
  const double sweep = a1_rad - a0_rad;
  const int segments = std::max(1, static_cast<int>(std::ceil(std::abs(sweep) / (kPi * 0.5))));
  const double dtheta = sweep / static_cast<double>(segments);
  const double alpha = (4.0 / 3.0) * std::tan(dtheta * 0.25);

  double cur_a = a0_rad;
  double px = cx + r * std::cos(cur_a);
  double py = cy + r * std::sin(cur_a);
  stream << px << " " << py << " m ";
  for (int i = 0; i < segments; ++i) {
    const double next_a = cur_a + dtheta;
    const double nx = cx + r * std::cos(next_a);
    const double ny = cy + r * std::sin(next_a);
    const double c1x = px - alpha * r * std::sin(cur_a);
    const double c1y = py + alpha * r * std::cos(cur_a);
    const double c2x = nx + alpha * r * std::sin(next_a);
    const double c2y = ny - alpha * r * std::cos(next_a);
    stream << c1x << " " << c1y << " " << c2x << " " << c2y << " " << nx << " "
           << ny << " c ";
    cur_a = next_a;
    px = nx;
    py = ny;
  }
  stream << "S\n";
}

ExportResult exportPdf(const LoadedEd2d& data,
                       const OverlayData& overlay,
                       const std::filesystem::path& out_path) {
  const auto model_lines = buildResolvedModelLines(data, overlay);
  const bool sheet_mode = (overlay.mode == "sheet" && overlay.sheet.present);

  const double page_w_pt = sheet_mode ? (overlay.sheet.width_mm * kMmToPt) : 841.89;
  const double page_h_pt = sheet_mode ? (overlay.sheet.height_mm * kMmToPt) : 595.28;

  double min_x = data.header.bbox_2d[0];
  double min_y = data.header.bbox_2d[1];
  double max_x = data.header.bbox_2d[2];
  double max_y = data.header.bbox_2d[3];
  if (!sheet_mode) {
    bool has_box = (max_x > min_x && max_y > min_y);
    auto grow = [&](double x, double y) {
      if (!has_box) { min_x = max_x = x; min_y = max_y = y; has_box = true; return; }
      if (x < min_x) min_x = x;
      if (y < min_y) min_y = y;
      if (x > max_x) max_x = x;
      if (y > max_y) max_y = y;
    };
    for (const auto& l : model_lines) { grow(l.x0, l.y0); grow(l.x1, l.y1); }
    for (const auto& l : overlay.lines) { grow(l.x0, l.y0); grow(l.x1, l.y1); }
    for (const auto& pl : overlay.polylines) for (const auto& p : pl.points) grow(p[0], p[1]);
    for (const auto& c : overlay.circles) { grow(c.cx - c.radius, c.cy - c.radius); grow(c.cx + c.radius, c.cy + c.radius); }
    for (const auto& a : overlay.arcs) { grow(a.cx - a.radius, a.cy - a.radius); grow(a.cx + a.radius, a.cy + a.radius); }
    for (const auto& pg : overlay.polygons) for (const auto& p : pg.points) grow(p[0], p[1]);
    for (const auto& t : overlay.texts) grow(t.x, t.y);
    if (!has_box) { min_x = 0.0; min_y = 0.0; max_x = 100.0; max_y = 100.0; }
  }
  const double span_x = std::max(max_x - min_x, 1.0);
  const double span_y = std::max(max_y - min_y, 1.0);
  constexpr double kMarginPt = 24.0;
  const double fit_scale = std::min((page_w_pt - 2.0 * kMarginPt) / span_x,
                                    (page_h_pt - 2.0 * kMarginPt) / span_y);

  auto toPtX = [&](double x) -> double {
    return sheet_mode ? (x * kMmToPt) : (kMarginPt + (x - min_x) * fit_scale);
  };
  auto toPtY = [&](double y) -> double {
    return sheet_mode ? (y * kMmToPt) : (kMarginPt + (y - min_y) * fit_scale);
  };
  auto toPtR = [&](double r) -> double {
    return sheet_mode ? (r * kMmToPt) : (r * fit_scale);
  };

  auto setStrokeColor = [&](std::ostringstream& s, uint32_t rgba) {
    uint32_t r = rgba & 0xFFu;
    uint32_t g = (rgba >> 8u) & 0xFFu;
    uint32_t b = (rgba >> 16u) & 0xFFu;
    // Ensure near-white lines remain visible on white PDF sheets
    if (sheet_mode && r > 235 && g > 235 && b > 235) {
      r = 30; g = 41; b = 59;
    }
    s << (static_cast<double>(r) / 255.0) << " "
      << (static_cast<double>(g) / 255.0) << " "
      << (static_cast<double>(b) / 255.0) << " RG ";
  };
  auto setFillColor = [&](std::ostringstream& s, uint32_t rgba) {
    uint32_t r = rgba & 0xFFu;
    uint32_t g = (rgba >> 8u) & 0xFFu;
    uint32_t b = (rgba >> 16u) & 0xFFu;
    if (sheet_mode && r > 235 && g > 235 && b > 235) {
      r = 30; g = 41; b = 59;
    }
    s << (static_cast<double>(r) / 255.0) << " "
      << (static_cast<double>(g) / 255.0) << " "
      << (static_cast<double>(b) / 255.0) << " rg ";
  };

  std::ostringstream stream;
  stream.imbue(std::locale::classic());
  stream << std::fixed << std::setprecision(3);

  // Model lines with optional clip rect in sheet mode
  if (sheet_mode && overlay.view_transform.has_clip) {
    const auto& r = overlay.view_transform.clip_rect_mm;
    const double cx = std::min(r[0], r[2]) * kMmToPt;
    const double cy = std::min(r[1], r[3]) * kMmToPt;
    const double cw = std::abs(r[2] - r[0]) * kMmToPt;
    const double ch = std::abs(r[3] - r[1]) * kMmToPt;
    stream << "q " << cx << " " << cy << " " << cw << " " << ch << " re W n\n";
  }

  for (const auto& l : model_lines) {
    const double lw_pt = std::max(0.25, l.lineweight_mm * kMmToPt);
    stream << lw_pt << " w " << pdfDashCommand(l.linetype);
    setStrokeColor(stream, l.rgba);
    stream << toPtX(l.x0) << " " << toPtY(l.y0) << " m "
           << toPtX(l.x1) << " " << toPtY(l.y1) << " l S\n";
  }

  if (sheet_mode && overlay.view_transform.has_clip) {
    stream << "Q\n";
  }

  // Polygons (fills / hatches)
  stream << "[] 0 d\n";
  for (const auto& poly : overlay.polygons) {
    if (poly.points.size() < 3) continue;
    if (poly.has_fill) setFillColor(stream, poly.fill_rgba);
    if (poly.has_stroke) {
      stream << "0.5 w ";
      setStrokeColor(stream, poly.stroke_rgba);
    }
    stream << toPtX(poly.points[0][0]) << " " << toPtY(poly.points[0][1]) << " m ";
    for (size_t i = 1; i < poly.points.size(); ++i) {
      stream << toPtX(poly.points[i][0]) << " " << toPtY(poly.points[i][1]) << " l ";
    }
    stream << "h ";
    if (poly.has_fill && poly.has_stroke) stream << "B\n";
    else if (poly.has_fill) stream << "f\n";
    else stream << "S\n";
  }

  for (const auto& l : overlay.lines) {
    const double lw_pt = std::max(0.25, l.lineweight_mm * kMmToPt);
    stream << lw_pt << " w " << pdfDashCommand(l.linetype);
    setStrokeColor(stream, l.rgba);
    stream << toPtX(l.x0) << " " << toPtY(l.y0) << " m "
           << toPtX(l.x1) << " " << toPtY(l.y1) << " l S\n";
  }

  for (const auto& pl : overlay.polylines) {
    const double lw_pt = std::max(0.25, pl.lineweight_mm * kMmToPt);
    stream << lw_pt << " w " << pdfDashCommand(pl.linetype);
    setStrokeColor(stream, pl.rgba);
    stream << toPtX(pl.points[0][0]) << " " << toPtY(pl.points[0][1]) << " m ";
    for (size_t i = 1; i < pl.points.size(); ++i) {
      stream << toPtX(pl.points[i][0]) << " " << toPtY(pl.points[i][1]) << " l ";
    }
    if (pl.closed) stream << "h ";
    stream << "S\n";
  }

  for (const auto& c : overlay.circles) {
    const double lw_pt = std::max(0.25, c.lineweight_mm * kMmToPt);
    stream << lw_pt << " w " << pdfDashCommand(c.linetype);
    setStrokeColor(stream, c.rgba);
    appendPdfArcBezier(stream, toPtX(c.cx), toPtY(c.cy), toPtR(c.radius), 0.0,
                       2.0 * kPi);
  }

  for (const auto& a : overlay.arcs) {
    const double lw_pt = std::max(0.25, a.lineweight_mm * kMmToPt);
    stream << lw_pt << " w " << pdfDashCommand(a.linetype);
    setStrokeColor(stream, a.rgba);
    appendPdfArcBezier(stream, toPtX(a.cx), toPtY(a.cy), toPtR(a.radius),
                       a.start_deg * kPi / 180.0, a.end_deg * kPi / 180.0);
  }

  for (const auto& t : overlay.texts) {
    const double h_pt = std::max(2.0, sheet_mode ? (t.height_mm * kMmToPt) : (t.height_mm * fit_scale));
    const double rot = t.rotation_deg * kPi / 180.0;
    const double c = std::cos(rot);
    const double s = std::sin(rot);
    double x_pt = toPtX(t.x);
    double y_pt = toPtY(t.y);
    const double est_w = static_cast<double>(t.text.size()) * h_pt * 0.52;
    if (t.align == "center") {
      x_pt -= 0.5 * est_w * c;
      y_pt -= 0.5 * est_w * s;
    } else if (t.align == "right") {
      x_pt -= est_w * c;
      y_pt -= est_w * s;
    }
    stream << "BT /F1 " << h_pt << " Tf ";
    setFillColor(stream, t.rgba);
    stream << c << " " << s << " " << -s << " " << c << " " << x_pt << " "
           << y_pt << " Tm (" << pdfEscapeText(t.text) << ") Tj ET\n";
  }

  const std::string content_stream = stream.str();

  std::ostringstream pdf;
  pdf.imbue(std::locale::classic());
  std::vector<size_t> offsets;
  pdf << "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  offsets.push_back(pdf.str().size());
  pdf << "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n";
  offsets.push_back(pdf.str().size());
  pdf << "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n";
  offsets.push_back(pdf.str().size());
  pdf << std::fixed << std::setprecision(2)
      << "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 " << page_w_pt
      << " " << page_h_pt
      << "] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >> endobj\n";
  offsets.push_back(pdf.str().size());
  pdf << "4 0 obj << /Length " << content_stream.size() << " >> stream\n"
      << content_stream << "endstream endobj\n";
  offsets.push_back(pdf.str().size());
  pdf << "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >> endobj\n";

  const size_t xref_offset = pdf.str().size();
  pdf << "xref\n0 " << (offsets.size() + 1) << "\n";
  pdf << "0000000000 65535 f \n";
  for (size_t off : offsets) {
    pdf << std::setw(10) << std::setfill('0') << off << " 00000 n \n";
  }
  pdf << "trailer << /Size " << (offsets.size() + 1)
      << " /Root 1 0 R >>\nstartxref\n"
      << xref_offset << "\n%%EOF\n";

  return writeOutputFile(out_path, pdf.str(), "PDF");
}

}  // namespace

ExportResult exportEd2dToVector(const std::filesystem::path& ed2d_path,
                                VectorFormat format,
                                const std::filesystem::path& output_path,
                                std::string_view overlay_json) {
  LoadedEd2d loaded;
  if (!ed2d_path.empty() && std::filesystem::exists(ed2d_path)) {
    loaded = readEd2d(ed2d_path);
    if (!loaded.ok) {
      ExportResult err;
      err.error_message = loaded.error;
      return err;
    }
  } else if (!overlay_json.empty()) {
    // Allow exporting overlay-only sheets/sketches/annotations without an ED2D model buffer
    loaded.ok = true;
  } else {
    ExportResult err;
    err.error_message = "No projected model buffer or drawing overlay available to export";
    return err;
  }

  OverlayData overlay;
  std::string parse_err;
  if (!parseOverlayJson(overlay_json, overlay, parse_err)) {
    ExportResult err;
    err.error_message = parse_err;
    return err;
  }

  std::error_code ec;
  if (output_path.has_parent_path()) {
    std::filesystem::create_directories(output_path.parent_path(), ec);
  }

  switch (format) {
    case VectorFormat::Dxf:
      return exportDxfR2010(loaded, overlay, output_path);
    case VectorFormat::Svg:
      return exportSvg(loaded, overlay, output_path);
    case VectorFormat::Pdf:
      return exportPdf(loaded, overlay, output_path);
  }
  ExportResult unknown;
  unknown.error_message = "Unsupported vector export format";
  return unknown;
}

}  // namespace drawtool
