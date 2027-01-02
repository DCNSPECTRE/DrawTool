import {
  decodeProjection2DBuffer,
  STYLE_FLAG_HIDDEN,
  STYLE_FLAG_SECTION_CUT,
  STYLE_LINEWEIGHT_SHIFT,
  type DecodedProjection2D,
} from "@shared/cache-format/edrawcache_format";
import type { ShadedMesh2D } from "./shadeDecoder";
import { getViewPresetMatrix } from "./viewPresets";
import { buildSectionViewMatrix, resolveEffectiveProjectionParams } from "./derivedViewGeometry";
import { deleteSpatialIndexForView, clearSpatialIndexCache } from "./spatialIndex";
import type { BreakInterval, CutSectionLoop, DrawingView, Point2DMm, StandardViewOrientation } from "@/types/cad";

export interface GeometryStoreSnapshot {
  viewId?: number;
  segmentCount: number;
  originXMm: number;
  originYMm: number;
  bbox2d: [number, number, number, number];
  coordsMm: Float64Array;
  rgba: Uint32Array;
  layerIds: Uint32Array;
  entityIds: Uint32Array;
  styleFlags: Uint32Array;
  shadedMesh?: ShadedMesh2D | null;
  revision: number;
  linesRevision?: number;
  shadeRevision?: number;
}

function createEmptySnapshot(revision: number, viewId?: number): GeometryStoreSnapshot {
  return {
    ...(viewId !== undefined ? { viewId } : {}),
    segmentCount: 0,
    originXMm: 0,
    originYMm: 0,
    bbox2d: [0, 0, 0, 0],
    coordsMm: new Float64Array(0),
    rgba: new Uint32Array(0),
    layerIds: new Uint32Array(0),
    entityIds: new Uint32Array(0),
    styleFlags: new Uint32Array(0),
    shadedMesh: null,
    revision,
    linesRevision: revision,
    shadeRevision: revision,
  };
}

interface DemoBox {
  x0: number; y0: number; z0: number;
  x1: number; y1: number; z1: number;
  rgba: number;
  layerId: number;
  entityId: number;
  lwIndex: number;
  hidden?: boolean;
  skipShade?: boolean;
}

function buildDemoFacilityBoxes(): DemoBox[] {
  const boxes: DemoBox[] = [];
  // Concrete structural slab (48m x 24m x 0.4m)
  boxes.push({
    x0: 0, y0: 0, z0: 0, x1: 48000, y1: 24000, z1: 400,
    rgba: 0xffcbd5e1, layerId: 0, entityId: 1, lwIndex: 5,
  });
  // Perimeter dwarf curb wall
  boxes.push({
    x0: 300, y0: 300, z0: 400, x1: 47700, y1: 700, z1: 1600,
    rgba: 0xff94a3b8, layerId: 0, entityId: 2, lwIndex: 3,
  });
  boxes.push({
    x0: 300, y0: 23300, z0: 400, x1: 47700, y1: 23700, z1: 1600,
    rgba: 0xff94a3b8, layerId: 0, entityId: 3, lwIndex: 3,
  });

  // 28 Steel columns (7x4 grid, height 8.6m) + roof girders along X
  let entitySeq = 10;
  for (let gx = 0; gx <= 6; gx++) {
    for (let gy = 0; gy <= 3; gy++) {
      const cx = gx * 8000;
      const cy = gy * 8000;
      boxes.push({
        x0: cx - 220, y0: cy - 220, z0: 400, x1: cx + 220, y1: cy + 220, z1: 8600,
        rgba: 0xffef9a38, layerId: 1, entityId: entitySeq++, lwIndex: 4,
      });
    }
  }
  for (let gy = 0; gy <= 3; gy++) {
    const cy = gy * 8000;
    boxes.push({
      x0: 0, y0: cy - 180, z0: 8400, x1: 48000, y1: cy + 180, z1: 9000,
      rgba: 0xffd97706, layerId: 1, entityId: 60 + gy, lwIndex: 3,
    });
  }

  // 5 Conveyor runs + hidden clearance envelopes
  for (let bay = 0; bay < 5; bay++) {
    const x = 4000 + bay * 8000;
    boxes.push({
      x0: x, y0: 6500, z0: 900, x1: x + 7200, y1: 8700, z1: 2400,
      rgba: 0xff24b4f5, layerId: 2, entityId: 100 + bay, lwIndex: 3,
    });
    // Support legs
    boxes.push({
      x0: x + 400, y0: 6700, z0: 400, x1: x + 750, y1: 8500, z1: 900,
      rgba: 0xff0284c7, layerId: 2, entityId: 120 + bay, lwIndex: 2,
    });
    boxes.push({
      x0: x + 6450, y0: 6700, z0: 400, x1: x + 6800, y1: 8500, z1: 900,
      rgba: 0xff0284c7, layerId: 2, entityId: 140 + bay, lwIndex: 2,
    });
    // Hidden clearance envelope (wireframe dashed only, not shaded)
    boxes.push({
      x0: x - 300, y0: 6100, z0: 2400, x1: x + 7500, y1: 9100, z1: 4200,
      rgba: 0xff9e9ea6, layerId: 3, entityId: 200 + bay, lwIndex: 2, hidden: true, skipShade: true,
    });
  }

  // Overhead utility piping runs
  boxes.push({
    x0: 2000, y0: 18300, z0: 5400, x1: 46000, y1: 18700, z1: 5800,
    rgba: 0xff81d434, layerId: 3, entityId: 301, lwIndex: 4,
  });
  boxes.push({
    x0: 2000, y0: 19000, z0: 5400, x1: 46000, y1: 19400, z1: 5800,
    rgba: 0xff22c55e, layerId: 3, entityId: 302, lwIndex: 4,
  });

  // Control mezzanine enclosure
  boxes.push({
    x0: 36000, y0: 13000, z0: 400, x1: 46500, y1: 21500, z1: 3800,
    rgba: 0xff60a5fa, layerId: 2, entityId: 350, lwIndex: 3,
  });
  return boxes;
}

const BOX_EDGES: ReadonlyArray<[number, number]> = [
  [0, 1], [1, 3], [3, 2], [2, 0],
  [4, 5], [5, 7], [7, 6], [6, 4],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

// Six quad faces split into triangles (CCW outward normals)
const BOX_FACES: ReadonlyArray<[number, number, number, number]> = [
  [0, 2, 3, 1], // -Z bottom
  [4, 5, 7, 6], // +Z top
  [0, 1, 5, 4], // -Y front
  [2, 6, 7, 3], // +Y back
  [0, 4, 6, 2], // -X left
  [1, 3, 7, 5], // +X right
];

type Vec3 = [number, number, number];

interface DemoRawTri {
  p0: Vec3;
  p1: Vec3;
  p2: Vec3;
  zAvg: number;
  rgba: number;
  entityId: number;
  layerId: number;
}

interface DemoRawEdge {
  x0: number; y0: number; z0: number;
  x1: number; y1: number; z1: number;
  rgba: number; layerId: number; entityId: number; lwIndex: number;
  hidden: boolean; skipOcc: boolean; sectionCut?: boolean;
}

interface DemoSectionPlane {
  origin: Vec3;
  tangentU: Vec3;
  normal: Vec3;
  upV: Vec3;
  length: number;
  uOffset: number;
}

interface DemoSectionBasis {
  uprightVertical: boolean;
  secU: Vec3;
  secV: Vec3;
  secW: Vec3;
}

function add3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}
function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function scale3(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}
function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}
function norm3(a: Vec3, fallback: Vec3 = [1, 0, 0]): Vec3 {
  const len = Math.hypot(a[0], a[1], a[2]);
  return len > 1e-12 ? [a[0] / len, a[1] / len, a[2] / len] : fallback;
}

function dedupPolylinePts(pts: readonly Point2DMm[], eps = 1e-3): Point2DMm[] {
  const out: Point2DMm[] = [];
  for (const p of pts) {
    if (out.length === 0 || Math.hypot(p.x - out[out.length - 1].x, p.y - out[out.length - 1].y) > eps) {
      out.push(p);
    }
  }
  return out;
}

function mergeBreakIntervals(intervals: readonly BreakInterval[]): BreakInterval[] {
  const valid = intervals
    .filter((iv) => Number.isFinite(iv.startMm) && Number.isFinite(iv.endMm) && iv.endMm > iv.startMm)
    .sort((a, b) => a.startMm - b.startMm);
  const merged: BreakInterval[] = [];
  for (const iv of valid) {
    if (merged.length === 0 || iv.startMm > merged[merged.length - 1].endMm) {
      merged.push({ startMm: iv.startMm, endMm: iv.endMm });
    } else {
      merged[merged.length - 1].endMm = Math.max(merged[merged.length - 1].endMm, iv.endMm);
    }
  }
  return merged;
}

function orthonormalizeParentBasis(m: readonly number[]): { u: Vec3; v: Vec3; w: Vec3; tx: number; ty: number; tz: number } {
  const u = norm3([m[0] ?? 1, m[1] ?? 0, m[2] ?? 0], [1, 0, 0]);
  const vRaw = norm3([m[4] ?? 0, m[5] ?? 1, m[6] ?? 0], [0, 1, 0]);
  const w = norm3(cross3(u, vRaw), [0, 0, 1]);
  const v = norm3(cross3(w, u), [0, 1, 0]);
  return { u, v, w, tx: m[3] ?? 0, ty: m[7] ?? 0, tz: m[11] ?? 0 };
}

function buildDemoSectionPlanes(
  parentMatrix: readonly number[],
  polyline: readonly Point2DMm[],
  flip: boolean
): { planes: DemoSectionPlane[]; basis: DemoSectionBasis; totalLen: number } {
  const parent = orthonormalizeParentBasis(parentMatrix);
  const clean = dedupPolylinePts(polyline);
  const parentToWorld = (px: number, py: number): Vec3 =>
    add3(add3(scale3(parent.u, px - parent.tx), scale3(parent.v, py - parent.ty)), scale3(parent.w, -parent.tz));

  const planes: DemoSectionPlane[] = [];
  let uCursor = 0;
  let firstTw: Vec3 | null = null;
  for (let i = 0; i + 1 < clean.length; i++) {
    const p0 = clean[i];
    const p1 = clean[i + 1];
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    if (Math.hypot(dx, dy) < 1e-6) continue;
    const tw = norm3(add3(scale3(parent.u, dx), scale3(parent.v, dy)), parent.u);
    if (!firstTw) {
      firstTw = tw;
    } else if (Math.abs(dot3(tw, firstTw)) < 0.25) {
      // Skip perpendicular jog segments in offset sections
      continue;
    }
    const len = Math.hypot(dx, dy);
    let nw = norm3(cross3(parent.w, tw), parent.v);
    if (flip) nw = scale3(nw, -1);
    planes.push({
      origin: parentToWorld(p0.x, p0.y),
      tangentU: tw,
      normal: nw,
      upV: parent.w,
      length: len,
      uOffset: uCursor,
    });
    uCursor += len;
  }

  let basis: DemoSectionBasis = { uprightVertical: false, secU: [1, 0, 0], secV: [0, 1, 0], secW: [0, 0, 1] };
  if (planes.length === 1 && clean.length >= 2) {
    const p0 = clean[0];
    const p1 = clean[clean.length - 1];
    const verticalCut = Math.abs(p1.y - p0.y) > Math.abs(p1.x - p0.x);
    const uprightElevation = Math.abs(parent.w[2]) < 0.5 && Math.abs(parent.v[2]) > 0.7;
    if (verticalCut && uprightElevation) {
      const secV: Vec3 = parent.v[2] >= 0 ? parent.v : scale3(parent.v, -1);
      const secW: Vec3 = scale3(planes[0].normal, -1);
      const secU = norm3(cross3(secV, secW), parent.w);
      basis = { uprightVertical: true, secU, secV, secW };
    }
  }
  return { planes, basis, totalLen: uCursor };
}

function projectDemoSectionPoint(wp: Vec3, pl: DemoSectionPlane, basis: DemoSectionBasis, xSign: number): Vec3 {
  const rel = sub3(wp, pl.origin);
  if (basis.uprightVertical) {
    return [dot3(rel, basis.secU), dot3(rel, basis.secV), -dot3(rel, pl.normal)];
  }
  return [(dot3(rel, pl.tangentU) + pl.uOffset) * xSign, dot3(rel, pl.upV), -dot3(rel, pl.normal)];
}

function clipSeg3DHalfSpace(
  a: Vec3,
  b: Vec3,
  origin: Vec3,
  normal: Vec3,
  dMin: number,
  hasMax: boolean,
  dMax: number
): [Vec3, Vec3] | null {
  let t0 = 0;
  let t1 = 1;
  const dir = sub3(b, a);
  const clipPlane = (n: Vec3, lo: number, hi: number): boolean => {
    const s0 = dot3(sub3(a, origin), n);
    const ds = dot3(dir, n);
    if (Math.abs(ds) < 1e-12) {
      return s0 >= lo - 1e-6 && s0 <= hi + 1e-6;
    }
    let ta = (lo - s0) / ds;
    let tb = (hi - s0) / ds;
    if (ta > tb) {
      const tmp = ta;
      ta = tb;
      tb = tmp;
    }
    t0 = Math.max(t0, ta);
    t1 = Math.min(t1, tb);
    return t1 > t0 + 1e-9;
  };
  if (!clipPlane(normal, dMin, hasMax ? dMax : 1e15)) return null;
  return [add3(a, scale3(dir, t0)), add3(a, scale3(dir, t1))];
}

function clipPoly3DHalfPlane(poly: Vec3[], origin: Vec3, normal: Vec3, lo: number): Vec3[] {
  if (poly.length < 3) return [];
  const out: Vec3[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const da = dot3(sub3(a, origin), normal) - lo;
    const db = dot3(sub3(b, origin), normal) - lo;
    const ia = da >= -1e-6;
    const ib = db >= -1e-6;
    if (ia) out.push(a);
    if (ia !== ib && Math.abs(db - da) > 1e-12) {
      const t = Math.max(0, Math.min(1, -da / (db - da)));
      out.push(add3(a, scale3(sub3(b, a), t)));
    }
  }
  return out;
}

function clipPoly3DAlongU(poly: Vec3[], pl: DemoSectionPlane, uLo: number, uHi: number): Vec3[] {
  let out = clipPoly3DHalfPlane(poly, pl.origin, pl.tangentU, uLo);
  if (out.length < 3) return [];
  out = clipPoly3DHalfPlane(out, pl.origin, scale3(pl.tangentU, -1), -uHi);
  return out;
}

function intersectBoxWithPlane(
  b: DemoBox,
  pl: DemoSectionPlane,
  basis: DemoSectionBasis,
  xSign: number,
  uLo: number,
  uHi: number
): Point2DMm[] | null {
  const wc: Vec3[] = [
    [b.x0, b.y0, b.z0], [b.x1, b.y0, b.z0], [b.x0, b.y1, b.z0], [b.x1, b.y1, b.z0],
    [b.x0, b.y0, b.z1], [b.x1, b.y0, b.z1], [b.x0, b.y1, b.z1], [b.x1, b.y1, b.z1],
  ];
  const hitPts: Vec3[] = [];
  for (const [i0, i1] of BOX_EDGES) {
    const a = wc[i0];
    const c = wc[i1];
    const da = dot3(sub3(a, pl.origin), pl.normal);
    const dc = dot3(sub3(c, pl.origin), pl.normal);
    if (Math.abs(da) <= 1e-5) hitPts.push(a);
    else if ((da < 0 && dc > 0) || (da > 0 && dc < 0)) {
      const t = -da / (dc - da);
      hitPts.push(add3(a, scale3(sub3(c, a), t)));
    }
    if (Math.abs(dc) <= 1e-5) hitPts.push(c);
  }
  if (hitPts.length < 3) return null;
  // Deduplicate 3D intersection vertices and clip to [uLo, uHi]
  const unique: Vec3[] = [];
  for (const p of hitPts) {
    if (!unique.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1e-2)) {
      unique.push(p);
    }
  }
  if (unique.length < 3) return null;
  // Order CCW in plane (tangentU, upV) before clipping along U
  const cu = unique.reduce((s, p) => s + dot3(sub3(p, pl.origin), pl.tangentU), 0) / unique.length;
  const cv = unique.reduce((s, p) => s + dot3(sub3(p, pl.origin), pl.upV), 0) / unique.length;
  unique.sort((p, q) => {
    const ap = Math.atan2(dot3(sub3(p, pl.origin), pl.upV) - cv, dot3(sub3(p, pl.origin), pl.tangentU) - cu);
    const aq = Math.atan2(dot3(sub3(q, pl.origin), pl.upV) - cv, dot3(sub3(q, pl.origin), pl.tangentU) - cu);
    return ap - aq;
  });
  const clipped = clipPoly3DAlongU(unique, pl, uLo, uHi);
  if (clipped.length < 3) return null;
  return clipped.map((p) => {
    const pr = projectDemoSectionPoint(p, pl, basis, xSign);
    return { x: pr[0], y: pr[1] };
  });
}

function clipSegmentToCircle2D(
  x0: number, y0: number, x1: number, y1: number,
  cx: number, cy: number, r: number
): [number, number, number, number] | null {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const fx = x0 - cx;
  const fy = y0 - cy;
  const a = dx * dx + dy * dy;
  if (a < 1e-12) {
    return fx * fx + fy * fy <= r * r ? [x0, y0, x1, y1] : null;
  }
  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - r * r;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const sqrtD = Math.sqrt(disc);
  const tEnter = (-b - sqrtD) / (2 * a);
  const tExit = (-b + sqrtD) / (2 * a);
  const t0 = Math.max(0, tEnter);
  const t1 = Math.min(1, tExit);
  if (t1 <= t0 + 1e-9) return null;
  return [x0 + t0 * dx, y0 + t0 * dy, x0 + t1 * dx, y0 + t1 * dy];
}

function clipSegmentToRect2D(
  x0: number, y0: number, x1: number, y1: number,
  xMin: number, yMin: number, xMax: number, yMax: number
): [number, number, number, number] | null {
  const dx = x1 - x0;
  const dy = y1 - y0;
  let t0 = 0;
  let t1 = 1;
  const check = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-12) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  if (
    !check(-dx, x0 - xMin) ||
    !check(dx, xMax - x0) ||
    !check(-dy, y0 - yMin) ||
    !check(dy, yMax - y0)
  ) {
    return null;
  }
  if (t1 <= t0 + 1e-9) return null;
  return [x0 + t0 * dx, y0 + t0 * dy, x0 + t1 * dx, y0 + t1 * dy];
}

function clipPolyHalfPlane2D(poly: Vec3[], nx: number, ny: number, c: number): Vec3[] {
  if (poly.length < 3) return [];
  const out: Vec3[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const da = nx * a[0] + ny * a[1] - c;
    const db = nx * b[0] + ny * b[1] - c;
    const ia = da >= -1e-6;
    const ib = db >= -1e-6;
    if (ia) out.push(a);
    if (ia !== ib && Math.abs(db - da) > 1e-12) {
      const t = Math.max(0, Math.min(1, -da / (db - da)));
      out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])]);
    }
  }
  return out;
}

function clipTriToHalfPlanes2D(tri: DemoRawTri, planes: ReadonlyArray<[number, number, number]>): DemoRawTri[] {
  let poly: Vec3[] = [tri.p0, tri.p1, tri.p2];
  for (const [nx, ny, c] of planes) {
    poly = clipPolyHalfPlane2D(poly, nx, ny, c);
    if (poly.length < 3) return [];
  }
  const out: DemoRawTri[] = [];
  for (let i = 1; i + 1 < poly.length; i++) {
    const p0 = poly[0];
    const p1 = poly[i];
    const p2 = poly[i + 1];
    out.push({
      p0,
      p1,
      p2,
      zAvg: (p0[2] + p1[2] + p2[2]) / 3,
      rgba: tri.rgba,
      entityId: tri.entityId,
      layerId: tri.layerId,
    });
  }
  return out;
}

function buildDetailClipPlanes(
  cx: number,
  cy: number,
  r: number,
  boundaryStyle?: "circle" | "rectangle"
): Array<[number, number, number]> {
  if (boundaryStyle === "rectangle") {
    return [
      [1, 0, cx - r],
      [-1, 0, -(cx + r)],
      [0, 1, cy - r],
      [0, -1, -(cy + r)],
    ];
  }
  const sides = 24;
  const planes: Array<[number, number, number]> = [];
  for (let i = 0; i < sides; i++) {
    const ang = (i * 2 * Math.PI) / sides;
    const nx = -Math.cos(ang);
    const ny = -Math.sin(ang);
    planes.push([nx, ny, nx * cx + ny * cy - r]);
  }
  return planes;
}

interface BreakBand {
  rawStart: number;
  rawEnd: number;
  shift: number;
}

function buildBreakBands(intervals: readonly BreakInterval[], gapMm: number): BreakBand[] {
  const merged = mergeBreakIntervals(intervals);
  const gap = Math.max(0, gapMm);
  const bands: BreakBand[] = [];
  let rawCursor = -1e15;
  let cumShift = 0;
  for (const iv of merged) {
    const effGap = Math.min(gap, iv.endMm - iv.startMm);
    bands.push({ rawStart: rawCursor, rawEnd: iv.startMm, shift: cumShift });
    cumShift += (iv.endMm - iv.startMm) - effGap;
    rawCursor = iv.endMm;
  }
  bands.push({ rawStart: rawCursor, rawEnd: 1e15, shift: cumShift });
  return bands;
}

function applyBreakToSegments2D(
  segs: Array<[number, number, number, number, number, number, number, number]>,
  axis: "x" | "y",
  intervals: readonly BreakInterval[],
  gapMm: number
): Array<[number, number, number, number, number, number, number, number]> {
  const bands = buildBreakBands(intervals, gapMm);
  const out: Array<[number, number, number, number, number, number, number, number]> = [];
  const idx = axis === "x" ? 0 : 1;
  for (const s of segs) {
    const a0 = s[idx];
    const a1 = s[idx + 2];
    const da = a1 - a0;
    for (const band of bands) {
      if (Math.abs(da) < 1e-12) {
        if (a0 >= band.rawStart - 1e-6 && a0 <= band.rawEnd + 1e-6) {
          const ns: [number, number, number, number, number, number, number, number] = [...s];
          ns[idx] -= band.shift;
          ns[idx + 2] -= band.shift;
          out.push(ns);
        }
        continue;
      }
      let ta = (band.rawStart - a0) / da;
      let tb = (band.rawEnd - a0) / da;
      if (ta > tb) {
        const tmp = ta;
        ta = tb;
        tb = tmp;
      }
      const t0 = Math.max(0, ta);
      const t1 = Math.min(1, tb);
      if (t1 <= t0 + 1e-9) continue;
      const nx0 = s[0] + t0 * (s[2] - s[0]) - (axis === "x" ? band.shift : 0);
      const ny0 = s[1] + t0 * (s[3] - s[1]) - (axis === "y" ? band.shift : 0);
      const nx1 = s[0] + t1 * (s[2] - s[0]) - (axis === "x" ? band.shift : 0);
      const ny1 = s[1] + t1 * (s[3] - s[1]) - (axis === "y" ? band.shift : 0);
      out.push([nx0, ny0, nx1, ny1, s[4], s[5], s[6], s[7]]);
    }
  }
  return out;
}

function applyBreakToTriangles2D(
  tris: DemoRawTri[],
  axis: "x" | "y",
  intervals: readonly BreakInterval[],
  gapMm: number
): DemoRawTri[] {
  const bands = buildBreakBands(intervals, gapMm);
  const out: DemoRawTri[] = [];
  for (const t of tris) {
    for (const band of bands) {
      const planes: Array<[number, number, number]> =
        axis === "x"
          ? [
              [1, 0, band.rawStart],
              [-1, 0, -band.rawEnd],
            ]
          : [
              [0, 1, band.rawStart],
              [0, -1, -band.rawEnd],
            ];
      const clipped = clipTriToHalfPlanes2D(t, planes);
      for (const ct of clipped) {
        const sx = axis === "x" ? band.shift : 0;
        const sy = axis === "y" ? band.shift : 0;
        out.push({
          ...ct,
          p0: [ct.p0[0] - sx, ct.p0[1] - sy, ct.p0[2]],
          p1: [ct.p1[0] - sx, ct.p1[1] - sy, ct.p1[2]],
          p2: [ct.p2[0] - sx, ct.p2[1] - sy, ct.p2[2]],
        });
      }
    }
  }
  return out;
}

interface DemoProjectionOptions {
  section?: {
    kind: DrawingView["kind"];
    parentMatrix: readonly number[];
    cuttingPlanePolyline: readonly Point2DMm[];
    depthMm?: number;
    flip?: boolean;
  };
  detail?: {
    centerMm: Point2DMm;
    radiusMm: number;
    boundaryStyle?: "circle" | "rectangle";
  };
  breakView?: {
    axis: "x" | "y";
    intervals: readonly BreakInterval[];
    gapMm: number;
  };
}

export function computeDemoSectionCutLoops(
  view: DrawingView,
  parentView?: DrawingView
): CutSectionLoop[] {
  if (!view.kind.startsWith("section") || !view.cuttingPlanePolyline || view.cuttingPlanePolyline.length < 2) {
    return [];
  }
  const parentMat =
    parentView?.viewMatrix && parentView.viewMatrix.length === 16
      ? parentView.viewMatrix
      : getViewPresetMatrix(parentView?.orientation ?? "top");
  const { planes, basis, totalLen } = buildDemoSectionPlanes(
    parentMat,
    view.cuttingPlanePolyline,
    Boolean(view.sectionFlip)
  );
  if (planes.length === 0) return [];
  const xSign = view.sectionFlip ? -1 : 1;
  const isMulti = planes.length > 1;
  const isHalf = view.kind === "section_half";
  const halfSplitU = 0.5 * totalLen;
  const boxes = buildDemoFacilityBoxes();
  const loops: CutSectionLoop[] = [];
  for (const b of boxes) {
    if (b.skipShade) continue;
    for (const pl of planes) {
      const uLo = isHalf ? halfSplitU - pl.uOffset : isMulti ? 0 : -1e12;
      const uHi = isMulti ? pl.length : 1e12;
      const poly = intersectBoxWithPlane(b, pl, basis, xSign, uLo, uHi);
      if (poly && poly.length >= 3) {
        loops.push({
          nodeId: b.entityId,
          rgba: b.rgba,
          points: poly.map((p) => [p.x, p.y] as [number, number]),
        });
      }
    }
  }
  return loops;
}

function projectDemo3DToSnapshot(
  viewId: number,
  viewMatrix: readonly number[],
  options?: DemoProjectionOptions
): Omit<GeometryStoreSnapshot, "revision"> {
  const boxes = buildDemoFacilityBoxes();
  const m = viewMatrix;
  const xform = (x: number, y: number, z: number): Vec3 => [
    m[0] * x + m[1] * y + m[2] * z + m[3],
    m[4] * x + m[5] * y + m[6] * z + m[7],
    m[8] * x + m[9] * y + m[10] * z + m[11],
  ];

  let segs: Array<[number, number, number, number, number, number, number, number]> = [];
  let rawTris: DemoRawTri[] = [];
  const rawEdges: DemoRawEdge[] = [];

  // Soft 3-point matte CAD studio lighting matching Autodesk Inventor
  const k1x = 0.35, k1y = 0.45, k1z = 0.82;
  const k1Len = Math.hypot(k1x, k1y, k1z);
  const nk1x = k1x / k1Len, nk1y = k1y / k1Len, nk1z = k1z / k1Len;
  const k2x = -0.4, k2y = -0.2, k2z = 0.9;
  const k2Len = Math.hypot(k2x, k2y, k2z);
  const nk2x = k2x / k2Len, nk2y = k2y / k2Len, nk2z = k2z / k2Len;

  const occQuads: Array<{
    entityId: number;
    minX: number; maxX: number; minY: number; maxY: number;
    minZ: number; maxZ: number;
    pts: Vec3[];
  }> = [];

  const shadeFace = (b: DemoBox, poly: Vec3[]) => {
    if (poly.length < 3) return;
    const p0 = poly[0], p1 = poly[1], p2 = poly[2];
    const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
    const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const area2 = Math.abs((p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1]));
    if (area2 < 1e-1) return;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    const keyNdl = Math.abs((nx * nk1x + ny * nk1y + nz * nk1z) / nLen);
    const fillNdl = Math.abs((nx * nk2x + ny * nk2y + nz * nk2z) / nLen);
    const diffuse = Math.min(1, Math.max(0.62, 0.62 + 0.30 * keyNdl + 0.08 * fillNdl));
    const br = b.rgba & 0xff;
    const bg = (b.rgba >> 8) & 0xff;
    const bb = (b.rgba >> 16) & 0xff;
    const ba = (b.rgba >>> 24) & 0xff;
    const r = Math.min(255, Math.max(0, Math.round(br * diffuse)));
    const g = Math.min(255, Math.max(0, Math.round(bg * diffuse)));
    const bl = Math.min(255, Math.max(0, Math.round(bb * diffuse)));
    const litRgba = (r | (g << 8) | (bl << 16) | ((ba || 255) << 24)) >>> 0;
    for (let i = 1; i + 1 < poly.length; i++) {
      const tp1 = poly[i];
      const tp2 = poly[i + 1];
      rawTris.push({
        p0, p1: tp1, p2: tp2,
        zAvg: (p0[2] + tp1[2] + tp2[2]) / 3,
        rgba: litRgba,
        entityId: b.entityId,
        layerId: b.layerId,
      });
    }
    occQuads.push({
      entityId: b.entityId,
      minX: Math.min(...poly.map((p) => p[0])),
      maxX: Math.max(...poly.map((p) => p[0])),
      minY: Math.min(...poly.map((p) => p[1])),
      maxY: Math.max(...poly.map((p) => p[1])),
      minZ: Math.min(...poly.map((p) => p[2])),
      maxZ: Math.max(...poly.map((p) => p[2])),
      pts: poly,
    });
  };

  const secOpt = options?.section;
  const secData =
    secOpt && secOpt.cuttingPlanePolyline.length >= 2
      ? buildDemoSectionPlanes(secOpt.parentMatrix, secOpt.cuttingPlanePolyline, Boolean(secOpt.flip))
      : null;

  if (secData && secData.planes.length > 0 && secOpt) {
    const xSign = secOpt.flip ? -1 : 1;
    const hasDepth = Boolean(secOpt.depthMm && secOpt.depthMm > 1e-6);
    const depthMm = secOpt.depthMm ?? 0;
    const isMulti = secData.planes.length > 1;
    const isHalf = secOpt.kind === "section_half";
    const halfSplitU = 0.5 * secData.totalLen;

    for (const b of boxes) {
      const wc: Vec3[] = [
        [b.x0, b.y0, b.z0], [b.x1, b.y0, b.z0], [b.x0, b.y1, b.z0], [b.x1, b.y1, b.z0],
        [b.x0, b.y0, b.z1], [b.x1, b.y0, b.z1], [b.x0, b.y1, b.z1], [b.x1, b.y1, b.z1],
      ];
      for (const pl of secData.planes) {
        const pushEdge3 = (a: Vec3, c: Vec3) => {
          const pa = projectDemoSectionPoint(a, pl, secData.basis, xSign);
          const pc = projectDemoSectionPoint(c, pl, secData.basis, xSign);
          if (Math.hypot(pc[0] - pa[0], pc[1] - pa[1]) < 1e-2) return;
          rawEdges.push({
            x0: pa[0], y0: pa[1], z0: pa[2],
            x1: pc[0], y1: pc[1], z1: pc[2],
            rgba: b.rgba, layerId: b.layerId, entityId: b.entityId, lwIndex: b.lwIndex,
            hidden: Boolean(b.hidden), skipOcc: Boolean(b.skipShade),
          });
        };
        const clipU3 = (a: Vec3, c: Vec3, uLo: number, uHi: number): [Vec3, Vec3] | null =>
          clipSeg3DHalfSpace(a, c, pl.origin, pl.tangentU, uLo, true, uHi);

        for (const [i0, i1] of BOX_EDGES) {
          const a = wc[i0];
          const c = wc[i1];
          if (isHalf) {
            const un = clipU3(a, c, isMulti ? 0 : -1e12, halfSplitU - pl.uOffset);
            if (un) pushEdge3(un[0], un[1]);
            const cut = clipSeg3DHalfSpace(a, c, pl.origin, pl.normal, 0, hasDepth, depthMm);
            if (cut) {
              const cu = clipU3(cut[0], cut[1], halfSplitU - pl.uOffset, isMulti ? pl.length : 1e12);
              if (cu) pushEdge3(cu[0], cu[1]);
            }
          } else {
            const cut = clipSeg3DHalfSpace(a, c, pl.origin, pl.normal, 0, hasDepth, depthMm);
            if (!cut) continue;
            const fin = isMulti ? clipU3(cut[0], cut[1], 0, pl.length) : cut;
            if (fin) pushEdge3(fin[0], fin[1]);
          }
        }

        if (!b.skipShade) {
          const cutPoly = intersectBoxWithPlane(
            b,
            pl,
            secData.basis,
            xSign,
            isHalf ? halfSplitU - pl.uOffset : isMulti ? 0 : -1e12,
            isMulti ? pl.length : 1e12
          );
          if (cutPoly && cutPoly.length >= 3) {
            for (let i = 0; i < cutPoly.length; i++) {
              const p0 = cutPoly[i];
              const p1 = cutPoly[(i + 1) % cutPoly.length];
              rawEdges.push({
                x0: p0.x, y0: p0.y, z0: 0,
                x1: p1.x, y1: p1.y, z1: 0,
                rgba: b.rgba, layerId: b.layerId, entityId: b.entityId, lwIndex: 5,
                hidden: false, skipOcc: true, sectionCut: true,
              });
            }
          }

          for (const [i0, i1, i2, i3] of BOX_FACES) {
            const face = [wc[i0], wc[i1], wc[i2], wc[i3]];
            const emitFace = (poly3: Vec3[]) => {
              if (poly3.length < 3) return;
              shadeFace(
                b,
                poly3.map((p) => projectDemoSectionPoint(p, pl, secData.basis, xSign))
              );
            };
            if (isHalf) {
              emitFace(clipPoly3DAlongU(face, pl, isMulti ? 0 : -1e12, halfSplitU - pl.uOffset));
              let cutF = clipPoly3DHalfPlane(face, pl.origin, pl.normal, 0);
              if (hasDepth && cutF.length >= 3) {
                cutF = clipPoly3DHalfPlane(cutF, pl.origin, scale3(pl.normal, -1), -depthMm);
              }
              emitFace(clipPoly3DAlongU(cutF, pl, halfSplitU - pl.uOffset, isMulti ? pl.length : 1e12));
            } else {
              let cutF = clipPoly3DHalfPlane(face, pl.origin, pl.normal, 0);
              if (hasDepth && cutF.length >= 3) {
                cutF = clipPoly3DHalfPlane(cutF, pl.origin, scale3(pl.normal, -1), -depthMm);
              }
              if (isMulti && cutF.length >= 3) {
                cutF = clipPoly3DAlongU(cutF, pl, 0, pl.length);
              }
              emitFace(cutF);
            }
          }
        }
      }
    }
  } else {
    for (const b of boxes) {
      const corners: Vec3[] = [
        xform(b.x0, b.y0, b.z0),
        xform(b.x1, b.y0, b.z0),
        xform(b.x0, b.y1, b.z0),
        xform(b.x1, b.y1, b.z0),
        xform(b.x0, b.y0, b.z1),
        xform(b.x1, b.y0, b.z1),
        xform(b.x0, b.y1, b.z1),
        xform(b.x1, b.y1, b.z1),
      ];
      for (const [i0, i1] of BOX_EDGES) {
        const a = corners[i0];
        const c = corners[i1];
        if (Math.hypot(c[0] - a[0], c[1] - a[1]) < 1e-2) continue;
        rawEdges.push({
          x0: a[0], y0: a[1], z0: a[2],
          x1: c[0], y1: c[1], z1: c[2],
          rgba: b.rgba, layerId: b.layerId, entityId: b.entityId, lwIndex: b.lwIndex,
          hidden: Boolean(b.hidden), skipOcc: Boolean(b.skipShade),
        });
      }
      if (!b.skipShade) {
        for (const [i0, i1, i2, i3] of BOX_FACES) {
          shadeFace(b, [corners[i0], corners[i1], corners[i2], corners[i3]]);
        }
      }
    }
  }

  // Fast midpoint occlusion classification so browser demo matches C++ Z-buffer HLR
  const pointInPoly2D = (px: number, py: number, pts: Vec3[]): boolean => {
    let pos = 0, neg = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const cross = (b[0] - a[0]) * (py - a[1]) - (b[1] - a[1]) * (px - a[0]);
      if (cross > 1e-2) pos++;
      else if (cross < -1e-2) neg++;
      if (pos > 0 && neg > 0) return false;
    }
    return true;
  };
  const polyZAt = (px: number, py: number, pts: Vec3[]): number => {
    const p0 = pts[0], p1 = pts[1], p2 = pts[2];
    const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
    const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    if (Math.abs(nz) < 1e-5) return Math.max(p0[2], p1[2], p2[2]);
    return p0[2] - (nx * (px - p0[0]) + ny * (py - p0[1])) / nz;
  };

  for (const e of rawEdges) {
    let isHidden = e.hidden;
    if (!isHidden && !e.skipOcc && !e.sectionCut) {
      const mx = 0.5 * (e.x0 + e.x1);
      const my = 0.5 * (e.y0 + e.y1);
      const mz = 0.5 * (e.z0 + e.z1);
      for (const q of occQuads) {
        if (q.maxZ <= mz + 1.5) continue;
        if (mx < q.minX + 0.5 || mx > q.maxX - 0.5 || my < q.minY + 0.5 || my > q.maxY - 0.5) continue;
        if (!pointInPoly2D(mx, my, q.pts)) continue;
        const qz = polyZAt(mx, my, q.pts);
        const bias = q.entityId === e.entityId ? 2.5 : 1.0;
        if (qz > mz + bias) {
          isHidden = true;
          break;
        }
      }
    }
    const flags =
      (e.lwIndex << STYLE_LINEWEIGHT_SHIFT) |
      (isHidden ? STYLE_FLAG_HIDDEN : 0) |
      (e.sectionCut ? STYLE_FLAG_SECTION_CUT : 0);
    segs.push([e.x0, e.y0, e.x1, e.y1, e.rgba, e.layerId, e.entityId, flags]);
  }

  // Break compression runs BEFORE detail circle clip when both are active (detail center is picked in compressed coords)
  if (options?.breakView && options.breakView.intervals.length > 0) {
    segs = applyBreakToSegments2D(segs, options.breakView.axis, options.breakView.intervals, options.breakView.gapMm);
    rawTris = applyBreakToTriangles2D(rawTris, options.breakView.axis, options.breakView.intervals, options.breakView.gapMm);
  }

  if (options?.detail) {
    const { centerMm, radiusMm, boundaryStyle } = options.detail;
    const r = Math.max(1, radiusMm);
    const clippedSegs: typeof segs = [];
    for (const s of segs) {
      const res =
        boundaryStyle === "rectangle"
          ? clipSegmentToRect2D(s[0], s[1], s[2], s[3], centerMm.x - r, centerMm.y - r, centerMm.x + r, centerMm.y + r)
          : clipSegmentToCircle2D(s[0], s[1], s[2], s[3], centerMm.x, centerMm.y, r);
      if (res) {
        clippedSegs.push([res[0], res[1], res[2], res[3], s[4], s[5], s[6], s[7]]);
      }
    }
    segs = clippedSegs;
    const clipPlanes = buildDetailClipPlanes(centerMm.x, centerMm.y, r, boundaryStyle);
    const clippedTris: DemoRawTri[] = [];
    for (const t of rawTris) {
      clippedTris.push(...clipTriToHalfPlanes2D(t, clipPlanes));
    }
    rawTris = clippedTris;
  }

  // Draw order: hidden first, visible on top, section cuts topmost
  segs.sort((a, b) => {
    const ah = (a[7] & STYLE_FLAG_HIDDEN) ? 0 : (a[7] & STYLE_FLAG_SECTION_CUT) ? 2 : 1;
    const bh = (b[7] & STYLE_FLAG_HIDDEN) ? 0 : (b[7] & STYLE_FLAG_SECTION_CUT) ? 2 : 1;
    return ah - bh;
  });
  rawTris.sort((a, b) => a.zAvg - b.zAvg);

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  for (const s of segs) {
    minX = Math.min(minX, s[0], s[2]);
    minY = Math.min(minY, s[1], s[3]);
    maxX = Math.max(maxX, s[0], s[2]);
    maxY = Math.max(maxY, s[1], s[3]);
  }
  for (const t of rawTris) {
    minZ = Math.min(minZ, t.p0[2], t.p1[2], t.p2[2]);
    maxZ = Math.max(maxZ, t.p0[2], t.p1[2], t.p2[2]);
  }

  const n = segs.length;
  const coordsMm = new Float64Array(n * 4);
  const rgba = new Uint32Array(n);
  const layerIds = new Uint32Array(n);
  const entityIds = new Uint32Array(n);
  const styleFlags = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const [x0, y0, x1, y1, col, lid, eid, fl] = segs[i];
    coordsMm[i * 4 + 0] = x0;
    coordsMm[i * 4 + 1] = y0;
    coordsMm[i * 4 + 2] = x1;
    coordsMm[i * 4 + 3] = y1;
    rgba[i] = col >>> 0;
    layerIds[i] = lid;
    entityIds[i] = eid;
    styleFlags[i] = fl;
  }

  if (!Number.isFinite(minX)) {
    minX = 0; minY = 0; maxX = 48000; maxY = 24000;
  }
  if (!Number.isFinite(minZ)) {
    minZ = 0; maxZ = 9000;
  }
  const ox = 0.5 * (minX + maxX);
  const oy = 0.5 * (minY + maxY);
  const zSpan = Math.max(maxZ - minZ, 1e-3);
  const normZ = (z: number) => Math.max(0, Math.min(1, (maxZ - z) / zSpan));

  const nt = rawTris.length;
  const triCoords = new Float32Array(nt * 6);
  const triZ = new Float32Array(nt * 3);
  const triRgba = new Uint32Array(nt);
  const triEnt = new Uint32Array(nt);
  const triLay = new Uint32Array(nt);
  for (let i = 0; i < nt; i++) {
    const t = rawTris[i];
    triCoords[i * 6 + 0] = t.p0[0] - ox;
    triCoords[i * 6 + 1] = t.p0[1] - oy;
    triCoords[i * 6 + 2] = t.p1[0] - ox;
    triCoords[i * 6 + 3] = t.p1[1] - oy;
    triCoords[i * 6 + 4] = t.p2[0] - ox;
    triCoords[i * 6 + 5] = t.p2[1] - oy;
    triZ[i * 3 + 0] = normZ(t.p0[2]);
    triZ[i * 3 + 1] = normZ(t.p1[2]);
    triZ[i * 3 + 2] = normZ(t.p2[2]);
    triRgba[i] = t.rgba;
    triEnt[i] = t.entityId;
    triLay[i] = t.layerId;
  }

  const shadedMesh: ShadedMesh2D = {
    viewId,
    triangleCount: nt,
    originXMm: ox,
    originYMm: oy,
    coordsRelF32: triCoords,
    zRelF32: triZ,
    rgba: triRgba,
    entityIds: triEnt,
    layerIds: triLay,
  };

  return {
    viewId,
    segmentCount: n,
    originXMm: ox,
    originYMm: oy,
    bbox2d: [minX, minY, maxX, maxY],
    coordsMm,
    rgba,
    layerIds,
    entityIds,
    styleFlags,
    shadedMesh,
  };
}

// Off-React typed-array storage for 1,000,000+ projected 2D segments + shaded faces in f64 mm across multiple views.
class GeometryStore {
  private readonly views = new Map<number, GeometryStoreSnapshot>();
  private activeViewId = 1;
  private revisionSeq = 0;
  private readonly emptySnapshot: GeometryStoreSnapshot = createEmptySnapshot(0);

  private listeners = new Set<() => void>();

  setViewSnapshot(
    viewId: number,
    snapshot: Omit<GeometryStoreSnapshot, "revision"> & { revision?: number }
  ): GeometryStoreSnapshot {
    const rev = ++this.revisionSeq;
    const stored: GeometryStoreSnapshot = {
      ...snapshot,
      viewId,
      revision: rev,
      linesRevision: rev,
      shadeRevision: rev,
    };
    this.views.set(viewId, stored);
    this.notify();
    return stored;
  }

  setViewShadedMesh(viewId: number, mesh: ShadedMesh2D | null): void {
    const cur = this.views.get(viewId);
    if (!cur) return;
    const rev = ++this.revisionSeq;
    this.views.set(viewId, {
      ...cur,
      shadedMesh: mesh,
      revision: rev,
      linesRevision: cur.linesRevision ?? cur.revision,
      shadeRevision: rev,
    });
    this.notify();
  }

  getViewSnapshot(viewId: number): GeometryStoreSnapshot | undefined {
    return this.views.get(viewId);
  }

  getAllViewSnapshots(): Map<number, GeometryStoreSnapshot> {
    return new Map(this.views);
  }

  deleteViewSnapshot(viewId: number): void {
    deleteSpatialIndexForView(viewId);
    if (this.views.delete(viewId)) {
      this.notify();
    }
  }

  setActiveViewId(viewId: number): void {
    if (this.activeViewId !== viewId) {
      this.activeViewId = viewId;
      this.notify();
    }
  }

  getActiveViewId(): number {
    return this.activeViewId;
  }

  loadFromEd2dBuffer(buffer: ArrayBuffer, viewId?: number): GeometryStoreSnapshot {
    const decoded: DecodedProjection2D = decodeProjection2DBuffer(buffer);
    const targetViewId =
      viewId !== undefined ? viewId : decoded.viewId > 0 ? decoded.viewId : this.activeViewId;
    if (viewId === undefined) {
      this.activeViewId = targetViewId;
    }
    const rev = ++this.revisionSeq;
    const snapshot: GeometryStoreSnapshot = {
      viewId: targetViewId,
      segmentCount: decoded.segmentCount,
      originXMm: decoded.originXMm,
      originYMm: decoded.originYMm,
      bbox2d: decoded.bbox2d,
      coordsMm: decoded.coordsMm,
      rgba: decoded.rgba,
      layerIds: decoded.layerIds,
      entityIds: decoded.entityIds,
      styleFlags: decoded.styleFlags,
      shadedMesh: null,
      revision: rev,
      linesRevision: rev,
      shadeRevision: rev,
    };
    this.views.set(targetViewId, snapshot);
    this.notify();
    return snapshot;
  }

  clearAllViews(): void {
    this.views.clear();
    clearSpatialIndexCache();
    this.activeViewId = 1;
    this.revisionSeq++;
    this.notify();
  }

  loadDemoProjectionForOrientation(
    viewId: number,
    orientation: StandardViewOrientation = "top",
    viewMatrix?: readonly number[]
  ): GeometryStoreSnapshot {
    const mat = viewMatrix && viewMatrix.length === 16 ? viewMatrix : getViewPresetMatrix(orientation);
    const snap = projectDemo3DToSnapshot(viewId, mat);
    return this.setViewSnapshot(viewId, snap);
  }

  loadDemoProjectionForView(
    view: DrawingView,
    parentView?: DrawingView,
    allViews?: readonly DrawingView[]
  ): GeometryStoreSnapshot {
    const viewList = allViews ?? (parentView ? [parentView, view] : [view]);
    const eff = resolveEffectiveProjectionParams(view, viewList);
    const fallbackParentMat =
      parentView?.viewMatrix && parentView.viewMatrix.length === 16
        ? parentView.viewMatrix
        : getViewPresetMatrix(parentView?.orientation ?? "top");
    const sectionParentMat =
      eff.sectionParentMatrix && eff.sectionParentMatrix.length === 16
        ? eff.sectionParentMatrix
        : fallbackParentMat;
    const isSection =
      Boolean(eff.sectionKind && eff.sectionKind.startsWith("section")) &&
      Boolean(eff.cuttingPlanePolyline && eff.cuttingPlanePolyline.length >= 2);
    const viewMat =
      view.viewMatrix && view.viewMatrix.length === 16
        ? view.viewMatrix
        : isSection && eff.cuttingPlanePolyline
        ? buildSectionViewMatrix(sectionParentMat, eff.cuttingPlanePolyline, Boolean(eff.sectionFlip))
        : getViewPresetMatrix(view.orientation ?? "top");

    const options: DemoProjectionOptions = {};
    if (isSection && eff.sectionKind && eff.cuttingPlanePolyline) {
      options.section = {
        kind: eff.sectionKind,
        parentMatrix: sectionParentMat,
        cuttingPlanePolyline: eff.cuttingPlanePolyline,
        depthMm: eff.sectionDepthMm,
        flip: eff.sectionFlip,
      };
    }
    if (view.kind === "detail" && view.detailCenterMm && view.detailRadiusMm && view.detailRadiusMm > 0) {
      options.detail = {
        centerMm: view.detailCenterMm,
        radiusMm: view.detailRadiusMm,
        boundaryStyle: view.detailBoundaryStyle,
      };
    }
    if (eff.breakAxis && eff.breakIntervals && eff.breakIntervals.length > 0) {
      options.breakView = {
        axis: eff.breakAxis,
        intervals: eff.breakIntervals,
        gapMm: eff.breakGapMm ?? 5,
      };
    }
    const snap = projectDemo3DToSnapshot(view.id, viewMat, options);
    return this.setViewSnapshot(view.id, snap);
  }

  loadDemoFacilityFloorplan(viewId?: number): GeometryStoreSnapshot {
    const targetViewId = viewId ?? this.activeViewId;
    const snap = projectDemo3DToSnapshot(targetViewId, getViewPresetMatrix("top"));
    return this.setViewSnapshot(targetViewId, snap);
  }

  getSnapshot(): GeometryStoreSnapshot {
    return this.views.get(this.activeViewId) ?? this.emptySnapshot;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  clearForTests(): void {
    this.views.clear();
    clearSpatialIndexCache();
    this.activeViewId = 1;
    this.notify();
  }

  private notify(): void {
    for (const fn of this.listeners) fn();
  }
}

export const geometryStore = new GeometryStore();
