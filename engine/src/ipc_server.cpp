#include "cad_engine/ipc_server.hpp"

#include "cad_engine/cache_io.hpp"
#include "cad_engine/model_importer.hpp"
#include "cad_engine/occt_compat.hpp"
#include "cad_engine/projection_pipeline.hpp"
#include "cad_engine/vector_exporter.hpp"
#include "ipc_generated.h"

#ifdef _WIN32
#include <windows.h>
#else
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>
#endif

#include <atomic>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <iostream>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

namespace drawtool {
namespace {

struct EngineState {
  ImporterRegistry registry;
  std::unordered_map<std::string, CachedScene> loaded_caches;
  std::atomic<bool> cancel_flag{false};
};

class LocalTransport {
 public:
  explicit LocalTransport(std::string endpoint) : endpoint_(std::move(endpoint)) {}
  ~LocalTransport() { closeAll(); }

  bool bindAndAccept() {
#ifdef _WIN32
    pipe_ = CreateNamedPipeA(
        endpoint_.c_str(), PIPE_ACCESS_DUPLEX,
        PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT, 1, 65536, 65536, 0,
        nullptr);
    if (pipe_ == INVALID_HANDLE_VALUE) return false;
    if (!ConnectNamedPipe(pipe_, nullptr)) {
      if (GetLastError() != ERROR_PIPE_CONNECTED) return false;
    }
    return true;
#else
    std::error_code ec;
    std::filesystem::remove(endpoint_, ec);
    listen_fd_ = ::socket(AF_UNIX, SOCK_STREAM, 0);
    if (listen_fd_ < 0) return false;

    sockaddr_un addr{};
    addr.sun_family = AF_UNIX;
    if (endpoint_.size() >= sizeof(addr.sun_path)) return false;
    std::strncpy(addr.sun_path, endpoint_.c_str(), sizeof(addr.sun_path) - 1);

    if (::bind(listen_fd_, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) < 0) {
      return false;
    }
    if (::listen(listen_fd_, 4) < 0) {
      return false;
    }
    client_fd_ = ::accept(listen_fd_, nullptr, nullptr);
    return client_fd_ >= 0;
#endif
  }

  bool readExact(uint8_t* dst, size_t len) {
    size_t done = 0;
    while (done < len) {
#ifdef _WIN32
      DWORD chunk = 0;
      if (!ReadFile(pipe_, dst + done, static_cast<DWORD>(len - done), &chunk,
                    nullptr) ||
          chunk == 0) {
        return false;
      }
      done += chunk;
#else
      ssize_t n = ::recv(client_fd_, dst + done, len - done, 0);
      if (n <= 0) return false;
      done += static_cast<size_t>(n);
#endif
    }
    return true;
  }

  bool writeExact(const uint8_t* src, size_t len) {
    size_t done = 0;
    while (done < len) {
#ifdef _WIN32
      DWORD chunk = 0;
      if (!WriteFile(pipe_, src + done, static_cast<DWORD>(len - done), &chunk,
                     nullptr) ||
          chunk == 0) {
        return false;
      }
      done += chunk;
#else
      ssize_t n = ::send(client_fd_, src + done, len - done, 0);
      if (n <= 0) return false;
      done += static_cast<size_t>(n);
#endif
    }
    return true;
  }

  bool readFrame(std::vector<uint8_t>& out) {
    uint8_t hdr[4]{};
    if (!readExact(hdr, 4)) return false;
    const uint32_t len = static_cast<uint32_t>(hdr[0]) |
                         (static_cast<uint32_t>(hdr[1]) << 8u) |
                         (static_cast<uint32_t>(hdr[2]) << 16u) |
                         (static_cast<uint32_t>(hdr[3]) << 24u);
    if (len == 0 || len > (64u * 1024u * 1024u)) return false;
    out.resize(len);
    return readExact(out.data(), len);
  }

  bool writeFrame(const uint8_t* payload, uint32_t len) {
    uint8_t hdr[4]{
        static_cast<uint8_t>(len & 0xFFu),
        static_cast<uint8_t>((len >> 8u) & 0xFFu),
        static_cast<uint8_t>((len >> 16u) & 0xFFu),
        static_cast<uint8_t>((len >> 24u) & 0xFFu),
    };
    return writeExact(hdr, 4) && writeExact(payload, len);
  }

  void closeAll() {
#ifdef _WIN32
    if (pipe_ != INVALID_HANDLE_VALUE) {
      FlushFileBuffers(pipe_);
      DisconnectNamedPipe(pipe_);
      CloseHandle(pipe_);
      pipe_ = INVALID_HANDLE_VALUE;
    }
#else
    if (client_fd_ >= 0) {
      ::close(client_fd_);
      client_fd_ = -1;
    }
    if (listen_fd_ >= 0) {
      ::close(listen_fd_);
      listen_fd_ = -1;
    }
    std::error_code ec;
    std::filesystem::remove(endpoint_, ec);
#endif
  }

 private:
  std::string endpoint_;
#ifdef _WIN32
  HANDLE pipe_ = INVALID_HANDLE_VALUE;
#else
  int listen_fd_ = -1;
  int client_fd_ = -1;
#endif
};

void sendError(LocalTransport& transport,
               uint64_t req_id,
               int32_t code,
               const std::string& message) {
  flatbuffers::FlatBufferBuilder fbb(512);
  auto err = ipc::CreateErrorResponseDirect(fbb, code, message.c_str());
  auto env = ipc::CreateIpcMessage(fbb, req_id, ipc::IpcBody_ErrorResponse,
                                   err.Union());
  fbb.Finish(env);
  transport.writeFrame(fbb.GetBufferPointer(), fbb.GetSize());
}

}  // namespace

int runIpcServer(const std::string& endpoint) {
  LocalTransport transport(endpoint);
  if (!transport.bindAndAccept()) {
    std::cerr << "cad-engine: failed to bind/accept IPC endpoint: " << endpoint
              << std::endl;
    return 1;
  }

  EngineState state;
  std::vector<uint8_t> frame;
  while (transport.readFrame(frame)) {
    flatbuffers::Verifier verifier(frame.data(), frame.size());
    if (!ipc::VerifyIpcMessageBuffer(verifier)) {
      sendError(transport, 0, -1, "Invalid FlatBuffers IpcMessage payload");
      continue;
    }

    const auto* msg = ipc::GetIpcMessage(frame.data());
    const uint64_t req_id = msg->request_id();

    switch (msg->body_type()) {
      case ipc::IpcBody_PingRequest: {
        flatbuffers::FlatBufferBuilder fbb(512);
        const std::string occt_ver = occt::versionString();
        const uint32_t threads = std::max(1u, std::thread::hardware_concurrency());
        auto pong = ipc::CreatePongResponseDirect(fbb, DRAWTOOL_ENGINE_VERSION,
                                                  occt_ver.c_str(), threads);
        auto env = ipc::CreateIpcMessage(fbb, req_id, ipc::IpcBody_PongResponse,
                                         pong.Union());
        fbb.Finish(env);
        transport.writeFrame(fbb.GetBufferPointer(), fbb.GetSize());
        break;
      }

      case ipc::IpcBody_ImportModelRequest: {
        const auto* req = msg->body_as_ImportModelRequest();
        if (!req || !req->source_path() || !req->cache_dir()) {
          sendError(transport, req_id, -2, "Missing required import parameters");
          break;
        }
        ImportOptions opts;
        opts.source_path = std::filesystem::path(req->source_path()->str());
        if (req->meta_json_path() && req->meta_json_path()->size() > 0) {
          opts.meta_json_path = std::filesystem::path(req->meta_json_path()->str());
        }
        opts.linear_deflection = req->linear_deflection();
        opts.angular_deflection = req->angular_deflection();

        if (!std::filesystem::exists(opts.source_path)) {
          sendError(transport, req_id, -3,
                    "Model file does not exist: " + opts.source_path.string());
          break;
        }

        std::array<uint8_t, 32> sha_bytes{};
        std::string sha_hex;
        if (!computeFileSha256(opts.source_path, sha_bytes, sha_hex)) {
          sendError(transport, req_id, -3, "Failed to hash input model file");
          break;
        }

        std::string cache_stem = sha_hex + "_v2";
        if (opts.meta_json_path.has_value() && !opts.meta_json_path->empty() &&
            std::filesystem::exists(*opts.meta_json_path)) {
          std::array<uint8_t, 32> meta_bytes{};
          std::string meta_hex;
          if (computeFileSha256(*opts.meta_json_path, meta_bytes, meta_hex) &&
              meta_hex.size() >= 8) {
            cache_stem += "_" + meta_hex.substr(0, 8);
          }
        }

        const std::filesystem::path cache_dir(req->cache_dir()->str());
        const std::filesystem::path cache_path =
            cache_dir / (cache_stem + ".edrawcache");
        const std::string cache_path_str = cache_path.string();

        auto sendLoadedFromCached = [&](const CachedScene& scene_ref) {
          const auto& h = scene_ref.header;
          std::vector<double> bbox_vec{h.bbox_min[0], h.bbox_min[1], h.bbox_min[2],
                                       h.bbox_max[0], h.bbox_max[1], h.bbox_max[2]};
          flatbuffers::FlatBufferBuilder fbb(1024);
          auto loaded = ipc::CreateModelLoadedResponseDirect(
              fbb, cache_path_str.c_str(), sha_hex.c_str(), h.node_count,
              h.proto_count, h.instance_count, h.edge_count, &bbox_vec);
          auto env = ipc::CreateIpcMessage(
              fbb, req_id, ipc::IpcBody_ModelLoadedResponse, loaded.Union());
          fbb.Finish(env);
          transport.writeFrame(fbb.GetBufferPointer(), fbb.GetSize());
        };

        if (auto it = state.loaded_caches.find(cache_path_str);
            it != state.loaded_caches.end()) {
          sendLoadedFromCached(it->second);
          break;
        }

        if (std::filesystem::exists(cache_path)) {
          auto cached = readSceneCache(cache_path);
          if (cached.ok) {
            auto [it, _] =
                state.loaded_caches.insert_or_assign(cache_path_str, std::move(cached.scene));
            sendLoadedFromCached(it->second);
            break;
          }
        }

        opts.precomputed_sha256 = sha_bytes;
        opts.precomputed_sha256_hex = sha_hex;

        auto imported = state.registry.importFile(opts);
        if (!imported.ok) {
          sendError(transport, req_id, -3, imported.error_message);
          break;
        }

        CacheWriteOptions cw;
        cw.linear_deflection = opts.linear_deflection;
        cw.angular_deflection = opts.angular_deflection;

        CachedScene cached_scene;
        auto written = writeSceneCache(imported.scene, cache_path, cw, &cached_scene);
        if (!written.ok) {
          sendError(transport, req_id, -4, written.error_message);
          break;
        }

        auto [it, _] =
            state.loaded_caches.insert_or_assign(cache_path_str, std::move(cached_scene));
        sendLoadedFromCached(it->second);
        break;
      }

      case ipc::IpcBody_LoadCacheRequest: {
        const auto* req = msg->body_as_LoadCacheRequest();
        if (!req || !req->cache_path()) {
          sendError(transport, req_id, -2, "Missing cache_path");
          break;
        }
        const std::string cache_path_str = req->cache_path()->str();
        auto cached = readSceneCache(std::filesystem::path(cache_path_str));
        if (!cached.ok) {
          sendError(transport, req_id, -5, cached.error_message);
          break;
        }
        const auto& h = cached.scene.header;
        std::vector<double> bbox_vec{h.bbox_min[0], h.bbox_min[1], h.bbox_min[2],
                                     h.bbox_max[0], h.bbox_max[1], h.bbox_max[2]};
        const uint32_t nc = h.node_count;
        const uint32_t pc = h.proto_count;
        const uint32_t ic = h.instance_count;
        const uint32_t ec = h.edge_count;
        state.loaded_caches[cache_path_str] = std::move(cached.scene);

        flatbuffers::FlatBufferBuilder fbb(1024);
        auto loaded = ipc::CreateModelLoadedResponseDirect(
            fbb, cache_path_str.c_str(), "", nc, pc, ic, ec, &bbox_vec);
        auto env = ipc::CreateIpcMessage(
            fbb, req_id, ipc::IpcBody_ModelLoadedResponse, loaded.Union());
        fbb.Finish(env);
        transport.writeFrame(fbb.GetBufferPointer(), fbb.GetSize());
        break;
      }

      case ipc::IpcBody_ProjectViewRequest: {
        const auto* req = msg->body_as_ProjectViewRequest();
        if (!req || !req->cache_path() || !req->output_ed2d_path()) {
          sendError(transport, req_id, -2, "Missing ProjectViewRequest paths");
          break;
        }
        const std::string cache_path_str = req->cache_path()->str();
        auto it = state.loaded_caches.find(cache_path_str);
        if (it == state.loaded_caches.end()) {
          auto cached = readSceneCache(std::filesystem::path(cache_path_str));
          if (!cached.ok) {
            sendError(transport, req_id, -5, cached.error_message);
            break;
          }
          it = state.loaded_caches
                   .emplace(cache_path_str, std::move(cached.scene))
                   .first;
        }

        state.cancel_flag.store(false, std::memory_order_relaxed);
        ProjectionOptions popts;
        popts.view_id = req->view_id();
        popts.tier = static_cast<ProjectionTier>(req->mode());
        if (req->view_matrix() && req->view_matrix()->size() == 16) {
          for (flatbuffers::uoffset_t i = 0; i < 16; ++i) {
            popts.view_matrix[i] = req->view_matrix()->Get(i);
          }
        }
        if (req->z_cut()) {
          popts.z_cut.enabled = req->z_cut()->enabled();
          popts.z_cut.z_min_mm = req->z_cut()->z_min_mm();
          popts.z_cut.z_max_mm = req->z_cut()->z_max_mm();
        }

        const std::string out_ed2d = req->output_ed2d_path()->str();
        auto proj = projectSceneToEd2d(it->second, popts,
                                       std::filesystem::path(out_ed2d),
                                       state.cancel_flag);
        if (!proj.ok) {
          sendError(transport, req_id, -6, proj.error_message);
          break;
        }

        std::vector<double> bbox2d(proj.bbox_2d_mm.begin(), proj.bbox_2d_mm.end());
        flatbuffers::FlatBufferBuilder fbb(512);
        auto ready = ipc::CreateProjectionReadyResponseDirect(
            fbb, out_ed2d.c_str(), proj.segment_count, &bbox2d, proj.elapsed_ms);
        auto env = ipc::CreateIpcMessage(
            fbb, req_id, ipc::IpcBody_ProjectionReadyResponse, ready.Union());
        fbb.Finish(env);
        transport.writeFrame(fbb.GetBufferPointer(), fbb.GetSize());
        break;
      }

      case ipc::IpcBody_CancelJobRequest: {
        state.cancel_flag.store(true, std::memory_order_relaxed);
        break;
      }

      case ipc::IpcBody_ExportVectorRequest: {
        const auto* req = msg->body_as_ExportVectorRequest();
        if (!req || !req->ed2d_path() || !req->output_path()) {
          sendError(transport, req_id, -2, "Missing ExportVectorRequest paths");
          break;
        }
        auto exp = exportEd2dToVector(
            std::filesystem::path(req->ed2d_path()->str()),
            static_cast<VectorFormat>(req->format()),
            std::filesystem::path(req->output_path()->str()));
        if (!exp.ok) {
          sendError(transport, req_id, -7, exp.error_message);
          break;
        }
        flatbuffers::FlatBufferBuilder fbb(512);
        auto done = ipc::CreateVectorExportedResponseDirect(
            fbb, req->output_path()->c_str(), exp.bytes_written);
        auto env = ipc::CreateIpcMessage(
            fbb, req_id, ipc::IpcBody_VectorExportedResponse, done.Union());
        fbb.Finish(env);
        transport.writeFrame(fbb.GetBufferPointer(), fbb.GetSize());
        break;
      }

      case ipc::IpcBody_ShutdownRequest: {
        flatbuffers::FlatBufferBuilder fbb(128);
        auto ack = ipc::CreateShutdownAck(fbb);
        auto env = ipc::CreateIpcMessage(fbb, req_id, ipc::IpcBody_ShutdownAck,
                                         ack.Union());
        fbb.Finish(env);
        transport.writeFrame(fbb.GetBufferPointer(), fbb.GetSize());
        return 0;
      }

      default:
        sendError(transport, req_id, -1, "Unsupported IpcBody request variant");
        break;
    }
  }

  return 0;
}

}  // namespace drawtool
