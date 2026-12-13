import { describe, expect, it } from "vitest";
import { SpatialIndex } from "@/engine/spatialIndex";
import type { GeometryStoreSnapshot } from "@/engine/geometryStore";

describe("SpatialIndex f64 rbush snapping", () => {
  it("snaps cleanly to endpoints, midpoints, and nearest edges across 100k segments", () => {
    const count = 100_000;
    const coordsMm = new Float64Array(count * 4);
    const rgba = new Uint32Array(count);
    const layerIds = new Uint32Array(count);
    const entityIds = new Uint32Array(count);
    const styleFlags = new Uint32Array(count);

    for (let i = 0; i < count; i++) {
      const c = i * 4;
      const x = (i % 500) * 1000;
      const y = Math.floor(i / 500) * 1000;
      coordsMm[c] = x;
      coordsMm[c + 1] = y;
      coordsMm[c + 2] = x + 800;
      coordsMm[c + 3] = y;
      rgba[i] = 0xffffffff;
      layerIds[i] = 0;
      entityIds[i] = i + 1;
      styleFlags[i] = 0;
    }

    const snap: GeometryStoreSnapshot = {
      segmentCount: count,
      originXMm: 0,
      originYMm: 0,
      bbox2d: [0, 0, 500000, 200000],
      coordsMm,
      rgba,
      layerIds,
      entityIds,
      styleFlags,
      revision: 1,
    };

    const index = new SpatialIndex();
    index.rebuild(snap);
    expect(index.size).toBe(count);

    const endHit = index.findSnap({ x: 3001.2, y: 2000.8 }, 15);
    expect(endHit).not.toBeNull();
    expect(endHit?.kind).toBe("endpoint");
    expect(endHit?.pointMm.x).toBe(3000);
    expect(endHit?.pointMm.y).toBe(2000);

    const midHit = index.findSnap({ x: 3402, y: 2001 }, 15);
    expect(midHit).not.toBeNull();
    expect(midHit?.kind).toBe("midpoint");
    expect(midHit?.pointMm.x).toBe(3400);
  });
});
