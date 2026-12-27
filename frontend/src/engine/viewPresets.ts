import type { StandardViewOrientation, ViewKind } from "@/types/cad";

export interface ViewPresetDef {
  label: string;
  kind: ViewKind;
  matrix: number[];
}

const INV_SQRT2 = Math.SQRT1_2;
const INV_SQRT6 = 1 / Math.sqrt(6);
const INV_SQRT3 = 1 / Math.sqrt(3);

export type StandardPresetKey = Exclude<
  StandardViewOrientation,
  "dimetric" | "trimetric" | "custom"
>;

// Exact right-handed orthonormal row-major 4x4 matrices (R^T R = I, det = +1).
// Row 0 = view +X, Row 1 = view +Y, Row 2 = view +Z (depth toward viewer).
export const STANDARD_VIEW_PRESETS: Record<StandardPresetKey, ViewPresetDef> = {
  top: {
    label: "Top (XY)",
    kind: "orthographic",
    matrix: [
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ],
  },
  front: {
    label: "Front (XZ)",
    kind: "orthographic",
    matrix: [
      1, 0, 0, 0,
      0, 0, 1, 0,
      0, -1, 0, 0,
      0, 0, 0, 1,
    ],
  },
  back: {
    label: "Back (-XZ)",
    kind: "orthographic",
    matrix: [
      -1, 0, 0, 0,
      0, 0, 1, 0,
      0, 1, 0, 0,
      0, 0, 0, 1,
    ],
  },
  right: {
    label: "Right (YZ)",
    kind: "orthographic",
    matrix: [
      0, 1, 0, 0,
      0, 0, 1, 0,
      1, 0, 0, 0,
      0, 0, 0, 1,
    ],
  },
  left: {
    label: "Left (-YZ)",
    kind: "orthographic",
    matrix: [
      0, -1, 0, 0,
      0, 0, 1, 0,
      -1, 0, 0, 0,
      0, 0, 0, 1,
    ],
  },
  isometric: {
    label: "Isometric",
    kind: "isometric",
    matrix: [
      INV_SQRT2, -INV_SQRT2, 0, 0,
      INV_SQRT6, INV_SQRT6, 2 * INV_SQRT6, 0,
      -INV_SQRT3, -INV_SQRT3, INV_SQRT3, 0,
      0, 0, 0, 1,
    ],
  },
};

export function getViewPresetMatrix(orientation: StandardViewOrientation): number[] {
  if (orientation in STANDARD_VIEW_PRESETS) {
    return [...STANDARD_VIEW_PRESETS[orientation as StandardPresetKey].matrix];
  }
  return [...STANDARD_VIEW_PRESETS.top.matrix];
}

export function formatScaleRatio(scale: number): string {
  if (!Number.isFinite(scale) || scale <= 0) return "1:1";
  if (Math.abs(scale - 1) < 1e-4) return "1:1";
  if (scale < 1) {
    const denom = 1 / scale;
    const rounded = Math.round(denom);
    return Math.abs(denom - rounded) < 0.05 ? `1:${rounded}` : `1:${denom.toFixed(1)}`;
  }
  const rounded = Math.round(scale);
  return Math.abs(scale - rounded) < 0.05 ? `${rounded}:1` : `${scale.toFixed(1)}:1`;
}
