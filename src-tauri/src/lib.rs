#[allow(dead_code)]
mod cache_format;
mod cache_mmap;
mod commands;
mod deep_link;
mod ipc_client;
#[allow(unused_imports, dead_code, clippy::all)]
#[allow(unknown_lints, mismatched_lifetime_syntaxes)]
mod ipc_generated;
mod project_db;
mod sidecar;

use crate::deep_link::{parse_cli_args, parse_edraw_uri};
use crate::sidecar::SidecarManager;
use std::sync::Arc;
use tauri::Emitter;
use tauri_plugin_deep_link::DeepLinkExt;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_deep_link::init())
        .manage(Arc::new(SidecarManager::new()))
        .setup(|app| {
            let handle = app.handle().clone();

            if let Some(target) = parse_cli_args(std::env::args()) {
                let _ = handle.emit("drawtool://open-model", target);
            }

            let deep_handle = handle.clone();
            app.deep_link().on_open_url(move |event| {
                for url in event.urls() {
                    if let Some(target) = parse_edraw_uri(url.as_str()) {
                        let _ = deep_handle.emit("drawtool://open-model", target);
                    }
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::engine_ping,
            commands::import_3d_model,
            commands::project_view_binary,
            commands::save_edraw_project,
            commands::open_edraw_project,
            commands::export_vector,
        ])
        .run(tauri::generate_context!())
        .expect("error while running DrawTool Tauri application");
}
