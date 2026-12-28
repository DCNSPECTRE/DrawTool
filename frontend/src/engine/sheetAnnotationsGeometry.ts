import type {
  CompassAnnotation,
  Point2DMm,
  ScaleBarAnnotation,
} from "@/types/cad";
import { formatScaleRatio } from "./viewPresets";

export interface GeoRect {
  x: number;
  y: number;
  width: number;
  height: number;
  filled: boolean;
}

export interface GeoLine {
  p0: Point2DMm;
  p1: Point2DMm;
}

export interface GeoText {
  x: number;
  y: number;
  text: string;
  heightMm: number;
  align: "left" | "center" | "right";
  bold?: boolean;
}

export interface GeoCircle {
  cx: number;
  cy: number;
  radius: number;
}

export interface GeoPolygon {
  points: Point2DMm[];
  filled: boolean;
}

export interface ScaleBarGeometry {
  bboxMm: { x: number; y: number; width: number; height: number };
  rects: GeoRect[];
  lines: GeoLine[];
  texts: GeoText[];
}

export interface CompassGeometry {
  bboxMm: { x: number; y: number; width: number; height: number };
  circles: GeoCircle[];
  polygons: GeoPolygon[];
  lines: GeoLine[];
  texts: GeoText[];
}

function niceStep(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const frac = raw / pow;
  if (frac <= 1) return 1 * pow;
  if (frac <= 2) return 2 * pow;
  if (frac <= 5) return 5 * pow;
  return 10 * pow;
}

function unitLabel(value: number, units: ScaleBarAnnotation["units"]): string {
  if (value === 0) return "0";
  const rounded =
    Math.abs(value) >= 100
      ? Math.round(value).toString()
      : Number(value.toFixed(2)).toString();
  return `${rounded}${units}`;
}

export function buildScaleBarGeometry(
  bar: ScaleBarAnnotation,
  viewScale: number
): ScaleBarGeometry {
  const safeScale = Math.max(viewScale || 0.01, 1e-6);
  const divisions = Math.max(2, Math.min(10, Math.round(bar.divisions || 4)));
  const unitsFactor =
    bar.units === "m" ? 1000 : bar.units === "ft" ? 304.8 : 1;

  // Compute real-world span covered by bar.widthMm at viewScale
  const totalRealUnits = (bar.widthMm / safeScale) / unitsFactor;
  const rawStep = totalRealUnits / divisions;
  const stepUnits = niceStep(rawStep);
  const barWidthMm = stepUnits * divisions * unitsFactor * safeScale;
  // Clamp displayed width reasonably if user changed scale dramatically
  const effectiveScaleRatio =
    barWidthMm > bar.widthMm * 1.4 || barWidthMm < bar.widthMm * 0.45
      ? (bar.widthMm * 0.9) / Math.max(barWidthMm, 1e-6)
      : 1;
  const displayWidthMm = barWidthMm * effectiveScaleRatio;
  const divW = displayWidthMm / divisions;

  const x0 = bar.originMm.x;
  const y0 = bar.originMm.y;
  const h = Math.max(2.5, bar.heightMm || 4);

  const rects: GeoRect[] = [];
  const lines: GeoLine[] = [];
  const texts: GeoText[] = [];

  if (bar.style === "alternating") {
    for (let i = 0; i < divisions; i++) {
      rects.push({
        x: x0 + i * divW,
        y: y0,
        width: divW,
        height: h,
        filled: i % 2 === 0,
      });
    }
  } else {
    // Tick bar style
    lines.push({
      p0: { x: x0, y: y0 + h * 0.35 },
      p1: { x: x0 + displayWidthMm, y: y0 + h * 0.35 },
    });
    for (let i = 0; i <= divisions; i++) {
      const tx = x0 + i * divW;
      lines.push({
        p0: { x: tx, y: y0 },
        p1: { x: tx, y: y0 + h },
      });
    }
  }

  // Labels along bottom
  for (let i = 0; i <= divisions; i++) {
    const val = i * stepUnits;
    const isLast = i === divisions;
    texts.push({
      x: x0 + i * divW,
      y: y0 - 2.6,
      text: isLast ? unitLabel(val, bar.units) : val === 0 ? "0" : Number(val.toFixed(2)).toString(),
      heightMm: 2.3,
      align: i === 0 ? "left" : isLast ? "right" : "center",
    });
  }

  // Caption above the bar
  const caption = bar.label?.trim() || `SCALE ${formatScaleRatio(safeScale)}`;
  texts.push({
    x: x0 + displayWidthMm * 0.5,
    y: y0 + h + 2.2,
    text: caption,
    heightMm: 2.8,
    align: "center",
    bold: true,
  });

  return {
    bboxMm: {
      x: x0 - 2,
      y: y0 - 5,
      width: displayWidthMm + 4,
      height: h + 11,
    },
    rects,
    lines,
    texts,
  };
}

function rotatePoint(
  cx: number,
  cy: number,
  dx: number,
  dy: number,
  angleRad: number
): Point2DMm {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return {
    x: cx + dx * c - dy * s,
    y: cy + dx * s + dy * c,
  };
}

export function buildCompassGeometry(compass: CompassAnnotation): CompassGeometry {
  const cx = compass.originMm.x;
  const cy = compass.originMm.y;
  const r = Math.max(6, compass.radiusMm || 16);
  const rad = ((compass.rotationDeg || 0) * Math.PI) / 180;

  const circles: GeoCircle[] = [{ cx, cy, radius: r }];
  const polygons: GeoPolygon[] = [];
  const lines: GeoLine[] = [];
  const texts: GeoText[] = [];

  // North arrow halves (dark left, light right)
  const tipN = rotatePoint(cx, cy, 0, r * 0.92, rad);
  const baseL = rotatePoint(cx, cy, -r * 0.24, -r * 0.12, rad);
  const baseR = rotatePoint(cx, cy, r * 0.24, -r * 0.12, rad);
  const center = { x: cx, y: cy };

  polygons.push({ points: [tipN, baseL, center], filled: true });
  polygons.push({ points: [tipN, center, baseR], filled: false });

  if (compass.style === "compass_rose") {
    circles.push({ cx, cy, radius: r * 0.78 });
    const tipS = rotatePoint(cx, cy, 0, -r * 0.92, rad);
    const tipE = rotatePoint(cx, cy, r * 0.92, 0, rad);
    const tipW = rotatePoint(cx, cy, -r * 0.92, 0, rad);
    const sl = rotatePoint(cx, cy, r * 0.16, r * 0.16, rad);
    const sr = rotatePoint(cx, cy, -r * 0.16, r * 0.16, rad);
    const et = rotatePoint(cx, cy, -r * 0.16, r * 0.16, rad);
    const eb = rotatePoint(cx, cy, -r * 0.16, -r * 0.16, rad);

    polygons.push({ points: [tipS, sl, center], filled: false });
    polygons.push({ points: [tipS, center, sr], filled: true });
    polygons.push({ points: [tipE, et, center], filled: false });
    polygons.push({ points: [tipE, center, eb], filled: true });
    polygons.push({ points: [tipW, rotatePoint(cx, cy, r * 0.16, -r * 0.16, rad), center], filled: false });
    polygons.push({ points: [tipW, center, rotatePoint(cx, cy, r * 0.16, r * 0.16, rad)], filled: true });

    const lblS = rotatePoint(cx, cy, 0, -r * 1.18, rad);
    const lblE = rotatePoint(cx, cy, r * 1.18, 0, rad);
    const lblW = rotatePoint(cx, cy, -r * 1.18, 0, rad);
    texts.push(
      { x: lblS.x, y: lblS.y, text: "S", heightMm: Math.max(2.6, r * 0.22), align: "center" },
      { x: lblE.x, y: lblE.y, text: "E", heightMm: Math.max(2.6, r * 0.22), align: "center" },
      { x: lblW.x, y: lblW.y, text: "W", heightMm: Math.max(2.6, r * 0.22), align: "center" }
    );
  } else {
    // Simple crosshair & south tail
    const tailS = rotatePoint(cx, cy, 0, -r * 0.92, rad);
    const tickW = rotatePoint(cx, cy, -r * 0.92, 0, rad);
    const tickE = rotatePoint(cx, cy, r * 0.92, 0, rad);
    lines.push({ p0: center, p1: tailS });
    lines.push({ p0: tickW, p1: tickE });
  }

  const lblN = rotatePoint(cx, cy, 0, r * 1.2, rad);
  texts.push({
    x: lblN.x,
    y: lblN.y,
    text: compass.label?.trim() || "N",
    heightMm: Math.max(3.2, r * 0.28),
    align: "center",
    bold: true,
  });

  const pad = r * 1.4;
  return {
    bboxMm: {
      x: cx - pad,
      y: cy - pad,
      width: pad * 2,
      height: pad * 2,
    },
    circles,
    polygons,
    lines,
    texts,
  };
}
