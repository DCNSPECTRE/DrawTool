import { create } from "zustand";
import type { Point2DMm } from "@/types/cad";
import type { ToolId } from "@/types/tools";
import type { SnapCandidate } from "@/engine/spatialIndex";

export interface ViewportState {
  cameraCenterXMm: number;
  cameraCenterYMm: number;
  pxPerMm: number;
  cursorMm: Point2DMm;
  activeTool: ToolId;
  snapEnabled: boolean;
  activeSnap: SnapCandidate | null;
  selectedEntityId: number | null;
  measuredDistanceMm: number | null;
  segmentCount: number;
  fps: number;
  statusMessage: string;
  setCamera: (xMm: number, yMm: number, pxPerMm: number) => void;
  fitBounds: (bbox: [number, number, number, number], widthPx: number, heightPx: number) => void;
  setCursorMm: (pt: Point2DMm, snap: SnapCandidate | null) => void;
  setActiveTool: (tool: ToolId) => void;
  toggleSnap: () => void;
  setSelectedEntityId: (entityId: number | null) => void;
  setMeasuredDistanceMm: (distance: number | null) => void;
  setMetrics: (segmentCount: number, fps: number) => void;
  setStatusMessage: (msg: string) => void;
}

export const useViewportStore = create<ViewportState>((set) => ({
  cameraCenterXMm: 24000,
  cameraCenterYMm: 12000,
  pxPerMm: 0.02,
  cursorMm: { x: 0, y: 0 },
  activeTool: "select",
  snapEnabled: true,
  activeSnap: null,
  selectedEntityId: null,
  measuredDistanceMm: null,
  segmentCount: 0,
  fps: 60,
  statusMessage: "Ready (WebGL2 Instanced f64-RTC)",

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

  setCursorMm: (cursorMm, activeSnap) => set({ cursorMm, activeSnap }),
  setActiveTool: (activeTool) => set({ activeTool }),
  toggleSnap: () => set((s) => ({ snapEnabled: !s.snapEnabled })),
  setSelectedEntityId: (selectedEntityId) => set({ selectedEntityId }),
  setMeasuredDistanceMm: (measuredDistanceMm) => set({ measuredDistanceMm }),
  setMetrics: (segmentCount, fps) => set({ segmentCount, fps }),
  setStatusMessage: (statusMessage) => set({ statusMessage }),
}));
