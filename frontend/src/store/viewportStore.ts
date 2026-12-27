import { create } from "zustand";
import type { Point2DMm } from "@/types/cad";
import type { ToolId } from "@/types/tools";
import type { SnapCandidate } from "@/engine/spatialIndex";

export type WorkspaceMode = "model" | "sheet";
export type UiTheme = "light" | "dark";
export type RibbonTab = "create" | "sketch" | "annotate" | "tables" | "sheet" | "export";

export type SelectionKind =
  | "xcaf"
  | "sketch"
  | "dimension"
  | "hatch"
  | "balloon"
  | "bom"
  | "view"
  | "gdt"
  | "datum"
  | "surface_finish"
  | "weld"
  | "revision_table"
  | "hole_table"
  | "projection_symbol"
  | "center_mark"
  | "centerline"
  | "text_note"
  | "leader_note"
  | "revision_cloud"
  | "general_table";

export interface TypedSelection {
  kind: SelectionKind;
  id: string | number;
}

export interface ProjectionProgressState {
  jobId: number;
  stage: string;
  percent: number;
  message: string;
}

export interface OsnapModes {
  endpoint: boolean;
  midpoint: boolean;
  nearest: boolean;
  center: boolean;
  intersection: boolean;
  perpendicular: boolean;
  quadrant: boolean;
}

const DEFAULT_OSNAP_MODES: OsnapModes = {
  endpoint: true,
  midpoint: true,
  nearest: true,
  center: true,
  intersection: false,
  perpendicular: false,
  quadrant: false,
};

function createInitialViewportState() {
  return {
    cameraCenterXMm: 24000,
    cameraCenterYMm: 12000,
    pxPerMm: 0.02,
    cursorMm: { x: 0, y: 0 },
    activeTool: "select" as ToolId,
    workspaceMode: "model" as WorkspaceMode,
    uiTheme: "light" as UiTheme,
    ribbonTab: "create" as RibbonTab,
    leftBrowserOpen: true,
    rightInspectorOpen: true,
    activeLayerId: 0,
    snapEnabled: true,
    orthoEnabled: false,
    gridSnapEnabled: false,
    gridSpacingMm: 5,
    osnapModes: { ...DEFAULT_OSNAP_MODES },
    activeSnap: null as SnapCandidate | null,
    selectedEntityId: null as number | null,
    selection: null as TypedSelection | null,
    highlightedNodeIds: [] as number[],
    measuredDistanceMm: null as number | null,
    segmentCount: 0,
    fps: 60,
    statusMessage: "Ready (WebGL2 Instanced f64-RTC)",
    activeProjectionJobId: null as number | null,
    projectionProgress: null as ProjectionProgressState | null,
  };
}

export interface ViewportState {
  cameraCenterXMm: number;
  cameraCenterYMm: number;
  pxPerMm: number;
  cursorMm: Point2DMm;
  activeTool: ToolId;
  workspaceMode: WorkspaceMode;
  uiTheme: UiTheme;
  ribbonTab: RibbonTab;
  leftBrowserOpen: boolean;
  rightInspectorOpen: boolean;
  activeLayerId: number;
  snapEnabled: boolean;
  orthoEnabled: boolean;
  gridSnapEnabled: boolean;
  gridSpacingMm: number;
  osnapModes: OsnapModes;
  activeSnap: SnapCandidate | null;
  selectedEntityId: number | null;
  selection: TypedSelection | null;
  highlightedNodeIds: number[];
  measuredDistanceMm: number | null;
  segmentCount: number;
  fps: number;
  statusMessage: string;
  activeProjectionJobId: number | null;
  projectionProgress: ProjectionProgressState | null;

  setCamera: (xMm: number, yMm: number, pxPerMm: number) => void;
  fitBounds: (bbox: [number, number, number, number], widthPx: number, heightPx: number) => void;
  setCursorMm: (pt: Point2DMm, snap: SnapCandidate | null) => void;
  setActiveTool: (tool: ToolId) => void;
  setWorkspaceMode: (mode: WorkspaceMode) => void;
  setUiTheme: (theme: UiTheme) => void;
  toggleUiTheme: () => void;
  setRibbonTab: (tab: RibbonTab) => void;
  toggleLeftBrowser: () => void;
  toggleRightInspector: () => void;
  setActiveLayerId: (layerId: number) => void;
  toggleSnap: () => void;
  toggleOrtho: () => void;
  toggleGridSnap: () => void;
  setGridSpacingMm: (mm: number) => void;
  toggleOsnapMode: (mode: keyof OsnapModes) => void;
  setOsnapModes: (patch: Partial<OsnapModes>) => void;
  setSelectedEntityId: (entityId: number | null) => void;
  setSelection: (selection: TypedSelection | null) => void;
  setHighlightedNodeIds: (nodeIds: number[]) => void;
  setMeasuredDistanceMm: (distance: number | null) => void;
  setMetrics: (segmentCount: number, fps: number) => void;
  setStatusMessage: (msg: string) => void;
  setProjectionJob: (jobId: number | null, progress?: ProjectionProgressState | null) => void;
  setProjectionProgress: (progress: ProjectionProgressState | null) => void;
  resetForTests: () => void;
}

export const useViewportStore = create<ViewportState>((set) => ({
  ...createInitialViewportState(),

  setCamera: (cameraCenterXMm, cameraCenterYMm, pxPerMm) =>
    set({
      cameraCenterXMm,
      cameraCenterYMm,
      pxPerMm: Math.max(1e-5, Math.min(200, pxPerMm)),
    }),

  fitBounds: (bbox, widthPx, heightPx) => {
    const spanX = Math.max(bbox[2] - bbox[0], 10);
    const spanY = Math.max(bbox[3] - bbox[1], 10);
    const pad = 0.85;
    const scaleX = (Math.max(widthPx, 200) * pad) / spanX;
    const scaleY = (Math.max(heightPx, 200) * pad) / spanY;
    set({
      cameraCenterXMm: 0.5 * (bbox[0] + bbox[2]),
      cameraCenterYMm: 0.5 * (bbox[1] + bbox[3]),
      pxPerMm: Math.max(1e-5, Math.min(scaleX, scaleY)),
    });
  },

  setCursorMm: (cursorMm, activeSnap) =>
    set({
      cursorMm: { x: cursorMm.x, y: cursorMm.y },
      activeSnap: activeSnap
        ? { ...activeSnap, pointMm: { x: activeSnap.pointMm.x, y: activeSnap.pointMm.y } }
        : null,
    }),
  setActiveTool: (activeTool) => set({ activeTool }),
  setWorkspaceMode: (workspaceMode) => set({ workspaceMode }),
  setUiTheme: (uiTheme) => set({ uiTheme }),
  toggleUiTheme: () => set((s) => ({ uiTheme: s.uiTheme === "light" ? "dark" : "light" })),
  setRibbonTab: (ribbonTab) => set({ ribbonTab }),
  toggleLeftBrowser: () => set((s) => ({ leftBrowserOpen: !s.leftBrowserOpen })),
  toggleRightInspector: () => set((s) => ({ rightInspectorOpen: !s.rightInspectorOpen })),
  setActiveLayerId: (activeLayerId) => set({ activeLayerId }),
  toggleSnap: () => set((s) => ({ snapEnabled: !s.snapEnabled })),
  toggleOrtho: () => set((s) => ({ orthoEnabled: !s.orthoEnabled })),
  toggleGridSnap: () => set((s) => ({ gridSnapEnabled: !s.gridSnapEnabled })),
  setGridSpacingMm: (mm) => set({ gridSpacingMm: Math.max(0.5, Number(mm) || 5) }),
  toggleOsnapMode: (mode) =>
    set((s) => ({
      osnapModes: {
        ...s.osnapModes,
        [mode]: !s.osnapModes[mode],
      },
    })),
  setOsnapModes: (patch) =>
    set((s) => ({
      osnapModes: {
        ...s.osnapModes,
        ...patch,
      },
    })),
  setSelectedEntityId: (selectedEntityId) =>
    set({
      selectedEntityId,
      selection: selectedEntityId !== null ? { kind: "xcaf", id: selectedEntityId } : null,
    }),
  setSelection: (selection) =>
    set({
      selection: selection ? { ...selection } : null,
      selectedEntityId:
        selection?.kind === "xcaf" && typeof selection.id === "number" ? selection.id : null,
    }),
  setHighlightedNodeIds: (nodeIds) =>
    set({
      highlightedNodeIds: Array.from(new Set(nodeIds)),
    }),
  setMeasuredDistanceMm: (measuredDistanceMm) => set({ measuredDistanceMm }),
  setMetrics: (segmentCount, fps) => set({ segmentCount, fps }),
  setStatusMessage: (statusMessage) => set({ statusMessage }),
  setProjectionJob: (jobId, progress) =>
    set((s) => ({
      activeProjectionJobId: jobId,
      projectionProgress:
        jobId === null
          ? null
          : progress !== undefined
            ? progress
              ? { ...progress }
              : null
            : s.projectionProgress,
    })),
  setProjectionProgress: (projectionProgress) =>
    set({
      projectionProgress: projectionProgress ? { ...projectionProgress } : null,
    }),
  resetForTests: () => set(createInitialViewportState()),
}));
