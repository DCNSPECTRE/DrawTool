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

/**
 * Generates scalloped arc geometry for both normal Revision Clouds (bulging outward)
 * and Reverse Clouds (bulging inward).
 */
export function buildRevisionCloudGeometry(
  cloud: Pick<RevisionCloudEntity, "points" | "closed" | "arcChordMm" | "inverted">
): RevisionCloudGeometry {
  const pts = cloud.points;
  const arcs: CloudArcSegment[] = [];
  const sampled: Point2DMm[] = [];
  if (pts.length < 2) return { arcs, sampledPolyline: sampled };

  // Determine signed area so outward normal is consistent regardless of winding direction
  let signedArea2 = 0;
  if (cloud.closed && pts.length >= 3) {
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      signedArea2 += a.x * b.y - b.x * a.y;
    }
  }
  const isCcw = signedArea2 >= 0;
  // For a CCW polygon, the outward normal of edge (p0 -> p1) is to the RIGHT: (dy, -dx).
  const outwardSign: 1 | -1 = isCcw ? -1 : 1;
  const bulgeSign: 1 | -1 = cloud.inverted ? (outwardSign === 1 ? -1 : 1) : outwardSign;

  const chordTarget = Math.max(1.5, cloud.arcChordMm || 15);
  const edgeCount = cloud.closed && pts.length >= 3 ? pts.length : pts.length - 1;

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
    // Left-hand normal
    const nx = -uy * bulgeSign;
    const ny = ux * bulgeSign;

    const stepLen = len / n;
    const radius = stepLen * 0.56;
    const centerOffset = Math.sqrt(Math.max(0, radius * radius - (stepLen * 0.5) * (stepLen * 0.5)));

    for (let k = 0; k < n; k++) {
      const p0: Point2DMm = { x: a.x + ux * (k * stepLen), y: a.y + uy * (k * stepLen) };
      const p1: Point2DMm = { x: a.x + ux * ((k + 1) * stepLen), y: a.y + uy * ((k + 1) * stepLen) };
      const mx = 0.5 * (p0.x + p1.x);
      const my = 0.5 * (p0.y + p1.y);
      // Place center slightly opposite the bulge direction so the arc bows toward (nx, ny)
      const cx = mx - nx * centerOffset;
      const cy = my - ny * centerOffset;

      const a0 = Math.atan2(p0.y - cy, p0.x - cx);
      const a1 = Math.atan2(p1.y - cy, p1.x - cx);

      // Ensure we always take the arc passing through the bulged apex
      let startRad = a0;
      let endRad = a1;
      let delta = endRad - startRad;
      while (delta <= -Math.PI) delta += Math.PI * 2;
      while (delta > Math.PI) delta -= Math.PI * 2;
      // Check midpoint direction relative to center
      const midA = startRad + delta * 0.5;
      const midPtX = cx + radius * Math.cos(midA);
      const midPtY = cy + radius * Math.sin(midA);
      const dotBulge = (midPtX - mx) * nx + (midPtY - my) * ny;
      if (dotBulge < 0) {
        if (delta >= 0) delta -= Math.PI * 2;
        else delta += Math.PI * 2;
      }
      endRad = startRad + delta;

      arcs.push({
        cx,
        cy,
        radius,
        startDeg: (startRad * 180) / Math.PI,
        endDeg: (endRad * 180) / Math.PI,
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
  note: Pick<
    LeaderNoteEntity,
    "targetMm" | "elbowMm" | "textPositionMm" | "text" | "fontSizeMm" | "arrowStyle" | "hasLeader"
  >
): LeaderNoteGeometry {
  const fontSize = Math.max(1.5, note.fontSizeMm || 3.5);
  const lineHeightMm = fontSize * 1.35;
  const textLines = (note.text || "").split(/\r?\n/);

  if (!note.hasLeader) {
    return {
      leaderLines: [],
      arrowPolygon: null,
      arrowLines: [],
      arrowDot: null,
      textAnchor: { ...note.textPositionMm },
      textAlign: "left",
      lines: textLines,
      lineHeightMm,
    };
  }

  const target = note.targetMm;
  const textPos = note.textPositionMm;
  const goingRight = textPos.x >= target.x;
  const shoulderLen = fontSize * 2.2;
  const elbow: Point2DMm = note.elbowMm
    ? { ...note.elbowMm }
    : {
        x: goingRight ? textPos.x - shoulderLen : textPos.x + shoulderLen,
        y: textPos.y,
      };

  const leaderLines = [
    { p0: { ...target }, p1: elbow },
    { p0: elbow, p1: { ...textPos } },
  ];

  const dx = elbow.x - target.x;
  const dy = elbow.y - target.y;
  const len = Math.hypot(dx, dy);
  const ux = len > 1e-6 ? dx / len : 1;
  const uy = len > 1e-6 ? dy / len : 0;
  const nx = -uy;
  const ny = ux;

  const arrowLen = fontSize * 1.4;
  const arrowHalfW = arrowLen * 0.34;
  let arrowPolygon: Point2DMm[] | null = null;
  const arrowLines: Array<{ p0: Point2DMm; p1: Point2DMm }> = [];
  let arrowDot: { cx: number; cy: number; radius: number } | null = null;

  if (note.arrowStyle === "closed_filled") {
    arrowPolygon = [
      { ...target },
      { x: target.x + ux * arrowLen + nx * arrowHalfW, y: target.y + uy * arrowLen + ny * arrowHalfW },
      { x: target.x + ux * arrowLen - nx * arrowHalfW, y: target.y + uy * arrowLen - ny * arrowHalfW },
    ];
  } else if (note.arrowStyle === "open") {
    const a: Point2DMm = {
      x: target.x + ux * arrowLen + nx * arrowHalfW,
      y: target.y + uy * arrowLen + ny * arrowHalfW,
    };
    const b: Point2DMm = {
      x: target.x + ux * arrowLen - nx * arrowHalfW,
      y: target.y + uy * arrowLen - ny * arrowHalfW,
    };
    arrowLines.push({ p0: target, p1: a }, { p0: target, p1: b });
  } else if (note.arrowStyle === "dot") {
    arrowDot = { cx: target.x, cy: target.y, radius: fontSize * 0.45 };
  }

  return {
    leaderLines,
    arrowPolygon,
    arrowLines,
    arrowDot,
    textAnchor: {
      x: goingRight ? textPos.x + fontSize * 0.5 : textPos.x - fontSize * 0.5,
      y: textPos.y + fontSize * 0.35,
    },
    textAlign: goingRight ? "left" : "right",
    lines: textLines,
    lineHeightMm,
  };
}
