use crate::ipc_generated::drawtool::ipc as fb;
use serde::Serialize;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum IpcError {
    #[error("IPC I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("Invalid FlatBuffers frame: {0}")]
    FlatBuffers(#[from] flatbuffers::InvalidFlatbuffer),
    #[error("Engine error ({code}): {message}")]
    Engine { code: i32, message: String },
    #[error("Unexpected IPC response variant")]
    UnexpectedResponse,
    #[error("Timed out connecting to cad-engine IPC endpoint: {0}")]
    ConnectTimeout(String),
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnginePongInfo {
    pub engine_version: String,
    pub occt_version: String,
    pub thread_count: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineModelInfo {
    pub cache_path: String,
    pub source_sha256: String,
    pub node_count: u32,
    pub proto_count: u32,
    pub instance_count: u32,
    pub edge_count: u32,
    pub bbox_mm: Vec<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineProjectionInfo {
    pub ed2d_path: String,
    pub segment_count: u32,
    pub bbox_2d_mm: Vec<f64>,
    pub elapsed_ms: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineExportInfo {
    pub output_path: String,
    pub bytes_written: u64,
}

pub enum LocalStream {
    #[cfg(unix)]
    Unix(std::os::unix::net::UnixStream),
    #[cfg(windows)]
    Pipe(std::fs::File),
}

impl Read for LocalStream {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        match self {
            #[cfg(unix)]
            LocalStream::Unix(s) => s.read(buf),
            #[cfg(windows)]
            LocalStream::Pipe(f) => f.read(buf),
        }
    }
}

impl Write for LocalStream {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        match self {
            #[cfg(unix)]
            LocalStream::Unix(s) => s.write(buf),
            #[cfg(windows)]
            LocalStream::Pipe(f) => f.write(buf),
        }
    }

    fn flush(&mut self) -> std::io::Result<()> {
        match self {
            #[cfg(unix)]
            LocalStream::Unix(s) => s.flush(),
            #[cfg(windows)]
            LocalStream::Pipe(f) => f.flush(),
        }
    }
}

pub struct IpcClient {
    stream: LocalStream,
    next_id: AtomicU64,
}

impl IpcClient {
    pub fn connect_with_retry(endpoint: &str, timeout: Duration) -> Result<Self, IpcError> {
        let deadline = Instant::now() + timeout;
        loop {
            match Self::try_connect(endpoint) {
                Ok(stream) => {
                    return Ok(Self {
                        stream,
                        next_id: AtomicU64::new(1),
                    });
                }
                Err(_) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(25));
                }
                Err(_) => {
                    return Err(IpcError::ConnectTimeout(endpoint.to_string()));
                }
            }
        }
    }

    fn try_connect(endpoint: &str) -> std::io::Result<LocalStream> {
        #[cfg(unix)]
        {
            let stream = std::os::unix::net::UnixStream::connect(endpoint)?;
            Ok(LocalStream::Unix(stream))
        }
        #[cfg(windows)]
        {
            let file = std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(endpoint)?;
            Ok(LocalStream::Pipe(file))
        }
    }

    fn send_and_recv(&mut self, payload: &[u8]) -> Result<Vec<u8>, IpcError> {
        let len_le = (payload.len() as u32).to_le_bytes();
        self.stream.write_all(&len_le)?;
        self.stream.write_all(payload)?;
        self.stream.flush()?;

        let mut hdr = [0u8; 4];
        self.stream.read_exact(&mut hdr)?;
        let resp_len = u32::from_le_bytes(hdr) as usize;
        if resp_len == 0 || resp_len > 64 * 1024 * 1024 {
            return Err(IpcError::UnexpectedResponse);
        }
        let mut resp = vec![0u8; resp_len];
        self.stream.read_exact(&mut resp)?;
        Ok(resp)
    }

    pub fn ping(&mut self) -> Result<EnginePongInfo, IpcError> {
        let req_id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let mut fbb = flatbuffers::FlatBufferBuilder::with_capacity(128);
        let req = fb::PingRequest::create(&mut fbb, &fb::PingRequestArgs {});
        let env = fb::IpcMessage::create(
            &mut fbb,
            &fb::IpcMessageArgs {
                request_id: req_id,
                body_type: fb::IpcBody::PingRequest,
                body: Some(req.as_union_value()),
            },
        );
        fbb.finish(env, None);

        let resp_bytes = self.send_and_recv(fbb.finished_data())?;
        let msg = fb::root_as_ipc_message(&resp_bytes)?;
        match msg.body_type() {
            fb::IpcBody::PongResponse => {
                let p = msg.body_as_pong_response().ok_or(IpcError::UnexpectedResponse)?;
                Ok(EnginePongInfo {
                    engine_version: p.engine_version().unwrap_or_default().to_string(),
                    occt_version: p.occt_version().unwrap_or_default().to_string(),
                    thread_count: p.thread_count(),
                })
            }
            fb::IpcBody::ErrorResponse => {
                let e = msg.body_as_error_response().ok_or(IpcError::UnexpectedResponse)?;
                Err(IpcError::Engine {
                    code: e.code(),
                    message: e.message().unwrap_or("unknown").to_string(),
                })
            }
            _ => Err(IpcError::UnexpectedResponse),
        }
    }

    pub fn import_model(
        &mut self,
        source_path: &str,
        meta_json_path: Option<&str>,
        cache_dir: &str,
    ) -> Result<EngineModelInfo, IpcError> {
        let req_id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let mut fbb = flatbuffers::FlatBufferBuilder::with_capacity(512);
        let src = fbb.create_string(source_path);
        let meta = meta_json_path.map(|m| fbb.create_string(m));
        let cdir = fbb.create_string(cache_dir);
        let req = fb::ImportModelRequest::create(
            &mut fbb,
            &fb::ImportModelRequestArgs {
                source_path: Some(src),
                meta_json_path: meta,
                cache_dir: Some(cdir),
                linear_deflection: 0.5,
                angular_deflection: 0.5,
            },
        );
        let env = fb::IpcMessage::create(
            &mut fbb,
            &fb::IpcMessageArgs {
                request_id: req_id,
                body_type: fb::IpcBody::ImportModelRequest,
                body: Some(req.as_union_value()),
            },
        );
        fbb.finish(env, None);

        let resp_bytes = self.send_and_recv(fbb.finished_data())?;
        let msg = fb::root_as_ipc_message(&resp_bytes)?;
        match msg.body_type() {
            fb::IpcBody::ModelLoadedResponse => {
                let m = msg
                    .body_as_model_loaded_response()
                    .ok_or(IpcError::UnexpectedResponse)?;
                let bbox_mm = m
                    .bbox_mm()
                    .map(|v| v.iter().collect())
                    .unwrap_or_else(|| vec![0.0; 6]);
                Ok(EngineModelInfo {
                    cache_path: m.cache_path().unwrap_or_default().to_string(),
                    source_sha256: m.source_sha256().unwrap_or_default().to_string(),
                    node_count: m.node_count(),
                    proto_count: m.proto_count(),
                    instance_count: m.instance_count(),
                    edge_count: m.edge_count(),
                    bbox_mm,
                })
            }
            fb::IpcBody::ErrorResponse => {
                let e = msg.body_as_error_response().ok_or(IpcError::UnexpectedResponse)?;
                Err(IpcError::Engine {
                    code: e.code(),
                    message: e.message().unwrap_or("unknown").to_string(),
                })
            }
            _ => Err(IpcError::UnexpectedResponse),
        }
    }

    pub fn project_view(
        &mut self,
        cache_path: &str,
        view_id: u32,
        view_matrix: &[f64],
        z_cut_enabled: bool,
        z_min_mm: f64,
        z_max_mm: f64,
        output_ed2d_path: &str,
    ) -> Result<EngineProjectionInfo, IpcError> {
        let req_id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let mut fbb = flatbuffers::FlatBufferBuilder::with_capacity(512);
        let cp = fbb.create_string(cache_path);
        let out = fbb.create_string(output_ed2d_path);
        let mat = fbb.create_vector(view_matrix);
        let zcut = fb::ZCutPlane::new(z_cut_enabled, z_min_mm, z_max_mm);
        let req = fb::ProjectViewRequest::create(
            &mut fbb,
            &fb::ProjectViewRequestArgs {
                cache_path: Some(cp),
                view_id,
                mode: fb::ProjectionMode::FastPreview,
                view_matrix: Some(mat),
                z_cut: Some(&zcut),
                output_ed2d_path: Some(out),
                ..Default::default()
            },
        );
        let env = fb::IpcMessage::create(
            &mut fbb,
            &fb::IpcMessageArgs {
                request_id: req_id,
                body_type: fb::IpcBody::ProjectViewRequest,
                body: Some(req.as_union_value()),
            },
        );
        fbb.finish(env, None);

        let resp_bytes = self.send_and_recv(fbb.finished_data())?;
        let msg = fb::root_as_ipc_message(&resp_bytes)?;
        match msg.body_type() {
            fb::IpcBody::ProjectionReadyResponse => {
                let r = msg
                    .body_as_projection_ready_response()
                    .ok_or(IpcError::UnexpectedResponse)?;
                let bbox_2d_mm = r
                    .bbox_2d_mm()
                    .map(|v| v.iter().collect())
                    .unwrap_or_else(|| vec![0.0; 4]);
                Ok(EngineProjectionInfo {
                    ed2d_path: r.ed2d_path().unwrap_or_default().to_string(),
                    segment_count: r.segment_count(),
                    bbox_2d_mm,
                    elapsed_ms: r.elapsed_ms(),
                })
            }
            fb::IpcBody::ErrorResponse => {
                let e = msg.body_as_error_response().ok_or(IpcError::UnexpectedResponse)?;
                Err(IpcError::Engine {
                    code: e.code(),
                    message: e.message().unwrap_or("unknown").to_string(),
                })
            }
            _ => Err(IpcError::UnexpectedResponse),
        }
    }

    pub fn export_vector(
        &mut self,
        ed2d_path: &str,
        format: &str,
        output_path: &str,
    ) -> Result<EngineExportInfo, IpcError> {
        let req_id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let mut fbb = flatbuffers::FlatBufferBuilder::with_capacity(256);
        let ed = fbb.create_string(ed2d_path);
        let out = fbb.create_string(output_path);
        let fmt = match format.to_ascii_lowercase().as_str() {
            "svg" => fb::ExportFormat::Svg,
            "pdf" => fb::ExportFormat::Pdf,
            _ => fb::ExportFormat::Dxf,
        };
        let req = fb::ExportVectorRequest::create(
            &mut fbb,
            &fb::ExportVectorRequestArgs {
                ed2d_path: Some(ed),
                format: fmt,
                output_path: Some(out),
                ..Default::default()
            },
        );
        let env = fb::IpcMessage::create(
            &mut fbb,
            &fb::IpcMessageArgs {
                request_id: req_id,
                body_type: fb::IpcBody::ExportVectorRequest,
                body: Some(req.as_union_value()),
            },
        );
        fbb.finish(env, None);

        let resp_bytes = self.send_and_recv(fbb.finished_data())?;
        let msg = fb::root_as_ipc_message(&resp_bytes)?;
        match msg.body_type() {
            fb::IpcBody::VectorExportedResponse => {
                let r = msg
                    .body_as_vector_exported_response()
                    .ok_or(IpcError::UnexpectedResponse)?;
                Ok(EngineExportInfo {
                    output_path: r.output_path().unwrap_or_default().to_string(),
                    bytes_written: r.bytes_written(),
                })
            }
            fb::IpcBody::ErrorResponse => {
                let e = msg.body_as_error_response().ok_or(IpcError::UnexpectedResponse)?;
                Err(IpcError::Engine {
                    code: e.code(),
                    message: e.message().unwrap_or("unknown").to_string(),
                })
            }
            _ => Err(IpcError::UnexpectedResponse),
        }
    }

    pub fn shutdown(&mut self) -> Result<(), IpcError> {
        let req_id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let mut fbb = flatbuffers::FlatBufferBuilder::with_capacity(64);
        let req = fb::ShutdownRequest::create(&mut fbb, &fb::ShutdownRequestArgs {});
        let env = fb::IpcMessage::create(
            &mut fbb,
            &fb::IpcMessageArgs {
                request_id: req_id,
                body_type: fb::IpcBody::ShutdownRequest,
                body: Some(req.as_union_value()),
            },
        );
        fbb.finish(env, None);
        let _ = self.send_and_recv(fbb.finished_data())?;
        Ok(())
    }
}
