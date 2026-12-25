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

#include <algorithm>
#include <cctype>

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
    reader.SetSystemLengthUnit(1.0);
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

class IfcImporterPlaceholder final : public IModelImporter {
 public:
  bool supportsExtension(const std::string& lower_ext) const override {
    return lower_ext == ".ifc";
  }

  ImportResult importModel(const ImportOptions& options) const override {
    ImportResult res;
    res.error_message =
        "IFC ingestion (" + options.source_path.filename().string() +
        ") is scheduled for Phase 2 via dynamically linked IfcOpenShell plugin.";
    return res;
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
  importers_.push_back(std::make_unique<IfcImporterPlaceholder>());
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
