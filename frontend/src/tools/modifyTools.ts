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
      const sPt = {
        x: entity.center.x + entity.radiusMm * Math.cos(entity.startAngleRad),
        y: entity.center.y + entity.radiusMm * Math.sin(entity.startAngleRad),
      };
      const ePt = {
        x: entity.center.x + entity.radiusMm * Math.cos(entity.endAngleRad),
        y: entity.center.y + entity.radiusMm * Math.sin(entity.endAngleRad),
      };
      const mc = mirrorPointAcrossLine(entity.center, axisA, axisB);
      const ms = mirrorPointAcrossLine(sPt, axisA, axisB);
      const me = mirrorPointAcrossLine(ePt, axisA, axisB);
      return {
        ...entity,
        id: newId,
        center: mc,
        startAngleRad: Math.atan2(me.y - mc.y, me.x - mc.x),
        endAngleRad: Math.atan2(ms.y - mc.y, ms.x - mc.x),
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
