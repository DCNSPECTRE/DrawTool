#include "cad_engine/cache_io.hpp"

#include <BRepAdaptor_Curve.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRep_Tool.hxx>
#include <GCPnts_TangentialDeflection.hxx>
#include <GeomAbs_CurveType.hxx>
#include <IMeshTools_Parameters.hxx>
#include <Poly_Triangulation.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopLoc_Location.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <gp_Pnt.hxx>

#include <tbb/blocked_range.h>
#include <tbb/parallel_for.h>

#include <algorithm>
#include <cstring>
#include <fstream>
#include <vector>

namespace drawtool {
namespace {

void extractPrototypeGeometry(ShapeProtoData& proto,
                              const CacheWriteOptions& options) {
  if (proto.shape.IsNull()) return;

  IMeshTools_Parameters mesh_params;
  mesh_params.Deflection = options.linear_deflection;
  mesh_params.Angle = options.angular_deflection;
  mesh_params.Relative = Standard_False;
  mesh_params.InParallel = Standard_True;

  BRepMesh_IncrementalMesh mesher(proto.shape, mesh_params);
  (void)mesher;

  uint32_t tri_total = 0;
  for (TopExp_Explorer face_exp(proto.shape, TopAbs_FACE); face_exp.More();
       face_exp.Next()) {
    TopLoc_Location loc;
    Handle(Poly_Triangulation) tri =
        BRep_Tool::Triangulation(TopoDS::Face(face_exp.Current()), loc);
    if (!tri.IsNull()) {
      tri_total += static_cast<uint32_t>(tri->NbTriangles());
    }
  }
  proto.triangle_count = tri_total;

  // Deduplicate shared edges per B-Rep solid prototype
  TopTools_IndexedMapOfShape unique_edges;
  TopExp::MapShapes(proto.shape, TopAbs_EDGE, unique_edges);

  proto.edges.clear();
  proto.edges.reserve(static_cast<size_t>(unique_edges.Extent()) * 2);

  for (Standard_Integer idx = 1; idx <= unique_edges.Extent(); ++idx) {
    const TopoDS_Edge& edge = TopoDS::Edge(unique_edges(idx));
    if (BRep_Tool::Degenerated(edge)) continue;

    BRepAdaptor_Curve curve(edge);
    const GeomAbs_CurveType curve_type = curve.GetType();

    if (curve_type == GeomAbs_Line) {
      const gp_Pnt p0 = curve.Value(curve.FirstParameter());
      const gp_Pnt p1 = curve.Value(curve.LastParameter());
      format::Edge3DRecord rec{};
      rec.p0[0] = p0.X();
      rec.p0[1] = p0.Y();
      rec.p0[2] = p0.Z();
      rec.p1[0] = p1.X();
      rec.p1[1] = p1.Y();
      rec.p1[2] = p1.Z();
      rec.flags = 0;
      rec.reserved = 0;
      proto.edges.push_back(rec);
    } else {
      GCPnts_TangentialDeflection tess(
          curve, options.angular_deflection * 0.25,
          std::max(options.linear_deflection * 0.5, 0.05), 2);
      const Standard_Integer npts = tess.NbPoints();
      for (Standard_Integer j = 1; j < npts; ++j) {
        const gp_Pnt p0 = tess.Value(j);
        const gp_Pnt p1 = tess.Value(j + 1);
        format::Edge3DRecord rec{};
        rec.p0[0] = p0.X();
        rec.p0[1] = p0.Y();
        rec.p0[2] = p0.Z();
        rec.p1[0] = p1.X();
        rec.p1[1] = p1.Y();
        rec.p1[2] = p1.Z();
        rec.flags = 0;
        rec.reserved = 0;
        proto.edges.push_back(rec);
      }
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
                                 const CacheWriteOptions& options) {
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
  std::vector<format::XcafNodeRecord> node_records;
  node_records.reserve(scene.nodes.size());

  auto appendStr = [&](const std::string& s, uint32_t& out_off,
                       uint32_t& out_len) {
    out_off = static_cast<uint32_t>(string_table.size());
    out_len = static_cast<uint32_t>(s.size());
    string_table.append(s);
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

  std::vector<format::ShapeProtoRecord> proto_records;
  proto_records.reserve(scene.protos.size());
  std::vector<format::Edge3DRecord> flat_edges;

  for (const auto& proto : scene.protos) {
    format::ShapeProtoRecord rec{};
    rec.proto_id = proto.proto_id;
    rec.edge_start = static_cast<uint32_t>(flat_edges.size());
    rec.edge_count = static_cast<uint32_t>(proto.edges.size());
    rec.triangle_count = proto.triangle_count;
    proto_records.push_back(rec);
    flat_edges.insert(flat_edges.end(), proto.edges.begin(), proto.edges.end());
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
  const std::filesystem::path tmp_path =
      cache_path.string() + ".tmp";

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
