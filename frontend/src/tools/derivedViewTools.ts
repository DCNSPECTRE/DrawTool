import { buildSectionViewMatrix } from "@/engine/derivedViewGeometry";
import {
  computeDetailFrameSizeForScale,
  computeViewFrameSizeForScale,
} from "@/engine/sheetLayout";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import type { DrawingView, Point2DMm, ViewDisplayStyle } from "@/types/cad";
import type {
  ICadTool,
  KeyEventInfo,
  PointerEventMm,
  ToolContext,
  ToolOverlaySegment,
  ToolPreviewAnnotation,
} from "@/types/tools";

function nextDerivedLabel(views: readonly DrawingView[]): string {
  const used = new Set(views.map((v) => v.label).filter(Boolean));
  for (let i = 0; i < 26; i++) {
    const ch = String.fromCharCode(65 + i);
    if (!used.has(ch)) return ch;
  }
  return `V${views.length + 1}`;
}

function dedupConsecutivePts(pts: readonly Point2DMm[], eps = 1e-3): Point2DMm[] {
  const out: Point2DMm[] = [];
  for (const p of pts) {
    if (
      out.length === 0 ||
      Math.hypot(p.x - out[out.length - 1].x, p.y - out[out.length - 1].y) > eps
    ) {
      out.push({ ...p });
    }
  }
  return out;
}

export class SectionViewTool implements ICadTool {
  readonly id = "section_view" as const;
  readonly label = "Section";
  readonly shortcut = "X";

  private phase: "draw" | "place" = "draw";
  private points: Point2DMm[] = [];
  private cutSheetPoints: Point2DMm[] = [];
  private current: Point2DMm | null = null;
  private placeSheetMm: Point2DMm | null = null;
  private pendingLabel = "A";
  private pendingParent: DrawingView | null = null;
  private pendingParentRect: { x: number; y: number; width: number; height: number } | null = null;
  private pendingFlip = false;
  private lastAutoSide: boolean | null = null;
  private lastShiftKey = false;
  private pendingBbox: readonly [number, number, number, number] | null = null;

  onActivate(ctx: ToolContext): void {
    this.reset(ctx);
    ctx.setStatusMessage?.("Section: click 2+ cutting plane points (Enter/RMB=Next, Esc=Cancel)");
  }

  onDeactivate(): void {
    if (this.phase === "place") {
      useViewportStore.getState().setPendingViewPlacement(null);
    }
    this.phase = "draw";
    this.points = [];
    this.cutSheetPoints = [];
    this.current = null;
    this.placeSheetMm = null;
    this.pendingParent = null;
    this.pendingParentRect = null;
    this.lastAutoSide = null;
    this.lastShiftKey = false;
  }

  private reset(ctx?: ToolContext): void {
    if (useViewportStore.getState().pendingViewPlacement?.kind === "section") {
      useViewportStore.getState().setPendingViewPlacement(null);
    }
    this.phase = "draw";
    this.points = [];
    this.cutSheetPoints = [];
    this.current = null;
    this.placeSheetMm = null;
    this.pendingParent = null;
    this.pendingParentRect = null;
    this.pendingFlip = false;
    this.lastAutoSide = null;
    this.lastShiftKey = false;
    ctx?.requestRender?.();
  }

  private getSnappedSectionPlacement(ptSheet: Point2DMm): {
    center: Point2DMm;
    alignmentLocked: boolean;
    projectionDirection?: "above" | "below" | "left" | "right";
  } {
    const pRect = this.pendingParent?.viewportRectMm ?? this.pendingParentRect;
    if (this.points.length !== 2 || !pRect || this.lastShiftKey) {
      return { center: ptSheet, alignmentLocked: false };
    }
    const orientPts = this.cutSheetPoints.length === 2 ? this.cutSheetPoints : this.points;
    const p0 = orientPts[0];
    const p1 = orientPts[1];
    const dx = Math.abs(p1.x - p0.x);
    const dy = Math.abs(p1.y - p0.y);
    const pcx = pRect.x + pRect.width * 0.5;
    const pcy = pRect.y + pRect.height * 0.5;
    if (dx >= dy) {
      return {
        center: { x: pcx, y: ptSheet.y },
        alignmentLocked: true,
        projectionDirection: ptSheet.y >= pcy ? "above" : "below",
      };
    }
    return {
      center: { x: ptSheet.x, y: pcy },
      alignmentLocked: true,
      projectionDirection: ptSheet.x >= pcx ? "right" : "left",
    };
  }

  private finishCuttingPlane(ctx: ToolContext, evSheetMm?: Point2DMm): void {
    this.points = dedupConsecutivePts(this.points);
    this.cutSheetPoints = dedupConsecutivePts(this.cutSheetPoints);
    if (this.points.length < 2) {
      this.reset(ctx);
      return;
    }
    const { doc } = useDocumentStore.getState();
    const parentId = ctx.getActiveViewId?.() ?? doc.activeViewId;
    const parent = doc.views.find((v) => v.id === parentId) ?? doc.views[0];
    const label = nextDerivedLabel(doc.views);
    const sectionMatrix = buildSectionViewMatrix(
      parent?.viewMatrix ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      this.points,
      false
    );

    const isSheet = ctx.getWorkspaceMode?.() === "sheet" && Boolean(evSheetMm || this.cutSheetPoints.length >= 2);
    if (!isSheet) {
      ctx.createDerivedView?.({
        sheetId: ctx.getActiveSheetId?.() ?? doc.activeSheetId,
        name: `Section ${label}-${label}`,
        label,
        kind: this.points.length > 2 ? "section_offset" : "section_full",
        orientation: "custom",
        projectionTier: parent?.projectionTier ?? "FastPreview",
        scale: parent?.scale ?? 0.01,
        originMm: { x: 0, y: 0 },
        viewMatrix: sectionMatrix,
        zCut: parent?.zCut
          ? { ...parent.zCut, enabled: false }
          : {
              enabled: false,
              zMinMm: 0,
              zMaxMm: 1000,
              cutFillHatchPattern: "ANSI31",
              cutFillRgba: 0xffb8a394,
            },
        parentViewId: parent?.id,
        cuttingPlanePolyline: [...this.points],
        sectionFlip: false,
      });
      this.reset(ctx);
      return;
    }

    // Enter Inventor Step 3: Place section view interactively on the sheet
    this.phase = "place";
    this.pendingLabel = label;
    this.pendingParent = parent ?? null;
    this.pendingParentRect = parent?.viewportRectMm ?? ctx.getActiveViewRectMm?.() ?? null;
    this.pendingFlip = false;
    this.lastAutoSide = null;
    this.pendingBbox = ctx.getModelBbox2d?.(parent?.id) ?? null;
    this.placeSheetMm = evSheetMm ?? this.cutSheetPoints[this.cutSheetPoints.length - 1] ?? { x: 200, y: 200 };
    useViewportStore.getState().setPendingViewPlacement({
      kind: "section",
      parentViewId: parent?.id ?? 1,
      label,
      scale: parent?.scale ?? 0.01,
      displayStyle: parent?.displayStyle ?? "wireframe_no_hidden_bw",
      sectionFlip: false,
    });
    ctx.setStatusMessage?.(`Section ${label}-${label}: move cursor to choose side & click to place (Shift=Free, Esc=Cancel)`);
    ctx.requestRender?.();
  }

  private placeView(ctx: ToolContext, ptSheet: Point2DMm): void {
    const { doc } = useDocumentStore.getState();
    const pending = useViewportStore.getState().pendingViewPlacement;
    const parent = this.pendingParent ?? doc.views.find((v) => v.id === doc.activeViewId) ?? doc.views[0];
    const scale = pending?.scale ?? parent?.scale ?? 0.01;
    const style: ViewDisplayStyle = pending?.displayStyle ?? parent?.displayStyle ?? "wireframe_no_hidden_bw";
    const flip = pending?.sectionFlip ?? this.pendingFlip;
    const sz = this.pendingBbox
      ? computeViewFrameSizeForScale(this.pendingBbox, scale, 48)
      : { width: 120, height: 84 };
    const sectionMatrix = buildSectionViewMatrix(
      parent?.viewMatrix ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      this.points,
      flip
    );
    const placed = this.getSnappedSectionPlacement(ptSheet);
    ctx.createDerivedView?.({
      sheetId: ctx.getActiveSheetId?.() ?? doc.activeSheetId,
      name: `Section ${this.pendingLabel}-${this.pendingLabel}`,
      label: this.pendingLabel,
      kind: this.points.length > 2 ? "section_offset" : "section_full",
      orientation: "custom",
      projectionTier: parent?.projectionTier ?? "FastPreview",
      displayStyle: style,
      scale,
      originMm: { x: 0, y: 0 },
      viewMatrix: sectionMatrix,
      zCut: parent?.zCut
        ? { ...parent.zCut, enabled: false }
        : {
            enabled: false,
            zMinMm: 0,
            zMaxMm: 1000,
            cutFillHatchPattern: "ANSI31",
            cutFillRgba: 0xffb8a394,
          },
      parentViewId: parent?.id,
      cuttingPlanePolyline: [...this.points],
      sectionFlip: flip,
      alignmentLocked: placed.alignmentLocked,
      ...(placed.projectionDirection ? { projectionDirection: placed.projectionDirection } : {}),
      showLabel: true,
      showZoneRef: true,
      showBorder: false,
      viewportRectMm: {
        x: Number((placed.center.x - sz.width * 0.5).toFixed(2)),
        y: Number((placed.center.y - sz.height * 0.5).toFixed(2)),
        width: sz.width,
        height: sz.height,
      },
    });
    this.reset(ctx);
    ctx.setActiveTool?.("select");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    this.lastShiftKey = ev.shiftKey;
    if (this.phase === "place") {
      if (ev.button === 2) {
        this.reset(ctx);
        return;
      }
      if (ev.button === 0) {
        this.placeView(ctx, ev.sheetMm ?? ev.worldMm);
      }
      return;
    }

    if (ev.button === 2) {
      this.finishCuttingPlane(ctx, ev.sheetMm);
      return;
    }
    if (ev.button !== 0) return;
    // Ignore accidental double-click micro-drift (< 2.5 mm on sheet) so 2-point cuts stay section_full
    if (this.cutSheetPoints.length >= 2 && ev.sheetMm) {
      const prevSheet = this.cutSheetPoints[this.cutSheetPoints.length - 1];
      if (Math.hypot(ev.sheetMm.x - prevSheet.x, ev.sheetMm.y - prevSheet.y) < 2.5) {
        return;
      }
    }
    const last = this.points[this.points.length - 1];
    if (!last || Math.hypot(ev.worldMm.x - last.x, ev.worldMm.y - last.y) > 1e-3) {
      this.points.push({ ...ev.worldMm });
      if (ev.sheetMm) this.cutSheetPoints.push({ ...ev.sheetMm });
    }
    this.current = { ...ev.worldMm };
    if (this.points.length === 1) {
      ctx.setStatusMessage?.("Section: click next cutting plane point (Enter/DblClick/RMB=Place View)");
    }
  }

  onPointerMove(ev: PointerEventMm): void {
    this.lastShiftKey = ev.shiftKey;
    if (this.phase === "place") {
      const pt = ev.sheetMm ?? ev.worldMm;
      this.placeSheetMm = { ...pt };
      if (this.cutSheetPoints.length >= 2) {
        const s = this.cutSheetPoints[0];
        const e = this.cutSheetPoints[this.cutSheetPoints.length - 1];
        const cross = (pt.x - s.x) * (e.y - s.y) - (pt.y - s.y) * (e.x - s.x);
        const side = cross < 0;
        if (side !== this.lastAutoSide) {
          this.lastAutoSide = side;
          this.pendingFlip = side;
          useViewportStore.getState().patchPendingViewPlacement({ sectionFlip: side });
        }
      }
      return;
    }
    if (this.points.length === 0) return;
    this.current = { ...ev.worldMm };
  }

  onKeyDown(ev: KeyEventInfo, ctx: ToolContext): boolean {
    if (ev.key === "Escape" && (this.points.length > 0 || this.phase === "place")) {
      this.reset(ctx);
      return true;
    }
    if (this.phase === "place") return false;
    if (this.points.length === 0) return false;
    if (ev.key === "Enter") {
      this.finishCuttingPlane(ctx);
      return true;
    }
    if (ev.key === "Backspace") {
      this.points.pop();
      this.cutSheetPoints.pop();
      return true;
    }
    return false;
  }

  onDoubleClick(ev: PointerEventMm, ctx: ToolContext): void {
    if (this.phase === "draw" && this.points.length >= 2) {
      this.finishCuttingPlane(ctx, ev.sheetMm);
    }
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    const segs: ToolOverlaySegment[] = [];
    for (let i = 0; i + 1 < this.points.length; i++) {
      segs.push({ p0: this.points[i], p1: this.points[i + 1], rgba: 0xff2a170f, dashed: true });
    }
    if (this.phase === "draw" && this.points.length > 0 && this.current) {
      segs.push({
        p0: this.points[this.points.length - 1],
        p1: this.current,
        rgba: 0xff2a170f,
        dashed: true,
      });
    }
    return segs;
  }

  getPreviewAnnotations(): ToolPreviewAnnotation[] {
    if (this.phase !== "place" || !this.placeSheetMm) return [];
    const pending = useViewportStore.getState().pendingViewPlacement;
    const scale = pending?.scale ?? this.pendingParent?.scale ?? 0.01;
    const flip = pending?.sectionFlip ?? this.pendingFlip;
    const sz = this.pendingBbox
      ? computeViewFrameSizeForScale(this.pendingBbox, scale, 48)
      : { width: 120, height: 84 };
    const hw = sz.width * 0.5;
    const hh = sz.height * 0.5;
    const placed = this.getSnappedSectionPlacement(this.placeSheetMm);
    const c = placed.center;
    const annotations: ToolPreviewAnnotation[] = [];

    // Live cutting-plane line + directional arrows preview on the parent view
    if (this.cutSheetPoints.length >= 2) {
      annotations.push({
        kind: "polyline",
        space: "sheet",
        closed: false,
        dashed: true,
        rgba: 0xff2a170f,
        points: this.cutSheetPoints.map((p) => ({ ...p })),
      });
      const makeArrow = (pt: Point2DMm, other: Point2DMm, isStart: boolean) => {
        const dx = isStart ? other.x - pt.x : pt.x - other.x;
        const dy = isStart ? other.y - pt.y : pt.y - other.y;
        const len = Math.max(Math.hypot(dx, dy), 1e-6);
        const ux = dx / len;
        const uy = dy / len;
        const nx = -uy * (flip ? -1 : 1);
        const ny = ux * (flip ? -1 : 1);
        const tickLen = Math.max(8, Math.min(18, len * 0.14));
        const arrowLen = tickLen * 0.55;
        const arrowW = tickLen * 0.25;
        const tip = { x: pt.x + nx * tickLen, y: pt.y + ny * tickLen };
        annotations.push(
          {
            kind: "polyline",
            space: "sheet",
            closed: false,
            rgba: 0xff2a170f,
            points: [{ ...pt }, tip],
          },
          {
            kind: "polyline",
            space: "sheet",
            closed: true,
            rgba: 0xff2a170f,
            fillRgba: 0xff2a170f,
            points: [
              tip,
              { x: tip.x - nx * arrowLen + ux * arrowW, y: tip.y - ny * arrowLen + uy * arrowW },
              { x: tip.x - nx * arrowLen - ux * arrowW, y: tip.y - ny * arrowLen - uy * arrowW },
            ],
          }
        );
      };
      makeArrow(this.cutSheetPoints[0], this.cutSheetPoints[1], true);
      makeArrow(
        this.cutSheetPoints[this.cutSheetPoints.length - 1],
        this.cutSheetPoints[this.cutSheetPoints.length - 2],
        false
      );
    }

    const pRect = this.pendingParent?.viewportRectMm ?? this.pendingParentRect;
    if (placed.alignmentLocked && pRect) {
      annotations.push({
        kind: "polyline",
        space: "sheet",
        closed: false,
        dashed: true,
        rgba: 0xffeb6325,
        points: [
          { x: pRect.x + pRect.width * 0.5, y: pRect.y + pRect.height * 0.5 },
          c,
        ],
      });
    }
    annotations.push(
      {
        kind: "polyline",
        space: "sheet",
        closed: true,
        dashed: true,
        rgba: 0xff2a170f,
        fillRgba: 0x180f172a,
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
        text: `SECTION ${this.pendingLabel}-${this.pendingLabel}`,
        fontSizeMm: 3.5,
        rgba: 0xff2a170f,
      }
    );
    return annotations;
  }
}

export class DetailViewTool implements ICadTool {
  readonly id = "detail_view" as const;
  readonly label = "Detail";
  readonly shortcut = "T";

  private phase: "center" | "radius" | "place" = "center";
  private center: Point2DMm | null = null;
  private radiusMm = 0;
  private current: Point2DMm | null = null;
  private placeSheetMm: Point2DMm | null = null;
  private pendingLabel = "B";
  private pendingParent: DrawingView | null = null;

  onActivate(ctx: ToolContext): void {
    this.reset(ctx);
    ctx.setStatusMessage?.("Detail: click center of detail circle (Esc=Cancel)");
  }

  onDeactivate(): void {
    if (this.phase === "place") {
      useViewportStore.getState().setPendingViewPlacement(null);
    }
    this.phase = "center";
    this.center = null;
    this.current = null;
    this.placeSheetMm = null;
    this.pendingParent = null;
  }

  private reset(ctx?: ToolContext): void {
    if (useViewportStore.getState().pendingViewPlacement?.kind === "detail") {
      useViewportStore.getState().setPendingViewPlacement(null);
    }
    this.phase = "center";
    this.center = null;
    this.radiusMm = 0;
    this.current = null;
    this.placeSheetMm = null;
    this.pendingParent = null;
    ctx?.requestRender?.();
  }

  private placeDetailView(ctx: ToolContext, ptSheet: Point2DMm): void {
    const { doc } = useDocumentStore.getState();
    const pending = useViewportStore.getState().pendingViewPlacement;
    const parent = this.pendingParent ?? doc.views.find((v) => v.id === doc.activeViewId) ?? doc.views[0];
    const scale = pending?.scale ?? (parent?.scale ?? 0.01) * 2;
    const style: ViewDisplayStyle = pending?.displayStyle ?? "shaded_color";
    const boundary = pending?.detailBoundaryStyle ?? "circle";
    const { width: diamMm } = computeDetailFrameSizeForScale(this.radiusMm, scale, 20);

    const inheritedBreak =
      parent?.breakAxis && parent.breakIntervals && parent.breakIntervals.length > 0
        ? {
            breakAxis: parent.breakAxis,
            breakIntervals: parent.breakIntervals.map((iv) => ({ ...iv })),
            breakGapMm: parent.breakGapMm,
          }
        : {};

    ctx.createDerivedView?.({
      sheetId: ctx.getActiveSheetId?.() ?? doc.activeSheetId,
      name: `Detail ${this.pendingLabel}`,
      label: this.pendingLabel,
      kind: "detail",
      orientation: parent?.orientation ?? "custom",
      projectionTier: parent?.projectionTier ?? "FastPreview",
      displayStyle: style,
      detailBoundaryStyle: boundary,
      rotationDeg: parent?.rotationDeg,
      scale,
      originMm: { x: 0, y: 0 },
      viewMatrix: parent?.viewMatrix ? [...parent.viewMatrix] : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      zCut: parent?.zCut
        ? { ...parent.zCut }
        : {
            enabled: false,
            zMinMm: 0,
            zMaxMm: 1000,
            cutFillHatchPattern: "ANSI31",
            cutFillRgba: 0xffb8a394,
          },
      parentViewId: parent?.id,
      detailCenterMm: this.center ?? undefined,
      detailRadiusMm: this.radiusMm,
      ...inheritedBreak,
      showLabel: true,
      showZoneRef: true,
      showBorder: false,
      viewportRectMm: {
        x: Number((ptSheet.x - diamMm * 0.5).toFixed(2)),
        y: Number((ptSheet.y - diamMm * 0.5).toFixed(2)),
        width: Number(diamMm.toFixed(2)),
        height: Number(diamMm.toFixed(2)),
      },
    });
    this.reset(ctx);
    ctx.setActiveTool?.("select");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (this.phase === "place") {
      if (ev.button === 2) {
        this.reset(ctx);
        return;
      }
      if (ev.button === 0) {
        this.placeDetailView(ctx, ev.sheetMm ?? ev.worldMm);
      }
      return;
    }

    if (ev.button !== 0) return;
    if (this.phase === "center" || !this.center) {
      const { doc } = useDocumentStore.getState();
      const parentId = ctx.getActiveViewId?.() ?? doc.activeViewId;
      this.pendingParent = doc.views.find((v) => v.id === parentId) ?? doc.views[0] ?? null;
      this.center = { ...ev.worldMm };
      this.current = { ...ev.worldMm };
      this.phase = "radius";
      ctx.setStatusMessage?.("Detail: click edge to define detail radius");
      return;
    }
    const radiusMm = Math.hypot(ev.worldMm.x - this.center.x, ev.worldMm.y - this.center.y);
    if (radiusMm > 1e-3) {
      const { doc } = useDocumentStore.getState();
      const parentId = ctx.getActiveViewId?.() ?? doc.activeViewId;
      const parent = this.pendingParent ?? doc.views.find((v) => v.id === parentId) ?? doc.views[0];
      const label = nextDerivedLabel(doc.views);
      const isSheet = ctx.getWorkspaceMode?.() === "sheet" && Boolean(ev.sheetMm);

      if (!isSheet) {
        const inheritedBreak =
          parent?.breakAxis && parent.breakIntervals && parent.breakIntervals.length > 0
            ? {
                breakAxis: parent.breakAxis,
                breakIntervals: parent.breakIntervals.map((iv) => ({ ...iv })),
                breakGapMm: parent.breakGapMm,
              }
            : {};
        ctx.createDerivedView?.({
          sheetId: ctx.getActiveSheetId?.() ?? doc.activeSheetId,
          name: `Detail ${label}`,
          label,
          kind: "detail",
          orientation: parent?.orientation ?? "custom",
          projectionTier: parent?.projectionTier ?? "FastPreview",
          rotationDeg: parent?.rotationDeg,
          scale: (parent?.scale ?? 0.01) * 2,
          originMm: { x: 0, y: 0 },
          viewMatrix: parent?.viewMatrix ? [...parent.viewMatrix] : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
          zCut: parent?.zCut
            ? { ...parent.zCut }
            : {
                enabled: false,
                zMinMm: 0,
                zMaxMm: 1000,
                cutFillHatchPattern: "ANSI31",
                cutFillRgba: 0xffb8a394,
              },
          parentViewId: parent?.id,
          detailCenterMm: this.center,
          detailRadiusMm: radiusMm,
          ...inheritedBreak,
        });
        this.reset(ctx);
        return;
      }

      // Enter Inventor Step 3: Place circular Shaded+Edges Detail view
      this.radiusMm = radiusMm;
      this.pendingLabel = label;
      this.pendingParent = parent ?? null;
      this.phase = "place";
      this.placeSheetMm = ev.sheetMm ? { ...ev.sheetMm } : { x: 200, y: 200 };
      const defaultScale = Math.min(1, Math.max(0.005, (parent?.scale ?? 0.01) * 2));
      useViewportStore.getState().setPendingViewPlacement({
        kind: "detail",
        parentViewId: parent?.id ?? 1,
        label,
        scale: defaultScale,
        displayStyle: "shaded_color",
        detailBoundaryStyle: "circle",
      });
      ctx.setStatusMessage?.(`Detail ${label}: move cursor and click on sheet to place (Esc=Cancel)`);
      ctx.requestRender?.();
    } else {
      this.reset(ctx);
    }
  }

  onPointerMove(ev: PointerEventMm): void {
    if (this.phase === "place") {
      this.placeSheetMm = ev.sheetMm ? { ...ev.sheetMm } : { ...ev.worldMm };
      return;
    }
    if (!this.center) return;
    this.current = { ...ev.worldMm };
  }

  onKeyDown(ev: KeyEventInfo, ctx: ToolContext): boolean {
    if (ev.key === "Escape" && (this.center || this.phase === "place")) {
      this.reset(ctx);
      return true;
    }
    return false;
  }

  getPreviewAnnotations(): ToolPreviewAnnotation[] {
    if (this.phase === "place" && this.placeSheetMm) {
      const pending = useViewportStore.getState().pendingViewPlacement;
      const scale = pending?.scale ?? (this.pendingParent?.scale ?? 0.01) * 2;
      const boundary = pending?.detailBoundaryStyle ?? "circle";
      const rSheet = computeDetailFrameSizeForScale(this.radiusMm, scale, 20).width * 0.5;
      const c = this.placeSheetMm;
      if (boundary === "rectangle") {
        return [
          {
            kind: "polyline",
            space: "sheet",
            closed: true,
            dashed: true,
            rgba: 0xff2a170f,
            fillRgba: 0x180f172a,
            points: [
              { x: c.x - rSheet, y: c.y - rSheet },
              { x: c.x + rSheet, y: c.y - rSheet },
              { x: c.x + rSheet, y: c.y + rSheet },
              { x: c.x - rSheet, y: c.y + rSheet },
            ],
          },
          {
            kind: "text",
            space: "sheet",
            positionMm: { x: c.x, y: c.y },
            text: `DETAIL ${this.pendingLabel}`,
            fontSizeMm: 3.5,
            rgba: 0xff2a170f,
          },
        ];
      }
      return [
        { kind: "circle", space: "sheet", center: c, radiusMm: rSheet, rgba: 0xff2a170f, dashed: true },
        {
          kind: "text",
          space: "sheet",
          positionMm: { x: c.x, y: c.y },
          text: `DETAIL ${this.pendingLabel}`,
          fontSizeMm: 3.5,
          rgba: 0xff2a170f,
        },
      ];
    }
    if (!this.center || !this.current) return [];
    const r = Math.hypot(this.current.x - this.center.x, this.current.y - this.center.y);
    if (r <= 1e-3) return [];
    return [{ kind: "circle", center: this.center, radiusMm: r, rgba: 0xff2a170f, dashed: true }];
  }
}

export class BreakViewTool implements ICadTool {
  readonly id = "break_view" as const;
  readonly label = "Break";
  readonly shortcut = "J";

  private start: Point2DMm | null = null;
  private current: Point2DMm | null = null;
  private previewBbox: readonly [number, number, number, number] | null = null;

  onActivate(ctx: ToolContext): void {
    this.start = null;
    this.current = null;
    this.previewBbox = ctx.getModelBbox2d?.() ?? null;
    ctx.setStatusMessage?.("Break: click start of region to remove (Esc=Cancel)");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    if (!this.start) {
      this.start = { ...ev.worldMm };
      this.current = { ...ev.worldMm };
      this.previewBbox = ctx.getModelBbox2d?.() ?? null;
      ctx.setStatusMessage?.("Break: click end of region to remove");
      return;
    }
    const dx = Math.abs(ev.worldMm.x - this.start.x);
    const dy = Math.abs(ev.worldMm.y - this.start.y);
    const axis: "x" | "y" = dx >= dy ? "x" : "y";
    const startMm = axis === "x" ? Math.min(this.start.x, ev.worldMm.x) : Math.min(this.start.y, ev.worldMm.y);
    const endMm = axis === "x" ? Math.max(this.start.x, ev.worldMm.x) : Math.max(this.start.y, ev.worldMm.y);

    if (endMm - startMm > 1e-2) {
      const { doc } = useDocumentStore.getState();
      const parentId = ctx.getActiveViewId?.() ?? doc.activeViewId;
      const parent = doc.views.find((v) => v.id === parentId) ?? doc.views[0];
      const label = nextDerivedLabel(doc.views);
      const s = Math.max(parent?.scale ?? 0.01, 1e-4);
      const breakGapMm = Number(
        Math.min((endMm - startMm) * 0.25, Math.max(5, 4 / s)).toFixed(2)
      );
      const isSheet = ctx.getWorkspaceMode?.() === "sheet";
      let viewportRectMm: DrawingView["viewportRectMm"] | undefined;
      if (isSheet) {
        const pRect = ctx.getActiveViewRectMm?.() ?? parent?.viewportRectMm;
        const rawBbox = ctx.getModelBbox2d?.(parent?.id) ?? this.previewBbox;
        const compressedBbox: [number, number, number, number] | null = rawBbox
          ? axis === "x"
            ? [
                rawBbox[0],
                rawBbox[1],
                Math.max(rawBbox[0] + 10, rawBbox[2] - ((endMm - startMm) - breakGapMm)),
                rawBbox[3],
              ]
            : [
                rawBbox[0],
                rawBbox[1],
                rawBbox[2],
                Math.max(rawBbox[1] + 10, rawBbox[3] - ((endMm - startMm) - breakGapMm)),
              ]
          : null;
        const sz = compressedBbox
          ? computeViewFrameSizeForScale(compressedBbox, s, 28, parent?.rotationDeg ?? 0)
          : { width: pRect?.width ?? 120, height: pRect?.height ?? 84 };
        const baseX = pRect ? pRect.x + pRect.width + 14 : 40;
        const baseY = pRect ? pRect.y + (pRect.height - sz.height) * 0.5 : 80;
        viewportRectMm = {
          x: Number(baseX.toFixed(2)),
          y: Number(baseY.toFixed(2)),
          width: sz.width,
          height: sz.height,
        };
      }
      ctx.createDerivedView?.({
        sheetId: ctx.getActiveSheetId?.() ?? doc.activeSheetId,
        name: `${parent?.name ?? "View"} (Break ${label})`,
        label,
        kind: "break",
        orientation: parent?.orientation ?? "top",
        projectionTier: parent?.projectionTier ?? "FastPreview",
        displayStyle: parent?.displayStyle ?? "wireframe_no_hidden_bw",
        scale: parent?.scale ?? 0.01,
        originMm: { x: 0, y: 0 },
        viewMatrix: parent?.viewMatrix ? [...parent.viewMatrix] : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        zCut: parent?.zCut
          ? { ...parent.zCut, enabled: false }
          : {
              enabled: false,
              zMinMm: 0,
              zMaxMm: 1000,
              cutFillHatchPattern: "ANSI31",
              cutFillRgba: 0xffb8a394,
            },
        parentViewId: parent?.id,
        breakAxis: axis,
        breakIntervals: [{ startMm, endMm }],
        breakGapMm,
        showLabel: true,
        showBorder: false,
        ...(viewportRectMm ? { viewportRectMm } : {}),
      });
    }
    this.start = null;
    this.current = null;
    ctx.requestRender?.();
  }

  onPointerMove(ev: PointerEventMm): void {
    if (!this.start) return;
    this.current = { ...ev.worldMm };
  }

  onKeyDown(ev: KeyEventInfo): boolean {
    if (ev.key === "Escape" && this.start) {
      this.start = null;
      this.current = null;
      return true;
    }
    return false;
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    if (!this.start || !this.current) return [];
    return [{ p0: this.start, p1: this.current, rgba: 0xff2a170f, dashed: true }];
  }

  getPreviewAnnotations(): ToolPreviewAnnotation[] {
    if (!this.start || !this.current) return [];
    const dx = Math.abs(this.current.x - this.start.x);
    const dy = Math.abs(this.current.y - this.start.y);
    const axis: "x" | "y" = dx >= dy ? "x" : "y";
    const s = axis === "x" ? Math.min(this.start.x, this.current.x) : Math.min(this.start.y, this.current.y);
    const e = axis === "x" ? Math.max(this.start.x, this.current.x) : Math.max(this.start.y, this.current.y);
    if (e - s <= 1e-2) return [];
    const bb = this.previewBbox;
    const minY = bb ? bb[1] : Math.min(this.start.y, this.current.y) - 500;
    const maxY = bb ? bb[3] : Math.max(this.start.y, this.current.y) + 500;
    const minX = bb ? bb[0] : Math.min(this.start.x, this.current.x) - 500;
    const maxX = bb ? bb[2] : Math.max(this.start.x, this.current.x) + 500;
    const pts: Point2DMm[] =
      axis === "x"
        ? [
            { x: s, y: minY },
            { x: e, y: minY },
            { x: e, y: maxY },
            { x: s, y: maxY },
          ]
        : [
            { x: minX, y: s },
            { x: maxX, y: s },
            { x: maxX, y: e },
            { x: minX, y: e },
          ];
    return [
      {
        kind: "polyline",
        closed: true,
        dashed: true,
        rgba: 0xff2a170f,
        fillRgba: 0x3308b3ea,
        points: pts,
      },
    ];
  }
}
