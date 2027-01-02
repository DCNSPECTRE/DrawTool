#pragma once

#include <cstdint>
#include <memory>
#include <string>
#include <utility>
#include <vector>

namespace drawtool::pdf_fonts {

struct EmbeddedFontMetrics {
  std::string ps_name;
  uint16_t units_per_em = 1000;
  int16_t bbox[4] = {0, -200, 1000, 800};  // xMin, yMin, xMax, yMax in FUnits
  int16_t ascent = 800;
  int16_t descent = -200;
  int16_t cap_height = 700;
  double italic_angle = 0.0;
  bool is_bold = false;
  bool is_italic = false;
  bool is_fixed_pitch = false;

  double cap_height_em() const;
  int toPdf1000(int v) const;
};

struct ResolvedPdfFont {
  int slot = -1;  // Index into session's loaded fonts; -1 = Standard-14 fallback
  std::string pdf_key;
  bool synthetic_bold = false;
  bool synthetic_italic = false;
  double cap_height_em = 0.70;
};

struct BuiltPdfFontObjects {
  std::string pdf_key;
  std::string subset_base_font;  // e.g. "DRWAAA+LiberationSans"
  EmbeddedFontMetrics metrics;
  std::vector<uint8_t> subset_ttf_raw;
  std::vector<std::pair<uint16_t, int>> gid_widths_1000;  // sorted (gid, width_1000) incl. GID 0
  std::vector<std::pair<uint16_t, uint32_t>> gid_to_unicode;  // sorted (gid, cp)
};

class PdfFontSession {
 public:
  PdfFontSession();
  ~PdfFontSession();

  PdfFontSession(const PdfFontSession&) = delete;
  PdfFontSession& operator=(const PdfFontSession&) = delete;
  PdfFontSession(PdfFontSession&&) noexcept;
  PdfFontSession& operator=(PdfFontSession&&) noexcept;

  ResolvedPdfFont resolve(const std::string& css_font_family,
                          bool want_bold,
                          bool want_italic);

  uint16_t lookupGid(int slot, uint32_t codepoint) const;
  double glyphWidthEm(int slot, uint16_t gid) const;
  void markGlyphUsed(int slot, uint16_t gid, uint32_t codepoint);

  std::vector<BuiltPdfFontObjects> buildUsedFonts() const;

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace drawtool::pdf_fonts
