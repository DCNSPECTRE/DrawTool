#pragma once

#include <cstddef>
#include <cstdint>

namespace drawtool::format {

inline constexpr uint8_t kCacheMagic[4] = {'E', 'D', 'R', 'W'};
inline constexpr uint32_t kCacheVersion = 1;

inline constexpr uint8_t kProj2DMagic[4] = {'E', 'D', '2', 'D'};
inline constexpr uint32_t kProj2DVersion = 1;

inline constexpr uint32_t kInvalidNodeId = 0xFFFFFFFFu;

inline constexpr uint32_t kNodeFlagAssembly = 1u << 0;
inline constexpr uint32_t kNodeFlagSuppressed = 1u << 1;

inline constexpr uint32_t kStyleFlagHidden = 1u << 0;
inline constexpr uint32_t kStyleFlagSilhouette = 1u << 1;
inline constexpr uint32_t kStyleFlagSectionCut = 1u << 2;
inline constexpr uint32_t kStyleLineweightShift = 8u;
inline constexpr uint32_t kStyleLineweightMask = 0xFFu << kStyleLineweightShift;

inline constexpr uint32_t kEdgeFlagSeam = 1u << 0;

struct CacheHeader {
  uint8_t magic[4];
  uint32_t version;
  uint32_t flags;
  uint32_t reserved0;
  uint8_t source_sha256[32];
  double bbox_min[3];
  double bbox_max[3];
  uint64_t string_table_offset;
  uint64_t string_table_bytes;
  uint64_t nodes_offset;
  uint64_t protos_offset;
  uint64_t instances_offset;
  uint64_t edges_offset;
  uint32_t node_count;
  uint32_t proto_count;
  uint32_t instance_count;
  uint32_t edge_count;
};

static_assert(sizeof(CacheHeader) == 160, "CacheHeader must be exactly 160 bytes");
static_assert(offsetof(CacheHeader, bbox_min) == 48, "bbox_min offset mismatch");
static_assert(offsetof(CacheHeader, string_table_offset) == 96, "string_table_offset mismatch");
static_assert(offsetof(CacheHeader, edge_count) == 156, "edge_count offset mismatch");

struct XcafNodeRecord {
  uint32_t node_id;
  uint32_t parent_id;
  uint32_t name_offset;
  uint32_t name_len;
  uint32_t layer_offset;
  uint32_t layer_len;
  uint32_t rgba;
  uint32_t flags;
};

static_assert(sizeof(XcafNodeRecord) == 32, "XcafNodeRecord must be exactly 32 bytes");

struct ShapeProtoRecord {
  uint32_t proto_id;
  uint32_t edge_start;
  uint32_t edge_count;
  uint32_t triangle_count;
  uint32_t reserved0;
  uint32_t reserved1;
};

static_assert(sizeof(ShapeProtoRecord) == 24, "ShapeProtoRecord must be exactly 24 bytes");

struct InstanceRecord {
  uint32_t proto_id;
  uint32_t node_id;
  uint32_t rgba;
  uint32_t layer_id;
  double matrix[16];
};

static_assert(sizeof(InstanceRecord) == 144, "InstanceRecord must be exactly 144 bytes");
static_assert(offsetof(InstanceRecord, matrix) == 16, "InstanceRecord matrix offset mismatch");

struct Edge3DRecord {
  double p0[3];
  double p1[3];
  uint32_t flags;
  uint32_t reserved;
};

static_assert(sizeof(Edge3DRecord) == 56, "Edge3DRecord must be exactly 56 bytes");

struct Projection2DHeader {
  uint8_t magic[4];
  uint32_t version;
  uint32_t view_id;
  uint32_t segment_count;
  double origin_x_mm;
  double origin_y_mm;
  double bbox_2d[4];
};

static_assert(sizeof(Projection2DHeader) == 64, "Projection2DHeader must be exactly 64 bytes");
static_assert(offsetof(Projection2DHeader, origin_x_mm) == 16, "origin_x_mm offset mismatch");
static_assert(offsetof(Projection2DHeader, bbox_2d) == 32, "bbox_2d offset mismatch");

struct Segment2DRecord {
  double x0;
  double y0;
  double x1;
  double y1;
  uint32_t rgba;
  uint32_t layer_id;
  uint32_t entity_id;
  uint32_t style_flags;
};

static_assert(sizeof(Segment2DRecord) == 48, "Segment2DRecord must be exactly 48 bytes");
static_assert(offsetof(Segment2DRecord, rgba) == 32, "Segment2DRecord rgba offset mismatch");

inline constexpr uint64_t align8(uint64_t value) {
  return (value + 7ULL) & ~7ULL;
}

}  // namespace drawtool::format
