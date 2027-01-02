import type { Point2DMm, SketchEntity } from "@/types/cad";
import type {
  ICadTool,
  KeyEventInfo,
  PointerEventMm,
  ToolContext,
  ToolOverlaySegment,
} from "@/types/tools";

let modSeq = 1;
function makeModId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${(modSeq++).toString(36)}`;
}

export function translateSketchEntity(
  entity: SketchEntity,
  dx: number,
  dy: number,
  newId?: string
): SketchEntity {
  const id = newId ?? entity.id;
  switch (entity.kind) {
    case "line":
    case "rectangle":
      return {
        ...entity,
        id,
        p0: { x: entity.p0.x + dx, y: entity.p0.y + dy },
        p1: { x: entity.p1.x + dx, y: entity.p1.y + dy },
      };
    case "polyline":
      return {
        ...entity,
        id,
        points: entity.points.map((p) => ({ x: p.x + dx, y: p.y + dy })),
      };
    case "circle":
    case "arc":
      return {
        ...entity,
        id,
        center: { x: entity.center.x + dx, y: entity.center.y + dy },
      };
    case "spline":
      return {
        ...entity,
        id,
        controlPoints: entity.controlPoints.map((p) => ({ x: p.x + dx, y: p.y + dy })),
      };
  }
}

export function mirrorPointAcrossLine(p: Point2DMm, a: Point2DMm, b: Point2DMm): Point2DMm {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return { x: p.x, y: p.y };
  const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  const px = a.x + t * dx;
  const py = a.y + t * dy;
  return { x: 2 * px - p.x, y: 2 * py - p.y };
}

export function mirrorSketchEntity(
  entity: SketchEntity,
  axisA: Point2DMm,
  axisB: Point2DMm,
  newId = makeModId(`${entity.kind}-mir`)
): SketchEntity {
  switch (entity.kind) {
    case "line":
    case "rectangle":
      return {
        ...entity,
        id: newId,
        p0: mirrorPointAcrossLine(entity.p0, axisA, axisB),
        p1: mirrorPointAcrossLine(entity.p1, axisA, axisB),
      };
    case "polyline":
      return {
        ...entity,
        id: newId,
        points: entity.points.map((p) => mirrorPointAcrossLine(p, axisA, axisB)),
      };
    case "circle":
      return {
        ...entity,
        id: newId,
        center: mirrorPointAcrossLine(entity.center, axisA, axisB),
      };
    case "arc": {
      const ePt = {
        x: entity.center.x + entity.radiusMm * Math.cos(entity.endAngleRad),
        y: entity.center.y + entity.radiusMm * Math.sin(entity.endAngleRad),
      };
      const mc = mirrorPointAcrossLine(entity.center, axisA, axisB);
      const me = mirrorPointAcrossLine(ePt, axisA, axisB);
      const nextStart = Math.atan2(me.y - mc.y, me.x - mc.x);
      const origSweep = entity.endAngleRad - entity.startAngleRad;
      return {
        ...entity,
        id: newId,
        center: mc,
        startAngleRad: nextStart,
        endAngleRad: nextStart + origSweep,
      };
    }
    case "spline":
      return {
        ...entity,
        id: newId,
        controlPoints: entity.controlPoints.map((p) => mirrorPointAcrossLine(p, axisA, axisB)),
      };
  }
}

export function offsetSketchEntity(
  entity: SketchEntity,
  distanceMm: number,
  sideHintPt?: Point2DMm,
  newId = makeModId(`${entity.kind}-off`)
): SketchEntity | null {
  const d = distanceMm;
  if (!Number.isFinite(d) || Math.abs(d) < 1e-6) return null;

  switch (entity.kind) {
    case "line": {
      const dx = entity.p1.x - entity.p0.x;
      const dy = entity.p1.y - entity.p0.y;
      const len = Math.hypot(dx, dy);
      if (len < 1e-6) return null;
      let nx = -dy / len;
      let ny = dx / len;
      if (sideHintPt) {
        const cross = (sideHintPt.x - entity.p0.x) * nx + (sideHintPt.y - entity.p0.y) * ny;
        if (cross < 0) {
          nx = -nx;
          ny = -ny;
        }
      }
      const absD = sideHintPt ? Math.abs(d) : d;
      return {
        ...entity,
        id: newId,
        p0: { x: entity.p0.x + nx * absD, y: entity.p0.y + ny * absD },
        p1: { x: entity.p1.x + nx * absD, y: entity.p1.y + ny * absD },
      };
    }
    case "circle": {
      const nextR = entity.radiusMm + (sideHintPt
        ? Math.hypot(sideHintPt.x - entity.center.x, sideHintPt.y - entity.center.y) >= entity.radiusMm
          ? Math.abs(d)
          : -Math.abs(d)
        : d);
      if (nextR <= 1e-4) return null;
      return { ...entity, id: newId, radiusMm: nextR };
    }
    case "arc": {
      const nextR = entity.radiusMm + d;
      if (nextR <= 1e-4) return null;
      return { ...entity, id: newId, radiusMm: nextR };
    }
    case "rectangle": {
      const minX = Math.min(entity.p0.x, entity.p1.x);
      const maxX = Math.max(entity.p0.x, entity.p1.x);
      const minY = Math.min(entity.p0.y, entity.p1.y);
      const maxY = Math.max(entity.p0.y, entity.p1.y);
      const sign = sideHintPt
        ? sideHintPt.x >= minX && sideHintPt.x <= maxX && sideHintPt.y >= minY && sideHintPt.y <= maxY
          ? -1
          : 1
        : 1;
      const off = Math.abs(d) * sign;
      if (maxX - minX + 2 * off <= 1e-4 || maxY - minY + 2 * off <= 1e-4) return null;
      return {
        ...entity,
        id: newId,
        p0: { x: minX - off, y: minY - off },
        p1: { x: maxX + off, y: maxY + off },
      };
    }
    default:
      return translateSketchEntity(entity, d, d, newId);
  }
}

export class MoveSketchTool implements ICadTool {
  readonly id = "modify_move" as const;
  readonly label = "Move";
  readonly shortcut = "Shift+M";
  private basePt: Point2DMm | null = null;
  private current: Point2DMm | null = null;

  onActivate(ctx: ToolContext): void {
    this.basePt = null;
    this.current = null;
    const sel = ctx.getSelectedSketchId?.();
    ctx.setStatusMessage?.(
      sel ? "Move: click base point" : "Move: select a sketch entity first, then click base point"
    );
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    const selId = ctx.getSelectedSketchId?.();
    if (!selId) {
      ctx.setStatusMessage?.("Move: no sketch entity selected");
      return;
    }
    if (!this.basePt) {
      this.basePt = { ...ev.worldMm };
      this.current = { ...ev.worldMm };
      ctx.setStatusMessage?.("Move: click destination point");
      return;
    }
    const entity = ctx.getSketchEntities?.().find((e) => e.id === selId);
    if (entity) {
      const moved = translateSketchEntity(
        entity,
        ev.worldMm.x - this.basePt.x,
        ev.worldMm.y - this.basePt.y
      );
      ctx.updateSketchEntity?.(selId, moved);
    }
    this.basePt = null;
    this.current = null;
    ctx.requestRender?.();
  }

  onPointerMove(ev: PointerEventMm): void {
    if (!this.basePt) return;
    this.current = { ...ev.worldMm };
  }

  onKeyDown(ev: KeyEventInfo): boolean {
    if (ev.key === "Escape" && this.basePt) {
      this.basePt = null;
      this.current = null;
      return true;
    }
    return false;
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    if (!this.basePt || !this.current) return [];
    return [{ p0: this.basePt, p1: this.current, rgba: 0xff22c55e, dashed: true }];
  }
}

export class OffsetSketchTool implements ICadTool {
  readonly id = "modify_offset" as const;
  readonly label = "Offset";
  readonly shortcut = "Shift+F";
  private basePt: Point2DMm | null = null;
  private current: Point2DMm | null = null;

  onActivate(ctx: ToolContext): void {
    this.basePt = null;
    this.current = null;
    ctx.setStatusMessage?.("Offset: select a sketch entity, click distance start then target side");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    const selId = ctx.getSelectedSketchId?.();
    if (!selId) {
      ctx.setStatusMessage?.("Offset: select a sketch entity first");
      return;
    }
    if (!this.basePt) {
      this.basePt = { ...ev.worldMm };
      this.current = { ...ev.worldMm };
      ctx.setStatusMessage?.("Offset: click offset side/distance");
      return;
    }
    const entity = ctx.getSketchEntities?.().find((e) => e.id === selId);
    const dist = Math.hypot(ev.worldMm.x - this.basePt.x, ev.worldMm.y - this.basePt.y);
    if (entity && dist > 1e-3) {
      const next = offsetSketchEntity(entity, dist, ev.worldMm);
      if (next) ctx.addSketchEntity?.(next);
    }
    this.basePt = null;
    this.current = null;
    ctx.requestRender?.();
  }

  onPointerMove(ev: PointerEventMm): void {
    if (!this.basePt) return;
    this.current = { ...ev.worldMm };
  }

  onKeyDown(ev: KeyEventInfo): boolean {
    if (ev.key === "Escape" && this.basePt) {
      this.basePt = null;
      this.current = null;
      return true;
    }
    return false;
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    if (!this.basePt || !this.current) return [];
    return [{ p0: this.basePt, p1: this.current, rgba: 0xfff59e0b, dashed: true }];
  }
}

export class MirrorSketchTool implements ICadTool {
  readonly id = "modify_mirror" as const;
  readonly label = "Mirror";
  readonly shortcut = "Shift+I";
  private axisA: Point2DMm | null = null;
  private current: Point2DMm | null = null;

  onActivate(ctx: ToolContext): void {
    this.axisA = null;
    this.current = null;
    ctx.setStatusMessage?.("Mirror: select a sketch entity, then click 2 points on mirror axis");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    const selId = ctx.getSelectedSketchId?.();
    if (!selId) {
      ctx.setStatusMessage?.("Mirror: select a sketch entity first");
      return;
    }
    if (!this.axisA) {
      this.axisA = { ...ev.worldMm };
      this.current = { ...ev.worldMm };
      ctx.setStatusMessage?.("Mirror: click second point on mirror axis");
      return;
    }
    const entity = ctx.getSketchEntities?.().find((e) => e.id === selId);
    if (entity && Math.hypot(ev.worldMm.x - this.axisA.x, ev.worldMm.y - this.axisA.y) > 1e-3) {
      ctx.addSketchEntity?.(mirrorSketchEntity(entity, this.axisA, ev.worldMm));
    }
    this.axisA = null;
    this.current = null;
    ctx.requestRender?.();
  }

  onPointerMove(ev: PointerEventMm): void {
    if (!this.axisA) return;
    this.current = { ...ev.worldMm };
  }

  onKeyDown(ev: KeyEventInfo): boolean {
    if (ev.key === "Escape" && this.axisA) {
      this.axisA = null;
      this.current = null;
      return true;
    }
    return false;
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    if (!this.axisA || !this.current) return [];
    return [{ p0: this.axisA, p1: this.current, rgba: 0xffa855f7, dashed: true }];
  }
}

function rotatePoint(p: Point2DMm, origin: Point2DMm, rad: number): Point2DMm {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const dx = p.x - origin.x;
  const dy = p.y - origin.y;
  return { x: origin.x + dx * c - dy * s, y: origin.y + dx * s + dy * c };
}

export function rotateSketchEntity(
  entity: SketchEntity,
  origin: Point2DMm,
  angleRad: number,
  newId?: string
): SketchEntity {
  const id = newId ?? entity.id;
  switch (entity.kind) {
    case "line":
    case "rectangle":
      return {
        ...entity,
        id,
        p0: rotatePoint(entity.p0, origin, angleRad),
        p1: rotatePoint(entity.p1, origin, angleRad),
      };
    case "polyline":
      return {
        ...entity,
        id,
        points: entity.points.map((p) => rotatePoint(p, origin, angleRad)),
      };
    case "circle":
      return { ...entity, id, center: rotatePoint(entity.center, origin, angleRad) };
    case "arc":
      return {
        ...entity,
        id,
        center: rotatePoint(entity.center, origin, angleRad),
        startAngleRad: entity.startAngleRad + angleRad,
        endAngleRad: entity.endAngleRad + angleRad,
      };
    case "spline":
      return {
        ...entity,
        id,
        controlPoints: entity.controlPoints.map((p) => rotatePoint(p, origin, angleRad)),
      };
  }
}

export function trimSketchEntity(
  entity: SketchEntity,
  cutPoint: Point2DMm
): SketchEntity | null {
  if (entity.kind !== "line") return null;
  const d0 = Math.hypot(cutPoint.x - entity.p0.x, cutPoint.y - entity.p0.y);
  const d1 = Math.hypot(cutPoint.x - entity.p1.x, cutPoint.y - entity.p1.y);
  const dx = entity.p1.x - entity.p0.x;
  const dy = entity.p1.y - entity.p0.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return null;
  const t = Math.max(0.05, Math.min(0.95, ((cutPoint.x - entity.p0.x) * dx + (cutPoint.y - entity.p0.y) * dy) / lenSq));
  const proj = { x: entity.p0.x + t * dx, y: entity.p0.y + t * dy };
  return d0 <= d1 ? { ...entity, p0: proj } : { ...entity, p1: proj };
}

export function filletTwoLines(
  a: Extract<SketchEntity, { kind: "line" }>,
  b: Extract<SketchEntity, { kind: "line" }>,
  radiusMm: number
): {
  a: Extract<SketchEntity, { kind: "line" }>;
  b: Extract<SketchEntity, { kind: "line" }>;
  arc: Extract<SketchEntity, { kind: "arc" }>;
} | null {
  const r = Math.max(0.5, radiusMm);
  const dax = a.p1.x - a.p0.x, day = a.p1.y - a.p0.y;
  const dbx = b.p1.x - b.p0.x, dby = b.p1.y - b.p0.y;
  const denom = dax * dby - day * dbx;
  if (Math.abs(denom) < 1e-6) return null;
  const t = ((b.p0.x - a.p0.x) * dby - (b.p0.y - a.p0.y) * dbx) / denom;
  const corner = { x: a.p0.x + t * dax, y: a.p0.y + t * day };
  const la = Math.hypot(dax, day);
  const lb = Math.hypot(dbx, dby);
  if (la < 1e-4 || lb < 1e-4) return null;
  const ua = { x: (corner.x - a.p0.x) > 0 ? -dax / la : dax / la, y: (corner.y - a.p0.y) > 0 ? -day / la : day / la };
  const distA0 = Math.hypot(a.p0.x - corner.x, a.p0.y - corner.y);
  const distA1 = Math.hypot(a.p1.x - corner.x, a.p1.y - corner.y);
  const dirA = distA0 > distA1 ? { x: (a.p0.x - corner.x) / distA0, y: (a.p0.y - corner.y) / distA0 } : { x: (a.p1.x - corner.x) / distA1, y: (a.p1.y - corner.y) / distA1 };
  const distB0 = Math.hypot(b.p0.x - corner.x, b.p0.y - corner.y);
  const distB1 = Math.hypot(b.p1.x - corner.x, b.p1.y - corner.y);
  const dirB = distB0 > distB1 ? { x: (b.p0.x - corner.x) / distB0, y: (b.p0.y - corner.y) / distB0 } : { x: (b.p1.x - corner.x) / distB1, y: (b.p1.y - corner.y) / distB1 };
  void ua;
  const cosAng = Math.max(-0.99, Math.min(0.99, dirA.x * dirB.x + dirA.y * dirB.y));
  const halfAng = Math.acos(cosAng) * 0.5;
  if (halfAng < 0.05) return null;
  const tangentDist = Math.min(r / Math.tan(halfAng), Math.max(distA0, distA1) * 0.45, Math.max(distB0, distB1) * 0.45);
  const effR = tangentDist * Math.tan(halfAng);
  const ta = { x: corner.x + dirA.x * tangentDist, y: corner.y + dirA.y * tangentDist };
  const tb = { x: corner.x + dirB.x * tangentDist, y: corner.y + dirB.y * tangentDist };
  const bx = dirA.x + dirB.x, by = dirA.y + dirB.y;
  const bLen = Math.hypot(bx, by);
  if (bLen < 1e-6) return null;
  const cDist = effR / Math.sin(halfAng);
  const center = { x: corner.x + (bx / bLen) * cDist, y: corner.y + (by / bLen) * cDist };
  const nextA = distA0 > distA1 ? { ...a, p1: ta } : { ...a, p0: ta };
  const nextB = distB0 > distB1 ? { ...b, p1: tb } : { ...b, p0: tb };
  const startAngleRad = Math.atan2(ta.y - center.y, ta.x - center.x);
  let endAngleRad = Math.atan2(tb.y - center.y, tb.x - center.x);
  const delta = endAngleRad - startAngleRad;
  if (delta > Math.PI) endAngleRad -= 2 * Math.PI;
  else if (delta < -Math.PI) endAngleRad += 2 * Math.PI;
  return {
    a: nextA,
    b: nextB,
    arc: {
      kind: "arc",
      id: makeModId("fillet-arc"),
      layerId: a.layerId,
      viewId: a.viewId,
      center,
      radiusMm: effR,
      startAngleRad,
      endAngleRad,
    },
  };
}

export function arraySketchEntity(
  entity: SketchEntity,
  count: number,
  dxMm: number,
  dyMm: number
): SketchEntity[] {
  const n = Math.max(1, Math.min(50, Math.round(count)));
  const out: SketchEntity[] = [];
  for (let i = 1; i <= n; i++) {
    out.push(translateSketchEntity(entity, dxMm * i, dyMm * i, makeModId(`${entity.kind}-arr`)));
  }
  return out;
}

export class RotateSketchTool implements ICadTool {
  readonly id = "modify_rotate" as const;
  readonly label = "Rotate Sketch";
  readonly shortcut = "Shift+E";
  private pivot: Point2DMm | null = null;
  private current: Point2DMm | null = null;

  onActivate(ctx: ToolContext): void {
    this.pivot = null;
    this.current = null;
    ctx.setStatusMessage?.("Rotate: select a sketch entity, click pivot, then click direction (+45° default)");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    const selId = ctx.getSelectedSketchId?.();
    if (!selId) {
      ctx.setStatusMessage?.("Rotate: select a sketch entity first");
      return;
    }
    if (!this.pivot) {
      this.pivot = { ...ev.worldMm };
      this.current = { ...ev.worldMm };
      ctx.setStatusMessage?.("Rotate: click reference angle point around pivot");
      return;
    }
    const entity = ctx.getSketchEntities?.().find((e) => e.id === selId);
    if (entity) {
      const ang = Math.atan2(ev.worldMm.y - this.pivot.y, ev.worldMm.x - this.pivot.x);
      const rot = rotateSketchEntity(entity, this.pivot, ang);
      ctx.updateSketchEntity?.(selId, rot);
    }
    this.pivot = null;
    this.current = null;
    ctx.requestRender?.();
  }

  onPointerMove(ev: PointerEventMm): void {
    if (!this.pivot) return;
    this.current = { ...ev.worldMm };
  }

  onKeyDown(ev: KeyEventInfo): boolean {
    if (ev.key === "Escape" && this.pivot) {
      this.pivot = null;
      this.current = null;
      return true;
    }
    return false;
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    if (!this.pivot || !this.current) return [];
    return [{ p0: this.pivot, p1: this.current, rgba: 0xff0ea5e9, dashed: true }];
  }
}

export class TrimSketchTool implements ICadTool {
  readonly id = "modify_trim" as const;
  readonly label = "Trim Sketch";
  readonly shortcut = "";

  onActivate(ctx: ToolContext): void {
    ctx.setStatusMessage?.("Trim: select a sketch line, then click the trim point along it");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    const selId = ctx.getSelectedSketchId?.();
    if (!selId) {
      ctx.setStatusMessage?.("Trim: select a sketch line first");
      return;
    }
    const entity = ctx.getSketchEntities?.().find((e) => e.id === selId);
    if (!entity) return;
    const trimmed = trimSketchEntity(entity, ev.worldMm);
    if (trimmed) {
      ctx.updateSketchEntity?.(selId, trimmed);
      ctx.requestRender?.();
    } else {
      ctx.setStatusMessage?.("Trim currently supports straight sketch lines");
    }
  }
}

export class FilletSketchTool implements ICadTool {
  readonly id = "modify_fillet" as const;
  readonly label = "Fillet";
  readonly shortcut = "";

  onActivate(ctx: ToolContext): void {
    ctx.setStatusMessage?.("Fillet: select a sketch line near another line to round their corner");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    const all = (ctx.getSketchEntities?.() ?? []).filter(
      (e): e is Extract<SketchEntity, { kind: "line" }> => e.kind === "line"
    );
    if (all.length < 2) {
      ctx.setStatusMessage?.("Fillet requires at least 2 sketch lines");
      return;
    }
    const res = filletTwoLines(all[all.length - 2], all[all.length - 1], 400);
    if (res) {
      ctx.updateSketchEntity?.(res.a.id, res.a);
      ctx.updateSketchEntity?.(res.b.id, res.b);
      ctx.addSketchEntity?.(res.arc);
      ctx.setStatusMessage?.(`Filleted corner (R=${res.arc.radiusMm.toFixed(1)} mm)`);
      ctx.requestRender?.();
    } else {
      ctx.setStatusMessage?.("Selected lines are parallel or too short to fillet");
    }
  }
}

export class LinearPatternSketchTool implements ICadTool {
  readonly id = "modify_array" as const;
  readonly label = "Pattern / Array";
  readonly shortcut = "";

  onActivate(ctx: ToolContext): void {
    ctx.setStatusMessage?.("Pattern: select a sketch entity, then click step vector to duplicate ×3");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    const selId = ctx.getSelectedSketchId?.();
    if (!selId) {
      ctx.setStatusMessage?.("Pattern: select a sketch entity first");
      return;
    }
    const entity = ctx.getSketchEntities?.().find((e) => e.id === selId);
    if (!entity) return;
    const ref =
      entity.kind === "line" || entity.kind === "rectangle"
        ? entity.p0
        : entity.kind === "circle" || entity.kind === "arc"
        ? entity.center
        : entity.kind === "polyline"
        ? entity.points[0]
        : entity.controlPoints[0];
    if (!ref) return;
    const copies = arraySketchEntity(entity, 3, ev.worldMm.x - ref.x, ev.worldMm.y - ref.y);
    for (const c of copies) ctx.addSketchEntity?.(c);
    ctx.setStatusMessage?.(`Created ${copies.length} patterned copies`);
    ctx.requestRender?.();
  }
}
