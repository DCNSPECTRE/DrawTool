import { computeViewFrameSizeForScale } from "@/engine/sheetLayout";
import { computeAuxiliaryViewMatrix, computeProjectedViewSpec } from "@/engine/viewPresets";
import type { Point2DMm, ProjectionDirection } from "@/types/cad";
import type {
  ICadTool,
  KeyEventInfo,
  PointerEventMm,
  ToolContext,
  ToolOverlaySegment,
  ToolPreviewAnnotation,
} from "@/types/tools";

let invSeq = 1;
function makeInvId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${(invSeq++).toString(36)}`;
}

function classifyDirection(dx: number, dy: number): ProjectionDirection {
  const angle = Math.atan2(dy, dx) * (180 / Math.PI);
  if (angle >= -22.5 && angle < 22.5) return "right";
  if (angle >= 22.5 && angle < 67.5) return "iso_ne";
  if (angle >= 67.5 && angle < 112.5) return "above";
  if (angle >= 112.5 && angle < 157.5) return "iso_nw";
  if (angle >= 157.5 || angle < -157.5) return "left";
  if (angle >= -157.5 && angle < -112.5) return "iso_sw";
  if (angle >= -112.5 && angle < -67.5) return "below";
  return "iso_se";
}

export class ProjectedViewTool implements ICadTool {
  readonly id = "projected_view" as const;
  readonly label = "Projected View";
  readonly shortcut = "Shift+P";
  private hoverSheetPt: Point2DMm | null = null;
  private shiftHeld = false;
  private parentRect: { x: number; y: number; width: number; height: number } | null = null;
  private fittedSize: { width: number; height: number } = { width: 120, height: 84 };
  private lastStd: "third_angle" | "first_angle" = "third_angle";

  private snapCenterForDir(
    pt: Point2DMm,
    pRect: { x: number; y: number; width: number; height: number },
    dir: ProjectionDirection,
    shiftHeld: boolean
  ): { center: Point2DMm; isOrtho: boolean } {
    const pcx = pRect.x + pRect.width * 0.5;
    const pcy = pRect.y + pRect.height * 0.5;
    if (!shiftHeld && (dir === "above" || dir === "below")) {
      return { center: { x: pcx, y: pt.y }, isOrtho: true };
    }
    if (!shiftHeld && (dir === "left" || dir === "right")) {
      return { center: { x: pt.x, y: pcy }, isOrtho: true };
    }
    return { center: { x: pt.x, y: pt.y }, isOrtho: false };
  }

  private updateGhostSize(ctx: ToolContext): void {
    const views = ctx.getViews?.() ?? [];
    const activeId = ctx.getActiveViewId?.() ?? 1;
    const parent = views.find((v) => v.id === activeId) ?? views[0];
    const bbox = ctx.getModelBbox2d?.(parent?.id);
    if (bbox && parent) {
      this.fittedSize = computeViewFrameSizeForScale(bbox, parent.scale, 40);
    } else if (this.parentRect) {
      this.fittedSize = {
        width: Math.max(40, Math.min(this.parentRect.width, 180)),
        height: Math.max(40, Math.min(this.parentRect.height, 130)),
      };
    }
  }

  onActivate(ctx: ToolContext): void {
    this.hoverSheetPt = null;
    this.shiftHeld = false;
    this.parentRect = ctx.getActiveViewRectMm?.() ?? null;
    this.lastStd = ctx.getProjectionStandard?.() ?? "third_angle";
    this.updateGhostSize(ctx);
    ctx.setStatusMessage?.(
      `Projected View (${this.lastStd === "third_angle" ? "3rd Angle" : "1st Angle"}): click around view to place (Shift=Free, Esc/Enter/RMB=Done)`
    );
  }

  onPointerMove(ev: PointerEventMm, ctx: ToolContext): void {
    this.parentRect = ctx.getActiveViewRectMm?.() ?? null;
    this.lastStd = ctx.getProjectionStandard?.() ?? "third_angle";
    this.shiftHeld = ev.shiftKey;
    this.updateGhostSize(ctx);
    this.hoverSheetPt = ev.sheetMm ?? ev.worldMm;
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button === 2) {
      this.hoverSheetPt = null;
      ctx.setActiveTool?.("select");
      ctx.setStatusMessage?.("Projected View finished");
      return;
    }
    if (ev.button !== 0) return;
    const views = ctx.getViews?.() ?? [];
    const activeId = ctx.getActiveViewId?.() ?? 1;
    const parent = views.find((v) => v.id === activeId) ?? views[0];
    const pRect = ctx.getActiveViewRectMm?.() ?? parent?.viewportRectMm;
    if (!parent || !pRect) {
      ctx.setStatusMessage?.("Projected View: no active view on sheet");
      return;
    }

    const pt = ev.sheetMm ?? ev.worldMm;
    const pcx = pRect.x + pRect.width * 0.5;
    const pcy = pRect.y + pRect.height * 0.5;
    const dir = classifyDirection(pt.x - pcx, pt.y - pcy);
    const { center } = this.snapCenterForDir(pt, pRect, dir, ev.shiftKey);
    const std = ctx.getProjectionStandard?.() ?? "third_angle";
    const spec = computeProjectedViewSpec(parent.viewMatrix, dir, std);
    this.updateGhostSize(ctx);
    const { width: w, height: h } = this.fittedSize;

    ctx.createDerivedView?.({
      sheetId: ctx.getActiveSheetId?.() ?? parent.sheetId,
      name: spec.label,
      label: spec.label.toUpperCase(),
      kind: spec.kind,
      orientation: spec.orientation,
      projectionTier: parent.projectionTier,
      displayStyle: parent.displayStyle ?? "wireframe_no_hidden_bw",
      scale: parent.scale,
      originMm: { x: 0, y: 0 },
      viewMatrix: spec.matrix,
      zCut: { ...parent.zCut, enabled: false },
      parentViewId: parent.id,
      alignmentLocked: ev.shiftKey ? false : spec.alignmentLocked,
      projectionDirection: dir,
      showLabel: true,
      showZoneRef: true,
      showBorder: false,
      viewportRectMm: {
        x: Number((center.x - w * 0.5).toFixed(2)),
        y: Number((center.y - h * 0.5).toFixed(2)),
        width: w,
        height: h,
      },
    });
    ctx.setStatusMessage?.(
      `Placed ${spec.label} view — click another direction or press Esc/Enter/RMB to finish`
    );
    ctx.requestRender?.();
  }

  onKeyDown(ev: KeyEventInfo, ctx: ToolContext): boolean {
    if (ev.key === "Escape" || ev.key === "Enter") {
      this.hoverSheetPt = null;
      ctx.setActiveTool?.("select");
      ctx.setStatusMessage?.("Projected View finished");
      return true;
    }
    return false;
  }

  getPreviewAnnotations(): ToolPreviewAnnotation[] {
    if (!this.hoverSheetPt || !this.parentRect) return [];
    const pcx = this.parentRect.x + this.parentRect.width * 0.5;
    const pcy = this.parentRect.y + this.parentRect.height * 0.5;
    const dir = classifyDirection(this.hoverSheetPt.x - pcx, this.hoverSheetPt.y - pcy);
    const { center: c, isOrtho } = this.snapCenterForDir(
      this.hoverSheetPt,
      this.parentRect,
      dir,
      this.shiftHeld
    );
    const labelMap: Record<ProjectionDirection, string> =
      this.lastStd === "third_angle"
        ? { above: "TOP", below: "BOTTOM", right: "RIGHT", left: "LEFT", iso_ne: "ISO NE", iso_nw: "ISO NW", iso_se: "ISO SE", iso_sw: "ISO SW" }
        : { above: "BOTTOM", below: "TOP", right: "LEFT", left: "RIGHT", iso_ne: "ISO NE", iso_nw: "ISO NW", iso_se: "ISO SE", iso_sw: "ISO SW" };
    const hw = this.fittedSize.width * 0.5;
    const hh = this.fittedSize.height * 0.5;
    const out: ToolPreviewAnnotation[] = [];
    if (isOrtho) {
      out.push({
        kind: "polyline",
        space: "sheet",
        closed: false,
        dashed: true,
        rgba: 0xffeb6325,
        points: [{ x: pcx, y: pcy }, c],
      });
    }
    out.push(
      {
        kind: "polyline",
        space: "sheet",
        closed: true,
        dashed: true,
        rgba: 0xff0f172a,
        fillRgba: 0x140f172a,
        points: [
          { x: c.x - hw, y: c.y - hh },
          { x: c.x + hw, y: c.y - hh },
          { x: c.x + hw, y: c.y + hh },
          { x: c.x - hw, y: c.y + hh },
        ],
      },
      {
        kind: "text",
        space: "sheet",
        positionMm: { x: c.x, y: c.y },
        text: `${labelMap[dir]} (${this.lastStd === "third_angle" ? "3rd" : "1st"})`,
        fontSizeMm: 3.5,
        rgba: 0xff0f172a,
      }
    );
    return out;
  }
}

export class AuxiliaryViewTool implements ICadTool {
  readonly id = "auxiliary_view" as const;
  readonly label = "Auxiliary View";
  readonly shortcut = "";
  private p0: Point2DMm | null = null;
  private cur: Point2DMm | null = null;

  onActivate(ctx: ToolContext): void {
    this.p0 = null;
    this.cur = null;
    ctx.setStatusMessage?.("Auxiliary View: click 2 points defining the reference edge angle");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    if (!this.p0) {
      this.p0 = { ...ev.worldMm };
      this.cur = { ...ev.worldMm };
      ctx.setStatusMessage?.("Auxiliary View: click second point on inclined edge");
      return;
    }
    const views = ctx.getViews?.() ?? [];
    const activeId = ctx.getActiveViewId?.() ?? 1;
    const parent = views.find((v) => v.id === activeId) ?? views[0];
    if (parent && Math.hypot(ev.worldMm.x - this.p0.x, ev.worldMm.y - this.p0.y) > 1e-3) {
      const ang = Math.atan2(ev.worldMm.y - this.p0.y, ev.worldMm.x - this.p0.x);
      const mat = computeAuxiliaryViewMatrix(parent.viewMatrix, ang);
      const pRect = ctx.getActiveViewRectMm?.() ?? parent.viewportRectMm ?? { x: 40, y: 80, width: 160, height: 110 };
      ctx.createDerivedView?.({
        sheetId: ctx.getActiveSheetId?.() ?? parent.sheetId,
        name: `Aux ${Math.round((ang * 180) / Math.PI)}°`,
        kind: "auxiliary",
        orientation: "custom",
        projectionTier: parent.projectionTier,
        displayStyle: parent.displayStyle ?? "wireframe_color",
        scale: parent.scale,
        originMm: { x: 0, y: 0 },
        viewMatrix: mat,
        zCut: { ...parent.zCut, enabled: false },
        parentViewId: parent.id,
        alignmentLocked: false,
        showLabel: true,
        showBorder: true,
        viewportRectMm: {
          x: pRect.x + pRect.width + 20,
          y: pRect.y + 10,
          width: Math.max(60, Math.min(160, pRect.width * 0.85)),
          height: Math.max(50, Math.min(120, pRect.height * 0.85)),
        },
      });
    }
    this.p0 = null;
    this.cur = null;
    ctx.requestRender?.();
  }

  onPointerMove(ev: PointerEventMm): void {
    if (this.p0) this.cur = { ...ev.worldMm };
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    if (!this.p0 || !this.cur) return [];
    return [{ p0: this.p0, p1: this.cur, rgba: 0xffd79606, dashed: true }];
  }
}

export class CenterMarkTool implements ICadTool {
  readonly id = "center_mark" as const;
  readonly label = "Center Mark";
  readonly shortcut = "";

  onActivate(ctx: ToolContext): void {
    ctx.setStatusMessage?.("Center Mark: click a hole center or point to place crosshair mark");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    ctx.addCenterMark?.({
      id: makeInvId("cm"),
      viewId: ctx.getActiveViewId?.() ?? 1,
      sheetId: ctx.getActiveSheetId?.(),
      layerId: ctx.getActiveLayerId?.() ?? 0,
      centerMm: { ...ev.worldMm },
      radiusMm: 800,
    });
    ctx.requestRender?.();
  }
}

export class CenterlineTool implements ICadTool {
  readonly id = "centerline" as const;
  readonly label = "Centerline";
  readonly shortcut = "";
  private p0: Point2DMm | null = null;
  private cur: Point2DMm | null = null;

  onActivate(ctx: ToolContext): void {
    this.p0 = null;
    this.cur = null;
    ctx.setStatusMessage?.("Centerline: click start point, then end point");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    if (!this.p0) {
      this.p0 = { ...ev.worldMm };
      this.cur = { ...ev.worldMm };
      return;
    }
    ctx.addCenterline?.({
      id: makeInvId("cl"),
      viewId: ctx.getActiveViewId?.() ?? 1,
      sheetId: ctx.getActiveSheetId?.(),
      layerId: ctx.getActiveLayerId?.() ?? 0,
      p0: this.p0,
      p1: { ...ev.worldMm },
    });
    this.p0 = null;
    this.cur = null;
    ctx.requestRender?.();
  }

  onPointerMove(ev: PointerEventMm): void {
    if (this.p0) this.cur = { ...ev.worldMm };
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    if (!this.p0 || !this.cur) return [];
    return [{ p0: this.p0, p1: this.cur, rgba: 0xffd79606, dashed: true }];
  }
}

export class TextNoteTool implements ICadTool {
  readonly id = "text_note" as const;
  readonly label = "Text Note";
  readonly shortcut = "Shift+T";

  onActivate(ctx: ToolContext): void {
    ctx.setStatusMessage?.("Text Note: click on sheet to place annotation note");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    const pos = ev.sheetMm ?? ev.worldMm;
    ctx.addTextNote?.({
      id: makeInvId("note"),
      sheetId: ctx.getActiveSheetId?.() ?? "sheet-1",
      layerId: ctx.getActiveLayerId?.() ?? 0,
      positionMm: { ...pos },
      text: "NOTE: Edit in Properties",
      fontSizeMm: 4.0,
      align: "left",
      boxed: false,
    });
    ctx.setStatusMessage?.("Placed text note — select it to edit text or drag to move");
    ctx.requestRender?.();
  }
}

export class LeaderNoteTool implements ICadTool {
  readonly id = "leader_note" as const;
  readonly label = "Leader Note";
  readonly shortcut = "";
  private arrowTip: Point2DMm | null = null;
  private cur: Point2DMm | null = null;

  onActivate(ctx: ToolContext): void {
    this.arrowTip = null;
    this.cur = null;
    const hint = "Leader Note: click arrow tip, then click elbow/text location (Esc=Cancel)";
    ctx.setStatusMessage?.(hint);
    ctx.setActiveToolHint?.(hint);
  }

  onDeactivate(ctx: ToolContext): void {
    this.arrowTip = null;
    this.cur = null;
    ctx.setActiveToolHint?.(null);
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    const pt = ev.sheetMm ?? ev.worldMm;
    if (!this.arrowTip) {
      this.arrowTip = { ...pt };
      this.cur = { ...pt };
      ctx.setStatusMessage?.("Leader Note: click elbow/text location");
      return;
    }
    const id = makeInvId("ldr");
    ctx.addLeaderNote?.({
      id,
      sheetId: ctx.getActiveSheetId?.() ?? "sheet-1",
      layerId: ctx.getActiveLayerId?.() ?? 0,
      arrowTipMm: this.arrowTip,
      elbowMm: { ...pt },
      text: "CALLOUT",
      fontSizeMm: 3.5,
      arrowStyle: "closed_filled",
    });
    ctx.selectTyped?.("leader_note", id);
    this.arrowTip = null;
    this.cur = null;
    ctx.requestRender?.();
  }

  onPointerMove(ev: PointerEventMm): void {
    if (this.arrowTip) this.cur = ev.sheetMm ?? ev.worldMm;
  }

  onKeyDown(ev: KeyEventInfo): boolean {
    if (ev.key === "Escape" && this.arrowTip) {
      this.arrowTip = null;
      this.cur = null;
      return true;
    }
    return false;
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    if (!this.arrowTip || !this.cur) return [];
    return [{ p0: this.arrowTip, p1: this.cur, rgba: 0xffd79606 }];
  }
}

function buildBoxFromPoints(pts: Point2DMm[]): { p0: Point2DMm; p1: Point2DMm } {
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  return {
    p0: { x: Math.min(...xs), y: Math.min(...ys) },
    p1: { x: Math.max(...xs), y: Math.max(...ys) },
  };
}

class BaseCloudTool implements ICadTool {
  readonly id: "revision_cloud" | "rev_cloud_reverse";
  readonly label: string;
  readonly shortcut: string;
  private readonly inverted: boolean;
  private readonly previewColor: number;
  private points: Point2DMm[] = [];
  private startScreen: { x: number; y: number } | null = null;
  private cur: Point2DMm | null = null;

  constructor(id: "revision_cloud" | "rev_cloud_reverse", label: string, shortcut: string, inverted: boolean) {
    this.id = id;
    this.label = label;
    this.shortcut = shortcut;
    this.inverted = inverted;
    this.previewColor = inverted ? 0xff4444ef : 0xff2626dc;
  }

  onActivate(ctx: ToolContext): void {
    this.points = [];
    this.startScreen = null;
    this.cur = null;
    const hint = this.inverted
      ? "Rev Cloud (In): drag box OR click polygon vertices (Enter/DblClick/RMB=Finish, Backspace=Undo)"
      : "Revision Cloud: drag box OR click polygon vertices (Enter/DblClick/RMB=Finish, Backspace=Undo)";
    ctx.setStatusMessage?.(hint);
    ctx.setActiveToolHint?.(hint);
  }

  onDeactivate(ctx: ToolContext): void {
    this.points = [];
    this.startScreen = null;
    this.cur = null;
    ctx.setActiveToolHint?.(null);
  }

  private commitPoints(pts: Point2DMm[], ctx: ToolContext): void {
    if (pts.length >= 2) {
      const box = buildBoxFromPoints(pts);
      const id = makeInvId(this.inverted ? "revcloud-in" : "revcloud");
      ctx.addRevisionCloud?.({
        id,
        sheetId: ctx.getActiveSheetId?.() ?? "sheet-1",
        layerId: ctx.getActiveLayerId?.() ?? 0,
        p0: box.p0,
        p1: box.p1,
        points: pts.map((p) => ({ ...p })),
        closed: pts.length >= 3,
        arcRadiusMm: 7,
        arcChordMm: 10,
        inverted: this.inverted,
        rgba: this.previewColor,
        label: this.inverted ? "REV IN" : "REV",
      });
      ctx.selectTyped?.("revision_cloud", id);
    }
    this.points = [];
    this.startScreen = null;
    this.cur = null;
    ctx.requestRender?.();
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button === 2) {
      if (this.points.length >= 2) this.commitPoints(this.points, ctx);
      return;
    }
    if (ev.button !== 0) return;
    const pt = ev.sheetMm ?? ev.worldMm;
    if (this.points.length === 0) {
      this.startScreen = { x: ev.screenX, y: ev.screenY };
    } else {
      this.startScreen = null;
    }
    this.points.push({ ...pt });
    this.cur = { ...pt };
    ctx.requestRender?.();
  }

  onPointerUp(ev: PointerEventMm, ctx: ToolContext): void {
    if (this.points.length === 1 && this.startScreen) {
      const dragPx = Math.hypot(ev.screenX - this.startScreen.x, ev.screenY - this.startScreen.y);
      if (dragPx > 8) {
        const a = this.points[0];
        const b = ev.sheetMm ?? ev.worldMm;
        const rectPts: Point2DMm[] = [
          { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) },
          { x: Math.max(a.x, b.x), y: Math.min(a.y, b.y) },
          { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) },
          { x: Math.min(a.x, b.x), y: Math.max(a.y, b.y) },
        ];
        if (Math.abs(b.x - a.x) > 1e-2 && Math.abs(b.y - a.y) > 1e-2) {
          this.commitPoints(rectPts, ctx);
          return;
        }
      }
      this.startScreen = null;
    }
  }

  onDoubleClick(_ev: PointerEventMm, ctx: ToolContext): void {
    if (this.points.length >= 2) {
      this.commitPoints(this.points, ctx);
    }
  }

  onPointerMove(ev: PointerEventMm): void {
    if (this.points.length > 0) this.cur = ev.sheetMm ?? ev.worldMm;
  }

  onKeyDown(ev: KeyEventInfo, ctx: ToolContext): boolean {
    if (this.points.length === 0) return false;
    if (ev.key === "Enter") {
      this.commitPoints(this.points, ctx);
      return true;
    }
    if (ev.key === "Backspace") {
      this.points.pop();
      return true;
    }
    if (ev.key === "Escape") {
      this.points = [];
      this.startScreen = null;
      this.cur = null;
      return true;
    }
    return false;
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    if (this.points.length === 0 || !this.cur) return [];
    if (this.points.length === 1 && this.startScreen) {
      const { x: x0, y: y0 } = this.points[0];
      const { x: x1, y: y1 } = this.cur;
      return [
        { p0: { x: x0, y: y0 }, p1: { x: x1, y: y0 }, rgba: this.previewColor, dashed: true },
        { p0: { x: x1, y: y0 }, p1: { x: x1, y: y1 }, rgba: this.previewColor, dashed: true },
        { p0: { x: x1, y: y1 }, p1: { x: x0, y: y1 }, rgba: this.previewColor, dashed: true },
        { p0: { x: x0, y: y1 }, p1: { x: x0, y: y0 }, rgba: this.previewColor, dashed: true },
      ];
    }
    const segs: ToolOverlaySegment[] = [];
    for (let i = 0; i + 1 < this.points.length; i++) {
      segs.push({ p0: this.points[i], p1: this.points[i + 1], rgba: this.previewColor });
    }
    segs.push({ p0: this.points[this.points.length - 1], p1: this.cur, rgba: this.previewColor, dashed: true });
    return segs;
  }
}

export class RevisionCloudTool extends BaseCloudTool {
  constructor() {
    super("revision_cloud", "Revision Cloud", "", false);
  }
}

export class ReverseCloudTool extends BaseCloudTool {
  constructor() {
    super("rev_cloud_reverse", "Rev Cloud (In)", "Shift+U", true);
  }
}

export class ChainDimensionTool implements ICadTool {
  readonly id = "dimension_chain" as const;
  readonly label = "Chain Dimension";
  readonly shortcut = "";
  private prevAnchor: Point2DMm | null = null;
  private cur: Point2DMm | null = null;

  onActivate(ctx: ToolContext): void {
    this.prevAnchor = null;
    this.cur = null;
    ctx.setStatusMessage?.("Chain Dimension: click first point, then click consecutive points (Esc to end)");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    if (!this.prevAnchor) {
      this.prevAnchor = { ...ev.worldMm };
      this.cur = { ...ev.worldMm };
      return;
    }
    const p0 = this.prevAnchor;
    const p1 = { ...ev.worldMm };
    const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    if (dist > 1e-3) {
      const mx = (p0.x + p1.x) * 0.5;
      const my = (p0.y + p1.y) * 0.5;
      const off = 12 / Math.max(ctx.getPxPerMm?.() ?? 0.02, 1e-5);
      ctx.addDimension?.({
        id: makeInvId("dim-chain"),
        viewId: ctx.getActiveViewId?.() ?? 1,
        layerId: ctx.getActiveLayerId?.() ?? 0,
        kind: "chain",
        anchorsMm: [p0, p1],
        textPositionMm: { x: mx, y: my + off * 0.2 },
        measuredValueMm: dist,
        precision: 1,
      });
      this.prevAnchor = p1;
      ctx.requestRender?.();
    }
  }

  onPointerMove(ev: PointerEventMm): void {
    if (this.prevAnchor) this.cur = { ...ev.worldMm };
  }

  onKeyDown(ev: KeyEventInfo): boolean {
    if (ev.key === "Escape" && this.prevAnchor) {
      this.prevAnchor = null;
      this.cur = null;
      return true;
    }
    return false;
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    if (!this.prevAnchor || !this.cur) return [];
    return [{ p0: this.prevAnchor, p1: this.cur, rgba: 0xff22c55e, dashed: true }];
  }
}

export class HoleCalloutTool implements ICadTool {
  readonly id = "hole_callout" as const;
  readonly label = "Hole Callout";
  readonly shortcut = "";
  private center: Point2DMm | null = null;
  private cur: Point2DMm | null = null;

  onActivate(ctx: ToolContext): void {
    this.center = null;
    this.cur = null;
    ctx.setStatusMessage?.("Hole Callout: click hole center/edge, then click callout text position");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    if (!this.center) {
      this.center = { ...ev.worldMm };
      this.cur = { ...ev.worldMm };
      ctx.setStatusMessage?.("Hole Callout: click callout label position");
      return;
    }
    ctx.addDimension?.({
      id: makeInvId("hole"),
      viewId: ctx.getActiveViewId?.() ?? 1,
      layerId: ctx.getActiveLayerId?.() ?? 0,
      kind: "hole_callout",
      anchorsMm: [this.center, { ...ev.worldMm }],
      textPositionMm: { ...ev.worldMm },
      measuredValueMm: 20,
      overrideText: "Ø20 THRU",
      precision: 1,
    });
    this.center = null;
    this.cur = null;
    ctx.requestRender?.();
  }

  onPointerMove(ev: PointerEventMm): void {
    if (this.center) this.cur = { ...ev.worldMm };
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    if (!this.center || !this.cur) return [];
    return [{ p0: this.center, p1: this.cur, rgba: 0xff0ea5e9 }];
  }
}

export class SketchSplineTool implements ICadTool {
  readonly id = "sketch_spline" as const;
  readonly label = "Spline";
  readonly shortcut = "";
  private pts: Point2DMm[] = [];
  private cur: Point2DMm | null = null;

  onActivate(ctx: ToolContext): void {
    this.pts = [];
    this.cur = null;
    ctx.setStatusMessage?.("Spline: click control points, press Enter to finish (Esc to cancel)");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    this.pts.push({ ...ev.worldMm });
    this.cur = { ...ev.worldMm };
    ctx.requestRender?.();
  }

  onPointerMove(ev: PointerEventMm): void {
    if (this.pts.length > 0) this.cur = { ...ev.worldMm };
  }

  onKeyDown(ev: KeyEventInfo, ctx: ToolContext): boolean {
    if (ev.key === "Enter" && this.pts.length >= 2) {
      ctx.addSketchEntity?.({
        kind: "spline",
        id: makeInvId("spl"),
        layerId: ctx.getActiveLayerId?.() ?? 0,
        viewId: ctx.getActiveViewId?.() ?? 1,
        controlPoints: [...this.pts],
        degree: Math.min(3, this.pts.length - 1),
      });
      this.pts = [];
      this.cur = null;
      ctx.requestRender?.();
      return true;
    }
    if (ev.key === "Escape" && this.pts.length > 0) {
      this.pts = [];
      this.cur = null;
      return true;
    }
    return false;
  }

  getPreviewAnnotations(): ToolPreviewAnnotation[] {
    if (this.pts.length === 0) return [];
    const all = this.cur ? [...this.pts, this.cur] : this.pts;
    return [{ kind: "polyline", points: all, rgba: 0xffd79606, dashed: true }];
  }
}
