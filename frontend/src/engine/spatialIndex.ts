import RBush from "rbush";
import type { Point2DMm } from "@/types/cad";
import type { GeometryStoreSnapshot } from "./geometryStore";

export type SnapKind = "endpoint" | "midpoint" | "nearest";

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

export class SpatialIndex {
  private tree = new RBush<SpatialSegmentItem>(16);
  private coordsMm: Float64Array = new Float64Array(0);
  private count = 0;

  rebuild(snapshot: GeometryStoreSnapshot): void {
    this.tree.clear();
    this.coordsMm = snapshot.coordsMm;
    this.count = snapshot.segmentCount;

    const items: SpatialSegmentItem[] = new Array(snapshot.segmentCount);
    for (let i = 0; i < snapshot.segmentCount; i++) {
      const c = i * 4;
      const x0 = snapshot.coordsMm[c];
      const y0 = snapshot.coordsMm[c + 1];
      const x1 = snapshot.coordsMm[c + 2];
      const y1 = snapshot.coordsMm[c + 3];
      items[i] = {
        minX: x0 < x1 ? x0 : x1,
        minY: y0 < y1 ? y0 : y1,
        maxX: x0 > x1 ? x0 : x1,
        maxY: y0 > y1 ? y0 : y1,
        segmentIndex: i,
        entityId: snapshot.entityIds[i],
        layerId: snapshot.layerIds[i],
      };
    }
    // Bulk load is O(N log N) and handles 1M+ segments cleanly
    this.tree.load(items);
  }

  get size(): number {
    return this.count;
  }

  findSnap(
    cursorMm: Point2DMm,
    toleranceMm: number,
    enabledLayerIds?: Set<number>
  ): SnapCandidate | null {
    if (this.count === 0) return null;

    const candidates = this.tree.search({
      minX: cursorMm.x - toleranceMm,
      minY: cursorMm.y - toleranceMm,
      maxX: cursorMm.x + toleranceMm,
      maxY: cursorMm.y + toleranceMm,
    });

    let best: SnapCandidate | null = null;
    // Standard CAD OSNAP tier precedence within tolerance:
    // tier 0 = endpoint, tier 1 = midpoint, tier 2 = nearest
    let bestTier = 99;
    let bestDist = Infinity;

    const consider = (
      tier: number,
      kind: SnapKind,
      x: number,
      y: number,
      dist: number,
      item: SpatialSegmentItem
    ) => {
      if (dist > toleranceMm) return;
      if (tier < bestTier || (tier === bestTier && dist < bestDist)) {
        bestTier = tier;
        bestDist = dist;
        best = {
          kind,
          pointMm: { x, y },
          segmentIndex: item.segmentIndex,
          entityId: item.entityId,
          distanceMm: dist,
        };
      }
    };

    for (const item of candidates) {
      if (enabledLayerIds && !enabledLayerIds.has(item.layerId)) {
        continue;
      }
      const c = item.segmentIndex * 4;
      const x0 = this.coordsMm[c];
      const y0 = this.coordsMm[c + 1];
      const x1 = this.coordsMm[c + 2];
      const y1 = this.coordsMm[c + 3];

      consider(0, "endpoint", x0, y0, Math.hypot(cursorMm.x - x0, cursorMm.y - y0), item);
      consider(0, "endpoint", x1, y1, Math.hypot(cursorMm.x - x1, cursorMm.y - y1), item);

      const mx = 0.5 * (x0 + x1);
      const my = 0.5 * (y0 + y1);
      consider(1, "midpoint", mx, my, Math.hypot(cursorMm.x - mx, cursorMm.y - my), item);

      const nearest = distSqPointToSegment(cursorMm.x, cursorMm.y, x0, y0, x1, y1);
      consider(2, "nearest", nearest.nx, nearest.ny, Math.sqrt(nearest.distSq), item);
    }

    return best;
  }

  hitTest(cursorMm: Point2DMm, toleranceMm: number, enabledLayerIds?: Set<number>): number | null {
    const snap = this.findSnap(cursorMm, toleranceMm, enabledLayerIds);
    return snap ? snap.entityId : null;
  }
}

export const spatialIndex = new SpatialIndex();
