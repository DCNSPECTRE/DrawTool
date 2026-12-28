// Decoder/encoder for EDSH v1 binary shaded triangle companion files (<view>.ed2d.shade).
// Matches engine/src/projection_postprocess.cpp ShadeHeader (32B) + ShadeTriRecord (36B).

export const SHADE_MAGIC = "EDSH";
export const SHADE_VERSION = 1;
export const SHADE_HEADER_BYTES = 32;
export const SHADE_TRI_RECORD_BYTES = 36;

export interface ShadedMesh2D {
  viewId: number;
  triangleCount: number;
  originXMm: number;
  originYMm: number;
  /** Float32Array of length triangleCount * 6: [x0,y0, x1,y1, x2,y2] relative to (originXMm, originYMm) */
  coordsRelF32: Float32Array;
  /** Uint32Array of length triangleCount: packed studio-lit RGBA (R|G<<8|B<<16|A<<24) */
  rgba: Uint32Array;
  /** Uint32Array of length triangleCount */
  entityIds: Uint32Array;
  /** Uint32Array of length triangleCount */
  layerIds: Uint32Array;
}

export function decodeShadeBuffer(buffer: ArrayBuffer): ShadedMesh2D | null {
  if (buffer.byteLength < SHADE_HEADER_BYTES) return null;
  const view = new DataView(buffer);
  const magic = String.fromCharCode(
    view.getUint8(0),
    view.getUint8(1),
    view.getUint8(2),
    view.getUint8(3)
  );
  if (magic !== SHADE_MAGIC) return null;
  const version = view.getUint32(4, true);
  if (version !== SHADE_VERSION) return null;

  const viewId = view.getUint32(8, true);
  const triangleCount = view.getUint32(12, true);
  const originXMm = view.getFloat64(16, true);
  const originYMm = view.getFloat64(24, true);

  const expected = SHADE_HEADER_BYTES + triangleCount * SHADE_TRI_RECORD_BYTES;
  if (buffer.byteLength < expected) return null;

  const coordsRelF32 = new Float32Array(triangleCount * 6);
  const rgba = new Uint32Array(triangleCount);
  const entityIds = new Uint32Array(triangleCount);
  const layerIds = new Uint32Array(triangleCount);

  for (let i = 0; i < triangleCount; i++) {
    const base = SHADE_HEADER_BYTES + i * SHADE_TRI_RECORD_BYTES;
    const c = i * 6;
    coordsRelF32[c + 0] = view.getFloat32(base + 0, true);
    coordsRelF32[c + 1] = view.getFloat32(base + 4, true);
    coordsRelF32[c + 2] = view.getFloat32(base + 8, true);
    coordsRelF32[c + 3] = view.getFloat32(base + 12, true);
    coordsRelF32[c + 4] = view.getFloat32(base + 16, true);
    coordsRelF32[c + 5] = view.getFloat32(base + 20, true);
    rgba[i] = view.getUint32(base + 24, true);
    entityIds[i] = view.getUint32(base + 28, true);
    layerIds[i] = view.getUint32(base + 32, true);
  }

  return {
    viewId,
    triangleCount,
    originXMm,
    originYMm,
    coordsRelF32,
    rgba,
    entityIds,
    layerIds,
  };
}

export function encodeShadeBuffer(mesh: ShadedMesh2D): ArrayBuffer {
  const byteLength = SHADE_HEADER_BYTES + mesh.triangleCount * SHADE_TRI_RECORD_BYTES;
  const buf = new ArrayBuffer(byteLength);
  const view = new DataView(buf);
  view.setUint8(0, SHADE_MAGIC.charCodeAt(0));
  view.setUint8(1, SHADE_MAGIC.charCodeAt(1));
  view.setUint8(2, SHADE_MAGIC.charCodeAt(2));
  view.setUint8(3, SHADE_MAGIC.charCodeAt(3));
  view.setUint32(4, SHADE_VERSION, true);
  view.setUint32(8, mesh.viewId, true);
  view.setUint32(12, mesh.triangleCount, true);
  view.setFloat64(16, mesh.originXMm, true);
  view.setFloat64(24, mesh.originYMm, true);

  for (let i = 0; i < mesh.triangleCount; i++) {
    const base = SHADE_HEADER_BYTES + i * SHADE_TRI_RECORD_BYTES;
    const c = i * 6;
    view.setFloat32(base + 0, mesh.coordsRelF32[c + 0], true);
    view.setFloat32(base + 4, mesh.coordsRelF32[c + 1], true);
    view.setFloat32(base + 8, mesh.coordsRelF32[c + 2], true);
    view.setFloat32(base + 12, mesh.coordsRelF32[c + 3], true);
    view.setFloat32(base + 16, mesh.coordsRelF32[c + 4], true);
    view.setFloat32(base + 20, mesh.coordsRelF32[c + 5], true);
    view.setUint32(base + 24, mesh.rgba[i], true);
    view.setUint32(base + 28, mesh.entityIds[i], true);
    view.setUint32(base + 32, mesh.layerIds[i], true);
  }
  return buf;
}
