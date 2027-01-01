import type { BreakInterval, DrawingView, Point2DMm } from "@/types/cad";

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

function dedupConsecutivePoints(pts: readonly Point2DMm[], eps = 1e-3): Point2DMm[] {
  const out: Point2DMm[] = [];
  for (const p of pts) {
    if (out.length === 0 || Math.hypot(p.x - out[out.length - 1].x, p.y - out[out.length - 1].y) > eps) {
      out.push(p);
    }
  }
  return out;
}

export function buildSectionCalloutGeometry(
  polyline: readonly Point2DMm[],
  label: string,
  flip = false
): SectionCalloutGeometry {
  const lines: SectionCalloutGeometry["lines"] = [];
  const arrows: Point2DMm[][] = [];
  const labels: SectionCalloutGeometry["labels"] = [];
  const clean = dedupConsecutivePoints(polyline);
  if (clean.length < 2) return { lines, arrows, labels };

  for (let i = 0; i + 1 < clean.length; i++) {
    lines.push({ p0: clean[i], p1: clean[i + 1], dashed: true });
  }

  const first = clean[0];
  const second = clean[1];
  const last = clean[clean.length - 1];
  const prev = clean[clean.length - 2];

  const makeEnd = (pt: Point2DMm, other: Point2DMm, isStart: boolean) => {
    const dx = isStart ? other.x - pt.x : pt.x - other.x;
    const dy = isStart ? other.y - pt.y : pt.y - other.y;
    const len = Math.max(Math.hypot(dx, dy), 1e-6);
    const ux = dx / len;
    const uy = dy / len;
    // Perpendicular direction matching C++ section normal convention cross(parent.w, tw)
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

  // Merge overlapping intervals identically to C++ applyBreakViewCompression
  const merged: BreakInterval[] = [];
  for (const iv of valid) {
    if (merged.length === 0 || iv.startMm > merged[merged.length - 1].endMm) {
      merged.push({ startMm: iv.startMm, endMm: iv.endMm });
    } else {
      merged[merged.length - 1].endMm = Math.max(merged[merged.length - 1].endMm, iv.endMm);
    }
  }

  const pad = Math.max(10, (axis === "x" ? bbox2d[3] - bbox2d[1] : bbox2d[2] - bbox2d[0]) * 0.06);
  const gap = Math.max(1, gapMm);
  let shift = 0;

  for (const iv of merged) {
    const effGap = Math.min(gap, iv.endMm - iv.startMm);
    const zigAmp = Math.max(2, effGap * 0.45);
    const posA = iv.startMm - shift;
    const posB = posA + effGap;
    shift += iv.endMm - iv.startMm - effGap;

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

function cross3(a: readonly number[], b: readonly number[]): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function norm3(a: readonly number[]): [number, number, number] {
  const len = Math.max(Math.hypot(a[0], a[1], a[2]), 1e-12);
  return [a[0] / len, a[1] / len, a[2] / len];
}

export function buildSectionViewMatrix(
  parentMatrix: readonly number[],
  polyline: readonly Point2DMm[],
  flip = false
): number[] {
  const pu = norm3([parentMatrix[0] ?? 1, parentMatrix[1] ?? 0, parentMatrix[2] ?? 0]);
  const pv = norm3([parentMatrix[4] ?? 0, parentMatrix[5] ?? 1, parentMatrix[6] ?? 0]);
  const pw = norm3(cross3(pu, pv));

  const clean = dedupConsecutivePoints(polyline);
  const p0 = clean[0] ?? { x: 0, y: 0 };
  const p1 = clean[clean.length - 1] ?? { x: 1, y: 0 };
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const len = Math.max(Math.hypot(dx, dy), 1e-6);
  const tw = norm3([
    (dx / len) * pu[0] + (dy / len) * pv[0],
    (dx / len) * pu[1] + (dy / len) * pv[1],
    (dx / len) * pu[2] + (dy / len) * pv[2],
  ]);
  const s = flip ? -1 : 1;
  // Normal matches C++ buildSectionPlanes: cross(parent.w, tw) * s
  const nwBase = norm3(cross3(pw, tw));
  const nw: [number, number, number] = [nwBase[0] * s, nwBase[1] * s, nwBase[2] * s];

  const isVerticalCut = clean.length === 2 && Math.abs(dy) > Math.abs(dx);
  const isUprightElevation = Math.abs(pw[2]) < 0.5 && Math.abs(pv[2]) > 0.7;
  if (isVerticalCut && isUprightElevation) {
    const v: [number, number, number] = pv[2] >= 0 ? [pv[0], pv[1], pv[2]] : [-pv[0], -pv[1], -pv[2]];
    const w: [number, number, number] = [-nw[0], -nw[1], -nw[2]]; // toward viewer
    const u = norm3(cross3(v, w));
    return [
      u[0], u[1], u[2], 0,
      v[0], v[1], v[2], 0,
      w[0], w[1], w[2], 0,
      0, 0, 0, 1,
    ];
  }

  const u: [number, number, number] = [tw[0] * s, tw[1] * s, tw[2] * s];
  const v: [number, number, number] = [pw[0], pw[1], pw[2]];
  const w = norm3(cross3(u, v)); // equals -nw for right-handed det = +1
  return [
    u[0], u[1], u[2], 0,
    v[0], v[1], v[2], 0,
    w[0], w[1], w[2], 0,
    0, 0, 0, 1,
  ];
}

export interface EffectiveProjectionParams {
  sectionKind: DrawingView["kind"] | null;
  cuttingPlanePolyline?: Point2DMm[];
  sectionParentMatrix?: number[];
  sectionFlip?: boolean;
  sectionDepthMm?: number;
  breakAxis?: DrawingView["breakAxis"];
  breakIntervals?: BreakInterval[];
  breakGapMm?: number;
}

/**
 * Resolves effective section and break projection parameters for a view.
 * Detail views created from a section view or break view inherit the ancestor's
 * section cut (including the grandparent viewMatrix as sectionParentMatrix) and/or
 * break intervals so detail projections match the parent view accurately.
 */
export function resolveEffectiveProjectionParams(
  view: DrawingView,
  allViews: readonly DrawingView[]
): EffectiveProjectionParams {
  const byId = new Map<number, DrawingView>();
  for (const v of allViews) byId.set(v.id, v);

  let sectionKind: DrawingView["kind"] | null = null;
  let cuttingPlanePolyline: Point2DMm[] | undefined;
  let sectionParentMatrix: number[] | undefined;
  let sectionFlip: boolean | undefined;
  let sectionDepthMm: number | undefined;

  let breakAxis: DrawingView["breakAxis"] = view.breakAxis;
  let breakIntervals: BreakInterval[] | undefined =
    view.breakIntervals && view.breakIntervals.length > 0 ? view.breakIntervals : undefined;
  let breakGapMm: number | undefined = view.breakGapMm;

  const directParent =
    view.parentViewId !== undefined ? byId.get(view.parentViewId) : undefined;

  if (view.kind.startsWith("section")) {
    sectionKind = view.kind;
    cuttingPlanePolyline = view.cuttingPlanePolyline;
    sectionParentMatrix = directParent?.viewMatrix ? [...directParent.viewMatrix] : undefined;
    sectionFlip = view.sectionFlip;
    sectionDepthMm = view.sectionDepthMm;
    return {
      sectionKind,
      cuttingPlanePolyline,
      sectionParentMatrix,
      sectionFlip,
      sectionDepthMm,
      breakAxis,
      breakIntervals,
      breakGapMm,
    };
  }

  if (view.kind === "detail") {
    const visited = new Set<number>([view.id]);
    let cur: DrawingView | undefined = directParent;
    while (cur && !visited.has(cur.id)) {
      visited.add(cur.id);
      if (
        !sectionKind &&
        cur.kind.startsWith("section") &&
        cur.cuttingPlanePolyline &&
        cur.cuttingPlanePolyline.length >= 2
      ) {
        const sectionParent =
          cur.parentViewId !== undefined ? byId.get(cur.parentViewId) : undefined;
        sectionKind = cur.kind;
        cuttingPlanePolyline = cur.cuttingPlanePolyline;
        sectionParentMatrix = sectionParent?.viewMatrix
          ? [...sectionParent.viewMatrix]
          : undefined;
        sectionFlip = cur.sectionFlip;
        sectionDepthMm = cur.sectionDepthMm;
      }
      if (
        (!breakAxis || !breakIntervals) &&
        cur.breakAxis &&
        cur.breakIntervals &&
        cur.breakIntervals.length > 0
      ) {
        breakAxis = cur.breakAxis;
        breakIntervals = cur.breakIntervals;
        breakGapMm = cur.breakGapMm;
      }
      cur = cur.parentViewId !== undefined ? byId.get(cur.parentViewId) : undefined;
    }
  }

  return {
    sectionKind,
    cuttingPlanePolyline,
    sectionParentMatrix,
    sectionFlip,
    sectionDepthMm,
    breakAxis,
    breakIntervals,
    breakGapMm,
  };
}
