import { create } from "zustand";
import type { BalloonShape, Point2DMm, ViewDisplayStyle } from "@/types/cad";
import type { ToolId } from "@/types/tools";
import type { SnapCandidate } from "@/engine/spatialIndex";

export type WorkspaceMode = "model" | "sheet";
export type UiTheme = "light" | "dark";
export type RibbonTab = "create" | "sketch" | "annotate" | "tables" | "sheet" | "export";

export interface BalloonDraftState {
  mode: "custom" | "bom";
  nextLabel: string;
  autoIncrement: boolean;
  shape: BalloonShape;
  leaderStyle: "arrow" | "dot" | "none";
}

export interface PendingViewPlacementState {
  kind: "section" | "detail" | "projected";
  parentViewId: number;
  label: string;
  scale: number;
  displayStyle: ViewDisplayStyle;
  sectionFlip?: boolean;
  detailBoundaryStyle?: "circle" | "rectangle";
}

export function incrementBalloonLabel(raw: string): string {
  const s = raw.trim();
  if (!s) return "1";
  const m = s.match(/^(.*?)(\d+)$/);
  if (m) {
    const num = Number.parseInt(m[2], 10);
    return `${m[1]}${num + 1}`;
  }
  if (/^[A-Za-z]$/.test(s)) {
    const code = s.charCodeAt(0);
    if (code === 90) return "AA";
    if (code === 122) return "aa";
    return String.fromCharCode(code + 1);
  }
  return s;
}

const DEFAULT_BALLOON_DRAFT: BalloonDraftState = {
  mode: "custom",
  nextLabel: "1",
  autoIncrement: true,
  shape: "circle",
  leaderStyle: "arrow",
};

export interface SavedCameraState {
  centerXMm: number;
  centerYMm: number;
  pxPerMm: number;
}

export type SelectionKind =
  | "xcaf"
  | "sketch"
  | "dimension"
  | "hatch"
  | "balloon"
  | "bom"
  | "custom_table"
  | "scale_bar"
  | "compass"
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
  | "general_table"
  | "title_block_section"
  | "title_block";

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
    modelCamera: { centerXMm: 24000, centerYMm: 12000, pxPerMm: 0.02 } as SavedCameraState,
    sheetCameras: {} as Record<string, SavedCameraState>,
    hasVisitedModel: false,
    hasVisitedSheet: {} as Record<string, boolean>,
    activeSheetKey: "sheet-1",
    cursorMm: { x: 0, y: 0 },
    activeTool: "select" as ToolId,
    activeToolHint: null as string | null,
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
    activeSnapViewId: null as number | null,
    selectedEntityId: null as number | null,
    selection: null as TypedSelection | null,
    hoveredViewId: null as number | null,
    titleBlockEditMode: false,
    editingTitleBlockFieldIndex: null as number | null,
    balloonDraft: { ...DEFAULT_BALLOON_DRAFT } as BalloonDraftState,
    pendingViewPlacement: null as PendingViewPlacementState | null,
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
  modelCamera: SavedCameraState;
  sheetCameras: Record<string, SavedCameraState>;
  hasVisitedModel: boolean;
  hasVisitedSheet: Record<string, boolean>;
  activeSheetKey: string;
  cursorMm: Point2DMm;
  activeTool: ToolId;
  activeToolHint: string | null;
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
  activeSnapViewId: number | null;
  selectedEntityId: number | null;
  selection: TypedSelection | null;
  hoveredViewId: number | null;
  titleBlockEditMode: boolean;
  editingTitleBlockFieldIndex: number | null;
  balloonDraft: BalloonDraftState;
  pendingViewPlacement: PendingViewPlacementState | null;
  highlightedNodeIds: number[];
  measuredDistanceMm: number | null;
  segmentCount: number;
  fps: number;
  statusMessage: string;
  activeProjectionJobId: number | null;
  projectionProgress: ProjectionProgressState | null;

  setCamera: (xMm: number, yMm: number, pxPerMm: number, sheetId?: string) => void;
  fitBounds: (bbox: [number, number, number, number], widthPx: number, heightPx: number) => void;
  setCursorMm: (pt: Point2DMm, snap: SnapCandidate | null, snapViewId?: number | null) => void;
  setActiveTool: (tool: ToolId) => void;
  setActiveToolHint: (hint: string | null) => void;
  setWorkspaceMode: (mode: WorkspaceMode, sheetId?: string) => void;
  switchWorkspaceMode: (mode: WorkspaceMode, sheetId?: string) => boolean;
  switchActiveSheetCamera: (sheetId: string) => boolean;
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
  clearSelection: () => void;
  setSelectedEntityId: (entityId: number | null) => void;
  setSelection: (selection: TypedSelection | null) => void;
  setHoveredViewId: (viewId: number | null) => void;
  enterTitleBlockEditMode: () => void;
  exitTitleBlockEditMode: () => void;
  setEditingTitleBlockFieldIndex: (idx: number | null) => void;
  setBalloonDraft: (patch: Partial<BalloonDraftState>) => void;
  advanceBalloonDraftLabel: () => void;
  setPendingViewPlacement: (pending: PendingViewPlacementState | null) => void;
  patchPendingViewPlacement: (patch: Partial<PendingViewPlacementState>) => void;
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

  setCamera: (cameraCenterXMm, cameraCenterYMm, pxPerMm, sheetId) =>
    set((s) => {
      const clampedPx = Math.max(1e-5, Math.min(200, pxPerMm));
      const cam: SavedCameraState = {
        centerXMm: cameraCenterXMm,
        centerYMm: cameraCenterYMm,
        pxPerMm: clampedPx,
      };
      if (s.workspaceMode === "sheet") {
        const key = sheetId ?? s.activeSheetKey;
        return {
          cameraCenterXMm,
          cameraCenterYMm,
          pxPerMm: clampedPx,
          activeSheetKey: key,
          sheetCameras: { ...s.sheetCameras, [key]: cam },
          hasVisitedSheet: { ...s.hasVisitedSheet, [key]: true },
        };
      }
      return {
        cameraCenterXMm,
        cameraCenterYMm,
        pxPerMm: clampedPx,
        modelCamera: cam,
        hasVisitedModel: true,
      };
    }),

  fitBounds: (bbox, widthPx, heightPx) => {
    const spanX = Math.max(bbox[2] - bbox[0], 10);
    const spanY = Math.max(bbox[3] - bbox[1], 10);
    const pad = 0.85;
    const scaleX = (Math.max(widthPx, 200) * pad) / spanX;
    const scaleY = (Math.max(heightPx, 200) * pad) / spanY;
    const cam: SavedCameraState = {
      centerXMm: 0.5 * (bbox[0] + bbox[2]),
      centerYMm: 0.5 * (bbox[1] + bbox[3]),
      pxPerMm: Math.max(1e-5, Math.min(scaleX, scaleY)),
    };
    set((s) => {
      if (s.workspaceMode === "sheet") {
        return {
          cameraCenterXMm: cam.centerXMm,
          cameraCenterYMm: cam.centerYMm,
          pxPerMm: cam.pxPerMm,
          sheetCameras: { ...s.sheetCameras, [s.activeSheetKey]: cam },
          hasVisitedSheet: { ...s.hasVisitedSheet, [s.activeSheetKey]: true },
        };
      }
      return {
        cameraCenterXMm: cam.centerXMm,
        cameraCenterYMm: cam.centerYMm,
        pxPerMm: cam.pxPerMm,
        modelCamera: cam,
        hasVisitedModel: true,
      };
    });
  },

  setCursorMm: (cursorMm, activeSnap, activeSnapViewId) =>
    set({
      cursorMm: { x: cursorMm.x, y: cursorMm.y },
      activeSnap: activeSnap
        ? { ...activeSnap, pointMm: { x: activeSnap.pointMm.x, y: activeSnap.pointMm.y } }
        : null,
      activeSnapViewId: activeSnap ? (activeSnapViewId ?? null) : null,
    }),
  setActiveTool: (activeTool) => set({ activeTool, activeSnap: null, activeSnapViewId: null }),
  setActiveToolHint: (activeToolHint) => set({ activeToolHint }),

  switchWorkspaceMode: (mode, sheetId) => {
    let hadSaved = false;
    set((s) => {
      const targetSheet = sheetId ?? s.activeSheetKey;
      const nextSheetCameras = { ...s.sheetCameras };
      const nextHasVisitedSheet = { ...s.hasVisitedSheet };
      let nextModelCamera = s.modelCamera;
      let nextHasVisitedModel = s.hasVisitedModel;

      const currentCam: SavedCameraState = {
        centerXMm: s.cameraCenterXMm,
        centerYMm: s.cameraCenterYMm,
        pxPerMm: s.pxPerMm,
      };
      if (s.workspaceMode === "sheet") {
        nextSheetCameras[s.activeSheetKey] = currentCam;
        nextHasVisitedSheet[s.activeSheetKey] = true;
      } else {
        nextModelCamera = currentCam;
        nextHasVisitedModel = true;
      }

      if (mode === "sheet") {
        const saved = nextSheetCameras[targetSheet];
        hadSaved = Boolean(nextHasVisitedSheet[targetSheet] && saved);
        return {
          workspaceMode: mode,
          activeSheetKey: targetSheet,
          activeSnap: null,
          activeSnapViewId: null,
          modelCamera: nextModelCamera,
          hasVisitedModel: nextHasVisitedModel,
          sheetCameras: nextSheetCameras,
          hasVisitedSheet: nextHasVisitedSheet,
          ...(saved
            ? {
                cameraCenterXMm: saved.centerXMm,
                cameraCenterYMm: saved.centerYMm,
                pxPerMm: saved.pxPerMm,
              }
            : {}),
        };
      }
      hadSaved = Boolean(nextHasVisitedModel);
      return {
        workspaceMode: mode,
        activeSheetKey: targetSheet,
        activeSnap: null,
        activeSnapViewId: null,
        titleBlockEditMode: false,
        editingTitleBlockFieldIndex: null,
        modelCamera: nextModelCamera,
        hasVisitedModel: nextHasVisitedModel,
        sheetCameras: nextSheetCameras,
        hasVisitedSheet: nextHasVisitedSheet,
        cameraCenterXMm: nextModelCamera.centerXMm,
        cameraCenterYMm: nextModelCamera.centerYMm,
        pxPerMm: nextModelCamera.pxPerMm,
      };
    });
    return hadSaved;
  },

  setWorkspaceMode: (workspaceMode, sheetId) => {
    set((s) => {
      const targetSheet = sheetId ?? s.activeSheetKey;
      const nextSheetCameras = { ...s.sheetCameras };
      const nextHasVisitedSheet = { ...s.hasVisitedSheet };
      let nextModelCamera = s.modelCamera;
      let nextHasVisitedModel = s.hasVisitedModel;

      const currentCam: SavedCameraState = {
        centerXMm: s.cameraCenterXMm,
        centerYMm: s.cameraCenterYMm,
        pxPerMm: s.pxPerMm,
      };
      if (s.workspaceMode === "sheet") {
        nextSheetCameras[s.activeSheetKey] = currentCam;
        nextHasVisitedSheet[s.activeSheetKey] = true;
      } else {
        nextModelCamera = currentCam;
        nextHasVisitedModel = true;
      }

      if (workspaceMode === "sheet") {
        const saved = nextSheetCameras[targetSheet];
        return {
          workspaceMode,
          activeSheetKey: targetSheet,
          activeSnap: null,
          activeSnapViewId: null,
          modelCamera: nextModelCamera,
          hasVisitedModel: nextHasVisitedModel,
          sheetCameras: nextSheetCameras,
          hasVisitedSheet: nextHasVisitedSheet,
          ...(saved
            ? {
                cameraCenterXMm: saved.centerXMm,
                cameraCenterYMm: saved.centerYMm,
                pxPerMm: saved.pxPerMm,
              }
            : {}),
        };
      }
      return {
        workspaceMode,
        activeSheetKey: targetSheet,
        activeSnap: null,
        activeSnapViewId: null,
        titleBlockEditMode: false,
        editingTitleBlockFieldIndex: null,
        modelCamera: nextModelCamera,
        hasVisitedModel: nextHasVisitedModel,
        sheetCameras: nextSheetCameras,
        hasVisitedSheet: nextHasVisitedSheet,
        cameraCenterXMm: nextModelCamera.centerXMm,
        cameraCenterYMm: nextModelCamera.centerYMm,
        pxPerMm: nextModelCamera.pxPerMm,
      };
    });
  },

  switchActiveSheetCamera: (sheetId) => {
    let hadSaved = false;
    set((s) => {
      const nextSheetCameras = { ...s.sheetCameras };
      const nextHasVisitedSheet = { ...s.hasVisitedSheet };
      if (s.workspaceMode === "sheet") {
        nextSheetCameras[s.activeSheetKey] = {
          centerXMm: s.cameraCenterXMm,
          centerYMm: s.cameraCenterYMm,
          pxPerMm: s.pxPerMm,
        };
        nextHasVisitedSheet[s.activeSheetKey] = true;
      }
      const saved = nextSheetCameras[sheetId];
      hadSaved = Boolean(nextHasVisitedSheet[sheetId] && saved);
      return {
        activeSheetKey: sheetId,
        titleBlockEditMode: false,
        editingTitleBlockFieldIndex: null,
        sheetCameras: nextSheetCameras,
        hasVisitedSheet: nextHasVisitedSheet,
        ...(s.workspaceMode === "sheet" && saved
          ? {
              cameraCenterXMm: saved.centerXMm,
              cameraCenterYMm: saved.centerYMm,
              pxPerMm: saved.pxPerMm,
            }
          : {}),
      };
    });
    return hadSaved;
  },

  setUiTheme: (uiTheme) => set({ uiTheme }),
  toggleUiTheme: () => set((s) => ({ uiTheme: s.uiTheme === "light" ? "dark" : "light" })),
  setRibbonTab: (ribbonTab) => set({ ribbonTab }),
  toggleLeftBrowser: () => set((s) => ({ leftBrowserOpen: !s.leftBrowserOpen })),
  toggleRightInspector: () => set((s) => ({ rightInspectorOpen: !s.rightInspectorOpen })),
  setActiveLayerId: (activeLayerId) => set({ activeLayerId }),
  toggleSnap: () =>
    set((s) => ({
      snapEnabled: !s.snapEnabled,
      ...(s.snapEnabled ? { activeSnap: null, activeSnapViewId: null } : {}),
    })),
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
  clearSelection: () =>
    set({
      selection: null,
      selectedEntityId: null,
      highlightedNodeIds: [],
    }),
  setSelectedEntityId: (selectedEntityId) =>
    set((s) => ({
      selectedEntityId,
      selection: selectedEntityId !== null ? { kind: "xcaf", id: selectedEntityId } : null,
      highlightedNodeIds: selectedEntityId === null ? [] : s.highlightedNodeIds,
    })),
  setSelection: (selection) =>
    set((s) => ({
      selection: selection ? { ...selection } : null,
      selectedEntityId:
        selection?.kind === "xcaf" && typeof selection.id === "number" ? selection.id : null,
      highlightedNodeIds:
        !selection || selection.kind !== "xcaf" ? [] : s.highlightedNodeIds,
    })),
  setHoveredViewId: (hoveredViewId) => set({ hoveredViewId }),
  enterTitleBlockEditMode: () =>
    set((s) => ({
      titleBlockEditMode: true,
      editingTitleBlockFieldIndex: null,
      activeTool: "select",
      activeSnap: null,
      activeSnapViewId: null,
      selection: { kind: "title_block", id: s.activeSheetKey },
      selectedEntityId: null,
      highlightedNodeIds: [],
    })),
  exitTitleBlockEditMode: () =>
    set({
      titleBlockEditMode: false,
      editingTitleBlockFieldIndex: null,
    }),
  setEditingTitleBlockFieldIndex: (editingTitleBlockFieldIndex) =>
    set({ editingTitleBlockFieldIndex }),
  setBalloonDraft: (patch) =>
    set((s) => ({
      balloonDraft: { ...s.balloonDraft, ...patch },
    })),
  advanceBalloonDraftLabel: () =>
    set((s) => ({
      balloonDraft: {
        ...s.balloonDraft,
        nextLabel: incrementBalloonLabel(s.balloonDraft.nextLabel),
      },
    })),
  setPendingViewPlacement: (pendingViewPlacement) =>
    set({ pendingViewPlacement: pendingViewPlacement ? { ...pendingViewPlacement } : null }),
  patchPendingViewPlacement: (patch) =>
    set((s) => ({
      pendingViewPlacement: s.pendingViewPlacement
        ? { ...s.pendingViewPlacement, ...patch }
        : null,
    })),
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
    set((s) => ({
      activeProjectionJobId:
        projectionProgress && projectionProgress.jobId > 0
          ? projectionProgress.jobId
          : s.activeProjectionJobId,
      projectionProgress: projectionProgress ? { ...projectionProgress } : null,
    })),
  resetForTests: () => set(createInitialViewportState()),
}));
