import { buildSectionViewMatrix } from "@/engine/derivedViewGeometry";
import { computeViewFrameSizeForScale } from "@/engine/sheetLayout";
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
  private pendingFlip = false;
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
    this.pendingFlip = false;
    ctx?.requestRender?.();
  }

  private finishCuttingPlane(ctx: ToolContext, evSheetMm?: Point2DMm): void {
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
          ? { ...parent.zCut }
          : {
              enabled: false,
              zMinMm: 0,
              zMaxMm: 1000,
              cutFillHatchPattern: "ANSI31",
              cutFillRgba: 0xff94a3b8,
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
    this.pendingFlip = false;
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
    ctx.setStatusMessage?.(`Section ${label}-${label}: move cursor to choose side & click to place (Esc=Cancel)`);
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
        ? { ...parent.zCut, enabled: true }
        : {
            enabled: true,
            zMinMm: 0,
            zMaxMm: 1000,
            cutFillHatchPattern: "ANSI31",
            cutFillRgba: 0xff94a3b8,
          },
      parentViewId: parent?.id,
      cuttingPlanePolyline: [...this.points],
      sectionFlip: flip,
      showLabel: true,
      showZoneRef: true,
      showBorder: false,
      viewportRectMm: {
        x: Number((ptSheet.x - sz.width * 0.5).toFixed(2)),
        y: Number((ptSheet.y - sz.height * 0.5).toFixed(2)),
        width: sz.width,
        height: sz.height,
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
        this.placeView(ctx, ev.sheetMm ?? ev.worldMm);
      }
      return;
    }

    if (ev.button === 2) {
      this.finishCuttingPlane(ctx, ev.sheetMm);
      return;
    }
    if (ev.button !== 0) return;
    this.points.push({ ...ev.worldMm });
    if (ev.sheetMm) this.cutSheetPoints.push({ ...ev.sheetMm });
    this.current = { ...ev.worldMm };
    if (this.points.length === 1) {
      ctx.setStatusMessage?.("Section: click next cutting plane point (Enter/DblClick/RMB=Place View)");
    }
  }

  onPointerMove(ev: PointerEventMm): void {
    if (this.phase === "place") {
      const pt = ev.sheetMm ?? ev.worldMm;
      this.placeSheetMm = { ...pt };
      if (this.cutSheetPoints.length >= 2) {
        const s = this.cutSheetPoints[0];
        const e = this.cutSheetPoints[this.cutSheetPoints.length - 1];
        const cross = (pt.x - s.x) * (e.y - s.y) - (pt.y - s.y) * (e.x - s.x);
        const flip = cross < 0;
        if (flip !== this.pendingFlip) {
          this.pendingFlip = flip;
          useViewportStore.getState().patchPendingViewPlacement({ sectionFlip: flip });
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
      segs.push({ p0: this.points[i], p1: this.points[i + 1], rgba: 0xff0f172a, dashed: true });
    }
    if (this.phase === "draw" && this.points.length > 0 && this.current) {
      segs.push({
        p0: this.points[this.points.length - 1],
        p1: this.current,
        rgba: 0xff0f172a,
        dashed: true,
      });
    }
    return segs;
  }

  getPreviewAnnotations(): ToolPreviewAnnotation[] {
    if (this.phase !== "place" || !this.placeSheetMm) return [];
    const pending = useViewportStore.getState().pendingViewPlacement;
    const scale = pending?.scale ?? this.pendingParent?.scale ?? 0.01;
    const sz = this.pendingBbox
      ? computeViewFrameSizeForScale(this.pendingBbox, scale, 48)
      : { width: 120, height: 84 };
    const hw = sz.width * 0.5;
    const hh = sz.height * 0.5;
    const c = this.placeSheetMm;
    return [
      {
        kind: "polyline",
        space: "sheet",
        closed: true,
        dashed: true,
        rgba: 0xff0f172a,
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
        rgba: 0xff0f172a,
      },
    ];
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
    const diamMm = Math.max(36, Math.min(240, this.radiusMm * 2 * scale));

    ctx.createDerivedView?.({
      sheetId: ctx.getActiveSheetId?.() ?? doc.activeSheetId,
      name: `Detail ${this.pendingLabel}`,
      label: this.pendingLabel,
      kind: "detail",
      orientation: parent?.orientation ?? "custom",
      projectionTier: parent?.projectionTier ?? "FastPreview",
      displayStyle: style,
      detailBoundaryStyle: boundary,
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
            cutFillRgba: 0xff94a3b8,
          },
      parentViewId: parent?.id,
      detailCenterMm: this.center ?? undefined,
      detailRadiusMm: this.radiusMm,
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
      const parent = doc.views.find((v) => v.id === parentId) ?? doc.views[0];
      const label = nextDerivedLabel(doc.views);
      const isSheet = ctx.getWorkspaceMode?.() === "sheet" && Boolean(ev.sheetMm);

      if (!isSheet) {
        ctx.createDerivedView?.({
          sheetId: ctx.getActiveSheetId?.() ?? doc.activeSheetId,
          name: `Detail ${label}`,
          label,
          kind: "detail",
          orientation: parent?.orientation ?? "custom",
          projectionTier: parent?.projectionTier ?? "FastPreview",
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
                cutFillRgba: 0xff94a3b8,
              },
          parentViewId: parent?.id,
          detailCenterMm: this.center,
          detailRadiusMm: radiusMm,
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
      const rSheet = Math.max(18, Math.min(120, this.radiusMm * scale));
      const c = this.placeSheetMm;
      if (boundary === "rectangle") {
        return [
          {
            kind: "polyline",
            space: "sheet",
            closed: true,
            dashed: true,
            rgba: 0xff0f172a,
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
            rgba: 0xff0f172a,
          },
        ];
      }
      return [
        { kind: "circle", space: "sheet", center: c, radiusMm: rSheet, rgba: 0xff0f172a, dashed: true },
        {
          kind: "text",
          space: "sheet",
          positionMm: { x: c.x, y: c.y },
          text: `DETAIL ${this.pendingLabel}`,
          fontSizeMm: 3.5,
          rgba: 0xff0f172a,
        },
      ];
    }
    if (!this.center || !this.current) return [];
    const r = Math.hypot(this.current.x - this.center.x, this.current.y - this.center.y);
    if (r <= 1e-3) return [];
    return [{ kind: "circle", center: this.center, radiusMm: r, rgba: 0xff0f172a, dashed: true }];
  }
}

export class BreakViewTool implements ICadTool {
  readonly id = "break_view" as const;
  readonly label = "Break";
  readonly shortcut = "J";

  private start: Point2DMm | null = null;
  private current: Point2DMm | null = null;

  onActivate(ctx: ToolContext): void {
    this.start = null;
    this.current = null;
    ctx.setStatusMessage?.("Break: click start of region to remove (Esc=Cancel)");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    if (!this.start) {
      this.start = { ...ev.worldMm };
      this.current = { ...ev.worldMm };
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
      ctx.createDerivedView?.({
        sheetId: ctx.getActiveSheetId?.() ?? doc.activeSheetId,
        name: `${parent?.name ?? "View"} (Break ${label})`,
        label,
        kind: "break",
        orientation: parent?.orientation ?? "top",
        projectionTier: parent?.projectionTier ?? "FastPreview",
        scale: parent?.scale ?? 0.01,
        originMm: { x: 0, y: 0 },
        viewMatrix: parent?.viewMatrix ? [...parent.viewMatrix] : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        zCut: parent?.zCut
          ? { ...parent.zCut }
          : {
              enabled: false,
              zMinMm: 0,
              zMaxMm: 1000,
              cutFillHatchPattern: "ANSI31",
              cutFillRgba: 0xff94a3b8,
            },
        parentViewId: parent?.id,
        breakAxis: axis,
        breakIntervals: [{ startMm, endMm }],
        breakGapMm: Math.max(5, (endMm - startMm) * 0.05),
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
    return [{ p0: this.start, p1: this.current, rgba: 0xff08b3ea, dashed: true }];
  }
}
