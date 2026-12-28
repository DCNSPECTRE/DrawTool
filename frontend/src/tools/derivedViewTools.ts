import { buildSectionViewMatrix } from "@/engine/derivedViewGeometry";
import { useDocumentStore } from "@/store/documentStore";
import type { DrawingView, Point2DMm } from "@/types/cad";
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

  private points: Point2DMm[] = [];
  private current: Point2DMm | null = null;

  onActivate(ctx: ToolContext): void {
    this.points = [];
    this.current = null;
    ctx.setStatusMessage?.("Section: click 2+ cutting plane points (Enter/RMB=Create, Esc=Cancel)");
  }

  private commit(ctx: ToolContext): void {
    if (this.points.length >= 2) {
      const { doc } = useDocumentStore.getState();
      const parentId = ctx.getActiveViewId?.() ?? doc.activeViewId;
      const parent = doc.views.find((v) => v.id === parentId) ?? doc.views[0];
      const label = nextDerivedLabel(doc.views);
      const sectionMatrix = buildSectionViewMatrix(
        parent?.viewMatrix ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        this.points,
        false
      );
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
    }
    this.points = [];
    this.current = null;
    ctx.requestRender?.();
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button === 2) {
      this.commit(ctx);
      return;
    }
    if (ev.button !== 0) return;
    this.points.push({ ...ev.worldMm });
    this.current = { ...ev.worldMm };
    if (this.points.length === 1) {
      ctx.setStatusMessage?.("Section: click next cutting plane point (Enter/RMB=Finish)");
    }
  }

  onPointerMove(ev: PointerEventMm): void {
    if (this.points.length === 0) return;
    this.current = { ...ev.worldMm };
  }

  onKeyDown(ev: KeyEventInfo, ctx: ToolContext): boolean {
    if (this.points.length === 0) return false;
    if (ev.key === "Enter") {
      this.commit(ctx);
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
      this.commit(ctx);
    }
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    const segs: ToolOverlaySegment[] = [];
    for (let i = 0; i + 1 < this.points.length; i++) {
      segs.push({ p0: this.points[i], p1: this.points[i + 1], rgba: 0xff1673f9, dashed: true });
    }
    if (this.points.length > 0 && this.current) {
      segs.push({
        p0: this.points[this.points.length - 1],
        p1: this.current,
        rgba: 0xff1673f9,
        dashed: true,
      });
    }
    return segs;
  }
}

export class DetailViewTool implements ICadTool {
  readonly id = "detail_view" as const;
  readonly label = "Detail";
  readonly shortcut = "T";

  private center: Point2DMm | null = null;
  private current: Point2DMm | null = null;

  onActivate(ctx: ToolContext): void {
    this.center = null;
    this.current = null;
    ctx.setStatusMessage?.("Detail: click center of detail circle (Esc=Cancel)");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    if (!this.center) {
      this.center = { ...ev.worldMm };
      this.current = { ...ev.worldMm };
      ctx.setStatusMessage?.("Detail: click edge to define detail radius");
      return;
    }
    const radiusMm = Math.hypot(ev.worldMm.x - this.center.x, ev.worldMm.y - this.center.y);
    if (radiusMm > 1e-3) {
      const { doc } = useDocumentStore.getState();
      const parentId = ctx.getActiveViewId?.() ?? doc.activeViewId;
      const parent = doc.views.find((v) => v.id === parentId) ?? doc.views[0];
      const label = nextDerivedLabel(doc.views);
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
    }
    this.center = null;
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
      this.current = null;
      return true;
    }
    return false;
  }

  getPreviewAnnotations(): ToolPreviewAnnotation[] {
    if (!this.center || !this.current) return [];
    const r = Math.hypot(this.current.x - this.center.x, this.current.y - this.center.y);
    if (r <= 1e-3) return [];
    return [{ kind: "circle", center: this.center, radiusMm: r, rgba: 0xfff755a8, dashed: true }];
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
