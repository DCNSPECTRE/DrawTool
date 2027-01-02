#include "cad_engine/ipc_server.hpp"

#include "cad_engine/cache_io.hpp"
#include "cad_engine/model_importer.hpp"
#include "cad_engine/occt_compat.hpp"
#include "cad_engine/projection_pipeline.hpp"
#include "cad_engine/vector_exporter.hpp"
#include "ipc_generated.h"

#include <Standard_Failure.hxx>

#ifdef _WIN32
#include <windows.h>
#else
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>
#include <cerrno>
#include <csignal>
#endif

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <iostream>
#include <list>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <thread>
#include <unordered_map>
#include <vector>

namespace drawtool {
namespace {

struct EngineState {
  static constexpr size_t kMaxResidentModels = 2;
  ImporterRegistry registry;
  std::unordered_map<std::string, CachedScene> loaded_caches;
  std::unordered_map<std::string, std::shared_ptr<XcafScene>> live_scenes;
  std::list<std::string> lru_order;
  std::atomic<bool> cancel_flag{false};
  std::atomic<uint64_t> active_job_id{0};

  void touchLru(const std::string& key) {
    lru_order.remove(key);
    lru_order.push_front(key);
    while (lru_order.size() > kMaxResidentModels) {
      const std::string victim = std::move(lru_order.back());
      lru_order.pop_back();
      live_scenes.erase(victim);
      loaded_caches.erase(victim);
    }
  }
};

class LocalTransport {
 public:
  explicit LocalTransport(std::string endpoint) : endpoint_(std::move(endpoint)) {}
  ~LocalTransport() { closeAll(); }

  bool bindListen() {
#ifdef _WIN32
    return true;  // Named pipes create per-accept instance in acceptNext()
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
    return true;
#endif
  }

  bool acceptNext() {
    closeClient();
#ifdef _WIN32
    pipe_ = CreateNamedPipeA(
        endpoint_.c_str(), PIPE_ACCESS_DUPLEX,
        PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
        PIPE_UNLIMITED_INSTANCES, 65536, 65536, 0, nullptr);
    if (pipe_ == INVALID_HANDLE_VALUE) return false;
    if (!ConnectNamedPipe(pipe_, nullptr)) {
      if (GetLastError() != ERROR_PIPE_CONNECTED) {
        CloseHandle(pipe_);
        pipe_ = INVALID_HANDLE_VALUE;
        return false;
      }
    }
    return true;
#else
    for (;;) {
      client_fd_ = ::accept(listen_fd_, nullptr, nullptr);
      if (client_fd_ >= 0) return true;
      if (errno == EINTR) continue;
      return false;
    }
#endif
  }

  bool bindAndAccept() {
    return bindListen() && acceptNext();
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
      if (n < 0 && errno == EINTR) continue;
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
      if (n < 0 && errno == EINTR) continue;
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

  void closeClient() {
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
#endif
  }

  void closeAll() {
    closeClient();
#ifndef _WIN32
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

void pokeControlEndpoint(const std::string& ctl_endpoint) {
#ifdef _WIN32
  HANDLE h = CreateFileA(ctl_endpoint.c_str(), GENERIC_READ | GENERIC_WRITE, 0,
                         nullptr, OPEN_EXISTING, 0, nullptr);
  if (h != INVALID_HANDLE_VALUE) {
    CloseHandle(h);
  }
#else
  int fd = ::socket(AF_UNIX, SOCK_STREAM, 0);
  if (fd < 0) return;
  sockaddr_un addr{};
  addr.sun_family = AF_UNIX;
  if (ctl_endpoint.size() < sizeof(addr.sun_path)) {
    std::strncpy(addr.sun_path, ctl_endpoint.c_str(), sizeof(addr.sun_path) - 1);
    (void)::connect(fd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr));
  }
  ::close(fd);
#endif
}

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

void sendPong(LocalTransport& transport, uint64_t req_id) {
  flatbuffers::FlatBufferBuilder fbb(512);
  const std::string occt_ver = occt::versionString();
  const uint32_t threads = std::max(1u, std::thread::hardware_concurrency());
  auto pong = ipc::CreatePongResponseDirect(fbb, DRAWTOOL_ENGINE_VERSION,
                                            occt_ver.c_str(), threads);
  auto env = ipc::CreateIpcMessage(fbb, req_id, ipc::IpcBody_PongResponse,
                                   pong.Union());
  fbb.Finish(env);
  transport.writeFrame(fbb.GetBufferPointer(), fbb.GetSize());
}

void sendAck(LocalTransport& transport, uint64_t req_id) {
  flatbuffers::FlatBufferBuilder fbb(128);
  auto ack = ipc::CreateShutdownAck(fbb);
  auto env = ipc::CreateIpcMessage(fbb, req_id, ipc::IpcBody_ShutdownAck,
                                   ack.Union());
  fbb.Finish(env);
  transport.writeFrame(fbb.GetBufferPointer(), fbb.GetSize());
}

void sendProgress(LocalTransport& transport,
                  uint64_t job_id,
                  const std::string& stage,
                  float percent,
                  const std::string& message) {
  flatbuffers::FlatBufferBuilder fbb(256);
  auto ev = ipc::CreateProgressEventDirect(fbb, job_id, stage.c_str(), percent,
                                           message.c_str());
  auto env = ipc::CreateIpcMessage(fbb, job_id, ipc::IpcBody_ProgressEvent,
                                   ev.Union());
  fbb.Finish(env);
  transport.writeFrame(fbb.GetBufferPointer(), fbb.GetSize());
}

}  // namespace

int runIpcServer(const std::string& endpoint) {
#ifndef _WIN32
  std::signal(SIGPIPE, SIG_IGN);
#endif
  const std::string ctl_endpoint = endpoint + "-ctl";
  EngineState state;
  std::atomic<bool> ctl_stop{false};

  std::thread ctl_thread([&]() {
    LocalTransport ctl(ctl_endpoint);
    if (!ctl.bindListen()) {
      std::cerr << "cad-engine: failed to bind control endpoint: "
                << ctl_endpoint << std::endl;
      return;
    }
    std::vector<uint8_t> ctl_frame;
    while (!ctl_stop.load(std::memory_order_relaxed)) {
      if (!ctl.acceptNext()) continue;
      if (ctl_stop.load(std::memory_order_relaxed)) {
        ctl.closeClient();
        break;
      }
      if (ctl.readFrame(ctl_frame)) {
        flatbuffers::Verifier verifier(ctl_frame.data(), ctl_frame.size());
        if (ipc::VerifyIpcMessageBuffer(verifier)) {
          const auto* msg = ipc::GetIpcMessage(ctl_frame.data());
          const uint64_t req_id = msg->request_id();
          if (msg->body_type() == ipc::IpcBody_CancelJobRequest) {
            const auto* req = msg->body_as_CancelJobRequest();
            const uint64_t target_job = req ? req->job_id() : 0;
            const uint64_t active = state.active_job_id.load(std::memory_order_relaxed);
            if (target_job == 0 || target_job == active || active == 0) {
              state.cancel_flag.store(true, std::memory_order_relaxed);
            }
            sendAck(ctl, req_id);
          } else if (msg->body_type() == ipc::IpcBody_PingRequest) {
            sendPong(ctl, req_id);
          } else {
            sendError(ctl, req_id, -1, "Unsupported control channel request");
          }
        }
      }
      ctl.closeClient();
    }
  });

  struct CtlThreadGuard {
    std::atomic<bool>& stop_flag;
    std::string endpoint;
    std::thread& thread;
    ~CtlThreadGuard() {
      stop_flag.store(true, std::memory_order_relaxed);
      pokeControlEndpoint(endpoint);
      if (thread.joinable()) thread.join();
    }
  } ctl_guard{ctl_stop, ctl_endpoint, ctl_thread};

  LocalTransport transport(endpoint);
  if (!transport.bindAndAccept()) {
    std::cerr << "cad-engine: failed to bind/accept IPC endpoint: " << endpoint
              << std::endl;
    return 1;
  }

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
        sendPong(transport, req_id);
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

        state.active_job_id.store(req_id, std::memory_order_relaxed);
        state.cancel_flag.store(false, std::memory_order_relaxed);
        sendProgress(transport, req_id, "import", 0.0f, "Hashing model file...");

        std::array<uint8_t, 32> sha_bytes{};
        std::string sha_hex;
        if (!computeFileSha256(opts.source_path, sha_bytes, sha_hex)) {
          state.active_job_id.store(0, std::memory_order_relaxed);
          sendError(transport, req_id, -3, "Failed to hash input model file");
          break;
        }

        std::string cache_stem = sha_hex + "_v3";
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
          state.touchLru(cache_path_str);
          state.active_job_id.store(0, std::memory_order_relaxed);
          sendLoadedFromCached(it->second);
          break;
        }

        if (std::filesystem::exists(cache_path)) {
          auto cached = readSceneCache(cache_path);
          if (cached.ok) {
            auto [it, _] =
                state.loaded_caches.insert_or_assign(cache_path_str, std::move(cached.scene));
            state.touchLru(cache_path_str);
            state.active_job_id.store(0, std::memory_order_relaxed);
            sendLoadedFromCached(it->second);
            break;
          }
        }

        opts.precomputed_sha256 = sha_bytes;
        opts.precomputed_sha256_hex = sha_hex;
        auto last_imp_time = std::chrono::steady_clock::now();
        float last_imp_pct = -10.0f;
        opts.on_progress = [&](float pct, const std::string& pmsg) {
          const auto now = std::chrono::steady_clock::now();
          const auto dt_ms =
              std::chrono::duration_cast<std::chrono::milliseconds>(
                  now - last_imp_time)
                  .count();
          if (dt_ms >= 100 || (pct - last_imp_pct) >= 5.0f || pct >= 99.0f) {
            last_imp_time = now;
            last_imp_pct = pct;
            sendProgress(transport, req_id, "import", pct, pmsg);
          }
        };

        auto imported = state.registry.importFile(opts);
        if (!imported.ok) {
          state.active_job_id.store(0, std::memory_order_relaxed);
          sendError(transport, req_id, -3, imported.error_message);
          break;
        }

        CacheWriteOptions cw;
        cw.linear_deflection = opts.linear_deflection;
        cw.angular_deflection = opts.angular_deflection;

        CachedScene cached_scene;
        auto written = writeSceneCache(imported.scene, cache_path, cw, &cached_scene);
        if (!written.ok) {
          state.active_job_id.store(0, std::memory_order_relaxed);
          sendError(transport, req_id, -4, written.error_message);
          break;
        }

        // Retain resident XcafScene for on-demand Tier 2/3 HLR & zero-TKBO section views
        state.live_scenes[cache_path_str] =
            std::make_shared<XcafScene>(std::move(imported.scene));

        auto [it, _] =
            state.loaded_caches.insert_or_assign(cache_path_str, std::move(cached_scene));
        state.touchLru(cache_path_str);
        state.active_job_id.store(0, std::memory_order_relaxed);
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
        state.touchLru(cache_path_str);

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
        state.touchLru(cache_path_str);

        state.active_job_id.store(req_id, std::memory_order_relaxed);
        state.cancel_flag.store(false, std::memory_order_relaxed);
        // Emit immediate 0% ProgressEvent with real req_id so frontend cancel targets the active job
        sendProgress(transport, req_id, "project", 0.0f, "Starting projection...");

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
        if (req->source_path() && req->source_path()->size() > 0) {
          popts.source_path = std::filesystem::path(req->source_path()->str());
        }
        if (req->meta_json_path() && req->meta_json_path()->size() > 0) {
          popts.meta_json_path = std::filesystem::path(req->meta_json_path()->str());
        }
        if (req->hidden_node_ids()) {
          popts.hidden_node_ids.reserve(req->hidden_node_ids()->size());
          for (flatbuffers::uoffset_t i = 0; i < req->hidden_node_ids()->size(); ++i) {
            popts.hidden_node_ids.push_back(req->hidden_node_ids()->Get(i));
          }
        }

        popts.section.kind = static_cast<SectionKind>(req->section_kind());
        if (req->cutting_polyline() && req->cutting_polyline()->size() >= 4) {
          const auto* cp = req->cutting_polyline();
          const flatbuffers::uoffset_t pairs = cp->size() / 2;
          popts.section.cutting_polyline.reserve(pairs);
          for (flatbuffers::uoffset_t i = 0; i < pairs; ++i) {
            popts.section.cutting_polyline.push_back(
                {cp->Get(i * 2), cp->Get(i * 2 + 1)});
          }
        }
        if (req->section_parent_matrix() && req->section_parent_matrix()->size() == 16) {
          for (flatbuffers::uoffset_t i = 0; i < 16; ++i) {
            popts.section.parent_view_matrix[i] = req->section_parent_matrix()->Get(i);
          }
        }
        popts.section.flip = req->section_flip();
        popts.section.depth_mm = req->section_depth_mm();

        if (req->detail_clip() && req->detail_clip()->size() >= 3) {
          popts.detail_clip.enabled = req->detail_clip()->Get(2) > 1e-6;
          popts.detail_clip.center_x_mm = req->detail_clip()->Get(0);
          popts.detail_clip.center_y_mm = req->detail_clip()->Get(1);
          popts.detail_clip.radius_mm = req->detail_clip()->Get(2);
        }

        popts.break_view.axis = static_cast<BreakAxis>(req->break_axis());
        popts.break_view.gap_mm = req->break_gap_mm();
        if (req->break_intervals() && req->break_intervals()->size() >= 2) {
          const auto* bi = req->break_intervals();
          const flatbuffers::uoffset_t pairs = bi->size() / 2;
          popts.break_view.intervals.reserve(pairs);
          for (flatbuffers::uoffset_t i = 0; i < pairs; ++i) {
            popts.break_view.intervals.push_back({bi->Get(i * 2), bi->Get(i * 2 + 1)});
          }
        }

        const std::string out_ed2d = req->output_ed2d_path()->str();

        // Always attach live B-Rep scene when cached in RAM, and lazily rehydrate on
        // cache-only reopen whenever source_path exists so FastPreview Z-buffer HLR,
        // .shade companion generation, and section cuts stay accurate.
        std::shared_ptr<XcafScene> live_scene_ptr;
        if (auto lit = state.live_scenes.find(cache_path_str);
            lit != state.live_scenes.end()) {
          live_scene_ptr = lit->second;
        } else if (!popts.source_path.empty() &&
                   std::filesystem::exists(popts.source_path)) {
          sendProgress(transport, req_id, "rehydrate", 5.0f,
                       "Rehydrating B-Rep geometry from source model...");
          ImportOptions re_opts;
          re_opts.source_path = popts.source_path;
          if (!popts.meta_json_path.empty()) {
            re_opts.meta_json_path = popts.meta_json_path;
          }
          std::array<uint8_t, 32> hdr_sha{};
          std::copy(std::begin(it->second.header.source_sha256),
                    std::end(it->second.header.source_sha256),
                    hdr_sha.begin());
          static const char kHex[] = "0123456789abcdef";
          std::string hdr_hex;
          hdr_hex.reserve(64);
          for (uint8_t b : hdr_sha) {
            hdr_hex.push_back(kHex[(b >> 4) & 0xF]);
            hdr_hex.push_back(kHex[b & 0xF]);
          }
          re_opts.precomputed_sha256 = hdr_sha;
          re_opts.precomputed_sha256_hex = std::move(hdr_hex);
          auto re = state.registry.importFile(re_opts);
          if (re.ok) {
            live_scene_ptr = std::make_shared<XcafScene>(std::move(re.scene));
            state.live_scenes[cache_path_str] = live_scene_ptr;
          }
        }
        popts.live_scene = live_scene_ptr.get();

        auto last_progress_time = std::chrono::steady_clock::now();
        float last_progress_pct = -10.0f;
        popts.on_progress = [&](float pct, const std::string& pmsg) {
          const auto now = std::chrono::steady_clock::now();
          const auto dt_ms =
              std::chrono::duration_cast<std::chrono::milliseconds>(
                  now - last_progress_time)
                  .count();
          if (dt_ms >= 100 || (pct - last_progress_pct) >= 10.0f || pct >= 99.0f) {
            last_progress_time = now;
            last_progress_pct = pct;
            sendProgress(transport, req_id, "project", pct, pmsg);
          }
        };

        ProjectionResult proj;
        try {
          proj = projectSceneToEd2d(it->second, popts,
                                    std::filesystem::path(out_ed2d),
                                    state.cancel_flag);
        } catch (const Standard_Failure& ex) {
          state.active_job_id.store(0, std::memory_order_relaxed);
          sendError(transport, req_id, -6,
                    std::string("OCCT projection exception: ") +
                        (ex.GetMessageString() ? ex.GetMessageString() : "unknown"));
          break;
        } catch (const std::exception& ex) {
          state.active_job_id.store(0, std::memory_order_relaxed);
          sendError(transport, req_id, -6,
                    std::string("Projection exception: ") + ex.what());
          break;
        } catch (...) {
          state.active_job_id.store(0, std::memory_order_relaxed);
          sendError(transport, req_id, -6, "Unknown projection exception");
          break;
        }
        state.active_job_id.store(0, std::memory_order_relaxed);

        if (!proj.ok) {
          sendError(transport, req_id, -6, proj.error_message);
          break;
        }

        std::vector<double> bbox2d(proj.bbox_2d_mm.begin(), proj.bbox_2d_mm.end());
        flatbuffers::FlatBufferBuilder fbb(1024);
        auto ready = ipc::CreateProjectionReadyResponseDirect(
            fbb, out_ed2d.c_str(), proj.segment_count, &bbox2d, proj.elapsed_ms,
            proj.cut_loops_json.empty() ? nullptr : proj.cut_loops_json.c_str(),
            proj.cancelled);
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
        std::string_view overlay_view;
        if (req->overlay_json() && req->overlay_json()->size() > 0) {
          overlay_view = std::string_view(req->overlay_json()->c_str(),
                                          req->overlay_json()->size());
        }
        auto exp = exportEd2dToVector(
            std::filesystem::path(req->ed2d_path()->str()),
            static_cast<VectorFormat>(req->format()),
            std::filesystem::path(req->output_path()->str()),
            overlay_view);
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
        sendAck(transport, req_id);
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
