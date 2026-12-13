import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import {
  PAPER_DIMENSIONS_MM,
  type BalloonCallout,
  type BomTable,
  type DimensionEntity,
  type DrawingSheet,
  type DrawingView,
  type LayerEntry,
  type LayerTable,
  type SketchEntity,
  type XcafTreeNode,
  type ZCutPlaneConfig,
} from "@/types/cad";

export interface DocumentCommand {
  label: string;
  apply: (draft: CadDocumentData) => void;
  revert: (draft: CadDocumentData) => void;
}

export interface CadDocumentData {
  projectName: string;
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
  dimensions: DimensionEntity[];
  balloons: BalloonCallout[];
  bomTables: BomTable[];
  sketchEntities: SketchEntity[];
}

function createInitialDocument(): CadDocumentData {
  const defaultSheetDims = PAPER_DIMENSIONS_MM.ISO_A1;
  return {
    projectName: "Facility Bay 01 — Site Layout",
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
        titleBlock: {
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
        },
      },
    ],
    activeSheetId: "sheet-1",
    views: [
      {
        id: 1,
        sheetId: "sheet-1",
        name: "Top Floorplan",
        kind: "orthographic",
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
    dimensions: [],
    balloons: [],
    bomTables: [],
    sketchEntities: [],
  };
}

export interface DocumentStoreState {
  doc: CadDocumentData;
  undoStack: DocumentCommand[];
  redoStack: DocumentCommand[];
  executeCommand: (cmd: DocumentCommand) => void;
  undo: () => void;
  redo: () => void;
  toggleLayerVisibility: (layerId: number) => void;
  setLayerColorOverride: (layerId: number, rgba: number | null) => void;
  updateZCutPlane: (viewId: number, zCut: Partial<ZCutPlaneConfig>) => void;
  setActiveSheet: (sheetId: string) => void;
  addSheet: (name: string) => void;
  setLoadedModelInfo: (info: {
    projectName?: string;
    sourceModelPath: string;
    cachePath: string;
    sourceSha256: string;
    xcafNodes?: XcafTreeNode[];
  }) => void;
  ensureLayer: (layer: LayerEntry) => void;
  resetForTests: () => void;
}

export const useDocumentStore = create<DocumentStoreState>()(
  immer((set) => ({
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

    toggleLayerVisibility: (layerId) =>
      set((state) => {
        const layer = state.doc.layers[layerId];
        if (!layer) return;
        const prev = layer.visible;
        const cmd: DocumentCommand = {
          label: `Toggle layer ${layer.name}`,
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
        const cmd: DocumentCommand = {
          label: `Override color for ${layer.name}`,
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

    updateZCutPlane: (viewId, zCut) =>
      set((state) => {
        const view = state.doc.views.find((v) => v.id === viewId);
        if (!view) return;
        const prev: ZCutPlaneConfig = { ...view.zCut };
        const next: ZCutPlaneConfig = { ...view.zCut, ...zCut };
        const cmd: DocumentCommand = {
          label: "Update Z-Cut Plane",
          apply: (d) => {
            const target = d.views.find((v) => v.id === viewId);
            if (target) target.zCut = { ...next };
          },
          revert: (d) => {
            const target = d.views.find((v) => v.id === viewId);
            if (target) target.zCut = { ...prev };
          },
        };
        cmd.apply(state.doc);
        state.undoStack.push(cmd);
        state.redoStack = [];
      }),

    setActiveSheet: (sheetId) =>
      set((state) => {
        state.doc.activeSheetId = sheetId;
      }),

    addSheet: (name) =>
      set((state) => {
        const idx = state.doc.sheets.length + 1;
        const dims = PAPER_DIMENSIONS_MM.ISO_A1;
        const id = `sheet-${idx}`;
        const baseTb = state.doc.sheets[0].titleBlock;
        state.doc.sheets.push({
          id,
          number: `S-${100 + idx}`,
          name,
          paperStandard: "ISO_A1",
          widthMm: dims.widthMm,
          heightMm: dims.heightMm,
          titleBlock: baseTb,
        });
        state.doc.activeSheetId = id;
      }),

    setLoadedModelInfo: (info) =>
      set((state) => {
        if (info.projectName) state.doc.projectName = info.projectName;
        state.doc.sourceModelPath = info.sourceModelPath;
        state.doc.cachePath = info.cachePath;
        state.doc.sourceSha256 = info.sourceSha256;
        if (info.xcafNodes) state.doc.xcafNodes = info.xcafNodes;
      }),

    ensureLayer: (layer) =>
      set((state) => {
        if (!state.doc.layers[layer.id]) {
          state.doc.layers[layer.id] = layer;
        }
      }),

    resetForTests: () =>
      set((state) => {
        state.doc = createInitialDocument();
        state.undoStack = [];
        state.redoStack = [];
      }),
  }))
);
