#include "cad_engine/cache_io.hpp"

#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRep_Tool.hxx>
#include <GCPnts_TangentialDeflection.hxx>
#include <GeomAbs_CurveType.hxx>
#include <GeomAbs_SurfaceType.hxx>
#include <Standard_Failure.hxx>
#include <TopExp.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <gp_Circ.hxx>
#include <gp_Dir.hxx>
#include <gp_Pnt.hxx>

#include <tbb/blocked_range.h>
#include <tbb/parallel_for.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <unordered_map>
#include <vector>
#ifdef _WIN32
#include <windows.h>
#else
#include <unistd.h>
#endif

namespace drawtool {
namespace {

std::filesystem::path makeUniqueTempPath(const std::filesystem::path& target) {
  static std::atomic<uint64_t> seq{0};
  const uint64_t id = ++seq;
#ifdef _WIN32
  const unsigned long pid = static_cast<unsigned long>(GetCurrentProcessId());
#else
  const unsigned long pid = static_cast<unsigned long>(::getpid());
#endif
  return target.string() + "." + std::to_string(pid) + "." + std::to_string(id) + ".tmp";
}

inline format::Edge3DRecord makeEdgeRecord(const gp_Pnt& p0,
                                           const gp_Pnt& p1,
                                           uint32_t flags = 0) {
  format::Edge3DRecord rec{};
  rec.p0[0] = p0.X();
  rec.p0[1] = p0.Y();
  rec.p0[2] = p0.Z();
  rec.p1[0] = p1.X();
  rec.p1[1] = p1.Y();
  rec.p1[2] = p1.Z();
  rec.flags = flags;
  rec.reserved = 0;
  return rec;
}

void extractPrototypeGeometry(ShapeProtoData& proto,
                              const CacheWriteOptions& options) {
  if (proto.shape.IsNull()) return;
  proto.triangle_count = 0;

  double proto_diag = 1000.0;
  if (proto.local_bbox.valid) {
    const double dx = proto.local_bbox.max[0] - proto.local_bbox.min[0];
    const double dy = proto.local_bbox.max[1] - proto.local_bbox.min[1];
    const double dz = proto.local_bbox.max[2] - proto.local_bbox.min[2];
    const double d = std::sqrt(dx * dx + dy * dy + dz * dz);
    if (d > 1e-3) proto_diag = d;
  }

  const double lin_def = std::clamp(
      std::max(options.linear_deflection, proto_diag * 0.001), 0.25, 2.5);
  const double ang_def = std::clamp(options.angular_deflection, 0.20, 0.35);

  // Deduplicate shared edges per B-Rep solid prototype and tag UV seams on curved faces
  TopTools_IndexedMapOfShape unique_edges;
  TopExp::MapShapes(proto.shape, TopAbs_EDGE, unique_edges);

  TopTools_IndexedDataMapOfShapeListOfShape edge_faces;
  try {
    TopExp::MapShapesAndAncestors(proto.shape, TopAbs_EDGE, TopAbs_FACE, edge_faces);
  } catch (const Standard_Failure&) {
    // Proceed without seam tagging if topology map fails
  }

  proto.edges.clear();
  proto.edges.reserve(static_cast<size_t>(unique_edges.Extent()) * 2);

  for (Standard_Integer idx = 1; idx <= unique_edges.Extent(); ++idx) {
    const TopoDS_Edge& edge = TopoDS::Edge(unique_edges(idx));
    if (BRep_Tool::Degenerated(edge)) continue;

    bool is_seam = false;
    try {
      if (edge_faces.Contains(edge)) {
        const auto& faces = edge_faces.FindFromKey(edge);
        if (!faces.IsEmpty()) {
          const TopoDS_Face first_face = TopoDS::Face(faces.First());
          bool single_face = true;
          for (auto it = faces.cbegin(); it != faces.cend(); ++it) {
            if (!it->IsSame(first_face)) {
              single_face = false;
              break;
            }
          }
          if (single_face && BRep_Tool::IsClosed(edge, first_face)) {
            BRepAdaptor_Surface surf(first_face, Standard_False);
            if (surf.GetType() != GeomAbs_Plane) {
              is_seam = true;
            }
          }
        }
      }
    } catch (const Standard_Failure&) {
      is_seam = false;
    }
    const uint32_t eflags = is_seam ? format::kEdgeFlagSeam : 0u;

    try {
      BRepAdaptor_Curve curve(edge);
      const GeomAbs_CurveType curve_type = curve.GetType();

      if (curve_type == GeomAbs_Line) {
        const gp_Pnt p0 = curve.Value(curve.FirstParameter());
        const gp_Pnt p1 = curve.Value(curve.LastParameter());
        const double dx = p1.X() - p0.X();
        const double dy = p1.Y() - p0.Y();
        const double dz = p1.Z() - p0.Z();
        if ((dx * dx + dy * dy + dz * dz) < 1e-4) continue;
        proto.edges.push_back(makeEdgeRecord(p0, p1, eflags));
      } else if (curve_type == GeomAbs_Circle) {
        const gp_Circ circ = curve.Circle();
        const double radius = circ.Radius();
        const double first = curve.FirstParameter();
        const double last = curve.LastParameter();
        const double span = std::abs(last - first);
        if (span < 1e-6 || radius < 1e-3) continue;

        const int max_segs = radius < 2.0 ? 8 : (radius < 20.0 ? 24 : 48);
        const int segs = std::clamp(static_cast<int>(std::ceil(span / ang_def)), 2, max_segs);
        const gp_Pnt center = circ.Location();
        const gp_Dir xdir = circ.XAxis().Direction();
        const gp_Dir ydir = circ.YAxis().Direction();

        const double c0 = std::cos(first);
        const double s0 = std::sin(first);
        gp_Pnt prev(
            center.X() + radius * (c0 * xdir.X() + s0 * ydir.X()),
            center.Y() + radius * (c0 * xdir.Y() + s0 * ydir.Y()),
            center.Z() + radius * (c0 * xdir.Z() + s0 * ydir.Z()));
        const double step = (last - first) / static_cast<double>(segs);
        for (int s = 1; s <= segs; ++s) {
          const double t = (s == segs) ? last : (first + step * static_cast<double>(s));
          const double ct = std::cos(t);
          const double st = std::sin(t);
          gp_Pnt curr(
              center.X() + radius * (ct * xdir.X() + st * ydir.X()),
              center.Y() + radius * (ct * xdir.Y() + st * ydir.Y()),
              center.Z() + radius * (ct * xdir.Z() + st * ydir.Z()));
          proto.edges.push_back(makeEdgeRecord(prev, curr, eflags));
          prev = curr;
        }
      } else {
        GCPnts_TangentialDeflection tess(curve, ang_def, lin_def, 2);
        const Standard_Integer npts = tess.NbPoints();
        if (npts < 2) continue;

        constexpr int kMaxSegs = 256;
        if (npts <= kMaxSegs + 1) {
          for (Standard_Integer j = 1; j < npts; ++j) {
            proto.edges.push_back(makeEdgeRecord(tess.Value(j), tess.Value(j + 1), eflags));
          }
        } else {
          gp_Pnt prev = tess.Value(1);
          for (int s = 1; s <= kMaxSegs; ++s) {
            const Standard_Integer pt_idx =
                (s == kMaxSegs)
                    ? npts
                    : (1 + static_cast<Standard_Integer>(
                               (static_cast<int64_t>(s) * (npts - 1)) / kMaxSegs));
            const gp_Pnt curr = tess.Value(pt_idx);
            proto.edges.push_back(makeEdgeRecord(prev, curr, eflags));
            prev = curr;
          }
        }
      }
    } catch (const Standard_Failure&) {
      continue;
    }
  }
}

void writeZeroPadding(std::ofstream& ofs, uint64_t count) {
  static constexpr char kZeros[8]{};
  while (count > 0) {
    uint64_t chunk = std::min<uint64_t>(count, sizeof(kZeros));
    ofs.write(kZeros, static_cast<std::streamsize>(chunk));
    count -= chunk;
  }
}

}  // namespace

CacheWriteResult writeSceneCache(XcafScene& scene,
                                 const std::filesystem::path& cache_path,
                                 const CacheWriteOptions& options,
                                 CachedScene* out_cached_scene) {
  CacheWriteResult result;

  if (!scene.protos.empty()) {
    tbb::parallel_for(tbb::blocked_range<size_t>(0, scene.protos.size()),
                      [&](const tbb::blocked_range<size_t>& range) {
                        for (size_t i = range.begin(); i != range.end(); ++i) {
                          extractPrototypeGeometry(scene.protos[i], options);
                        }
                      });
  }

  std::string string_table;
  std::unordered_map<std::string, std::pair<uint32_t, uint32_t>> string_intern;
  std::vector<format::XcafNodeRecord> node_records;
  node_records.reserve(scene.nodes.size());

  auto appendStr = [&](const std::string& s, uint32_t& out_off,
                       uint32_t& out_len) {
    auto it = string_intern.find(s);
    if (it != string_intern.end()) {
      out_off = it->second.first;
      out_len = it->second.second;
      return;
    }
    out_off = static_cast<uint32_t>(string_table.size());
    out_len = static_cast<uint32_t>(s.size());
    string_table.append(s);
    string_intern.emplace(s, std::make_pair(out_off, out_len));
  };

  for (const auto& node : scene.nodes) {
    format::XcafNodeRecord rec{};
    rec.node_id = node.node_id;
    rec.parent_id = node.parent_id;
    appendStr(node.name, rec.name_offset, rec.name_len);
    appendStr(node.layer, rec.layer_offset, rec.layer_len);
    rec.rgba = node.rgba;
    rec.flags = node.flags;
    node_records.push_back(rec);
  }

  size_t total_edge_reserve = 0;
  for (const auto& proto : scene.protos) {
    total_edge_reserve += proto.edges.size();
  }

  std::vector<format::ShapeProtoRecord> proto_records;
  proto_records.reserve(scene.protos.size());
  std::vector<format::Edge3DRecord> flat_edges;
  flat_edges.reserve(total_edge_reserve);

  for (auto& proto : scene.protos) {
    format::ShapeProtoRecord rec{};
    rec.proto_id = proto.proto_id;
    rec.edge_start = static_cast<uint32_t>(flat_edges.size());
    rec.edge_count = static_cast<uint32_t>(proto.edges.size());
    rec.triangle_count = proto.triangle_count;
    proto_records.push_back(rec);
    flat_edges.insert(flat_edges.end(), proto.edges.begin(), proto.edges.end());
    std::vector<format::Edge3DRecord>().swap(proto.edges);
  }

  std::vector<format::InstanceRecord> instance_records;
  instance_records.reserve(scene.instances.size());
  for (const auto& inst : scene.instances) {
    format::InstanceRecord rec{};
    rec.proto_id = inst.proto_id;
    rec.node_id = inst.node_id;
    rec.rgba = inst.rgba;
    rec.layer_id = inst.layer_id;
    std::copy(inst.matrix.begin(), inst.matrix.end(), rec.matrix);
    instance_records.push_back(rec);
  }

  format::CacheHeader header{};
  std::memcpy(header.magic, format::kCacheMagic, 4);
  header.version = format::kCacheVersion;
  header.flags = 0;
  std::copy(scene.source_sha256.begin(), scene.source_sha256.end(),
            header.source_sha256);
  for (int i = 0; i < 3; ++i) {
    header.bbox_min[i] = scene.bbox.min[i];
    header.bbox_max[i] = scene.bbox.max[i];
  }

  uint64_t cursor = sizeof(format::CacheHeader);
  header.string_table_offset = cursor;
  header.string_table_bytes = string_table.size();
  cursor = format::align8(cursor + header.string_table_bytes);

  header.nodes_offset = cursor;
  header.node_count = static_cast<uint32_t>(node_records.size());
  cursor = format::align8(
      cursor + node_records.size() * sizeof(format::XcafNodeRecord));

  header.protos_offset = cursor;
  header.proto_count = static_cast<uint32_t>(proto_records.size());
  cursor = format::align8(
      cursor + proto_records.size() * sizeof(format::ShapeProtoRecord));

  header.instances_offset = cursor;
  header.instance_count = static_cast<uint32_t>(instance_records.size());
  cursor = format::align8(
      cursor + instance_records.size() * sizeof(format::InstanceRecord));

  header.edges_offset = cursor;
  header.edge_count = static_cast<uint32_t>(flat_edges.size());

  std::error_code ec;
  if (cache_path.has_parent_path()) {
    std::filesystem::create_directories(cache_path.parent_path(), ec);
  }
  const std::filesystem::path tmp_path = makeUniqueTempPath(cache_path);

  {
    std::ofstream ofs(tmp_path, std::ios::binary | std::ios::trunc);
    if (!ofs.is_open()) {
      result.error_message =
          "Failed to open cache temp file: " + tmp_path.string();
      return result;
    }

    ofs.write(reinterpret_cast<const char*>(&header), sizeof(header));
    if (!string_table.empty()) {
      ofs.write(string_table.data(),
                static_cast<std::streamsize>(string_table.size()));
    }
    writeZeroPadding(ofs, header.nodes_offset -
                              (header.string_table_offset + header.string_table_bytes));

    if (!node_records.empty()) {
      ofs.write(reinterpret_cast<const char*>(node_records.data()),
                static_cast<std::streamsize>(
                    node_records.size() * sizeof(format::XcafNodeRecord)));
    }
    writeZeroPadding(
        ofs, header.protos_offset -
                 (header.nodes_offset +
                  node_records.size() * sizeof(format::XcafNodeRecord)));

    if (!proto_records.empty()) {
      ofs.write(reinterpret_cast<const char*>(proto_records.data()),
                static_cast<std::streamsize>(
                    proto_records.size() * sizeof(format::ShapeProtoRecord)));
    }
    writeZeroPadding(
        ofs, header.instances_offset -
                 (header.protos_offset +
                  proto_records.size() * sizeof(format::ShapeProtoRecord)));

    if (!instance_records.empty()) {
      ofs.write(reinterpret_cast<const char*>(instance_records.data()),
                static_cast<std::streamsize>(
                    instance_records.size() * sizeof(format::InstanceRecord)));
    }
    writeZeroPadding(
        ofs, header.edges_offset -
                 (header.instances_offset +
                  instance_records.size() * sizeof(format::InstanceRecord)));

    if (!flat_edges.empty()) {
      ofs.write(reinterpret_cast<const char*>(flat_edges.data()),
                static_cast<std::streamsize>(
                    flat_edges.size() * sizeof(format::Edge3DRecord)));
    }

    ofs.flush();
    if (!ofs.good()) {
      result.error_message = "I/O error writing .edrawcache";
      return result;
    }
  }

  std::filesystem::rename(tmp_path, cache_path, ec);
  if (ec) {
    result.error_message =
        "Failed to finalize .edrawcache rename: " + ec.message();
    return result;
  }

  // Write atomic sibling .bom.json sidecar with rich BOM/customProperties metadata.
  // Keeps EDRW v1 .edrawcache binary layout 100% untouched.
  {
    nlohmann::json nodes_obj = nlohmann::json::object();
    for (const auto& node : scene.nodes) {
      nlohmann::json props_obj = nlohmann::json::object();
      for (const auto& [k, v] : node.custom_properties) {
        props_obj[k] = v;
      }
      nodes_obj[std::to_string(node.node_id)] = {
          {"fullPath", node.full_path},
          {"partNumber", node.bom_part_number},
          {"description", node.bom_description},
          {"material", node.bom_material},
          {"massKg", node.bom_mass_kg},
          {"customProperties", std::move(props_obj)},
      };
    }
    nlohmann::json bom_doc = {
        {"schemaVersion", 1},
        {"nodes", std::move(nodes_obj)},
    };
    const std::string bom_bytes = bom_doc.dump();
    const std::filesystem::path bom_path = cache_path.string() + ".bom.json";
    const std::filesystem::path bom_tmp = makeUniqueTempPath(bom_path);
    std::ofstream bofs(bom_tmp, std::ios::binary | std::ios::trunc);
    if (!bofs.is_open()) {
      result.error_message =
          "Failed to open .bom.json temp file: " + bom_tmp.string();
      return result;
    }
    bofs.write(bom_bytes.data(), static_cast<std::streamsize>(bom_bytes.size()));
    bofs.flush();
    if (!bofs.good()) {
      result.error_message = "I/O error writing .bom.json sidecar";
      return result;
    }
    bofs.close();
    std::filesystem::rename(bom_tmp, bom_path, ec);
    if (ec) {
      result.error_message =
          "Failed to finalize .bom.json rename: " + ec.message();
      return result;
    }
  }

  if (out_cached_scene != nullptr) {
    out_cached_scene->header = header;
    out_cached_scene->string_table = std::move(string_table);
    out_cached_scene->nodes = std::move(node_records);
    out_cached_scene->protos = std::move(proto_records);
    out_cached_scene->instances = std::move(instance_records);
    out_cached_scene->edges = std::move(flat_edges);
  }

  result.ok = true;
  result.total_edges = header.edge_count;
  return result;
}

CacheReadResult readSceneCache(const std::filesystem::path& cache_path) {
  CacheReadResult res;
  std::ifstream ifs(cache_path, std::ios::binary | std::ios::ate);
  if (!ifs.is_open()) {
    res.error_message = "Cannot open .edrawcache: " + cache_path.string();
    return res;
  }

  const auto file_size = static_cast<uint64_t>(ifs.tellg());
  if (file_size < sizeof(format::CacheHeader)) {
    res.error_message = "Truncated .edrawcache header";
    return res;
  }

  ifs.seekg(0, std::ios::beg);
  ifs.read(reinterpret_cast<char*>(&res.scene.header), sizeof(format::CacheHeader));
  const auto& h = res.scene.header;

  if (std::memcmp(h.magic, format::kCacheMagic, 4) != 0) {
    res.error_message = "Invalid .edrawcache magic bytes";
    return res;
  }
  if (h.version != format::kCacheVersion) {
    res.error_message = "Unsupported .edrawcache version";
    return res;
  }

  auto checkRange = [&](uint64_t off, uint64_t bytes) -> bool {
    return off <= file_size && bytes <= file_size - off;
  };

  if (!checkRange(h.string_table_offset, h.string_table_bytes) ||
      !checkRange(h.nodes_offset,
                  static_cast<uint64_t>(h.node_count) * sizeof(format::XcafNodeRecord)) ||
      !checkRange(h.protos_offset,
                  static_cast<uint64_t>(h.proto_count) * sizeof(format::ShapeProtoRecord)) ||
      !checkRange(h.instances_offset,
                  static_cast<uint64_t>(h.instance_count) * sizeof(format::InstanceRecord)) ||
      !checkRange(h.edges_offset,
                  static_cast<uint64_t>(h.edge_count) * sizeof(format::Edge3DRecord))) {
    res.error_message = "Corrupted section offsets in .edrawcache";
    return res;
  }

  res.scene.string_table.resize(h.string_table_bytes);
  if (h.string_table_bytes > 0) {
    ifs.seekg(static_cast<std::streamoff>(h.string_table_offset), std::ios::beg);
    ifs.read(res.scene.string_table.data(),
             static_cast<std::streamsize>(h.string_table_bytes));
  }

  res.scene.nodes.resize(h.node_count);
  if (h.node_count > 0) {
    ifs.seekg(static_cast<std::streamoff>(h.nodes_offset), std::ios::beg);
    ifs.read(reinterpret_cast<char*>(res.scene.nodes.data()),
             static_cast<std::streamsize>(h.node_count * sizeof(format::XcafNodeRecord)));
  }

  res.scene.protos.resize(h.proto_count);
  if (h.proto_count > 0) {
    ifs.seekg(static_cast<std::streamoff>(h.protos_offset), std::ios::beg);
    ifs.read(reinterpret_cast<char*>(res.scene.protos.data()),
             static_cast<std::streamsize>(h.proto_count * sizeof(format::ShapeProtoRecord)));
  }

  res.scene.instances.resize(h.instance_count);
  if (h.instance_count > 0) {
    ifs.seekg(static_cast<std::streamoff>(h.instances_offset), std::ios::beg);
    ifs.read(reinterpret_cast<char*>(res.scene.instances.data()),
             static_cast<std::streamsize>(h.instance_count * sizeof(format::InstanceRecord)));
  }

  res.scene.edges.resize(h.edge_count);
  if (h.edge_count > 0) {
    ifs.seekg(static_cast<std::streamoff>(h.edges_offset), std::ios::beg);
    ifs.read(reinterpret_cast<char*>(res.scene.edges.data()),
             static_cast<std::streamsize>(h.edge_count * sizeof(format::Edge3DRecord)));
  }

  res.ok = ifs.good();
  if (!res.ok) res.error_message = "Failed reading .edrawcache sections";
  return res;
}

}  // namespace drawtool
