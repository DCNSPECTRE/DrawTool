import type { BreakInterval, Point2DMm } from "@/types/cad";

export interface SectionCalloutGeometry {
  lines: Array<{ p0: Point2DMm; p1: Point2DMm; thick?: boolean; dashed?: boolean }>;
  arrows: Point2DMm[][];
  labels: Array<{ x: number; y: number; text: string }>;
}

export interface DetailCalloutGeometry {
  center: Point2DMm;
  radiusMm: number;
  leaderLine: { p0: Point2DMm; p1: Point2DMm };
  label: { x: number; y: number; text: string };
}

export interface BreakLineGeometry {
  polylines: Point2DMm[][];
}

export function buildSectionCalloutGeometry(
  polyline: readonly Point2DMm[],
  label: string,
  flip = false
): SectionCalloutGeometry {
  const lines: SectionCalloutGeometry["lines"] = [];
  const arrows: Point2DMm[][] = [];
  const labels: SectionCalloutGeometry["labels"] = [];
  if (polyline.length < 2) return { lines, arrows, labels };

  for (let i = 0; i + 1 < polyline.length; i++) {
    lines.push({ p0: polyline[i], p1: polyline[i + 1], dashed: true });
  }

  const first = polyline[0];
  const second = polyline[1];
  const last = polyline[polyline.length - 1];
  const prev = polyline[polyline.length - 2];

  const makeEnd = (pt: Point2DMm, other: Point2DMm, isStart: boolean) => {
    const dx = isStart ? other.x - pt.x : pt.x - other.x;
    const dy = isStart ? other.y - pt.y : pt.y - other.y;
    const len = Math.max(Math.hypot(dx, dy), 1e-6);
    const ux = dx / len;
    const uy = dy / len;
    // Perpendicular direction matching C++ section normal convention
    const nx = -uy * (flip ? -1 : 1);
    const ny = ux * (flip ? -1 : 1);
    const tickLen = Math.max(12, Math.min(250, len * 0.08));
    const arrowLen = tickLen * 0.65;
    const arrowW = tickLen * 0.25;

    const endBarStart = { x: pt.x - ux * tickLen * 0.25, y: pt.y - uy * tickLen * 0.25 };
    const endBarEnd = { x: pt.x + ux * tickLen * 0.45, y: pt.y + uy * tickLen * 0.45 };
    lines.push({ p0: endBarStart, p1: endBarEnd, thick: true });

    const tip = { x: pt.x + nx * tickLen, y: pt.y + ny * tickLen };
    lines.push({ p0: pt, p1: tip });
    arrows.push([
      tip,
      { x: tip.x - nx * arrowLen + ux * arrowW, y: tip.y - ny * arrowLen + uy * arrowW },
      { x: tip.x - nx * arrowLen - ux * arrowW, y: tip.y - ny * arrowLen - uy * arrowW },
    ]);
    labels.push({
      x: tip.x + nx * tickLen * 0.45,
      y: tip.y + ny * tickLen * 0.45,
      text: label,
    });
  };

  makeEnd(first, second, true);
  makeEnd(last, prev, false);

  return { lines, arrows, labels };
}

export function buildDetailCalloutGeometry(
  center: Point2DMm,
  radiusMm: number,
  label: string
): DetailCalloutGeometry {
  const r = Math.max(1, radiusMm);
  const ang = Math.PI * 0.25;
  const p0 = { x: center.x + r * Math.cos(ang), y: center.y + r * Math.sin(ang) };
  const p1 = { x: center.x + r * 1.45 * Math.cos(ang), y: center.y + r * 1.45 * Math.sin(ang) };
  return {
    center,
    radiusMm: r,
    leaderLine: { p0, p1 },
    label: { x: p1.x + r * 0.12, y: p1.y, text: `DETAIL ${label}` },
  };
}

export function buildBreakLinesGeometry(
  bbox2d: readonly [number, number, number, number],
  axis: "x" | "y",
  intervals: readonly BreakInterval[],
  gapMm: number
): BreakLineGeometry {
  const polylines: Point2DMm[][] = [];
  const valid = intervals
    .filter((iv) => Number.isFinite(iv.startMm) && Number.isFinite(iv.endMm) && iv.endMm > iv.startMm)
    .sort((a, b) => a.startMm - b.startMm);
  if (valid.length === 0) return { polylines };

  const pad = Math.max(10, (axis === "x" ? bbox2d[3] - bbox2d[1] : bbox2d[2] - bbox2d[0]) * 0.06);
  const gap = Math.max(1, gapMm);
  const zigAmp = Math.max(2, gap * 0.45);
  let shift = 0;

  for (const iv of valid) {
    const posA = iv.startMm - shift;
    const posB = posA + gap;
    shift += iv.endMm - iv.startMm - gap;

    for (const pos of [posA, posB]) {
      if (axis === "x") {
        const y0 = bbox2d[1] - pad;
        const y1 = bbox2d[3] + pad;
        const mid = 0.5 * (y0 + y1);
        const zigH = Math.min(zigAmp * 2.5, (y1 - y0) * 0.2);
        polylines.push([
          { x: pos, y: y0 },
          { x: pos, y: mid - zigH },
          { x: pos + zigAmp, y: mid - zigH * 0.35 },
          { x: pos - zigAmp, y: mid + zigH * 0.35 },
          { x: pos, y: mid + zigH },
          { x: pos, y: y1 },
        ]);
      } else {
        const x0 = bbox2d[0] - pad;
        const x1 = bbox2d[2] + pad;
        const mid = 0.5 * (x0 + x1);
        const zigW = Math.min(zigAmp * 2.5, (x1 - x0) * 0.2);
        polylines.push([
          { x: x0, y: pos },
          { x: mid - zigW, y: pos },
          { x: mid - zigW * 0.35, y: pos + zigAmp },
          { x: mid + zigW * 0.35, y: pos - zigAmp },
          { x: mid + zigW, y: pos },
          { x: x1, y: pos },
        ]);
      }
    }
  }
  return { polylines };
}

export function buildSectionViewMatrix(
  parentMatrix: readonly number[],
  polyline: readonly Point2DMm[],
  flip = false
): number[] {
  const pu = [parentMatrix[0] ?? 1, parentMatrix[1] ?? 0, parentMatrix[2] ?? 0];
  const pv = [parentMatrix[4] ?? 0, parentMatrix[5] ?? 1, parentMatrix[6] ?? 0];
  const pw = [parentMatrix[8] ?? 0, parentMatrix[9] ?? 0, parentMatrix[10] ?? 1];

  const p0 = polyline[0] ?? { x: 0, y: 0 };
  const p1 = polyline[polyline.length - 1] ?? { x: 1, y: 0 };
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const len = Math.max(Math.hypot(dx, dy), 1e-6);
  const s = flip ? -1 : 1;
  const u = [
    ((dx / len) * pu[0] + (dy / len) * pv[0]) * s,
    ((dx / len) * pu[1] + (dy / len) * pv[1]) * s,
    ((dx / len) * pu[2] + (dy / len) * pv[2]) * s,
  ];
  const v = [pw[0], pw[1], pw[2]];
  const w = [
    u[1] * v[2] - u[2] * v[1],
    u[2] * v[0] - u[0] * v[2],
    u[0] * v[1] - u[1] * v[0],
  ];
  return [
    u[0], u[1], u[2], 0,
    v[0], v[1], v[2], 0,
    w[0], w[1], w[2], 0,
    0, 0, 0, 1,
  ];
}
