import type { Point2DMm } from "@/types/cad";
import type {
  ICadTool,
  KeyEventInfo,
  PointerEventMm,
  ToolContext,
  ToolOverlaySegment,
  ToolPreviewAnnotation,
} from "@/types/tools";

let symSeq = 1;
function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${(symSeq++).toString(36)}`;
}

export class SketchArcTool implements ICadTool {
  readonly id = "sketch_arc" as const;
  readonly label = "Arc";
  readonly shortcut = "U";
  private center: Point2DMm | null = null;
  private startPt: Point2DMm | null = null;
  private current: Point2DMm | null = null;

  onActivate(ctx: ToolContext): void {
    this.center = null;
    this.startPt = null;
    this.current = null;
    ctx.setStatusMessage?.("Arc: click center point");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    if (!this.center) {
      this.center = { ...ev.worldMm };
      this.current = { ...ev.worldMm };
      ctx.setStatusMessage?.("Arc: click start angle/radius point");
      return;
    }
    if (!this.startPt) {
      this.startPt = { ...ev.worldMm };
      this.current = { ...ev.worldMm };
      ctx.setStatusMessage?.("Arc: click end angle point");
      return;
    }
    const radiusMm = Math.hypot(this.startPt.x - this.center.x, this.startPt.y - this.center.y);
    if (radiusMm > 1e-4) {
      const startAngleRad = Math.atan2(this.startPt.y - this.center.y, this.startPt.x - this.center.x);
      let endAngleRad = Math.atan2(ev.worldMm.y - this.center.y, ev.worldMm.x - this.center.x);
      if (Math.abs(endAngleRad - startAngleRad) < 1e-3) {
        endAngleRad = startAngleRad + Math.PI * 0.5;
      }
      ctx.addSketchEntity?.({
        kind: "arc",
        id: makeId("arc"),
        layerId: ctx.getActiveLayerId?.() ?? 0,
        viewId: ctx.getActiveViewId?.(),
        sheetId: ctx.getActiveSheetId?.(),
        center: this.center,
        radiusMm,
        startAngleRad,
        endAngleRad,
      });
    }
    this.center = null;
    this.startPt = null;
    this.current = null;
    ctx.requestRender?.();
  }

  onPointerMove(ev: PointerEventMm): void {
    if (!this.center) return;
    this.current = { ...ev.worldMm };
  }

  onKeyDown(ev: KeyEventInfo): boolean {
    if (ev.key === "Escape" && (this.center || this.startPt)) {
      this.center = null;
      this.startPt = null;
      this.current = null;
      return true;
    }
    return false;
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    if (!this.center || !this.current) return [];
    const segs: ToolOverlaySegment[] = [
      { p0: this.center, p1: this.startPt ?? this.current, rgba: 0xff38bdf8, dashed: true },
    ];
    if (this.startPt) {
      segs.push({ p0: this.center, p1: this.current, rgba: 0xff38bdf8, dashed: true });
    }
    return segs;
  }

  getPreviewAnnotations(): ToolPreviewAnnotation[] {
    if (!this.center || !this.startPt || !this.current) return [];
    const r = Math.hypot(this.startPt.x - this.center.x, this.startPt.y - this.center.y);
    if (r <= 1e-4) return [];
    return [
      {
        kind: "arc",
        center: this.center,
        radiusMm: r,
        startAngleRad: Math.atan2(this.startPt.y - this.center.y, this.startPt.x - this.center.x),
        endAngleRad: Math.atan2(this.current.y - this.center.y, this.current.x - this.center.x),
        rgba: 0xff38bdf8,
        dashed: true,
      },
    ];
  }
}

export class GdtTool implements ICadTool {
  readonly id = "gdt_fcf" as const;
  readonly label = "GD&T Frame";
  readonly shortcut = "G";

  onActivate(ctx: ToolContext): void {
    ctx.setStatusMessage?.("GD&T: click placement point for Feature Control Frame");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    ctx.addGdtFrame?.({
      id: makeId("gdt"),
      viewId: ctx.getActiveViewId?.() ?? 1,
      layerId: ctx.getActiveLayerId?.() ?? 0,
      positionMm: { ...ev.worldMm },
      characteristic: "position",
      toleranceMm: 0.1,
      materialModifier: "M",
      datums: ["A", "B", "C"],
    });
    ctx.requestRender?.();
  }
}

export class DatumTagTool implements ICadTool {
  readonly id = "datum_tag" as const;
  readonly label = "Datum Tag";
  readonly shortcut = "Shift+A";
  private seq = 0;

  onActivate(ctx: ToolContext): void {
    ctx.setStatusMessage?.("Datum Tag: click feature edge to place datum");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    const label = String.fromCharCode(65 + (this.seq++ % 26));
    ctx.addDatumTag?.({
      id: makeId("dat"),
      viewId: ctx.getActiveViewId?.() ?? 1,
      label,
      positionMm: { ...ev.worldMm },
    });
    ctx.requestRender?.();
  }
}

export class SurfaceFinishTool implements ICadTool {
  readonly id = "surface_finish" as const;
  readonly label = "Surface Finish";
  readonly shortcut = "F";

  onActivate(ctx: ToolContext): void {
    ctx.setStatusMessage?.("Surface Finish: click surface to place roughness symbol");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    ctx.addSurfaceFinish?.({
      id: makeId("sf"),
      viewId: ctx.getActiveViewId?.() ?? 1,
      positionMm: { ...ev.worldMm },
      raMicrons: 3.2,
      machiningRequired: true,
    });
    ctx.requestRender?.();
  }
}

export class WeldSymbolTool implements ICadTool {
  readonly id = "weld_symbol" as const;
  readonly label = "Weld Symbol";
  readonly shortcut = "W";

  onActivate(ctx: ToolContext): void {
    ctx.setStatusMessage?.("Weld Symbol: click joint to place weld callout");
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;
    ctx.addWeldSymbol?.({
      id: makeId("weld"),
      viewId: ctx.getActiveViewId?.() ?? 1,
      positionMm: { ...ev.worldMm },
      weldType: "fillet",
      legSizeMm: 6.0,
      allAround: false,
      fieldWeld: false,
    });
    ctx.requestRender?.();
  }
}
