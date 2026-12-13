#pragma once

#include <Quantity_Color.hxx>
#include <Quantity_TypeOfColor.hxx>
#include <Standard_Version.hxx>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <string>

namespace drawtool::occt {

inline std::string versionString() {
  return OCC_VERSION_COMPLETE;
}

inline uint32_t packSrgbColor(const Quantity_Color& color, uint8_t alpha = 255) {
  Standard_Real r = 0.0;
  Standard_Real g = 0.0;
  Standard_Real b = 0.0;
#if OCC_VERSION_HEX >= 0x070500
  color.Values(r, g, b, Quantity_TOC_sRGB);
#else
  color.Values(r, g, b, Quantity_TOC_RGB);
#endif
  auto clampByte = [](double v) -> uint32_t {
    const double scaled = std::clamp(v, 0.0, 1.0) * 255.0;
    return static_cast<uint32_t>(std::lround(scaled));
  };
  return clampByte(r) | (clampByte(g) << 8u) | (clampByte(b) << 16u) |
         (static_cast<uint32_t>(alpha) << 24u);
}

}  // namespace drawtool::occt
