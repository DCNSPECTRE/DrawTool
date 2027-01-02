import type { Point2DMm } from "@/types/cad";
import type {
  ICadTool,
  KeyEventInfo,
  PointerEventMm,
  ToolContext,
  ToolOverlaySegment,
  ToolPreviewAnnotation,
} from "@/types/tools";

let toolIdCounter = 1;
function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${(toolIdCounter++).toString(36)}`;
}

export function applyOrthoConstraint(
  anchor: Point2DMm,
  pt: Point2DMm,
  shiftKey: boolean
): Point2DMm {
  if (!shiftKey) return { x: pt.x, y: pt.y };
  const dx = Math.abs(pt.x - anchor.x);
  const dy = Math.abs(pt.y - anchor.y);
  return dx >= dy ? { x: pt.x, y: anchor.y } : { x: anchor.x, y: pt.y };
}

export class SketchLineTool implements ICadTool {
  readonly id = "sketch_line" as const;
  readonly label = "Line";
  readonly shortcut = "L";
  private start: Point2DMm | null = null;
  private startScreen: { x: number; y: number } | null = null;
  private current: Point2DMm | null = null;

  onActivate(ctx: ToolContext): void {
    this.start = null;
    this.startScreen = null;
    this.current = null;
    const hint = "Line: click or drag start → end (Shift=Ortho, Esc=Cancel)";
    ctx.setStatusMessage?.(hint);
    ctx.setActiveToolHint?.(hint);
  }

  onDeactivate(ctx: ToolContext): void {
    this.start = null;
    this.startScreen = null;
    this.current = null;
    ctx.setActiveToolHint?.(null);
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    if (!this.start) {
      this.start = { ...ev.worldMm };
      this.startScreen = { x: ev.screenX, y: ev.screenY };
      this.current = { ...ev.worldMm };
      ctx.setStatusMessage?.("Line: click end point");
      return;
    }
    const end = applyOrthoConstraint(this.start, ev.worldMm, ev.shiftKey);
    if (Math.hypot(end.x - this.start.x, end.y - this.start.y) > 1e-4) {
      ctx.addSketchEntity?.({
        kind: "line",
        id: makeId("line"),
        layerId: ctx.getActiveLayerId?.() ?? 0,
        viewId: ctx.getActiveViewId?.(),
        sheetId: ctx.getActiveSheetId?.(),
        p0: this.start,
        p1: end,
      });
    }
    this.start = null;
    this.startScreen = null;
    this.current = null;
    ctx.requestRender?.();
  }

  onPointerUp(ev: PointerEventMm, ctx: ToolContext): void {
    if (!this.start || !this.startScreen) return;
    const dragPx = Math.hypot(ev.screenX - this.startScreen.x, ev.screenY - this.startScreen.y);
    if (dragPx <= 8) return;
    const end = applyOrthoConstraint(this.start, ev.worldMm, ev.shiftKey);
    if (Math.hypot(end.x - this.start.x, end.y - this.start.y) > 1e-4) {
      ctx.addSketchEntity?.({
        kind: "line",
        id: makeId("line"),
        layerId: ctx.getActiveLayerId?.() ?? 0,
        viewId: ctx.getActiveViewId?.(),
        sheetId: ctx.getActiveSheetId?.(),
        p0: this.start,
        p1: end,
      });
    }
    this.start = null;
    this.startScreen = null;
    this.current = null;
    ctx.requestRender?.();
  }

  onPointerMove(ev: PointerEventMm): void {
    if (!this.start) return;
    this.current = applyOrthoConstraint(this.start, ev.worldMm, ev.shiftKey);
  }

  onKeyDown(ev: KeyEventInfo): boolean {
    if (ev.key === "Escape" && this.start) {
      this.start = null;
      this.startScreen = null;
      this.current = null;
      return true;
    }
    return false;
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    if (!this.start || !this.current) return [];
    return [{ p0: this.start, p1: this.current, rgba: 0xff38bdf8, dashed: true }];
  }

  getPreviewAnnotations(): ToolPreviewAnnotation[] {
    if (!this.start || !this.current) return [];
    const len = Math.hypot(this.current.x - this.start.x, this.current.y - this.start.y);
    if (len < 1e-3) return [];
    return [
      {
        kind: "text",
        positionMm: {
          x: 0.5 * (this.start.x + this.current.x),
          y: 0.5 * (this.start.y + this.current.y),
        },
        text: `L = ${len.toFixed(1)} mm`,
        rgba: 0xff38bdf8,
      },
    ];
  }
}

export class SketchPolylineTool implements ICadTool {
  readonly id = "sketch_polyline" as const;
  readonly label = "Polyline";
  readonly shortcut = "P";
  private points: Point2DMm[] = [];
  private current: Point2DMm | null = null;

  onActivate(ctx: ToolContext): void {
    this.points = [];
    this.current = null;
    ctx.setStatusMessage?.("Polyline: click vertices (Enter/RMB=Finish, C=Close, Esc=Cancel)");
  }

  private commit(closed: boolean, ctx: ToolContext): void {
    if (this.points.length >= 2) {
      ctx.addSketchEntity?.({
        kind: "polyline",
        id: makeId("poly"),
        layerId: ctx.getActiveLayerId?.() ?? 0,
        viewId: ctx.getActiveViewId?.(),
        sheetId: ctx.getActiveSheetId?.(),
        points: [...this.points],
        closed: closed && this.points.length >= 3,
      });
    }
    this.points = [];
    this.current = null;
    ctx.requestRender?.();
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button === 2) {
      this.commit(false, ctx);
      return;
    }
    if (ev.button !== 0) return;
    const prev = this.points[this.points.length - 1];
    const pt = prev ? applyOrthoConstraint(prev, ev.worldMm, ev.shiftKey) : { ...ev.worldMm };
    this.points.push(pt);
    this.current = pt;
  }

  onPointerMove(ev: PointerEventMm): void {
    if (this.points.length === 0) return;
    const prev = this.points[this.points.length - 1];
    this.current = applyOrthoConstraint(prev, ev.worldMm, ev.shiftKey);
  }

  onKeyDown(ev: KeyEventInfo, ctx: ToolContext): boolean {
    if (this.points.length === 0) return false;
    if (ev.key === "Enter") {
      this.commit(false, ctx);
      return true;
    }
    if (ev.key === "c" || ev.key === "C") {
      this.commit(true, ctx);
      return true;
    }
    if (ev.key === "Backspace") {
      this.points.pop();
      return true;
    }
    if (ev.key === "Escape") {
      this.points = [];
      this.current = null;
      return true;
    }
    return false;
  }

  onDoubleClick(_ev: PointerEventMm, ctx: ToolContext): void {
    if (this.points.length >= 2) {
      this.commit(false, ctx);
    }
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    const segs: ToolOverlaySegment[] = [];
    for (let i = 0; i + 1 < this.points.length; i++) {
      segs.push({ p0: this.points[i], p1: this.points[i + 1], rgba: 0xff38bdf8 });
    }
    if (this.points.length > 0 && this.current) {
      segs.push({
        p0: this.points[this.points.length - 1],
        p1: this.current,
        rgba: 0xff38bdf8,
        dashed: true,
      });
    }
    return segs;
  }
}

export class SketchRectTool implements ICadTool {
  readonly id = "sketch_rect" as const;
  readonly label = "Rectangle";
  readonly shortcut = "R";
  private p0: Point2DMm | null = null;
  private startScreen: { x: number; y: number } | null = null;
  private current: Point2DMm | null = null;

  onActivate(ctx: ToolContext): void {
    this.p0 = null;
    this.startScreen = null;
    this.current = null;
    const hint = "Rectangle: click or drag opposite corners (Esc=Cancel)";
    ctx.setStatusMessage?.(hint);
    ctx.setActiveToolHint?.(hint);
  }

  onDeactivate(ctx: ToolContext): void {
    this.p0 = null;
    this.startScreen = null;
    this.current = null;
    ctx.setActiveToolHint?.(null);
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    if (!this.p0) {
      this.p0 = { ...ev.worldMm };
      this.startScreen = { x: ev.screenX, y: ev.screenY };
      this.current = { ...ev.worldMm };
      ctx.setStatusMessage?.("Rectangle: click opposite corner");
      return;
    }
    if (Math.abs(ev.worldMm.x - this.p0.x) > 1e-4 && Math.abs(ev.worldMm.y - this.p0.y) > 1e-4) {
      ctx.addSketchEntity?.({
        kind: "rectangle",
        id: makeId("rect"),
        layerId: ctx.getActiveLayerId?.() ?? 0,
        viewId: ctx.getActiveViewId?.(),
        sheetId: ctx.getActiveSheetId?.(),
        p0: this.p0,
        p1: { ...ev.worldMm },
      });
    }
    this.p0 = null;
    this.startScreen = null;
    this.current = null;
    ctx.requestRender?.();
  }

  onPointerUp(ev: PointerEventMm, ctx: ToolContext): void {
    if (!this.p0 || !this.startScreen) return;
    const dragPx = Math.hypot(ev.screenX - this.startScreen.x, ev.screenY - this.startScreen.y);
    if (dragPx <= 8) return;
    if (Math.abs(ev.worldMm.x - this.p0.x) > 1e-4 && Math.abs(ev.worldMm.y - this.p0.y) > 1e-4) {
      ctx.addSketchEntity?.({
        kind: "rectangle",
        id: makeId("rect"),
        layerId: ctx.getActiveLayerId?.() ?? 0,
        viewId: ctx.getActiveViewId?.(),
        sheetId: ctx.getActiveSheetId?.(),
        p0: this.p0,
        p1: { ...ev.worldMm },
      });
    }
    this.p0 = null;
    this.startScreen = null;
    this.current = null;
    ctx.requestRender?.();
  }

  onPointerMove(ev: PointerEventMm): void {
    if (!this.p0) return;
    this.current = { ...ev.worldMm };
  }

  onKeyDown(ev: KeyEventInfo): boolean {
    if (ev.key === "Escape" && this.p0) {
      this.p0 = null;
      this.startScreen = null;
      this.current = null;
      return true;
    }
    return false;
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    if (!this.p0 || !this.current) return [];
    const { x: x0, y: y0 } = this.p0;
    const { x: x1, y: y1 } = this.current;
    return [
      { p0: { x: x0, y: y0 }, p1: { x: x1, y: y0 }, rgba: 0xff38bdf8, dashed: true },
      { p0: { x: x1, y: y0 }, p1: { x: x1, y: y1 }, rgba: 0xff38bdf8, dashed: true },
      { p0: { x: x1, y: y1 }, p1: { x: x0, y: y1 }, rgba: 0xff38bdf8, dashed: true },
      { p0: { x: x0, y: y1 }, p1: { x: x0, y: y0 }, rgba: 0xff38bdf8, dashed: true },
    ];
  }

  getPreviewAnnotations(): ToolPreviewAnnotation[] {
    if (!this.p0 || !this.current) return [];
    const w = Math.abs(this.current.x - this.p0.x);
    const h = Math.abs(this.current.y - this.p0.y);
    if (w < 1e-3 && h < 1e-3) return [];
    return [
      {
        kind: "text",
        positionMm: { x: 0.5 * (this.p0.x + this.current.x), y: Math.max(this.p0.y, this.current.y) },
        text: `${w.toFixed(1)} × ${h.toFixed(1)} mm`,
        rgba: 0xff38bdf8,
      },
    ];
  }
}

export class SketchCircleTool implements ICadTool {
  readonly id = "sketch_circle" as const;
  readonly label = "Circle";
  readonly shortcut = "C";
  private center: Point2DMm | null = null;
  private startScreen: { x: number; y: number } | null = null;
  private current: Point2DMm | null = null;

  onActivate(ctx: ToolContext): void {
    this.center = null;
    this.startScreen = null;
    this.current = null;
    const hint = "Circle: click or drag center → radius (Esc=Cancel)";
    ctx.setStatusMessage?.(hint);
    ctx.setActiveToolHint?.(hint);
  }

  onDeactivate(ctx: ToolContext): void {
    this.center = null;
    this.startScreen = null;
    this.current = null;
    ctx.setActiveToolHint?.(null);
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    if (!this.center) {
      this.center = { ...ev.worldMm };
      this.startScreen = { x: ev.screenX, y: ev.screenY };
      this.current = { ...ev.worldMm };
      ctx.setStatusMessage?.("Circle: click radius point");
      return;
    }
    const radiusMm = Math.hypot(ev.worldMm.x - this.center.x, ev.worldMm.y - this.center.y);
    if (radiusMm > 1e-4) {
      ctx.addSketchEntity?.({
        kind: "circle",
        id: makeId("circ"),
        layerId: ctx.getActiveLayerId?.() ?? 0,
        viewId: ctx.getActiveViewId?.(),
        sheetId: ctx.getActiveSheetId?.(),
        center: this.center,
        radiusMm,
      });
    }
    this.center = null;
    this.startScreen = null;
    this.current = null;
    ctx.requestRender?.();
  }

  onPointerUp(ev: PointerEventMm, ctx: ToolContext): void {
    if (!this.center || !this.startScreen) return;
    const dragPx = Math.hypot(ev.screenX - this.startScreen.x, ev.screenY - this.startScreen.y);
    if (dragPx <= 8) return;
    const radiusMm = Math.hypot(ev.worldMm.x - this.center.x, ev.worldMm.y - this.center.y);
    if (radiusMm > 1e-4) {
      ctx.addSketchEntity?.({
        kind: "circle",
        id: makeId("circ"),
        layerId: ctx.getActiveLayerId?.() ?? 0,
        viewId: ctx.getActiveViewId?.(),
        sheetId: ctx.getActiveSheetId?.(),
        center: this.center,
        radiusMm,
      });
    }
    this.center = null;
    this.startScreen = null;
    this.current = null;
    ctx.requestRender?.();
  }

  onPointerMove(ev: PointerEventMm): void {
    if (!this.center) return;
    this.current = { ...ev.worldMm };
  }

  onKeyDown(ev: KeyEventInfo): boolean {
    if (ev.key === "Escape" && this.center) {
      this.center = null;
      this.startScreen = null;
      this.current = null;
      return true;
    }
    return false;
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    if (!this.center || !this.current) return [];
    return [{ p0: this.center, p1: this.current, rgba: 0xff38bdf8, dashed: true }];
  }

  getPreviewAnnotations(): ToolPreviewAnnotation[] {
    if (!this.center || !this.current) return [];
    const r = Math.hypot(this.current.x - this.center.x, this.current.y - this.center.y);
    if (r <= 1e-4) return [];
    return [
      { kind: "circle", center: this.center, radiusMm: r, rgba: 0xff38bdf8, dashed: true },
      { kind: "text", positionMm: this.current, text: `R = ${r.toFixed(1)} mm`, rgba: 0xff38bdf8 },
    ];
  }
}

export class SketchHatchTool implements ICadTool {
  readonly id = "sketch_hatch" as const;
  readonly label = "Hatch";
  readonly shortcut = "K";
  private boundary: Point2DMm[] = [];
  private current: Point2DMm | null = null;
  private space: "model" | "sheet" = "model";
  private targetViewId: number | undefined;

  onActivate(ctx: ToolContext): void {
    this.boundary = [];
    this.current = null;
    this.space = "model";
    this.targetViewId = undefined;
    ctx.setStatusMessage?.("Hatch: click 3+ boundary vertices (Enter/RMB=Commit, Esc=Cancel)");
  }

  onDeactivate(): void {
    this.boundary = [];
    this.current = null;
    this.space = "model";
    this.targetViewId = undefined;
  }

  private computeInitialScale(ctx: ToolContext): number {
    if (this.space === "sheet" || ctx.getWorkspaceMode?.() !== "sheet") return 1;
    const vid = this.targetViewId ?? ctx.getActiveViewId?.();
    const view = ctx.getViews?.()?.find((v) => v.id === vid);
    const viewScale = view?.scale && view.scale > 1e-6 ? view.scale : 1;
    return viewScale < 0.25 ? Math.max(1, Math.round((0.7 / viewScale) * 10) / 10) : 1;
  }

  private commit(ctx: ToolContext): void {
    if (this.boundary.length >= 3) {
      ctx.addHatchRegion?.({
        id: makeId("hatch"),
        sheetId: ctx.getActiveSheetId?.() ?? "sheet-1",
        viewId: this.space === "sheet" ? undefined : (this.targetViewId ?? ctx.getActiveViewId?.()),
        space: this.space,
        layerId: ctx.getActiveLayerId?.() ?? 0,
        boundary: [...this.boundary],
        pattern: "ANSI31",
        scale: this.computeInitialScale(ctx),
        angleDeg: 45,
        rgba: 0xffb8a394,
      });
    }
    this.boundary = [];
    this.current = null;
    this.space = "model";
    this.targetViewId = undefined;
    ctx.requestRender?.();
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button === 2) {
      this.commit(ctx);
      return;
    }
    if (ev.button !== 0) return;

    if (this.boundary.length === 0) {
      if (ctx.getWorkspaceMode?.() === "sheet" && ev.inSheetSpace) {
        this.space = "sheet";
        this.targetViewId = undefined;
      } else {
        this.space = "model";
        this.targetViewId = ctx.getActiveViewId?.();
      }
    }

    const pt = this.space === "sheet" ? (ev.sheetMm ?? ev.worldMm) : ev.worldMm;
    if (this.boundary.length >= 3) {
      const start = this.boundary[0];
      const tolMm = 12 / Math.max(ctx.getPxPerMm?.() ?? 0.1, 1e-6);
      if (Math.hypot(pt.x - start.x, pt.y - start.y) <= tolMm) {
        this.commit(ctx);
        return;
      }
    }
    this.boundary.push({ ...pt });
    this.current = { ...pt };
  }

  onPointerMove(ev: PointerEventMm): void {
    if (this.boundary.length === 0) return;
    const pt = this.space === "sheet" ? (ev.sheetMm ?? ev.worldMm) : ev.worldMm;
    this.current = { ...pt };
  }

  onKeyDown(ev: KeyEventInfo, ctx: ToolContext): boolean {
    if (this.boundary.length === 0) return false;
    if (ev.key === "Enter") {
      this.commit(ctx);
      return true;
    }
    if (ev.key === "Backspace") {
      this.boundary.pop();
      if (this.boundary.length === 0) {
        this.current = null;
        this.space = "model";
        this.targetViewId = undefined;
      }
      return true;
    }
    if (ev.key === "Escape") {
      this.boundary = [];
      this.current = null;
      this.space = "model";
      this.targetViewId = undefined;
      return true;
    }
    return false;
  }

  onDoubleClick(_ev: PointerEventMm, ctx: ToolContext): void {
    if (this.boundary.length >= 3) {
      this.commit(ctx);
    }
  }

  getPreviewAnnotations(): ToolPreviewAnnotation[] {
    if (this.boundary.length === 0) return [];
    const pts = this.current ? [...this.boundary, this.current] : [...this.boundary];
    return [
      {
        kind: "polyline",
        points: pts,
        closed: pts.length >= 3,
        rgba: 0xfff59e0b,
        fillRgba: 0x33f59e0b,
        dashed: true,
        ...(this.space === "sheet" ? { space: "sheet" as const } : {}),
      },
    ];
  }
}
