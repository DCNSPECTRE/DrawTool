import type { BreakInterval, DimensionEntity, DrawingView, Point2DMm } from "@/types/cad";

export interface DimensionLinePrimitive {
  p0: Point2DMm;
  p1: Point2DMm;
  dashed?: boolean;
}

export interface DimensionArcPrimitive {
  center: Point2DMm;
  radiusMm: number;
  startDeg: number;
  endDeg: number;
}

export interface DimensionTextPrimitive {
  x: number;
  y: number;
  value: string;
  heightMm: number;
  rotationDeg: number;
  align: "left" | "center" | "right";
}

export interface DimensionRenderPrimitives {
  lines: DimensionLinePrimitive[];
  arcs: DimensionArcPrimitive[];
  polygons: Point2DMm[][];
  text: DimensionTextPrimitive;
}

function uncompressCoordAcrossBreaks(
  coord: number,
  intervals: readonly BreakInterval[],
  gapMm: number
): number {
  const valid = intervals
    .filter((iv) => Number.isFinite(iv.startMm) && Number.isFinite(iv.endMm) && iv.endMm > iv.startMm)
    .sort((a, b) => a.startMm - b.startMm);

  let merged: BreakInterval[] = [];
  for (const iv of valid) {
    if (merged.length === 0 || iv.startMm > merged[merged.length - 1].endMm) {
      merged.push({ startMm: iv.startMm, endMm: iv.endMm });
    } else {
      merged[merged.length - 1].endMm = Math.max(merged[merged.length - 1].endMm, iv.endMm);
    }
  }

  let shift = 0;
  for (const iv of merged) {
    const startCompressed = iv.startMm - shift;
    const endCompressed = startCompressed + Math.max(0, gapMm);
    if (coord >= endCompressed - 1e-6) {
      shift += iv.endMm - iv.startMm - Math.max(0, gapMm);
    } else if (coord > startCompressed) {
      // Point lies inside compressed break gap — linearly map back into removed interval
      const frac = Math.max(0, Math.min(1, (coord - startCompressed) / Math.max(gapMm, 1e-6)));
      return iv.startMm + frac * (iv.endMm - iv.startMm);
    } else {
      break;
    }
  }
  return coord + shift;
}

export function computeTrueDistanceAcrossBreaks(
  p0: Point2DMm,
  p1: Point2DMm,
  view?: Pick<DrawingView, "breakAxis" | "breakIntervals" | "breakGapMm">
): number {
  if (!view || !view.breakAxis || !view.breakIntervals || view.breakIntervals.length === 0) {
    return Math.hypot(p1.x - p0.x, p1.y - p0.y);
  }
  const gap = view.breakGapMm ?? 5;
  if (view.breakAxis === "x") {
    const ux0 = uncompressCoordAcrossBreaks(p0.x, view.breakIntervals, gap);
    const ux1 = uncompressCoordAcrossBreaks(p1.x, view.breakIntervals, gap);
    return Math.hypot(ux1 - ux0, p1.y - p0.y);
  }
  const uy0 = uncompressCoordAcrossBreaks(p0.y, view.breakIntervals, gap);
  const uy1 = uncompressCoordAcrossBreaks(p1.y, view.breakIntervals, gap);
  return Math.hypot(p1.x - p0.x, uy1 - uy0);
}

export function fitCircleFrom3Points(
  p1: Point2DMm,
  p2: Point2DMm,
  p3: Point2DMm
): { center: Point2DMm; radiusMm: number } | null {
  const ax = p1.x;
  const ay = p1.y;
  const bx = p2.x;
  const by = p2.y;
  const cx = p3.x;
  const cy = p3.y;

  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-8) return null;

  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;

  const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  const radiusMm = Math.hypot(ax - ux, ay - uy);
  if (!Number.isFinite(radiusMm) || radiusMm <= 1e-6) return null;
  return { center: { x: ux, y: uy }, radiusMm };
}

export function formatDimensionValue(
  mm: number,
  units: import("@/types/cad").DisplayUnits = "mm",
  precision = 1
): string {
  switch (units) {
    case "cm":
      return `${(mm / 10).toFixed(precision)} cm`;
    case "m":
      return `${(mm / 1000).toFixed(Math.max(precision, 2))} m`;
    case "in":
      return `${(mm / 25.4).toFixed(Math.max(precision, 2))} in`;
    default:
      return mm.toFixed(precision);
  }
}

export function formatDimensionLabel(
  dim: DimensionEntity,
  units: import("@/types/cad").DisplayUnits = "mm"
): string {
  if (dim.overrideText && dim.overrideText.trim().length > 0) {
    return dim.overrideText;
  }
  const precision = dim.precision ?? 1;
  const prefix = dim.prefix ?? "";
  const suffix = dim.suffix ?? "";

  let core = "";
  if (dim.kind === "angular") {
    const deg = dim.angleDeg ?? dim.measuredValueMm;
    core = `${prefix}${deg.toFixed(precision)}°${suffix}`;
  } else if (dim.kind === "radial") {
    const r = dim.radiusMm ?? dim.measuredValueMm;
    core = `${prefix || "R"}${formatDimensionValue(r, units, precision)}${suffix}`;
  } else if (dim.kind === "diameter") {
    const d = dim.radiusMm !== undefined ? dim.radiusMm * 2 : dim.measuredValueMm;
    core = `${prefix || "Ø"}${formatDimensionValue(d, units, precision)}${suffix}`;
  } else {
    core = `${prefix}${formatDimensionValue(dim.measuredValueMm, units, precision)}${suffix}`;
  }

  if (dim.toleranceUpperMm !== undefined || dim.toleranceLowerMm !== undefined) {
    const up = dim.toleranceUpperMm ?? 0;
    const lo = dim.toleranceLowerMm ?? 0;
    if (Math.abs(up - lo) < 1e-9) {
      core += ` ±${Math.abs(up).toFixed(precision)}`;
    } else {
      core += ` +${up.toFixed(precision)}/-${Math.abs(lo).toFixed(precision)}`;
    }
  }
  return core;
}

function makeArrowhead(tip: Point2DMm, dirX: number, dirY: number, size: number): Point2DMm[] {
  const len = Math.hypot(dirX, dirY);
  const ux = len > 1e-9 ? dirX / len : 1;
  const uy = len > 1e-9 ? dirY / len : 0;
  const nx = -uy;
  const ny = ux;
  const halfW = size * 0.28;
  return [
    tip,
    { x: tip.x - ux * size + nx * halfW, y: tip.y - uy * size + ny * halfW },
    { x: tip.x - ux * size - nx * halfW, y: tip.y - uy * size - ny * halfW },
  ];
}

export function buildDimensionGeometry(
  dim: DimensionEntity,
  view?: Pick<DrawingView, "breakAxis" | "breakIntervals" | "breakGapMm">
): DimensionRenderPrimitives {
  const arrowSize = Math.max(0.5, dim.arrowSizeMm ?? Math.max(2.5, Math.abs(dim.measuredValueMm) * 0.03));
  const textHeight = Math.max(arrowSize * 1.15, 2.5);
  const label = formatDimensionLabel(dim);
  const lines: DimensionLinePrimitive[] = [];
  const arcs: DimensionArcPrimitive[] = [];
  const polygons: Point2DMm[][] = [];

  if (dim.kind === "ordinate" && dim.anchorsMm.length >= 1) {
    const pt = dim.anchorsMm[0];
    const tp = dim.textPositionMm;
    const axis =
      dim.ordinateAxis ??
      (Math.abs(tp.y - pt.y) >= Math.abs(tp.x - pt.x) ? "x" : "y");
    const elbow: Point2DMm =
      axis === "x" ? { x: pt.x, y: tp.y } : { x: tp.x, y: pt.y };
    lines.push({ p0: pt, p1: elbow }, { p0: elbow, p1: tp });
    return {
      lines,
      arcs,
      polygons,
      text: {
        x: tp.x,
        y: tp.y + textHeight * 0.35,
        value: label,
        heightMm: textHeight,
        rotationDeg: axis === "x" ? 90 : 0,
        align: "left",
      },
    };
  }

  if (dim.kind === "angular" && dim.anchorsMm.length >= 3) {
    const vertex = dim.anchorsMm[0];
    const r1 = dim.anchorsMm[1];
    const r2 = dim.anchorsMm[2];
    const a1 = Math.atan2(r1.y - vertex.y, r1.x - vertex.x);
    const a2 = Math.atan2(r2.y - vertex.y, r2.x - vertex.x);
    const arcR = Math.max(
      1,
      Math.hypot(dim.textPositionMm.x - vertex.x, dim.textPositionMm.y - vertex.y)
    );
    let sweep = a2 - a1;
    while (sweep <= -Math.PI) sweep += Math.PI * 2;
    while (sweep > Math.PI) sweep -= Math.PI * 2;
    const startRad = sweep >= 0 ? a1 : a2;
    const endRad = startRad + Math.abs(sweep);
    const pStart = { x: vertex.x + arcR * Math.cos(startRad), y: vertex.y + arcR * Math.sin(startRad) };
    const pEnd = { x: vertex.x + arcR * Math.cos(endRad), y: vertex.y + arcR * Math.sin(endRad) };

    lines.push({ p0: vertex, p1: pStart }, { p0: vertex, p1: pEnd });
    arcs.push({
      center: vertex,
      radiusMm: arcR,
      startDeg: (startRad * 180) / Math.PI,
      endDeg: (endRad * 180) / Math.PI,
    });
    polygons.push(
      makeArrowhead(pStart, Math.sin(startRad), -Math.cos(startRad), arrowSize),
      makeArrowhead(pEnd, -Math.sin(endRad), Math.cos(endRad), arrowSize)
    );
    const midA = 0.5 * (startRad + endRad);
    return {
      lines,
      arcs,
      polygons,
      text: {
        x: vertex.x + (arcR + textHeight * 0.6) * Math.cos(midA),
        y: vertex.y + (arcR + textHeight * 0.6) * Math.sin(midA),
        value: label,
        heightMm: textHeight,
        rotationDeg: 0,
        align: "center",
      },
    };
  }

  if ((dim.kind === "radial" || dim.kind === "diameter") && dim.anchorsMm.length >= 2) {
    const center = dim.anchorsMm[0];
    const edgePt = dim.anchorsMm[1];
    const dx = edgePt.x - center.x;
    const dy = edgePt.y - center.y;
    const len = Math.max(Math.hypot(dx, dy), 1e-6);
    const ux = dx / len;
    const uy = dy / len;
    const oppositePt =
      dim.kind === "diameter"
        ? { x: center.x - ux * len, y: center.y - uy * len }
        : center;

    lines.push({ p0: oppositePt, p1: edgePt });
    lines.push({ p0: edgePt, p1: dim.textPositionMm });
    // Center mark cross
    const cm = arrowSize * 0.8;
    lines.push(
      { p0: { x: center.x - cm, y: center.y }, p1: { x: center.x + cm, y: center.y } },
      { p0: { x: center.x, y: center.y - cm }, p1: { x: center.x, y: center.y + cm } }
    );
    polygons.push(makeArrowhead(edgePt, ux, uy, arrowSize));
    if (dim.kind === "diameter") {
      polygons.push(makeArrowhead(oppositePt, -ux, -uy, arrowSize));
    }
    return {
      lines,
      arcs,
      polygons,
      text: {
        x: dim.textPositionMm.x,
        y: dim.textPositionMm.y + textHeight * 0.35,
        value: label,
        heightMm: textHeight,
        rotationDeg: 0,
        align: dim.textPositionMm.x >= center.x ? "left" : "right",
      },
    };
  }

  // Default: linear / baseline / chain / arc_length / hole_callout
  const p0 = dim.baselineOriginMm && dim.kind === "baseline"
    ? dim.baselineOriginMm
    : dim.anchorsMm[0] ?? { x: 0, y: 0 };
  const p1 = dim.anchorsMm[1] ?? dim.anchorsMm[0] ?? { x: 0, y: 0 };
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const span = Math.hypot(dx, dy);
  const ux = span > 1e-6 ? dx / span : 1;
  const uy = span > 1e-6 ? dy / span : 0;
  const nx = -uy;
  const ny = ux;

  // Offset dimension line perpendicularly to pass through textPositionMm
  const offset = (dim.textPositionMm.x - p0.x) * nx + (dim.textPositionMm.y - p0.y) * ny;
  const extOver = Math.sign(offset || 1) * arrowSize * 0.6;
  const d0: Point2DMm = { x: p0.x + nx * offset, y: p0.y + ny * offset };
  const d1: Point2DMm = { x: p1.x + nx * offset, y: p1.y + ny * offset };

  lines.push(
    { p0, p1: { x: d0.x + nx * extOver, y: d0.y + ny * extOver } },
    { p0: p1, p1: { x: d1.x + nx * extOver, y: d1.y + ny * extOver } },
    { p0: d0, p1: d1 }
  );
  polygons.push(
    makeArrowhead(d0, -ux, -uy, arrowSize),
    makeArrowhead(d1, ux, uy, arrowSize)
  );

  let rotDeg = (Math.atan2(uy, ux) * 180) / Math.PI;
  if (rotDeg > 90 || rotDeg <= -90) rotDeg += 180;

  const trueValue =
    dim.overrideText || dim.kind !== "linear"
      ? label
      : `${dim.prefix ?? ""}${computeTrueDistanceAcrossBreaks(p0, p1, view).toFixed(dim.precision ?? 1)}${dim.suffix ?? ""}`;

  return {
    lines,
    arcs,
    polygons,
    text: {
      x: 0.5 * (d0.x + d1.x) + nx * textHeight * 0.55,
      y: 0.5 * (d0.y + d1.y) + ny * textHeight * 0.55,
      value: dim.toleranceUpperMm !== undefined || dim.toleranceLowerMm !== undefined ? label : trueValue,
      heightMm: textHeight,
      rotationDeg: rotDeg,
      align: "center",
    },
  };
}

export function normalizeAngleDeg180(deg: number): number {
  let a = ((((deg + 180) % 360) + 360) % 360) - 180;
  if (a <= -180) a += 360;
  if (Math.abs(a) < 1e-9) return 0;
  return a;
}

export function normalizeUprightTextAngleDeg(deg: number): number {
  let a = normalizeAngleDeg180(deg);
  if (a > 90 + 1e-6) a -= 180;
  else if (a <= -90 + 1e-6) a += 180;
  if (Math.abs(a) < 1e-9) return 0;
  return a;
}

export function resolveDimensionTextAngleDeg(
  baseModelRotDeg: number,
  viewRotationDeg = 0,
  dim?: Pick<DimensionEntity, "textOrientation" | "textFlipped" | "textRotationOffsetDeg">
): number {
  const mode = dim?.textOrientation ?? "aligned";
  let angle =
    mode === "horizontal"
      ? 0
      : mode === "vertical"
      ? 90
      : normalizeUprightTextAngleDeg(baseModelRotDeg + viewRotationDeg);
  if (dim?.textFlipped) {
    angle += 180;
  }
  if (dim?.textRotationOffsetDeg && Number.isFinite(dim.textRotationOffsetDeg)) {
    angle += dim.textRotationOffsetDeg;
  }
  return normalizeAngleDeg180(angle);
}
