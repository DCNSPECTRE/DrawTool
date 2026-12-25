import { describe, expect, it } from "vitest";
import { RtcRebaser, DEFAULT_RTC_DRIFT_THRESHOLD_MM } from "@/engine/rtcTransform";
import type { GeometryStoreSnapshot } from "@/engine/geometryStore";

describe("RtcRebaser f64 -> f32 precision", () => {
  it("preserves sub-micron local relative precision at 500 km plant coordinates", () => {
    const baseX = 500_000_000; // 500 km in mm
    const baseY = 250_000_000;
    const snapshot: GeometryStoreSnapshot = {
      segmentCount: 1,
      originXMm: baseX,
      originYMm: baseY,
      bbox2d: [baseX, baseY, baseX + 100.125, baseY + 50.25],
      coordsMm: new Float64Array([
        baseX + 0.0,
        baseY + 0.0,
        baseX + 100.125,
        baseY + 50.25,
      ]),
      rgba: new Uint32Array([0xffffffff]),
      layerIds: new Uint32Array([0]),
      entityIds: new Uint32Array([1]),
      styleFlags: new Uint32Array([0]),
      revision: 1,
    };

    const rebaser = new RtcRebaser();
    expect(rebaser.needsRebase(baseX, baseY, 1)).toBe(true);

    const gpu = rebaser.rebase(snapshot, baseX, baseY);
    expect(gpu.endpointsF32[0]).toBeCloseTo(0.0, 5);
    expect(gpu.endpointsF32[1]).toBeCloseTo(0.0, 5);
    expect(gpu.endpointsF32[2]).toBeCloseTo(100.125, 5);
    expect(gpu.endpointsF32[3]).toBeCloseTo(50.25, 5);

    // Small pan within drift threshold does not trigger re-rebase
    expect(rebaser.needsRebase(baseX + 5000, baseY + 5000, 1)).toBe(false);
    // Large pan beyond threshold triggers re-rebase
    expect(
      rebaser.needsRebase(baseX + DEFAULT_RTC_DRIFT_THRESHOLD_MM + 1, baseY, 1)
    ).toBe(true);
  });
});
