import {
  decodeProjection2DBuffer,
  STYLE_FLAG_HIDDEN,
  STYLE_LINEWEIGHT_SHIFT,
  type DecodedProjection2D,
} from "@shared/cache-format/edrawcache_format";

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
    revision,
  };
}

// Off-React typed-array storage for 1,000,000+ projected 2D segments in f64 mm across multiple views.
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
      revision: ++this.revisionSeq,
    };
    this.views.set(targetViewId, snapshot);
    this.notify();
    return snapshot;
  }

  loadDemoFacilityFloorplan(viewId?: number): GeometryStoreSnapshot {
    // 6-bay industrial site layout in real-world millimeters (48m x 24m)
    const segs: Array<[number, number, number, number, number, number, number, number]> = [];
    const pushSeg = (
      x0: number,
      y0: number,
      x1: number,
      y1: number,
      rgba: number,
      layerId: number,
      entityId: number,
      flags: number
    ) => {
      segs.push([x0, y0, x1, y1, rgba, layerId, entityId, flags]);
    };

    const addRect = (
      x: number,
      y: number,
      w: number,
      h: number,
      rgba: number,
      layerId: number,
      entityId: number,
      lwIndex: number,
      hidden = false
    ) => {
      const flags =
        (lwIndex << STYLE_LINEWEIGHT_SHIFT) | (hidden ? STYLE_FLAG_HIDDEN : 0);
      pushSeg(x, y, x + w, y, rgba, layerId, entityId, flags);
      pushSeg(x + w, y, x + w, y + h, rgba, layerId, entityId, flags);
      pushSeg(x + w, y + h, x, y + h, rgba, layerId, entityId, flags);
      pushSeg(x, y + h, x, y, rgba, layerId, entityId, flags);
    };

    // Layer 0: Structural Slab Outline (slate)
    addRect(0, 0, 48000, 24000, 0xff94a3b8, 0, 1, 5);
    addRect(300, 300, 47400, 23400, 0xff64748b, 0, 1, 3);

    // Layer 1: Steel Column Grid (6x3 bays, cyan/blue)
    let entitySeq = 10;
    for (let gx = 0; gx <= 6; gx++) {
      for (let gy = 0; gy <= 3; gy++) {
        const cx = gx * 8000;
        const cy = gy * 8000;
        addRect(cx - 200, cy - 200, 400, 400, 0xffef9a38, 1, entitySeq++, 4);
      }
    }

    // Layer 2: Conveyor Line & Equipment (amber + dashed overhead gantry)
    for (let bay = 0; bay < 5; bay++) {
      const x = 4000 + bay * 8000;
      addRect(x, 6500, 7200, 2200, 0xff24b4f5, 2, 100 + bay, 3);
      // Rollers
      for (let rx = x + 600; rx < x + 7000; rx += 600) {
        pushSeg(rx, 6550, rx, 8650, 0xff67d4fc, 2, 100 + bay, 2 << STYLE_LINEWEIGHT_SHIFT);
      }
      // Hidden overhead clearance envelope
      addRect(x - 300, 6100, 7800, 3000, 0xff9e9ea6, 3, 200 + bay, 2, true);
    }

    // Layer 3: Site Utility Piping Run (emerald)
    pushSeg(2000, 18500, 46000, 18500, 0xff81d434, 3, 301, 4 << STYLE_LINEWEIGHT_SHIFT);
    pushSeg(2000, 19200, 46000, 19200, 0xff81d434, 3, 301, 4 << STYLE_LINEWEIGHT_SHIFT);

    const n = segs.length;
    const coordsMm = new Float64Array(n * 4);
    const rgba = new Uint32Array(n);
    const layerIds = new Uint32Array(n);
    const entityIds = new Uint32Array(n);
    const styleFlags = new Uint32Array(n);

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (let i = 0; i < n; i++) {
      const [x0, y0, x1, y1, col, lid, eid, flags] = segs[i];
      const c = i * 4;
      coordsMm[c] = x0;
      coordsMm[c + 1] = y0;
      coordsMm[c + 2] = x1;
      coordsMm[c + 3] = y1;
      rgba[i] = col;
      layerIds[i] = lid;
      entityIds[i] = eid;
      styleFlags[i] = flags;
      minX = Math.min(minX, x0, x1);
      minY = Math.min(minY, y0, y1);
      maxX = Math.max(maxX, x0, x1);
      maxY = Math.max(maxY, y0, y1);
    }

    const targetViewId = viewId ?? this.activeViewId;
    const snapshot: GeometryStoreSnapshot = {
      viewId: targetViewId,
      segmentCount: n,
      originXMm: (minX + maxX) * 0.5,
      originYMm: (minY + maxY) * 0.5,
      bbox2d: [minX, minY, maxX, maxY],
      coordsMm,
      rgba,
      layerIds,
      entityIds,
      styleFlags,
      revision: ++this.revisionSeq,
    };
    this.views.set(targetViewId, snapshot);
    this.notify();
    return snapshot;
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
