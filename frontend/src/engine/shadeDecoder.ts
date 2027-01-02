// Decoder/encoder for EDSH v1 (36B/tri) and v2 (48B/tri with normalized Z depth) shaded triangle companion files.
// Matches engine/src/projection_postprocess.cpp ShadeHeader (32B) + ShadeTriRecordV2 (48B).

export const SHADE_MAGIC = "EDSH";
export const SHADE_VERSION = 1;
export const SHADE_VERSION_V2 = 2;
export const SHADE_HEADER_BYTES = 32;
export const SHADE_TRI_RECORD_BYTES = 36;
export const SHADE_TRI_RECORD_V2_BYTES = 48;

export interface ShadedMesh2D {
  viewId: number;
  triangleCount: number;
  originXMm: number;
  originYMm: number;
  /** Float32Array of length triangleCount * 6: [x0,y0, x1,y1, x2,y2] relative to (originXMm, originYMm) */
  coordsRelF32: Float32Array;
  /** Optional Float32Array of length triangleCount * 3: normalized [z0, z1, z2] in [0=nearest, 1=farthest] (EDSH v2) */
  zRelF32?: Float32Array;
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
  if (version !== SHADE_VERSION && version !== SHADE_VERSION_V2) return null;

  const viewId = view.getUint32(8, true);
  const triangleCount = view.getUint32(12, true);
  const originXMm = view.getFloat64(16, true);
  const originYMm = view.getFloat64(24, true);

  const recBytes = version === SHADE_VERSION_V2 ? SHADE_TRI_RECORD_V2_BYTES : SHADE_TRI_RECORD_BYTES;
  const expected = SHADE_HEADER_BYTES + triangleCount * recBytes;
  if (buffer.byteLength < expected) return null;

  const coordsRelF32 = new Float32Array(triangleCount * 6);
  const zRelF32 = version === SHADE_VERSION_V2 ? new Float32Array(triangleCount * 3) : undefined;
  const rgba = new Uint32Array(triangleCount);
  const entityIds = new Uint32Array(triangleCount);
  const layerIds = new Uint32Array(triangleCount);

  const isLittleEndian =
    new Uint8Array(new Uint16Array([0x00ff]).buffer)[0] === 0xff;
  const aligned = isLittleEndian;

  if (aligned && version === SHADE_VERSION_V2 && zRelF32) {
    const f32 = new Float32Array(buffer, SHADE_HEADER_BYTES, triangleCount * 12);
    const u32 = new Uint32Array(buffer, SHADE_HEADER_BYTES, triangleCount * 12);
    for (let i = 0; i < triangleCount; i++) {
      const b = i * 12;
      const c = i * 6;
      const z = i * 3;
      coordsRelF32[c + 0] = f32[b + 0];
      coordsRelF32[c + 1] = f32[b + 1];
      zRelF32[z + 0] = f32[b + 2];
      coordsRelF32[c + 2] = f32[b + 3];
      coordsRelF32[c + 3] = f32[b + 4];
      zRelF32[z + 1] = f32[b + 5];
      coordsRelF32[c + 4] = f32[b + 6];
      coordsRelF32[c + 5] = f32[b + 7];
      zRelF32[z + 2] = f32[b + 8];
      rgba[i] = u32[b + 9];
      entityIds[i] = u32[b + 10];
      layerIds[i] = u32[b + 11];
    }
  } else if (aligned && version === SHADE_VERSION) {
    const f32 = new Float32Array(buffer, SHADE_HEADER_BYTES, triangleCount * 9);
    const u32 = new Uint32Array(buffer, SHADE_HEADER_BYTES, triangleCount * 9);
    for (let i = 0; i < triangleCount; i++) {
      const b = i * 9;
      const c = i * 6;
      coordsRelF32[c + 0] = f32[b + 0];
      coordsRelF32[c + 1] = f32[b + 1];
      coordsRelF32[c + 2] = f32[b + 2];
      coordsRelF32[c + 3] = f32[b + 3];
      coordsRelF32[c + 4] = f32[b + 4];
      coordsRelF32[c + 5] = f32[b + 5];
      rgba[i] = u32[b + 6];
      entityIds[i] = u32[b + 7];
      layerIds[i] = u32[b + 8];
    }
  } else if (version === SHADE_VERSION_V2 && zRelF32) {
    for (let i = 0; i < triangleCount; i++) {
      const base = SHADE_HEADER_BYTES + i * SHADE_TRI_RECORD_V2_BYTES;
      const c = i * 6;
      const z = i * 3;
      coordsRelF32[c + 0] = view.getFloat32(base + 0, true);
      coordsRelF32[c + 1] = view.getFloat32(base + 4, true);
      zRelF32[z + 0] = view.getFloat32(base + 8, true);
      coordsRelF32[c + 2] = view.getFloat32(base + 12, true);
      coordsRelF32[c + 3] = view.getFloat32(base + 16, true);
      zRelF32[z + 1] = view.getFloat32(base + 20, true);
      coordsRelF32[c + 4] = view.getFloat32(base + 24, true);
      coordsRelF32[c + 5] = view.getFloat32(base + 28, true);
      zRelF32[z + 2] = view.getFloat32(base + 32, true);
      rgba[i] = view.getUint32(base + 36, true);
      entityIds[i] = view.getUint32(base + 40, true);
      layerIds[i] = view.getUint32(base + 44, true);
    }
  } else {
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
  }

  return {
    viewId,
    triangleCount,
    originXMm,
    originYMm,
    coordsRelF32,
    ...(zRelF32 ? { zRelF32 } : {}),
    rgba,
    entityIds,
    layerIds,
  };
}

export function encodeShadeBuffer(mesh: ShadedMesh2D): ArrayBuffer {
  const isV2 = Boolean(mesh.zRelF32 && mesh.zRelF32.length >= mesh.triangleCount * 3);
  const recBytes = isV2 ? SHADE_TRI_RECORD_V2_BYTES : SHADE_TRI_RECORD_BYTES;
  const byteLength = SHADE_HEADER_BYTES + mesh.triangleCount * recBytes;
  const buf = new ArrayBuffer(byteLength);
  const view = new DataView(buf);
  view.setUint8(0, SHADE_MAGIC.charCodeAt(0));
  view.setUint8(1, SHADE_MAGIC.charCodeAt(1));
  view.setUint8(2, SHADE_MAGIC.charCodeAt(2));
  view.setUint8(3, SHADE_MAGIC.charCodeAt(3));
  view.setUint32(4, isV2 ? SHADE_VERSION_V2 : SHADE_VERSION, true);
  view.setUint32(8, mesh.viewId, true);
  view.setUint32(12, mesh.triangleCount, true);
  view.setFloat64(16, mesh.originXMm, true);
  view.setFloat64(24, mesh.originYMm, true);

  if (isV2 && mesh.zRelF32) {
    for (let i = 0; i < mesh.triangleCount; i++) {
      const base = SHADE_HEADER_BYTES + i * SHADE_TRI_RECORD_V2_BYTES;
      const c = i * 6;
      const z = i * 3;
      view.setFloat32(base + 0, mesh.coordsRelF32[c + 0], true);
      view.setFloat32(base + 4, mesh.coordsRelF32[c + 1], true);
      view.setFloat32(base + 8, mesh.zRelF32[z + 0], true);
      view.setFloat32(base + 12, mesh.coordsRelF32[c + 2], true);
      view.setFloat32(base + 16, mesh.coordsRelF32[c + 3], true);
      view.setFloat32(base + 20, mesh.zRelF32[z + 1], true);
      view.setFloat32(base + 24, mesh.coordsRelF32[c + 4], true);
      view.setFloat32(base + 28, mesh.coordsRelF32[c + 5], true);
      view.setFloat32(base + 32, mesh.zRelF32[z + 2], true);
      view.setUint32(base + 36, mesh.rgba[i], true);
      view.setUint32(base + 40, mesh.entityIds[i], true);
      view.setUint32(base + 44, mesh.layerIds[i], true);
    }
  } else {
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
  }
  return buf;
}
