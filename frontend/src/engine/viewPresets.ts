import type {
  ProjectionAngleStandard,
  ProjectionDirection,
  StandardViewOrientation,
  ViewDisplayStyle,
  ViewKind,
} from "@/types/cad";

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
  bottom: {
    label: "Bottom (-XY)",
    kind: "orthographic",
    matrix: [
      1, 0, 0, 0,
      0, -1, 0, 0,
      0, 0, -1, 0,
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

export const VIEW_DISPLAY_STYLES: ReadonlyArray<{
  id: ViewDisplayStyle;
  label: string;
  shortLabel: string;
}> = [
  { id: "wireframe_color", label: "Wireframe (Color)", shortLabel: "Wire Color" },
  { id: "wireframe_bw", label: "Hidden Lines Visible (B/W)", shortLabel: "HLV B/W" },
  { id: "wireframe_no_hidden_bw", label: "Hidden Lines Removed (B/W)", shortLabel: "HLR B/W" },
  { id: "shaded_color", label: "Shaded with Edges (Color)", shortLabel: "Shaded Color" },
  { id: "shaded_bw", label: "Shaded with Edges (B/W)", shortLabel: "Shaded B/W" },
];

export const CAD_SCALE_PRESETS: ReadonlyArray<{ label: string; value: number }> = [
  { label: "1:500", value: 1 / 500 },
  { label: "1:250", value: 1 / 250 },
  { label: "1:200", value: 1 / 200 },
  { label: "1:150", value: 1 / 150 },
  { label: "1:100", value: 1 / 100 },
  { label: "1:75", value: 1 / 75 },
  { label: "1:50", value: 1 / 50 },
  { label: "1:25", value: 1 / 25 },
  { label: "1:20", value: 1 / 20 },
  { label: "1:10", value: 1 / 10 },
  { label: "1:5", value: 1 / 5 },
  { label: "1:2", value: 1 / 2 },
  { label: "1:1", value: 1 },
  { label: "2:1", value: 2 },
  { label: "5:1", value: 5 },
  { label: "10:1", value: 10 },
];

export function parseScaleInput(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  const ratio = /^([0-9]*\.?[0-9]+)\s*[:/]\s*([0-9]*\.?[0-9]+)$/.exec(s);
  if (ratio) {
    const num = Number(ratio[1]);
    const den = Number(ratio[2]);
    if (Number.isFinite(num) && Number.isFinite(den) && num > 0 && den > 0) {
      return Math.max(0.0001, Math.min(100, num / den));
    }
    return null;
  }
  const n = Number(s);
  if (Number.isFinite(n) && n > 0) {
    return Math.max(0.0001, Math.min(100, n));
  }
  return null;
}

export function getViewPresetMatrix(orientation: StandardViewOrientation): number[] {
  if (orientation in STANDARD_VIEW_PRESETS) {
    return [...STANDARD_VIEW_PRESETS[orientation as StandardPresetKey].matrix];
  }
  if (orientation === "dimetric") {
    const rx = rotXMat4(20.7 * (Math.PI / 180));
    const ry = rotYMat4(22.2 * (Math.PI / 180));
    return mulMat4(mulMat4(rx, ry), STANDARD_VIEW_PRESETS.front.matrix);
  }
  if (orientation === "trimetric") {
    const rx = rotXMat4(25 * (Math.PI / 180));
    const ry = rotYMat4(35 * (Math.PI / 180));
    return mulMat4(mulMat4(rx, ry), STANDARD_VIEW_PRESETS.front.matrix);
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

function mulMat4(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(16).fill(0);
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[r * 4 + k] * b[k * 4 + c];
      out[r * 4 + c] = s;
    }
  }
  return out;
}

function rotXMat4(rad: number): number[] {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [
    1, 0, 0, 0,
    0, c, -s, 0,
    0, s, c, 0,
    0, 0, 0, 1,
  ];
}

function rotYMat4(rad: number): number[] {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [
    c, 0, s, 0,
    0, 1, 0, 0,
    -s, 0, c, 0,
    0, 0, 0, 1,
  ];
}

function detectOrientationFromMatrix(m: readonly number[]): StandardViewOrientation {
  const tol = 0.92;
  const dot = (a: readonly number[], b: readonly number[]) =>
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  for (const key of Object.keys(STANDARD_VIEW_PRESETS) as StandardPresetKey[]) {
    const pm = STANDARD_VIEW_PRESETS[key].matrix;
    if (
      dot([m[0], m[1], m[2]], [pm[0], pm[1], pm[2]]) > tol &&
      dot([m[4], m[5], m[6]], [pm[4], pm[5], pm[6]]) > tol &&
      dot([m[8], m[9], m[10]], [pm[8], pm[9], pm[10]]) > tol
    ) {
      return key;
    }
  }
  return "custom";
}

export interface ProjectedViewSpec {
  matrix: number[];
  orientation: StandardViewOrientation;
  kind: ViewKind;
  label: string;
  alignmentLocked: boolean;
}

/**
 * Computes exact right-handed projected view matrix from a parent view matrix
 * using either 3rd Angle (ASME/ISO US) or 1st Angle (ISO EU/AU) projection rules.
 */
export function computeProjectedViewSpec(
  parentMatrix: readonly number[],
  direction: ProjectionDirection,
  standard: ProjectionAngleStandard
): ProjectedViewSpec {
  const sign = standard === "third_angle" ? 1 : -1;
  const halfPi = Math.PI * 0.5;
  let localRot: number[];
  let label = "Projected";
  let alignmentLocked = true;
  let kind: ViewKind = "orthographic";

  switch (direction) {
    case "above":
      // 3rd angle: moving above front reveals TOP (rotate local +X by +90 deg)
      // 1st angle: moving above front reveals BOTTOM (rotate local +X by -90 deg)
      localRot = rotXMat4(sign * halfPi);
      label = standard === "third_angle" ? "Top" : "Bottom";
      break;
    case "below":
      localRot = rotXMat4(-sign * halfPi);
      label = standard === "third_angle" ? "Bottom" : "Top";
      break;
    case "right":
      // 3rd angle: moving right of front reveals RIGHT side (rotY(-90 deg))
      // 1st angle: moving right of front reveals LEFT side (rotY(+90 deg))
      localRot = rotYMat4(-sign * halfPi);
      label = standard === "third_angle" ? "Right" : "Left";
      break;
    case "left":
      localRot = rotYMat4(sign * halfPi);
      label = standard === "third_angle" ? "Left" : "Right";
      break;
    case "iso_ne":
      localRot = mulMat4(rotXMat4(35.264 * (Math.PI / 180)), rotYMat4(45 * (Math.PI / 180)));
      label = "Iso NE";
      alignmentLocked = false;
      kind = "isometric";
      break;
    case "iso_nw":
      localRot = mulMat4(rotXMat4(35.264 * (Math.PI / 180)), rotYMat4(-45 * (Math.PI / 180)));
      label = "Iso NW";
      alignmentLocked = false;
      kind = "isometric";
      break;
    case "iso_se":
      localRot = mulMat4(rotXMat4(-35.264 * (Math.PI / 180)), rotYMat4(45 * (Math.PI / 180)));
      label = "Iso SE";
      alignmentLocked = false;
      kind = "isometric";
      break;
    case "iso_sw":
      localRot = mulMat4(rotXMat4(-35.264 * (Math.PI / 180)), rotYMat4(-45 * (Math.PI / 180)));
      label = "Iso SW";
      alignmentLocked = false;
      kind = "isometric";
      break;
  }

  const matrix = mulMat4(localRot, parentMatrix);
  const orientation = kind === "isometric" ? "isometric" : detectOrientationFromMatrix(matrix);
  return { matrix, orientation, kind, label, alignmentLocked };
}

/**
 * Builds an auxiliary view matrix rotated to look perpendicular to an edge
 * whose direction in the parent view XY plane is `edgeAngleRad`.
 */
export function computeAuxiliaryViewMatrix(
  parentMatrix: readonly number[],
  edgeAngleRad: number
): number[] {
  const c = Math.cos(-edgeAngleRad);
  const s = Math.sin(-edgeAngleRad);
  const alignZ = [
    c, -s, 0, 0,
    s, c, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ];
  return mulMat4(rotXMat4(Math.PI * 0.5), mulMat4(alignZ, parentMatrix));
}
