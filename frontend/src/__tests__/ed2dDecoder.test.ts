import { describe, expect, it } from "vitest";
import {
  decodeProjection2DBuffer,
  encodeProjection2DBuffer,
  PROJ2D_HEADER_BYTES,
  SEGMENT_2D_RECORD_BYTES,
  STYLE_FLAG_HIDDEN,
  STYLE_LINEWEIGHT_SHIFT,
} from "@shared/cache-format/edrawcache_format";

describe("ED2D binary buffer codec", () => {
  it("encodes and decodes exact f64 coordinates and flags matching C++/Rust layout", () => {
    const buf = encodeProjection2DBuffer({
      viewId: 7,
      segmentCount: 2,
      originXMm: 12000.5,
      originYMm: -4500.25,
      bbox2d: [-100, -200, 24000, 18000],
      coordsMm: new Float64Array([10.5, 20.25, 300.75, 400.125, -5, -10, 50, 60]),
      rgba: new Uint32Array([0xff112233, 0xff445566]),
      layerIds: new Uint32Array([1, 3]),
      entityIds: new Uint32Array([42, 99]),
      styleFlags: new Uint32Array([
        (4 << STYLE_LINEWEIGHT_SHIFT) | STYLE_FLAG_HIDDEN,
        3 << STYLE_LINEWEIGHT_SHIFT,
      ]),
    });

    expect(buf.byteLength).toBe(PROJ2D_HEADER_BYTES + 2 * SEGMENT_2D_RECORD_BYTES);

    const decoded = decodeProjection2DBuffer(buf);
    expect(decoded.viewId).toBe(7);
    expect(decoded.segmentCount).toBe(2);
    expect(decoded.originXMm).toBe(12000.5);
    expect(decoded.coordsMm[2]).toBe(300.75);
    expect(decoded.rgba[0]).toBe(0xff112233);
    expect(decoded.layerIds[1]).toBe(3);
    expect(decoded.entityIds[1]).toBe(99);
    expect(decoded.styleFlags[0] & STYLE_FLAG_HIDDEN).toBe(STYLE_FLAG_HIDDEN);
  });
});
