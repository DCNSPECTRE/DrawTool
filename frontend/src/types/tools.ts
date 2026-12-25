import type { Point2DMm } from "./cad";

export type ToolId = "select" | "pan" | "measure" | "sketch_line" | "dimension_linear";

export interface PointerEventMm {
  worldMm: Point2DMm;
  screenX: number;
  screenY: number;
  button: number;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

export interface ToolOverlaySegment {
  p0: Point2DMm;
  p1: Point2DMm;
  rgba: number;
  dashed?: boolean;
}

export interface ToolContext {
  setMeasuredDistanceMm: (distance: number | null, p0?: Point2DMm, p1?: Point2DMm) => void;
  selectEntity: (entityId: number | null) => void;
  hitTestEntity: (worldMm: Point2DMm) => number | null;
}

export interface ICadTool {
  readonly id: ToolId;
  readonly label: string;
  readonly shortcut: string;
  onActivate?(ctx: ToolContext): void;
  onDeactivate?(ctx: ToolContext): void;
  onPointerDown?(ev: PointerEventMm, ctx: ToolContext): void;
  onPointerMove?(ev: PointerEventMm, ctx: ToolContext): void;
  onPointerUp?(ev: PointerEventMm, ctx: ToolContext): void;
  getOverlaySegments?(): ToolOverlaySegment[];
}

export class SelectTool implements ICadTool {
  readonly id = "select" as const;
  readonly label = "Select";
  readonly shortcut = "V";

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    const hit = ctx.hitTestEntity(ev.worldMm);
    ctx.selectEntity(hit);
  }
}

export class PanTool implements ICadTool {
  readonly id = "pan" as const;
  readonly label = "Pan";
  readonly shortcut = "H";
}

export class MeasureTool implements ICadTool {
  readonly id = "measure" as const;
  readonly label = "Measure";
  readonly shortcut = "M";
  private anchor: Point2DMm | null = null;
  private current: Point2DMm | null = null;

  onActivate(ctx: ToolContext): void {
    this.anchor = null;
    this.current = null;
    ctx.setMeasuredDistanceMm(null);
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    if (!this.anchor) {
      this.anchor = ev.worldMm;
      this.current = ev.worldMm;
      ctx.setMeasuredDistanceMm(0, this.anchor, this.current);
    } else {
      const dx = ev.worldMm.x - this.anchor.x;
      const dy = ev.worldMm.y - this.anchor.y;
      ctx.setMeasuredDistanceMm(Math.hypot(dx, dy), this.anchor, ev.worldMm);
      this.anchor = null;
      this.current = null;
    }
  }

  onPointerMove(ev: PointerEventMm, ctx: ToolContext): void {
    if (!this.anchor) return;
    this.current = ev.worldMm;
    const dx = this.current.x - this.anchor.x;
    const dy = this.current.y - this.anchor.y;
    ctx.setMeasuredDistanceMm(Math.hypot(dx, dy), this.anchor, this.current);
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    if (!this.anchor || !this.current) return [];
    return [
      {
        p0: this.anchor,
        p1: this.current,
        rgba: 0xff22d3ee,
        dashed: true,
      },
    ];
  }
}

export class ToolRegistry {
  private readonly tools = new Map<ToolId, ICadTool>();

  constructor() {
    this.register(new SelectTool());
    this.register(new PanTool());
    this.register(new MeasureTool());
  }

  register(tool: ICadTool): void {
    this.tools.set(tool.id, tool);
  }

  get(id: ToolId): ICadTool {
    const t = this.tools.get(id);
    if (!t) {
      throw new Error(`Unregistered CAD tool: ${id}`);
    }
    return t;
  }

  list(): ICadTool[] {
    return Array.from(this.tools.values());
  }
}
