#pragma once

#include "edrawcache_format.hpp"

#include <TopoDS_Shape.hxx>

#include <array>
#include <cstdint>
#include <filesystem>
#include <map>
#include <memory>
#include <string>
#include <vector>

namespace drawtool {

struct XcafNodeData {
  uint32_t node_id = 0;
  uint32_t parent_id = format::kInvalidNodeId;
  std::string name;
  std::string layer;
  uint32_t rgba = 0xFFD0D5DDu;
  uint32_t flags = 0;
  std::string entry_key;
  std::string bom_part_number;
  std::string bom_material;
  std::string full_path;
  std::string bom_description;
  double bom_mass_kg = 0.0;
  std::map<std::string, std::string> custom_properties;
};

struct BBox3D {
  double min[3]{0.0, 0.0, 0.0};
  double max[3]{0.0, 0.0, 0.0};
  bool valid = false;

  void expand(double x, double y, double z) {
    if (!valid) {
      min[0] = max[0] = x;
      min[1] = max[1] = y;
      min[2] = max[2] = z;
      valid = true;
      return;
    }
    if (x < min[0]) min[0] = x;
    if (y < min[1]) min[1] = y;
    if (z < min[2]) min[2] = z;
    if (x > max[0]) max[0] = x;
    if (y > max[1]) max[1] = y;
    if (z > max[2]) max[2] = z;
  }
};

struct ShapeProtoData {
  uint32_t proto_id = 0;
  std::string shape_key;
  TopoDS_Shape shape;
  uint32_t triangle_count = 0;
  BBox3D local_bbox;
  std::vector<format::Edge3DRecord> edges;
  // Runtime lazy caches (not serialized to .edrawcache)
  mutable bool mesh_attempted = false;
  mutable double meshed_lin_defl = 0.0;
  mutable bool curved_checked = false;
  mutable bool has_curved_faces = false;
  mutable bool fallback_rgba_checked = false;
  mutable uint32_t cached_fallback_rgba = 0;
  mutable std::shared_ptr<void> cached_curved_mesh;
};

struct SceneInstanceData {
  uint32_t proto_id = 0;
  uint32_t node_id = 0;
  uint32_t rgba = 0xFFD0D5DDu;
  uint32_t layer_id = 0;
  std::array<double, 16> matrix{
      1.0, 0.0, 0.0, 0.0,
      0.0, 1.0, 0.0, 0.0,
      0.0, 0.0, 1.0, 0.0,
      0.0, 0.0, 0.0, 1.0,
  };
};

struct XcafScene {
  std::array<uint8_t, 32> source_sha256{};
  std::string source_sha256_hex;
  std::vector<XcafNodeData> nodes;
  std::vector<ShapeProtoData> protos;
  std::vector<SceneInstanceData> instances;
  BBox3D bbox;
};

struct CachedScene {
  format::CacheHeader header{};
  std::string string_table;
  std::vector<format::XcafNodeRecord> nodes;
  std::vector<format::ShapeProtoRecord> protos;
  std::vector<format::InstanceRecord> instances;
  std::vector<format::Edge3DRecord> edges;

  std::string readString(uint32_t offset, uint32_t len) const {
    if (offset + len > string_table.size()) return {};
    return string_table.substr(offset, len);
  }
};

bool computeFileSha256(const std::filesystem::path& path,
                       std::array<uint8_t, 32>& out_digest,
                       std::string& out_hex);

}  // namespace drawtool
