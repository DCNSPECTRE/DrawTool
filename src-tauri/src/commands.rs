use crate::cache_mmap::{read_ed2d_bytes_mmap, read_xcaf_tree_from_cache, XcafNodeDto};
use crate::ipc_client::{EngineExportInfo, EnginePongInfo};
use crate::project_db::ProjectDb;
use crate::sidecar::SidecarManager;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant;
use tauri::ipc::Response;
use tauri::{AppHandle, Manager, State};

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
pub fn save_edraw_project(project_path: String, document_json: String) -> Result<(), String> {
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
}

#[tauri::command]
pub fn open_edraw_project(project_path: String) -> Result<String, String> {
    ProjectDb::load_document_json(PathBuf::from(&project_path).as_path()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn export_vector(
    sidecar: State<'_, Arc<SidecarManager>>,
    ed2d_path: String,
    format: String,
    output_path: String,
) -> Result<EngineExportInfo, String> {
    let sidecar = sidecar.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        sidecar
            .export_vector(&ed2d_path, &format, &output_path)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
