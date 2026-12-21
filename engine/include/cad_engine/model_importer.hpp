#pragma once

#include "xcaf_scene.hpp"

#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace drawtool {

struct ImportOptions {
  std::filesystem::path source_path;
  std::optional<std::filesystem::path> meta_json_path;
  std::optional<std::array<uint8_t, 32>> precomputed_sha256;
  std::string precomputed_sha256_hex;
  double linear_deflection = 0.5;
  double angular_deflection = 0.5;
  std::function<void(float percent, const std::string& message)> on_progress;
};

struct ImportResult {
  bool ok = false;
  std::string error_message;
  XcafScene scene;
};

class IModelImporter {
 public:
  virtual ~IModelImporter() = default;
  virtual bool supportsExtension(const std::string& lower_ext) const = 0;
  virtual ImportResult importModel(const ImportOptions& options) const = 0;
};

class ImporterRegistry {
 public:
  ImporterRegistry();
  ImportResult importFile(const ImportOptions& options) const;

 private:
  std::vector<std::unique_ptr<IModelImporter>> importers_;
};

}  // namespace drawtool
