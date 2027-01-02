#include "cad_engine/model_importer.hpp"
#include "cad_engine/occt_compat.hpp"

#include <Bnd_Box.hxx>
#include <BRepBndLib.hxx>
#include <Interface_Static.hxx>
#include <Standard_Failure.hxx>
#include <Standard_Version.hxx>
#if OCC_VERSION_HEX >= 0x070500
#include <Message_ProgressIndicator.hxx>
#include <Message_ProgressRange.hxx>
#endif
#include <STEPCAFControl_Reader.hxx>
#include <TCollection_AsciiString.hxx>
#include <TCollection_ExtendedString.hxx>
#include <TCollection_HAsciiString.hxx>
#include <TDataStd_Name.hxx>
#include <TDataStd_TreeNode.hxx>
#include <TDF_Label.hxx>
#include <TDF_LabelSequence.hxx>
#include <TDF_Tool.hxx>
#include <TDocStd_Document.hxx>
#include <TopExp_Explorer.hxx>
#include <TopLoc_Location.hxx>
#include <XCAFApp_Application.hxx>
#include <XCAFDoc.hxx>
#include <XCAFDoc_ColorTool.hxx>
#include <XCAFDoc_DocumentTool.hxx>
#include <XCAFDoc_LayerTool.hxx>
#include <XCAFDoc_MaterialTool.hxx>
#include <XCAFDoc_ShapeTool.hxx>
#include <gp_Trsf.hxx>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cstring>
#include <fstream>
#include <functional>
#include <iomanip>
#include <sstream>
#include <unordered_map>

namespace drawtool {
namespace {

// Self-contained SHA-256 so /engine requires zero OpenSSL dependency across macOS/Windows/Linux.
class Sha256 {
 public:
  void update(const uint8_t* data, size_t len) {
    size_t offset = 0;
    if (block_len_ > 0) {
      const size_t fill = std::min(64 - block_len_, len);
      std::memcpy(block_ + block_len_, data, fill);
      block_len_ += fill;
      offset += fill;
      if (block_len_ == 64) {
        compress();
        bit_len_ += 512;
        block_len_ = 0;
      }
    }
    while (len - offset >= 64) {
      std::memcpy(block_, data + offset, 64);
      compress();
      bit_len_ += 512;
      offset += 64;
    }
    const size_t rem = len - offset;
    if (rem > 0) {
      std::memcpy(block_, data + offset, rem);
      block_len_ = rem;
    }
  }

  std::array<uint8_t, 32> digest() {
    uint64_t total_bits = bit_len_ + static_cast<uint64_t>(block_len_) * 8ULL;
    block_[block_len_++] = 0x80;
    if (block_len_ > 56) {
      while (block_len_ < 64) block_[block_len_++] = 0;
      compress();
      block_len_ = 0;
    }
    while (block_len_ < 56) block_[block_len_++] = 0;
    for (int i = 7; i >= 0; --i) {
      block_[56 + (7 - i)] = static_cast<uint8_t>((total_bits >> (i * 8)) & 0xFFu);
    }
    compress();

    std::array<uint8_t, 32> out{};
    for (size_t i = 0; i < 8; ++i) {
      out[i * 4 + 0] = static_cast<uint8_t>((state_[i] >> 24) & 0xFFu);
      out[i * 4 + 1] = static_cast<uint8_t>((state_[i] >> 16) & 0xFFu);
      out[i * 4 + 2] = static_cast<uint8_t>((state_[i] >> 8) & 0xFFu);
      out[i * 4 + 3] = static_cast<uint8_t>(state_[i] & 0xFFu);
    }
    return out;
  }

 private:
  void compress() {
    static constexpr uint32_t kK[64] = {
        0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u, 0x3956c25bu, 0x59f111f1u,
        0x923f82a4u, 0xab1c5ed5u, 0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u,
        0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u, 0xe49b69c1u, 0xefbe4786u,
        0x0fc19dc6u, 0x240ca1ccu, 0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
        0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u, 0xc6e00bf3u, 0xd5a79147u,
        0x06ca6351u, 0x14292967u, 0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u,
        0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u, 0xa2bfe8a1u, 0xa81a664bu,
        0xc24b8b70u, 0xc76c51a3u, 0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
        0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u, 0x391c0cb3u, 0x4ed8aa4au,
        0x5b9cca4fu, 0x682e6ff3u, 0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u,
        0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u};

    uint32_t w[64]{};
    for (int i = 0; i < 16; ++i) {
      w[i] = (static_cast<uint32_t>(block_[i * 4 + 0]) << 24) |
             (static_cast<uint32_t>(block_[i * 4 + 1]) << 16) |
             (static_cast<uint32_t>(block_[i * 4 + 2]) << 8) |
             static_cast<uint32_t>(block_[i * 4 + 3]);
    }
    auto rotr = [](uint32_t x, uint32_t n) { return (x >> n) | (x << (32 - n)); };
    for (int i = 16; i < 64; ++i) {
      uint32_t s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >> 3);
      uint32_t s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >> 10);
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }

    uint32_t a = state_[0], b = state_[1], c = state_[2], d = state_[3];
    uint32_t e = state_[4], f = state_[5], g = state_[6], h = state_[7];
    for (int i = 0; i < 64; ++i) {
      uint32_t S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      uint32_t ch = (e & f) ^ ((~e) & g);
      uint32_t temp1 = h + S1 + ch + kK[i] + w[i];
      uint32_t S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
      uint32_t temp2 = S0 + maj;
      h = g;
      g = f;
      f = e;
      e = d + temp1;
      d = c;
      c = b;
      b = a;
      a = temp1 + temp2;
    }
    state_[0] += a;
    state_[1] += b;
    state_[2] += c;
    state_[3] += d;
    state_[4] += e;
    state_[5] += f;
    state_[6] += g;
    state_[7] += h;
  }

  uint32_t state_[8]{0x6a09e667u, 0xbb67ae85u, 0x3c6ef372u, 0xa54ff53au,
                     0x510e527fu, 0x9b05688cu, 0x1f83d9abu, 0x5be0cd19u};
  uint8_t block_[64]{};
  size_t block_len_ = 0;
  uint64_t bit_len_ = 0;
};

std::string readLabelName(const TDF_Label& label) {
  Handle(TDataStd_Name) name_attr;
  if (label.FindAttribute(TDataStd_Name::GetID(), name_attr)) {
    TCollection_AsciiString ascii(name_attr->Get());
    return std::string(ascii.ToCString());
  }
  return {};
}

std::string readLabelEntry(const TDF_Label& label) {
  TCollection_AsciiString entry;
  TDF_Tool::Entry(label, entry);
  return std::string(entry.ToCString());
}

uint32_t resolveLabelColor(const Handle(XCAFDoc_ColorTool)& color_tool,
                           const TDF_Label& label,
                           uint32_t fallback_rgba) {
  if (color_tool.IsNull()) return fallback_rgba;
  Quantity_Color col;
  if (color_tool->GetColor(label, XCAFDoc_ColorSurf, col) ||
      color_tool->GetColor(label, XCAFDoc_ColorGen, col) ||
      color_tool->GetColor(label, XCAFDoc_ColorCurv, col)) {
    return occt::packSrgbColor(col, 255);
  }
  return fallback_rgba;
}

std::string resolveLabelLayer(const Handle(XCAFDoc_LayerTool)& layer_tool,
                              const TDF_Label& label,
                              const std::string& fallback_layer) {
  if (layer_tool.IsNull()) return fallback_layer;
  auto layers = layer_tool->GetLayers(label);
  if (!layers.IsNull() && layers->Length() > 0) {
    TCollection_AsciiString ascii(layers->Value(1));
    if (ascii.Length() > 0) {
      return std::string(ascii.ToCString());
    }
  }
  return fallback_layer;
}

struct MaterialInfo {
  std::string name;
  std::string description;
};

MaterialInfo resolveLabelMaterial(const Handle(XCAFDoc_MaterialTool)& material_tool,
                                  const TDF_Label& label) {
  MaterialInfo info;
  if (material_tool.IsNull()) return info;
  try {
    TDF_Label mat_label;
    Handle(TDataStd_TreeNode) tree_node;
    if (label.FindAttribute(XCAFDoc::MaterialRefGUID(), tree_node) &&
        !tree_node.IsNull() && tree_node->HasFather()) {
      mat_label = tree_node->Father()->Label();
    } else if (material_tool->IsMaterial(label)) {
      mat_label = label;
    } else {
      return info;
    }

    Handle(TCollection_HAsciiString) mat_name;
    Handle(TCollection_HAsciiString) mat_desc;
    Standard_Real density = 0.0;
    Handle(TCollection_HAsciiString) dens_name;
    Handle(TCollection_HAsciiString) dens_val_type;
    if (material_tool->GetMaterial(mat_label, mat_name, mat_desc, density,
                                   dens_name, dens_val_type)) {
      if (!mat_name.IsNull() && mat_name->Length() > 0) {
        info.name = mat_name->ToCString();
      }
      if (!mat_desc.IsNull() && mat_desc->Length() > 0) {
        info.description = mat_desc->ToCString();
      }
    }
  } catch (const Standard_Failure&) {
    return {};
  }
  return info;
}

std::array<double, 16> trsfToRowMajor(const gp_Trsf& trsf) {
  return {
      trsf.Value(1, 1), trsf.Value(1, 2), trsf.Value(1, 3), trsf.Value(1, 4),
      trsf.Value(2, 1), trsf.Value(2, 2), trsf.Value(2, 3), trsf.Value(2, 4),
      trsf.Value(3, 1), trsf.Value(3, 2), trsf.Value(3, 3), trsf.Value(3, 4),
      0.0,              0.0,              0.0,              1.0,
  };
}

struct FusionMetaOverride {
  std::optional<uint32_t> rgba;
  bool suppressed = false;
  std::string full_path;
  std::string part_number;
  std::string description;
  std::string material;
  double mass_kg = 0.0;
  bool has_mass = false;
  std::map<std::string, std::string> custom_properties;
};

struct FusionMetaMap {
  std::unordered_map<std::string, FusionMetaOverride> by_full_path;
  std::unordered_map<std::string, FusionMetaOverride> by_name;

  const FusionMetaOverride* find(const std::string& full_path,
                                 const std::string& name) const {
    if (!full_path.empty()) {
      if (auto it = by_full_path.find(full_path); it != by_full_path.end()) {
        return &it->second;
      }
    }
    if (auto it = by_name.find(name); it != by_name.end()) {
      return &it->second;
    }
    return nullptr;
  }
};

FusionMetaMap loadFusionMetaOverrides(
    const std::optional<std::filesystem::path>& meta_path) {
  FusionMetaMap result;
  if (!meta_path.has_value() || meta_path->empty() ||
      !std::filesystem::exists(*meta_path)) {
    return result;
  }

  std::ifstream ifs(*meta_path);
  if (!ifs.is_open()) return result;

  try {
    nlohmann::json doc;
    ifs >> doc;
    if (doc.contains("occurrences") && doc["occurrences"].is_array()) {
      for (const auto& item : doc["occurrences"]) {
        if (!item.contains("name") || !item["name"].is_string()) continue;
        FusionMetaOverride ov;
        const std::string name = item["name"].get<std::string>();
        if (item.contains("fullPath") && item["fullPath"].is_string()) {
          ov.full_path = item["fullPath"].get<std::string>();
        }
        if (item.contains("suppressed") && item["suppressed"].is_boolean()) {
          ov.suppressed = item["suppressed"].get<bool>();
        }
        if (item.contains("rgb") && item["rgb"].is_array() && item["rgb"].size() >= 3) {
          uint32_t r = std::clamp(item["rgb"][0].get<int>(), 0, 255);
          uint32_t g = std::clamp(item["rgb"][1].get<int>(), 0, 255);
          uint32_t b = std::clamp(item["rgb"][2].get<int>(), 0, 255);
          uint32_t a = item["rgb"].size() >= 4
                           ? std::clamp(item["rgb"][3].get<int>(), 0, 255)
                           : 255u;
          ov.rgba = r | (g << 8u) | (b << 16u) | (a << 24u);
        }
        if (item.contains("partNumber") && item["partNumber"].is_string()) {
          ov.part_number = item["partNumber"].get<std::string>();
        }
        if (item.contains("description") && item["description"].is_string()) {
          ov.description = item["description"].get<std::string>();
        }
        if (item.contains("material") && item["material"].is_string()) {
          ov.material = item["material"].get<std::string>();
        }
        if (item.contains("massKg") && item["massKg"].is_number()) {
          ov.mass_kg = item["massKg"].get<double>();
          ov.has_mass = true;
        }
        if (item.contains("customProperties") && item["customProperties"].is_object()) {
          for (const auto& [k, v] : item["customProperties"].items()) {
            if (v.is_string()) {
              ov.custom_properties[k] = v.get<std::string>();
            } else if (v.is_number() || v.is_boolean()) {
              ov.custom_properties[k] = v.dump();
            }
          }
        }
        if (!ov.full_path.empty()) {
          result.by_full_path[ov.full_path] = ov;
        }
        if (result.by_name.find(name) == result.by_name.end()) {
          result.by_name[name] = std::move(ov);
        }
      }
    }
  } catch (...) {
    // Graceful fallback if optional Fusion metadata file is malformed
  }
  return result;
}

class XcafTraverser {
 public:
  XcafTraverser(const Handle(XCAFDoc_ShapeTool)& shape_tool,
                const Handle(XCAFDoc_ColorTool)& color_tool,
                const Handle(XCAFDoc_LayerTool)& layer_tool,
                const Handle(XCAFDoc_MaterialTool)& material_tool,
                const FusionMetaMap& overrides,
                XcafScene& scene)
      : shape_tool_(shape_tool),
        color_tool_(color_tool),
        layer_tool_(layer_tool),
        material_tool_(material_tool),
        overrides_(overrides),
        scene_(scene) {}

  void traverseRoot(const TDF_Label& label) {
    gp_Trsf identity;
    visit(label, format::kInvalidNodeId, identity, 0xFFD0D5DDu, "0", "");
  }

 private:
  uint32_t internLayer(const std::string& layer_name) {
    auto it = layer_ids_.find(layer_name);
    if (it != layer_ids_.end()) return it->second;
    uint32_t id = static_cast<uint32_t>(layer_ids_.size());
    layer_ids_[layer_name] = id;
    return id;
  }

  uint32_t internProto(const TDF_Label& proto_label, const TopoDS_Shape& shape) {
    std::string key = readLabelEntry(proto_label);
    auto it = proto_map_.find(key);
    if (it != proto_map_.end()) return it->second;

    uint32_t id = static_cast<uint32_t>(scene_.protos.size());
    ShapeProtoData proto;
    proto.proto_id = id;
    proto.shape_key = key;
    proto.shape = shape;

    Bnd_Box local_box;
    BRepBndLib::Add(shape, local_box, Standard_False);
    if (!local_box.IsVoid()) {
      Standard_Real xmin, ymin, zmin, xmax, ymax, zmax;
      local_box.Get(xmin, ymin, zmin, xmax, ymax, zmax);
      proto.local_bbox.expand(xmin, ymin, zmin);
      proto.local_bbox.expand(xmax, ymax, zmax);
    }

    scene_.protos.push_back(std::move(proto));
    proto_map_[key] = id;
    return id;
  }

  void visit(const TDF_Label& label,
             uint32_t parent_node_id,
             const gp_Trsf& parent_trsf,
             uint32_t inherited_rgba,
             const std::string& inherited_layer,
             const std::string& parent_path) {
    TopLoc_Location local_loc = XCAFDoc_ShapeTool::GetLocation(label);
    gp_Trsf current_trsf = parent_trsf * local_loc.Transformation();

    TDF_Label target_label = label;
    if (shape_tool_->IsReference(label)) {
      TDF_Label referred;
      if (shape_tool_->GetReferredShape(label, referred)) {
        target_label = referred;
      }
    }

    std::string name = readLabelName(label);
    if (name.empty()) {
      name = readLabelName(target_label);
    }
    if (name.empty()) {
      name = "Part_" + std::to_string(scene_.nodes.size() + 1);
    }

    const std::string full_path =
        parent_path.empty() ? name : (parent_path + "/" + name);

    uint32_t rgba = resolveLabelColor(color_tool_, label, inherited_rgba);
    if (rgba == inherited_rgba && target_label != label) {
      rgba = resolveLabelColor(color_tool_, target_label, inherited_rgba);
    }

    std::string layer = resolveLabelLayer(layer_tool_, label, inherited_layer);
    if (layer == inherited_layer && target_label != label) {
      layer = resolveLabelLayer(layer_tool_, target_label, inherited_layer);
    }

    MaterialInfo mat_info = resolveLabelMaterial(material_tool_, label);
    if (mat_info.name.empty() && mat_info.description.empty() && target_label != label) {
      mat_info = resolveLabelMaterial(material_tool_, target_label);
    }

    uint32_t flags = 0;
    if (shape_tool_->IsAssembly(target_label)) {
      flags |= format::kNodeFlagAssembly;
    }

    std::string bom_part_number;
    std::string bom_description = mat_info.description;
    std::string bom_material = mat_info.name;
    double bom_mass_kg = 0.0;
    std::map<std::string, std::string> custom_properties;
    if (const auto* ov = overrides_.find(full_path, name); ov != nullptr) {
      if (ov->rgba.has_value()) rgba = *ov->rgba;
      if (ov->suppressed) flags |= format::kNodeFlagSuppressed;
      if (!ov->part_number.empty()) bom_part_number = ov->part_number;
      if (!ov->description.empty()) bom_description = ov->description;
      if (!ov->material.empty()) bom_material = ov->material;
      if (ov->has_mass) bom_mass_kg = ov->mass_kg;
      custom_properties = ov->custom_properties;
    }

    uint32_t node_id = static_cast<uint32_t>(scene_.nodes.size());
    XcafNodeData node;
    node.node_id = node_id;
    node.parent_id = parent_node_id;
    node.name = name;
    node.layer = layer;
    node.rgba = rgba;
    node.flags = flags;
    node.entry_key = readLabelEntry(label);
    node.full_path = full_path;
    node.bom_part_number = std::move(bom_part_number);
    node.bom_description = std::move(bom_description);
    node.bom_material = std::move(bom_material);
    node.bom_mass_kg = bom_mass_kg;
    node.custom_properties = std::move(custom_properties);
    scene_.nodes.push_back(std::move(node));

    if ((flags & format::kNodeFlagSuppressed) != 0) {
      return;
    }

    if (shape_tool_->IsAssembly(target_label)) {
      TDF_LabelSequence components;
      shape_tool_->GetComponents(target_label, components, Standard_False);
      for (Standard_Integer i = 1; i <= components.Length(); ++i) {
        visit(components.Value(i), node_id, current_trsf, rgba, layer, full_path);
      }
      return;
    }

    TopoDS_Shape proto_shape;
    if (!XCAFDoc_ShapeTool::GetShape(target_label, proto_shape) || proto_shape.IsNull()) {
      return;
    }
    const std::string proto_key = readLabelEntry(target_label);
    if (rgba == inherited_rgba && !color_tool_.IsNull()) {
      auto fit = proto_fallback_rgba_.find(proto_key);
      if (fit != proto_fallback_rgba_.end()) {
        if (fit->second != 0) rgba = fit->second;
      } else {
        uint32_t found = 0;
        Quantity_Color shape_col;
        if (color_tool_->GetColor(proto_shape, XCAFDoc_ColorSurf, shape_col) ||
            color_tool_->GetColor(proto_shape, XCAFDoc_ColorGen, shape_col) ||
            color_tool_->GetColor(proto_shape, XCAFDoc_ColorCurv, shape_col)) {
          found = occt::packSrgbColor(shape_col, 255);
        } else {
          int checked_faces = 0;
          for (TopExp_Explorer fexp(proto_shape, TopAbs_FACE);
               fexp.More() && checked_faces < 32;
               fexp.Next(), ++checked_faces) {
            Quantity_Color face_col;
            if (color_tool_->GetColor(fexp.Current(), XCAFDoc_ColorSurf, face_col) ||
                color_tool_->GetColor(fexp.Current(), XCAFDoc_ColorGen, face_col)) {
              found = occt::packSrgbColor(face_col, 255);
              break;
            }
          }
        }
        proto_fallback_rgba_[proto_key] = found;
        if (found != 0) rgba = found;
      }
      scene_.nodes[node_id].rgba = rgba;
    }
    // Only compose the prototype's own location for referenced shapes; when target_label == label,
    // GetLocation(label) already supplied proto_shape's location in current_trsf.
    const gp_Trsf inst_trsf =
        (target_label != label && !proto_shape.Location().IsIdentity())
            ? (current_trsf * proto_shape.Location().Transformation())
            : current_trsf;
    TopoDS_Shape unlocated_shape = proto_shape.Located(TopLoc_Location());
    uint32_t proto_id = internProto(target_label, unlocated_shape);

    SceneInstanceData inst;
    inst.proto_id = proto_id;
    inst.node_id = node_id;
    inst.rgba = rgba;
    inst.layer_id = internLayer(layer);
    inst.matrix = trsfToRowMajor(inst_trsf);

    const BBox3D& lb = scene_.protos[proto_id].local_bbox;
    if (lb.valid) {
      const double* m = inst.matrix.data();
      for (int ix = 0; ix < 2; ++ix) {
        const double x = ix ? lb.max[0] : lb.min[0];
        for (int iy = 0; iy < 2; ++iy) {
          const double y = iy ? lb.max[1] : lb.min[1];
          for (int iz = 0; iz < 2; ++iz) {
            const double z = iz ? lb.max[2] : lb.min[2];
            scene_.bbox.expand(
                m[0] * x + m[1] * y + m[2] * z + m[3],
                m[4] * x + m[5] * y + m[6] * z + m[7],
                m[8] * x + m[9] * y + m[10] * z + m[11]);
          }
        }
      }
    }

    scene_.instances.push_back(std::move(inst));
  }

  Handle(XCAFDoc_ShapeTool) shape_tool_;
  Handle(XCAFDoc_ColorTool) color_tool_;
  Handle(XCAFDoc_LayerTool) layer_tool_;
  Handle(XCAFDoc_MaterialTool) material_tool_;
  const FusionMetaMap& overrides_;
  XcafScene& scene_;
  std::unordered_map<std::string, uint32_t> proto_map_;
  std::unordered_map<std::string, uint32_t> proto_fallback_rgba_;
  std::unordered_map<std::string, uint32_t> layer_ids_;
};

}  // namespace

bool computeFileSha256(const std::filesystem::path& path,
                       std::array<uint8_t, 32>& out_digest,
                       std::string& out_hex) {
  std::ifstream ifs(path, std::ios::binary);
  if (!ifs.is_open()) return false;
  Sha256 hasher;
  std::vector<uint8_t> buf(262144);
  while (ifs) {
    ifs.read(reinterpret_cast<char*>(buf.data()), static_cast<std::streamsize>(buf.size()));
    std::streamsize got = ifs.gcount();
    if (got > 0) {
      hasher.update(buf.data(), static_cast<size_t>(got));
    }
  }
  out_digest = hasher.digest();
  std::ostringstream oss;
  for (uint8_t b : out_digest) {
    oss << std::hex << std::setw(2) << std::setfill('0') << static_cast<int>(b);
  }
  out_hex = oss.str();
  return true;
}

ImportResult populateSceneFromXcafDoc(const Handle(TDocStd_Document)& doc,
                                      const ImportOptions& options) {
  ImportResult res;
  if (doc.IsNull()) {
    res.error_message = "XCAF document is null";
    return res;
  }

  if (options.precomputed_sha256.has_value() && !options.precomputed_sha256_hex.empty()) {
    res.scene.source_sha256 = *options.precomputed_sha256;
    res.scene.source_sha256_hex = options.precomputed_sha256_hex;
  } else if (!computeFileSha256(options.source_path, res.scene.source_sha256,
                                res.scene.source_sha256_hex)) {
    res.error_message = "Failed to hash input model file";
    return res;
  }

  Handle(XCAFDoc_ShapeTool) shape_tool = XCAFDoc_DocumentTool::ShapeTool(doc->Main());
  Handle(XCAFDoc_ColorTool) color_tool = XCAFDoc_DocumentTool::ColorTool(doc->Main());
  Handle(XCAFDoc_LayerTool) layer_tool = XCAFDoc_DocumentTool::LayerTool(doc->Main());
  Handle(XCAFDoc_MaterialTool) material_tool;
  try {
    material_tool = XCAFDoc_DocumentTool::MaterialTool(doc->Main());
  } catch (const Standard_Failure&) {
    material_tool.Nullify();
  }

  auto overrides = loadFusionMetaOverrides(options.meta_json_path);
  XcafTraverser traverser(shape_tool, color_tool, layer_tool, material_tool,
                          overrides, res.scene);

  TDF_LabelSequence free_shapes;
  shape_tool->GetFreeShapes(free_shapes);
  for (Standard_Integer i = 1; i <= free_shapes.Length(); ++i) {
    traverser.traverseRoot(free_shapes.Value(i));
  }

  res.ok = true;
  return res;
}

class StepImporter final : public IModelImporter {
 public:
  bool supportsExtension(const std::string& lower_ext) const override {
    return lower_ext == ".step" || lower_ext == ".stp";
  }

  ImportResult importModel(const ImportOptions& options) const override {
    ImportResult res;
    if (!std::filesystem::exists(options.source_path)) {
      res.error_message = "STEP file does not exist: " + options.source_path.string();
      return res;
    }

    if (options.on_progress) {
      options.on_progress(10.0f, "Initializing OpenCascade XCAF reader");
    }

    Interface_Static::SetCVal("xstep.cascade.unit", "MM");

    Handle(XCAFApp_Application) app = XCAFApp_Application::GetApplication();
    Handle(TDocStd_Document) doc;
    app->NewDocument(TCollection_ExtendedString("MDTV-XCAF"), doc);

    STEPCAFControl_Reader reader;
    reader.SetColorMode(Standard_True);
    reader.SetNameMode(Standard_True);
    reader.SetLayerMode(Standard_True);
    reader.SetPropsMode(Standard_False);

    const std::string path_str = options.source_path.string();
    IFSelect_ReturnStatus status = reader.ReadFile(path_str.c_str());
    if (status != IFSelect_RetDone) {
      app->Close(doc);
      res.error_message = "STEPCAFControl_Reader::ReadFile failed";
      return res;
    }

    if (options.on_progress) {
      options.on_progress(45.0f, "Transferring STEP assembly hierarchy into XCAF");
    }

#if OCC_VERSION_HEX >= 0x070500
    struct StepProgressIndicator final : public Message_ProgressIndicator {
      std::function<void(float, const std::string&)> cb;
      std::chrono::steady_clock::time_point last_time = std::chrono::steady_clock::now();
      float last_pct = 45.0f;
      explicit StepProgressIndicator(std::function<void(float, const std::string&)> fn)
          : cb(std::move(fn)) {}
      void Show(const Message_ProgressScope& theScope,
                const Standard_Boolean /*isForce*/) override {
        if (!cb) return;
        const double pos = GetPosition();
        const float pct = static_cast<float>(45.0 + 30.0 * std::clamp(pos, 0.0, 1.0));
        const auto now = std::chrono::steady_clock::now();
        const auto dt = std::chrono::duration_cast<std::chrono::milliseconds>(
                            now - last_time)
                            .count();
        if (dt >= 100 || (pct - last_pct) >= 5.0f || pos >= 0.999) {
          last_time = now;
          last_pct = pct;
          const char* nm = theScope.Name();
          std::string msg = (nm && nm[0] != '\0')
                                ? std::string("Transferring STEP: ") + nm
                                : "Transferring STEP assembly hierarchy into XCAF";
          cb(pct, msg);
        }
      }
    };
    Handle(StepProgressIndicator) pi = new StepProgressIndicator(options.on_progress);
    const Standard_Boolean transferred = reader.Transfer(doc, pi->Start());
#else
    const Standard_Boolean transferred = reader.Transfer(doc);
#endif
    if (!transferred) {
      app->Close(doc);
      res.error_message = "STEPCAFControl_Reader::Transfer failed";
      return res;
    }

    if (options.on_progress) {
      options.on_progress(75.0f, "Deduplicating XCAF prototypes and transforms");
    }

    res = populateSceneFromXcafDoc(doc, options);
    app->Close(doc);

    if (options.on_progress && res.ok) {
      options.on_progress(95.0f, "STEP XCAF import complete");
    }
    return res;
  }
};

std::unique_ptr<IModelImporter> makeStepImporter() {
  return std::make_unique<StepImporter>();
}

}  // namespace drawtool
