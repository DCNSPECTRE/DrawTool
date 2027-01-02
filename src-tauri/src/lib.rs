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

use crate::deep_link::{parse_cli_args, parse_edraw_uri, LaunchTarget};
use crate::sidecar::SidecarManager;
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager};
use tauri_plugin_deep_link::DeepLinkExt;

pub struct PendingLaunchState(pub Mutex<Option<LaunchTarget>>);

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_deep_link::init())
        .manage(Arc::new(SidecarManager::new()))
        .manage(PendingLaunchState(Mutex::new(None)))
        .setup(|app| {
            let handle = app.handle().clone();

            if let Some(target) = parse_cli_args(std::env::args()) {
                if let Some(pending) = handle.try_state::<PendingLaunchState>() {
                    *pending.0.lock().unwrap_or_else(|e| e.into_inner()) =
                        Some(target.clone());
                }
                let _ = handle.emit("drawtool://open-model", target);
            }

            let deep_handle = handle.clone();
            app.deep_link().on_open_url(move |event| {
                for url in event.urls() {
                    if let Some(target) = parse_edraw_uri(url.as_str()) {
                        if let Some(pending) = deep_handle.try_state::<PendingLaunchState>() {
                            *pending.0.lock().unwrap_or_else(|e| e.into_inner()) =
                                Some(target.clone());
                        }
                        let _ = deep_handle.emit("drawtool://open-model", target);
                    }
                }
            });

            if let Ok(cache_dir) = handle.path().app_cache_dir() {
                std::thread::spawn(move || {
                    commands::prune_cache_dir(&cache_dir, 2 * 1024 * 1024 * 1024);
                });
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::engine_ping,
            commands::import_3d_model,
            commands::load_edraw_cache,
            commands::project_view_binary,
            commands::project_view_ext,
            commands::read_ed2d_binary,
            commands::cancel_projection,
            commands::save_edraw_project,
            commands::open_edraw_project,
            commands::export_vector,
            commands::check_export_converters,
            commands::take_pending_launch_target,
            commands::read_text_file,
            commands::write_text_file,
            commands::save_template_to_project_folder,
            commands::list_project_folder_templates,
            commands::read_shade_binary,
        ])
        .run(tauri::generate_context!())
        .expect("error while running DrawTool Tauri application");
}
