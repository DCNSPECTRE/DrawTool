// Shared binary ED2D projection buffer constants and zero-copy DataView decoder.
// Matches shared/cache-format/edrawcache_format.hpp and .rs byte-for-byte.

export const PROJ2D_MAGIC = "ED2D";
export const PROJ2D_VERSION = 1;

export const PROJ2D_HEADER_BYTES = 64;
export const SEGMENT_2D_RECORD_BYTES = 48;

export const STYLE_FLAG_HIDDEN = 1 << 0;
export const STYLE_FLAG_SILHOUETTE = 1 << 1;
export const STYLE_FLAG_SECTION_CUT = 1 << 2;
export const STYLE_LINEWEIGHT_SHIFT = 8;
export const STYLE_LINEWEIGHT_MASK = 0xff << STYLE_LINEWEIGHT_SHIFT;

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

export interface DecodedProjection2D {
  viewId: number;
  segmentCount: number;
  originXMm: number;
  originYMm: number;
  bbox2d: [number, number, number, number];
  /** Float64Array of length segmentCount * 4: [x0, y0, x1, y1, ...] in mm */
  coordsMm: Float64Array;
  /** Uint32Array of length segmentCount: packed R | G<<8 | B<<16 | A<<24 */
  rgba: Uint32Array;
  /** Uint32Array of length segmentCount */
  layerIds: Uint32Array;
  /** Uint32Array of length segmentCount */
  entityIds: Uint32Array;
  /** Uint32Array of length segmentCount */
  styleFlags: Uint32Array;
}

export function decodeProjection2DBuffer(buffer: ArrayBuffer): DecodedProjection2D {
  if (buffer.byteLength < PROJ2D_HEADER_BYTES) {
    throw new Error(
      `ED2D buffer too small: ${buffer.byteLength} bytes (expected >= ${PROJ2D_HEADER_BYTES})`
    );
  }

  const view = new DataView(buffer);
  const magic = String.fromCharCode(
    view.getUint8(0),
    view.getUint8(1),
    view.getUint8(2),
    view.getUint8(3)
  );
  if (magic !== PROJ2D_MAGIC) {
    throw new Error(`Invalid ED2D magic: ${magic}`);
  }

  const version = view.getUint32(4, true);
  if (version !== PROJ2D_VERSION) {
    throw new Error(`Unsupported ED2D version: ${version}`);
  }

  const viewId = view.getUint32(8, true);
  const segmentCount = view.getUint32(12, true);
  const originXMm = view.getFloat64(16, true);
  const originYMm = view.getFloat64(24, true);
  const bbox2d: [number, number, number, number] = [
    view.getFloat64(32, true),
    view.getFloat64(40, true),
    view.getFloat64(48, true),
    view.getFloat64(56, true),
  ];

  const expectedBytes = PROJ2D_HEADER_BYTES + segmentCount * SEGMENT_2D_RECORD_BYTES;
  if (buffer.byteLength < expectedBytes) {
    throw new Error(
      `Truncated ED2D buffer: got ${buffer.byteLength} bytes, expected ${expectedBytes}`
    );
  }

  const coordsMm = new Float64Array(segmentCount * 4);
  const rgba = new Uint32Array(segmentCount);
  const layerIds = new Uint32Array(segmentCount);
  const entityIds = new Uint32Array(segmentCount);
  const styleFlags = new Uint32Array(segmentCount);

  if (IS_LITTLE_ENDIAN) {
    const f64View = new Float64Array(buffer, PROJ2D_HEADER_BYTES, segmentCount * 6);
    const u32View = new Uint32Array(buffer, PROJ2D_HEADER_BYTES, segmentCount * 12);
    for (let i = 0; i < segmentCount; i++) {
      const f = i * 6;
      const u = i * 12;
      const c = i * 4;
      coordsMm[c] = f64View[f];
      coordsMm[c + 1] = f64View[f + 1];
      coordsMm[c + 2] = f64View[f + 2];
      coordsMm[c + 3] = f64View[f + 3];
      rgba[i] = u32View[u + 8];
      layerIds[i] = u32View[u + 9];
      entityIds[i] = u32View[u + 10];
      styleFlags[i] = u32View[u + 11];
    }
  } else {
    for (let i = 0; i < segmentCount; i++) {
      const base = PROJ2D_HEADER_BYTES + i * SEGMENT_2D_RECORD_BYTES;
      const c = i * 4;
      coordsMm[c] = view.getFloat64(base, true);
      coordsMm[c + 1] = view.getFloat64(base + 8, true);
      coordsMm[c + 2] = view.getFloat64(base + 16, true);
      coordsMm[c + 3] = view.getFloat64(base + 24, true);
      rgba[i] = view.getUint32(base + 32, true);
      layerIds[i] = view.getUint32(base + 36, true);
      entityIds[i] = view.getUint32(base + 40, true);
      styleFlags[i] = view.getUint32(base + 44, true);
    }
  }

  return {
    viewId,
    segmentCount,
    originXMm,
    originYMm,
    bbox2d,
    coordsMm,
    rgba,
    layerIds,
    entityIds,
    styleFlags,
  };
}

export function encodeProjection2DBuffer(data: DecodedProjection2D): ArrayBuffer {
  const byteLength =
    PROJ2D_HEADER_BYTES + data.segmentCount * SEGMENT_2D_RECORD_BYTES;
  const buffer = new ArrayBuffer(byteLength);
  const view = new DataView(buffer);

  view.setUint8(0, PROJ2D_MAGIC.charCodeAt(0));
  view.setUint8(1, PROJ2D_MAGIC.charCodeAt(1));
  view.setUint8(2, PROJ2D_MAGIC.charCodeAt(2));
  view.setUint8(3, PROJ2D_MAGIC.charCodeAt(3));
  view.setUint32(4, PROJ2D_VERSION, true);
  view.setUint32(8, data.viewId, true);
  view.setUint32(12, data.segmentCount, true);
  view.setFloat64(16, data.originXMm, true);
  view.setFloat64(24, data.originYMm, true);
  view.setFloat64(32, data.bbox2d[0], true);
  view.setFloat64(40, data.bbox2d[1], true);
  view.setFloat64(48, data.bbox2d[2], true);
  view.setFloat64(56, data.bbox2d[3], true);

  for (let i = 0; i < data.segmentCount; i++) {
    const base = PROJ2D_HEADER_BYTES + i * SEGMENT_2D_RECORD_BYTES;
    const c = i * 4;
    view.setFloat64(base, data.coordsMm[c], true);
    view.setFloat64(base + 8, data.coordsMm[c + 1], true);
    view.setFloat64(base + 16, data.coordsMm[c + 2], true);
    view.setFloat64(base + 24, data.coordsMm[c + 3], true);
    view.setUint32(base + 32, data.rgba[i], true);
    view.setUint32(base + 36, data.layerIds[i], true);
    view.setUint32(base + 40, data.entityIds[i], true);
    view.setUint32(base + 44, data.styleFlags[i], true);
  }

  return buffer;
}
