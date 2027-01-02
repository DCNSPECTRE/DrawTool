import type { Point2DMm, SketchEntity } from "@/types/cad";
import type { GeometryStoreSnapshot } from "./geometryStore";

export type SnapKind = "endpoint" | "midpoint" | "nearest" | "center";

export interface SnapQueryOptions {
  hiddenEntityIds?: ReadonlySet<number>;
  osnapModes?: Partial<{
    endpoint: boolean;
    midpoint: boolean;
    nearest: boolean;
    center: boolean;
  }>;
  sketchEntities?: readonly SketchEntity[];
}

export interface SpatialSegmentItem {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  segmentIndex: number;
  entityId: number;
  layerId: number;
}

export interface SnapCandidate {
  kind: SnapKind;
  pointMm: Point2DMm;
  segmentIndex: number;
  entityId: number;
  distanceMm: number;
}

const GRID_DIM = 256;
const CELL_COUNT = GRID_DIM * GRID_DIM;
const COARSE_DIM = 32;
const COARSE_CELL_COUNT = COARSE_DIM * COARSE_DIM;
const MAX_CELLS_PER_SEG = 16;
const HIGH_ZOOM_BUDGET_THRESHOLD = 25_000;
const MAX_CANDIDATES_BUDGET = 8_192;

function distSqPointToSegment(
  px: number,
  py: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): { distSq: number; nx: number; ny: number } {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) {
    const ex = px - x0;
    const ey = py - y0;
    return { distSq: ex * ex + ey * ey, nx: x0, ny: y0 };
  }
  const t = Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / lenSq));
  const nx = x0 + t * dx;
  const ny = y0 + t * dy;
  const ex = px - nx;
  const ey = py - ny;
  return { distSq: ex * ex + ey * ey, nx, ny };
}

/**
 * Zero-object-allocation Flat CSR 2D Uniform Spatial Grid.
 * Eliminates millions of JS heap objects and GC stalls during large CAD viewer loads.
 */
export class SpatialIndex {
  private coordsMm: Float64Array = new Float64Array(0);
  private entityIds: Uint32Array = new Uint32Array(0);
  private layerIds: Uint32Array = new Uint32Array(0);
  private count = 0;

  private minX = 0;
  private minY = 0;
  private maxX = 0;
  private maxY = 0;
  private invCellW = 1;
  private invCellH = 1;
  private invCoarseW = 1;
  private invCoarseH = 1;

  private cellOffsets: Uint32Array = new Uint32Array(CELL_COUNT + 1);
  private cellItems: Uint32Array = new Uint32Array(0);
  private coarseOffsets: Uint32Array = new Uint32Array(COARSE_CELL_COUNT + 1);
  private coarseItems: Uint32Array = new Uint32Array(0);
  private largeSegs: Uint32Array = new Uint32Array(0);
  private visitStamp: Uint32Array = new Uint32Array(0);
  private stampId = 0;

  rebuild(snapshot: GeometryStoreSnapshot): void {
    const n = snapshot.segmentCount;
    this.coordsMm = snapshot.coordsMm;
    this.entityIds = snapshot.entityIds;
    this.layerIds = snapshot.layerIds;
    this.count = n;
    this.stampId = 0;

    if (n === 0) {
      this.cellOffsets.fill(0);
      this.cellItems = new Uint32Array(0);
      this.coarseOffsets.fill(0);
      this.coarseItems = new Uint32Array(0);
      this.largeSegs = new Uint32Array(0);
      this.visitStamp = new Uint32Array(0);
      return;
    }

    let minX = snapshot.bbox2d[0];
    let minY = snapshot.bbox2d[1];
    let maxX = snapshot.bbox2d[2];
    let maxY = snapshot.bbox2d[3];

    if (
      !Number.isFinite(minX) ||
      !Number.isFinite(minY) ||
      !Number.isFinite(maxX) ||
      !Number.isFinite(maxY) ||
      maxX < minX ||
      maxY < minY
    ) {
      minX = Infinity;
      minY = Infinity;
      maxX = -Infinity;
      maxY = -Infinity;
      for (let i = 0; i < n; i++) {
        const c = i * 4;
        const x0 = this.coordsMm[c];
        const y0 = this.coordsMm[c + 1];
        const x1 = this.coordsMm[c + 2];
        const y1 = this.coordsMm[c + 3];
        if (x0 < minX) minX = x0;
        if (x1 < minX) minX = x1;
        if (y0 < minY) minY = y0;
        if (y1 < minY) minY = y1;
        if (x0 > maxX) maxX = x0;
        if (x1 > maxX) maxX = x1;
        if (y0 > maxY) maxY = y0;
        if (y1 > maxY) maxY = y1;
      }
    }

    const spanX = Math.max(maxX - minX, 1e-3);
    const spanY = Math.max(maxY - minY, 1e-3);
    this.minX = minX;
    this.minY = minY;
    this.maxX = minX + spanX;
    this.maxY = minY + spanY;
    this.invCellW = GRID_DIM / spanX;
    this.invCellH = GRID_DIM / spanY;
    this.invCoarseW = COARSE_DIM / spanX;
    this.invCoarseH = COARSE_DIM / spanY;

    const counts = new Uint32Array(CELL_COUNT);
    const coarseCounts = new Uint32Array(COARSE_CELL_COUNT);
    const maxDim = GRID_DIM - 1;
    const maxCoarseDim = COARSE_DIM - 1;
    let totalRefs = 0;
    let totalCoarseRefs = 0;
    let largeCount = 0;

    // Pass 1: count cell references + coarse-grid refs for larger segments + huge overflow
    for (let i = 0; i < n; i++) {
      const c = i * 4;
      const x0 = this.coordsMm[c];
      const y0 = this.coordsMm[c + 1];
      const x1 = this.coordsMm[c + 2];
      const y1 = this.coordsMm[c + 3];

      const sminX = x0 < x1 ? x0 : x1;
      const smaxX = x0 > x1 ? x0 : x1;
      const sminY = y0 < y1 ? y0 : y1;
      const smaxY = y0 > y1 ? y0 : y1;

      const cx0 = this.clampCell((sminX - this.minX) * this.invCellW, maxDim);
      const cx1 = this.clampCell((smaxX - this.minX) * this.invCellW, maxDim);
      const cy0 = this.clampCell((sminY - this.minY) * this.invCellH, maxDim);
      const cy1 = this.clampCell((smaxY - this.minY) * this.invCellH, maxDim);

      const cellSpan = (cx1 - cx0 + 1) * (cy1 - cy0 + 1);
      if (cellSpan > MAX_CELLS_PER_SEG) {
        const kx0 = this.clampCell((sminX - this.minX) * this.invCoarseW, maxCoarseDim);
        const kx1 = this.clampCell((smaxX - this.minX) * this.invCoarseW, maxCoarseDim);
        const ky0 = this.clampCell((sminY - this.minY) * this.invCoarseH, maxCoarseDim);
        const ky1 = this.clampCell((smaxY - this.minY) * this.invCoarseH, maxCoarseDim);
        const coarseSpan = (kx1 - kx0 + 1) * (ky1 - ky0 + 1);
        if (coarseSpan <= MAX_CELLS_PER_SEG * 2) {
          totalCoarseRefs += coarseSpan;
          for (let ky = ky0; ky <= ky1; ky++) {
            const row = ky * COARSE_DIM;
            for (let kx = kx0; kx <= kx1; kx++) {
              coarseCounts[row + kx]++;
            }
          }
        } else {
          largeCount++;
        }
        continue;
      }
      totalRefs += cellSpan;
      for (let cy = cy0; cy <= cy1; cy++) {
        const row = cy * GRID_DIM;
        for (let cx = cx0; cx <= cx1; cx++) {
          counts[row + cx]++;
        }
      }
    }

    // Prefix sum to build CSR offsets
    this.cellOffsets = new Uint32Array(CELL_COUNT + 1);
    let running = 0;
    for (let cell = 0; cell < CELL_COUNT; cell++) {
      this.cellOffsets[cell] = running;
      running += counts[cell];
    }
    this.cellOffsets[CELL_COUNT] = running;

    this.coarseOffsets = new Uint32Array(COARSE_CELL_COUNT + 1);
    let coarseRunning = 0;
    for (let cell = 0; cell < COARSE_CELL_COUNT; cell++) {
      this.coarseOffsets[cell] = coarseRunning;
      coarseRunning += coarseCounts[cell];
    }
    this.coarseOffsets[COARSE_CELL_COUNT] = coarseRunning;

    const writeCursor = this.cellOffsets.slice(0, CELL_COUNT);
    const coarseWriteCursor = this.coarseOffsets.slice(0, COARSE_CELL_COUNT);
    this.cellItems = new Uint32Array(totalRefs);
    this.coarseItems = new Uint32Array(totalCoarseRefs);
    this.largeSegs = new Uint32Array(largeCount);
    this.visitStamp = new Uint32Array(n);

    // Pass 2: scatter segment indices into fine CSR, coarse CSR, and huge overflow
    let largeIdx = 0;
    for (let i = 0; i < n; i++) {
      const c = i * 4;
      const x0 = this.coordsMm[c];
      const y0 = this.coordsMm[c + 1];
      const x1 = this.coordsMm[c + 2];
      const y1 = this.coordsMm[c + 3];

      const sminX = x0 < x1 ? x0 : x1;
      const smaxX = x0 > x1 ? x0 : x1;
      const sminY = y0 < y1 ? y0 : y1;
      const smaxY = y0 > y1 ? y0 : y1;

      const cx0 = this.clampCell((sminX - this.minX) * this.invCellW, maxDim);
      const cx1 = this.clampCell((smaxX - this.minX) * this.invCellW, maxDim);
      const cy0 = this.clampCell((sminY - this.minY) * this.invCellH, maxDim);
      const cy1 = this.clampCell((smaxY - this.minY) * this.invCellH, maxDim);

      const cellSpan = (cx1 - cx0 + 1) * (cy1 - cy0 + 1);
      if (cellSpan > MAX_CELLS_PER_SEG) {
        const kx0 = this.clampCell((sminX - this.minX) * this.invCoarseW, maxCoarseDim);
        const kx1 = this.clampCell((smaxX - this.minX) * this.invCoarseW, maxCoarseDim);
        const ky0 = this.clampCell((sminY - this.minY) * this.invCoarseH, maxCoarseDim);
        const ky1 = this.clampCell((smaxY - this.minY) * this.invCoarseH, maxCoarseDim);
        const coarseSpan = (kx1 - kx0 + 1) * (ky1 - ky0 + 1);
        if (coarseSpan <= MAX_CELLS_PER_SEG * 2) {
          for (let ky = ky0; ky <= ky1; ky++) {
            const row = ky * COARSE_DIM;
            for (let kx = kx0; kx <= kx1; kx++) {
              const cell = row + kx;
              this.coarseItems[coarseWriteCursor[cell]++] = i;
            }
          }
        } else {
          this.largeSegs[largeIdx++] = i;
        }
        continue;
      }
      for (let cy = cy0; cy <= cy1; cy++) {
        const row = cy * GRID_DIM;
        for (let cx = cx0; cx <= cx1; cx++) {
          const cell = row + cx;
          this.cellItems[writeCursor[cell]++] = i;
        }
      }
    }
  }

  private clampCell(val: number, maxDim: number): number {
    const idx = Math.floor(val);
    if (idx < 0) return 0;
    if (idx > maxDim) return maxDim;
    return idx;
  }

  get size(): number {
    return this.count;
  }

  findSnap(
    cursorMm: Point2DMm,
    toleranceMm: number,
    enabledLayerIds?: Set<number>,
    options?: SnapQueryOptions
  ): SnapCandidate | null {
    const hiddenEntityIds = options?.hiddenEntityIds;
    const snapEndpoint = options?.osnapModes?.endpoint ?? true;
    const snapMidpoint = options?.osnapModes?.midpoint ?? true;
    const snapNearest = options?.osnapModes?.nearest ?? true;
    const snapCenter = options?.osnapModes?.center ?? true;
    const sketchEntities = options?.sketchEntities;

    let best: SnapCandidate | null = null;
    // Standard CAD OSNAP tier precedence within tolerance:
    // tier 0 = endpoint/center, tier 1 = midpoint, tier 2 = nearest
    let bestTier = 99;
    let bestDist = Infinity;

    const consider = (
      tier: number,
      kind: SnapKind,
      x: number,
      y: number,
      dist: number,
      segIdx: number,
      entityId: number
    ) => {
      if (dist > toleranceMm) return;
      if (tier < bestTier || (tier === bestTier && dist < bestDist)) {
        bestTier = tier;
        bestDist = dist;
        best = {
          kind,
          pointMm: { x, y },
          segmentIndex: segIdx,
          entityId,
          distanceMm: dist,
        };
      }
    };

    if (sketchEntities && sketchEntities.length > 0) {
      const checkSketchSeg = (x0: number, y0: number, x1: number, y1: number) => {
        if (snapEndpoint) {
          consider(0, "endpoint", x0, y0, Math.hypot(cursorMm.x - x0, cursorMm.y - y0), -1, -1);
          consider(0, "endpoint", x1, y1, Math.hypot(cursorMm.x - x1, cursorMm.y - y1), -1, -1);
        }
        if (snapMidpoint) {
          const mx = 0.5 * (x0 + x1);
          const my = 0.5 * (y0 + y1);
          consider(1, "midpoint", mx, my, Math.hypot(cursorMm.x - mx, cursorMm.y - my), -1, -1);
        }
        if (snapNearest) {
          const nearest = distSqPointToSegment(cursorMm.x, cursorMm.y, x0, y0, x1, y1);
          consider(2, "nearest", nearest.nx, nearest.ny, Math.sqrt(nearest.distSq), -1, -1);
        }
      };

      for (const sk of sketchEntities) {
        if (enabledLayerIds && !enabledLayerIds.has(sk.layerId)) continue;
        if (sk.kind === "line") {
          checkSketchSeg(sk.p0.x, sk.p0.y, sk.p1.x, sk.p1.y);
        } else if (sk.kind === "rectangle") {
          checkSketchSeg(sk.p0.x, sk.p0.y, sk.p1.x, sk.p0.y);
          checkSketchSeg(sk.p1.x, sk.p0.y, sk.p1.x, sk.p1.y);
          checkSketchSeg(sk.p1.x, sk.p1.y, sk.p0.x, sk.p1.y);
          checkSketchSeg(sk.p0.x, sk.p1.y, sk.p0.x, sk.p0.y);
        } else if (sk.kind === "polyline") {
          for (let i = 0; i + 1 < sk.points.length; i++) {
            const a = sk.points[i];
            const b = sk.points[i + 1];
            checkSketchSeg(a.x, a.y, b.x, b.y);
          }
          if (sk.closed && sk.points.length >= 3) {
            const a = sk.points[sk.points.length - 1];
            const b = sk.points[0];
            checkSketchSeg(a.x, a.y, b.x, b.y);
          }
        } else if (sk.kind === "circle" || sk.kind === "arc") {
          const dCenter = Math.hypot(cursorMm.x - sk.center.x, cursorMm.y - sk.center.y);
          if (snapCenter) {
            consider(0, "center", sk.center.x, sk.center.y, dCenter, -1, -1);
          }
          if (snapNearest && dCenter > 1e-6) {
            const rimDist = Math.abs(dCenter - sk.radiusMm);
            if (rimDist <= toleranceMm) {
              const rx = sk.center.x + ((cursorMm.x - sk.center.x) / dCenter) * sk.radiusMm;
              const ry = sk.center.y + ((cursorMm.y - sk.center.y) / dCenter) * sk.radiusMm;
              consider(2, "nearest", rx, ry, rimDist, -1, -1);
            }
          }
        }
      }
    }

    if (this.count === 0) return best;

    const qMinX = cursorMm.x - toleranceMm;
    const qMaxX = cursorMm.x + toleranceMm;
    const qMinY = cursorMm.y - toleranceMm;
    const qMaxY = cursorMm.y + toleranceMm;

    // Quick reject if query rectangle completely misses indexed bounds
    if (
      qMaxX < this.minX ||
      qMinX > this.maxX ||
      qMaxY < this.minY ||
      qMinY > this.maxY
    ) {
      return best;
    }

    this.stampId = (this.stampId + 1) >>> 0;
    if (this.stampId === 0) {
      this.visitStamp.fill(0);
      this.stampId = 1;
    }
    const stamp = this.stampId;
    const useBudget = this.count > HIGH_ZOOM_BUDGET_THRESHOLD;
    let tested = 0;

    const evaluateSegment = (segIdx: number) => {
      if (this.visitStamp[segIdx] === stamp) return;
      this.visitStamp[segIdx] = stamp;

      if (enabledLayerIds && !enabledLayerIds.has(this.layerIds[segIdx])) {
        return;
      }
      const entityId = this.entityIds[segIdx];
      if (hiddenEntityIds && hiddenEntityIds.has(entityId)) {
        return;
      }

      const c = segIdx * 4;
      const x0 = this.coordsMm[c];
      const y0 = this.coordsMm[c + 1];
      const x1 = this.coordsMm[c + 2];
      const y1 = this.coordsMm[c + 3];

      // Segment AABB pre-filter against tolerance box
      const sminX = x0 < x1 ? x0 : x1;
      const smaxX = x0 > x1 ? x0 : x1;
      if (smaxX < qMinX || sminX > qMaxX) return;
      const sminY = y0 < y1 ? y0 : y1;
      const smaxY = y0 > y1 ? y0 : y1;
      if (smaxY < qMinY || sminY > qMaxY) return;

      tested++;
      if (snapEndpoint) {
        consider(0, "endpoint", x0, y0, Math.hypot(cursorMm.x - x0, cursorMm.y - y0), segIdx, entityId);
        consider(0, "endpoint", x1, y1, Math.hypot(cursorMm.x - x1, cursorMm.y - y1), segIdx, entityId);
      }

      if (snapMidpoint) {
        const mx = 0.5 * (x0 + x1);
        const my = 0.5 * (y0 + y1);
        consider(1, "midpoint", mx, my, Math.hypot(cursorMm.x - mx, cursorMm.y - my), segIdx, entityId);
      }

      if (snapNearest) {
        const nearest = distSqPointToSegment(cursorMm.x, cursorMm.y, x0, y0, x1, y1);
        consider(2, "nearest", nearest.nx, nearest.ny, Math.sqrt(nearest.distSq), segIdx, entityId);
      }
    };

    const maxDim = GRID_DIM - 1;
    const cx0 = this.clampCell((qMinX - this.minX) * this.invCellW, maxDim);
    const cx1 = this.clampCell((qMaxX - this.minX) * this.invCellW, maxDim);
    const cy0 = this.clampCell((qMinY - this.minY) * this.invCellH, maxDim);
    const cy1 = this.clampCell((qMaxY - this.minY) * this.invCellH, maxDim);

    const centerX = this.clampCell((cursorMm.x - this.minX) * this.invCellW, maxDim);
    const centerY = this.clampCell((cursorMm.y - this.minY) * this.invCellH, maxDim);
    const maxRing = Math.max(
      Math.abs(centerX - cx0),
      Math.abs(cx1 - centerX),
      Math.abs(centerY - cy0),
      Math.abs(cy1 - centerY)
    );

    const scanCell = (cx: number, cy: number) => {
      if (cx < cx0 || cx > cx1 || cy < cy0 || cy > cy1) return;
      const cell = cy * GRID_DIM + cx;
      const start = this.cellOffsets[cell];
      const end = this.cellOffsets[cell + 1];
      for (let k = start; k < end; k++) {
        evaluateSegment(this.cellItems[k]);
        if (useBudget && tested >= MAX_CANDIDATES_BUDGET) return;
      }
    };

    // Visit fine cells outward in concentric square rings starting at the cursor's cell
    scanCell(centerX, centerY);
    for (let r = 1; r <= maxRing; r++) {
      if (useBudget && tested >= MAX_CANDIDATES_BUDGET) break;
      const top = centerY - r;
      const bot = centerY + r;
      const left = centerX - r;
      const right = centerX + r;

      for (let cx = left; cx <= right; cx++) {
        scanCell(cx, top);
        if (useBudget && tested >= MAX_CANDIDATES_BUDGET) break;
        scanCell(cx, bot);
        if (useBudget && tested >= MAX_CANDIDATES_BUDGET) break;
      }
      if (useBudget && tested >= MAX_CANDIDATES_BUDGET) break;
      for (let cy = top + 1; cy <= bot - 1; cy++) {
        scanCell(left, cy);
        if (useBudget && tested >= MAX_CANDIDATES_BUDGET) break;
        scanCell(right, cy);
        if (useBudget && tested >= MAX_CANDIDATES_BUDGET) break;
      }
    }

    // Visit overlapping coarse cells (segments too big for fine cells)
    if (!useBudget || tested < MAX_CANDIDATES_BUDGET) {
      const maxCoarseDim = COARSE_DIM - 1;
      const kx0 = this.clampCell((qMinX - this.minX) * this.invCoarseW, maxCoarseDim);
      const kx1 = this.clampCell((qMaxX - this.minX) * this.invCoarseW, maxCoarseDim);
      const ky0 = this.clampCell((qMinY - this.minY) * this.invCoarseH, maxCoarseDim);
      const ky1 = this.clampCell((qMaxY - this.minY) * this.invCoarseH, maxCoarseDim);
      for (let ky = ky0; ky <= ky1; ky++) {
        if (useBudget && tested >= MAX_CANDIDATES_BUDGET) break;
        const row = ky * COARSE_DIM;
        for (let kx = kx0; kx <= kx1; kx++) {
          const cell = row + kx;
          const start = this.coarseOffsets[cell];
          const end = this.coarseOffsets[cell + 1];
          for (let k = start; k < end; k++) {
            evaluateSegment(this.coarseItems[k]);
            if (useBudget && tested >= MAX_CANDIDATES_BUDGET) break;
          }
          if (useBudget && tested >= MAX_CANDIDATES_BUDGET) break;
        }
      }
    }

    // Inspect huge overflow segments under the same candidate budget
    if (!useBudget || tested < MAX_CANDIDATES_BUDGET) {
      for (let i = 0; i < this.largeSegs.length; i++) {
        evaluateSegment(this.largeSegs[i]);
        if (useBudget && tested >= MAX_CANDIDATES_BUDGET) break;
      }
    }

    return best;
  }

  hitTest(
    cursorMm: Point2DMm,
    toleranceMm: number,
    enabledLayerIds?: Set<number>,
    hiddenEntityIds?: ReadonlySet<number>
  ): number | null {
    const snap = this.findSnap(cursorMm, toleranceMm, enabledLayerIds, { hiddenEntityIds });
    return snap && snap.entityId >= 0 ? snap.entityId : null;
  }
}

export const spatialIndex = new SpatialIndex();
const emptySpatialIndex = new SpatialIndex();

interface CachedViewSpatialIndex {
  linesRevision: number;
  segmentCount: number;
  index: SpatialIndex;
}

const viewSpatialIndexes = new Map<number, CachedViewSpatialIndex>();

export function getSpatialIndexForView(
  viewId: number,
  snapshot: GeometryStoreSnapshot | undefined
): SpatialIndex {
  if (!snapshot || snapshot.segmentCount === 0) {
    viewSpatialIndexes.delete(viewId);
    return emptySpatialIndex;
  }
  const linesRev = snapshot.linesRevision ?? snapshot.revision;
  const existing = viewSpatialIndexes.get(viewId);
  if (
    existing &&
    existing.linesRevision === linesRev &&
    existing.segmentCount === snapshot.segmentCount
  ) {
    return existing.index;
  }
  const index = new SpatialIndex();
  index.rebuild(snapshot);
  viewSpatialIndexes.set(viewId, {
    linesRevision: linesRev,
    segmentCount: snapshot.segmentCount,
    index,
  });
  return index;
}

export function deleteSpatialIndexForView(viewId: number): void {
  viewSpatialIndexes.delete(viewId);
}

export function clearSpatialIndexCache(): void {
  viewSpatialIndexes.clear();
}
