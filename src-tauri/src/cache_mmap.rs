use crate::cache_format::{
    CacheHeader, Projection2DHeader, Segment2DRecord, XcafNodeRecord, CACHE_MAGIC, CACHE_VERSION,
    INVALID_NODE_ID, NODE_FLAG_ASSEMBLY, NODE_FLAG_SUPPRESSED, PROJ2D_MAGIC, PROJ2D_VERSION,
};
use memmap2::Mmap;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::File;
use std::path::{Path, PathBuf};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum CacheMmapError {
    #[error("I/O error opening mapped cache: {0}")]
    Io(#[from] std::io::Error),
    #[error("Invalid cache magic or version")]
    InvalidFormat,
    #[error("Truncated or corrupt cache section")]
    CorruptBounds,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XcafNodeDto {
    pub node_id: u32,
    pub parent_id: Option<u32>,
    pub name: String,
    pub layer: String,
    pub rgba: u32,
    pub is_assembly: bool,
    pub suppressed: bool,
    pub instance_count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub full_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub part_number: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub material: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mass_kg: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_properties: Option<HashMap<String, String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BomSidecarFile {
    #[serde(default)]
    nodes: HashMap<String, BomSidecarNode>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BomSidecarNode {
    full_path: Option<String>,
    part_number: Option<String>,
    description: Option<String>,
    material: Option<String>,
    mass_kg: Option<f64>,
    custom_properties: Option<HashMap<String, String>>,
}

fn load_bom_sidecar(cache_path: &Path) -> HashMap<String, BomSidecarNode> {
    let bom_path = PathBuf::from(format!("{}.bom.json", cache_path.display()));
    let Ok(raw) = std::fs::read_to_string(bom_path) else {
        return HashMap::new();
    };
    serde_json::from_str::<BomSidecarFile>(&raw)
        .map(|f| f.nodes)
        .unwrap_or_default()
}

fn read_unaligned_struct<T: Copy>(bytes: &[u8], offset: usize) -> Result<T, CacheMmapError> {
    let size = std::mem::size_of::<T>();
    let end = offset.checked_add(size).ok_or(CacheMmapError::CorruptBounds)?;
    if end > bytes.len() {
        return Err(CacheMmapError::CorruptBounds);
    }
    // SAFETY: Bounds verified immediately above; read_unaligned avoids alignment assumptions.
    Ok(unsafe { std::ptr::read_unaligned(bytes[offset..end].as_ptr() as *const T) })
}

pub fn read_xcaf_tree_from_cache(cache_path: &Path) -> Result<Vec<XcafNodeDto>, CacheMmapError> {
    let file = File::open(cache_path)?;
    // SAFETY: Cache files are written atomically via temp-file + rename and never mutated in place.
    let mmap = unsafe { Mmap::map(&file)? };

    let header: CacheHeader = read_unaligned_struct(&mmap, 0)?;
    if header.magic != CACHE_MAGIC || header.version != CACHE_VERSION {
        return Err(CacheMmapError::InvalidFormat);
    }

    let str_start = header.string_table_offset as usize;
    let str_end = str_start
        .checked_add(header.string_table_bytes as usize)
        .ok_or(CacheMmapError::CorruptBounds)?;
    if str_end > mmap.len() {
        return Err(CacheMmapError::CorruptBounds);
    }
    let str_slice = &mmap[str_start..str_end];

    let mut instance_counts: HashMap<u32, u32> = HashMap::new();
    let inst_base = header.instances_offset as usize;
    let inst_size = std::mem::size_of::<crate::cache_format::InstanceRecord>();
    let node_id_off = std::mem::offset_of!(crate::cache_format::InstanceRecord, node_id);
    for i in 0..header.instance_count as usize {
        let off = inst_base
            .checked_add(i.checked_mul(inst_size).ok_or(CacheMmapError::CorruptBounds)?)
            .and_then(|base| base.checked_add(node_id_off))
            .ok_or(CacheMmapError::CorruptBounds)?;
        let end = off.checked_add(4).ok_or(CacheMmapError::CorruptBounds)?;
        if end > mmap.len() {
            return Err(CacheMmapError::CorruptBounds);
        }
        let node_id = u32::from_le_bytes([mmap[off], mmap[off + 1], mmap[off + 2], mmap[off + 3]]);
        *instance_counts.entry(node_id).or_insert(0) += 1;
    }

    let mut bom_nodes = load_bom_sidecar(cache_path);

    let node_base = header.nodes_offset as usize;
    let node_size = std::mem::size_of::<XcafNodeRecord>();
    let node_count = header.node_count as usize;
    let node_bytes = node_count
        .checked_mul(node_size)
        .ok_or(CacheMmapError::CorruptBounds)?;
    let node_end = node_base
        .checked_add(node_bytes)
        .ok_or(CacheMmapError::CorruptBounds)?;
    if node_end > mmap.len() {
        return Err(CacheMmapError::CorruptBounds);
    }
    let mut nodes = Vec::with_capacity(node_count);

    for i in 0..node_count {
        let off = node_base
            .checked_add(i.checked_mul(node_size).ok_or(CacheMmapError::CorruptBounds)?)
            .ok_or(CacheMmapError::CorruptBounds)?;
        let rec: XcafNodeRecord = read_unaligned_struct(&mmap, off)?;
        let read_utf8 = |off: u32, len: u32| -> String {
            let s = off as usize;
            let e = s.saturating_add(len as usize);
            if e <= str_slice.len() {
                String::from_utf8_lossy(&str_slice[s..e]).into_owned()
            } else {
                String::new()
            }
        };

        let bom = bom_nodes.remove(&rec.node_id.to_string());
        let (full_path, part_number, description, material, mass_kg, custom_properties) =
            if let Some(b) = bom {
                (
                    b.full_path.filter(|s| !s.is_empty()),
                    b.part_number.filter(|s| !s.is_empty()),
                    b.description.filter(|s| !s.is_empty()),
                    b.material.filter(|s| !s.is_empty()),
                    b.mass_kg,
                    b.custom_properties.filter(|m| !m.is_empty()),
                )
            } else {
                (None, None, None, None, None, None)
            };

        nodes.push(XcafNodeDto {
            node_id: rec.node_id,
            parent_id: if rec.parent_id == INVALID_NODE_ID {
                None
            } else {
                Some(rec.parent_id)
            },
            name: read_utf8(rec.name_offset, rec.name_len),
            layer: read_utf8(rec.layer_offset, rec.layer_len),
            rgba: rec.rgba,
            is_assembly: (rec.flags & NODE_FLAG_ASSEMBLY) != 0,
            suppressed: (rec.flags & NODE_FLAG_SUPPRESSED) != 0,
            instance_count: *instance_counts.get(&rec.node_id).unwrap_or(&0),
            full_path,
            part_number,
            description,
            material,
            mass_kg,
            custom_properties,
        });
    }

    Ok(nodes)
}

pub fn read_ed2d_bytes_mmap(ed2d_path: &Path) -> Result<Vec<u8>, CacheMmapError> {
    const MAX_ED2D_BYTES: usize = 512 * 1024 * 1024;
    let file = File::open(ed2d_path)?;
    // SAFETY: ED2D buffers are written atomically via temp-file + rename before signaling ready.
    let mmap = unsafe { Mmap::map(&file)? };

    let header: Projection2DHeader = read_unaligned_struct(&mmap, 0)?;
    if header.magic != PROJ2D_MAGIC || header.version != PROJ2D_VERSION {
        return Err(CacheMmapError::InvalidFormat);
    }

    let expected_bytes = std::mem::size_of::<Projection2DHeader>()
        .checked_add(
            (header.segment_count as usize)
                .checked_mul(std::mem::size_of::<Segment2DRecord>())
                .ok_or(CacheMmapError::CorruptBounds)?,
        )
        .ok_or(CacheMmapError::CorruptBounds)?;

    if expected_bytes > MAX_ED2D_BYTES || mmap.len() < expected_bytes {
        return Err(CacheMmapError::CorruptBounds);
    }

    Ok(mmap[..expected_bytes].to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn roundtrip_mmap_ed2d_validation() {
        let tmp = std::env::temp_dir().join("drawtool_mmap_test.ed2d");
        let hdr = Projection2DHeader {
            magic: PROJ2D_MAGIC,
            version: PROJ2D_VERSION,
            view_id: 1,
            segment_count: 1,
            origin_x_mm: 50.0,
            origin_y_mm: 50.0,
            bbox_2d: [0.0, 0.0, 100.0, 100.0],
        };
        let seg = Segment2DRecord {
            x0: 0.0,
            y0: 0.0,
            x1: 100.0,
            y1: 100.0,
            rgba: 0xff112233,
            layer_id: 1,
            entity_id: 9,
            style_flags: 0x0300,
        };
        {
            let mut f = File::create(&tmp).unwrap();
            let hdr_bytes = unsafe {
                std::slice::from_raw_parts(
                    &hdr as *const Projection2DHeader as *const u8,
                    std::mem::size_of::<Projection2DHeader>(),
                )
            };
            let seg_bytes = unsafe {
                std::slice::from_raw_parts(
                    &seg as *const Segment2DRecord as *const u8,
                    std::mem::size_of::<Segment2DRecord>(),
                )
            };
            f.write_all(hdr_bytes).unwrap();
            f.write_all(seg_bytes).unwrap();
        }

        let bytes = read_ed2d_bytes_mmap(&tmp).unwrap();
        assert_eq!(bytes.len(), 64 + 48);
        let _ = std::fs::remove_file(&tmp);
    }
}
