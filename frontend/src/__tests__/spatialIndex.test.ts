import { describe, expect, it } from "vitest";
import { SpatialIndex } from "@/engine/spatialIndex";
import type { GeometryStoreSnapshot } from "@/engine/geometryStore";

function makeSnapshot(
  coords: number[],
  layers?: number[],
  entities?: number[]
): GeometryStoreSnapshot {
  const count = Math.floor(coords.length / 4);
  const coordsMm = new Float64Array(coords);
  const rgba = new Uint32Array(count).fill(0xffffffff);
  const layerIds = new Uint32Array(count);
  const entityIds = new Uint32Array(count);
  const styleFlags = new Uint32Array(count);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < count; i++) {
    const c = i * 4;
    minX = Math.min(minX, coordsMm[c], coordsMm[c + 2]);
    minY = Math.min(minY, coordsMm[c + 1], coordsMm[c + 3]);
    maxX = Math.max(maxX, coordsMm[c], coordsMm[c + 2]);
    maxY = Math.max(maxY, coordsMm[c + 1], coordsMm[c + 3]);
    layerIds[i] = layers ? layers[i] : 0;
    entityIds[i] = entities ? entities[i] : i + 1;
  }

  return {
    segmentCount: count,
    originXMm: 0,
    originYMm: 0,
    bbox2d: count > 0 ? [minX, minY, maxX, maxY] : [0, 0, 0, 0],
    coordsMm,
    rgba,
    layerIds,
    entityIds,
    styleFlags,
    revision: 1,
  };
}

describe("SpatialIndex flat CSR uniform grid snapping", () => {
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

  it("handles large spanning segments, layer filtering, and nearest fallback", () => {
    const snap = makeSnapshot(
      [
        // Segment 0: huge diagonal spanning full grid -> overflow largeSegs
        0, 0, 100000, 100000,
        // Segment 1: small segment on layer 2 near (50000, 50000)
        49900, 50000, 50100, 50000,
      ],
      [1, 2],
      [10, 20]
    );
    const index = new SpatialIndex();
    index.rebuild(snap);

    // Only layer 1 enabled: should snap nearest onto huge diagonal overflow segment
    const diagHit = index.findSnap({ x: 25002, y: 25000 }, 20, new Set([1]));
    expect(diagHit).not.toBeNull();
    expect(diagHit?.kind).toBe("nearest");
    expect(diagHit?.entityId).toBe(10);

    // Only layer 2 enabled: should snap midpoint on segment 1
    const midHit = index.findSnap({ x: 50003, y: 50002 }, 20, new Set([2]));
    expect(midHit).not.toBeNull();
    expect(midHit?.kind).toBe("midpoint");
    expect(midHit?.entityId).toBe(20);
  });

  it("handles degenerate flat horizontal and vertical bounding boxes", () => {
    const horiz = makeSnapshot([100, 50, 900, 50]);
    const hIndex = new SpatialIndex();
    hIndex.rebuild(horiz);
    const hHit = hIndex.findSnap({ x: 501, y: 52 }, 10);
    expect(hHit?.kind).toBe("midpoint");
    expect(hHit?.pointMm.x).toBe(500);
    expect(hHit?.pointMm.y).toBe(50);

    const vert = makeSnapshot([200, 0, 200, 800]);
    const vIndex = new SpatialIndex();
    vIndex.rebuild(vert);
    const vHit = vIndex.findSnap({ x: 201, y: 799 }, 10);
    expect(vHit?.kind).toBe("endpoint");
    expect(vHit?.pointMm.y).toBe(800);
  });

  it("rebuilds 500k segments quickly without object heap churn", () => {
    const count = 500_000;
    const coordsMm = new Float64Array(count * 4);
    for (let i = 0; i < count; i++) {
      const c = i * 4;
      const x = (i % 1000) * 100;
      const y = Math.floor(i / 1000) * 100;
      coordsMm[c] = x;
      coordsMm[c + 1] = y;
      coordsMm[c + 2] = x + 60;
      coordsMm[c + 3] = y + 20;
    }
    const snap: GeometryStoreSnapshot = {
      segmentCount: count,
      originXMm: 0,
      originYMm: 0,
      bbox2d: [0, 0, 100060, 50020],
      coordsMm,
      rgba: new Uint32Array(count),
      layerIds: new Uint32Array(count),
      entityIds: new Uint32Array(count),
      styleFlags: new Uint32Array(count),
      revision: 1,
    };

    const index = new SpatialIndex();
    const t0 = performance.now();
    index.rebuild(snap);
    const elapsedMs = performance.now() - t0;
    expect(index.size).toBe(count);
    expect(elapsedMs).toBeLessThan(5000);
    expect(index.findSnap({ x: 1000, y: 1000 }, 15)?.kind).toBe("endpoint");
  });
});
