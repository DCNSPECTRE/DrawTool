#include "pdf_font_embedder.hpp"

#include <algorithm>
#include <array>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <map>
#include <mutex>
#include <set>
#include <string>
#include <unordered_map>
#include <vector>

#ifdef __APPLE__
#include <CoreFoundation/CoreFoundation.h>
#include <CoreText/CoreText.h>
#elif defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#endif

namespace drawtool::pdf_fonts {

double EmbeddedFontMetrics::cap_height_em() const {
  const double upm = units_per_em > 0 ? static_cast<double>(units_per_em) : 1000.0;
  return std::clamp(static_cast<double>(cap_height) / upm, 0.50, 0.85);
}

int EmbeddedFontMetrics::toPdf1000(int v) const {
  const double upm = units_per_em > 0 ? static_cast<double>(units_per_em) : 1000.0;
  return static_cast<int>(std::lround(static_cast<double>(v) * 1000.0 / upm));
}

namespace {

constexpr size_t kMaxFontFileBytes = 32u * 1024u * 1024u;
constexpr size_t kLinuxScanMaxFontFileBytes = 16u * 1024u * 1024u;

uint16_t readU16(const uint8_t* p, size_t len, size_t off) {
  if (off + 2u > len) return 0u;
  return static_cast<uint16_t>((static_cast<uint16_t>(p[off]) << 8u) |
                               static_cast<uint16_t>(p[off + 1u]));
}

int16_t readS16(const uint8_t* p, size_t len, size_t off) {
  return static_cast<int16_t>(readU16(p, len, off));
}

uint32_t readU32(const uint8_t* p, size_t len, size_t off) {
  if (off + 4u > len) return 0u;
  return (static_cast<uint32_t>(p[off]) << 24u) |
         (static_cast<uint32_t>(p[off + 1u]) << 16u) |
         (static_cast<uint32_t>(p[off + 2u]) << 8u) |
         static_cast<uint32_t>(p[off + 3u]);
}

int32_t readS32(const uint8_t* p, size_t len, size_t off) {
  return static_cast<int32_t>(readU32(p, len, off));
}

void writeU16(std::vector<uint8_t>& out, size_t off, uint16_t v) {
  if (off + 2u > out.size()) return;
  out[off] = static_cast<uint8_t>((v >> 8u) & 0xFFu);
  out[off + 1u] = static_cast<uint8_t>(v & 0xFFu);
}

void writeU32(std::vector<uint8_t>& out, size_t off, uint32_t v) {
  if (off + 4u > out.size()) return;
  out[off] = static_cast<uint8_t>((v >> 24u) & 0xFFu);
  out[off + 1u] = static_cast<uint8_t>((v >> 16u) & 0xFFu);
  out[off + 2u] = static_cast<uint8_t>((v >> 8u) & 0xFFu);
  out[off + 3u] = static_cast<uint8_t>(v & 0xFFu);
}

uint32_t makeTag(const char s[5]) {
  return (static_cast<uint32_t>(static_cast<unsigned char>(s[0])) << 24u) |
         (static_cast<uint32_t>(static_cast<unsigned char>(s[1])) << 16u) |
         (static_cast<uint32_t>(static_cast<unsigned char>(s[2])) << 8u) |
         static_cast<uint32_t>(static_cast<unsigned char>(s[3]));
}

std::string toLowerTrim(std::string s) {
  while (!s.empty() && (std::isspace(static_cast<unsigned char>(s.front())) ||
                        s.front() == '"' || s.front() == '\'')) {
    s.erase(s.begin());
  }
  while (!s.empty() && (std::isspace(static_cast<unsigned char>(s.back())) ||
                        s.back() == '"' || s.back() == '\'')) {
    s.pop_back();
  }
  std::transform(s.begin(), s.end(), s.begin(),
                 [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
  return s;
}

std::string trimQuotes(std::string s) {
  while (!s.empty() && (std::isspace(static_cast<unsigned char>(s.front())) ||
                        s.front() == '"' || s.front() == '\'')) {
    s.erase(s.begin());
  }
  while (!s.empty() && (std::isspace(static_cast<unsigned char>(s.back())) ||
                        s.back() == '"' || s.back() == '\'')) {
    s.pop_back();
  }
  return s;
}

std::string sanitizePsName(const std::string& raw) {
  std::string out;
  out.reserve(raw.size());
  for (unsigned char c : raw) {
    if (std::isalnum(c) || c == '_' || c == '-') {
      out.push_back(static_cast<char>(c));
    }
  }
  return out.empty() ? "DrawToolFont" : out;
}

uint32_t computeChecksum(const uint8_t* data, size_t len) {
  uint32_t sum = 0u;
  const size_t n_words = len / 4u;
  for (size_t i = 0; i < n_words; ++i) {
    sum += readU32(data, len, i * 4u);
  }
  const size_t rem = len % 4u;
  if (rem > 0u) {
    uint8_t tail[4] = {0, 0, 0, 0};
    std::memcpy(tail, data + n_words * 4u, rem);
    sum += readU32(tail, 4u, 0u);
  }
  return sum;
}

struct TableSlice {
  uint32_t offset = 0;
  uint32_t length = 0;
};

using TableMap = std::map<uint32_t, TableSlice>;

bool parseSfntTableDirectory(const std::vector<uint8_t>& buf,
                             size_t dir_offset,
                             TableMap& out_tables) {
  out_tables.clear();
  if (dir_offset + 12u > buf.size()) return false;
  const uint32_t sfnt = readU32(buf.data(), buf.size(), dir_offset);
  if (sfnt != 0x00010000u && sfnt != 0x74727565u) {
    // Reject CFF 'OTTO' and unrecognized formats
    return false;
  }
  const uint16_t num_tables = readU16(buf.data(), buf.size(), dir_offset + 4u);
  if (num_tables == 0u || num_tables > 512u) return false;
  if (dir_offset + 12u + static_cast<size_t>(num_tables) * 16u > buf.size()) {
    return false;
  }
  for (uint16_t i = 0; i < num_tables; ++i) {
    const size_t rec = dir_offset + 12u + static_cast<size_t>(i) * 16u;
    const uint32_t tag = readU32(buf.data(), buf.size(), rec);
    const uint32_t off = readU32(buf.data(), buf.size(), rec + 8u);
    const uint32_t len = readU32(buf.data(), buf.size(), rec + 12u);
    if (static_cast<uint64_t>(off) + static_cast<uint64_t>(len) > buf.size()) {
      continue;
    }
    out_tables[tag] = {off, len};
  }
  return true;
}

bool hasRequiredTrueTypeTables(const TableMap& tables) {
  static constexpr const char* kReq[] = {
      "head", "hhea", "maxp", "hmtx", "loca", "glyf", "cmap",
  };
  for (const char* t : kReq) {
    if (tables.find(makeTag(t)) == tables.end()) return false;
  }
  return true;
}

std::string decodeNameRecord(const uint8_t* name_tbl,
                             size_t tbl_len,
                             uint16_t platform_id,
                             size_t str_off,
                             uint16_t str_len) {
  if (str_off + str_len > tbl_len) return {};
  std::string out;
  if (platform_id == 3u || platform_id == 0u) {
    // UTF-16BE
    out.reserve(str_len / 2u);
    for (size_t i = 0; i + 1u < str_len; i += 2u) {
      const uint16_t ch = readU16(name_tbl, tbl_len, str_off + i);
      if (ch >= 0x20u && ch <= 0x7Eu) {
        out.push_back(static_cast<char>(ch));
      }
    }
  } else if (platform_id == 1u) {
    // Mac Roman ASCII subset
    out.reserve(str_len);
    for (size_t i = 0; i < str_len; ++i) {
      const uint8_t ch = name_tbl[str_off + i];
      if (ch >= 0x20u && ch <= 0x7Eu) {
        out.push_back(static_cast<char>(ch));
      }
    }
  }
  return trimQuotes(out);
}

struct ParsedFaceNamesAndStyle {
  std::vector<std::string> families;  // lowercased nameID 1 and 16
  std::string ps_name;
  bool is_bold = false;
  bool is_italic = false;
  uint16_t weight_class = 400u;
};

ParsedFaceNamesAndStyle readFaceNamesAndStyle(const std::vector<uint8_t>& buf,
                                              const TableMap& tables) {
  ParsedFaceNamesAndStyle info;
  uint16_t mac_style = 0u;
  auto head_it = tables.find(makeTag("head"));
  if (head_it != tables.end() && head_it->second.length >= 54u) {
    mac_style = readU16(buf.data(), buf.size(), head_it->second.offset + 44u);
  }
  uint16_t weight_class = 400u;
  uint16_t fs_selection = 0u;
  auto os2_it = tables.find(makeTag("OS/2"));
  const bool has_os2 = (os2_it != tables.end() && os2_it->second.length >= 64u);
  if (has_os2) {
    weight_class = readU16(buf.data(), buf.size(), os2_it->second.offset + 4u);
    fs_selection = readU16(buf.data(), buf.size(), os2_it->second.offset + 62u);
  }
  double italic_angle = 0.0;
  auto post_it = tables.find(makeTag("post"));
  if (post_it != tables.end() && post_it->second.length >= 16u) {
    italic_angle = static_cast<double>(readS32(buf.data(), buf.size(), post_it->second.offset + 4u)) / 65536.0;
  }

  info.is_bold = ((mac_style & 1u) != 0u) || (weight_class >= 600u) || ((fs_selection & 0x20u) != 0u);
  info.is_italic = ((mac_style & 2u) != 0u) || ((fs_selection & 0x01u) != 0u) || (std::abs(italic_angle) > 1.0);
  info.weight_class = (has_os2 && weight_class > 0u) ? weight_class : (info.is_bold ? 700u : 400u);

  auto name_it = tables.find(makeTag("name"));
  if (name_it != tables.end() && name_it->second.length >= 6u) {
    const uint8_t* nt = buf.data() + name_it->second.offset;
    const size_t nlen = name_it->second.length;
    const uint16_t count = readU16(nt, nlen, 2u);
    const uint16_t storage_off = readU16(nt, nlen, 4u);
    bool got_ps_win = false;
    std::string subfam;
    for (uint16_t i = 0; i < count; ++i) {
      const size_t rec = 6u + static_cast<size_t>(i) * 12u;
      if (rec + 12u > nlen) break;
      const uint16_t platform = readU16(nt, nlen, rec);
      const uint16_t lang = readU16(nt, nlen, rec + 4u);
      const uint16_t name_id = readU16(nt, nlen, rec + 6u);
      const uint16_t str_len = readU16(nt, nlen, rec + 8u);
      const uint16_t str_off = readU16(nt, nlen, rec + 10u);
      if (name_id != 1u && name_id != 2u && name_id != 6u && name_id != 16u && name_id != 17u) {
        continue;
      }
      if (platform != 3u && platform != 1u && platform != 0u) continue;
      // Prefer English when platform == 3 (still accept if empty)
      const bool is_en = (platform == 3u && lang == 0x0409u) || (platform == 1u && lang == 0u);
      std::string decoded = decodeNameRecord(nt, nlen, platform,
                                             static_cast<size_t>(storage_off) + str_off,
                                             str_len);
      if (decoded.empty()) continue;
      if (name_id == 1u || name_id == 16u) {
        const std::string low = toLowerTrim(decoded);
        if (!low.empty() && std::find(info.families.begin(), info.families.end(), low) == info.families.end()) {
          info.families.push_back(low);
        }
      } else if (name_id == 6u) {
        if ((platform == 3u && is_en) || (!got_ps_win && info.ps_name.empty()) ||
            (platform == 3u && !got_ps_win)) {
          info.ps_name = decoded;
          if (platform == 3u) got_ps_win = true;
        }
      } else if ((name_id == 2u || name_id == 17u) && (is_en || subfam.empty())) {
        subfam = toLowerTrim(decoded);
      }
    }
    if (!subfam.empty()) {
      if (subfam.find("bold") != std::string::npos || subfam.find("black") != std::string::npos ||
          subfam.find("heavy") != std::string::npos || subfam.find("semibold") != std::string::npos ||
          subfam.find("demibold") != std::string::npos) {
        info.is_bold = true;
      }
      if (subfam.find("italic") != std::string::npos || subfam.find("oblique") != std::string::npos) {
        info.is_italic = true;
      }
    }
  }
  return info;
}

std::vector<uint8_t> assembleStandaloneTtf(
    const std::vector<std::pair<uint32_t, std::vector<uint8_t>>>& raw_tables) {
  if (raw_tables.empty()) return {};
  std::vector<std::pair<uint32_t, std::vector<uint8_t>>> sorted = raw_tables;
  std::sort(sorted.begin(), sorted.end(),
            [](const auto& a, const auto& b) { return a.first < b.first; });

  // Zero head.checkSumAdjustment before computing checksums
  const uint32_t head_tag = makeTag("head");
  for (auto& kv : sorted) {
    if (kv.first == head_tag && kv.second.size() >= 12u) {
      writeU32(kv.second, 8u, 0u);
    }
  }

  const uint16_t num_tables = static_cast<uint16_t>(sorted.size());
  uint16_t max_pow2 = 1u;
  uint16_t entry_sel = 0u;
  while ((max_pow2 << 1u) <= num_tables) {
    max_pow2 = static_cast<uint16_t>(max_pow2 << 1u);
    ++entry_sel;
  }
  const uint16_t search_range = static_cast<uint16_t>(max_pow2 * 16u);
  const uint16_t range_shift = static_cast<uint16_t>(num_tables * 16u - search_range);

  const size_t dir_size = 12u + static_cast<size_t>(num_tables) * 16u;
  size_t total_size = dir_size;
  for (const auto& kv : sorted) {
    const size_t padded = (kv.second.size() + 3u) & ~size_t(3u);
    total_size += padded;
  }

  std::vector<uint8_t> out(total_size, 0u);
  writeU32(out, 0u, 0x00010000u);
  writeU16(out, 4u, num_tables);
  writeU16(out, 6u, search_range);
  writeU16(out, 8u, entry_sel);
  writeU16(out, 10u, range_shift);

  size_t cursor = dir_size;
  size_t head_data_off = 0u;
  bool has_head = false;
  for (size_t i = 0; i < sorted.size(); ++i) {
    const uint32_t tag = sorted[i].first;
    const auto& data = sorted[i].second;
    const uint32_t csum = computeChecksum(data.data(), data.size());
    const size_t rec = 12u + i * 16u;
    writeU32(out, rec, tag);
    writeU32(out, rec + 4u, csum);
    writeU32(out, rec + 8u, static_cast<uint32_t>(cursor));
    writeU32(out, rec + 12u, static_cast<uint32_t>(data.size()));
    if (!data.empty()) {
      std::memcpy(out.data() + cursor, data.data(), data.size());
    }
    if (tag == head_tag && data.size() >= 12u) {
      head_data_off = cursor;
      has_head = true;
    }
    cursor += (data.size() + 3u) & ~size_t(3u);
  }

  if (has_head) {
    const uint32_t whole_sum = computeChecksum(out.data(), out.size());
    writeU32(out, head_data_off + 8u, 0xB1B0AFBAu - whole_sum);
  }
  return out;
}

std::vector<uint8_t> extractTtfFromBuffer(const std::vector<uint8_t>& buf,
                                          const std::string& desired_ps_name,
                                          const std::string& desired_family,
                                          bool want_bold,
                                          bool want_italic,
                                          int forced_face_index = -1) {
  if (buf.size() < 12u) return {};
  const uint32_t magic = readU32(buf.data(), buf.size(), 0u);
  if (magic == 0x00010000u || magic == 0x74727565u) {
    TableMap tables;
    if (!parseSfntTableDirectory(buf, 0u, tables) || !hasRequiredTrueTypeTables(tables)) {
      return {};
    }
    return buf;
  }
  if (magic != 0x74746366u) {
    // Reject CFF ('OTTO') or malformed files
    return {};
  }
  const uint32_t num_fonts = readU32(buf.data(), buf.size(), 8u);
  if (num_fonts == 0u || num_fonts > 64u) return {};
  if (12u + static_cast<size_t>(num_fonts) * 4u > buf.size()) return {};

  const std::string ps_low = toLowerTrim(desired_ps_name);
  const std::string fam_low = toLowerTrim(desired_family);

  int best_idx = -1;
  int best_score = -1000;
  TableMap best_tables;

  for (uint32_t fi = 0; fi < num_fonts; ++fi) {
    if (forced_face_index >= 0 && static_cast<int>(fi) != forced_face_index) continue;
    const uint32_t dir_off = readU32(buf.data(), buf.size(), 12u + static_cast<size_t>(fi) * 4u);
    TableMap tables;
    if (!parseSfntTableDirectory(buf, dir_off, tables) || !hasRequiredTrueTypeTables(tables)) {
      continue;
    }
    if (forced_face_index >= 0) {
      best_idx = static_cast<int>(fi);
      best_tables = std::move(tables);
      break;
    }
    const auto info = readFaceNamesAndStyle(buf, tables);
    int score = 0;
    if (!ps_low.empty() && toLowerTrim(info.ps_name) == ps_low) {
      score += 100;
    }
    if (!fam_low.empty() &&
        std::find(info.families.begin(), info.families.end(), fam_low) != info.families.end()) {
      score += 20;
    }
    if (info.is_bold == want_bold) score += 4;
    if (info.is_italic == want_italic) score += 4;
    if (score > best_score) {
      best_score = score;
      best_idx = static_cast<int>(fi);
      best_tables = std::move(tables);
    }
  }
  if (best_idx < 0 || best_tables.empty()) return {};

  std::vector<std::pair<uint32_t, std::vector<uint8_t>>> extracted;
  extracted.reserve(best_tables.size());
  for (const auto& kv : best_tables) {
    const auto& sl = kv.second;
    std::vector<uint8_t> data(buf.begin() + static_cast<ptrdiff_t>(sl.offset),
                              buf.begin() + static_cast<ptrdiff_t>(sl.offset + sl.length));
    extracted.emplace_back(kv.first, std::move(data));
  }
  return assembleStandaloneTtf(extracted);
}

std::vector<uint8_t> readFileBytes(const std::filesystem::path& path,
                                   size_t max_bytes = kMaxFontFileBytes) {
  std::error_code ec;
  const auto sz = std::filesystem::file_size(path, ec);
  if (ec || sz < 12u || sz > max_bytes) return {};
  std::ifstream ifs(path, std::ios::binary);
  if (!ifs.is_open()) return {};
  std::vector<uint8_t> buf(static_cast<size_t>(sz));
  if (!ifs.read(reinterpret_cast<char*>(buf.data()), static_cast<std::streamsize>(sz))) {
    return {};
  }
  return buf;
}

struct LoadedTrueTypeFont {
  std::string cache_key;
  std::string pdf_key;
  std::vector<uint8_t> ttf;
  TableMap tables;
  EmbeddedFontMetrics metrics;
  uint16_t num_glyphs = 0;
  uint16_t index_to_loc_format = 1;
  uint32_t cmap_fmt12_off = 0;
  uint32_t cmap_fmt12_len = 0;
  uint32_t cmap_fmt4_off = 0;
  uint32_t cmap_fmt4_len = 0;
  std::vector<uint16_t> advance_widths;
  std::map<uint16_t, uint32_t> used_gid_to_cp;
  std::set<uint16_t> used_gids;
};

bool parseLoadedFont(LoadedTrueTypeFont& f) {
  if (!parseSfntTableDirectory(f.ttf, 0u, f.tables) || !hasRequiredTrueTypeTables(f.tables)) {
    return false;
  }

  const uint8_t* raw = f.ttf.data();
  const size_t raw_len = f.ttf.size();

  const auto& head = f.tables.at(makeTag("head"));
  if (head.length < 54u) return false;
  f.metrics.units_per_em = readU16(raw, raw_len, head.offset + 18u);
  if (f.metrics.units_per_em == 0u) return false;
  f.metrics.bbox[0] = readS16(raw, raw_len, head.offset + 36u);
  f.metrics.bbox[1] = readS16(raw, raw_len, head.offset + 38u);
  f.metrics.bbox[2] = readS16(raw, raw_len, head.offset + 40u);
  f.metrics.bbox[3] = readS16(raw, raw_len, head.offset + 42u);
  const uint16_t mac_style = readU16(raw, raw_len, head.offset + 44u);
  f.index_to_loc_format = readU16(raw, raw_len, head.offset + 50u);

  const auto& hhea = f.tables.at(makeTag("hhea"));
  if (hhea.length < 36u) return false;
  f.metrics.ascent = readS16(raw, raw_len, hhea.offset + 4u);
  f.metrics.descent = readS16(raw, raw_len, hhea.offset + 6u);
  const uint16_t num_hmetrics = readU16(raw, raw_len, hhea.offset + 34u);

  const auto& maxp = f.tables.at(makeTag("maxp"));
  if (maxp.length < 6u) return false;
  f.num_glyphs = readU16(raw, raw_len, maxp.offset + 4u);
  if (f.num_glyphs == 0u) return false;

  const auto& hmtx = f.tables.at(makeTag("hmtx"));
  if (num_hmetrics == 0u || static_cast<size_t>(num_hmetrics) * 4u > hmtx.length) {
    return false;
  }
  f.advance_widths.resize(f.num_glyphs, 0u);
  uint16_t last_adv = 0u;
  for (uint16_t g = 0; g < num_hmetrics && g < f.num_glyphs; ++g) {
    last_adv = readU16(raw, raw_len, hmtx.offset + static_cast<size_t>(g) * 4u);
    f.advance_widths[g] = last_adv;
  }
  for (uint16_t g = num_hmetrics; g < f.num_glyphs; ++g) {
    f.advance_widths[g] = last_adv;
  }

  // Optional OS/2 table
  f.metrics.cap_height = static_cast<int16_t>(std::lround(static_cast<double>(f.metrics.units_per_em) * 0.70));
  uint16_t weight_class = 400u;
  uint16_t fs_selection = 0u;
  auto os2_it = f.tables.find(makeTag("OS/2"));
  if (os2_it != f.tables.end() && os2_it->second.length >= 64u) {
    const auto& os2 = os2_it->second;
    const uint16_t os2_ver = readU16(raw, raw_len, os2.offset);
    weight_class = readU16(raw, raw_len, os2.offset + 4u);
    fs_selection = readU16(raw, raw_len, os2.offset + 62u);
    if (os2_ver >= 2u && os2.length >= 90u) {
      const int16_t sc = readS16(raw, raw_len, os2.offset + 88u);
      if (sc > 0) f.metrics.cap_height = sc;
    }
  }

  // Optional post table
  auto post_it = f.tables.find(makeTag("post"));
  if (post_it != f.tables.end() && post_it->second.length >= 16u) {
    const auto& post = post_it->second;
    f.metrics.italic_angle =
        static_cast<double>(readS32(raw, raw_len, post.offset + 4u)) / 65536.0;
    f.metrics.is_fixed_pitch = readU32(raw, raw_len, post.offset + 12u) != 0u;
  }

  const auto names = readFaceNamesAndStyle(f.ttf, f.tables);
  f.metrics.ps_name = sanitizePsName(names.ps_name);
  f.metrics.is_bold = ((mac_style & 1u) != 0u) || (weight_class >= 600u) ||
                      ((fs_selection & 0x20u) != 0u) || names.is_bold;
  f.metrics.is_italic = ((mac_style & 2u) != 0u) || ((fs_selection & 0x01u) != 0u) ||
                        (std::abs(f.metrics.italic_angle) > 1.0) || names.is_italic;

  // Locate preferred cmap subtables (Format 12 > Format 4)
  const auto& cmap = f.tables.at(makeTag("cmap"));
  if (cmap.length < 4u) return false;
  const uint16_t num_enc = readU16(raw, raw_len, cmap.offset + 2u);
  int best_f12_prio = -1;
  int best_f4_prio = -1;
  for (uint16_t i = 0; i < num_enc; ++i) {
    const size_t rec = cmap.offset + 4u + static_cast<size_t>(i) * 8u;
    if (rec + 8u > cmap.offset + cmap.length) break;
    const uint16_t plat = readU16(raw, raw_len, rec);
    const uint16_t enc = readU16(raw, raw_len, rec + 2u);
    const uint32_t sub_rel = readU32(raw, raw_len, rec + 4u);
    if (sub_rel + 4u > cmap.length) continue;
    const uint32_t sub_off = cmap.offset + sub_rel;
    const uint16_t fmt = readU16(raw, raw_len, sub_off);
    if (fmt == 12u && sub_rel + 16u <= cmap.length) {
      int prio = -1;
      if (plat == 3u && enc == 10u) prio = 2;
      else if (plat == 0u && enc == 4u) prio = 1;
      if (prio > best_f12_prio) {
        best_f12_prio = prio;
        f.cmap_fmt12_off = sub_off;
        f.cmap_fmt12_len = cmap.length - sub_rel;
      }
    } else if (fmt == 4u && sub_rel + 14u <= cmap.length) {
      int prio = -1;
      if (plat == 3u && enc == 1u) prio = 3;
      else if (plat == 0u && enc == 3u) prio = 2;
      else if (plat == 0u && enc <= 2u) prio = 1;
      if (prio > best_f4_prio) {
        best_f4_prio = prio;
        f.cmap_fmt4_off = sub_off;
        f.cmap_fmt4_len = cmap.length - sub_rel;
      }
    }
  }
  return f.cmap_fmt12_len > 0u || f.cmap_fmt4_len > 0u;
}

uint16_t mapCodepointToGid(const LoadedTrueTypeFont& f, uint32_t cp) {
  const uint8_t* raw = f.ttf.data();
  const size_t raw_len = f.ttf.size();

  if (f.cmap_fmt12_len >= 16u) {
    const uint8_t* sub = raw + f.cmap_fmt12_off;
    const size_t slen = f.cmap_fmt12_len;
    const uint32_t n_groups = readU32(sub, slen, 12u);
    size_t lo = 0u;
    size_t hi = n_groups;
    if (16u + static_cast<size_t>(n_groups) * 12u <= slen) {
      while (lo < hi) {
        const size_t mid = lo + (hi - lo) / 2u;
        const size_t goff = 16u + mid * 12u;
        const uint32_t sc = readU32(sub, slen, goff);
        const uint32_t ec = readU32(sub, slen, goff + 4u);
        if (cp < sc) {
          hi = mid;
        } else if (cp > ec) {
          lo = mid + 1u;
        } else {
          const uint32_t start_gid = readU32(sub, slen, goff + 8u);
          const uint32_t gid = start_gid + (cp - sc);
          return gid < f.num_glyphs ? static_cast<uint16_t>(gid) : 0u;
        }
      }
      return 0u;
    }
  }

  if (f.cmap_fmt4_len >= 14u && cp <= 0xFFFFu) {
    const uint8_t* sub = raw + f.cmap_fmt4_off;
    const size_t slen = f.cmap_fmt4_len;
    const uint16_t seg_count_x2 = readU16(sub, slen, 6u);
    const size_t seg_count = seg_count_x2 / 2u;
    const size_t end_base = 14u;
    const size_t start_base = end_base + seg_count_x2 + 2u;
    const size_t delta_base = start_base + seg_count_x2;
    const size_t range_base = delta_base + seg_count_x2;
    if (range_base + seg_count_x2 <= slen) {
      for (size_t i = 0; i < seg_count; ++i) {
        const uint16_t end_c = readU16(sub, slen, end_base + i * 2u);
        if (cp > end_c) continue;
        const uint16_t start_c = readU16(sub, slen, start_base + i * 2u);
        if (cp < start_c) return 0u;
        const int16_t id_delta = readS16(sub, slen, delta_base + i * 2u);
        const uint16_t id_range_off = readU16(sub, slen, range_base + i * 2u);
        uint16_t gid = 0u;
        if (id_range_off == 0u) {
          gid = static_cast<uint16_t>((static_cast<int32_t>(cp) + id_delta) & 0xFFFF);
        } else {
          const size_t slot_off =
              (range_base + i * 2u) + id_range_off + 2u * (cp - start_c);
          if (slot_off + 2u > slen) return 0u;
          const uint16_t g = readU16(sub, slen, slot_off);
          if (g != 0u) {
            gid = static_cast<uint16_t>((static_cast<int32_t>(g) + id_delta) & 0xFFFF);
          }
        }
        return gid < f.num_glyphs ? gid : 0u;
      }
    }
  }
  return 0u;
}

std::vector<uint8_t> subsetTrueTypeFont(const LoadedTrueTypeFont& f,
                                        const std::set<uint16_t>& initial_gids) {
  const uint8_t* raw = f.ttf.data();
  const size_t raw_len = f.ttf.size();
  const auto& loca_sl = f.tables.at(makeTag("loca"));
  const auto& glyf_sl = f.tables.at(makeTag("glyf"));

  const bool is_long = (f.index_to_loc_format != 0u);
  const size_t need_loca = (static_cast<size_t>(f.num_glyphs) + 1u) * (is_long ? 4u : 2u);
  if (loca_sl.length < need_loca) return {};

  auto getGlyphOffset = [&](uint16_t gid) -> uint32_t {
    if (is_long) {
      return readU32(raw, raw_len, loca_sl.offset + static_cast<size_t>(gid) * 4u);
    }
    return static_cast<uint32_t>(
               readU16(raw, raw_len, loca_sl.offset + static_cast<size_t>(gid) * 2u)) *
           2u;
  };

  std::set<uint16_t> keep_gids = initial_gids;
  keep_gids.insert(0u);

  // Recursively retain component glyphs referenced by composite glyphs
  std::vector<uint16_t> stack(keep_gids.begin(), keep_gids.end());
  while (!stack.empty()) {
    const uint16_t gid = stack.back();
    stack.pop_back();
    if (gid >= f.num_glyphs) continue;
    const uint32_t g0 = getGlyphOffset(gid);
    const uint32_t g1 = getGlyphOffset(static_cast<uint16_t>(gid + 1u));
    if (g1 <= g0 || g1 > glyf_sl.length || (g1 - g0) < 10u) continue;
    const uint8_t* gp = raw + glyf_sl.offset + g0;
    const size_t glen = g1 - g0;
    const int16_t n_contours = readS16(gp, glen, 0u);
    if (n_contours >= 0) continue;
    size_t pos = 10u;
    while (pos + 4u <= glen) {
      const uint16_t flags = readU16(gp, glen, pos);
      const uint16_t comp_gid = readU16(gp, glen, pos + 2u);
      pos += 4u;
      if (comp_gid < f.num_glyphs && keep_gids.insert(comp_gid).second) {
        stack.push_back(comp_gid);
      }
      pos += (flags & 0x0001u) ? 4u : 2u;  // ARG_1_AND_2_ARE_WORDS
      if (flags & 0x0008u) {
        pos += 2u;  // WE_HAVE_A_SCALE
      } else if (flags & 0x0040u) {
        pos += 4u;  // WE_HAVE_AN_X_AND_Y_SCALE
      } else if (flags & 0x0080u) {
        pos += 8u;  // WE_HAVE_A_TWO_BY_TWO
      }
      if ((flags & 0x0020u) == 0u) break;  // MORE_COMPONENTS
    }
  }

  // Zero-remap glyf/loca (long 32-bit offsets)
  std::vector<uint8_t> new_glyf;
  std::vector<uint8_t> new_loca((static_cast<size_t>(f.num_glyphs) + 1u) * 4u, 0u);
  for (uint16_t g = 0; g < f.num_glyphs; ++g) {
    writeU32(new_loca, static_cast<size_t>(g) * 4u, static_cast<uint32_t>(new_glyf.size()));
    if (keep_gids.count(g) == 0u) continue;
    const uint32_t g0 = getGlyphOffset(g);
    const uint32_t g1 = getGlyphOffset(static_cast<uint16_t>(g + 1u));
    if (g1 <= g0 || g1 > glyf_sl.length) continue;
    const size_t copy_len = g1 - g0;
    const size_t start_pos = new_glyf.size();
    new_glyf.resize(start_pos + ((copy_len + 3u) & ~size_t(3u)), 0u);
    std::memcpy(new_glyf.data() + start_pos, raw + glyf_sl.offset + g0, copy_len);
  }
  writeU32(new_loca, static_cast<size_t>(f.num_glyphs) * 4u,
           static_cast<uint32_t>(new_glyf.size()));
  if (new_glyf.empty()) {
    new_glyf.resize(4u, 0u);
  }

  // Patch head: checkSumAdjustment = 0, indexToLocFormat = 1 (long)
  const auto& head_sl = f.tables.at(makeTag("head"));
  std::vector<uint8_t> new_head(raw + head_sl.offset, raw + head_sl.offset + head_sl.length);
  if (new_head.size() < 54u) return {};
  writeU32(new_head, 8u, 0u);
  writeU16(new_head, 50u, 1u);

  // Format 3.0 post table (32 bytes, no glyph names)
  std::vector<uint8_t> new_post(32u, 0u);
  writeU32(new_post, 0u, 0x00030000u);
  auto post_it = f.tables.find(makeTag("post"));
  if (post_it != f.tables.end() && post_it->second.length >= 16u) {
    std::memcpy(new_post.data() + 4u, raw + post_it->second.offset + 4u, 12u);
  }

  std::vector<std::pair<uint32_t, std::vector<uint8_t>>> out_tables;
  auto copyOptional = [&](const char tag_str[5]) {
    const uint32_t tag = makeTag(tag_str);
    auto it = f.tables.find(tag);
    if (it != f.tables.end() && it->second.length > 0u) {
      out_tables.emplace_back(
          tag, std::vector<uint8_t>(raw + it->second.offset,
                                    raw + it->second.offset + it->second.length));
    }
  };
  copyOptional("OS/2");
  copyOptional("cvt ");
  copyOptional("fpgm");
  out_tables.emplace_back(makeTag("glyf"), std::move(new_glyf));
  out_tables.emplace_back(makeTag("head"), std::move(new_head));
  copyOptional("hhea");
  copyOptional("hmtx");
  out_tables.emplace_back(makeTag("loca"), std::move(new_loca));
  copyOptional("maxp");
  out_tables.emplace_back(makeTag("post"), std::move(new_post));
  copyOptional("prep");

  return assembleStandaloneTtf(out_tables);
}

std::vector<std::string> splitCssFontStack(const std::string& css_font_family) {
  std::vector<std::string> tokens;
  size_t start = 0u;
  while (start <= css_font_family.size()) {
    size_t comma = css_font_family.find(',', start);
    if (comma == std::string::npos) comma = css_font_family.size();
    std::string tok = trimQuotes(css_font_family.substr(start, comma - start));
    if (!tok.empty()) tokens.push_back(std::move(tok));
    if (comma == css_font_family.size()) break;
    start = comma + 1u;
  }
  if (tokens.empty()) {
    tokens.push_back("sans-serif");
  }
  return tokens;
}

std::vector<std::string> expandCandidateFamilies(const std::string& raw_token) {
  std::vector<std::string> cands;
  auto pushUnique = [&](const std::string& name) {
    const std::string low = toLowerTrim(name);
    for (const auto& existing : cands) {
      if (toLowerTrim(existing) == low) return;
    }
    cands.push_back(name);
  };

  const std::string low = toLowerTrim(raw_token);
  const bool is_generic =
      low == "-apple-system" || low == "blinkmacsystemfont" || low == "system-ui" ||
      low == "sans-serif" || low == "serif" || low == "monospace" ||
      low == "ui-monospace" || low == "ui-sans-serif" || low == "ui-serif";
  if (!is_generic) {
    pushUnique(raw_token);
  }

  if (low == "isocpeur") {
    pushUnique("ISOCTEUR");
  } else if (low == "din alternate") {
    pushUnique("DIN Condensed");
  } else if (low == "sfmono-regular" || low == "sf mono") {
    pushUnique("SF Mono");
    pushUnique("Menlo");
  } else if (low == "-apple-system" || low == "blinkmacsystemfont" ||
             low == "system-ui" || low == "sans-serif" || low == "ui-sans-serif") {
#ifdef __APPLE__
    pushUnique("Helvetica Neue");
    pushUnique("Arial");
    pushUnique("Helvetica");
#elif defined(_WIN32)
    pushUnique("Segoe UI");
    pushUnique("Arial");
#else
    pushUnique("Liberation Sans");
    pushUnique("DejaVu Sans");
    pushUnique("FreeSans");
#endif
  } else if (low == "ui-monospace" || low == "monospace") {
#ifdef __APPLE__
    pushUnique("Menlo");
    pushUnique("Courier New");
#elif defined(_WIN32)
    pushUnique("Consolas");
    pushUnique("Courier New");
#else
    pushUnique("Liberation Mono");
    pushUnique("DejaVu Sans Mono");
    pushUnique("FreeMono");
#endif
  } else if (low == "serif" || low == "ui-serif") {
#ifdef __APPLE__
    pushUnique("Times New Roman");
    pushUnique("Times");
    pushUnique("Georgia");
#elif defined(_WIN32)
    pushUnique("Times New Roman");
    pushUnique("Georgia");
#else
    pushUnique("Liberation Serif");
    pushUnique("DejaVu Serif");
    pushUnique("FreeSerif");
#endif
  }

#if !defined(__APPLE__) && !defined(_WIN32)
  // Linux metric-compatible fallbacks for common Windows/macOS CAD font names
  if (low == "arial" || low == "helvetica" || low == "helvetica neue" || low == "inter") {
    pushUnique("Liberation Sans");
    pushUnique("DejaVu Sans");
  } else if (low == "times new roman" || low == "times" || low == "georgia") {
    pushUnique("Liberation Serif");
    pushUnique("DejaVu Serif");
  } else if (low == "courier new" || low == "courier" || low == "consolas" || low == "menlo") {
    pushUnique("Liberation Mono");
    pushUnique("DejaVu Sans Mono");
  }
#endif

  return cands;
}

struct DiscoveredFontBytes {
  std::string cache_key;
  std::vector<uint8_t> ttf;
};

#ifdef __APPLE__
std::string cfStringToStd(CFStringRef s) {
  if (!s) return {};
  CFIndex len = CFStringGetLength(s);
  CFIndex max_sz = CFStringGetMaximumSizeForEncoding(len, kCFStringEncodingUTF8) + 1;
  std::string out(static_cast<size_t>(max_sz), '\0');
  if (CFStringGetCString(s, out.data(), max_sz, kCFStringEncodingUTF8)) {
    out.resize(std::strlen(out.c_str()));
    return out;
  }
  return {};
}

bool findSystemTrueType(const std::string& family_name,
                        bool want_bold,
                        bool want_italic,
                        DiscoveredFontBytes& out) {
  CFStringRef cf_fam =
      CFStringCreateWithCString(kCFAllocatorDefault, family_name.c_str(), kCFStringEncodingUTF8);
  if (!cf_fam) return false;
  const void* keys[] = {kCTFontFamilyNameAttribute};
  const void* vals[] = {cf_fam};
  CFDictionaryRef attrs = CFDictionaryCreate(kCFAllocatorDefault, keys, vals, 1,
                                             &kCFTypeDictionaryKeyCallBacks,
                                             &kCFTypeDictionaryValueCallBacks);
  CFRelease(cf_fam);
  if (!attrs) return false;
  CTFontDescriptorRef query = CTFontDescriptorCreateWithAttributes(attrs);
  CFRelease(attrs);
  if (!query) return false;

  CFSetRef mandatory = CFSetCreate(kCFAllocatorDefault, keys, 1, &kCFTypeSetCallBacks);
  CFArrayRef matches = CTFontDescriptorCreateMatchingFontDescriptors(query, mandatory);
  if (mandatory) CFRelease(mandatory);
  CFRelease(query);
  if (!matches) return false;

  const std::string fam_low = toLowerTrim(family_name);
  const bool want_non_normal_width =
      fam_low.find("condensed") != std::string::npos ||
      fam_low.find("narrow") != std::string::npos ||
      fam_low.find("compressed") != std::string::npos ||
      fam_low.find("expanded") != std::string::npos;

  struct ScoredDesc {
    CTFontDescriptorRef desc;
    int score;
    std::string ps_name;
    std::string path;
  };
  std::vector<ScoredDesc> scored;
  const CFIndex count = CFArrayGetCount(matches);
  for (CFIndex i = 0; i < count; ++i) {
    auto desc = static_cast<CTFontDescriptorRef>(CFArrayGetValueAtIndex(matches, i));
    auto url = static_cast<CFURLRef>(CTFontDescriptorCopyAttribute(desc, kCTFontURLAttribute));
    if (!url) continue;
    char path_buf[4096];
    const bool got_path =
        CFURLGetFileSystemRepresentation(url, true, reinterpret_cast<UInt8*>(path_buf),
                                         sizeof(path_buf));
    CFRelease(url);
    if (!got_path) continue;
    std::string path(path_buf);
    std::string ext = toLowerTrim(std::filesystem::path(path).extension().string());
    if (ext != ".ttf" && ext != ".ttc") continue;

    bool is_bold = false;
    bool is_italic = false;
    bool has_width_penalty = false;
    bool got_weight = false;
    double weight = 0.0;
    auto traits = static_cast<CFDictionaryRef>(
        CTFontDescriptorCopyAttribute(desc, kCTFontTraitsAttribute));
    if (traits) {
      auto sym_num = static_cast<CFNumberRef>(
          CFDictionaryGetValue(traits, kCTFontSymbolicTrait));
      if (sym_num) {
        uint32_t sym = 0u;
        CFNumberGetValue(sym_num, kCFNumberSInt32Type, &sym);
        is_bold = (sym & kCTFontTraitBold) != 0u;
        is_italic = (sym & kCTFontTraitItalic) != 0u;
        if (!want_non_normal_width &&
            ((sym & kCTFontTraitCondensed) != 0u || (sym & kCTFontTraitExpanded) != 0u)) {
          has_width_penalty = true;
        }
      }
      auto weight_num = static_cast<CFNumberRef>(
          CFDictionaryGetValue(traits, kCTFontWeightTrait));
      if (weight_num) {
        got_weight = CFNumberGetValue(weight_num, kCFNumberDoubleType, &weight);
      }
      CFRelease(traits);
    }
    if (!got_weight) {
      weight = is_bold ? 0.4 : 0.0;
    }

    auto cf_ps = static_cast<CFStringRef>(CTFontDescriptorCopyAttribute(desc, kCTFontNameAttribute));
    std::string ps_name = cfStringToStd(cf_ps);
    if (cf_ps) CFRelease(cf_ps);

    int score = 0;
    if (is_bold == want_bold) score += 4;
    if (is_italic == want_italic) score += 4;
    if (!want_bold && !is_bold) score += 1;
    if (!want_italic && !is_italic) score += 1;
    if (has_width_penalty) score -= 20;
    score += static_cast<int>(std::lround(-std::abs(weight - (want_bold ? 0.4 : 0.0)) * 25.0));
    if (ext == ".ttf") score += 1;
    scored.push_back({desc, score, std::move(ps_name), std::move(path)});
  }

  std::sort(scored.begin(), scored.end(),
            [](const ScoredDesc& a, const ScoredDesc& b) { return a.score > b.score; });

  bool found = false;
  for (const auto& sd : scored) {
    const auto raw = readFileBytes(sd.path);
    if (raw.empty()) continue;
    auto ttf = extractTtfFromBuffer(raw, sd.ps_name, family_name, want_bold, want_italic);
    if (ttf.empty()) continue;
    out.cache_key = sd.path + "#" + sd.ps_name;
    out.ttf = std::move(ttf);
    found = true;
    break;
  }
  CFRelease(matches);
  return found;
}

#elif defined(_WIN32)
std::wstring utf8ToWide(const std::string& s) {
  if (s.empty()) return {};
  const int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), nullptr, 0);
  if (n <= 0) return {};
  std::wstring out(static_cast<size_t>(n), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), out.data(), n);
  return out;
}

std::string wideToUtf8(const std::wstring& w) {
  if (w.empty()) return {};
  const int n = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), static_cast<int>(w.size()),
                                    nullptr, 0, nullptr, nullptr);
  if (n <= 0) return {};
  std::string out(static_cast<size_t>(n), '\0');
  WideCharToMultiByte(CP_UTF8, 0, w.c_str(), static_cast<int>(w.size()),
                      out.data(), n, nullptr, nullptr);
  return out;
}

bool findSystemTrueType(const std::string& family_name,
                        bool want_bold,
                        bool want_italic,
                        DiscoveredFontBytes& out) {
  const std::wstring wfam = utf8ToWide(family_name);
  if (wfam.empty() || wfam.size() >= LF_FACESIZE) return false;
  HDC hdc = CreateCompatibleDC(nullptr);
  if (!hdc) return false;

  LOGFONTW lf{};
  lf.lfHeight = -100;
  lf.lfWeight = want_bold ? FW_BOLD : FW_NORMAL;
  lf.lfItalic = want_italic ? TRUE : FALSE;
  lf.lfCharSet = DEFAULT_CHARSET;
  lf.lfOutPrecision = OUT_TT_ONLY_PRECIS;
  lf.lfQuality = DEFAULT_QUALITY;
  wcsncpy_s(lf.lfFaceName, LF_FACESIZE, wfam.c_str(), _TRUNCATE);

  HFONT hfont = CreateFontIndirectW(&lf);
  if (!hfont) {
    DeleteDC(hdc);
    return false;
  }
  HGDIOBJ old_obj = SelectObject(hdc, hfont);
  wchar_t actual_face[LF_FACESIZE] = {};
  const int flen = GetTextFaceW(hdc, LF_FACESIZE, actual_face);
  const std::string actual_utf8 = flen > 0 ? wideToUtf8(std::wstring(actual_face)) : std::string();

  bool found = false;
  if (toLowerTrim(actual_utf8) == toLowerTrim(family_name)) {
    auto tryReadTable = [&](DWORD table_tag) -> bool {
      const DWORD sz = GetFontData(hdc, table_tag, 0, nullptr, 0);
      if (sz == GDI_ERROR || sz < 12u || sz > kMaxFontFileBytes) return false;
      std::vector<uint8_t> raw(sz);
      const DWORD got = GetFontData(hdc, table_tag, 0, raw.data(), sz);
      if (got != sz) return false;
      auto ttf = extractTtfFromBuffer(raw, "", family_name, want_bold, want_italic);
      if (ttf.empty()) return false;
      out.cache_key = "win:" + toLowerTrim(actual_utf8) +
                      (want_bold ? ":b" : ":r") + (want_italic ? "i" : "n");
      out.ttf = std::move(ttf);
      return true;
    };
    // Try standalone TTF first (0), then full TTC collection ('ttcf' little-endian DWORD)
    found = tryReadTable(0) || tryReadTable(0x66637474u);
  }

  SelectObject(hdc, old_obj);
  DeleteObject(hfont);
  DeleteDC(hdc);
  return found;
}

#else
struct LinuxFontEntry {
  std::string path;
  int face_index = 0;
  std::string ps_name;
  bool is_bold = false;
  bool is_italic = false;
  uint16_t weight_class = 400u;
};

struct LinuxFontIndex {
  std::once_flag once;
  std::unordered_map<std::string, std::vector<LinuxFontEntry>> by_family;
};

LinuxFontIndex& getLinuxFontIndex() {
  static LinuxFontIndex index;
  std::call_once(index.once, [&]() {
    std::vector<std::filesystem::path> roots = {
        "/usr/share/fonts",
        "/usr/local/share/fonts",
    };
    if (const char* home = std::getenv("HOME")) {
      roots.emplace_back(std::filesystem::path(home) / ".local" / "share" / "fonts");
      roots.emplace_back(std::filesystem::path(home) / ".fonts");
    }

    for (const auto& root : roots) {
      std::error_code ec;
      if (!std::filesystem::exists(root, ec) || !std::filesystem::is_directory(root, ec)) {
        continue;
      }
      std::filesystem::recursive_directory_iterator it(
          root, std::filesystem::directory_options::skip_permission_denied, ec);
      std::filesystem::recursive_directory_iterator end;
      for (; !ec && it != end; it.increment(ec)) {
        std::error_code fec;
        if (!it->is_regular_file(fec) || fec) continue;
        const std::string ext = toLowerTrim(it->path().extension().string());
        if (ext != ".ttf" && ext != ".ttc") continue;
        const auto raw = readFileBytes(it->path(), kLinuxScanMaxFontFileBytes);
        if (raw.size() < 12u) continue;
        const uint32_t magic = readU32(raw.data(), raw.size(), 0u);
        if (magic == 0x00010000u || magic == 0x74727565u) {
          TableMap tables;
          if (!parseSfntTableDirectory(raw, 0u, tables) || !hasRequiredTrueTypeTables(tables)) {
            continue;
          }
          const auto info = readFaceNamesAndStyle(raw, tables);
          for (const auto& fam : info.families) {
            index.by_family[fam].push_back(
                {it->path().string(), 0, info.ps_name, info.is_bold, info.is_italic,
                 info.weight_class});
          }
        } else if (magic == 0x74746366u) {
          const uint32_t n_faces = readU32(raw.data(), raw.size(), 8u);
          if (n_faces == 0u || n_faces > 64u ||
              12u + static_cast<size_t>(n_faces) * 4u > raw.size()) {
            continue;
          }
          for (uint32_t fi = 0; fi < n_faces; ++fi) {
            const uint32_t dir_off =
                readU32(raw.data(), raw.size(), 12u + static_cast<size_t>(fi) * 4u);
            TableMap tables;
            if (!parseSfntTableDirectory(raw, dir_off, tables) ||
                !hasRequiredTrueTypeTables(tables)) {
              continue;
            }
            const auto info = readFaceNamesAndStyle(raw, tables);
            for (const auto& fam : info.families) {
              index.by_family[fam].push_back(
                  {it->path().string(), static_cast<int>(fi), info.ps_name, info.is_bold,
                   info.is_italic, info.weight_class});
            }
          }
        }
      }
    }
  });
  return index;
}

bool findSystemTrueType(const std::string& family_name,
                        bool want_bold,
                        bool want_italic,
                        DiscoveredFontBytes& out) {
  auto& idx = getLinuxFontIndex();
  auto it = idx.by_family.find(toLowerTrim(family_name));
  if (it == idx.by_family.end() || it->second.empty()) return false;

  const LinuxFontEntry* best = nullptr;
  int best_score = -1000;
  for (const auto& e : it->second) {
    int score = 0;
    if (e.is_bold == want_bold) score += 4;
    if (e.is_italic == want_italic) score += 4;
    if (!want_bold && !e.is_bold) score += 1;
    if (!want_italic && !e.is_italic) score += 1;
    score -= std::abs(static_cast<int>(e.weight_class) - (want_bold ? 700 : 400)) / 40;
    if (score > best_score) {
      best_score = score;
      best = &e;
    }
  }
  if (!best) return false;
  const auto raw = readFileBytes(best->path);
  if (raw.empty()) return false;
  auto ttf = extractTtfFromBuffer(raw, best->ps_name, family_name, want_bold, want_italic,
                                  best->face_index);
  if (ttf.empty()) return false;
  out.cache_key = best->path + "#" + std::to_string(best->face_index);
  out.ttf = std::move(ttf);
  return true;
}
#endif

std::string makeSubsetPrefix(size_t index) {
  std::string p = "DRW";
  p.push_back(static_cast<char>('A' + ((index / (26u * 26u)) % 26u)));
  p.push_back(static_cast<char>('A' + ((index / 26u) % 26u)));
  p.push_back(static_cast<char>('A' + (index % 26u)));
  p.push_back('+');
  return p;
}

}  // namespace

struct PdfFontSession::Impl {
  std::mutex mu;
  std::vector<std::unique_ptr<LoadedTrueTypeFont>> fonts;
  std::unordered_map<std::string, int> by_cache_key;
  std::unordered_map<std::string, ResolvedPdfFont> resolve_cache;
};

PdfFontSession::PdfFontSession() : impl_(std::make_unique<Impl>()) {}
PdfFontSession::~PdfFontSession() = default;
PdfFontSession::PdfFontSession(PdfFontSession&&) noexcept = default;
PdfFontSession& PdfFontSession::operator=(PdfFontSession&&) noexcept = default;

ResolvedPdfFont PdfFontSession::resolve(const std::string& css_font_family,
                                        bool want_bold,
                                        bool want_italic) {
  const std::string rkey = toLowerTrim(css_font_family) + (want_bold ? "|b" : "|r") +
                           (want_italic ? "i" : "n");
  std::lock_guard<std::mutex> lock(impl_->mu);
  auto rit = impl_->resolve_cache.find(rkey);
  if (rit != impl_->resolve_cache.end()) {
    return rit->second;
  }

  ResolvedPdfFont result;
  const auto tokens = splitCssFontStack(css_font_family);
  bool resolved = false;
  for (const auto& tok : tokens) {
    const auto candidates = expandCandidateFamilies(tok);
    for (const auto& cand : candidates) {
      DiscoveredFontBytes found;
      if (!findSystemTrueType(cand, want_bold, want_italic, found)) continue;
      auto cit = impl_->by_cache_key.find(found.cache_key);
      int slot = -1;
      if (cit != impl_->by_cache_key.end()) {
        slot = cit->second;
      } else {
        auto loaded = std::make_unique<LoadedTrueTypeFont>();
        loaded->cache_key = found.cache_key;
        loaded->ttf = std::move(found.ttf);
        if (!parseLoadedFont(*loaded)) continue;
        slot = static_cast<int>(impl_->fonts.size());
        loaded->pdf_key = "/E" + std::to_string(slot + 1);
        impl_->by_cache_key.emplace(loaded->cache_key, slot);
        impl_->fonts.push_back(std::move(loaded));
      }
      const auto& f = *impl_->fonts[static_cast<size_t>(slot)];
      result.slot = slot;
      result.pdf_key = f.pdf_key;
      result.synthetic_bold = want_bold && !f.metrics.is_bold;
      result.synthetic_italic = want_italic && !f.metrics.is_italic;
      result.cap_height_em = f.metrics.cap_height_em();
      resolved = true;
      break;
    }
    if (resolved) break;
  }

  impl_->resolve_cache.emplace(rkey, result);
  return result;
}

uint16_t PdfFontSession::lookupGid(int slot, uint32_t codepoint) const {
  if (slot < 0 || static_cast<size_t>(slot) >= impl_->fonts.size()) return 0u;
  return mapCodepointToGid(*impl_->fonts[static_cast<size_t>(slot)], codepoint);
}

double PdfFontSession::glyphWidthEm(int slot, uint16_t gid) const {
  if (slot < 0 || static_cast<size_t>(slot) >= impl_->fonts.size()) return 0.55;
  const auto& f = *impl_->fonts[static_cast<size_t>(slot)];
  if (gid >= f.advance_widths.size() || f.metrics.units_per_em == 0u) return 0.55;
  return static_cast<double>(f.advance_widths[gid]) /
         static_cast<double>(f.metrics.units_per_em);
}

void PdfFontSession::markGlyphUsed(int slot, uint16_t gid, uint32_t codepoint) {
  if (slot < 0 || static_cast<size_t>(slot) >= impl_->fonts.size() || gid == 0u) return;
  auto& f = *impl_->fonts[static_cast<size_t>(slot)];
  f.used_gids.insert(gid);
  if (f.used_gid_to_cp.find(gid) == f.used_gid_to_cp.end()) {
    f.used_gid_to_cp.emplace(gid, codepoint);
  }
}

std::vector<BuiltPdfFontObjects> PdfFontSession::buildUsedFonts() const {
  std::vector<BuiltPdfFontObjects> built;
  size_t prefix_idx = 0u;
  for (const auto& fptr : impl_->fonts) {
    const auto& f = *fptr;
    if (f.used_gids.empty()) continue;
    auto subset = subsetTrueTypeFont(f, f.used_gids);
    if (subset.empty()) continue;

    BuiltPdfFontObjects obj;
    obj.pdf_key = f.pdf_key;
    obj.subset_base_font = makeSubsetPrefix(prefix_idx++) + f.metrics.ps_name;
    obj.metrics = f.metrics;
    obj.subset_ttf_raw = std::move(subset);

    std::set<uint16_t> w_gids = f.used_gids;
    w_gids.insert(0u);
    obj.gid_widths_1000.reserve(w_gids.size());
    for (uint16_t g : w_gids) {
      const int adv = g < f.advance_widths.size() ? static_cast<int>(f.advance_widths[g]) : 0;
      obj.gid_widths_1000.emplace_back(g, f.metrics.toPdf1000(adv));
    }

    obj.gid_to_unicode.reserve(f.used_gid_to_cp.size());
    for (const auto& kv : f.used_gid_to_cp) {
      obj.gid_to_unicode.emplace_back(kv.first, kv.second);
    }
    built.push_back(std::move(obj));
  }
  return built;
}

}  // namespace drawtool::pdf_fonts
