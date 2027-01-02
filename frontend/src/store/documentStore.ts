import { current, isDraft } from "immer";
import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import {
  PAPER_DIMENSIONS_MM,
  type BalloonCallout,
  type BodyDisplayOverride,
  type BomOverride,
  type BomTable,
  type CenterlineEntity,
  type CenterMarkEntity,
  type CompassAnnotation,
  type CustomTable,
  type CutSectionLoop,
  type DatumTag,
  type DimensionEntity,
  type DisplayUnits,
  type DocumentTextSettings,
  type DrawingSheet,
  type DrawingView,
  type GdtFeatureControlFrame,
  type GeneralTableEntity,
  type HatchRegion,
  type HoleTable,
  type IsoLineweightMm,
  type LayerEntry,
  type LayerTable,
  type LeaderNoteEntity,
  type LinetypeId,
  type PaperStandard,
  type Point2DMm,
  type ProjectionAngleStandard,
  type ProjectionAngleSymbol,
  type ProjectionTier,
  type RevisionCloudEntity,
  type RevisionTable,
  type ScaleBarAnnotation,
  type SketchEntity,
  type StandardViewOrientation,
  type SurfaceFinishSymbol,
  type SymbolBlockDefinition,
  type SymbolBlockInstance,
  type TextNoteEntity,
  type TextStyleCategory,
  type TextStyleConfig,
  type TextStylePreset,
  type TitleBlockTemplate,
  type ViewKind,
  type WeldSymbol,
  type XcafTreeNode,
  type ZCutPlaneConfig,
} from "@/types/cad";
import {
  computeDetailFrameSizeForScale,
  computeSheetLayout,
  computeViewFrameSizeForScale,
  computeViewSheetRects,
  resizeViewRectKeepingCenter,
  type SheetRectMm,
} from "@/engine/sheetLayout";

/**
 * Immer-safe recursive deep clone that unwraps nested Immer Draft proxies via
 * `current()` at every nesting level. Avoids both `DataCloneError` from
 * `structuredClone(draft)` and revoked-proxy `TypeError` during Undo/Redo.
 */
function deepClone<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  const raw = isDraft(value) ? current(value) : value;
  if (Array.isArray(raw)) {
    return raw.map((item) => deepClone(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(raw as Record<string, unknown>)) {
    out[key] = deepClone((raw as Record<string, unknown>)[key]);
  }
  return out as T;
}

const MAX_UNDO_DEPTH = 60;

function normalizeNodeIds(nodeIds: number[]): number[] {
  return Array.from(new Set(nodeIds)).sort((a, b) => a - b);
}

function sameNumberArray(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number" && Number.isNaN(a) && Number.isNaN(b)) {
    return true;
  }
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = Object.keys(recA).filter((k) => recA[k] !== undefined);
  const keysB = Object.keys(recB).filter((k) => recB[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (!Object.prototype.hasOwnProperty.call(recB, k)) return false;
    if (!deepEqual(recA[k], recB[k])) return false;
  }
  return true;
}

import { createIso7200TitleBlock } from "@/engine/titleBlockEngine";

function createDefaultTitleBlock(): TitleBlockTemplate {
  return deepClone(createIso7200TitleBlock());
}

export interface DocumentCommand {
  label: string;
  apply: (draft: CadDocumentData) => void;
  revert: (draft: CadDocumentData) => void;
}

export function createDefaultTextSettings(): DocumentTextSettings {
  const sans = "Inter, -apple-system, BlinkMacSystemFont, sans-serif";
  const iso = "ISOCPEUR, Bahnschrift, 'DIN Alternate', sans-serif";
  return {
    defaults: {
      general: { fontFamily: sans, fontSizeMm: 3.0, bold: false, italic: false, colorRgba: 0xff2a170f },
      table: { fontFamily: sans, fontSizeMm: 2.2, bold: false, italic: false, colorRgba: 0xff2a170f },
      leader: { fontFamily: sans, fontSizeMm: 2.5, bold: false, italic: false, colorRgba: 0xff2a170f },
      dimension: { fontFamily: iso, fontSizeMm: 2.5, bold: false, italic: false, colorRgba: 0xff2a170f },
      balloon: { fontFamily: sans, fontSizeMm: 3.0, bold: true, italic: false, colorRgba: 0xff2a170f },
      titleBlock: { fontFamily: sans, fontSizeMm: 3.2, bold: false, italic: false, colorRgba: 0xff2a170f },
    },
    presets: [
      {
        id: "preset-iso-tech",
        name: "ISO Technical",
        style: { fontFamily: iso, fontSizeMm: 2.5, bold: false, italic: false, colorRgba: 0xff2a170f },
      },
      {
        id: "preset-bold-callout",
        name: "Bold Callout",
        style: { fontFamily: "Arial, Helvetica, sans-serif", fontSizeMm: 3.2, bold: true, italic: false, colorRgba: 0xff2a170f },
      },
      {
        id: "preset-compact-table",
        name: "Compact Table",
        style: { fontFamily: "Consolas, 'SFMono-Regular', Menlo, monospace", fontSizeMm: 2.0, bold: false, italic: false, colorRgba: 0xff2a170f },
      },
      {
        id: "preset-drawing-title",
        name: "Drawing Title",
        style: { fontFamily: "Arial, Helvetica, sans-serif", fontSizeMm: 4.5, bold: true, italic: false, colorRgba: 0xff2a170f },
      },
    ],
  };
}

export interface CadDocumentData {
  schemaVersion: 1;
  units: "mm";
  projectName: string;
  author: string;
  revision: string;
  documentDateIso: string;
  sourceModelPath: string | null;
  cachePath: string | null;
  sourceSha256: string | null;
  edrawProjectPath: string | null;
  layers: LayerTable;
  sheets: DrawingSheet[];
  activeSheetId: string;
  views: DrawingView[];
  activeViewId: number;
  xcafNodes: XcafTreeNode[];
  hiddenNodeIds: number[];
  nodeLayerOverrides: Record<number, number>;
  nodeColorOverrides: Record<number, number>;
  nodeOpacityOverrides: Record<number, number>;
  nodeFillOpacityOverrides: Record<number, number>;
  nodeLineweightOverrides: Record<number, IsoLineweightMm>;
  nodeLinetypeOverrides: Record<number, LinetypeId>;
  nodeDisplayStyleOverrides: Record<number, BodyDisplayOverride>;
  textSettings: DocumentTextSettings;
  dimensions: DimensionEntity[];
  balloons: BalloonCallout[];
  bomTables: BomTable[];
  bomOverrides: Record<string, BomOverride>;
  customTables: CustomTable[];
  scaleBars: ScaleBarAnnotation[];
  compasses: CompassAnnotation[];
  sketchEntities: SketchEntity[];
  hatches: HatchRegion[];
  // Day-1 extended drafting schemas (optional arrays preserved across round-trips)
  gdtFrames?: GdtFeatureControlFrame[];
  datumTags?: DatumTag[];
  surfaceFinishes?: SurfaceFinishSymbol[];
  weldSymbols?: WeldSymbol[];
  revisionTables?: RevisionTable[];
  holeTables?: HoleTable[];
  symbolBlocks?: SymbolBlockDefinition[];
  symbolInstances?: SymbolBlockInstance[];
  // Phase 4: Free-positioning, 1st/3rd angle, Inventor/Fusion annotations & tables
  projectionStandard?: ProjectionAngleStandard;
  displayUnits?: DisplayUnits;
  projectionSymbols?: ProjectionAngleSymbol[];
  centerMarks?: CenterMarkEntity[];
  centerlines?: CenterlineEntity[];
  textNotes?: TextNoteEntity[];
  leaderNotes?: LeaderNoteEntity[];
  revisionClouds?: RevisionCloudEntity[];
  generalTables?: GeneralTableEntity[];
}

function createInitialDocument(): CadDocumentData {
  const defaultSheetDims = PAPER_DIMENSIONS_MM.ISO_A1;
  return {
    schemaVersion: 1,
    units: "mm",
    projectName: "Facility Bay 01 — Site Layout",
    author: "DrawTool",
    revision: "A",
    documentDateIso: new Date().toISOString().slice(0, 10),
    sourceModelPath: null,
    cachePath: null,
    sourceSha256: null,
    edrawProjectPath: null,
    layers: {
      0: {
        id: 0,
        name: "0 — Slab & Concrete",
        visible: true,
        frozen: false,
        locked: false,
        colorOverrideRgba: null,
        lineweightMm: 0.35,
        linetype: "Continuous",
        plottable: true,
        sourceRgbMatch: 0xff94a3b8,
      },
      1: {
        id: 1,
        name: "1 — Structural Steel",
        visible: true,
        frozen: false,
        locked: false,
        colorOverrideRgba: null,
        lineweightMm: 0.5,
        linetype: "Continuous",
        plottable: true,
        sourceRgbMatch: 0xffef9a38,
      },
      2: {
        id: 2,
        name: "2 — Conveyors & Equipment",
        visible: true,
        frozen: false,
        locked: false,
        colorOverrideRgba: null,
        lineweightMm: 0.35,
        linetype: "Continuous",
        plottable: true,
        sourceRgbMatch: 0xff24b4f5,
      },
      3: {
        id: 3,
        name: "3 — Overhead / Utilities",
        visible: true,
        frozen: false,
        locked: false,
        colorOverrideRgba: null,
        lineweightMm: 0.25,
        linetype: "Hidden",
        plottable: true,
        sourceRgbMatch: 0xff81d434,
      },
    },
    sheets: [
      {
        id: "sheet-1",
        number: "S-101",
        name: "Main Floorplan (Z-Cut)",
        paperStandard: "ISO_A1",
        widthMm: defaultSheetDims.widthMm,
        heightMm: defaultSheetDims.heightMm,
        titleBlock: createDefaultTitleBlock(),
      },
    ],
    activeSheetId: "sheet-1",
    views: [
      {
        id: 1,
        sheetId: "sheet-1",
        name: "Top Floorplan",
        kind: "orthographic",
        orientation: "top",
        projectionTier: "FastPreview",
        displayStyle: "wireframe_no_hidden_bw",
        scale: 0.01,
        originMm: { x: 0, y: 0 },
        viewMatrix: [
          1, 0, 0, 0,
          0, 1, 0, 0,
          0, 0, 1, 0,
          0, 0, 0, 1,
        ],
        zCut: {
          enabled: false,
          zMinMm: 1000,
          zMaxMm: 2500,
          cutFillHatchPattern: "ANSI31",
          cutFillRgba: 0xff94a3b8,
        },
      },
    ],
    activeViewId: 1,
    xcafNodes: [
      {
        nodeId: 0,
        parentId: null,
        name: "FacilityBay_01 (Demo Layout)",
        layer: "0 — Slab & Concrete",
        rgba: 0xff94a3b8,
        isAssembly: true,
        suppressed: false,
        instanceCount: 1,
      },
      {
        nodeId: 1,
        parentId: 0,
        name: "SteelColumn_W400 (x28)",
        layer: "1 — Structural Steel",
        rgba: 0xffef9a38,
        isAssembly: false,
        suppressed: false,
        instanceCount: 28,
      },
      {
        nodeId: 2,
        parentId: 0,
        name: "ConveyorRun_B1..B5 (x5)",
        layer: "2 — Conveyors & Equipment",
        rgba: 0xff24b4f5,
        isAssembly: false,
        suppressed: false,
        instanceCount: 5,
      },
    ],
    hiddenNodeIds: [],
    nodeLayerOverrides: {},
    nodeColorOverrides: {},
    nodeOpacityOverrides: {},
    nodeFillOpacityOverrides: {},
    nodeLineweightOverrides: {},
    nodeLinetypeOverrides: {},
    nodeDisplayStyleOverrides: {},
    textSettings: createDefaultTextSettings(),
    dimensions: [],
    balloons: [],
    bomTables: [],
    bomOverrides: {},
    customTables: [],
    scaleBars: [],
    compasses: [],
    sketchEntities: [],
    hatches: [],
  };
}

function normalizeLayersInput(
  rawLayers: LayerTable | LayerEntry[] | undefined,
  fallback: LayerTable
): LayerTable {
  if (!rawLayers) return deepClone(fallback);
  const out: LayerTable = {};
  if (Array.isArray(rawLayers)) {
    for (const entry of rawLayers) {
      if (entry && typeof entry.id === "number") {
        out[entry.id] = deepClone(entry);
      }
    }
  } else if (typeof rawLayers === "object") {
    for (const [k, entry] of Object.entries(rawLayers)) {
      if (entry && typeof entry === "object") {
        const id = typeof entry.id === "number" ? entry.id : Number(k);
        if (Number.isFinite(id)) {
          out[id] = deepClone({ ...entry, id });
        }
      }
    }
  }
  return Object.keys(out).length > 0 ? out : deepClone(fallback);
}

export type DocumentHydrateInput =
  | string
  | (Omit<Partial<CadDocumentData>, "layers"> & { layers?: LayerTable | LayerEntry[] });

export interface DocumentStoreState {
  doc: CadDocumentData;
  undoStack: DocumentCommand[];
  redoStack: DocumentCommand[];

  // Command stack
  executeCommand: (cmd: DocumentCommand) => void;
  undo: () => void;
  redo: () => void;

  // Document metadata & persistence
  setEdrawProjectPath: (path: string | null) => void;
  updateDocumentMetadata: (
    patch: Partial<Pick<CadDocumentData, "projectName" | "author" | "revision" | "documentDateIso">>
  ) => void;
  serializeDocument: () => string;
  hydrateDocument: (input: DocumentHydrateInput) => void;
  setLoadedModelInfo: (info: {
    projectName?: string;
    sourceModelPath: string;
    cachePath: string;
    sourceSha256: string;
    xcafNodes?: XcafTreeNode[];
    resetSessionForNewModel?: boolean;
  }) => void;

  // Layers CRUD & Auto-layering
  toggleLayerVisibility: (layerId: number) => void;
  setLayerColorOverride: (layerId: number, rgba: number | null) => void;
  ensureLayer: (layer: LayerEntry) => void;
  addLayer: (layer: Omit<LayerEntry, "id"> & { id?: number }) => number;
  updateLayer: (layerId: number, patch: Partial<Omit<LayerEntry, "id">>) => void;
  deleteLayer: (layerId: number) => void;
  applyAutoLayers: (layers: LayerTable) => void;
  applyAutoColorAndLayers: (
    layers: LayerTable,
    nodeLayerMap: Map<number, number>,
    nodeColorMap?: Map<number, number>
  ) => void;
  assignNodesToLayer: (nodeIds: number[], layerId: number | null, viewId?: number) => void;
  setNodesColorOverride: (nodeIds: number[], rgba: number | null, viewId?: number) => void;
  setNodesOpacityOverride: (nodeIds: number[], opacity: number | null, viewId?: number) => void;
  setNodesFillOpacityOverride: (nodeIds: number[], opacity: number | null, viewId?: number) => void;
  setNodesLineweightOverride: (
    nodeIds: number[],
    lineweightMm: IsoLineweightMm | null,
    viewId?: number
  ) => void;
  setNodesLinetypeOverride: (
    nodeIds: number[],
    linetype: LinetypeId | null,
    viewId?: number
  ) => void;
  setNodesDisplayStyleOverride: (
    nodeIds: number[],
    style: BodyDisplayOverride | null,
    viewId?: number
  ) => void;
  resetNodesOverrides: (nodeIds: number[], viewId?: number) => void;

  // Text Styles & Presets
  updateTextStyleDefault: (category: TextStyleCategory, patch: Partial<TextStyleConfig>) => void;
  upsertTextStylePreset: (preset: TextStylePreset) => void;
  deleteTextStylePreset: (id: string) => void;
  applyTextStylePresetToCategory: (presetId: string, category: TextStyleCategory) => void;

  // Assembly node visibility
  setHiddenNodeIds: (nodeIds: number[]) => void;
  toggleNodesVisibility: (nodeIds: number[], hidden?: boolean, viewId?: number) => void;
  isolateNodes: (visibleNodeIds: number[], viewId?: number) => void;
  showAllNodes: (viewId?: number) => void;

  // Views, orientations, tiers & derived views
  setActiveView: (viewId: number) => void;
  updateZCutPlane: (viewId: number, zCut: Partial<ZCutPlaneConfig>) => void;
  setViewOrientation: (
    viewId: number,
    orientation: StandardViewOrientation,
    viewMatrix: number[],
    kind?: ViewKind
  ) => void;
  setViewProjectionTier: (viewId: number, tier: ProjectionTier) => void;
  addView: (view: Omit<DrawingView, "id"> & { id?: number }) => number;
  updateView: (viewId: number, patch: Partial<Omit<DrawingView, "id">>) => void;
  setViewRuntimeData: (
    viewId: number,
    data: { ed2dPath?: string; cutLoops?: CutSectionLoop[] }
  ) => void;
  deleteView: (viewId: number) => void;

  // Sheets & Title Block
  setActiveSheet: (sheetId: string) => void;
  addSheet: (name: string, paperStandard?: PaperStandard) => string;
  updateSheet: (
    sheetId: string,
    patch: Partial<Pick<DrawingSheet, "number" | "name" | "paperStandard" | "widthMm" | "heightMm">>
  ) => void;
  updateTitleBlock: (sheetId: string, patch: Partial<TitleBlockTemplate>) => void;
  deleteSheet: (sheetId: string) => void;

  // 2D Sketches, Hatches & Dimensions
  addSketchEntity: (entity: SketchEntity) => void;
  updateSketchEntity: (id: string, patch: Partial<SketchEntity>) => void;
  deleteSketchEntity: (id: string) => void;
  addHatchRegion: (hatch: HatchRegion) => void;
  updateHatchRegion: (id: string, patch: Partial<Omit<HatchRegion, "id">>) => void;
  deleteHatchRegion: (id: string) => void;
  addDimension: (dimension: DimensionEntity) => void;
  updateDimension: (id: string, patch: Partial<Omit<DimensionEntity, "id">>) => void;
  deleteDimension: (id: string) => void;

  // BOM Tables, Overrides & Balloons
  upsertBomTable: (table: BomTable) => void;
  deleteBomTable: (id: string) => void;
  setBomOverride: (key: string, override: BomOverride | null) => void;
  addBalloon: (balloon: BalloonCallout) => void;
  updateBalloon: (id: string, patch: Partial<Omit<BalloonCallout, "id">>) => void;
  deleteBalloon: (id: string) => void;
  renumberBalloons: (updates: Array<{ id: string; itemNumber: number; quantity?: number }>) => void;

  // Custom Tables
  upsertCustomTable: (table: CustomTable) => void;
  updateCustomTable: (id: string, patch: Partial<Omit<CustomTable, "id">>) => void;
  deleteCustomTable: (id: string) => void;

  // Scale Bars & Compasses (movable sheet elements)
  addScaleBar: (bar: ScaleBarAnnotation) => void;
  updateScaleBar: (id: string, patch: Partial<Omit<ScaleBarAnnotation, "id">>) => void;
  deleteScaleBar: (id: string) => void;
  addCompass: (compass: CompassAnnotation) => void;
  updateCompass: (id: string, patch: Partial<Omit<CompassAnnotation, "id">>) => void;
  deleteCompass: (id: string) => void;

  // Phase 3: Custom title block replacement & manufacturing symbols/tables
  applyTitleBlockTemplate: (sheetId: string, template: TitleBlockTemplate, applyToAll?: boolean) => void;
  addGdtFrame: (frame: GdtFeatureControlFrame) => void;
  updateGdtFrame: (id: string, patch: Partial<Omit<GdtFeatureControlFrame, "id">>) => void;
  deleteGdtFrame: (id: string) => void;
  addDatumTag: (tag: DatumTag) => void;
  updateDatumTag: (id: string, patch: Partial<Omit<DatumTag, "id">>) => void;
  deleteDatumTag: (id: string) => void;
  addSurfaceFinish: (sym: SurfaceFinishSymbol) => void;
  updateSurfaceFinish: (id: string, patch: Partial<Omit<SurfaceFinishSymbol, "id">>) => void;
  deleteSurfaceFinish: (id: string) => void;
  addWeldSymbol: (sym: WeldSymbol) => void;
  updateWeldSymbol: (id: string, patch: Partial<Omit<WeldSymbol, "id">>) => void;
  deleteWeldSymbol: (id: string) => void;
  upsertRevisionTable: (table: RevisionTable) => void;
  deleteRevisionTable: (id: string) => void;
  upsertHoleTable: (table: HoleTable) => void;
  deleteHoleTable: (id: string) => void;

  // Phase 4: Free view dragging, alignment locks, 1st/3rd angle, units & Inventor/Fusion entities
  setProjectionStandard: (standard: ProjectionAngleStandard) => void;
  setDisplayUnits: (units: DisplayUnits) => void;
  moveViewWithAlignment: (viewId: number, deltaSheetMm: Point2DMm) => void;
  setViewAlignmentLocked: (viewId: number, locked: boolean) => void;
  setViewScaleAndResize: (
    viewId: number,
    scale: number,
    modelBbox2d?: readonly [number, number, number, number]
  ) => void;
  resizeViewFrameToGeometry: (
    viewId: number,
    modelBbox2d?: readonly [number, number, number, number]
  ) => void;
  addProjectionSymbol: (sym: ProjectionAngleSymbol) => void;
  updateProjectionSymbol: (id: string, patch: Partial<Omit<ProjectionAngleSymbol, "id">>) => void;
  deleteProjectionSymbol: (id: string) => void;
  addCenterMark: (cm: CenterMarkEntity) => void;
  updateCenterMark: (id: string, patch: Partial<Omit<CenterMarkEntity, "id">>) => void;
  deleteCenterMark: (id: string) => void;
  addCenterline: (cl: CenterlineEntity) => void;
  updateCenterline: (id: string, patch: Partial<Omit<CenterlineEntity, "id">>) => void;
  deleteCenterline: (id: string) => void;
  addTextNote: (note: TextNoteEntity) => void;
  updateTextNote: (id: string, patch: Partial<Omit<TextNoteEntity, "id">>) => void;
  deleteTextNote: (id: string) => void;
  addLeaderNote: (note: LeaderNoteEntity) => void;
  updateLeaderNote: (id: string, patch: Partial<Omit<LeaderNoteEntity, "id">>) => void;
  deleteLeaderNote: (id: string) => void;
  addRevisionCloud: (cloud: RevisionCloudEntity) => void;
  updateRevisionCloud: (id: string, patch: Partial<Omit<RevisionCloudEntity, "id">>) => void;
  deleteRevisionCloud: (id: string) => void;
  upsertGeneralTable: (table: GeneralTableEntity) => void;
  deleteGeneralTable: (id: string) => void;

  resetForTests: () => void;
}

export const useDocumentStore = create<DocumentStoreState>()(
  immer((set, get) => ({
    doc: createInitialDocument(),
    undoStack: [],
    redoStack: [],

    executeCommand: (cmd) =>
      set((state) => {
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    undo: () =>
      set((state) => {
        const cmd = state.undoStack.pop();
        if (!cmd) return;
        cmd.revert(state.doc);
        state.redoStack.push(cmd);
      }),

    redo: () =>
      set((state) => {
        const cmd = state.redoStack.pop();
        if (!cmd) return;
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
      }),

    setEdrawProjectPath: (path) =>
      set((state) => {
        state.doc.edrawProjectPath = path;
      }),

    updateDocumentMetadata: (patch) =>
      set((state) => {
        const prev = {
          projectName: state.doc.projectName,
          author: state.doc.author,
          revision: state.doc.revision,
          documentDateIso: state.doc.documentDateIso,
        };
        const next = { ...prev, ...deepClone(patch) };
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: "Update document metadata",
          apply: (d) => {
            d.projectName = next.projectName;
            d.author = next.author;
            d.revision = next.revision;
            d.documentDateIso = next.documentDateIso;
          },
          revert: (d) => {
            d.projectName = prev.projectName;
            d.author = prev.author;
            d.revision = prev.revision;
            d.documentDateIso = prev.documentDateIso;
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    serializeDocument: () => JSON.stringify(deepClone(get().doc), null, 2),

    hydrateDocument: (input) =>
      set((state) => {
        const parsed: unknown = typeof input === "string" ? JSON.parse(input) : input;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Invalid CAD document payload");
        }
        const raw = parsed as Omit<Partial<CadDocumentData>, "layers"> & {
          layers?: LayerTable | LayerEntry[];
        };
        const defaults = createInitialDocument();
        const sheets =
          Array.isArray(raw.sheets) && raw.sheets.length > 0
            ? deepClone(raw.sheets).map((sheet) => ({
                ...sheet,
                titleBlock: sheet.titleBlock
                  ? deepClone(sheet.titleBlock)
                  : createDefaultTitleBlock(),
              }))
            : defaults.sheets;
        const views =
          Array.isArray(raw.views) && raw.views.length > 0
            ? deepClone(raw.views)
            : defaults.views;

        const activeSheetId =
          raw.activeSheetId && sheets.some((s) => s.id === raw.activeSheetId)
            ? raw.activeSheetId
            : sheets[0].id;
        const activeViewId =
          typeof raw.activeViewId === "number" && views.some((v) => v.id === raw.activeViewId)
            ? raw.activeViewId
            : views[0].id;

        const hydrated: CadDocumentData = {
          ...defaults,
          projectName: typeof raw.projectName === "string" ? raw.projectName : defaults.projectName,
          author: typeof raw.author === "string" ? raw.author : defaults.author,
          revision: typeof raw.revision === "string" ? raw.revision : defaults.revision,
          documentDateIso:
            typeof raw.documentDateIso === "string" ? raw.documentDateIso : defaults.documentDateIso,
          sourceModelPath: typeof raw.sourceModelPath === "string" ? raw.sourceModelPath : null,
          cachePath: typeof raw.cachePath === "string" ? raw.cachePath : null,
          sourceSha256: typeof raw.sourceSha256 === "string" ? raw.sourceSha256 : null,
          edrawProjectPath: typeof raw.edrawProjectPath === "string" ? raw.edrawProjectPath : null,
          layers: normalizeLayersInput(raw.layers, defaults.layers),
          sheets,
          activeSheetId,
          views,
          activeViewId,
          xcafNodes: Array.isArray(raw.xcafNodes) ? deepClone(raw.xcafNodes) : [],
          hiddenNodeIds: Array.isArray(raw.hiddenNodeIds)
            ? normalizeNodeIds(
                raw.hiddenNodeIds.filter(
                  (id): id is number => typeof id === "number" && Number.isFinite(id)
                )
              )
            : [],
          nodeLayerOverrides:
            raw.nodeLayerOverrides &&
            typeof raw.nodeLayerOverrides === "object" &&
            !Array.isArray(raw.nodeLayerOverrides)
              ? deepClone(raw.nodeLayerOverrides)
              : {},
          nodeColorOverrides:
            raw.nodeColorOverrides &&
            typeof raw.nodeColorOverrides === "object" &&
            !Array.isArray(raw.nodeColorOverrides)
              ? deepClone(raw.nodeColorOverrides)
              : {},
          nodeOpacityOverrides:
            raw.nodeOpacityOverrides &&
            typeof raw.nodeOpacityOverrides === "object" &&
            !Array.isArray(raw.nodeOpacityOverrides)
              ? deepClone(raw.nodeOpacityOverrides)
              : {},
          nodeFillOpacityOverrides:
            raw.nodeFillOpacityOverrides &&
            typeof raw.nodeFillOpacityOverrides === "object" &&
            !Array.isArray(raw.nodeFillOpacityOverrides)
              ? deepClone(raw.nodeFillOpacityOverrides)
              : {},
          nodeLineweightOverrides:
            raw.nodeLineweightOverrides &&
            typeof raw.nodeLineweightOverrides === "object" &&
            !Array.isArray(raw.nodeLineweightOverrides)
              ? deepClone(raw.nodeLineweightOverrides)
              : {},
          nodeLinetypeOverrides:
            raw.nodeLinetypeOverrides &&
            typeof raw.nodeLinetypeOverrides === "object" &&
            !Array.isArray(raw.nodeLinetypeOverrides)
              ? deepClone(raw.nodeLinetypeOverrides)
              : {},
          nodeDisplayStyleOverrides:
            raw.nodeDisplayStyleOverrides &&
            typeof raw.nodeDisplayStyleOverrides === "object" &&
            !Array.isArray(raw.nodeDisplayStyleOverrides)
              ? deepClone(raw.nodeDisplayStyleOverrides)
              : {},
          textSettings: (() => {
            const baseTs = createDefaultTextSettings();
            if (raw.textSettings && typeof raw.textSettings === "object" && !Array.isArray(raw.textSettings)) {
              const incoming = raw.textSettings as Partial<DocumentTextSettings>;
              if (incoming.defaults && typeof incoming.defaults === "object") {
                for (const key of Object.keys(baseTs.defaults) as TextStyleCategory[]) {
                  const incDef = incoming.defaults[key];
                  if (incDef && typeof incDef === "object") {
                    baseTs.defaults[key] = { ...baseTs.defaults[key], ...deepClone(incDef) };
                  }
                }
              }
              if (Array.isArray(incoming.presets) && incoming.presets.length > 0) {
                baseTs.presets = deepClone(incoming.presets);
              }
            }
            return baseTs;
          })(),
          dimensions: Array.isArray(raw.dimensions) ? deepClone(raw.dimensions) : [],
          balloons: Array.isArray(raw.balloons) ? deepClone(raw.balloons) : [],
          bomTables: Array.isArray(raw.bomTables) ? deepClone(raw.bomTables) : [],
          bomOverrides:
            raw.bomOverrides &&
            typeof raw.bomOverrides === "object" &&
            !Array.isArray(raw.bomOverrides)
              ? deepClone(raw.bomOverrides)
              : {},
          customTables: Array.isArray(raw.customTables) ? deepClone(raw.customTables) : [],
          scaleBars: Array.isArray(raw.scaleBars) ? deepClone(raw.scaleBars) : [],
          compasses: Array.isArray(raw.compasses) ? deepClone(raw.compasses) : [],
          sketchEntities: Array.isArray(raw.sketchEntities) ? deepClone(raw.sketchEntities) : [],
          hatches: Array.isArray(raw.hatches) ? deepClone(raw.hatches) : [],
          schemaVersion: 1,
          units: "mm",
        };

        if (Array.isArray(raw.gdtFrames)) hydrated.gdtFrames = deepClone(raw.gdtFrames);
        if (Array.isArray(raw.datumTags)) hydrated.datumTags = deepClone(raw.datumTags);
        if (Array.isArray(raw.surfaceFinishes)) {
          hydrated.surfaceFinishes = deepClone(raw.surfaceFinishes);
        }
        if (Array.isArray(raw.weldSymbols)) hydrated.weldSymbols = deepClone(raw.weldSymbols);
        if (Array.isArray(raw.revisionTables)) {
          hydrated.revisionTables = deepClone(raw.revisionTables);
        }
        if (Array.isArray(raw.holeTables)) hydrated.holeTables = deepClone(raw.holeTables);
        if (Array.isArray(raw.symbolBlocks)) hydrated.symbolBlocks = deepClone(raw.symbolBlocks);
        if (Array.isArray(raw.symbolInstances)) {
          hydrated.symbolInstances = deepClone(raw.symbolInstances);
        }
        if (raw.projectionStandard === "first_angle" || raw.projectionStandard === "third_angle") {
          hydrated.projectionStandard = raw.projectionStandard;
        }
        if (
          raw.displayUnits === "mm" ||
          raw.displayUnits === "cm" ||
          raw.displayUnits === "m" ||
          raw.displayUnits === "in"
        ) {
          hydrated.displayUnits = raw.displayUnits;
        }
        if (Array.isArray(raw.projectionSymbols)) {
          hydrated.projectionSymbols = deepClone(raw.projectionSymbols);
        }
        if (Array.isArray(raw.centerMarks)) hydrated.centerMarks = deepClone(raw.centerMarks);
        if (Array.isArray(raw.centerlines)) hydrated.centerlines = deepClone(raw.centerlines);
        if (Array.isArray(raw.textNotes)) hydrated.textNotes = deepClone(raw.textNotes);
        if (Array.isArray(raw.leaderNotes)) hydrated.leaderNotes = deepClone(raw.leaderNotes);
        if (Array.isArray(raw.revisionClouds)) {
          hydrated.revisionClouds = deepClone(raw.revisionClouds);
        }
        if (Array.isArray(raw.generalTables)) hydrated.generalTables = deepClone(raw.generalTables);

        state.doc = hydrated;
        state.undoStack = [];
        state.redoStack = [];
      }),

    setLoadedModelInfo: (info) =>
      set((state) => {
        const wasDemo =
          state.doc.sourceModelPath === null && state.doc.cachePath === null;
        if (info.resetSessionForNewModel) {
          state.doc.layers = {
            0: {
              id: 0,
              name: "0 — Default",
              visible: true,
              frozen: false,
              locked: false,
              colorOverrideRgba: null,
              lineweightMm: 0.25,
              linetype: "Continuous",
              plottable: true,
              sourceRgbMatch: null,
              opacity: 1.0,
            },
          };
          state.doc.hiddenNodeIds = [];
          state.doc.nodeLayerOverrides = {};
          state.doc.nodeColorOverrides = {};
          state.doc.nodeOpacityOverrides = {};
          state.doc.nodeFillOpacityOverrides = {};
          state.doc.nodeLineweightOverrides = {};
          state.doc.nodeLinetypeOverrides = {};
          state.doc.nodeDisplayStyleOverrides = {};
          if (wasDemo && state.doc.views.length > 0) {
            const firstView = deepClone(state.doc.views[0]);
            firstView.hiddenNodeIds = [];
            firstView.nodeLayerOverrides = {};
            firstView.nodeColorOverrides = {};
            firstView.nodeOpacityOverrides = {};
            firstView.nodeFillOpacityOverrides = {};
            firstView.nodeLineweightOverrides = {};
            firstView.nodeLinetypeOverrides = {};
            firstView.nodeDisplayStyleOverrides = {};
            firstView.ed2dPath = undefined;
            firstView.cutLoops = undefined;
            state.doc.views = [firstView];
            state.doc.activeViewId = firstView.id;
          } else {
            for (const v of state.doc.views) {
              v.hiddenNodeIds = [];
              v.nodeLayerOverrides = {};
              v.nodeColorOverrides = {};
              v.nodeOpacityOverrides = {};
              v.nodeFillOpacityOverrides = {};
              v.nodeLineweightOverrides = {};
              v.nodeLinetypeOverrides = {};
              v.nodeDisplayStyleOverrides = {};
              v.ed2dPath = undefined;
              v.cutLoops = undefined;
            }
          }
          if (!info.projectName && info.sourceModelPath) {
            const base = info.sourceModelPath.split(/[/\\]/).pop() ?? info.sourceModelPath;
            state.doc.projectName = base.replace(/\.(step|stp|iges|igs|gltf|glb|ifc)$/i, "") || base;
          }
          state.undoStack = [];
          state.redoStack = [];
        }
        if (info.projectName) state.doc.projectName = info.projectName;
        state.doc.sourceModelPath = info.sourceModelPath;
        state.doc.cachePath = info.cachePath;
        state.doc.sourceSha256 = info.sourceSha256;
        if (info.xcafNodes) {
          const frozenNodes = info.xcafNodes.map((n) => Object.freeze(deepClone(n)));
          state.doc.xcafNodes = Object.freeze(frozenNodes) as XcafTreeNode[];
        }
      }),

    toggleLayerVisibility: (layerId) =>
      set((state) => {
        const layer = state.doc.layers[layerId];
        if (!layer) return;
        const prev = layer.visible;
        const layerName = layer.name;
        const cmd: DocumentCommand = {
          label: `Toggle layer ${layerName}`,
          apply: (d) => {
            if (d.layers[layerId]) d.layers[layerId].visible = !prev;
          },
          revert: (d) => {
            if (d.layers[layerId]) d.layers[layerId].visible = prev;
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    setLayerColorOverride: (layerId, rgba) =>
      set((state) => {
        const layer = state.doc.layers[layerId];
        if (!layer) return;
        const prev = layer.colorOverrideRgba;
        if (prev === rgba) return;
        const layerName = layer.name;
        const cmd: DocumentCommand = {
          label: `Override color for ${layerName}`,
          apply: (d) => {
            if (d.layers[layerId]) d.layers[layerId].colorOverrideRgba = rgba;
          },
          revert: (d) => {
            if (d.layers[layerId]) d.layers[layerId].colorOverrideRgba = prev;
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    ensureLayer: (layer) =>
      set((state) => {
        if (!state.doc.layers[layer.id]) {
          state.doc.layers[layer.id] = deepClone(layer);
        }
      }),

    addLayer: (layer) => {
      let createdId = 0;
      set((state) => {
        const existingIds = Object.keys(state.doc.layers).map(Number);
        const maxId = existingIds.length > 0 ? Math.max(...existingIds) : 0;
        const id =
          typeof layer.id === "number" && Number.isFinite(layer.id) ? layer.id : maxId + 1;
        createdId = id;
        const prevEntry = state.doc.layers[id] ? deepClone(state.doc.layers[id]) : undefined;
        const nextEntry: LayerEntry = deepClone({ ...layer, id });
        const cmd: DocumentCommand = {
          label: `Add layer ${nextEntry.name}`,
          apply: (d) => {
            d.layers[id] = deepClone(nextEntry);
          },
          revert: (d) => {
            if (prevEntry) {
              d.layers[id] = deepClone(prevEntry);
            } else {
              delete d.layers[id];
            }
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      });
      return createdId;
    },

    updateLayer: (layerId, patch) =>
      set((state) => {
        const existing = state.doc.layers[layerId];
        if (!existing) return;
        const prev = deepClone(existing);
        const next: LayerEntry = deepClone({ ...prev, ...deepClone(patch), id: layerId });
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: `Update layer ${prev.name}`,
          apply: (d) => {
            d.layers[layerId] = deepClone(next);
          },
          revert: (d) => {
            d.layers[layerId] = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    deleteLayer: (layerId) =>
      set((state) => {
        if (layerId === 0) return;
        const existing = state.doc.layers[layerId];
        if (!existing) return;
        const prev = deepClone(existing);
        const cmd: DocumentCommand = {
          label: `Delete layer ${prev.name}`,
          apply: (d) => {
            delete d.layers[layerId];
          },
          revert: (d) => {
            d.layers[layerId] = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    applyAutoLayers: (layers) =>
      set((state) => {
        const prev = deepClone(state.doc.layers);
        const next = deepClone(layers);
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: "Apply auto-generated layers",
          apply: (d) => {
            d.layers = deepClone(next);
          },
          revert: (d) => {
            d.layers = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    applyAutoColorAndLayers: (layers, nodeLayerMap, nodeColorMap) =>
      set((state) => {
        const prevLayers = deepClone(state.doc.layers);
        const prevNodeLayers = deepClone(state.doc.nodeLayerOverrides);
        const prevNodeColors = deepClone(state.doc.nodeColorOverrides);
        const nextLayers = deepClone(layers);
        const nextNodeLayers = { ...prevNodeLayers };
        nodeLayerMap.forEach((layerId, nodeId) => {
          nextNodeLayers[nodeId] = layerId;
        });
        const nextNodeColors = { ...prevNodeColors };
        if (nodeColorMap) {
          nodeColorMap.forEach((rgba, nodeId) => {
            nextNodeColors[nodeId] = rgba >>> 0;
          });
        }
        if (
          deepEqual(prevLayers, nextLayers) &&
          deepEqual(prevNodeLayers, nextNodeLayers) &&
          deepEqual(prevNodeColors, nextNodeColors)
        ) {
          return;
        }
        const cmd: DocumentCommand = {
          label: "Auto-color and layer from 3D model",
          apply: (d) => {
            d.layers = deepClone(nextLayers);
            d.nodeLayerOverrides = deepClone(nextNodeLayers);
            d.nodeColorOverrides = deepClone(nextNodeColors);
          },
          revert: (d) => {
            d.layers = deepClone(prevLayers);
            d.nodeLayerOverrides = deepClone(prevNodeLayers);
            d.nodeColorOverrides = deepClone(prevNodeColors);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    assignNodesToLayer: (nodeIds, layerId, viewId) =>
      set((state) => {
        const unique = normalizeNodeIds(nodeIds);
        if (unique.length === 0) return;
        const targetView = viewId !== undefined ? state.doc.views.find((v) => v.id === viewId) : undefined;
        if (viewId !== undefined && !targetView) return;
        const prev = deepClone(targetView ? targetView.nodeLayerOverrides ?? {} : state.doc.nodeLayerOverrides);
        const next = deepClone(prev);
        for (const id of unique) {
          if (layerId === null) delete next[id];
          else next[id] = layerId;
        }
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: layerId === null ? "Clear node layer assignment" : `Assign nodes to layer ${layerId}`,
          apply: (d) => {
            if (viewId !== undefined) {
              const v = d.views.find((vw) => vw.id === viewId);
              if (v) v.nodeLayerOverrides = deepClone(next);
            } else {
              d.nodeLayerOverrides = deepClone(next);
            }
          },
          revert: (d) => {
            if (viewId !== undefined) {
              const v = d.views.find((vw) => vw.id === viewId);
              if (v) v.nodeLayerOverrides = deepClone(prev);
            } else {
              d.nodeLayerOverrides = deepClone(prev);
            }
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    setNodesColorOverride: (nodeIds, rgba, viewId) =>
      set((state) => {
        const unique = normalizeNodeIds(nodeIds);
        if (unique.length === 0) return;
        const targetView = viewId !== undefined ? state.doc.views.find((v) => v.id === viewId) : undefined;
        if (viewId !== undefined && !targetView) return;
        const prev = deepClone(targetView ? targetView.nodeColorOverrides ?? {} : state.doc.nodeColorOverrides);
        const next = deepClone(prev);
        for (const id of unique) {
          if (rgba === null) delete next[id];
          else next[id] = rgba >>> 0;
        }
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: rgba === null ? "Reset node color override" : "Set custom node color",
          apply: (d) => {
            if (viewId !== undefined) {
              const v = d.views.find((vw) => vw.id === viewId);
              if (v) v.nodeColorOverrides = deepClone(next);
            } else {
              d.nodeColorOverrides = deepClone(next);
            }
          },
          revert: (d) => {
            if (viewId !== undefined) {
              const v = d.views.find((vw) => vw.id === viewId);
              if (v) v.nodeColorOverrides = deepClone(prev);
            } else {
              d.nodeColorOverrides = deepClone(prev);
            }
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    setNodesOpacityOverride: (nodeIds, opacity, viewId) =>
      set((state) => {
        const unique = normalizeNodeIds(nodeIds);
        if (unique.length === 0) return;
        const targetView = viewId !== undefined ? state.doc.views.find((v) => v.id === viewId) : undefined;
        if (viewId !== undefined && !targetView) return;
        const prev = deepClone(targetView ? targetView.nodeOpacityOverrides ?? {} : state.doc.nodeOpacityOverrides);
        const next = deepClone(prev);
        const clamped = opacity === null ? null : Math.max(0.05, Math.min(1, Number(opacity.toFixed(2))));
        for (const id of unique) {
          if (clamped === null || clamped >= 0.995) delete next[id];
          else next[id] = clamped;
        }
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: clamped === null ? "Reset node opacity" : `Set node opacity ${Math.round(clamped * 100)}%`,
          apply: (d) => {
            if (viewId !== undefined) {
              const v = d.views.find((vw) => vw.id === viewId);
              if (v) v.nodeOpacityOverrides = deepClone(next);
            } else {
              d.nodeOpacityOverrides = deepClone(next);
            }
          },
          revert: (d) => {
            if (viewId !== undefined) {
              const v = d.views.find((vw) => vw.id === viewId);
              if (v) v.nodeOpacityOverrides = deepClone(prev);
            } else {
              d.nodeOpacityOverrides = deepClone(prev);
            }
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    setNodesLineweightOverride: (nodeIds, lineweightMm, viewId) =>
      set((state) => {
        const unique = normalizeNodeIds(nodeIds);
        if (unique.length === 0) return;
        const targetView = viewId !== undefined ? state.doc.views.find((v) => v.id === viewId) : undefined;
        if (viewId !== undefined && !targetView) return;
        const prev = deepClone(targetView ? targetView.nodeLineweightOverrides ?? {} : state.doc.nodeLineweightOverrides);
        const next = deepClone(prev);
        for (const id of unique) {
          if (lineweightMm === null) delete next[id];
          else next[id] = lineweightMm;
        }
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: lineweightMm === null ? "Reset node lineweight" : `Set node lineweight ${lineweightMm}mm`,
          apply: (d) => {
            if (viewId !== undefined) {
              const v = d.views.find((vw) => vw.id === viewId);
              if (v) v.nodeLineweightOverrides = deepClone(next);
            } else {
              d.nodeLineweightOverrides = deepClone(next);
            }
          },
          revert: (d) => {
            if (viewId !== undefined) {
              const v = d.views.find((vw) => vw.id === viewId);
              if (v) v.nodeLineweightOverrides = deepClone(prev);
            } else {
              d.nodeLineweightOverrides = deepClone(prev);
            }
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    setNodesLinetypeOverride: (nodeIds, linetype, viewId) =>
      set((state) => {
        const unique = normalizeNodeIds(nodeIds);
        if (unique.length === 0) return;
        const targetView = viewId !== undefined ? state.doc.views.find((v) => v.id === viewId) : undefined;
        if (viewId !== undefined && !targetView) return;
        const prev = deepClone(targetView ? targetView.nodeLinetypeOverrides ?? {} : state.doc.nodeLinetypeOverrides);
        const next = deepClone(prev);
        for (const id of unique) {
          if (linetype === null) delete next[id];
          else next[id] = linetype;
        }
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: linetype === null ? "Reset node linetype" : `Set node linetype ${linetype}`,
          apply: (d) => {
            if (viewId !== undefined) {
              const v = d.views.find((vw) => vw.id === viewId);
              if (v) v.nodeLinetypeOverrides = deepClone(next);
            } else {
              d.nodeLinetypeOverrides = deepClone(next);
            }
          },
          revert: (d) => {
            if (viewId !== undefined) {
              const v = d.views.find((vw) => vw.id === viewId);
              if (v) v.nodeLinetypeOverrides = deepClone(prev);
            } else {
              d.nodeLinetypeOverrides = deepClone(prev);
            }
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    setNodesFillOpacityOverride: (nodeIds, opacity, viewId) =>
      set((state) => {
        const unique = normalizeNodeIds(nodeIds);
        if (unique.length === 0) return;
        const targetView = viewId !== undefined ? state.doc.views.find((v) => v.id === viewId) : undefined;
        if (viewId !== undefined && !targetView) return;
        const clamped = opacity === null ? null : Math.max(0.05, Math.min(1.0, opacity));
        const prev = deepClone(
          targetView ? targetView.nodeFillOpacityOverrides ?? {} : state.doc.nodeFillOpacityOverrides
        );
        const next = deepClone(prev);
        for (const id of unique) {
          if (clamped === null || clamped >= 0.999) delete next[id];
          else next[id] = clamped;
        }
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: clamped === null ? "Reset body fill opacity" : `Set body fill opacity ${Math.round(clamped * 100)}%`,
          apply: (d) => {
            if (viewId !== undefined) {
              const v = d.views.find((vw) => vw.id === viewId);
              if (v) v.nodeFillOpacityOverrides = deepClone(next);
            } else {
              d.nodeFillOpacityOverrides = deepClone(next);
            }
          },
          revert: (d) => {
            if (viewId !== undefined) {
              const v = d.views.find((vw) => vw.id === viewId);
              if (v) v.nodeFillOpacityOverrides = deepClone(prev);
            } else {
              d.nodeFillOpacityOverrides = deepClone(prev);
            }
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    setNodesDisplayStyleOverride: (nodeIds, style, viewId) =>
      set((state) => {
        const unique = normalizeNodeIds(nodeIds);
        if (unique.length === 0) return;
        const targetView = viewId !== undefined ? state.doc.views.find((v) => v.id === viewId) : undefined;
        if (viewId !== undefined && !targetView) return;
        const prev = deepClone(
          targetView ? targetView.nodeDisplayStyleOverrides ?? {} : state.doc.nodeDisplayStyleOverrides
        );
        const next = deepClone(prev);
        for (const id of unique) {
          if (style === null || style === "auto") delete next[id];
          else next[id] = style;
        }
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: style === null || style === "auto" ? "Reset body display style" : `Set body display style ${style}`,
          apply: (d) => {
            if (viewId !== undefined) {
              const v = d.views.find((vw) => vw.id === viewId);
              if (v) v.nodeDisplayStyleOverrides = deepClone(next);
            } else {
              d.nodeDisplayStyleOverrides = deepClone(next);
            }
          },
          revert: (d) => {
            if (viewId !== undefined) {
              const v = d.views.find((vw) => vw.id === viewId);
              if (v) v.nodeDisplayStyleOverrides = deepClone(prev);
            } else {
              d.nodeDisplayStyleOverrides = deepClone(prev);
            }
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    resetNodesOverrides: (nodeIds, viewId) =>
      set((state) => {
        const unique = normalizeNodeIds(nodeIds);
        if (unique.length === 0) return;
        const targetView = viewId !== undefined ? state.doc.views.find((v) => v.id === viewId) : undefined;
        if (viewId !== undefined && !targetView) return;
        const src = targetView ?? state.doc;
        const prev = {
          layer: deepClone(src.nodeLayerOverrides ?? {}),
          color: deepClone(src.nodeColorOverrides ?? {}),
          opacity: deepClone(src.nodeOpacityOverrides ?? {}),
          fillOpacity: deepClone(src.nodeFillOpacityOverrides ?? {}),
          lw: deepClone(src.nodeLineweightOverrides ?? {}),
          lt: deepClone(src.nodeLinetypeOverrides ?? {}),
          ds: deepClone(src.nodeDisplayStyleOverrides ?? {}),
        };
        const next = {
          layer: deepClone(prev.layer),
          color: deepClone(prev.color),
          opacity: deepClone(prev.opacity),
          fillOpacity: deepClone(prev.fillOpacity),
          lw: deepClone(prev.lw),
          lt: deepClone(prev.lt),
          ds: deepClone(prev.ds),
        };
        for (const id of unique) {
          delete next.layer[id];
          delete next.color[id];
          delete next.opacity[id];
          delete next.fillOpacity[id];
          delete next.lw[id];
          delete next.lt[id];
          delete next.ds[id];
        }
        if (deepEqual(prev, next)) return;
        const writeAll = (d: CadDocumentData, vals: typeof prev) => {
          const dst = viewId !== undefined ? d.views.find((vw) => vw.id === viewId) : d;
          if (!dst) return;
          dst.nodeLayerOverrides = deepClone(vals.layer);
          dst.nodeColorOverrides = deepClone(vals.color);
          dst.nodeOpacityOverrides = deepClone(vals.opacity);
          dst.nodeFillOpacityOverrides = deepClone(vals.fillOpacity);
          dst.nodeLineweightOverrides = deepClone(vals.lw);
          dst.nodeLinetypeOverrides = deepClone(vals.lt);
          dst.nodeDisplayStyleOverrides = deepClone(vals.ds);
        };
        const cmd: DocumentCommand = {
          label: "Reset node appearance overrides",
          apply: (d) => writeAll(d, next),
          revert: (d) => writeAll(d, prev),
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    updateTextStyleDefault: (category, patch) =>
      set((state) => {
        const prev = deepClone(state.doc.textSettings.defaults[category]);
        const next: TextStyleConfig = deepClone({
          ...prev,
          ...patch,
          fontSizeMm: Math.max(0.8, Number(patch.fontSizeMm ?? prev.fontSizeMm) || prev.fontSizeMm),
        });
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: `Update ${category} text default`,
          apply: (d) => {
            d.textSettings.defaults[category] = deepClone(next);
          },
          revert: (d) => {
            d.textSettings.defaults[category] = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    upsertTextStylePreset: (preset) =>
      set((state) => {
        const prev = deepClone(state.doc.textSettings.presets);
        const cleanPreset = deepClone({
          ...preset,
          style: {
            ...preset.style,
            fontSizeMm: Math.max(0.8, Number(preset.style.fontSizeMm) || 2.5),
          },
        });
        const idx = prev.findIndex((p) => p.id === cleanPreset.id);
        const next = deepClone(prev);
        if (idx !== -1) next[idx] = cleanPreset;
        else next.push(cleanPreset);
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: idx !== -1 ? `Update text preset ${cleanPreset.name}` : `Add text preset ${cleanPreset.name}`,
          apply: (d) => {
            d.textSettings.presets = deepClone(next);
          },
          revert: (d) => {
            d.textSettings.presets = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    deleteTextStylePreset: (id) =>
      set((state) => {
        const prev = deepClone(state.doc.textSettings.presets);
        const next = prev.filter((p) => p.id !== id);
        if (next.length === prev.length) return;
        const cmd: DocumentCommand = {
          label: "Delete text style preset",
          apply: (d) => {
            d.textSettings.presets = deepClone(next);
          },
          revert: (d) => {
            d.textSettings.presets = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    applyTextStylePresetToCategory: (presetId, category) =>
      set((state) => {
        const preset = state.doc.textSettings.presets.find((p) => p.id === presetId);
        if (!preset) return;
        const prev = deepClone(state.doc.textSettings.defaults[category]);
        const next = deepClone(preset.style);
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: `Apply preset ${preset.name} to ${category}`,
          apply: (d) => {
            d.textSettings.defaults[category] = deepClone(next);
          },
          revert: (d) => {
            d.textSettings.defaults[category] = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    setHiddenNodeIds: (nodeIds) =>
      set((state) => {
        const prev = deepClone(state.doc.hiddenNodeIds);
        const next = normalizeNodeIds(nodeIds);
        if (sameNumberArray(prev, next)) return;
        const cmd: DocumentCommand = {
          label: "Update hidden assembly nodes",
          apply: (d) => {
            d.hiddenNodeIds = deepClone(next);
          },
          revert: (d) => {
            d.hiddenNodeIds = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    toggleNodesVisibility: (nodeIds, hidden, viewId) =>
      set((state) => {
        const uniqueTargets = normalizeNodeIds(nodeIds);
        if (uniqueTargets.length === 0) return;
        const targetView = viewId !== undefined ? state.doc.views.find((v) => v.id === viewId) : undefined;
        if (viewId !== undefined && !targetView) return;
        const prev = deepClone(targetView ? targetView.hiddenNodeIds ?? [] : state.doc.hiddenNodeIds);
        const hiddenSet = new Set(prev);
        const shouldHide =
          typeof hidden === "boolean"
            ? hidden
            : uniqueTargets.some((id) => !hiddenSet.has(id));
        if (shouldHide) {
          for (const id of uniqueTargets) hiddenSet.add(id);
        } else {
          for (const id of uniqueTargets) hiddenSet.delete(id);
        }
        const next = normalizeNodeIds(Array.from(hiddenSet));
        if (sameNumberArray(prev, next)) return;
        const cmd: DocumentCommand = {
          label: shouldHide ? "Hide assembly nodes" : "Show assembly nodes",
          apply: (d) => {
            if (viewId !== undefined) {
              const v = d.views.find((vw) => vw.id === viewId);
              if (v) v.hiddenNodeIds = deepClone(next);
            } else {
              d.hiddenNodeIds = deepClone(next);
            }
          },
          revert: (d) => {
            if (viewId !== undefined) {
              const v = d.views.find((vw) => vw.id === viewId);
              if (v) v.hiddenNodeIds = deepClone(prev);
            } else {
              d.hiddenNodeIds = deepClone(prev);
            }
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    isolateNodes: (visibleNodeIds, viewId) =>
      set((state) => {
        const visibleSet = new Set(visibleNodeIds);
        const next = normalizeNodeIds(
          state.doc.xcafNodes
            .filter((n) => !visibleSet.has(n.nodeId))
            .map((n) => n.nodeId)
        );
        if (viewId !== undefined) {
          const target = state.doc.views.find((v) => v.id === viewId);
          if (!target) return;
          const prev = deepClone(target.hiddenNodeIds ?? []);
          if (sameNumberArray(prev, next)) return;
          const cmd: DocumentCommand = {
            label: `Isolate nodes in ${target.name}`,
            apply: (d) => {
              const v = d.views.find((x) => x.id === viewId);
              if (v) v.hiddenNodeIds = deepClone(next);
            },
            revert: (d) => {
              const v = d.views.find((x) => x.id === viewId);
              if (v) v.hiddenNodeIds = deepClone(prev);
            },
          };
          cmd.apply(state.doc);
          state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
          state.redoStack = [];
          return;
        }
        const prev = deepClone(state.doc.hiddenNodeIds);
        if (sameNumberArray(prev, next)) return;
        const cmd: DocumentCommand = {
          label: "Isolate assembly nodes",
          apply: (d) => {
            d.hiddenNodeIds = deepClone(next);
          },
          revert: (d) => {
            d.hiddenNodeIds = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    showAllNodes: (viewId) =>
      set((state) => {
        if (viewId !== undefined) {
          const target = state.doc.views.find((v) => v.id === viewId);
          if (!target || !target.hiddenNodeIds || target.hiddenNodeIds.length === 0) return;
          const prev = deepClone(target.hiddenNodeIds);
          const cmd: DocumentCommand = {
            label: `Show all nodes in ${target.name}`,
            apply: (d) => {
              const v = d.views.find((x) => x.id === viewId);
              if (v) v.hiddenNodeIds = [];
            },
            revert: (d) => {
              const v = d.views.find((x) => x.id === viewId);
              if (v) v.hiddenNodeIds = deepClone(prev);
            },
          };
          cmd.apply(state.doc);
          state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
          state.redoStack = [];
          return;
        }
        if (state.doc.hiddenNodeIds.length === 0) return;
        const prev = deepClone(state.doc.hiddenNodeIds);
        const cmd: DocumentCommand = {
          label: "Show all assembly nodes",
          apply: (d) => {
            d.hiddenNodeIds = [];
          },
          revert: (d) => {
            d.hiddenNodeIds = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    setActiveView: (viewId) =>
      set((state) => {
        if (state.doc.views.some((v) => v.id === viewId)) {
          state.doc.activeViewId = viewId;
        }
      }),

    updateZCutPlane: (viewId, zCut) =>
      set((state) => {
        const view = state.doc.views.find((v) => v.id === viewId);
        if (!view) return;
        const prev: ZCutPlaneConfig = deepClone(view.zCut);
        const next: ZCutPlaneConfig = { ...prev, ...deepClone(zCut) };
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: "Update Z-Cut Plane",
          apply: (d) => {
            const target = d.views.find((v) => v.id === viewId);
            if (target) target.zCut = deepClone(next);
          },
          revert: (d) => {
            const target = d.views.find((v) => v.id === viewId);
            if (target) target.zCut = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    setViewOrientation: (viewId, orientation, viewMatrix, kind) =>
      set((state) => {
        const view = state.doc.views.find((v) => v.id === viewId);
        if (!view) return;
        const prevOrientation = view.orientation;
        const prevMatrix = deepClone(view.viewMatrix);
        const prevKind = view.kind;
        const nextMatrix = deepClone(viewMatrix);
        const nextKind: ViewKind =
          kind ?? (orientation === "isometric" || orientation === "dimetric" || orientation === "trimetric"
            ? orientation
            : "orthographic");
        if (
          prevOrientation === orientation &&
          prevKind === nextKind &&
          sameNumberArray(prevMatrix, nextMatrix)
        ) {
          return;
        }
        const cmd: DocumentCommand = {
          label: `Set view orientation (${orientation})`,
          apply: (d) => {
            const target = d.views.find((v) => v.id === viewId);
            if (!target) return;
            target.orientation = orientation;
            target.viewMatrix = deepClone(nextMatrix);
            target.kind = nextKind;
          },
          revert: (d) => {
            const target = d.views.find((v) => v.id === viewId);
            if (!target) return;
            target.orientation = prevOrientation;
            target.viewMatrix = deepClone(prevMatrix);
            target.kind = prevKind;
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    setViewProjectionTier: (viewId, tier) =>
      set((state) => {
        const view = state.doc.views.find((v) => v.id === viewId);
        if (!view) return;
        const prev = view.projectionTier;
        if (prev === tier) return;
        const cmd: DocumentCommand = {
          label: `Set projection tier (${tier})`,
          apply: (d) => {
            const target = d.views.find((v) => v.id === viewId);
            if (target) target.projectionTier = tier;
          },
          revert: (d) => {
            const target = d.views.find((v) => v.id === viewId);
            if (target) target.projectionTier = prev;
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    addView: (view) => {
      let createdId = 0;
      set((state) => {
        const maxId = state.doc.views.reduce((acc, v) => Math.max(acc, v.id), 0);
        const id =
          typeof view.id === "number" && Number.isFinite(view.id) ? view.id : maxId + 1;
        createdId = id;
        const existingIdx = state.doc.views.findIndex((v) => v.id === id);
        const prevView =
          existingIdx !== -1 ? deepClone(state.doc.views[existingIdx]) : undefined;
        const nextView: DrawingView = deepClone({ ...view, id });
        const prevActiveViewId = state.doc.activeViewId;
        const cmd: DocumentCommand = {
          label: prevView ? `Replace view ${nextView.name}` : `Add view ${nextView.name}`,
          apply: (d) => {
            const i = d.views.findIndex((v) => v.id === id);
            if (i !== -1) {
              d.views[i] = deepClone(nextView);
            } else {
              d.views.push(deepClone(nextView));
            }
            d.activeViewId = id;
          },
          revert: (d) => {
            if (prevView) {
              const i = d.views.findIndex((v) => v.id === id);
              if (i !== -1) {
                d.views[i] = deepClone(prevView);
              } else {
                const insertAt = Math.min(existingIdx, d.views.length);
                d.views.splice(insertAt, 0, deepClone(prevView));
              }
            } else {
              d.views = d.views.filter((v) => v.id !== id);
            }
            d.activeViewId = prevActiveViewId;
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      });
      return createdId;
    },

    updateView: (viewId, patch) =>
      set((state) => {
        const idx = state.doc.views.findIndex((v) => v.id === viewId);
        if (idx === -1) return;
        const prev = deepClone(state.doc.views[idx]);
        const next: DrawingView = deepClone({ ...prev, ...deepClone(patch), id: viewId });
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: `Update view ${prev.name}`,
          apply: (d) => {
            const i = d.views.findIndex((v) => v.id === viewId);
            if (i !== -1) d.views[i] = deepClone(next);
          },
          revert: (d) => {
            const i = d.views.findIndex((v) => v.id === viewId);
            if (i !== -1) d.views[i] = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    setViewRuntimeData: (viewId, data) =>
      set((state) => {
        const target = state.doc.views.find((v) => v.id === viewId);
        if (!target) return;
        if (data.ed2dPath !== undefined) target.ed2dPath = data.ed2dPath;
        if (data.cutLoops !== undefined) target.cutLoops = deepClone(data.cutLoops);
      }),

    deleteView: (viewId) =>
      set((state) => {
        if (state.doc.views.length <= 1) return;
        const idx = state.doc.views.findIndex((v) => v.id === viewId);
        if (idx === -1) return;
        const prev = deepClone(state.doc.views[idx]);
        const prevActiveViewId = state.doc.activeViewId;
        const removedHatches = deepClone(
          state.doc.hatches.filter((h) => h.viewId === viewId)
        );
        const cmd: DocumentCommand = {
          label: `Delete view ${prev.name}`,
          apply: (d) => {
            d.views = d.views.filter((v) => v.id !== viewId);
            d.hatches = d.hatches.filter((h) => h.viewId !== viewId);
            if (d.activeViewId === viewId && d.views.length > 0) {
              d.activeViewId = d.views[0].id;
            }
          },
          revert: (d) => {
            const insertAt = Math.min(idx, d.views.length);
            d.views.splice(insertAt, 0, deepClone(prev));
            for (const h of removedHatches) {
              if (!d.hatches.some((x) => x.id === h.id)) d.hatches.push(deepClone(h));
            }
            d.activeViewId = prevActiveViewId;
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    setActiveSheet: (sheetId) =>
      set((state) => {
        if (state.doc.sheets.some((s) => s.id === sheetId)) {
          state.doc.activeSheetId = sheetId;
          const firstOnSheet = state.doc.views.find(
            (v) => v.sheetId === sheetId && !v.suppressed
          );
          if (firstOnSheet) {
            state.doc.activeViewId = firstOnSheet.id;
          }
        }
      }),

    addSheet: (name, paperStandard = "ISO_A1") => {
      let createdId = "";
      set((state) => {
        const maxIdx = state.doc.sheets.reduce((acc, s) => {
          const match = /^sheet-(\d+)$/.exec(s.id);
          return match ? Math.max(acc, Number(match[1])) : acc;
        }, state.doc.sheets.length);
        const nextIdx = maxIdx + 1;
        const id = `sheet-${nextIdx}`;
        createdId = id;
        const dims = PAPER_DIMENSIONS_MM[paperStandard];
        const clonedTb = deepClone(
          state.doc.sheets[0]?.titleBlock ?? createDefaultTitleBlock()
        );
        const newSheet: DrawingSheet = {
          id,
          number: `S-${100 + nextIdx}`,
          name,
          paperStandard,
          widthMm: dims.widthMm,
          heightMm: dims.heightMm,
          titleBlock: clonedTb,
        };
        const prevActiveSheetId = state.doc.activeSheetId;
        const prevActiveViewId = state.doc.activeViewId;
        const cmd: DocumentCommand = {
          label: `Add sheet ${name}`,
          apply: (d) => {
            d.sheets.push(deepClone(newSheet));
            d.activeSheetId = id;
            const firstOnSheet = d.views.find((v) => v.sheetId === id && !v.suppressed);
            if (firstOnSheet) {
              d.activeViewId = firstOnSheet.id;
            }
          },
          revert: (d) => {
            d.sheets = d.sheets.filter((s) => s.id !== id);
            d.activeSheetId = prevActiveSheetId;
            d.activeViewId = prevActiveViewId;
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      });
      return createdId;
    },

    updateSheet: (sheetId, patch) =>
      set((state) => {
        const idx = state.doc.sheets.findIndex((s) => s.id === sheetId);
        if (idx === -1) return;
        const prev = deepClone(state.doc.sheets[idx]);
        const cleanPatch = deepClone(patch);
        const next: DrawingSheet = { ...prev, ...cleanPatch };
        if (cleanPatch.paperStandard && cleanPatch.paperStandard !== prev.paperStandard) {
          const stdDims = PAPER_DIMENSIONS_MM[cleanPatch.paperStandard];
          if (cleanPatch.widthMm === undefined) next.widthMm = stdDims.widthMm;
          if (cleanPatch.heightMm === undefined) next.heightMm = stdDims.heightMm;
        }
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: `Update sheet ${prev.number}`,
          apply: (d) => {
            const i = d.sheets.findIndex((s) => s.id === sheetId);
            if (i !== -1) d.sheets[i] = deepClone(next);
          },
          revert: (d) => {
            const i = d.sheets.findIndex((s) => s.id === sheetId);
            if (i !== -1) d.sheets[i] = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    updateTitleBlock: (sheetId, patch) =>
      set((state) => {
        const sheet = state.doc.sheets.find((s) => s.id === sheetId);
        if (!sheet) return;
        const prev = deepClone(sheet.titleBlock);
        const next: TitleBlockTemplate = deepClone({ ...prev, ...deepClone(patch) });
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: `Update title block (${sheet.number})`,
          apply: (d) => {
            const target = d.sheets.find((s) => s.id === sheetId);
            if (target) target.titleBlock = deepClone(next);
          },
          revert: (d) => {
            const target = d.sheets.find((s) => s.id === sheetId);
            if (target) target.titleBlock = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    deleteSheet: (sheetId) =>
      set((state) => {
        if (state.doc.sheets.length <= 1) return;
        const idx = state.doc.sheets.findIndex((s) => s.id === sheetId);
        if (idx === -1) return;
        const prev = deepClone(state.doc.sheets[idx]);
        const prevActiveSheetId = state.doc.activeSheetId;
        const removedHatches = deepClone(
          state.doc.hatches.filter((h) => h.sheetId === sheetId)
        );
        const cmd: DocumentCommand = {
          label: `Delete sheet ${prev.number}`,
          apply: (d) => {
            d.sheets = d.sheets.filter((s) => s.id !== sheetId);
            d.hatches = d.hatches.filter((h) => h.sheetId !== sheetId);
            if (d.activeSheetId === sheetId && d.sheets.length > 0) {
              d.activeSheetId = d.sheets[0].id;
            }
          },
          revert: (d) => {
            const insertAt = Math.min(idx, d.sheets.length);
            d.sheets.splice(insertAt, 0, deepClone(prev));
            for (const h of removedHatches) {
              if (!d.hatches.some((x) => x.id === h.id)) d.hatches.push(deepClone(h));
            }
            d.activeSheetId = prevActiveSheetId;
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    addSketchEntity: (entity) =>
      set((state) => {
        const existingIdx = state.doc.sketchEntities.findIndex((e) => e.id === entity.id);
        const prev =
          existingIdx !== -1 ? deepClone(state.doc.sketchEntities[existingIdx]) : undefined;
        const next = deepClone(entity);
        const cmd: DocumentCommand = {
          label: prev ? `Replace sketch ${next.kind}` : `Add sketch ${next.kind}`,
          apply: (d) => {
            const i = d.sketchEntities.findIndex((e) => e.id === next.id);
            if (i !== -1) {
              d.sketchEntities[i] = deepClone(next);
            } else {
              d.sketchEntities.push(deepClone(next));
            }
          },
          revert: (d) => {
            if (prev) {
              const i = d.sketchEntities.findIndex((e) => e.id === prev.id);
              if (i !== -1) {
                d.sketchEntities[i] = deepClone(prev);
              } else {
                const insertAt = Math.min(existingIdx, d.sketchEntities.length);
                d.sketchEntities.splice(insertAt, 0, deepClone(prev));
              }
            } else {
              d.sketchEntities = d.sketchEntities.filter((e) => e.id !== next.id);
            }
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    updateSketchEntity: (id, patch) =>
      set((state) => {
        const idx = state.doc.sketchEntities.findIndex((e) => e.id === id);
        if (idx === -1) return;
        const prev = deepClone(state.doc.sketchEntities[idx]);
        const next = deepClone({ ...prev, ...deepClone(patch), id }) as SketchEntity;
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: `Update sketch ${prev.kind}`,
          apply: (d) => {
            const i = d.sketchEntities.findIndex((e) => e.id === id);
            if (i !== -1) d.sketchEntities[i] = deepClone(next);
          },
          revert: (d) => {
            const i = d.sketchEntities.findIndex((e) => e.id === id);
            if (i !== -1) d.sketchEntities[i] = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    deleteSketchEntity: (id) =>
      set((state) => {
        const idx = state.doc.sketchEntities.findIndex((e) => e.id === id);
        if (idx === -1) return;
        const prev = deepClone(state.doc.sketchEntities[idx]);
        const cmd: DocumentCommand = {
          label: `Delete sketch ${prev.kind}`,
          apply: (d) => {
            d.sketchEntities = d.sketchEntities.filter((e) => e.id !== id);
          },
          revert: (d) => {
            const insertAt = Math.min(idx, d.sketchEntities.length);
            d.sketchEntities.splice(insertAt, 0, deepClone(prev));
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    addHatchRegion: (hatch) =>
      set((state) => {
        const existingIdx = state.doc.hatches.findIndex((h) => h.id === hatch.id);
        const prev =
          existingIdx !== -1 ? deepClone(state.doc.hatches[existingIdx]) : undefined;
        const next = deepClone(hatch);
        const cmd: DocumentCommand = {
          label: prev ? `Replace hatch (${next.pattern})` : `Add hatch (${next.pattern})`,
          apply: (d) => {
            const i = d.hatches.findIndex((h) => h.id === next.id);
            if (i !== -1) {
              d.hatches[i] = deepClone(next);
            } else {
              d.hatches.push(deepClone(next));
            }
          },
          revert: (d) => {
            if (prev) {
              const i = d.hatches.findIndex((h) => h.id === prev.id);
              if (i !== -1) {
                d.hatches[i] = deepClone(prev);
              } else {
                const insertAt = Math.min(existingIdx, d.hatches.length);
                d.hatches.splice(insertAt, 0, deepClone(prev));
              }
            } else {
              d.hatches = d.hatches.filter((h) => h.id !== next.id);
            }
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    updateHatchRegion: (id, patch) =>
      set((state) => {
        const idx = state.doc.hatches.findIndex((h) => h.id === id);
        if (idx === -1) return;
        const prev = deepClone(state.doc.hatches[idx]);
        const next: HatchRegion = deepClone({ ...prev, ...deepClone(patch), id });
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: "Update hatch region",
          apply: (d) => {
            const i = d.hatches.findIndex((h) => h.id === id);
            if (i !== -1) d.hatches[i] = deepClone(next);
          },
          revert: (d) => {
            const i = d.hatches.findIndex((h) => h.id === id);
            if (i !== -1) d.hatches[i] = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    deleteHatchRegion: (id) =>
      set((state) => {
        const idx = state.doc.hatches.findIndex((h) => h.id === id);
        if (idx === -1) return;
        const prev = deepClone(state.doc.hatches[idx]);
        const cmd: DocumentCommand = {
          label: "Delete hatch region",
          apply: (d) => {
            d.hatches = d.hatches.filter((h) => h.id !== id);
          },
          revert: (d) => {
            const insertAt = Math.min(idx, d.hatches.length);
            d.hatches.splice(insertAt, 0, deepClone(prev));
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    addDimension: (dimension) =>
      set((state) => {
        const existingIdx = state.doc.dimensions.findIndex((dim) => dim.id === dimension.id);
        const prev =
          existingIdx !== -1 ? deepClone(state.doc.dimensions[existingIdx]) : undefined;
        const next = deepClone(dimension);
        const cmd: DocumentCommand = {
          label: prev ? `Replace ${next.kind} dimension` : `Add ${next.kind} dimension`,
          apply: (d) => {
            const i = d.dimensions.findIndex((dim) => dim.id === next.id);
            if (i !== -1) {
              d.dimensions[i] = deepClone(next);
            } else {
              d.dimensions.push(deepClone(next));
            }
          },
          revert: (d) => {
            if (prev) {
              const i = d.dimensions.findIndex((dim) => dim.id === prev.id);
              if (i !== -1) {
                d.dimensions[i] = deepClone(prev);
              } else {
                const insertAt = Math.min(existingIdx, d.dimensions.length);
                d.dimensions.splice(insertAt, 0, deepClone(prev));
              }
            } else {
              d.dimensions = d.dimensions.filter((dim) => dim.id !== next.id);
            }
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    updateDimension: (id, patch) =>
      set((state) => {
        const idx = state.doc.dimensions.findIndex((dim) => dim.id === id);
        if (idx === -1) return;
        const prev = deepClone(state.doc.dimensions[idx]);
        const next: DimensionEntity = deepClone({ ...prev, ...deepClone(patch), id });
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: `Update ${prev.kind} dimension`,
          apply: (d) => {
            const i = d.dimensions.findIndex((dim) => dim.id === id);
            if (i !== -1) d.dimensions[i] = deepClone(next);
          },
          revert: (d) => {
            const i = d.dimensions.findIndex((dim) => dim.id === id);
            if (i !== -1) d.dimensions[i] = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    deleteDimension: (id) =>
      set((state) => {
        const idx = state.doc.dimensions.findIndex((dim) => dim.id === id);
        if (idx === -1) return;
        const prev = deepClone(state.doc.dimensions[idx]);
        const cmd: DocumentCommand = {
          label: `Delete ${prev.kind} dimension`,
          apply: (d) => {
            d.dimensions = d.dimensions.filter((dim) => dim.id !== id);
          },
          revert: (d) => {
            const insertAt = Math.min(idx, d.dimensions.length);
            d.dimensions.splice(insertAt, 0, deepClone(prev));
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    upsertBomTable: (table) =>
      set((state) => {
        const idx = state.doc.bomTables.findIndex((t) => t.id === table.id);
        const prev = idx !== -1 ? deepClone(state.doc.bomTables[idx]) : undefined;
        const next = deepClone(table);
        const cmd: DocumentCommand = {
          label: prev ? "Update BOM table" : "Add BOM table",
          apply: (d) => {
            const i = d.bomTables.findIndex((t) => t.id === next.id);
            if (i !== -1) {
              d.bomTables[i] = deepClone(next);
            } else {
              d.bomTables.push(deepClone(next));
            }
          },
          revert: (d) => {
            if (prev) {
              const i = d.bomTables.findIndex((t) => t.id === prev.id);
              if (i !== -1) {
                d.bomTables[i] = deepClone(prev);
              } else {
                const insertAt = Math.min(idx, d.bomTables.length);
                d.bomTables.splice(insertAt, 0, deepClone(prev));
              }
            } else {
              d.bomTables = d.bomTables.filter((t) => t.id !== next.id);
            }
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    deleteBomTable: (id) =>
      set((state) => {
        const idx = state.doc.bomTables.findIndex((t) => t.id === id);
        if (idx === -1) return;
        const prev = deepClone(state.doc.bomTables[idx]);
        const cmd: DocumentCommand = {
          label: "Delete BOM table",
          apply: (d) => {
            d.bomTables = d.bomTables.filter((t) => t.id !== id);
          },
          revert: (d) => {
            const insertAt = Math.min(idx, d.bomTables.length);
            d.bomTables.splice(insertAt, 0, deepClone(prev));
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    setBomOverride: (key, override) =>
      set((state) => {
        const hasPrev = Object.prototype.hasOwnProperty.call(state.doc.bomOverrides, key);
        const prev = hasPrev ? deepClone(state.doc.bomOverrides[key]) : undefined;
        const next = override ? deepClone(override) : null;
        if (!prev && !next) return;
        if (prev && next && deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: next ? `Set BOM override (${key})` : `Clear BOM override (${key})`,
          apply: (d) => {
            if (next) {
              d.bomOverrides[key] = deepClone(next);
            } else {
              delete d.bomOverrides[key];
            }
          },
          revert: (d) => {
            if (prev) {
              d.bomOverrides[key] = deepClone(prev);
            } else {
              delete d.bomOverrides[key];
            }
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    addBalloon: (balloon) =>
      set((state) => {
        const existingIdx = state.doc.balloons.findIndex((b) => b.id === balloon.id);
        const prev =
          existingIdx !== -1 ? deepClone(state.doc.balloons[existingIdx]) : undefined;
        const next = deepClone(balloon);
        const cmd: DocumentCommand = {
          label: prev ? `Replace balloon #${next.itemNumber}` : `Add balloon #${next.itemNumber}`,
          apply: (d) => {
            const i = d.balloons.findIndex((b) => b.id === next.id);
            if (i !== -1) {
              d.balloons[i] = deepClone(next);
            } else {
              d.balloons.push(deepClone(next));
            }
          },
          revert: (d) => {
            if (prev) {
              const i = d.balloons.findIndex((b) => b.id === prev.id);
              if (i !== -1) {
                d.balloons[i] = deepClone(prev);
              } else {
                const insertAt = Math.min(existingIdx, d.balloons.length);
                d.balloons.splice(insertAt, 0, deepClone(prev));
              }
            } else {
              d.balloons = d.balloons.filter((b) => b.id !== next.id);
            }
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    updateBalloon: (id, patch) =>
      set((state) => {
        const idx = state.doc.balloons.findIndex((b) => b.id === id);
        if (idx === -1) return;
        const prev = deepClone(state.doc.balloons[idx]);
        const next: BalloonCallout = deepClone({ ...prev, ...deepClone(patch), id });
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: `Update balloon #${prev.itemNumber}`,
          apply: (d) => {
            const i = d.balloons.findIndex((b) => b.id === id);
            if (i !== -1) d.balloons[i] = deepClone(next);
          },
          revert: (d) => {
            const i = d.balloons.findIndex((b) => b.id === id);
            if (i !== -1) d.balloons[i] = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    deleteBalloon: (id) =>
      set((state) => {
        const idx = state.doc.balloons.findIndex((b) => b.id === id);
        if (idx === -1) return;
        const prev = deepClone(state.doc.balloons[idx]);
        const cmd: DocumentCommand = {
          label: `Delete balloon #${prev.itemNumber}`,
          apply: (d) => {
            d.balloons = d.balloons.filter((b) => b.id !== id);
          },
          revert: (d) => {
            const insertAt = Math.min(idx, d.balloons.length);
            d.balloons.splice(insertAt, 0, deepClone(prev));
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    renumberBalloons: (updates) =>
      set((state) => {
        if (updates.length === 0) return;
        const updateMap = new Map(updates.map((u) => [u.id, deepClone(u)]));
        const prevBalloons = deepClone(state.doc.balloons);
        let changed = false;
        const nextBalloons = prevBalloons.map((b) => {
          const u = updateMap.get(b.id);
          if (!u) return b;
          const nextQuantity = u.quantity !== undefined ? u.quantity : b.quantity;
          if (u.itemNumber === b.itemNumber && nextQuantity === b.quantity) {
            return b;
          }
          changed = true;
          return {
            ...b,
            itemNumber: u.itemNumber,
            ...(u.quantity !== undefined ? { quantity: u.quantity } : {}),
          };
        });
        if (!changed) return;
        const cmd: DocumentCommand = {
          label: "Renumber balloons",
          apply: (d) => {
            d.balloons = deepClone(nextBalloons);
          },
          revert: (d) => {
            d.balloons = deepClone(prevBalloons);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    upsertCustomTable: (table) =>
      set((state) => {
        const idx = state.doc.customTables.findIndex((t) => t.id === table.id);
        const prev = idx !== -1 ? deepClone(state.doc.customTables[idx]) : undefined;
        const next = deepClone(table);
        if (prev && deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: prev ? `Update table "${next.title}"` : `Add table "${next.title}"`,
          apply: (d) => {
            const i = d.customTables.findIndex((t) => t.id === next.id);
            if (i !== -1) d.customTables[i] = deepClone(next);
            else d.customTables.push(deepClone(next));
          },
          revert: (d) => {
            if (prev) {
              const i = d.customTables.findIndex((t) => t.id === prev.id);
              if (i !== -1) d.customTables[i] = deepClone(prev);
              else d.customTables.splice(Math.min(idx, d.customTables.length), 0, deepClone(prev));
            } else {
              d.customTables = d.customTables.filter((t) => t.id !== next.id);
            }
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    updateCustomTable: (id, patch) =>
      set((state) => {
        const idx = state.doc.customTables.findIndex((t) => t.id === id);
        if (idx === -1) return;
        const prev = deepClone(state.doc.customTables[idx]);
        const next: CustomTable = deepClone({ ...prev, ...deepClone(patch), id });
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: `Update table "${prev.title}"`,
          apply: (d) => {
            const i = d.customTables.findIndex((t) => t.id === id);
            if (i !== -1) d.customTables[i] = deepClone(next);
          },
          revert: (d) => {
            const i = d.customTables.findIndex((t) => t.id === id);
            if (i !== -1) d.customTables[i] = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    deleteCustomTable: (id) =>
      set((state) => {
        const idx = state.doc.customTables.findIndex((t) => t.id === id);
        if (idx === -1) return;
        const prev = deepClone(state.doc.customTables[idx]);
        const cmd: DocumentCommand = {
          label: `Delete table "${prev.title}"`,
          apply: (d) => {
            d.customTables = d.customTables.filter((t) => t.id !== id);
          },
          revert: (d) => {
            d.customTables.splice(Math.min(idx, d.customTables.length), 0, deepClone(prev));
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    addScaleBar: (bar) =>
      set((state) => {
        const next = deepClone(bar);
        const cmd: DocumentCommand = {
          label: "Add scale bar",
          apply: (d) => {
            d.scaleBars.push(deepClone(next));
          },
          revert: (d) => {
            d.scaleBars = d.scaleBars.filter((x) => x.id !== next.id);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    updateScaleBar: (id, patch) =>
      set((state) => {
        const idx = state.doc.scaleBars.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(state.doc.scaleBars[idx]);
        const next: ScaleBarAnnotation = deepClone({ ...prev, ...deepClone(patch), id });
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: "Update scale bar",
          apply: (d) => {
            const i = d.scaleBars.findIndex((x) => x.id === id);
            if (i !== -1) d.scaleBars[i] = deepClone(next);
          },
          revert: (d) => {
            const i = d.scaleBars.findIndex((x) => x.id === id);
            if (i !== -1) d.scaleBars[i] = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    deleteScaleBar: (id) =>
      set((state) => {
        const idx = state.doc.scaleBars.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(state.doc.scaleBars[idx]);
        const cmd: DocumentCommand = {
          label: "Delete scale bar",
          apply: (d) => {
            d.scaleBars = d.scaleBars.filter((x) => x.id !== id);
          },
          revert: (d) => {
            d.scaleBars.splice(Math.min(idx, d.scaleBars.length), 0, deepClone(prev));
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    addCompass: (compass) =>
      set((state) => {
        const next = deepClone(compass);
        const cmd: DocumentCommand = {
          label: "Add compass",
          apply: (d) => {
            d.compasses.push(deepClone(next));
          },
          revert: (d) => {
            d.compasses = d.compasses.filter((x) => x.id !== next.id);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    updateCompass: (id, patch) =>
      set((state) => {
        const idx = state.doc.compasses.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(state.doc.compasses[idx]);
        const next: CompassAnnotation = deepClone({ ...prev, ...deepClone(patch), id });
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: "Update compass",
          apply: (d) => {
            const i = d.compasses.findIndex((x) => x.id === id);
            if (i !== -1) d.compasses[i] = deepClone(next);
          },
          revert: (d) => {
            const i = d.compasses.findIndex((x) => x.id === id);
            if (i !== -1) d.compasses[i] = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    deleteCompass: (id) =>
      set((state) => {
        const idx = state.doc.compasses.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(state.doc.compasses[idx]);
        const cmd: DocumentCommand = {
          label: "Delete compass",
          apply: (d) => {
            d.compasses = d.compasses.filter((x) => x.id !== id);
          },
          revert: (d) => {
            d.compasses.splice(Math.min(idx, d.compasses.length), 0, deepClone(prev));
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    applyTitleBlockTemplate: (sheetId, template, applyToAll = false) =>
      set((state) => {
        const nextTb = deepClone(template);
        const targets = applyToAll
          ? state.doc.sheets
          : state.doc.sheets.filter((s) => s.id === sheetId);
        if (targets.length === 0) return;
        const prevMap = targets.map((s) => ({ id: s.id, tb: deepClone(s.titleBlock) }));
        const cmd: DocumentCommand = {
          label: applyToAll ? `Apply title block to all sheets` : `Apply title block (${nextTb.name})`,
          apply: (d) => {
            for (const entry of prevMap) {
              const target = d.sheets.find((s) => s.id === entry.id);
              if (target) target.titleBlock = deepClone(nextTb);
            }
          },
          revert: (d) => {
            for (const entry of prevMap) {
              const target = d.sheets.find((s) => s.id === entry.id);
              if (target) target.titleBlock = deepClone(entry.tb);
            }
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    addGdtFrame: (frame) =>
      set((state) => {
        const next = deepClone(frame);
        const cmd: DocumentCommand = {
          label: "Add GD&T frame",
          apply: (d) => {
            d.gdtFrames = [...(d.gdtFrames ?? []).filter((x) => x.id !== next.id), deepClone(next)];
          },
          revert: (d) => {
            d.gdtFrames = (d.gdtFrames ?? []).filter((x) => x.id !== next.id);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    updateGdtFrame: (id, patch) =>
      set((state) => {
        const list = state.doc.gdtFrames ?? [];
        const idx = list.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(list[idx]);
        const next = deepClone({ ...prev, ...deepClone(patch), id });
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: "Update GD&T frame",
          apply: (d) => {
            const arr = d.gdtFrames ?? [];
            const i = arr.findIndex((x) => x.id === id);
            if (i !== -1) arr[i] = deepClone(next);
          },
          revert: (d) => {
            const arr = d.gdtFrames ?? [];
            const i = arr.findIndex((x) => x.id === id);
            if (i !== -1) arr[i] = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    deleteGdtFrame: (id) =>
      set((state) => {
        const list = state.doc.gdtFrames ?? [];
        const idx = list.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(list[idx]);
        const cmd: DocumentCommand = {
          label: "Delete GD&T frame",
          apply: (d) => {
            d.gdtFrames = (d.gdtFrames ?? []).filter((x) => x.id !== id);
          },
          revert: (d) => {
            const arr = d.gdtFrames ?? [];
            arr.splice(Math.min(idx, arr.length), 0, deepClone(prev));
            d.gdtFrames = arr;
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    addDatumTag: (tag) =>
      set((state) => {
        const next = deepClone(tag);
        const cmd: DocumentCommand = {
          label: `Add datum tag ${next.label}`,
          apply: (d) => {
            d.datumTags = [...(d.datumTags ?? []).filter((x) => x.id !== next.id), deepClone(next)];
          },
          revert: (d) => {
            d.datumTags = (d.datumTags ?? []).filter((x) => x.id !== next.id);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    updateDatumTag: (id, patch) =>
      set((state) => {
        const list = state.doc.datumTags ?? [];
        const idx = list.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(list[idx]);
        const next = deepClone({ ...prev, ...deepClone(patch), id });
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: "Update datum tag",
          apply: (d) => {
            const arr = d.datumTags ?? [];
            const i = arr.findIndex((x) => x.id === id);
            if (i !== -1) arr[i] = deepClone(next);
          },
          revert: (d) => {
            const arr = d.datumTags ?? [];
            const i = arr.findIndex((x) => x.id === id);
            if (i !== -1) arr[i] = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    deleteDatumTag: (id) =>
      set((state) => {
        const list = state.doc.datumTags ?? [];
        const idx = list.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(list[idx]);
        const cmd: DocumentCommand = {
          label: "Delete datum tag",
          apply: (d) => {
            d.datumTags = (d.datumTags ?? []).filter((x) => x.id !== id);
          },
          revert: (d) => {
            const arr = d.datumTags ?? [];
            arr.splice(Math.min(idx, arr.length), 0, deepClone(prev));
            d.datumTags = arr;
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    addSurfaceFinish: (sym) =>
      set((state) => {
        const next = deepClone(sym);
        const cmd: DocumentCommand = {
          label: "Add surface finish symbol",
          apply: (d) => {
            d.surfaceFinishes = [...(d.surfaceFinishes ?? []).filter((x) => x.id !== next.id), deepClone(next)];
          },
          revert: (d) => {
            d.surfaceFinishes = (d.surfaceFinishes ?? []).filter((x) => x.id !== next.id);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    updateSurfaceFinish: (id, patch) =>
      set((state) => {
        const list = state.doc.surfaceFinishes ?? [];
        const idx = list.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(list[idx]);
        const next = deepClone({ ...prev, ...deepClone(patch), id });
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: "Update surface finish",
          apply: (d) => {
            const arr = d.surfaceFinishes ?? [];
            const i = arr.findIndex((x) => x.id === id);
            if (i !== -1) arr[i] = deepClone(next);
          },
          revert: (d) => {
            const arr = d.surfaceFinishes ?? [];
            const i = arr.findIndex((x) => x.id === id);
            if (i !== -1) arr[i] = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    deleteSurfaceFinish: (id) =>
      set((state) => {
        const list = state.doc.surfaceFinishes ?? [];
        const idx = list.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(list[idx]);
        const cmd: DocumentCommand = {
          label: "Delete surface finish",
          apply: (d) => {
            d.surfaceFinishes = (d.surfaceFinishes ?? []).filter((x) => x.id !== id);
          },
          revert: (d) => {
            const arr = d.surfaceFinishes ?? [];
            arr.splice(Math.min(idx, arr.length), 0, deepClone(prev));
            d.surfaceFinishes = arr;
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    addWeldSymbol: (sym) =>
      set((state) => {
        const next = deepClone(sym);
        const cmd: DocumentCommand = {
          label: "Add weld symbol",
          apply: (d) => {
            d.weldSymbols = [...(d.weldSymbols ?? []).filter((x) => x.id !== next.id), deepClone(next)];
          },
          revert: (d) => {
            d.weldSymbols = (d.weldSymbols ?? []).filter((x) => x.id !== next.id);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    updateWeldSymbol: (id, patch) =>
      set((state) => {
        const list = state.doc.weldSymbols ?? [];
        const idx = list.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(list[idx]);
        const next = deepClone({ ...prev, ...deepClone(patch), id });
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: "Update weld symbol",
          apply: (d) => {
            const arr = d.weldSymbols ?? [];
            const i = arr.findIndex((x) => x.id === id);
            if (i !== -1) arr[i] = deepClone(next);
          },
          revert: (d) => {
            const arr = d.weldSymbols ?? [];
            const i = arr.findIndex((x) => x.id === id);
            if (i !== -1) arr[i] = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    deleteWeldSymbol: (id) =>
      set((state) => {
        const list = state.doc.weldSymbols ?? [];
        const idx = list.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(list[idx]);
        const cmd: DocumentCommand = {
          label: "Delete weld symbol",
          apply: (d) => {
            d.weldSymbols = (d.weldSymbols ?? []).filter((x) => x.id !== id);
          },
          revert: (d) => {
            const arr = d.weldSymbols ?? [];
            arr.splice(Math.min(idx, arr.length), 0, deepClone(prev));
            d.weldSymbols = arr;
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    upsertRevisionTable: (table) =>
      set((state) => {
        const list = state.doc.revisionTables ?? [];
        const idx = list.findIndex((t) => t.id === table.id);
        const prev = idx !== -1 ? deepClone(list[idx]) : undefined;
        const next = deepClone(table);
        const cmd: DocumentCommand = {
          label: prev ? "Update revision table" : "Add revision table",
          apply: (d) => {
            const arr = d.revisionTables ?? [];
            const i = arr.findIndex((t) => t.id === next.id);
            if (i !== -1) arr[i] = deepClone(next);
            else arr.push(deepClone(next));
            d.revisionTables = arr;
          },
          revert: (d) => {
            const arr = d.revisionTables ?? [];
            if (prev) {
              const i = arr.findIndex((t) => t.id === prev.id);
              if (i !== -1) arr[i] = deepClone(prev);
              else arr.splice(Math.min(idx, arr.length), 0, deepClone(prev));
              d.revisionTables = arr;
            } else {
              d.revisionTables = arr.filter((t) => t.id !== next.id);
            }
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    deleteRevisionTable: (id) =>
      set((state) => {
        const list = state.doc.revisionTables ?? [];
        const idx = list.findIndex((t) => t.id === id);
        if (idx === -1) return;
        const prev = deepClone(list[idx]);
        const cmd: DocumentCommand = {
          label: "Delete revision table",
          apply: (d) => {
            d.revisionTables = (d.revisionTables ?? []).filter((t) => t.id !== id);
          },
          revert: (d) => {
            const arr = d.revisionTables ?? [];
            arr.splice(Math.min(idx, arr.length), 0, deepClone(prev));
            d.revisionTables = arr;
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    upsertHoleTable: (table) =>
      set((state) => {
        const list = state.doc.holeTables ?? [];
        const idx = list.findIndex((t) => t.id === table.id);
        const prev = idx !== -1 ? deepClone(list[idx]) : undefined;
        const next = deepClone(table);
        const cmd: DocumentCommand = {
          label: prev ? "Update hole table" : "Add hole table",
          apply: (d) => {
            const arr = d.holeTables ?? [];
            const i = arr.findIndex((t) => t.id === next.id);
            if (i !== -1) arr[i] = deepClone(next);
            else arr.push(deepClone(next));
            d.holeTables = arr;
          },
          revert: (d) => {
            const arr = d.holeTables ?? [];
            if (prev) {
              const i = arr.findIndex((t) => t.id === prev.id);
              if (i !== -1) arr[i] = deepClone(prev);
              else arr.splice(Math.min(idx, arr.length), 0, deepClone(prev));
              d.holeTables = arr;
            } else {
              d.holeTables = arr.filter((t) => t.id !== next.id);
            }
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    deleteHoleTable: (id) =>
      set((state) => {
        const list = state.doc.holeTables ?? [];
        const idx = list.findIndex((t) => t.id === id);
        if (idx === -1) return;
        const prev = deepClone(list[idx]);
        const cmd: DocumentCommand = {
          label: "Delete hole table",
          apply: (d) => {
            d.holeTables = (d.holeTables ?? []).filter((t) => t.id !== id);
          },
          revert: (d) => {
            const arr = d.holeTables ?? [];
            arr.splice(Math.min(idx, arr.length), 0, deepClone(prev));
            d.holeTables = arr;
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    setProjectionStandard: (standard) =>
      set((state) => {
        const prev = state.doc.projectionStandard ?? "third_angle";
        if (prev === standard) return;
        const cmd: DocumentCommand = {
          label: `Set projection standard (${standard})`,
          apply: (d) => { d.projectionStandard = standard; },
          revert: (d) => { d.projectionStandard = prev; },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    setDisplayUnits: (units) =>
      set((state) => {
        const prev = state.doc.displayUnits ?? "mm";
        if (prev === units) return;
        const cmd: DocumentCommand = {
          label: `Set display units (${units})`,
          apply: (d) => { d.displayUnits = units; },
          revert: (d) => { d.displayUnits = prev; },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    moveViewWithAlignment: (viewId, deltaSheetMm) =>
      set((state) => {
        const target = state.doc.views.find((v) => v.id === viewId);
        if (!target) return;
        let dx = deltaSheetMm.x;
        let dy = deltaSheetMm.y;
        if (target.alignmentLocked && target.parentViewId !== undefined) {
          const dir = target.projectionDirection;
          if (dir === "above" || dir === "below") dx = 0;
          else if (dir === "left" || dir === "right") dy = 0;
        }
        if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return;

        const sheet =
          state.doc.sheets.find((s) => s.id === target.sheetId) ?? state.doc.sheets[0];
        const fallbackRect = (() => {
          const W = sheet?.widthMm ?? 841;
          const H = sheet?.heightMm ?? 594;
          const mL = sheet?.titleBlock.marginLeftMm ?? 20;
          const mR = sheet?.titleBlock.marginRightMm ?? 10;
          const mT = sheet?.titleBlock.marginTopMm ?? 10;
          const mB = sheet?.titleBlock.marginBottomMm ?? 10;
          const tbH = sheet?.titleBlock.heightMm ?? 52;
          return {
            x: mL + 6,
            y: mB + tbH + 6,
            width: Math.max(40, W - mL - mR - 12),
            height: Math.max(40, H - mT - mB - tbH - 12),
          };
        })();
        const autoRects = (() => {
          if (!sheet) return new Map<number, SheetRectMm>();
          const sheetViews = state.doc.views.filter((v) => v.sheetId === sheet.id && !v.suppressed);
          const layout = computeSheetLayout(sheet, state.doc, target);
          return computeViewSheetRects(layout, sheetViews.length > 0 ? sheetViews : [target]);
        })();

        // Collect target + any alignment-locked orthogonal children transitively
        const movedIds: number[] = [viewId];
        const queue: Array<{ id: number; ddx: number; ddy: number }> = [{ id: viewId, ddx: dx, ddy: dy }];
        const deltas = new Map<number, { ddx: number; ddy: number }>([[viewId, { ddx: dx, ddy: dy }]]);

        while (queue.length > 0) {
          const cur = queue.shift()!;
          for (const child of state.doc.views) {
            if (child.parentViewId !== cur.id || !child.alignmentLocked) continue;
            if (deltas.has(child.id)) continue;
            const cdir = child.projectionDirection;
            const cdx = cdir === "above" || cdir === "below" ? cur.ddx : 0;
            const cdy = cdir === "left" || cdir === "right" ? cur.ddy : 0;
            if (Math.abs(cdx) > 1e-6 || Math.abs(cdy) > 1e-6) {
              deltas.set(child.id, { ddx: cdx, ddy: cdy });
              movedIds.push(child.id);
              queue.push({ id: child.id, ddx: cdx, ddy: cdy });
            }
          }
        }

        const prevRects = movedIds.map((id) => {
          const v = state.doc.views.find((x) => x.id === id)!;
          return { id, rect: v.viewportRectMm ? deepClone(v.viewportRectMm) : undefined };
        });
        const nextRects = movedIds.map((id) => {
          const v = state.doc.views.find((x) => x.id === id)!;
          const base = v.viewportRectMm ?? autoRects.get(id) ?? fallbackRect;
          const d = deltas.get(id)!;
          return {
            id,
            rect: {
              x: Number((base.x + d.ddx).toFixed(2)),
              y: Number((base.y + d.ddy).toFixed(2)),
              width: base.width,
              height: base.height,
            },
          };
        });

        const cmd: DocumentCommand = {
          label: `Move view ${target.name}`,
          apply: (d) => {
            for (const nr of nextRects) {
              const v = d.views.find((x) => x.id === nr.id);
              if (v) v.viewportRectMm = deepClone(nr.rect);
            }
          },
          revert: (d) => {
            for (const pr of prevRects) {
              const v = d.views.find((x) => x.id === pr.id);
              if (v) v.viewportRectMm = pr.rect ? deepClone(pr.rect) : undefined;
            }
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    setViewAlignmentLocked: (viewId, locked) =>
      set((state) => {
        const v = state.doc.views.find((x) => x.id === viewId);
        if (!v) return;
        const prevLocked = v.alignmentLocked;
        const prevRect = v.viewportRectMm ? deepClone(v.viewportRectMm) : undefined;
        let nextRect = prevRect ? deepClone(prevRect) : undefined;
        if (locked && v.parentViewId !== undefined && nextRect) {
          const parent = state.doc.views.find((x) => x.id === v.parentViewId);
          if (parent?.viewportRectMm) {
            const pcx = parent.viewportRectMm.x + parent.viewportRectMm.width * 0.5;
            const pcy = parent.viewportRectMm.y + parent.viewportRectMm.height * 0.5;
            if (v.projectionDirection === "above" || v.projectionDirection === "below") {
              nextRect.x = Number((pcx - nextRect.width * 0.5).toFixed(2));
            } else if (v.projectionDirection === "left" || v.projectionDirection === "right") {
              nextRect.y = Number((pcy - nextRect.height * 0.5).toFixed(2));
            }
          }
        }
        const cmd: DocumentCommand = {
          label: locked ? `Lock alignment (${v.name})` : `Unlock alignment (${v.name})`,
          apply: (d) => {
            const t = d.views.find((x) => x.id === viewId);
            if (!t) return;
            t.alignmentLocked = locked;
            if (nextRect) t.viewportRectMm = deepClone(nextRect);
          },
          revert: (d) => {
            const t = d.views.find((x) => x.id === viewId);
            if (!t) return;
            t.alignmentLocked = prevLocked;
            t.viewportRectMm = prevRect ? deepClone(prevRect) : undefined;
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    setViewScaleAndResize: (viewId, scale, modelBbox2d) =>
      set((state) => {
        const v = state.doc.views.find((x) => x.id === viewId);
        if (!v) return;
        const safeScale = Math.max(0.0001, Math.min(100, Number(scale) || 0.01));
        const prevScale = v.scale;
        const prevRect = v.viewportRectMm ? deepClone(v.viewportRectMm) : undefined;
        let nextRect = prevRect ? deepClone(prevRect) : undefined;
        const sheet = state.doc.sheets.find((s) => s.id === v.sheetId) ?? state.doc.sheets[0];
        if (!nextRect && sheet && modelBbox2d && modelBbox2d[2] > modelBbox2d[0] && modelBbox2d[3] > modelBbox2d[1]) {
          const layout = computeSheetLayout(sheet, state.doc, v);
          const sz = computeViewFrameSizeForScale(modelBbox2d, safeScale, 28, v.rotationDeg ?? 0);
          const cx = layout.viewportRect.x + layout.viewportRect.width * 0.5;
          const cy = layout.viewportRect.y + layout.viewportRect.height * 0.5;
          nextRect = {
            x: Number((cx - sz.width * 0.5).toFixed(2)),
            y: Number((cy - sz.height * 0.5).toFixed(2)),
            width: sz.width,
            height: sz.height,
          };
        } else if (prevRect) {
          if (v.kind === "detail" && v.detailRadiusMm && v.detailRadiusMm > 0) {
            const cx = prevRect.x + prevRect.width * 0.5;
            const cy = prevRect.y + prevRect.height * 0.5;
            const sz = computeDetailFrameSizeForScale(v.detailRadiusMm, safeScale, 20);
            nextRect = {
              x: Number((cx - sz.width * 0.5).toFixed(2)),
              y: Number((cy - sz.height * 0.5).toFixed(2)),
              width: sz.width,
              height: sz.height,
            };
          } else if (
            modelBbox2d &&
            modelBbox2d[2] > modelBbox2d[0] &&
            modelBbox2d[3] > modelBbox2d[1]
          ) {
            nextRect = resizeViewRectKeepingCenter(
              prevRect,
              modelBbox2d,
              safeScale,
              28,
              v.rotationDeg ?? 0
            );
          }
        }
        if (nextRect) {
          if (sheet) {
            const mL = sheet.titleBlock.marginLeftMm ?? 20;
            const mR = sheet.titleBlock.marginRightMm ?? 10;
            const mT = sheet.titleBlock.marginTopMm ?? 10;
            const mB = sheet.titleBlock.marginBottomMm ?? 10;
            const maxW = Math.max(20, sheet.widthMm - mL - mR - 8);
            const maxH = Math.max(20, sheet.heightMm - mT - mB - 12);
            const clampedW = Math.min(nextRect.width, maxW);
            const clampedH = Math.min(nextRect.height, maxH);
            const minX = mL + 4;
            const minY = mB + 4;
            const maxX = mL + 4 + maxW - clampedW;
            const maxY = mB + 4 + maxH - clampedH;
            nextRect = {
              x: Number(Math.max(minX, Math.min(maxX, nextRect.x)).toFixed(2)),
              y: Number(Math.max(minY, Math.min(maxY, nextRect.y)).toFixed(2)),
              width: Number(clampedW.toFixed(2)),
              height: Number(clampedH.toFixed(2)),
            };
          }
          if (v.alignmentLocked && v.parentViewId !== undefined && v.projectionDirection) {
            const parent = state.doc.views.find((p) => p.id === v.parentViewId);
            const pRect = parent?.viewportRectMm;
            if (pRect) {
              const pcx = pRect.x + pRect.width * 0.5;
              const pcy = pRect.y + pRect.height * 0.5;
              if (v.projectionDirection === "above" || v.projectionDirection === "below") {
                nextRect.x = Number((pcx - nextRect.width * 0.5).toFixed(2));
              } else if (v.projectionDirection === "left" || v.projectionDirection === "right") {
                nextRect.y = Number((pcy - nextRect.height * 0.5).toFixed(2));
              }
            }
          }
        }
        const cmd: DocumentCommand = {
          label: `Scale view ${v.name}`,
          apply: (d) => {
            const t = d.views.find((x) => x.id === viewId);
            if (!t) return;
            t.scale = safeScale;
            if (nextRect) t.viewportRectMm = deepClone(nextRect);
          },
          revert: (d) => {
            const t = d.views.find((x) => x.id === viewId);
            if (!t) return;
            t.scale = prevScale;
            t.viewportRectMm = prevRect ? deepClone(prevRect) : undefined;
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    resizeViewFrameToGeometry: (viewId, modelBbox2d) =>
      set((state) => {
        const v = state.doc.views.find((x) => x.id === viewId);
        if (!v) return;
        const sheet = state.doc.sheets.find((s) => s.id === v.sheetId) ?? state.doc.sheets[0];
        let prevRect = v.viewportRectMm;
        if (!prevRect) {
          if (!sheet || !modelBbox2d || !(modelBbox2d[2] > modelBbox2d[0] && modelBbox2d[3] > modelBbox2d[1])) {
            return;
          }
          const layout = computeSheetLayout(sheet, state.doc, v);
          prevRect = layout.viewportRect;
        }
        let nextRect = deepClone(prevRect);
        if (v.kind === "detail" && v.detailRadiusMm && v.detailRadiusMm > 0) {
          const cx = prevRect.x + prevRect.width * 0.5;
          const cy = prevRect.y + prevRect.height * 0.5;
          const sz = computeDetailFrameSizeForScale(v.detailRadiusMm, v.scale, 20);
          nextRect = {
            x: Number((cx - sz.width * 0.5).toFixed(2)),
            y: Number((cy - sz.height * 0.5).toFixed(2)),
            width: sz.width,
            height: sz.height,
          };
        } else if (
          modelBbox2d &&
          modelBbox2d[2] > modelBbox2d[0] &&
          modelBbox2d[3] > modelBbox2d[1]
        ) {
          nextRect = resizeViewRectKeepingCenter(
            prevRect,
            modelBbox2d,
            v.scale,
            28,
            v.rotationDeg ?? 0
          );
        } else {
          return;
        }
        if (sheet) {
          const mL = sheet.titleBlock.marginLeftMm ?? 20;
          const mR = sheet.titleBlock.marginRightMm ?? 10;
          const mT = sheet.titleBlock.marginTopMm ?? 10;
          const mB = sheet.titleBlock.marginBottomMm ?? 10;
          const maxW = Math.max(20, sheet.widthMm - mL - mR - 8);
          const maxH = Math.max(20, sheet.heightMm - mT - mB - 12);
          const clampedW = Math.min(nextRect.width, maxW);
          const clampedH = Math.min(nextRect.height, maxH);
          const minX = mL + 4;
          const minY = mB + 4;
          const maxX = mL + 4 + maxW - clampedW;
          const maxY = mB + 4 + maxH - clampedH;
          nextRect = {
            x: Number(Math.max(minX, Math.min(maxX, nextRect.x)).toFixed(2)),
            y: Number(Math.max(minY, Math.min(maxY, nextRect.y)).toFixed(2)),
            width: Number(clampedW.toFixed(2)),
            height: Number(clampedH.toFixed(2)),
          };
        }
        if (v.alignmentLocked && v.parentViewId !== undefined && v.projectionDirection) {
          const parent = state.doc.views.find((p) => p.id === v.parentViewId);
          const pRect = parent?.viewportRectMm;
          if (pRect) {
            const pcx = pRect.x + pRect.width * 0.5;
            const pcy = pRect.y + pRect.height * 0.5;
            if (v.projectionDirection === "above" || v.projectionDirection === "below") {
              nextRect.x = Number((pcx - nextRect.width * 0.5).toFixed(2));
            } else if (v.projectionDirection === "left" || v.projectionDirection === "right") {
              nextRect.y = Number((pcy - nextRect.height * 0.5).toFixed(2));
            }
          }
        }
        v.viewportRectMm = nextRect;
      }),

    addProjectionSymbol: (sym) =>
      set((state) => {
        const item = deepClone(sym);
        const cmd: DocumentCommand = {
          label: `Add ${sym.standard} symbol`,
          apply: (d) => { d.projectionSymbols = [...(d.projectionSymbols ?? []), deepClone(item)]; },
          revert: (d) => { d.projectionSymbols = (d.projectionSymbols ?? []).filter((x) => x.id !== item.id); },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),
    updateProjectionSymbol: (id, patch) =>
      set((state) => {
        const list = state.doc.projectionSymbols ?? [];
        const idx = list.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(list[idx]);
        const next = deepClone({ ...prev, ...patch, id });
        const cmd: DocumentCommand = {
          label: "Update projection symbol",
          apply: (d) => { const arr = d.projectionSymbols ?? []; const i = arr.findIndex((x) => x.id === id); if (i !== -1) arr[i] = deepClone(next); },
          revert: (d) => { const arr = d.projectionSymbols ?? []; const i = arr.findIndex((x) => x.id === id); if (i !== -1) arr[i] = deepClone(prev); },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),
    deleteProjectionSymbol: (id) =>
      set((state) => {
        const list = state.doc.projectionSymbols ?? [];
        const idx = list.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(list[idx]);
        const cmd: DocumentCommand = {
          label: "Delete projection symbol",
          apply: (d) => { d.projectionSymbols = (d.projectionSymbols ?? []).filter((x) => x.id !== id); },
          revert: (d) => { const arr = d.projectionSymbols ?? []; arr.splice(Math.min(idx, arr.length), 0, deepClone(prev)); d.projectionSymbols = arr; },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    addCenterMark: (cm) =>
      set((state) => {
        const item = deepClone(cm);
        const cmd: DocumentCommand = {
          label: "Add center mark",
          apply: (d) => { d.centerMarks = [...(d.centerMarks ?? []), deepClone(item)]; },
          revert: (d) => { d.centerMarks = (d.centerMarks ?? []).filter((x) => x.id !== item.id); },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),
    updateCenterMark: (id, patch) =>
      set((state) => {
        const list = state.doc.centerMarks ?? [];
        const idx = list.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(list[idx]);
        const next = deepClone({ ...prev, ...patch, id });
        const cmd: DocumentCommand = {
          label: "Update center mark",
          apply: (d) => { const arr = d.centerMarks ?? []; const i = arr.findIndex((x) => x.id === id); if (i !== -1) arr[i] = deepClone(next); },
          revert: (d) => { const arr = d.centerMarks ?? []; const i = arr.findIndex((x) => x.id === id); if (i !== -1) arr[i] = deepClone(prev); },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),
    deleteCenterMark: (id) =>
      set((state) => {
        const list = state.doc.centerMarks ?? [];
        const idx = list.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(list[idx]);
        const cmd: DocumentCommand = {
          label: "Delete center mark",
          apply: (d) => { d.centerMarks = (d.centerMarks ?? []).filter((x) => x.id !== id); },
          revert: (d) => { const arr = d.centerMarks ?? []; arr.splice(Math.min(idx, arr.length), 0, deepClone(prev)); d.centerMarks = arr; },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    addCenterline: (cl) =>
      set((state) => {
        const item = deepClone(cl);
        const cmd: DocumentCommand = {
          label: "Add centerline",
          apply: (d) => { d.centerlines = [...(d.centerlines ?? []), deepClone(item)]; },
          revert: (d) => { d.centerlines = (d.centerlines ?? []).filter((x) => x.id !== item.id); },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),
    updateCenterline: (id, patch) =>
      set((state) => {
        const list = state.doc.centerlines ?? [];
        const idx = list.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(list[idx]);
        const next = deepClone({ ...prev, ...patch, id });
        const cmd: DocumentCommand = {
          label: "Update centerline",
          apply: (d) => { const arr = d.centerlines ?? []; const i = arr.findIndex((x) => x.id === id); if (i !== -1) arr[i] = deepClone(next); },
          revert: (d) => { const arr = d.centerlines ?? []; const i = arr.findIndex((x) => x.id === id); if (i !== -1) arr[i] = deepClone(prev); },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),
    deleteCenterline: (id) =>
      set((state) => {
        const list = state.doc.centerlines ?? [];
        const idx = list.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(list[idx]);
        const cmd: DocumentCommand = {
          label: "Delete centerline",
          apply: (d) => { d.centerlines = (d.centerlines ?? []).filter((x) => x.id !== id); },
          revert: (d) => { const arr = d.centerlines ?? []; arr.splice(Math.min(idx, arr.length), 0, deepClone(prev)); d.centerlines = arr; },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    addTextNote: (note) =>
      set((state) => {
        const item = deepClone(note);
        const cmd: DocumentCommand = {
          label: "Add text note",
          apply: (d) => { d.textNotes = [...(d.textNotes ?? []), deepClone(item)]; },
          revert: (d) => { d.textNotes = (d.textNotes ?? []).filter((x) => x.id !== item.id); },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),
    updateTextNote: (id, patch) =>
      set((state) => {
        const list = state.doc.textNotes ?? [];
        const idx = list.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(list[idx]);
        const next = deepClone({ ...prev, ...patch, id });
        const cmd: DocumentCommand = {
          label: "Update text note",
          apply: (d) => { const arr = d.textNotes ?? []; const i = arr.findIndex((x) => x.id === id); if (i !== -1) arr[i] = deepClone(next); },
          revert: (d) => { const arr = d.textNotes ?? []; const i = arr.findIndex((x) => x.id === id); if (i !== -1) arr[i] = deepClone(prev); },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),
    deleteTextNote: (id) =>
      set((state) => {
        const list = state.doc.textNotes ?? [];
        const idx = list.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(list[idx]);
        const cmd: DocumentCommand = {
          label: "Delete text note",
          apply: (d) => { d.textNotes = (d.textNotes ?? []).filter((x) => x.id !== id); },
          revert: (d) => { const arr = d.textNotes ?? []; arr.splice(Math.min(idx, arr.length), 0, deepClone(prev)); d.textNotes = arr; },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    addLeaderNote: (note) =>
      set((state) => {
        const item = deepClone(note);
        const cmd: DocumentCommand = {
          label: "Add leader note",
          apply: (d) => { d.leaderNotes = [...(d.leaderNotes ?? []), deepClone(item)]; },
          revert: (d) => { d.leaderNotes = (d.leaderNotes ?? []).filter((x) => x.id !== item.id); },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),
    updateLeaderNote: (id, patch) =>
      set((state) => {
        const list = state.doc.leaderNotes ?? [];
        const idx = list.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(list[idx]);
        const next = deepClone({ ...prev, ...patch, id });
        const cmd: DocumentCommand = {
          label: "Update leader note",
          apply: (d) => { const arr = d.leaderNotes ?? []; const i = arr.findIndex((x) => x.id === id); if (i !== -1) arr[i] = deepClone(next); },
          revert: (d) => { const arr = d.leaderNotes ?? []; const i = arr.findIndex((x) => x.id === id); if (i !== -1) arr[i] = deepClone(prev); },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),
    deleteLeaderNote: (id) =>
      set((state) => {
        const list = state.doc.leaderNotes ?? [];
        const idx = list.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(list[idx]);
        const cmd: DocumentCommand = {
          label: "Delete leader note",
          apply: (d) => { d.leaderNotes = (d.leaderNotes ?? []).filter((x) => x.id !== id); },
          revert: (d) => { const arr = d.leaderNotes ?? []; arr.splice(Math.min(idx, arr.length), 0, deepClone(prev)); d.leaderNotes = arr; },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    addRevisionCloud: (cloud) =>
      set((state) => {
        const item = deepClone(cloud);
        const cmd: DocumentCommand = {
          label: "Add revision cloud",
          apply: (d) => { d.revisionClouds = [...(d.revisionClouds ?? []), deepClone(item)]; },
          revert: (d) => { d.revisionClouds = (d.revisionClouds ?? []).filter((x) => x.id !== item.id); },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),
    updateRevisionCloud: (id, patch) =>
      set((state) => {
        const list = state.doc.revisionClouds ?? [];
        const idx = list.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(list[idx]);
        const next = deepClone({ ...prev, ...patch, id });
        const cmd: DocumentCommand = {
          label: "Update revision cloud",
          apply: (d) => { const arr = d.revisionClouds ?? []; const i = arr.findIndex((x) => x.id === id); if (i !== -1) arr[i] = deepClone(next); },
          revert: (d) => { const arr = d.revisionClouds ?? []; const i = arr.findIndex((x) => x.id === id); if (i !== -1) arr[i] = deepClone(prev); },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),
    deleteRevisionCloud: (id) =>
      set((state) => {
        const list = state.doc.revisionClouds ?? [];
        const idx = list.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(list[idx]);
        const cmd: DocumentCommand = {
          label: "Delete revision cloud",
          apply: (d) => { d.revisionClouds = (d.revisionClouds ?? []).filter((x) => x.id !== id); },
          revert: (d) => { const arr = d.revisionClouds ?? []; arr.splice(Math.min(idx, arr.length), 0, deepClone(prev)); d.revisionClouds = arr; },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    upsertGeneralTable: (table) =>
      set((state) => {
        const list = state.doc.generalTables ?? [];
        const idx = list.findIndex((t) => t.id === table.id);
        const prev = idx !== -1 ? deepClone(list[idx]) : undefined;
        const next = deepClone(table);
        const cmd: DocumentCommand = {
          label: prev ? "Update general table" : "Add general table",
          apply: (d) => {
            const arr = d.generalTables ?? [];
            const i = arr.findIndex((t) => t.id === next.id);
            if (i !== -1) arr[i] = deepClone(next);
            else arr.push(deepClone(next));
            d.generalTables = arr;
          },
          revert: (d) => {
            const arr = d.generalTables ?? [];
            if (prev) {
              const i = arr.findIndex((t) => t.id === prev.id);
              if (i !== -1) arr[i] = deepClone(prev);
              else arr.splice(Math.min(idx, arr.length), 0, deepClone(prev));
              d.generalTables = arr;
            } else {
              d.generalTables = arr.filter((t) => t.id !== next.id);
            }
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),
    deleteGeneralTable: (id) =>
      set((state) => {
        const list = state.doc.generalTables ?? [];
        const idx = list.findIndex((t) => t.id === id);
        if (idx === -1) return;
        const prev = deepClone(list[idx]);
        const cmd: DocumentCommand = {
          label: "Delete general table",
          apply: (d) => { d.generalTables = (d.generalTables ?? []).filter((t) => t.id !== id); },
          revert: (d) => { const arr = d.generalTables ?? []; arr.splice(Math.min(idx, arr.length), 0, deepClone(prev)); d.generalTables = arr; },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd); if (state.undoStack.length > MAX_UNDO_DEPTH) state.undoStack.splice(0, state.undoStack.length - MAX_UNDO_DEPTH);
        state.redoStack = [];
      }),

    resetForTests: () =>
      set((state) => {
        state.doc = createInitialDocument();
        state.undoStack = [];
        state.redoStack = [];
      }),
  }))
);
