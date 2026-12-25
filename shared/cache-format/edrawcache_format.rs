// Shared binary format layout matching shared/cache-format/edrawcache_format.hpp and .ts

pub const CACHE_MAGIC: [u8; 4] = *b"EDRW";
pub const CACHE_VERSION: u32 = 1;

pub const PROJ2D_MAGIC: [u8; 4] = *b"ED2D";
pub const PROJ2D_VERSION: u32 = 1;

pub const INVALID_NODE_ID: u32 = 0xFFFF_FFFF;

pub const NODE_FLAG_ASSEMBLY: u32 = 1 << 0;
pub const NODE_FLAG_SUPPRESSED: u32 = 1 << 1;

pub const STYLE_FLAG_HIDDEN: u32 = 1 << 0;
pub const STYLE_FLAG_SILHOUETTE: u32 = 1 << 1;
pub const STYLE_FLAG_SECTION_CUT: u32 = 1 << 2;
pub const STYLE_LINEWEIGHT_SHIFT: u32 = 8;
pub const STYLE_LINEWEIGHT_MASK: u32 = 0xFF << STYLE_LINEWEIGHT_SHIFT;

#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct CacheHeader {
    pub magic: [u8; 4],
    pub version: u32,
    pub flags: u32,
    pub reserved0: u32,
    pub source_sha256: [u8; 32],
    pub bbox_min: [f64; 3],
    pub bbox_max: [f64; 3],
    pub string_table_offset: u64,
    pub string_table_bytes: u64,
    pub nodes_offset: u64,
    pub protos_offset: u64,
    pub instances_offset: u64,
    pub edges_offset: u64,
    pub node_count: u32,
    pub proto_count: u32,
    pub instance_count: u32,
    pub edge_count: u32,
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct XcafNodeRecord {
    pub node_id: u32,
    pub parent_id: u32,
    pub name_offset: u32,
    pub name_len: u32,
    pub layer_offset: u32,
    pub layer_len: u32,
    pub rgba: u32,
    pub flags: u32,
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct ShapeProtoRecord {
    pub proto_id: u32,
    pub edge_start: u32,
    pub edge_count: u32,
    pub triangle_count: u32,
    pub reserved0: u32,
    pub reserved1: u32,
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct InstanceRecord {
    pub proto_id: u32,
    pub node_id: u32,
    pub rgba: u32,
    pub layer_id: u32,
    pub matrix: [f64; 16],
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct Edge3DRecord {
    pub p0: [f64; 3],
    pub p1: [f64; 3],
    pub flags: u32,
    pub reserved: u32,
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct Projection2DHeader {
    pub magic: [u8; 4],
    pub version: u32,
    pub view_id: u32,
    pub segment_count: u32,
    pub origin_x_mm: f64,
    pub origin_y_mm: f64,
    pub bbox_2d: [f64; 4],
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct Segment2DRecord {
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
    pub rgba: u32,
    pub layer_id: u32,
    pub entity_id: u32,
    pub style_flags: u32,
}

const _: () = assert!(std::mem::size_of::<CacheHeader>() == 160);
const _: () = assert!(std::mem::offset_of!(CacheHeader, bbox_min) == 48);
const _: () = assert!(std::mem::offset_of!(CacheHeader, string_table_offset) == 96);
const _: () = assert!(std::mem::offset_of!(CacheHeader, edge_count) == 156);
const _: () = assert!(std::mem::size_of::<XcafNodeRecord>() == 32);
const _: () = assert!(std::mem::size_of::<ShapeProtoRecord>() == 24);
const _: () = assert!(std::mem::size_of::<InstanceRecord>() == 144);
const _: () = assert!(std::mem::offset_of!(InstanceRecord, matrix) == 16);
const _: () = assert!(std::mem::size_of::<Edge3DRecord>() == 56);
const _: () = assert!(std::mem::size_of::<Projection2DHeader>() == 64);
const _: () = assert!(std::mem::offset_of!(Projection2DHeader, origin_x_mm) == 16);
const _: () = assert!(std::mem::offset_of!(Projection2DHeader, bbox_2d) == 32);
const _: () = assert!(std::mem::size_of::<Segment2DRecord>() == 48);
const _: () = assert!(std::mem::offset_of!(Segment2DRecord, rgba) == 32);
