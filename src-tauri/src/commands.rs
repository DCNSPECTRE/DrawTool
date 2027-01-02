use crate::cache_mmap::{read_ed2d_bytes_mmap, read_xcaf_tree_from_cache, XcafNodeDto};
use crate::deep_link::LaunchTarget;
use crate::ipc_client::{EngineExportInfo, EnginePongInfo, ProjectViewRequestParams};
use crate::project_db::ProjectDb;
use crate::sidecar::SidecarManager;
use crate::PendingLaunchState;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedModelDto {
    pub cache_path: String,
    pub source_sha256: String,
    pub node_count: u32,
    pub proto_count: u32,
    pub instance_count: u32,
    pub edge_count: u32,
    pub bbox_mm: Vec<f64>,
    pub nodes: Vec<XcafNodeDto>,
    pub elapsed_ms: f64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZCutParamDto {
    pub enabled: bool,
    pub z_min_mm: f64,
    pub z_max_mm: f64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectViewCommandParams {
    pub cache_path: String,
    pub view_id: u32,
    pub view_matrix: Vec<f64>,
    pub z_cut: ZCutParamDto,
    pub mode: Option<String>,
    pub source_path: Option<String>,
    pub meta_json_path: Option<String>,
    #[serde(default)]
    pub hidden_node_ids: Vec<u32>,
    #[serde(default)]
    pub section_kind: u8,
    #[serde(default)]
    pub cutting_polyline: Vec<f64>,
    #[serde(default)]
    pub section_parent_matrix: Vec<f64>,
    #[serde(default)]
    pub section_flip: bool,
    #[serde(default)]
    pub section_depth_mm: f64,
    #[serde(default)]
    pub detail_clip: Vec<f64>,
    #[serde(default)]
    pub break_axis: u8,
    #[serde(default)]
    pub break_intervals: Vec<f64>,
    pub break_gap_mm: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectedViewMetaDto {
    pub ed2d_path: String,
    pub view_id: u32,
    pub segment_count: u32,
    pub cut_loops_json: Option<String>,
    pub bbox_2d: Vec<f64>,
    pub cancelled: bool,
    pub elapsed_ms: f64,
}

fn resolve_cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_cache_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("drawtool-cache"));
    std::fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    Ok(base)
}

pub(crate) fn prune_cache_dir(cache_dir: &Path, max_bytes: u64) {
    let rd = match std::fs::read_dir(cache_dir) {
        Ok(rd) => rd,
        Err(_) => return,
    };
    let mut entries: Vec<(std::time::SystemTime, u64, PathBuf)> = Vec::new();
    let mut total_bytes: u64 = 0;
    for entry in rd.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let name = match path.file_name().and_then(|n| n.to_str()) {
            Some(n) => n.to_ascii_lowercase(),
            None => continue,
        };
        let is_cache_file = name.ends_with(".edrawcache")
            || name.ends_with(".ed2d")
            || name.ends_with(".shade")
            || name.ends_with(".bom.json");
        if !is_cache_file {
            continue;
        }
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let len = meta.len();
        let mtime = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
        total_bytes = total_bytes.saturating_add(len);
        entries.push((mtime, len, path));
    }
    if total_bytes <= max_bytes {
        return;
    }
    entries.sort_by_key(|(mtime, _, _)| *mtime);
    for (_, len, path) in entries {
        if total_bytes <= max_bytes {
            break;
        }
        if std::fs::remove_file(&path).is_ok() {
            total_bytes = total_bytes.saturating_sub(len);
        }
    }
}

#[tauri::command]
pub async fn engine_ping(
    sidecar: State<'_, Arc<SidecarManager>>,
) -> Result<EnginePongInfo, String> {
    let sidecar = sidecar.inner().clone();
    tauri::async_runtime::spawn_blocking(move || sidecar.ping().map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn import_3d_model(
    app: AppHandle,
    sidecar: State<'_, Arc<SidecarManager>>,
    source_path: String,
    meta_json_path: Option<String>,
) -> Result<ImportedModelDto, String> {
    let sidecar = sidecar.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let started = Instant::now();
        let cache_dir = resolve_cache_dir(&app)?;
        let app_handle = app.clone();
        let info = sidecar
            .import_model_with_progress(
                &source_path,
                meta_json_path.as_deref(),
                &cache_dir.to_string_lossy(),
                move |ev| {
                    let _ = app_handle.emit("drawtool://projection-progress", ev);
                },
            )
            .map_err(|e| e.to_string())?;

        let nodes = read_xcaf_tree_from_cache(PathBuf::from(&info.cache_path).as_path())
            .map_err(|e| e.to_string())?;
        let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;

        Ok(ImportedModelDto {
            cache_path: info.cache_path,
            source_sha256: info.source_sha256,
            node_count: info.node_count,
            proto_count: info.proto_count,
            instance_count: info.instance_count,
            edge_count: info.edge_count,
            bbox_mm: info.bbox_mm,
            nodes,
            elapsed_ms,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn load_edraw_cache(
    sidecar: State<'_, Arc<SidecarManager>>,
    cache_path: String,
) -> Result<ImportedModelDto, String> {
    let sidecar = sidecar.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let started = Instant::now();
        let info = sidecar.load_cache(&cache_path).map_err(|e| e.to_string())?;
        let nodes = read_xcaf_tree_from_cache(PathBuf::from(&info.cache_path).as_path())
            .map_err(|e| e.to_string())?;
        let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;

        Ok(ImportedModelDto {
            cache_path: info.cache_path,
            source_sha256: info.source_sha256,
            node_count: info.node_count,
            proto_count: info.proto_count,
            instance_count: info.instance_count,
            edge_count: info.edge_count,
            bbox_mm: info.bbox_mm,
            nodes,
            elapsed_ms,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn ed2d_filename_for_cache(cache_path: &str, view_id: u32) -> String {
    let stem = PathBuf::from(cache_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("model")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(12)
        .collect::<String>();
    let prefix = if stem.is_empty() { "model" } else { &stem };
    format!("{prefix}_view_{view_id}.ed2d")
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn project_view_binary(
    app: AppHandle,
    sidecar: State<'_, Arc<SidecarManager>>,
    cache_path: String,
    view_id: u32,
    view_matrix: Vec<f64>,
    z_cut_enabled: bool,
    z_min_mm: f64,
    z_max_mm: f64,
) -> Result<Response, String> {
    let sidecar = sidecar.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let cache_dir = resolve_cache_dir(&app)?;
        let ed2d_path = cache_dir.join(ed2d_filename_for_cache(&cache_path, view_id));
        let _proj = sidecar
            .project_view(
                &cache_path,
                view_id,
                &view_matrix,
                z_cut_enabled,
                z_min_mm,
                z_max_mm,
                &ed2d_path.to_string_lossy(),
            )
            .map_err(|e| e.to_string())?;

        let bytes = read_ed2d_bytes_mmap(&ed2d_path).map_err(|e| e.to_string())?;
        Ok(Response::new(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn project_view_ext(
    app: AppHandle,
    sidecar: State<'_, Arc<SidecarManager>>,
    params: ProjectViewCommandParams,
) -> Result<ProjectedViewMetaDto, String> {
    let sidecar = sidecar.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let cache_dir = resolve_cache_dir(&app)?;
        let ed2d_path = cache_dir.join(ed2d_filename_for_cache(&params.cache_path, params.view_id));
        let ed2d_str = ed2d_path.to_string_lossy().into_owned();
        let mode = params.mode.as_deref().unwrap_or("FastPreview");

        let req = ProjectViewRequestParams {
            cache_path: &params.cache_path,
            view_id: params.view_id,
            mode,
            view_matrix: &params.view_matrix,
            z_cut_enabled: params.z_cut.enabled,
            z_min_mm: params.z_cut.z_min_mm,
            z_max_mm: params.z_cut.z_max_mm,
            output_ed2d_path: &ed2d_str,
            source_path: params.source_path.as_deref(),
            meta_json_path: params.meta_json_path.as_deref(),
            hidden_node_ids: &params.hidden_node_ids,
            section_kind: params.section_kind,
            cutting_polyline: &params.cutting_polyline,
            section_parent_matrix: &params.section_parent_matrix,
            section_flip: params.section_flip,
            section_depth_mm: params.section_depth_mm,
            detail_clip: &params.detail_clip,
            break_axis: params.break_axis,
            break_intervals: &params.break_intervals,
            break_gap_mm: params.break_gap_mm.unwrap_or(5.0),
        };

        let app_handle = app.clone();
        let proj = sidecar
            .project_view_ext(&req, move |ev| {
                let _ = app_handle.emit("drawtool://projection-progress", ev);
            })
            .map_err(|e| e.to_string())?;

        Ok(ProjectedViewMetaDto {
            ed2d_path: proj.ed2d_path,
            view_id: params.view_id,
            segment_count: proj.segment_count,
            cut_loops_json: proj.cut_loops_json,
            bbox_2d: proj.bbox_2d_mm,
            cancelled: proj.cancelled,
            elapsed_ms: proj.elapsed_ms,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn read_ed2d_binary(ed2d_path: String) -> Result<Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes =
            read_ed2d_bytes_mmap(PathBuf::from(&ed2d_path).as_path()).map_err(|e| e.to_string())?;
        Ok(Response::new(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn cancel_projection(
    sidecar: State<'_, Arc<SidecarManager>>,
    job_id: Option<u64>,
) -> Result<bool, String> {
    let sidecar = sidecar.inner().clone();
    let id = job_id.unwrap_or(0);
    tauri::async_runtime::spawn_blocking(move || sidecar.cancel_job(id).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_edraw_project(project_path: String, document_json: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        ProjectDb::save_document_json_auto(
            PathBuf::from(&project_path).as_path(),
            &document_json,
        )
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn open_edraw_project(project_path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        ProjectDb::load_document_json(PathBuf::from(&project_path).as_path())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportConverterStatus {
    pub dwg_available: bool,
    pub converter_name: Option<String>,
    pub converter_path: Option<String>,
    pub supported_dwg_versions: Vec<String>,
}

const SUPPORTED_DWG_VERSIONS: &[&str] = &["ACAD2018", "ACAD2013", "ACAD2010", "ACAD2007", "ACAD2004", "ACAD2000"];

fn normalize_dwg_version(raw: Option<&str>) -> (&'static str, &'static str) {
    let cleaned = raw.unwrap_or("ACAD2018").trim().to_ascii_uppercase();
    match cleaned.as_str() {
        "ACAD2000" | "R2000" | "2000" | "AC1015" => ("ACAD2000", "r2000"),
        "ACAD2004" | "R2004" | "2004" | "AC1018" => ("ACAD2004", "r2004"),
        "ACAD2007" | "R2007" | "2007" | "AC1021" => ("ACAD2007", "r2007"),
        "ACAD2010" | "R2010" | "2010" | "AC1024" => ("ACAD2010", "r2010"),
        "ACAD2013" | "R2013" | "2013" | "AC1027" => ("ACAD2013", "r2013"),
        _ => ("ACAD2018", "r2018"),
    }
}

fn find_in_path(exe_name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(exe_name);
        if candidate.is_file() {
            return Some(candidate);
        }
        #[cfg(target_os = "windows")]
        {
            let with_exe = dir.join(format!("{exe_name}.exe"));
            if with_exe.is_file() {
                return Some(with_exe);
            }
        }
    }
    None
}

fn find_oda_converter(custom_path: Option<&str>) -> Option<PathBuf> {
    if let Some(cp) = custom_path.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(cp);
        if p.is_file() {
            let lower = p
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if !lower.contains("dxf2dwg") {
                return Some(p);
            }
        }
    }
    let candidates: Vec<PathBuf> = vec![
        PathBuf::from("/Applications/ODAFileConverter.app/Contents/MacOS/ODAFileConverter"),
        PathBuf::from("/usr/bin/ODAFileConverter"),
        PathBuf::from("/usr/local/bin/ODAFileConverter"),
        PathBuf::from("/opt/ODAFileConverter/ODAFileConverter"),
    ];
    for c in candidates {
        if c.is_file() {
            return Some(c);
        }
    }
    #[cfg(target_os = "windows")]
    {
        for base in [r"C:\Program Files\ODA", r"C:\Program Files (x86)\ODA"] {
            if let Ok(entries) = std::fs::read_dir(base) {
                for entry in entries.flatten() {
                    let exe = entry.path().join("ODAFileConverter.exe");
                    if exe.is_file() {
                        return Some(exe);
                    }
                }
            }
        }
    }
    find_in_path("ODAFileConverter")
}

fn find_dxf2dwg(custom_path: Option<&str>) -> Option<PathBuf> {
    if let Some(cp) = custom_path.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(cp);
        if p.is_file() {
            let lower = p
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if lower.contains("dxf2dwg") {
                return Some(p);
            }
        }
    }
    for c in [
        PathBuf::from("/opt/homebrew/bin/dxf2dwg"),
        PathBuf::from("/usr/local/bin/dxf2dwg"),
        PathBuf::from("/usr/bin/dxf2dwg"),
    ] {
        if c.is_file() {
            return Some(c);
        }
    }
    find_in_path("dxf2dwg")
}

#[tauri::command]
pub async fn check_export_converters(
    custom_converter_path: Option<String>,
) -> Result<ExportConverterStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let custom = custom_converter_path.as_deref();
        if let Some(oda) = find_oda_converter(custom) {
            return Ok(ExportConverterStatus {
                dwg_available: true,
                converter_name: Some("ODA File Converter".to_string()),
                converter_path: Some(oda.to_string_lossy().into_owned()),
                supported_dwg_versions: SUPPORTED_DWG_VERSIONS
                    .iter()
                    .map(|s| (*s).to_string())
                    .collect(),
            });
        }
        if let Some(d2d) = find_dxf2dwg(custom) {
            return Ok(ExportConverterStatus {
                dwg_available: true,
                converter_name: Some("LibreDWG dxf2dwg".to_string()),
                converter_path: Some(d2d.to_string_lossy().into_owned()),
                supported_dwg_versions: SUPPORTED_DWG_VERSIONS
                    .iter()
                    .map(|s| (*s).to_string())
                    .collect(),
            });
        }
        Ok(ExportConverterStatus {
            dwg_available: false,
            converter_name: None,
            converter_path: None,
            supported_dwg_versions: SUPPORTED_DWG_VERSIONS
                .iter()
                .map(|s| (*s).to_string())
                .collect(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn convert_dxf_to_dwg(
    dxf_path: &PathBuf,
    output_dwg_path: &PathBuf,
    dwg_version: Option<&str>,
    converter_path: Option<&str>,
) -> Result<u64, String> {
    let (oda_ver, d2d_ver) = normalize_dwg_version(dwg_version);

    if let Some(oda) = find_oda_converter(converter_path) {
        let in_dir = dxf_path.parent().ok_or("Invalid temp DXF dir")?;
        let out_dir = in_dir.join("dwg_out");
        let _ = std::fs::remove_dir_all(&out_dir);
        std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
        let filter = dxf_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("export.dxf");
        let status = std::process::Command::new(oda)
            .arg(in_dir)
            .arg(&out_dir)
            .arg(oda_ver)
            .arg("DWG")
            .arg("0")
            .arg("1")
            .arg(filter)
            .status()
            .map_err(|e| format!("Failed to launch ODAFileConverter: {e}"))?;
        if !status.success() {
            return Err("ODAFileConverter exited with a non-zero status".to_string());
        }
        let produced = out_dir.join(
            dxf_path
                .file_stem()
                .map(|s| format!("{}.dwg", s.to_string_lossy()))
                .unwrap_or_else(|| "export.dwg".to_string()),
        );
        if !produced.exists() {
            return Err("ODAFileConverter did not produce a .dwg file".to_string());
        }
        if let Some(parent) = output_dwg_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        std::fs::copy(&produced, output_dwg_path).map_err(|e| e.to_string())?;
        let bytes = std::fs::metadata(output_dwg_path)
            .map(|m| m.len())
            .unwrap_or(0);
        let _ = std::fs::remove_dir_all(&out_dir);
        return Ok(bytes);
    }

    if let Some(d2d) = find_dxf2dwg(converter_path) {
        let status = std::process::Command::new(d2d)
            .arg("-y")
            .arg("--as")
            .arg(d2d_ver)
            .arg("-o")
            .arg(output_dwg_path)
            .arg(dxf_path)
            .status()
            .map_err(|e| format!("Failed to launch dxf2dwg: {e}"))?;
        if status.success() && output_dwg_path.exists() {
            return Ok(std::fs::metadata(output_dwg_path)
                .map(|m| m.len())
                .unwrap_or(0));
        }
        return Err("dxf2dwg exited with a non-zero status".to_string());
    }

    Err(
        "DWG export requires the free ODA File Converter (opendesign.com) or `dxf2dwg` installed on this machine. Configure its path in the Export Dialog or use DXF export (MicroStation / AutoCAD compatible) with zero extra tools."
            .to_string(),
    )
}

fn resolve_ed2d_fallback(cache_dir: &Path, view_id: u32) -> String {
    let suffix = format!("_view_{view_id}.ed2d");
    let mut best: Option<(std::time::SystemTime, PathBuf)> = None;
    if let Ok(entries) = std::fs::read_dir(cache_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                if name.ends_with(&suffix) {
                    let mtime = entry
                        .metadata()
                        .and_then(|m| m.modified())
                        .unwrap_or(std::time::UNIX_EPOCH);
                    if best.as_ref().map(|(t, _)| mtime > *t).unwrap_or(true) {
                        best = Some((mtime, p));
                    }
                }
            }
        }
    }
    if let Some((_, p)) = best {
        return p.to_string_lossy().into_owned();
    }
    let candidate = cache_dir.join(format!("view_{view_id}.ed2d"));
    if candidate.exists() {
        return candidate.to_string_lossy().into_owned();
    }
    String::new()
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn export_vector(
    app: AppHandle,
    sidecar: State<'_, Arc<SidecarManager>>,
    ed2d_path: Option<String>,
    view_id: Option<u32>,
    format: String,
    output_path: String,
    overlay_json: Option<String>,
    dwg_version: Option<String>,
    converter_path: Option<String>,
) -> Result<EngineExportInfo, String> {
    let sidecar = sidecar.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let resolved_ed2d = match ed2d_path.filter(|s| !s.is_empty()) {
            Some(p) => p,
            None => {
                let cache_dir = resolve_cache_dir(&app)?;
                resolve_ed2d_fallback(&cache_dir, view_id.unwrap_or(1))
            }
        };

        if format.eq_ignore_ascii_case("dwg") {
            let tmp_dir = std::env::temp_dir().join(format!(
                "drawtool-dwg-{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis())
                    .unwrap_or(0)
            ));
            std::fs::create_dir_all(&tmp_dir).map_err(|e| e.to_string())?;
            let tmp_dxf = tmp_dir.join("export.dxf");
            let dxf_res = sidecar
                .export_vector(
                    &resolved_ed2d,
                    "dxf",
                    &tmp_dxf.to_string_lossy(),
                    overlay_json.as_deref(),
                )
                .map_err(|e| e.to_string());
            let conv_res = match dxf_res {
                Ok(_) => convert_dxf_to_dwg(
                    &tmp_dxf,
                    &PathBuf::from(&output_path),
                    dwg_version.as_deref(),
                    converter_path.as_deref(),
                ),
                Err(e) => Err(e),
            };
            let _ = std::fs::remove_dir_all(&tmp_dir);
            return conv_res.map(|bytes_written| EngineExportInfo {
                output_path,
                bytes_written,
            });
        }

        sidecar
            .export_vector(&resolved_ed2d, &format, &output_path, overlay_json.as_deref())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn take_pending_launch_target(state: State<'_, PendingLaunchState>) -> Option<LaunchTarget> {
    state.0.lock().unwrap_or_else(|e| e.into_inner()).take()
}

const MAX_TEXT_FILE_BYTES: u64 = 16 * 1024 * 1024;

#[tauri::command]
pub async fn read_text_file(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = PathBuf::from(&path);
        let meta = std::fs::metadata(&p).map_err(|e| format!("Failed to stat '{path}': {e}"))?;
        if meta.len() > MAX_TEXT_FILE_BYTES {
            return Err(format!(
                "File '{path}' exceeds 16 MB limit ({} bytes)",
                meta.len()
            ));
        }
        std::fs::read_to_string(&p).map_err(|e| format!("Failed to read '{path}': {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn write_text_file(path: String, content: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target = PathBuf::from(&path);
        if let Some(parent) = target.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
        }
        let tmp_name = format!(
            ".{}.{}.tmp",
            target
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("drawtool"),
            uuid::Uuid::new_v4().simple()
        );
        let tmp_path = target.with_file_name(tmp_name);
        std::fs::write(&tmp_path, content.as_bytes()).map_err(|e| e.to_string())?;
        if let Err(err) = std::fs::rename(&tmp_path, &target) {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(format!("Failed to write '{path}': {err}"));
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

const MAX_SHADE_FILE_BYTES: u64 = 128 * 1024 * 1024;

#[tauri::command]
pub async fn read_shade_binary(ed2d_path: String) -> Result<Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let shade_path = PathBuf::from(format!("{ed2d_path}.shade"));
        if !shade_path.exists() {
            return Ok(Response::new(Vec::new()));
        }
        let meta = std::fs::metadata(&shade_path)
            .map_err(|e| format!("Failed to stat '{}': {e}", shade_path.display()))?;
        if meta.len() > MAX_SHADE_FILE_BYTES {
            return Err(format!(
                "Shade companion '{}' exceeds 128 MB limit ({} bytes)",
                shade_path.display(),
                meta.len()
            ));
        }
        let bytes = std::fs::read(&shade_path)
            .map_err(|e| format!("Failed to read '{}': {e}", shade_path.display()))?;
        Ok(Response::new(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectTemplateEntry {
    pub path: String,
    pub file_name: String,
    pub content: String,
}

fn resolve_project_templates_dir(project_path: &str) -> Result<PathBuf, String> {
    let trimmed = project_path.trim();
    if trimmed.is_empty() {
        return Err("Project path is empty".to_string());
    }
    let p = PathBuf::from(trimmed);
    let base_dir = if p.is_dir() {
        p
    } else if let Some(parent) = p.parent() {
        if parent.as_os_str().is_empty() {
            return Err(format!("Cannot resolve parent folder for '{trimmed}'"));
        }
        parent.to_path_buf()
    } else {
        return Err(format!("Cannot resolve project folder for '{trimmed}'"));
    };
    Ok(base_dir.join("templates"))
}

fn sanitize_template_filename(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|c| !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        .collect();
    let trimmed = cleaned.trim_matches(|c: char| c == '.' || c.is_whitespace());
    if trimmed.is_empty() {
        return "custom-template.edtb.json".to_string();
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.ends_with(".edtb.json") {
        trimmed.to_string()
    } else if lower.ends_with(".json") {
        let stem = &trimmed[..trimmed.len() - 5];
        format!("{}.edtb.json", stem.trim_end_matches('.'))
    } else {
        format!("{trimmed}.edtb.json")
    }
}

#[tauri::command]
pub async fn save_template_to_project_folder(
    project_path: String,
    file_name: String,
    content: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        save_template_to_project_folder_sync(&project_path, &file_name, &content)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn save_template_to_project_folder_sync(
    project_path: &str,
    file_name: &str,
    content: &str,
) -> Result<String, String> {
    let templates_dir = resolve_project_templates_dir(project_path)?;
    std::fs::create_dir_all(&templates_dir)
        .map_err(|e| format!("Failed to create '{}': {e}", templates_dir.display()))?;
    let safe_name = sanitize_template_filename(file_name);
    let target = templates_dir.join(&safe_name);
    let tmp_name = format!(".{safe_name}.{}.tmp", uuid::Uuid::new_v4().simple());
    let tmp_path = templates_dir.join(tmp_name);
    std::fs::write(&tmp_path, content.as_bytes()).map_err(|e| e.to_string())?;
    if let Err(err) = std::fs::rename(&tmp_path, &target) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("Failed to save '{}': {err}", target.display()));
    }
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn list_project_folder_templates(
    project_path: String,
) -> Result<Vec<ProjectTemplateEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        list_project_folder_templates_sync(&project_path)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn list_project_folder_templates_sync(project_path: &str) -> Result<Vec<ProjectTemplateEntry>, String> {
    let templates_dir = resolve_project_templates_dir(project_path)?;
    let mut scan_dirs = vec![templates_dir.clone()];
    if let Some(proj_dir) = templates_dir.parent() {
        scan_dirs.push(proj_dir.to_path_buf());
    }
    let mut seen = std::collections::HashSet::new();
    let mut entries = Vec::new();
    for dir in scan_dirs {
        let rd = match std::fs::read_dir(&dir) {
            Ok(rd) => rd,
            Err(_) => continue,
        };
        for item in rd.flatten() {
            let path = item.path();
            if !path.is_file() {
                continue;
            }
            let file_name = match path.file_name().and_then(|n| n.to_str()) {
                Some(n) => n.to_string(),
                None => continue,
            };
            if !file_name.to_ascii_lowercase().ends_with(".edtb.json") {
                continue;
            }
            let canonical = path.to_string_lossy().to_string();
            if !seen.insert(canonical.clone()) {
                continue;
            }
            let meta = match std::fs::metadata(&path) {
                Ok(m) => m,
                Err(_) => continue,
            };
            if meta.len() > MAX_TEXT_FILE_BYTES {
                continue;
            }
            if let Ok(content) = std::fs::read_to_string(&path) {
                entries.push(ProjectTemplateEntry {
                    path: canonical,
                    file_name,
                    content,
                });
            }
        }
    }
    entries.sort_by(|a, b| a.file_name.to_ascii_lowercase().cmp(&b.file_name.to_ascii_lowercase()));
    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::{
        list_project_folder_templates_sync, normalize_dwg_version,
        resolve_project_templates_dir, sanitize_template_filename,
        save_template_to_project_folder_sync,
    };

    #[test]
    fn test_normalize_dwg_version() {
        assert_eq!(normalize_dwg_version(None), ("ACAD2018", "r2018"));
        assert_eq!(normalize_dwg_version(Some("acad2010")), ("ACAD2010", "r2010"));
        assert_eq!(normalize_dwg_version(Some("R2013")), ("ACAD2013", "r2013"));
        assert_eq!(normalize_dwg_version(Some("AC1015")), ("ACAD2000", "r2000"));
        assert_eq!(normalize_dwg_version(Some("2007")), ("ACAD2007", "r2007"));
        assert_eq!(normalize_dwg_version(Some("2004")), ("ACAD2004", "r2004"));
        assert_eq!(normalize_dwg_version(Some("unknown")), ("ACAD2018", "r2018"));
    }

    #[test]
    fn test_sanitize_and_roundtrip_project_templates() {
        assert_eq!(
            sanitize_template_filename("../weird/name:A1?.json"),
            "weirdnameA1.edtb.json"
        );
        assert_eq!(sanitize_template_filename("   "), "custom-template.edtb.json");
        assert_eq!(
            sanitize_template_filename("CompanyA1.edtb.json"),
            "CompanyA1.edtb.json"
        );

        let base = std::env::temp_dir().join(format!("drawtool-tpl-test-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&base).unwrap();
        let proj_file = base.join("sample.edraw");
        std::fs::write(&proj_file, "{}").unwrap();

        let dir_from_file = resolve_project_templates_dir(&proj_file.to_string_lossy()).unwrap();
        let dir_from_dir = resolve_project_templates_dir(&base.to_string_lossy()).unwrap();
        assert_eq!(dir_from_file, dir_from_dir);
        assert!(dir_from_file.ends_with("templates"));

        let saved_path = save_template_to_project_folder_sync(
            &proj_file.to_string_lossy(),
            "My Custom A1",
            r#"{"format":"drawtool-title-block","schemaVersion":1,"template":{"id":"t1","name":"My Custom A1","fields":[]}}"#,
        )
        .unwrap();
        assert!(saved_path.ends_with("My Custom A1.edtb.json"));

        let listed = list_project_folder_templates_sync(&base.to_string_lossy()).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].file_name, "My Custom A1.edtb.json");
        assert!(listed[0].content.contains("My Custom A1"));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn test_resolve_ed2d_fallback_and_prune_cache_dir() {
        use super::{prune_cache_dir, resolve_ed2d_fallback};
        let base = std::env::temp_dir().join(format!(
            "drawtool-cache-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&base).unwrap();

        assert_eq!(resolve_ed2d_fallback(&base, 2), "");
        let fallback = base.join("view_2.ed2d");
        std::fs::write(&fallback, vec![1u8; 64]).unwrap();
        assert_eq!(
            resolve_ed2d_fallback(&base, 2),
            fallback.to_string_lossy()
        );

        let old_p = base.join("aaa_view_2.ed2d");
        std::fs::write(&old_p, vec![2u8; 100]).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        let new_p = base.join("bbb_view_2.ed2d");
        std::fs::write(&new_p, vec![3u8; 100]).unwrap();
        assert_eq!(resolve_ed2d_fallback(&base, 2), new_p.to_string_lossy());

        // Add unrelated file that must never be pruned
        let keep = base.join("notes.txt");
        std::fs::write(&keep, vec![9u8; 200]).unwrap();
        let shade = base.join("old.shade");
        std::fs::write(&shade, vec![4u8; 100]).unwrap();

        // Total cache bytes = 64 + 100 + 100 + 100 = 364; prune to 150 bytes
        prune_cache_dir(&base, 150);
        assert!(keep.exists());
        let mut remaining_cache_bytes = 0u64;
        for entry in std::fs::read_dir(&base).unwrap().flatten() {
            let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
            if name.ends_with(".ed2d") || name.ends_with(".shade") {
                remaining_cache_bytes += entry.metadata().unwrap().len();
            }
        }
        assert!(remaining_cache_bytes <= 150);

        let _ = std::fs::remove_dir_all(&base);
    }
}
