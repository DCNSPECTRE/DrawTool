import type { Point2DMm } from "@/types/cad";
import { buildRevisionCloudGeometry } from "@/engine/annotationGeometry";
import type {
  ICadTool,
  KeyEventInfo,
  PointerEventMm,
  ToolContext,
  ToolOverlaySegment,
  ToolPreviewAnnotation,
} from "@/types/tools";

let annIdCounter = 1;
function makeAnnId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${(annIdCounter++).toString(36)}`;
}

function makeRectPoints(a: Point2DMm, b: Point2DMm): Point2DMm[] {
  const x0 = Math.min(a.x, b.x);
  const x1 = Math.max(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const y1 = Math.max(a.y, b.y);
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
}

class BaseRevisionCloudTool implements ICadTool {
  readonly id: "rev_cloud" | "rev_cloud_reverse";
  readonly label: string;
  readonly shortcut: string;
  readonly inverted: boolean;

  private points: Point2DMm[] = [];
  private current: Point2DMm | null = null;
  private dragStart: Point2DMm | null = null;
  private dragStartScreen: { x: number; y: number } | null = null;

  constructor(inverted: boolean) {
    this.inverted = inverted;
    this.id = inverted ? "rev_cloud_reverse" : "rev_cloud";
    this.label = inverted ? "Rev Cloud" : "Cloud";
    this.shortcut = inverted ? "Shift+U" : "U";
  }

  private chordMm(ctx?: ToolContext): number {
    const pxPerMm = Math.max(ctx?.getPxPerMm?.() ?? 0.05, 1e-5);
    return Math.max(4, 18 / pxPerMm);
  }

  private hintText(): string {
    return `${this.label}: drag a box or click vertices · Double-Click/Enter=Close · Backspace=Undo pt · Esc=Cancel`;
  }

  onActivate(ctx: ToolContext): void {
    this.points = [];
    this.current = null;
    this.dragStart = null;
    this.dragStartScreen = null;
    ctx.setStatusMessage?.(this.hintText());
    ctx.setActiveToolHint?.(this.hintText());
  }

  onDeactivate(ctx: ToolContext): void {
    this.points = [];
    this.current = null;
    this.dragStart = null;
    this.dragStartScreen = null;
    ctx.setActiveToolHint?.(null);
  }

  private commitPoints(pts: Point2DMm[], closed: boolean, ctx: ToolContext): void {
    if (pts.length >= 2) {
      const id = makeAnnId(this.inverted ? "rcloud" : "cloud");
      ctx.addRevisionCloud?.({
        id,
        sheetId: ctx.getActiveSheetId?.(),
        viewId: ctx.getActiveViewId?.(),
        layerId: ctx.getActiveLayerId?.() ?? 0,
        points: pts.map((p) => ({ x: p.x, y: p.y })),
        closed: closed && pts.length >= 3,
        arcChordMm: this.chordMm(ctx),
        inverted: this.inverted,
        rgba: this.inverted ? 0xff4444ef : 0xff1673f9,
      });
      ctx.selectTyped?.("rev_cloud", id);
    }
    this.points = [];
    this.current = null;
    this.dragStart = null;
    this.dragStartScreen = null;
    ctx.requestRender?.();
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button === 2) {
      this.commitPoints(this.points, this.points.length >= 3, ctx);
      return;
    }
    if (ev.button !== 0) return;

    if (this.points.length === 0) {
      this.dragStart = { ...ev.worldMm };
      this.dragStartScreen = { x: ev.screenX, y: ev.screenY };
    }
    // Avoid duplicating exact same point on double-click second pointerDown
    const last = this.points[this.points.length - 1];
    if (!last || Math.hypot(ev.worldMm.x - last.x, ev.worldMm.y - last.y) > 1e-4) {
      this.points.push({ ...ev.worldMm });
    }
    this.current = { ...ev.worldMm };
  }

  onPointerMove(ev: PointerEventMm): void {
    if (this.points.length === 0) return;
    this.current = { ...ev.worldMm };
  }

  onPointerUp(ev: PointerEventMm, ctx: ToolContext): void {
    if (!this.dragStart || !this.dragStartScreen) return;
    const distPx = Math.hypot(
      ev.screenX - this.dragStartScreen.x,
      ev.screenY - this.dragStartScreen.y
    );
    const start = this.dragStart;
    this.dragStart = null;
    this.dragStartScreen = null;
    // If user dragged out a rectangle (> 8px) on the very first click, commit a closed rectangular cloud!
    if (this.points.length === 1 && distPx > 8) {
      const rect = makeRectPoints(start, ev.worldMm);
      this.commitPoints(rect, true, ctx);
    }
  }

  onDoubleClick(_ev: PointerEventMm, ctx: ToolContext): void {
    if (this.points.length >= 2) {
      this.commitPoints(this.points, this.points.length >= 3, ctx);
    }
  }

  onKeyDown(ev: KeyEventInfo, ctx: ToolContext): boolean {
    if (this.points.length === 0) return false;
    if (ev.key === "Enter") {
      this.commitPoints(this.points, this.points.length >= 3, ctx);
      return true;
    }
    if (ev.key === "Backspace") {
      this.points.pop();
      return true;
    }
    if (ev.key === "Escape") {
      this.points = [];
      this.current = null;
      this.dragStart = null;
      this.dragStartScreen = null;
      return true;
    }
    return false;
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    return [];
  }

  getPreviewAnnotations(): ToolPreviewAnnotation[] {
    if (this.points.length === 0 || !this.current) return [];
    const color = this.inverted ? 0xff4444ef : 0xff1673f9;
    if (this.dragStart && this.points.length === 1) {
      const rect = makeRectPoints(this.dragStart, this.current);
      const geom = buildRevisionCloudGeometry({
        points: rect,
        closed: true,
        arcChordMm: Math.max(4, Math.hypot(this.current.x - this.dragStart.x, this.current.y - this.dragStart.y) / 10),
        inverted: this.inverted,
      });
      return [
        { kind: "polyline", points: geom.sampledPolyline, closed: true, rgba: color },
      ];
    }
    const pts = [...this.points, this.current];
    const chord = Math.max(
      4,
      Math.hypot(
        pts[pts.length - 1].x - pts[0].x,
        pts[pts.length - 1].y - pts[0].y
      ) / 10
    );
    const geom = buildRevisionCloudGeometry({
      points: pts,
      closed: pts.length >= 3,
      arcChordMm: chord,
      inverted: this.inverted,
    });
    return [
      { kind: "polyline", points: geom.sampledPolyline, closed: false, rgba: color },
    ];
  }
}

export class RevisionCloudTool extends BaseRevisionCloudTool {
  constructor() {
    super(false);
  }
}

export class ReverseCloudTool extends BaseRevisionCloudTool {
  constructor() {
    super(true);
  }
}

export class LeaderNoteTool implements ICadTool {
  readonly id = "leader_note" as const;
  readonly label = "Leader Note";
  readonly shortcut = "N";
  private target: Point2DMm | null = null;
  private current: Point2DMm | null = null;

  onActivate(ctx: ToolContext): void {
    this.target = null;
    this.current = null;
    const hint = "Leader Note: click arrow target point, then note position (Esc=Cancel)";
    ctx.setStatusMessage?.(hint);
    ctx.setActiveToolHint?.(hint);
  }

  onDeactivate(ctx: ToolContext): void {
    this.target = null;
    this.current = null;
    ctx.setActiveToolHint?.(null);
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    if (!this.target) {
      this.target = { ...ev.worldMm };
      this.current = { ...ev.worldMm };
      const hint = "Leader Note: click text landing position";
      ctx.setStatusMessage?.(hint);
      ctx.setActiveToolHint?.(hint);
      return;
    }
    const pxPerMm = Math.max(ctx.getPxPerMm?.() ?? 0.05, 1e-5);
    const fontSizeMm = Math.max(3, 13 / pxPerMm);
    const id = makeAnnId("note");
    ctx.addLeaderNote?.({
      id,
      sheetId: ctx.getActiveSheetId?.(),
      viewId: ctx.getActiveViewId?.(),
      layerId: ctx.getActiveLayerId?.() ?? 0,
      targetMm: this.target,
      textPositionMm: { ...ev.worldMm },
      text: "NOTE",
      fontSizeMm,
      arrowStyle: "closed_filled",
      hasLeader: true,
    });
    ctx.selectTyped?.("leader_note", id);
    ctx.setStatusMessage?.("Leader Note placed — edit text in Properties panel");
    this.target = null;
    this.current = null;
    ctx.requestRender?.();
  }

  onPointerMove(ev: PointerEventMm): void {
    if (!this.target) return;
    this.current = { ...ev.worldMm };
  }

  onKeyDown(ev: KeyEventInfo): boolean {
    if (ev.key === "Escape" && this.target) {
      this.target = null;
      this.current = null;
      return true;
    }
    return false;
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    if (!this.target || !this.current) return [];
    return [{ p0: this.target, p1: this.current, rgba: 0xff22d3ee, dashed: true }];
  }

  getPreviewAnnotations(): ToolPreviewAnnotation[] {
    if (!this.target || !this.current) return [];
    return [{ kind: "text", positionMm: this.current, text: "NOTE", rgba: 0xff22d3ee }];
  }
}

export class TextNoteTool implements ICadTool {
  readonly id = "text_note" as const;
  readonly label = "Text Note";
  readonly shortcut = "Shift+N";

  onActivate(ctx: ToolContext): void {
    const hint = "Text Note: click where to place text (edit in Properties panel)";
    ctx.setStatusMessage?.(hint);
    ctx.setActiveToolHint?.(hint);
  }

  onDeactivate(ctx: ToolContext): void {
    ctx.setActiveToolHint?.(null);
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    const pxPerMm = Math.max(ctx.getPxPerMm?.() ?? 0.05, 1e-5);
    const fontSizeMm = Math.max(3, 13 / pxPerMm);
    const id = makeAnnId("text");
    ctx.addLeaderNote?.({
      id,
      sheetId: ctx.getActiveSheetId?.(),
      viewId: ctx.getActiveViewId?.(),
      layerId: ctx.getActiveLayerId?.() ?? 0,
      targetMm: { ...ev.worldMm },
      textPositionMm: { ...ev.worldMm },
      text: "TEXT NOTE",
      fontSizeMm,
      arrowStyle: "none",
      hasLeader: false,
    });
    ctx.selectTyped?.("leader_note", id);
    ctx.setStatusMessage?.("Text Note placed — edit text in Properties panel");
    ctx.requestRender?.();
  }
}
