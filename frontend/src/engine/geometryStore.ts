import {
  decodeProjection2DBuffer,
  STYLE_FLAG_HIDDEN,
  STYLE_LINEWEIGHT_SHIFT,
  type DecodedProjection2D,
} from "@shared/cache-format/edrawcache_format";
import type { ShadedMesh2D } from "./shadeDecoder";
import { getViewPresetMatrix } from "./viewPresets";
import type { StandardViewOrientation } from "@/types/cad";

export interface GeometryStoreSnapshot {
  viewId?: number;
  segmentCount: number;
  originXMm: number;
  originYMm: number;
  bbox2d: [number, number, number, number];
  coordsMm: Float64Array;
  rgba: Uint32Array;
  layerIds: Uint32Array;
  entityIds: Uint32Array;
  styleFlags: Uint32Array;
  shadedMesh?: ShadedMesh2D | null;
  revision: number;
}

function createEmptySnapshot(revision: number, viewId?: number): GeometryStoreSnapshot {
  return {
    ...(viewId !== undefined ? { viewId } : {}),
    segmentCount: 0,
    originXMm: 0,
    originYMm: 0,
    bbox2d: [0, 0, 0, 0],
    coordsMm: new Float64Array(0),
    rgba: new Uint32Array(0),
    layerIds: new Uint32Array(0),
    entityIds: new Uint32Array(0),
    styleFlags: new Uint32Array(0),
    shadedMesh: null,
    revision,
  };
}

interface DemoBox {
  x0: number; y0: number; z0: number;
  x1: number; y1: number; z1: number;
  rgba: number;
  layerId: number;
  entityId: number;
  lwIndex: number;
  hidden?: boolean;
  skipShade?: boolean;
}

function buildDemoFacilityBoxes(): DemoBox[] {
  const boxes: DemoBox[] = [];
  // Concrete structural slab (48m x 24m x 0.4m)
  boxes.push({
    x0: 0, y0: 0, z0: 0, x1: 48000, y1: 24000, z1: 400,
    rgba: 0xffcbd5e1, layerId: 0, entityId: 1, lwIndex: 5,
  });
  // Perimeter dwarf curb wall
  boxes.push({
    x0: 300, y0: 300, z0: 400, x1: 47700, y1: 700, z1: 1600,
    rgba: 0xff94a3b8, layerId: 0, entityId: 2, lwIndex: 3,
  });
  boxes.push({
    x0: 300, y0: 23300, z0: 400, x1: 47700, y1: 23700, z1: 1600,
    rgba: 0xff94a3b8, layerId: 0, entityId: 3, lwIndex: 3,
  });

  // 28 Steel columns (7x4 grid, height 8.6m) + roof girders along X
  let entitySeq = 10;
  for (let gx = 0; gx <= 6; gx++) {
    for (let gy = 0; gy <= 3; gy++) {
      const cx = gx * 8000;
      const cy = gy * 8000;
      boxes.push({
        x0: cx - 220, y0: cy - 220, z0: 400, x1: cx + 220, y1: cy + 220, z1: 8600,
        rgba: 0xffef9a38, layerId: 1, entityId: entitySeq++, lwIndex: 4,
      });
    }
  }
  for (let gy = 0; gy <= 3; gy++) {
    const cy = gy * 8000;
    boxes.push({
      x0: 0, y0: cy - 180, z0: 8400, x1: 48000, y1: cy + 180, z1: 9000,
      rgba: 0xffd97706, layerId: 1, entityId: 60 + gy, lwIndex: 3,
    });
  }

  // 5 Conveyor runs + hidden clearance envelopes
  for (let bay = 0; bay < 5; bay++) {
    const x = 4000 + bay * 8000;
    boxes.push({
      x0: x, y0: 6500, z0: 900, x1: x + 7200, y1: 8700, z1: 2400,
      rgba: 0xff24b4f5, layerId: 2, entityId: 100 + bay, lwIndex: 3,
    });
    // Support legs
    boxes.push({
      x0: x + 400, y0: 6700, z0: 400, x1: x + 750, y1: 8500, z1: 900,
      rgba: 0xff0284c7, layerId: 2, entityId: 120 + bay, lwIndex: 2,
    });
    boxes.push({
      x0: x + 6450, y0: 6700, z0: 400, x1: x + 6800, y1: 8500, z1: 900,
      rgba: 0xff0284c7, layerId: 2, entityId: 140 + bay, lwIndex: 2,
    });
    // Hidden clearance envelope (wireframe dashed only, not shaded)
    boxes.push({
      x0: x - 300, y0: 6100, z0: 2400, x1: x + 7500, y1: 9100, z1: 4200,
      rgba: 0xff9e9ea6, layerId: 3, entityId: 200 + bay, lwIndex: 2, hidden: true, skipShade: true,
    });
  }

  // Overhead utility piping runs
  boxes.push({
    x0: 2000, y0: 18300, z0: 5400, x1: 46000, y1: 18700, z1: 5800,
    rgba: 0xff81d434, layerId: 3, entityId: 301, lwIndex: 4,
  });
  boxes.push({
    x0: 2000, y0: 19000, z0: 5400, x1: 46000, y1: 19400, z1: 5800,
    rgba: 0xff22c55e, layerId: 3, entityId: 302, lwIndex: 4,
  });

  // Control mezzanine enclosure
  boxes.push({
    x0: 36000, y0: 13000, z0: 400, x1: 46500, y1: 21500, z1: 3800,
    rgba: 0xff60a5fa, layerId: 2, entityId: 350, lwIndex: 3,
  });
  return boxes;
}

const BOX_EDGES: ReadonlyArray<[number, number]> = [
  [0, 1], [1, 3], [3, 2], [2, 0],
  [4, 5], [5, 7], [7, 6], [6, 4],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

// Six quad faces split into triangles (CCW outward normals)
const BOX_FACES: ReadonlyArray<[number, number, number, number]> = [
  [0, 2, 3, 1], // -Z bottom
  [4, 5, 7, 6], // +Z top
  [0, 1, 5, 4], // -Y front
  [2, 6, 7, 3], // +Y back
  [0, 4, 6, 2], // -X left
  [1, 3, 7, 5], // +X right
];

function projectDemo3DToSnapshot(
  viewId: number,
  viewMatrix: readonly number[]
): Omit<GeometryStoreSnapshot, "revision"> {
  const boxes = buildDemoFacilityBoxes();
  const m = viewMatrix;
  const xform = (x: number, y: number, z: number): [number, number, number] => [
    m[0] * x + m[1] * y + m[2] * z + m[3],
    m[4] * x + m[5] * y + m[6] * z + m[7],
    m[8] * x + m[9] * y + m[10] * z + m[11],
  ];

  const segs: Array<[number, number, number, number, number, number, number, number]> = [];
  const rawTris: Array<{
    p0: [number, number, number];
    p1: [number, number, number];
    p2: [number, number, number];
    zAvg: number;
    rgba: number;
    entityId: number;
    layerId: number;
  }> = [];

  // Soft 3-point matte CAD studio lighting matching Autodesk Inventor
  const k1x = 0.35, k1y = 0.45, k1z = 0.82;
  const k1Len = Math.hypot(k1x, k1y, k1z);
  const nk1x = k1x / k1Len, nk1y = k1y / k1Len, nk1z = k1z / k1Len;
  const k2x = -0.4, k2y = -0.2, k2z = 0.9;
  const k2Len = Math.hypot(k2x, k2y, k2z);
  const nk2x = k2x / k2Len, nk2y = k2y / k2Len, nk2z = k2z / k2Len;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;

  // Store projected solid quads for fast demo edge-occlusion classification
  const occQuads: Array<{
    entityId: number;
    minX: number; maxX: number; minY: number; maxY: number;
    minZ: number; maxZ: number;
    pts: Array<[number, number, number]>;
  }> = [];

  interface RawEdge {
    x0: number; y0: number; z0: number;
    x1: number; y1: number; z1: number;
    rgba: number; layerId: number; entityId: number; lwIndex: number;
    hidden: boolean; skipOcc: boolean;
  }
  const rawEdges: RawEdge[] = [];

  for (const b of boxes) {
    const corners: Array<[number, number, number]> = [
      xform(b.x0, b.y0, b.z0),
      xform(b.x1, b.y0, b.z0),
      xform(b.x0, b.y1, b.z0),
      xform(b.x1, b.y1, b.z0),
      xform(b.x0, b.y0, b.z1),
      xform(b.x1, b.y0, b.z1),
      xform(b.x0, b.y1, b.z1),
      xform(b.x1, b.y1, b.z1),
    ];

    for (const [i0, i1] of BOX_EDGES) {
      const a = corners[i0];
      const c = corners[i1];
      if (Math.hypot(c[0] - a[0], c[1] - a[1]) < 1e-2) continue;
      rawEdges.push({
        x0: a[0], y0: a[1], z0: a[2],
        x1: c[0], y1: c[1], z1: c[2],
        rgba: b.rgba, layerId: b.layerId, entityId: b.entityId, lwIndex: b.lwIndex,
        hidden: Boolean(b.hidden), skipOcc: Boolean(b.skipShade),
      });
      minX = Math.min(minX, a[0], c[0]);
      minY = Math.min(minY, a[1], c[1]);
      maxX = Math.max(maxX, a[0], c[0]);
      maxY = Math.max(maxY, a[1], c[1]);
      minZ = Math.min(minZ, a[2], c[2]);
      maxZ = Math.max(maxZ, a[2], c[2]);
    }

    if (!b.skipShade) {
      const br = b.rgba & 0xff;
      const bg = (b.rgba >> 8) & 0xff;
      const bb = (b.rgba >> 16) & 0xff;
      const ba = (b.rgba >>> 24) & 0xff;
      for (const [i0, i1, i2, i3] of BOX_FACES) {
        const p0 = corners[i0], p1 = corners[i1], p2 = corners[i2], p3 = corners[i3];
        const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
        const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
        const nx = e1y * e2z - e1z * e2y;
        const ny = e1z * e2x - e1x * e2z;
        const nz = e1x * e2y - e1y * e2x;
        const area2 = Math.abs((p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1]));
        if (area2 < 1e-1) continue;
        const nLen = Math.hypot(nx, ny, nz) || 1;
        const keyNdl = Math.abs((nx * nk1x + ny * nk1y + nz * nk1z) / nLen);
        const fillNdl = Math.abs((nx * nk2x + ny * nk2y + nz * nk2z) / nLen);
        const diffuse = Math.min(1, Math.max(0.62, 0.62 + 0.30 * keyNdl + 0.08 * fillNdl));
        const r = Math.min(255, Math.max(0, Math.round(br * diffuse)));
        const g = Math.min(255, Math.max(0, Math.round(bg * diffuse)));
        const bl = Math.min(255, Math.max(0, Math.round(bb * diffuse)));
        const litRgba = (r | (g << 8) | (bl << 16) | ((ba || 255) << 24)) >>> 0;
        rawTris.push({ p0, p1, p2, zAvg: (p0[2] + p1[2] + p2[2]) / 3, rgba: litRgba, entityId: b.entityId, layerId: b.layerId });
        rawTris.push({ p0, p1: p2, p2: p3, zAvg: (p0[2] + p2[2] + p3[2]) / 3, rgba: litRgba, entityId: b.entityId, layerId: b.layerId });

        occQuads.push({
          entityId: b.entityId,
          minX: Math.min(p0[0], p1[0], p2[0], p3[0]),
          maxX: Math.max(p0[0], p1[0], p2[0], p3[0]),
          minY: Math.min(p0[1], p1[1], p2[1], p3[1]),
          maxY: Math.max(p0[1], p1[1], p2[1], p3[1]),
          minZ: Math.min(p0[2], p1[2], p2[2], p3[2]),
          maxZ: Math.max(p0[2], p1[2], p2[2], p3[2]),
          pts: [p0, p1, p2, p3],
        });
      }
    }
  }

  // Fast midpoint occlusion classification so browser demo matches C++ Z-buffer HLR
  const pointInQuad2D = (px: number, py: number, pts: Array<[number, number, number]>): boolean => {
    let pos = 0, neg = 0;
    for (let i = 0; i < 4; i++) {
      const a = pts[i];
      const b = pts[(i + 1) & 3];
      const cross = (b[0] - a[0]) * (py - a[1]) - (b[1] - a[1]) * (px - a[0]);
      if (cross > 1e-2) pos++;
      else if (cross < -1e-2) neg++;
      if (pos > 0 && neg > 0) return false;
    }
    return true;
  };
  const quadZAt = (px: number, py: number, pts: Array<[number, number, number]>): number => {
    const p0 = pts[0], p1 = pts[1], p2 = pts[2];
    const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
    const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    if (Math.abs(nz) < 1e-5) return Math.max(p0[2], p1[2], p2[2]);
    return p0[2] - (nx * (px - p0[0]) + ny * (py - p0[1])) / nz;
  };

  for (const e of rawEdges) {
    let isHidden = e.hidden;
    if (!isHidden && !e.skipOcc) {
      const mx = 0.5 * (e.x0 + e.x1);
      const my = 0.5 * (e.y0 + e.y1);
      const mz = 0.5 * (e.z0 + e.z1);
      for (const q of occQuads) {
        if (q.maxZ <= mz + 1.5) continue;
        if (mx < q.minX + 0.5 || mx > q.maxX - 0.5 || my < q.minY + 0.5 || my > q.maxY - 0.5) continue;
        if (!pointInQuad2D(mx, my, q.pts)) continue;
        const qz = quadZAt(mx, my, q.pts);
        const bias = q.entityId === e.entityId ? 2.5 : 1.0;
        if (qz > mz + bias) {
          isHidden = true;
          break;
        }
      }
    }
    const flags = (e.lwIndex << STYLE_LINEWEIGHT_SHIFT) | (isHidden ? STYLE_FLAG_HIDDEN : 0);
    segs.push([e.x0, e.y0, e.x1, e.y1, e.rgba, e.layerId, e.entityId, flags]);
  }

  // Draw order: hidden first, visible on top
  segs.sort((a, b) => (a[7] & STYLE_FLAG_HIDDEN) - (b[7] & STYLE_FLAG_HIDDEN));

  rawTris.sort((a, b) => a.zAvg - b.zAvg);

  const n = segs.length;
  const coordsMm = new Float64Array(n * 4);
  const rgba = new Uint32Array(n);
  const layerIds = new Uint32Array(n);
  const entityIds = new Uint32Array(n);
  const styleFlags = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const [x0, y0, x1, y1, col, lid, eid, fl] = segs[i];
    coordsMm[i * 4 + 0] = x0;
    coordsMm[i * 4 + 1] = y0;
    coordsMm[i * 4 + 2] = x1;
    coordsMm[i * 4 + 3] = y1;
    rgba[i] = col >>> 0;
    layerIds[i] = lid;
    entityIds[i] = eid;
    styleFlags[i] = fl;
  }

  if (!Number.isFinite(minX)) {
    minX = 0; minY = 0; maxX = 48000; maxY = 24000; minZ = 0; maxZ = 9000;
  }
  const ox = 0.5 * (minX + maxX);
  const oy = 0.5 * (minY + maxY);
  const zSpan = Math.max(maxZ - minZ, 1e-3);
  const normZ = (z: number) => Math.max(0, Math.min(1, (maxZ - z) / zSpan));

  const nt = rawTris.length;
  const triCoords = new Float32Array(nt * 6);
  const triZ = new Float32Array(nt * 3);
  const triRgba = new Uint32Array(nt);
  const triEnt = new Uint32Array(nt);
  const triLay = new Uint32Array(nt);
  for (let i = 0; i < nt; i++) {
    const t = rawTris[i];
    triCoords[i * 6 + 0] = t.p0[0] - ox;
    triCoords[i * 6 + 1] = t.p0[1] - oy;
    triCoords[i * 6 + 2] = t.p1[0] - ox;
    triCoords[i * 6 + 3] = t.p1[1] - oy;
    triCoords[i * 6 + 4] = t.p2[0] - ox;
    triCoords[i * 6 + 5] = t.p2[1] - oy;
    triZ[i * 3 + 0] = normZ(t.p0[2]);
    triZ[i * 3 + 1] = normZ(t.p1[2]);
    triZ[i * 3 + 2] = normZ(t.p2[2]);
    triRgba[i] = t.rgba;
    triEnt[i] = t.entityId;
    triLay[i] = t.layerId;
  }

  const shadedMesh: ShadedMesh2D = {
    viewId,
    triangleCount: nt,
    originXMm: ox,
    originYMm: oy,
    coordsRelF32: triCoords,
    zRelF32: triZ,
    rgba: triRgba,
    entityIds: triEnt,
    layerIds: triLay,
  };

  return {
    viewId,
    segmentCount: n,
    originXMm: ox,
    originYMm: oy,
    bbox2d: [minX, minY, maxX, maxY],
    coordsMm,
    rgba,
    layerIds,
    entityIds,
    styleFlags,
    shadedMesh,
  };
}

// Off-React typed-array storage for 1,000,000+ projected 2D segments + shaded faces in f64 mm across multiple views.
class GeometryStore {
  private readonly views = new Map<number, GeometryStoreSnapshot>();
  private activeViewId = 1;
  private revisionSeq = 0;
  private readonly emptySnapshot: GeometryStoreSnapshot = createEmptySnapshot(0);

  private listeners = new Set<() => void>();

  setViewSnapshot(
    viewId: number,
    snapshot: Omit<GeometryStoreSnapshot, "revision"> & { revision?: number }
  ): GeometryStoreSnapshot {
    const stored: GeometryStoreSnapshot = {
      ...snapshot,
      viewId,
      revision: ++this.revisionSeq,
    };
    this.views.set(viewId, stored);
    this.notify();
    return stored;
  }

  setViewShadedMesh(viewId: number, mesh: ShadedMesh2D | null): void {
    const cur = this.views.get(viewId);
    if (!cur) return;
    this.views.set(viewId, {
      ...cur,
      shadedMesh: mesh,
      revision: ++this.revisionSeq,
    });
    this.notify();
  }

  getViewSnapshot(viewId: number): GeometryStoreSnapshot | undefined {
    return this.views.get(viewId);
  }

  getAllViewSnapshots(): Map<number, GeometryStoreSnapshot> {
    return new Map(this.views);
  }

  deleteViewSnapshot(viewId: number): void {
    if (this.views.delete(viewId)) {
      this.notify();
    }
  }

  setActiveViewId(viewId: number): void {
    if (this.activeViewId !== viewId) {
      this.activeViewId = viewId;
      this.notify();
    }
  }

  getActiveViewId(): number {
    return this.activeViewId;
  }

  loadFromEd2dBuffer(buffer: ArrayBuffer, viewId?: number): GeometryStoreSnapshot {
    const decoded: DecodedProjection2D = decodeProjection2DBuffer(buffer);
    const targetViewId =
      viewId !== undefined ? viewId : decoded.viewId > 0 ? decoded.viewId : this.activeViewId;
    if (viewId === undefined) {
      this.activeViewId = targetViewId;
    }
    const snapshot: GeometryStoreSnapshot = {
      viewId: targetViewId,
      segmentCount: decoded.segmentCount,
      originXMm: decoded.originXMm,
      originYMm: decoded.originYMm,
      bbox2d: decoded.bbox2d,
      coordsMm: decoded.coordsMm,
      rgba: decoded.rgba,
      layerIds: decoded.layerIds,
      entityIds: decoded.entityIds,
      styleFlags: decoded.styleFlags,
      shadedMesh: null,
      revision: ++this.revisionSeq,
    };
    this.views.set(targetViewId, snapshot);
    this.notify();
    return snapshot;
  }

  clearAllViews(): void {
    this.views.clear();
    this.activeViewId = 1;
    this.revisionSeq++;
    this.notify();
  }

  loadDemoProjectionForOrientation(
    viewId: number,
    orientation: StandardViewOrientation = "top",
    viewMatrix?: readonly number[]
  ): GeometryStoreSnapshot {
    const mat = viewMatrix && viewMatrix.length === 16 ? viewMatrix : getViewPresetMatrix(orientation);
    const snap = projectDemo3DToSnapshot(viewId, mat);
    return this.setViewSnapshot(viewId, snap);
  }

  loadDemoFacilityFloorplan(viewId?: number): GeometryStoreSnapshot {
    const targetViewId = viewId ?? this.activeViewId;
    const snap = projectDemo3DToSnapshot(targetViewId, getViewPresetMatrix("top"));
    return this.setViewSnapshot(targetViewId, snap);
  }

  getSnapshot(): GeometryStoreSnapshot {
    return this.views.get(this.activeViewId) ?? this.emptySnapshot;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  clearForTests(): void {
    this.views.clear();
    this.activeViewId = 1;
    this.notify();
  }

  private notify(): void {
    for (const fn of this.listeners) fn();
  }
}

export const geometryStore = new GeometryStore();
