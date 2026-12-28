import type { Point2DMm } from "@/types/cad";
import type {
  ICadTool,
  KeyEventInfo,
  PointerEventMm,
  ToolContext,
  ToolOverlaySegment,
  ToolPreviewAnnotation,
} from "@/types/tools";

let dimIdCounter = 1;
function makeDimId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${(dimIdCounter++).toString(36)}`;
}

export class LinearDimensionTool implements ICadTool {
  readonly id = "dimension_linear" as const;
  readonly label = "Linear Dim";
  readonly shortcut = "D";
  private p0: Point2DMm | null = null;
  private p1: Point2DMm | null = null;
  private current: Point2DMm | null = null;

  onActivate(ctx: ToolContext): void {
    this.p0 = null;
    this.p1 = null;
    this.current = null;
    ctx.setStatusMessage?.("Linear Dim: click first anchor point");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    if (!this.p0) {
      this.p0 = { ...ev.worldMm };
      this.current = { ...ev.worldMm };
      ctx.setStatusMessage?.("Linear Dim: click second anchor point");
      return;
    }
    if (!this.p1) {
      this.p1 = { ...ev.worldMm };
      this.current = { ...ev.worldMm };
      ctx.setStatusMessage?.("Linear Dim: click dimension line offset position");
      return;
    }
    const measured = Math.hypot(this.p1.x - this.p0.x, this.p1.y - this.p0.y);
    ctx.addDimension?.({
      id: makeDimId("dim-lin"),
      viewId: ctx.getActiveViewId?.() ?? 1,
      sheetId: ctx.getActiveSheetId?.(),
      layerId: ctx.getActiveLayerId?.() ?? 0,
      kind: "linear",
      anchorsMm: [this.p0, this.p1],
      textPositionMm: { ...ev.worldMm },
      measuredValueMm: measured,
      precision: 1,
    });
    this.p0 = null;
    this.p1 = null;
    this.current = null;
    ctx.requestRender?.();
  }

  onPointerMove(ev: PointerEventMm): void {
    if (!this.p0) return;
    this.current = { ...ev.worldMm };
  }

  onKeyDown(ev: KeyEventInfo): boolean {
    if (ev.key === "Escape" && (this.p0 || this.p1)) {
      this.p0 = null;
      this.p1 = null;
      this.current = null;
      return true;
    }
    return false;
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    if (!this.p0 || !this.current) return [];
    if (!this.p1) {
      return [{ p0: this.p0, p1: this.current, rgba: 0xff22d3ee, dashed: true }];
    }
    return [
      { p0: this.p0, p1: this.p1, rgba: 0xff22d3ee },
      { p0: this.p1, p1: this.current, rgba: 0xff22d3ee, dashed: true },
      { p0: this.p0, p1: { x: this.p0.x + (this.current.x - this.p1.x), y: this.p0.y + (this.current.y - this.p1.y) }, rgba: 0xff22d3ee, dashed: true },
      { p0: { x: this.p0.x + (this.current.x - this.p1.x), y: this.p0.y + (this.current.y - this.p1.y) }, p1: this.current, rgba: 0xff22d3ee },
    ];
  }

  getPreviewAnnotations(): ToolPreviewAnnotation[] {
    if (!this.p0 || !this.current) return [];
    const target = this.p1 ?? this.current;
    const d = Math.hypot(target.x - this.p0.x, target.y - this.p0.y);
    if (d < 1e-3) return [];
    return [
      {
        kind: "text",
        positionMm: this.p1
          ? { x: 0.5 * (this.p0.x + this.p1.x) + (this.current.x - this.p1.x), y: 0.5 * (this.p0.y + this.p1.y) + (this.current.y - this.p1.y) }
          : { x: 0.5 * (this.p0.x + this.current.x), y: 0.5 * (this.p0.y + this.current.y) },
        text: `${d.toFixed(1)} mm`,
        rgba: 0xff22d3ee,
      },
    ];
  }
}

export class BaselineDimensionTool implements ICadTool {
  readonly id = "dimension_baseline" as const;
  readonly label = "Baseline Dim";
  readonly shortcut = "Shift+D";
  private origin: Point2DMm | null = null;
  private stackIdx = 0;
  private axis: "x" | "y" | null = null;
  private current: Point2DMm | null = null;

  onActivate(ctx: ToolContext): void {
    this.origin = null;
    this.stackIdx = 0;
    this.axis = null;
    this.current = null;
    ctx.setStatusMessage?.("Baseline Dim: click datum origin (Esc=Reset)");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    if (!this.origin) {
      this.origin = { ...ev.worldMm };
      this.stackIdx = 0;
      this.axis = null;
      ctx.setStatusMessage?.("Baseline Dim: click target points (orthogonal stacking, Esc=Finish)");
      return;
    }
    const target = { ...ev.worldMm };
    const dx = target.x - this.origin.x;
    const dy = target.y - this.origin.y;
    if (!this.axis) {
      this.axis = Math.abs(dx) >= Math.abs(dy) ? "x" : "y";
    }
    const activeViewId = ctx.getActiveViewId?.() ?? 1;
    const views = ctx.getViews?.() ?? [];
    const viewScale = Math.max(views.find((v) => v.id === activeViewId)?.scale ?? 0.01, 1e-4);
    const isSheet = ctx.getWorkspaceMode?.() === "sheet";
    const stepMm = isSheet
      ? 6.5 / viewScale
      : 18 / Math.max(ctx.getPxPerMm?.() ?? 0.1, 1e-5);
    const offset = stepMm * (this.stackIdx + 1);

    const measured = this.axis === "x" ? Math.abs(dx) : Math.abs(dy);
    const anchors: [Point2DMm, Point2DMm] =
      this.axis === "x"
        ? [this.origin, { x: target.x, y: this.origin.y }]
        : [this.origin, { x: this.origin.x, y: target.y }];
    const textPos: Point2DMm =
      this.axis === "x"
        ? { x: 0.5 * (this.origin.x + target.x), y: this.origin.y + offset }
        : { x: this.origin.x - offset, y: 0.5 * (this.origin.y + target.y) };

    ctx.addDimension?.({
      id: makeDimId("dim-base"),
      viewId: activeViewId,
      sheetId: ctx.getActiveSheetId?.(),
      layerId: ctx.getActiveLayerId?.() ?? 0,
      kind: "baseline",
      baselineOriginMm: this.origin,
      anchorsMm: anchors,
      textPositionMm: textPos,
      measuredValueMm: measured > 1e-4 ? measured : Math.hypot(dx, dy),
      precision: 2,
    });
    this.stackIdx += 1;
    ctx.requestRender?.();
  }

  onPointerMove(ev: PointerEventMm): void {
    if (!this.origin) return;
    this.current = { ...ev.worldMm };
  }

  onKeyDown(ev: KeyEventInfo): boolean {
    if (ev.key === "Escape" && this.origin) {
      this.origin = null;
      this.stackIdx = 0;
      this.axis = null;
      this.current = null;
      return true;
    }
    return false;
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    if (!this.origin || !this.current) return [];
    return [{ p0: this.origin, p1: this.current, rgba: 0xff0f172a, dashed: true }];
  }
}

export class OrdinateDimensionTool implements ICadTool {
  readonly id = "dimension_ordinate" as const;
  readonly label = "Ordinate Dim";
  readonly shortcut = "O";
  private datum: Point2DMm = { x: 0, y: 0 };
  private hasDatum = false;
  private feature: Point2DMm | null = null;
  private current: Point2DMm | null = null;

  onActivate(ctx: ToolContext): void {
    this.hasDatum = false;
    this.feature = null;
    this.current = null;
    ctx.setStatusMessage?.("Ordinate Dim: click datum origin (0,0)");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    if (!this.hasDatum) {
      this.datum = { ...ev.worldMm };
      this.hasDatum = true;
      ctx.setStatusMessage?.("Ordinate Dim: click feature point");
      return;
    }
    if (!this.feature) {
      this.feature = { ...ev.worldMm };
      this.current = { ...ev.worldMm };
      ctx.setStatusMessage?.("Ordinate Dim: click leader end to set X/Y ordinate");
      return;
    }
    const leaderEnd = { ...ev.worldMm };
    const axis: "x" | "y" =
      Math.abs(leaderEnd.y - this.feature.y) >= Math.abs(leaderEnd.x - this.feature.x) ? "x" : "y";
    const value =
      axis === "x" ? this.feature.x - this.datum.x : this.feature.y - this.datum.y;
    ctx.addDimension?.({
      id: makeDimId("dim-ord"),
      viewId: ctx.getActiveViewId?.() ?? 1,
      sheetId: ctx.getActiveSheetId?.(),
      layerId: ctx.getActiveLayerId?.() ?? 0,
      kind: "ordinate",
      ordinateAxis: axis,
      baselineOriginMm: this.datum,
      anchorsMm: [this.feature],
      textPositionMm: leaderEnd,
      measuredValueMm: value,
      precision: 1,
    });
    this.feature = null;
    this.current = null;
    ctx.requestRender?.();
  }

  onPointerMove(ev: PointerEventMm): void {
    if (!this.feature) return;
    this.current = { ...ev.worldMm };
  }

  onKeyDown(ev: KeyEventInfo): boolean {
    if (ev.key === "Escape" && (this.feature || this.hasDatum)) {
      this.feature = null;
      this.hasDatum = false;
      this.current = null;
      return true;
    }
    return false;
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    if (!this.feature || !this.current) return [];
    return [{ p0: this.feature, p1: this.current, rgba: 0xff22d3ee, dashed: true }];
  }
}

export class AngularDimensionTool implements ICadTool {
  readonly id = "dimension_angular" as const;
  readonly label = "Angular Dim";
  readonly shortcut = "A";
  private vertex: Point2DMm | null = null;
  private ray1: Point2DMm | null = null;
  private ray2: Point2DMm | null = null;
  private current: Point2DMm | null = null;

  onActivate(ctx: ToolContext): void {
    this.vertex = null;
    this.ray1 = null;
    this.ray2 = null;
    this.current = null;
    ctx.setStatusMessage?.("Angular Dim: click vertex point");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    if (!this.vertex) {
      this.vertex = { ...ev.worldMm };
      this.current = { ...ev.worldMm };
      ctx.setStatusMessage?.("Angular Dim: click first ray point");
      return;
    }
    if (!this.ray1) {
      this.ray1 = { ...ev.worldMm };
      ctx.setStatusMessage?.("Angular Dim: click second ray point");
      return;
    }
    if (!this.ray2) {
      this.ray2 = { ...ev.worldMm };
      ctx.setStatusMessage?.("Angular Dim: click arc radius / label position");
      return;
    }
    const a1 = Math.atan2(this.ray1.y - this.vertex.y, this.ray1.x - this.vertex.x);
    const a2 = Math.atan2(this.ray2.y - this.vertex.y, this.ray2.x - this.vertex.x);
    let diff = Math.abs(a2 - a1);
    if (diff > Math.PI) diff = Math.PI * 2 - diff;
    const deg = (diff * 180) / Math.PI;
    ctx.addDimension?.({
      id: makeDimId("dim-ang"),
      viewId: ctx.getActiveViewId?.() ?? 1,
      sheetId: ctx.getActiveSheetId?.(),
      layerId: ctx.getActiveLayerId?.() ?? 0,
      kind: "angular",
      anchorsMm: [this.vertex, this.ray1, this.ray2],
      textPositionMm: { ...ev.worldMm },
      measuredValueMm: deg,
      angleDeg: deg,
      precision: 1,
    });
    this.vertex = null;
    this.ray1 = null;
    this.ray2 = null;
    this.current = null;
    ctx.requestRender?.();
  }

  onPointerMove(ev: PointerEventMm): void {
    if (!this.vertex) return;
    this.current = { ...ev.worldMm };
  }

  onKeyDown(ev: KeyEventInfo): boolean {
    if (ev.key === "Escape" && this.vertex) {
      this.vertex = null;
      this.ray1 = null;
      this.ray2 = null;
      this.current = null;
      return true;
    }
    return false;
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    if (!this.vertex || !this.current) return [];
    const segs: ToolOverlaySegment[] = [];
    if (this.ray1) {
      segs.push({ p0: this.vertex, p1: this.ray1, rgba: 0xff22d3ee });
    }
    if (this.ray2) {
      segs.push({ p0: this.vertex, p1: this.ray2, rgba: 0xff22d3ee });
    } else {
      segs.push({ p0: this.vertex, p1: this.current, rgba: 0xff22d3ee, dashed: true });
    }
    return segs;
  }
}

class CircleMetricDimensionTool implements ICadTool {
  readonly id: "dimension_radial" | "dimension_diameter";
  readonly label: string;
  readonly shortcut: string;
  private center: Point2DMm | null = null;
  private rim: Point2DMm | null = null;
  private current: Point2DMm | null = null;

  constructor(kind: "dimension_radial" | "dimension_diameter") {
    this.id = kind;
    this.label = kind === "dimension_radial" ? "Radial Dim" : "Diameter Dim";
    this.shortcut = kind === "dimension_radial" ? "Shift+R" : "Shift+O";
  }

  onActivate(ctx: ToolContext): void {
    this.center = null;
    this.rim = null;
    this.current = null;
    ctx.setStatusMessage?.(`${this.label}: click center point`);
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    if (!this.center) {
      this.center = { ...ev.worldMm };
      this.current = { ...ev.worldMm };
      ctx.setStatusMessage?.(`${this.label}: click point on circle/arc`);
      return;
    }
    if (!this.rim) {
      this.rim = { ...ev.worldMm };
      ctx.setStatusMessage?.(`${this.label}: click leader text position`);
      return;
    }
    const radiusMm = Math.hypot(this.rim.x - this.center.x, this.rim.y - this.center.y);
    const isDia = this.id === "dimension_diameter";
    ctx.addDimension?.({
      id: makeDimId(isDia ? "dim-dia" : "dim-rad"),
      viewId: ctx.getActiveViewId?.() ?? 1,
      sheetId: ctx.getActiveSheetId?.(),
      layerId: ctx.getActiveLayerId?.() ?? 0,
      kind: isDia ? "diameter" : "radial",
      anchorsMm: [this.center, this.rim],
      textPositionMm: { ...ev.worldMm },
      measuredValueMm: isDia ? radiusMm * 2 : radiusMm,
      radiusMm,
      precision: 1,
    });
    this.center = null;
    this.rim = null;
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
      this.rim = null;
      this.current = null;
      return true;
    }
    return false;
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    if (!this.center || !this.current) return [];
    if (!this.rim) {
      return [{ p0: this.center, p1: this.current, rgba: 0xff22d3ee, dashed: true }];
    }
    return [
      { p0: this.center, p1: this.rim, rgba: 0xff22d3ee },
      { p0: this.rim, p1: this.current, rgba: 0xff22d3ee, dashed: true },
    ];
  }

  getPreviewAnnotations(): ToolPreviewAnnotation[] {
    if (!this.center || !this.current) return [];
    const target = this.rim ?? this.current;
    const r = Math.hypot(target.x - this.center.x, target.y - this.center.y);
    if (r <= 1e-4) return [];
    return [{ kind: "circle", center: this.center, radiusMm: r, rgba: 0xff22d3ee, dashed: true }];
  }
}

export class RadialDimensionTool extends CircleMetricDimensionTool {
  constructor() {
    super("dimension_radial");
  }
}

export class DiameterDimensionTool extends CircleMetricDimensionTool {
  constructor() {
    super("dimension_diameter");
  }
}
