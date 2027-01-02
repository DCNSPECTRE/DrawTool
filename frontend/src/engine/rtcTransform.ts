import type { GeometryStoreSnapshot } from "./geometryStore";

export interface RtcGpuBuffers {
  rtcOriginXMm: number;
  rtcOriginYMm: number;
  segmentCount: number;
  /** Float32Array of length segmentCount * 4: [x0_rel, y0_rel, x1_rel, y1_rel] */
  endpointsF32: Float32Array;
  rgba: Uint32Array;
  layerIds: Uint32Array;
  entityIds: Uint32Array;
  styleFlags: Uint32Array;
}

// Re-rebase CPU->GPU buffers only when camera drifts farther than 10 km from RTC origin.
export const DEFAULT_RTC_DRIFT_THRESHOLD_MM = 10_000_000;

export class RtcRebaser {
  private currentOriginX = 0;
  private currentOriginY = 0;
  private lastRevision = -1;
  private cached: RtcGpuBuffers | null = null;

  needsRebase(cameraCenterXMm: number, cameraCenterYMm: number, revision: number): boolean {
    if (!this.cached || revision !== this.lastRevision) return true;
    const dx = Math.abs(cameraCenterXMm - this.currentOriginX);
    const dy = Math.abs(cameraCenterYMm - this.currentOriginY);
    return dx > DEFAULT_RTC_DRIFT_THRESHOLD_MM || dy > DEFAULT_RTC_DRIFT_THRESHOLD_MM;
  }

  rebase(
    snapshot: GeometryStoreSnapshot,
    cameraCenterXMm: number,
    cameraCenterYMm: number
  ): RtcGpuBuffers {
    const n = snapshot.segmentCount;
    const endpointsF32 = new Float32Array(n * 4);
    const ox = cameraCenterXMm;
    const oy = cameraCenterYMm;

    for (let i = 0; i < n; i++) {
      const c = i * 4;
      endpointsF32[c] = snapshot.coordsMm[c] - ox;
      endpointsF32[c + 1] = snapshot.coordsMm[c + 1] - oy;
      endpointsF32[c + 2] = snapshot.coordsMm[c + 2] - ox;
      endpointsF32[c + 3] = snapshot.coordsMm[c + 3] - oy;
    }

    this.currentOriginX = ox;
    this.currentOriginY = oy;
    this.lastRevision = snapshot.linesRevision ?? snapshot.revision;
    this.cached = {
      rtcOriginXMm: ox,
      rtcOriginYMm: oy,
      segmentCount: n,
      endpointsF32,
      rgba: snapshot.rgba,
      layerIds: snapshot.layerIds,
      entityIds: snapshot.entityIds,
      styleFlags: snapshot.styleFlags,
    };
    return this.cached;
  }

  get originX(): number {
    return this.currentOriginX;
  }

  get originY(): number {
    return this.currentOriginY;
  }
}
