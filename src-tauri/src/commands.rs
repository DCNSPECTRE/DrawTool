use crate::cache_mmap::{read_ed2d_bytes_mmap, read_xcaf_tree_from_cache, XcafNodeDto};
use crate::deep_link::LaunchTarget;
use crate::ipc_client::{EngineExportInfo, EnginePongInfo, ProjectViewRequestParams};
use crate::project_db::ProjectDb;
use crate::sidecar::SidecarManager;
use crate::PendingLaunchState;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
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
pub struct DocumentMetaHeader {
    pub project_name: Option<String>,
    pub source_model_path: Option<String>,
    pub source_sha256: Option<String>,
    pub cache_path: Option<String>,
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
        let info = sidecar
            .import_model(
                &source_path,
                meta_json_path.as_deref(),
                &cache_dir.to_string_lossy(),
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
        let ed2d_path = cache_dir.join(format!("view_{view_id}.ed2d"));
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
        let ed2d_path = cache_dir.join(format!("view_{}.ed2d", params.view_id));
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
        let meta: DocumentMetaHeader =
            serde_json::from_str(&document_json).map_err(|e| e.to_string())?;
        ProjectDb::save_document_json(
            PathBuf::from(&project_path).as_path(),
            meta.project_name.as_deref().unwrap_or("Untitled DrawTool"),
            meta.source_model_path.as_deref(),
            meta.source_sha256.as_deref(),
            meta.cache_path.as_deref(),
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

#[tauri::command]
pub async fn export_vector(
    app: AppHandle,
    sidecar: State<'_, Arc<SidecarManager>>,
    ed2d_path: Option<String>,
    view_id: Option<u32>,
    format: String,
    output_path: String,
    overlay_json: Option<String>,
) -> Result<EngineExportInfo, String> {
    let sidecar = sidecar.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let resolved_ed2d = match ed2d_path.filter(|s| !s.is_empty()) {
            Some(p) => p,
            None => {
                let cache_dir = resolve_cache_dir(&app)?;
                cache_dir
                    .join(format!("view_{}.ed2d", view_id.unwrap_or(1)))
                    .to_string_lossy()
                    .into_owned()
            }
        };
        sidecar
            .export_vector(&resolved_ed2d, &format, &output_path, overlay_json.as_deref())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn take_pending_launch_target(state: State<'_, PendingLaunchState>) -> Option<LaunchTarget> {
    state.0.lock().expect("pending launch mutex poisoned").take()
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

const MAX_SHADE_FILE_BYTES: u64 = 64 * 1024 * 1024;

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
                "Shade companion '{}' exceeds 64 MB limit ({} bytes)",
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
