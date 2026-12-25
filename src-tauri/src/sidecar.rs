use crate::ipc_client::{
    EngineExportInfo, EngineModelInfo, EnginePongInfo, EngineProjectionInfo, IpcClient, IpcError,
};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;
use thiserror::Error;
use uuid::Uuid;

#[derive(Debug, Error)]
pub enum SidecarError {
    #[error("Unable to locate cad-engine sidecar binary")]
    BinaryNotFound,
    #[error("Failed to spawn cad-engine: {0}")]
    Spawn(#[from] std::io::Error),
    #[error("IPC failure: {0}")]
    Ipc(#[from] IpcError),
}

fn current_target_triple() -> &'static str {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        "aarch64-apple-darwin"
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        "x86_64-apple-darwin"
    }
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        "x86_64-pc-windows-msvc"
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        "x86_64-unknown-linux-gnu"
    }
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    {
        "aarch64-unknown-linux-gnu"
    }
}

pub fn resolve_sidecar_binary() -> Result<PathBuf, SidecarError> {
    let exe_suffix = if cfg!(windows) { ".exe" } else { "" };
    let plain_name = format!("cad-engine{exe_suffix}");
    let triple_name = format!("cad-engine-{}{exe_suffix}", current_target_triple());

    if let Ok(current_exe) = std::env::current_exe() {
        if let Some(dir) = current_exe.parent() {
            let candidate_plain = dir.join(&plain_name);
            if candidate_plain.exists() {
                return Ok(candidate_plain);
            }
            let candidate_triple = dir.join(&triple_name);
            if candidate_triple.exists() {
                return Ok(candidate_triple);
            }
        }
    }

    let dev_bin = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("binaries")
        .join(&triple_name);
    if dev_bin.exists() {
        return Ok(dev_bin);
    }

    Err(SidecarError::BinaryNotFound)
}

fn build_ipc_endpoint() -> String {
    let short_id = &Uuid::new_v4().simple().to_string()[..8];
    let pid = std::process::id();
    #[cfg(windows)]
    {
        format!(r"\\.\pipe\dt-{pid}-{short_id}")
    }
    #[cfg(unix)]
    {
        std::env::temp_dir()
            .join(format!("dt-{pid}-{short_id}.sock"))
            .to_string_lossy()
            .into_owned()
    }
}

struct SidecarSession {
    child: Child,
    client: IpcClient,
    endpoint: String,
}

impl Drop for SidecarSession {
    fn drop(&mut self) {
        let _ = self.client.shutdown();
        let _ = self.child.wait();
        #[cfg(unix)]
        {
            let _ = std::fs::remove_file(&self.endpoint);
        }
    }
}

pub struct SidecarManager {
    session: Mutex<Option<SidecarSession>>,
}

impl SidecarManager {
    pub fn new() -> Self {
        Self {
            session: Mutex::new(None),
        }
    }

    fn with_client<F, T>(&self, f: F) -> Result<T, SidecarError>
    where
        F: FnOnce(&mut IpcClient) -> Result<T, IpcError>,
    {
        let mut guard = self.session.lock().expect("sidecar mutex poisoned");
        if guard.is_none() {
            let bin = resolve_sidecar_binary()?;
            let endpoint = build_ipc_endpoint();
            let mut cmd = Command::new(&bin);
            cmd.arg("--ipc-endpoint")
                .arg(&endpoint)
                .stdin(Stdio::null())
                .stdout(Stdio::inherit())
                .stderr(Stdio::inherit());

            let mut lib_dirs: Vec<PathBuf> = Vec::new();
            if let Some(bin_dir) = bin.parent() {
                lib_dirs.push(bin_dir.to_path_buf());
                lib_dirs.push(bin_dir.join("resources").join("libs"));
                if let Some(parent) = bin_dir.parent() {
                    lib_dirs.push(parent.join("Resources").join("resources").join("libs"));
                    lib_dirs.push(parent.join("Resources").join("libs"));
                }
            }
            lib_dirs.push(
                PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                    .join("resources")
                    .join("libs"),
            );
            let existing_dirs: Vec<PathBuf> =
                lib_dirs.into_iter().filter(|d| d.exists()).collect();

            if !existing_dirs.is_empty() {
                #[cfg(windows)]
                {
                    let mut paths = existing_dirs.clone();
                    if let Some(cur) = std::env::var_os("PATH") {
                        paths.extend(std::env::split_paths(&cur));
                    }
                    if let Ok(joined) = std::env::join_paths(paths) {
                        cmd.env("PATH", joined);
                    }
                }
                #[cfg(target_os = "macos")]
                {
                    let mut paths = existing_dirs.clone();
                    if let Some(cur) = std::env::var_os("DYLD_LIBRARY_PATH") {
                        paths.extend(std::env::split_paths(&cur));
                    }
                    if let Ok(joined) = std::env::join_paths(paths) {
                        cmd.env("DYLD_LIBRARY_PATH", joined);
                    }
                }
            }

            let child = cmd.spawn()?;

            let client = IpcClient::connect_with_retry(&endpoint, Duration::from_secs(5))?;
            *guard = Some(SidecarSession {
                child,
                client,
                endpoint,
            });
        }

        let session = guard.as_mut().expect("session initialized");
        Ok(f(&mut session.client)?)
    }

    pub fn ping(&self) -> Result<EnginePongInfo, SidecarError> {
        self.with_client(|c| c.ping())
    }

    pub fn import_model(
        &self,
        source_path: &str,
        meta_json_path: Option<&str>,
        cache_dir: &str,
    ) -> Result<EngineModelInfo, SidecarError> {
        self.with_client(|c| c.import_model(source_path, meta_json_path, cache_dir))
    }

    pub fn project_view(
        &self,
        cache_path: &str,
        view_id: u32,
        view_matrix: &[f64],
        z_cut_enabled: bool,
        z_min_mm: f64,
        z_max_mm: f64,
        output_ed2d_path: &str,
    ) -> Result<EngineProjectionInfo, SidecarError> {
        self.with_client(|c| {
            c.project_view(
                cache_path,
                view_id,
                view_matrix,
                z_cut_enabled,
                z_min_mm,
                z_max_mm,
                output_ed2d_path,
            )
        })
    }

    pub fn export_vector(
        &self,
        ed2d_path: &str,
        format: &str,
        output_path: &str,
    ) -> Result<EngineExportInfo, SidecarError> {
        self.with_client(|c| c.export_vector(ed2d_path, format, output_path))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_sidecar_ping_smoke_test() {
        if resolve_sidecar_binary().is_err() {
            return;
        }
        let mgr = SidecarManager::new();
        let pong = mgr.ping().expect("sidecar ping failed");
        assert_eq!(pong.engine_version, "0.1.0");
        assert!(!pong.occt_version.is_empty());
        assert!(pong.thread_count >= 1);
    }
}
