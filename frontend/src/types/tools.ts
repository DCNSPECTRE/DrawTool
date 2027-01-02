import type {
  BalloonCallout,
  DatumTag,
  DimensionEntity,
  DrawingView,
  GdtFeatureControlFrame,
  HatchRegion,
  Point2DMm,
  SketchEntity,
  SurfaceFinishSymbol,
  WeldSymbol,
} from "./cad";

export type ToolId =
  | "select"
  | "pan"
  | "measure"
  | "sketch_line"
  | "sketch_polyline"
  | "sketch_rect"
  | "sketch_circle"
  | "sketch_arc"
  | "sketch_hatch"
  | "dimension_linear"
  | "dimension_baseline"
  | "dimension_ordinate"
  | "dimension_angular"
  | "dimension_radial"
  | "dimension_diameter"
  | "balloon"
  | "section_view"
  | "detail_view"
  | "break_view"
  | "projected_view"
  | "auxiliary_view"
  | "center_mark"
  | "centerline"
  | "text_note"
  | "leader_note"
  | "revision_cloud"
  | "rev_cloud_reverse"
  | "dimension_chain"
  | "hole_callout"
  | "sketch_spline"
  | "gdt_fcf"
  | "datum_tag"
  | "surface_finish"
  | "weld_symbol"
  | "modify_offset"
  | "modify_mirror"
  | "modify_move"
  | "modify_rotate"
  | "modify_trim"
  | "modify_fillet"
  | "modify_array";

export interface PointerEventMm {
  worldMm: Point2DMm;
  /** Un-transformed sheet-space mm when in Sheet workspace */
  sheetMm?: Point2DMm;
  /** True when pointer is interacting directly with sheet coordinates (outside any drawing view) */
  inSheetSpace?: boolean;
  screenX: number;
  screenY: number;
  button: number;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

export interface KeyEventInfo {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

export interface ToolOverlaySegment {
  p0: Point2DMm;
  p1: Point2DMm;
  rgba: number;
  dashed?: boolean;
}

export type ToolPreviewAnnotation =
  | {
      kind: "circle";
      center: Point2DMm;
      radiusMm: number;
      rgba: number;
      dashed?: boolean;
      space?: "model" | "sheet";
    }
  | {
      kind: "arc";
      center: Point2DMm;
      radiusMm: number;
      startAngleRad: number;
      endAngleRad: number;
      rgba: number;
      dashed?: boolean;
      space?: "model" | "sheet";
    }
  | {
      kind: "polyline";
      points: Point2DMm[];
      closed?: boolean;
      rgba: number;
      fillRgba?: number;
      dashed?: boolean;
      space?: "model" | "sheet";
    }
  | {
      kind: "text";
      positionMm: Point2DMm;
      text: string;
      fontSizeMm?: number;
      rotationDeg?: number;
      rgba: number;
      space?: "model" | "sheet";
    };

export interface ToolContext {
  setMeasuredDistanceMm: (distance: number | null, p0?: Point2DMm, p1?: Point2DMm) => void;
  selectEntity: (entityId: number | null) => void;
  hitTestEntity: (worldMm: Point2DMm) => number | null;
  getActiveLayerId?: () => number;
  getActiveViewId?: () => number;
  getActiveSheetId?: () => string;
  getPxPerMm?: () => number;
  getWorkspaceMode?: () => "model" | "sheet";
  getModelBbox2d?: (viewId?: number) => readonly [number, number, number, number] | null;
  setActiveTool?: (tool: ToolId) => void;
  setStatusMessage?: (msg: string) => void;
  getActiveToolHint?: () => string | null;
  setActiveToolHint?: (hint: string | null) => void;
  selectTyped?: (kind: string, id: string | number) => void;
  addSketchEntity?: (entity: SketchEntity) => void;
  updateSketchEntity?: (id: string, patch: Partial<SketchEntity>) => void;
  deleteSketchEntity?: (id: string) => void;
  getSketchEntities?: () => readonly SketchEntity[];
  getSelectedSketchId?: () => string | null;
  addHatchRegion?: (hatch: HatchRegion) => void;
  addDimension?: (dimension: DimensionEntity) => void;
  addBalloon?: (balloon: BalloonCallout) => void;
  addGdtFrame?: (frame: GdtFeatureControlFrame) => void;
  addDatumTag?: (tag: DatumTag) => void;
  addSurfaceFinish?: (sym: SurfaceFinishSymbol) => void;
  addWeldSymbol?: (sym: WeldSymbol) => void;
  addCenterMark?: (cm: import("./cad").CenterMarkEntity) => void;
  addCenterline?: (cl: import("./cad").CenterlineEntity) => void;
  addTextNote?: (note: import("./cad").TextNoteEntity) => void;
  addLeaderNote?: (note: import("./cad").LeaderNoteEntity) => void;
  addRevisionCloud?: (cloud: import("./cad").RevisionCloudEntity) => void;
  getProjectionStandard?: () => import("./cad").ProjectionAngleStandard;
  getViews?: () => readonly DrawingView[];
  getActiveViewRectMm?: () => { x: number; y: number; width: number; height: number } | null;
  createDerivedView?: (view: Omit<DrawingView, "id"> & { id?: number }) => number;
  requestRender?: () => void;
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
  onDoubleClick?(ev: PointerEventMm, ctx: ToolContext): void;
  onKeyDown?(ev: KeyEventInfo, ctx: ToolContext): boolean | void;
  getOverlaySegments?(): ToolOverlaySegment[];
  getPreviewAnnotations?(): ToolPreviewAnnotation[];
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

  onKeyDown(ev: KeyEventInfo, ctx: ToolContext): boolean {
    if (ev.key === "Escape" && (this.anchor !== null || this.current !== null)) {
      this.anchor = null;
      this.current = null;
      ctx.setMeasuredDistanceMm(null);
      return true;
    }
    return false;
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

  has(id: ToolId): boolean {
    return this.tools.has(id);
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
