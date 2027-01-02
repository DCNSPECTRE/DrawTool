use crate::ipc_client::{
    EngineExportInfo, EngineModelInfo, EnginePongInfo, EngineProjectionInfo, IpcClient, IpcError,
    ProjectViewRequestParams, ProjectionProgressDto,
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
        let candidate = std::env::temp_dir()
            .join(format!("dt-{pid}-{short_id}.sock"))
            .to_string_lossy()
            .into_owned();
        // Reserve room for "-ctl" suffix under macOS 104-byte sockaddr_un::sun_path limit
        if candidate.len() + 4 >= 100 {
            format!("/tmp/dt-{pid}-{short_id}.sock")
        } else {
            candidate
        }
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
        let deadline = std::time::Instant::now() + Duration::from_millis(500);
        loop {
            match self.child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) if std::time::Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(20));
                }
                _ => {
                    let _ = self.child.kill();
                    let _ = self.child.wait();
                    break;
                }
            }
        }
        #[cfg(unix)]
        {
            let _ = std::fs::remove_file(&self.endpoint);
            let _ = std::fs::remove_file(format!("{}-ctl", self.endpoint));
        }
    }
}

pub struct SidecarManager {
    session: Mutex<Option<SidecarSession>>,
    active_endpoint: Mutex<Option<String>>,
}

impl SidecarManager {
    pub fn new() -> Self {
        Self {
            session: Mutex::new(None),
            active_endpoint: Mutex::new(None),
        }
    }

    fn spawn_session(&self) -> Result<SidecarSession, SidecarError> {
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
            #[cfg(target_os = "linux")]
            {
                let mut paths = existing_dirs.clone();
                if let Some(cur) = std::env::var_os("LD_LIBRARY_PATH") {
                    paths.extend(std::env::split_paths(&cur));
                }
                if let Ok(joined) = std::env::join_paths(paths) {
                    cmd.env("LD_LIBRARY_PATH", joined);
                }
            }
        }

        let mut child = cmd.spawn()?;
        let client = match IpcClient::connect_with_retry(&endpoint, Duration::from_secs(5)) {
            Ok(c) => c,
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(err.into());
            }
        };
        *self.active_endpoint.lock().unwrap_or_else(|e| e.into_inner()) = Some(endpoint.clone());
        Ok(SidecarSession {
            child,
            client,
            endpoint,
        })
    }

    fn ensure_live_session(
        &self,
        guard: &mut Option<SidecarSession>,
    ) -> Result<(), SidecarError> {
        let dead = if let Some(sess) = guard.as_mut() {
            matches!(sess.child.try_wait(), Ok(Some(_)))
        } else {
            true
        };
        if dead {
            if let Some(old) = guard.take() {
                drop(old);
            }
            let fresh = self.spawn_session()?;
            *guard = Some(fresh);
        }
        Ok(())
    }

    fn with_client<F, T>(&self, mut f: F) -> Result<T, SidecarError>
    where
        F: FnMut(&mut IpcClient) -> Result<T, IpcError>,
    {
        let mut guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
        self.ensure_live_session(&mut guard)?;
        let res = f(&mut guard.as_mut().expect("session initialized").client);
        match res {
            Err(IpcError::Io(_)) => {
                // Auto-recover once from a crashed sidecar on lightweight calls
                *guard = None;
                *self.active_endpoint.lock().unwrap_or_else(|e| e.into_inner()) = None;
                let fresh = self.spawn_session()?;
                *guard = Some(fresh);
                Ok(f(&mut guard.as_mut().expect("session restarted").client)?)
            }
            other => Ok(other?),
        }
    }

    fn with_client_no_retry<F, T>(&self, f: F) -> Result<T, SidecarError>
    where
        F: FnOnce(&mut IpcClient) -> Result<T, IpcError>,
    {
        let mut guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
        self.ensure_live_session(&mut guard)?;
        let res = f(&mut guard.as_mut().expect("session initialized").client);
        if matches!(res, Err(IpcError::Io(_))) {
            // Clear dead session so the next request spawns fresh without repeating an OOM job
            *guard = None;
            *self.active_endpoint.lock().unwrap_or_else(|e| e.into_inner()) = None;
        }
        Ok(res?)
    }

    pub fn ping(&self) -> Result<EnginePongInfo, SidecarError> {
        self.with_client(|c| c.ping())
    }

    #[allow(dead_code)]
    pub fn import_model(
        &self,
        source_path: &str,
        meta_json_path: Option<&str>,
        cache_dir: &str,
    ) -> Result<EngineModelInfo, SidecarError> {
        self.import_model_with_progress(source_path, meta_json_path, cache_dir, |_| {})
    }

    pub fn import_model_with_progress<F>(
        &self,
        source_path: &str,
        meta_json_path: Option<&str>,
        cache_dir: &str,
        on_progress: F,
    ) -> Result<EngineModelInfo, SidecarError>
    where
        F: FnMut(ProjectionProgressDto),
    {
        self.with_client_no_retry(|c| {
            c.import_model_with_progress(source_path, meta_json_path, cache_dir, on_progress)
        })
    }

    pub fn load_cache(&self, cache_path: &str) -> Result<EngineModelInfo, SidecarError> {
        self.with_client(|c| c.load_cache(cache_path))
    }

    #[allow(clippy::too_many_arguments)]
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
        self.with_client_no_retry(|c| {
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

    pub fn project_view_ext<F>(
        &self,
        params: &ProjectViewRequestParams<'_>,
        on_progress: F,
    ) -> Result<EngineProjectionInfo, SidecarError>
    where
        F: FnMut(ProjectionProgressDto),
    {
        self.with_client_no_retry(|c| c.project_view_ext(params, on_progress))
    }

    /// Sends CancelJobRequest over the dedicated <endpoint>-ctl channel without
    /// acquiring `self.session`, preventing deadlocks during long HLR jobs.
    pub fn cancel_job(&self, job_id: u64) -> Result<bool, SidecarError> {
        let ep_opt = self
            .active_endpoint
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        match ep_opt {
            Some(ep) => Ok(IpcClient::send_cancel_to_ctl(&ep, job_id)?),
            None => Ok(false),
        }
    }

    pub fn export_vector(
        &self,
        ed2d_path: &str,
        format: &str,
        output_path: &str,
        overlay_json: Option<&str>,
    ) -> Result<EngineExportInfo, SidecarError> {
        self.with_client(|c| c.export_vector(ed2d_path, format, output_path, overlay_json))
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

    #[test]
    fn live_sidecar_ctl_cancel_smoke_test() {
        if resolve_sidecar_binary().is_err() {
            return;
        }
        let mgr = SidecarManager::new();
        let _pong = mgr.ping().expect("sidecar ping failed");
        let cancelled = mgr.cancel_job(999).expect("ctl cancel failed");
        assert!(cancelled);
        // Sidecar remains healthy after control-channel cancel
        let pong2 = mgr.ping().expect("sidecar ping after cancel failed");
        assert_eq!(pong2.engine_version, "0.1.0");
    }
}
