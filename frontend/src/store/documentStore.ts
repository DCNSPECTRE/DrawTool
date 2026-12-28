import { current, isDraft } from "immer";
import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import {
  PAPER_DIMENSIONS_MM,
  type BalloonCallout,
  type BomOverride,
  type BomTable,
  type CompassAnnotation,
  type CustomTable,
  type CutSectionLoop,
  type DatumTag,
  type DimensionEntity,
  type DrawingSheet,
  type DrawingView,
  type GdtFeatureControlFrame,
  type HatchRegion,
  type HoleTable,
  type LayerEntry,
  type LayerTable,
  type LeaderNoteEntity,
  type PaperStandard,
  type ProjectionTier,
  type RevisionCloudEntity,
  type RevisionTable,
  type ScaleBarAnnotation,
  type SketchEntity,
  type StandardViewOrientation,
  type SurfaceFinishSymbol,
  type SymbolBlockDefinition,
  type SymbolBlockInstance,
  type TitleBlockTemplate,
  type ViewKind,
  type WeldSymbol,
  type XcafTreeNode,
  type ZCutPlaneConfig,
} from "@/types/cad";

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

function createDefaultTitleBlock(): TitleBlockTemplate {
  return {
    id: "tb-iso-standard",
    name: "DrawTool ISO Standard",
    borderZoneGrid: true,
    zoneColumns: 8,
    zoneRows: 6,
    vectorLogoPaths: [],
    fields: [
      { key: "project", templateText: "{{project.name}}", xMm: 640, yMm: 40, fontSizeMm: 6 },
      { key: "sheet", templateText: "SHEET {{sheet.number}} — {{sheet.name}}", xMm: 640, yMm: 26, fontSizeMm: 4 },
      { key: "scale", templateText: "SCALE {{scale}} | {{date}}", xMm: 640, yMm: 14, fontSizeMm: 3.5 },
    ],
  };
}

export interface DocumentCommand {
  label: string;
  apply: (draft: CadDocumentData) => void;
  revert: (draft: CadDocumentData) => void;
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
  dimensions: DimensionEntity[];
  balloons: BalloonCallout[];
  bomTables: BomTable[];
  bomOverrides: Record<string, BomOverride>;
  customTables: CustomTable[];
  scaleBars: ScaleBarAnnotation[];
  compasses: CompassAnnotation[];
  revisionClouds: RevisionCloudEntity[];
  leaderNotes: LeaderNoteEntity[];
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
    dimensions: [],
    balloons: [],
    bomTables: [],
    bomOverrides: {},
    customTables: [],
    scaleBars: [],
    compasses: [],
    revisionClouds: [],
    leaderNotes: [],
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
  assignNodesToLayer: (nodeIds: number[], layerId: number | null) => void;
  setNodesColorOverride: (nodeIds: number[], rgba: number | null) => void;

  // Assembly node visibility
  setHiddenNodeIds: (nodeIds: number[]) => void;
  toggleNodesVisibility: (nodeIds: number[], hidden?: boolean) => void;
  isolateNodes: (visibleNodeIds: number[]) => void;
  showAllNodes: () => void;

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

  // Revision Clouds (normal & reverse) & Leader/Text Notes
  addRevisionCloud: (cloud: RevisionCloudEntity) => void;
  updateRevisionCloud: (id: string, patch: Partial<Omit<RevisionCloudEntity, "id">>) => void;
  deleteRevisionCloud: (id: string) => void;
  addLeaderNote: (note: LeaderNoteEntity) => void;
  updateLeaderNote: (id: string, patch: Partial<Omit<LeaderNoteEntity, "id">>) => void;
  deleteLeaderNote: (id: string) => void;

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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
          revisionClouds: Array.isArray(raw.revisionClouds) ? deepClone(raw.revisionClouds) : [],
          leaderNotes: Array.isArray(raw.leaderNotes) ? deepClone(raw.leaderNotes) : [],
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

        state.doc = hydrated;
        state.undoStack = [];
        state.redoStack = [];
      }),

    setLoadedModelInfo: (info) =>
      set((state) => {
        if (info.projectName) state.doc.projectName = info.projectName;
        state.doc.sourceModelPath = info.sourceModelPath;
        state.doc.cachePath = info.cachePath;
        state.doc.sourceSha256 = info.sourceSha256;
        if (info.xcafNodes) state.doc.xcafNodes = deepClone(info.xcafNodes);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
        state.redoStack = [];
      }),

    assignNodesToLayer: (nodeIds, layerId) =>
      set((state) => {
        const unique = normalizeNodeIds(nodeIds);
        if (unique.length === 0) return;
        const prev = deepClone(state.doc.nodeLayerOverrides);
        const next = deepClone(prev);
        for (const id of unique) {
          if (layerId === null) delete next[id];
          else next[id] = layerId;
        }
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: layerId === null ? "Clear node layer assignment" : `Assign nodes to layer ${layerId}`,
          apply: (d) => {
            d.nodeLayerOverrides = deepClone(next);
          },
          revert: (d) => {
            d.nodeLayerOverrides = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd);
        state.redoStack = [];
      }),

    setNodesColorOverride: (nodeIds, rgba) =>
      set((state) => {
        const unique = normalizeNodeIds(nodeIds);
        if (unique.length === 0) return;
        const prev = deepClone(state.doc.nodeColorOverrides);
        const next = deepClone(prev);
        for (const id of unique) {
          if (rgba === null) delete next[id];
          else next[id] = rgba >>> 0;
        }
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: rgba === null ? "Reset node color override" : "Set custom node color",
          apply: (d) => {
            d.nodeColorOverrides = deepClone(next);
          },
          revert: (d) => {
            d.nodeColorOverrides = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
        state.redoStack = [];
      }),

    toggleNodesVisibility: (nodeIds, hidden) =>
      set((state) => {
        const uniqueTargets = normalizeNodeIds(nodeIds);
        if (uniqueTargets.length === 0) return;
        const prev = deepClone(state.doc.hiddenNodeIds);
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
            d.hiddenNodeIds = deepClone(next);
          },
          revert: (d) => {
            d.hiddenNodeIds = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd);
        state.redoStack = [];
      }),

    isolateNodes: (visibleNodeIds) =>
      set((state) => {
        const visibleSet = new Set(visibleNodeIds);
        const prev = deepClone(state.doc.hiddenNodeIds);
        const next = normalizeNodeIds(
          state.doc.xcafNodes
            .filter((n) => !visibleSet.has(n.nodeId))
            .map((n) => n.nodeId)
        );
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
        state.undoStack.push(cmd);
        state.redoStack = [];
      }),

    showAllNodes: () =>
      set((state) => {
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        const cmd: DocumentCommand = {
          label: `Delete view ${prev.name}`,
          apply: (d) => {
            d.views = d.views.filter((v) => v.id !== viewId);
            if (d.activeViewId === viewId && d.views.length > 0) {
              d.activeViewId = d.views[0].id;
            }
          },
          revert: (d) => {
            const insertAt = Math.min(idx, d.views.length);
            d.views.splice(insertAt, 0, deepClone(prev));
            d.activeViewId = prevActiveViewId;
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd);
        state.redoStack = [];
      }),

    setActiveSheet: (sheetId) =>
      set((state) => {
        if (state.doc.sheets.some((s) => s.id === sheetId)) {
          state.doc.activeSheetId = sheetId;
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
        const cmd: DocumentCommand = {
          label: `Add sheet ${name}`,
          apply: (d) => {
            d.sheets.push(deepClone(newSheet));
            d.activeSheetId = id;
          },
          revert: (d) => {
            d.sheets = d.sheets.filter((s) => s.id !== id);
            d.activeSheetId = prevActiveSheetId;
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
        state.redoStack = [];
      }),

    deleteSheet: (sheetId) =>
      set((state) => {
        if (state.doc.sheets.length <= 1) return;
        const idx = state.doc.sheets.findIndex((s) => s.id === sheetId);
        if (idx === -1) return;
        const prev = deepClone(state.doc.sheets[idx]);
        const prevActiveSheetId = state.doc.activeSheetId;
        const cmd: DocumentCommand = {
          label: `Delete sheet ${prev.number}`,
          apply: (d) => {
            d.sheets = d.sheets.filter((s) => s.id !== sheetId);
            if (d.activeSheetId === sheetId && d.sheets.length > 0) {
              d.activeSheetId = d.sheets[0].id;
            }
          },
          revert: (d) => {
            const insertAt = Math.min(idx, d.sheets.length);
            d.sheets.splice(insertAt, 0, deepClone(prev));
            d.activeSheetId = prevActiveSheetId;
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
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
        state.undoStack.push(cmd);
        state.redoStack = [];
      }),

    addRevisionCloud: (cloud) =>
      set((state) => {
        const next = deepClone(cloud);
        const cmd: DocumentCommand = {
          label: next.inverted ? "Add reverse cloud" : "Add revision cloud",
          apply: (d) => {
            d.revisionClouds.push(deepClone(next));
          },
          revert: (d) => {
            d.revisionClouds = d.revisionClouds.filter((x) => x.id !== next.id);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd);
        state.redoStack = [];
      }),

    updateRevisionCloud: (id, patch) =>
      set((state) => {
        const idx = state.doc.revisionClouds.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(state.doc.revisionClouds[idx]);
        const next: RevisionCloudEntity = deepClone({ ...prev, ...deepClone(patch), id });
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: "Update revision cloud",
          apply: (d) => {
            const i = d.revisionClouds.findIndex((x) => x.id === id);
            if (i !== -1) d.revisionClouds[i] = deepClone(next);
          },
          revert: (d) => {
            const i = d.revisionClouds.findIndex((x) => x.id === id);
            if (i !== -1) d.revisionClouds[i] = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd);
        state.redoStack = [];
      }),

    deleteRevisionCloud: (id) =>
      set((state) => {
        const idx = state.doc.revisionClouds.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(state.doc.revisionClouds[idx]);
        const cmd: DocumentCommand = {
          label: "Delete revision cloud",
          apply: (d) => {
            d.revisionClouds = d.revisionClouds.filter((x) => x.id !== id);
          },
          revert: (d) => {
            d.revisionClouds.splice(Math.min(idx, d.revisionClouds.length), 0, deepClone(prev));
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd);
        state.redoStack = [];
      }),

    addLeaderNote: (note) =>
      set((state) => {
        const next = deepClone(note);
        const cmd: DocumentCommand = {
          label: next.hasLeader ? "Add leader note" : "Add text note",
          apply: (d) => {
            d.leaderNotes.push(deepClone(next));
          },
          revert: (d) => {
            d.leaderNotes = d.leaderNotes.filter((x) => x.id !== next.id);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd);
        state.redoStack = [];
      }),

    updateLeaderNote: (id, patch) =>
      set((state) => {
        const idx = state.doc.leaderNotes.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(state.doc.leaderNotes[idx]);
        const next: LeaderNoteEntity = deepClone({ ...prev, ...deepClone(patch), id });
        if (deepEqual(prev, next)) return;
        const cmd: DocumentCommand = {
          label: "Update note",
          apply: (d) => {
            const i = d.leaderNotes.findIndex((x) => x.id === id);
            if (i !== -1) d.leaderNotes[i] = deepClone(next);
          },
          revert: (d) => {
            const i = d.leaderNotes.findIndex((x) => x.id === id);
            if (i !== -1) d.leaderNotes[i] = deepClone(prev);
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd);
        state.redoStack = [];
      }),

    deleteLeaderNote: (id) =>
      set((state) => {
        const idx = state.doc.leaderNotes.findIndex((x) => x.id === id);
        if (idx === -1) return;
        const prev = deepClone(state.doc.leaderNotes[idx]);
        const cmd: DocumentCommand = {
          label: "Delete note",
          apply: (d) => {
            d.leaderNotes = d.leaderNotes.filter((x) => x.id !== id);
          },
          revert: (d) => {
            d.leaderNotes.splice(Math.min(idx, d.leaderNotes.length), 0, deepClone(prev));
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd);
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
