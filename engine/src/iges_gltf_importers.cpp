#include "cad_engine/model_importer.hpp"

#include <IGESCAFControl_Reader.hxx>
#include <Interface_Static.hxx>
#include <Message_ProgressRange.hxx>
#include <TCollection_AsciiString.hxx>
#include <TCollection_ExtendedString.hxx>
#include <TDocStd_Document.hxx>
#include <XCAFApp_Application.hxx>

#if DRAWTOOL_HAS_GLTF
#include <RWGltf_CafReader.hxx>
#endif

#ifdef _WIN32
#include <windows.h>
#else
#include <sys/wait.h>
#include <unistd.h>
#endif

#include <algorithm>
#include <atomic>
#include <cctype>
#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <sstream>
#include <string>
#include <vector>

namespace drawtool {

ImportResult populateSceneFromXcafDoc(const Handle(TDocStd_Document)& doc,
                                      const ImportOptions& options);
std::unique_ptr<IModelImporter> makeStepImporter();

namespace {

class IgesImporter final : public IModelImporter {
 public:
  bool supportsExtension(const std::string& lower_ext) const override {
    return lower_ext == ".iges" || lower_ext == ".igs";
  }

  ImportResult importModel(const ImportOptions& options) const override {
    ImportResult res;
    if (!std::filesystem::exists(options.source_path)) {
      res.error_message = "IGES file does not exist: " + options.source_path.string();
      return res;
    }

    Interface_Static::SetCVal("xstep.cascade.unit", "MM");
    Handle(XCAFApp_Application) app = XCAFApp_Application::GetApplication();
    Handle(TDocStd_Document) doc;
    app->NewDocument(TCollection_ExtendedString("MDTV-XCAF"), doc);

    IGESCAFControl_Reader reader;
    reader.SetColorMode(Standard_True);
    reader.SetNameMode(Standard_True);
    reader.SetLayerMode(Standard_True);

    const std::string path_str = options.source_path.string();
    if (reader.ReadFile(path_str.c_str()) != IFSelect_RetDone ||
        !reader.Transfer(doc)) {
      app->Close(doc);
      res.error_message = "IGESCAFControl_Reader failed on file: " + path_str;
      return res;
    }

    res = populateSceneFromXcafDoc(doc, options);
    app->Close(doc);
    return res;
  }
};

class GltfImporter final : public IModelImporter {
 public:
  bool supportsExtension(const std::string& lower_ext) const override {
    return lower_ext == ".gltf" || lower_ext == ".glb";
  }

  ImportResult importModel(const ImportOptions& options) const override {
    ImportResult res;
#if DRAWTOOL_HAS_GLTF
    if (!std::filesystem::exists(options.source_path)) {
      res.error_message = "glTF file does not exist: " + options.source_path.string();
      return res;
    }

    Handle(XCAFApp_Application) app = XCAFApp_Application::GetApplication();
    Handle(TDocStd_Document) doc;
    app->NewDocument(TCollection_ExtendedString("MDTV-XCAF"), doc);

    RWGltf_CafReader reader;
    reader.SetDocument(doc);
    reader.SetSystemLengthUnit(0.001);
    const std::string path_str = options.source_path.string();
    if (!reader.Perform(TCollection_AsciiString(path_str.c_str()),
                        Message_ProgressRange())) {
      app->Close(doc);
      res.error_message = "RWGltf_CafReader::Perform failed on file: " + path_str;
      return res;
    }

    res = populateSceneFromXcafDoc(doc, options);
    app->Close(doc);
#else
    (void)options;
    res.error_message =
        "OCCT in this build lacks TKDEGLTF/TKRWMesh glTF support";
#endif
    return res;
  }
};

struct TempFileGuard {
  std::filesystem::path path;
  ~TempFileGuard() {
    if (!path.empty()) {
      std::error_code ec;
      std::filesystem::remove(path, ec);
    }
  }
};

bool isExecutableFile(const std::filesystem::path& p) {
  std::error_code ec;
  if (!std::filesystem::is_regular_file(p, ec)) return false;
#ifdef _WIN32
  return true;
#else
  return ::access(p.c_str(), X_OK) == 0;
#endif
}

std::filesystem::path findIfcConvertExecutable() {
  if (const char* env_bin = std::getenv("DRAWTOOL_IFCCONVERT_BIN");
      env_bin != nullptr && env_bin[0] != '\0') {
    std::filesystem::path candidate(env_bin);
    if (isExecutableFile(candidate)) {
      return candidate;
    }
    return {};
  }

  const char* path_env = std::getenv("PATH");
  if (!path_env || path_env[0] == '\0') return {};

#ifdef _WIN32
  constexpr char kSep = ';';
  const char* kExeName = "IfcConvert.exe";
#else
  constexpr char kSep = ':';
  const char* kExeName = "IfcConvert";
#endif

  std::istringstream iss(path_env);
  std::string dir;
  while (std::getline(iss, dir, kSep)) {
    if (dir.empty()) continue;
    std::filesystem::path candidate = std::filesystem::path(dir) / kExeName;
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }
  return {};
}

#ifdef _WIN32
std::string quoteWindowsArg(const std::string& arg) {
  if (arg.find_first_of(" \t\"") == std::string::npos && !arg.empty()) {
    return arg;
  }
  std::string out = "\"";
  size_t backslashes = 0;
  for (char ch : arg) {
    if (ch == '\\') {
      ++backslashes;
    } else if (ch == '"') {
      out.append(backslashes * 2 + 1, '\\');
      out.push_back('"');
      backslashes = 0;
    } else {
      out.append(backslashes, '\\');
      backslashes = 0;
      out.push_back(ch);
    }
  }
  out.append(backslashes * 2, '\\');
  out.push_back('"');
  return out;
}
#endif

int runIfcConvertProcess(const std::filesystem::path& exe_path,
                         const std::filesystem::path& input_ifc,
                         const std::filesystem::path& output_step,
                         std::string& out_error) {
#ifdef _WIN32
  std::string cmdline = quoteWindowsArg(exe_path.string()) + " " +
                        quoteWindowsArg(input_ifc.string()) + " " +
                        quoteWindowsArg(output_step.string());
  std::vector<char> mutable_cmd(cmdline.begin(), cmdline.end());
  mutable_cmd.push_back('\0');

  STARTUPINFOA si{};
  si.cb = sizeof(si);
  PROCESS_INFORMATION pi{};
  if (!CreateProcessA(exe_path.string().c_str(), mutable_cmd.data(), nullptr,
                      nullptr, FALSE, CREATE_NO_WINDOW, nullptr, nullptr, &si,
                      &pi)) {
    out_error = "Failed to launch IfcConvert process (Win32 error " +
                std::to_string(GetLastError()) + ")";
    return -1;
  }
  WaitForSingleObject(pi.hProcess, INFINITE);
  DWORD exit_code = 1;
  GetExitCodeProcess(pi.hProcess, &exit_code);
  CloseHandle(pi.hThread);
  CloseHandle(pi.hProcess);
  return static_cast<int>(exit_code);
#else
  const std::string exe_str = exe_path.string();
  const std::string in_str = input_ifc.string();
  const std::string out_str = output_step.string();
  pid_t pid = ::fork();
  if (pid < 0) {
    out_error = "fork() failed while launching IfcConvert";
    return -1;
  }
  if (pid == 0) {
    char* argv[] = {
        const_cast<char*>(exe_str.c_str()),
        const_cast<char*>(in_str.c_str()),
        const_cast<char*>(out_str.c_str()),
        nullptr,
    };
    ::execv(exe_str.c_str(), argv);
    ::_exit(127);
  }
  int status = 0;
  if (::waitpid(pid, &status, 0) < 0) {
    out_error = "waitpid() failed for IfcConvert";
    return -1;
  }
  if (WIFEXITED(status)) {
    return WEXITSTATUS(status);
  }
  out_error = "IfcConvert terminated abnormally";
  return -1;
#endif
}

class IfcConvertImporter final : public IModelImporter {
 public:
  bool supportsExtension(const std::string& lower_ext) const override {
    return lower_ext == ".ifc";
  }

  ImportResult importModel(const ImportOptions& options) const override {
    ImportResult res;
    if (!std::filesystem::exists(options.source_path)) {
      res.error_message = "IFC file does not exist: " + options.source_path.string();
      return res;
    }

    const std::filesystem::path exe = findIfcConvertExecutable();
    if (exe.empty()) {
      res.error_message =
          "Optional IFC import requires IfcConvert (IfcOpenShell CLI) on PATH "
          "or DRAWTOOL_IFCCONVERT_BIN. Install IfcConvert or convert to STEP.";
      return res;
    }

    static std::atomic<uint64_t> seq{0};
    const auto stamp =
        std::chrono::steady_clock::now().time_since_epoch().count();
#ifdef _WIN32
    const unsigned long pid = static_cast<unsigned long>(GetCurrentProcessId());
#else
    const unsigned long pid = static_cast<unsigned long>(::getpid());
#endif
    const std::filesystem::path tmp_step =
        std::filesystem::temp_directory_path() /
        ("drawtool_ifc_" + std::to_string(pid) + "_" + std::to_string(stamp) +
         "_" + std::to_string(++seq) + ".step");
    TempFileGuard guard{tmp_step};

    std::string proc_err;
    const int rc = runIfcConvertProcess(exe, options.source_path, tmp_step, proc_err);
    if (rc != 0) {
      res.error_message =
          !proc_err.empty()
              ? proc_err
              : ("IfcConvert failed with exit code " + std::to_string(rc) +
                 " on " + options.source_path.filename().string());
      return res;
    }

    std::error_code ec;
    if (!std::filesystem::exists(tmp_step, ec) ||
        std::filesystem::file_size(tmp_step, ec) == 0) {
      res.error_message = "IfcConvert exited 0 but produced no STEP output";
      return res;
    }

    ImportOptions step_opts = options;
    step_opts.source_path = tmp_step;
    if (!step_opts.precomputed_sha256.has_value()) {
      std::array<uint8_t, 32> sha_bytes{};
      std::string sha_hex;
      if (computeFileSha256(options.source_path, sha_bytes, sha_hex)) {
        step_opts.precomputed_sha256 = sha_bytes;
        step_opts.precomputed_sha256_hex = sha_hex;
      }
    }
    return makeStepImporter()->importModel(step_opts);
  }
};

std::string toLowerAscii(std::string s) {
  std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) {
    return static_cast<char>(std::tolower(c));
  });
  return s;
}

}  // namespace

ImporterRegistry::ImporterRegistry() {
  importers_.push_back(makeStepImporter());
  importers_.push_back(std::make_unique<IgesImporter>());
  importers_.push_back(std::make_unique<GltfImporter>());
  importers_.push_back(std::make_unique<IfcConvertImporter>());
}

ImportResult ImporterRegistry::importFile(const ImportOptions& options) const {
  const std::string ext = toLowerAscii(options.source_path.extension().string());
  for (const auto& importer : importers_) {
    if (importer->supportsExtension(ext)) {
      return importer->importModel(options);
    }
  }
  ImportResult unsupported;
  unsupported.error_message = "Unsupported 3D model extension: " + ext;
  return unsupported;
}

}  // namespace drawtool
