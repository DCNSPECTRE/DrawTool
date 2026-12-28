import type {
  LeaderNoteEntity,
  Point2DMm,
  RevisionCloudEntity,
} from "@/types/cad";

export interface CloudArcSegment {
  cx: number;
  cy: number;
  radius: number;
  startDeg: number;
  endDeg: number;
  p0: Point2DMm;
  p1: Point2DMm;
  bulgeSign: 1 | -1;
}

export interface RevisionCloudGeometry {
  arcs: CloudArcSegment[];
  sampledPolyline: Point2DMm[];
}

export function getRevisionCloudVertices(
  cloud: Pick<RevisionCloudEntity, "points" | "p0" | "p1">
): Point2DMm[] {
  if (cloud.points && cloud.points.length >= 2) {
    return cloud.points;
  }
  const x0 = Math.min(cloud.p0.x, cloud.p1.x);
  const y0 = Math.min(cloud.p0.y, cloud.p1.y);
  const x1 = Math.max(cloud.p0.x, cloud.p1.x);
  const y1 = Math.max(cloud.p0.y, cloud.p1.y);
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
}

/**
 * Generates scalloped arc geometry for both normal Revision Clouds (bulging outward)
 * and Reverse Clouds (bulging inward). Supports both polygon `points[]` and legacy `p0`/`p1` boxes.
 */
export function buildRevisionCloudGeometry(
  cloud: Partial<Pick<RevisionCloudEntity, "points" | "closed" | "arcChordMm" | "arcRadiusMm" | "inverted" | "p0" | "p1">>
): RevisionCloudGeometry {
  const pts: Point2DMm[] =
    cloud.points && cloud.points.length >= 2
      ? cloud.points
      : cloud.p0 && cloud.p1
      ? getRevisionCloudVertices({ p0: cloud.p0, p1: cloud.p1 })
      : [];
  const closed = cloud.closed ?? (pts.length >= 3);
  const arcs: CloudArcSegment[] = [];
  const sampled: Point2DMm[] = [];
  if (pts.length < 2) return { arcs, sampledPolyline: sampled };

  let signedArea2 = 0;
  if (closed && pts.length >= 3) {
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      signedArea2 += a.x * b.y - b.x * a.y;
    }
  }
  const isCcw = signedArea2 >= 0;
  const outwardSign: 1 | -1 = isCcw ? -1 : 1;
  const bulgeSign: 1 | -1 = cloud.inverted ? (outwardSign === 1 ? -1 : 1) : outwardSign;

  const chordTarget = Math.max(1.5, cloud.arcChordMm ?? (cloud.arcRadiusMm ? cloud.arcRadiusMm * 1.8 : 12));
  const edgeCount = closed && pts.length >= 3 ? pts.length : pts.length - 1;

  for (let i = 0; i < edgeCount; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-4) continue;

    const n = Math.max(1, Math.round(len / chordTarget));
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy * bulgeSign;
    const ny = ux * bulgeSign;

    const stepLen = len / n;
    const radius = stepLen * 0.56;
    const centerOffset = Math.sqrt(Math.max(0, radius * radius - stepLen * 0.5 * (stepLen * 0.5)));

    for (let k = 0; k < n; k++) {
      const p0: Point2DMm = { x: a.x + ux * (k * stepLen), y: a.y + uy * (k * stepLen) };
      const p1: Point2DMm = { x: a.x + ux * ((k + 1) * stepLen), y: a.y + uy * ((k + 1) * stepLen) };
      const mx = 0.5 * (p0.x + p1.x);
      const my = 0.5 * (p0.y + p1.y);
      const cx = mx - nx * centerOffset;
      const cy = my - ny * centerOffset;

      const startRad = Math.atan2(p0.y - cy, p0.x - cx);
      const endRad = Math.atan2(p1.y - cy, p1.x - cx);

      let delta = endRad - startRad;
      while (delta <= -Math.PI) delta += Math.PI * 2;
      while (delta > Math.PI) delta -= Math.PI * 2;
      const midA = startRad + delta * 0.5;
      const midPtX = cx + radius * Math.cos(midA);
      const midPtY = cy + radius * Math.sin(midA);
      const dotBulge = (midPtX - mx) * nx + (midPtY - my) * ny;
      if (dotBulge < 0) {
        if (delta >= 0) delta -= Math.PI * 2;
        else delta += Math.PI * 2;
      }

      arcs.push({
        cx,
        cy,
        radius,
        startDeg: (startRad * 180) / Math.PI,
        endDeg: ((startRad + delta) * 180) / Math.PI,
        p0,
        p1,
        bulgeSign,
      });

      const subSteps = 6;
      const startIdx = sampled.length === 0 ? 0 : 1;
      for (let s = startIdx; s <= subSteps; s++) {
        const ang = startRad + (delta * s) / subSteps;
        sampled.push({
          x: cx + radius * Math.cos(ang),
          y: cy + radius * Math.sin(ang),
        });
      }
    }
  }

  return { arcs, sampledPolyline: sampled };
}

export interface LeaderNoteGeometry {
  leaderLines: Array<{ p0: Point2DMm; p1: Point2DMm }>;
  arrowPolygon: Point2DMm[] | null;
  arrowLines: Array<{ p0: Point2DMm; p1: Point2DMm }>;
  arrowDot: { cx: number; cy: number; radius: number } | null;
  textAnchor: Point2DMm;
  textAlign: "left" | "right";
  lines: string[];
  lineHeightMm: number;
}

export function buildLeaderNoteGeometry(
  note: Pick<LeaderNoteEntity, "arrowTipMm" | "elbowMm" | "text" | "fontSizeMm" | "arrowStyle">
): LeaderNoteGeometry {
  const fontSize = Math.max(1.5, note.fontSizeMm || 3.5);
  const textLines = (note.text || "NOTE").split(/\r?\n/);
  const lineHeightMm = fontSize * 1.35;
  const target = note.arrowTipMm;
  const elbow = note.elbowMm;
  const goingRight = elbow.x >= target.x;
  const shelfLen = Math.max(
    fontSize * 3.0,
    Math.max(...textLines.map((l) => l.length)) * fontSize * 0.62 + 3
  );
  const shelfEnd: Point2DMm = {
    x: elbow.x + (goingRight ? shelfLen : -shelfLen),
    y: elbow.y,
  };

  const leaderLines = [
    { p0: { ...target }, p1: { ...elbow } },
    { p0: { ...elbow }, p1: shelfEnd },
  ];

  const dx = elbow.x - target.x;
  const dy = elbow.y - target.y;
  const len = Math.hypot(dx, dy);
  const ux = len > 1e-6 ? dx / len : 1;
  const uy = len > 1e-6 ? dy / len : 0;
  const nx = -uy;
  const ny = ux;

  const arrowStyle = note.arrowStyle ?? "closed_filled";
  const arrowLen = Math.max(2.5, fontSize * 1.25);
  const arrowHalfW = arrowLen * 0.34;
  let arrowPolygon: Point2DMm[] | null = null;
  const arrowLines: Array<{ p0: Point2DMm; p1: Point2DMm }> = [];
  let arrowDot: { cx: number; cy: number; radius: number } | null = null;

  if (arrowStyle === "closed_filled") {
    arrowPolygon = [
      { ...target },
      { x: target.x + ux * arrowLen + nx * arrowHalfW, y: target.y + uy * arrowLen + ny * arrowHalfW },
      { x: target.x + ux * arrowLen - nx * arrowHalfW, y: target.y + uy * arrowLen - ny * arrowHalfW },
    ];
  } else if (arrowStyle === "open") {
    arrowLines.push(
      {
        p0: { ...target },
        p1: { x: target.x + ux * arrowLen + nx * arrowHalfW, y: target.y + uy * arrowLen + ny * arrowHalfW },
      },
      {
        p0: { ...target },
        p1: { x: target.x + ux * arrowLen - nx * arrowHalfW, y: target.y + uy * arrowLen - ny * arrowHalfW },
      }
    );
  } else if (arrowStyle === "dot") {
    arrowDot = { cx: target.x, cy: target.y, radius: Math.max(0.9, fontSize * 0.35) };
  }

  return {
    leaderLines,
    arrowPolygon,
    arrowLines,
    arrowDot,
    textAnchor: {
      x: goingRight ? elbow.x + 1.2 : elbow.x - 1.2,
      y: elbow.y + fontSize * 0.45 + (textLines.length - 1) * lineHeightMm,
    },
    textAlign: goingRight ? "left" : "right",
    lines: textLines,
    lineHeightMm,
  };
}
