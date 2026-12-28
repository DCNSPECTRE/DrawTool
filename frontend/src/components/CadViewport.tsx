import { useEffect, useRef, useState } from "react";
import { VectorOverlayLayer } from "@/components/VectorOverlayLayer";
import { geometryStore } from "@/engine/geometryStore";
import { computeSheetLayout, computeSheetViewportTransform as computeSharedSheetVt } from "@/engine/sheetLayout";
import { spatialIndex } from "@/engine/spatialIndex";
import { WebGL2CadRenderer, type SheetViewportTransform } from "@/engine/webgl2Renderer";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import {
  LeaderNoteTool,
  ReverseCloudTool,
  RevisionCloudTool,
  TextNoteTool,
} from "@/tools/annotationTools";
import { BalloonTool } from "@/tools/balloonTool";
import { BreakViewTool, DetailViewTool, SectionViewTool } from "@/tools/derivedViewTools";
import {
  AngularDimensionTool,
  BaselineDimensionTool,
  DiameterDimensionTool,
  LinearDimensionTool,
  OrdinateDimensionTool,
  RadialDimensionTool,
} from "@/tools/dimensionTools";
import {
  SketchCircleTool,
  SketchHatchTool,
  SketchLineTool,
  SketchPolylineTool,
  SketchRectTool,
} from "@/tools/sketchTools";
import type { DrawingView, XcafTreeNode } from "@/types/cad";
import { ToolRegistry, type ToolContext, type ToolPreviewAnnotation } from "@/types/tools";

const toolRegistry = new ToolRegistry();
toolRegistry.register(new SketchLineTool());
toolRegistry.register(new SketchPolylineTool());
toolRegistry.register(new SketchRectTool());
toolRegistry.register(new SketchCircleTool());
toolRegistry.register(new SketchHatchTool());
toolRegistry.register(new LinearDimensionTool());
toolRegistry.register(new BaselineDimensionTool());
toolRegistry.register(new OrdinateDimensionTool());
toolRegistry.register(new AngularDimensionTool());
toolRegistry.register(new RadialDimensionTool());
toolRegistry.register(new DiameterDimensionTool());
toolRegistry.register(new BalloonTool());
toolRegistry.register(new SectionViewTool());
toolRegistry.register(new DetailViewTool());
toolRegistry.register(new BreakViewTool());
toolRegistry.register(new RevisionCloudTool());
toolRegistry.register(new ReverseCloudTool());
toolRegistry.register(new LeaderNoteTool());
toolRegistry.register(new TextNoteTool());

function expandHiddenNodes(
  nodes: readonly XcafTreeNode[],
  hiddenNodeIds: readonly number[]
): number[] {
  if (hiddenNodeIds.length === 0) return [];
  const hidden = new Set<number>(hiddenNodeIds);
  const children = new Map<number, number[]>();
  for (const n of nodes) {
    if (n.parentId === null) continue;
    const list = children.get(n.parentId);
    if (list) list.push(n.nodeId);
    else children.set(n.parentId, [n.nodeId]);
  }
  const stack = Array.from(hidden);
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const kids = children.get(cur);
    if (!kids) continue;
    for (const k of kids) {
      if (!hidden.has(k)) {
        hidden.add(k);
        stack.push(k);
      }
    }
  }
  return Array.from(hidden);
}

function computeSheetViewTransform(
  viewTransformMode: boolean,
  bbox: readonly [number, number, number, number]
): SheetViewportTransform | null {
  if (!viewTransformMode) return null;
  const { doc } = useDocumentStore.getState();
  const activeSheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const activeView = doc.views.find((v) => v.id === doc.activeViewId) ?? doc.views[0];
  if (!activeSheet) return null;
  const layout = computeSheetLayout(activeSheet, doc, activeView);
  return computeSharedSheetVt(layout, activeView, bbox);
}

export interface CadViewportProps {
  onCreateDerivedView?: (view: Omit<DrawingView, "id">) => void;
  onCancelProjection?: () => void;
}

export function CadViewport({ onCreateDerivedView, onCancelProjection }: CadViewportProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<WebGL2CadRenderer | null>(null);
  const scheduleRenderRef = useRef<() => void>(() => {});
  const onCreateDerivedViewRef = useRef(onCreateDerivedView);
  onCreateDerivedViewRef.current = onCreateDerivedView;

  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });
  const [previewAnnotations, setPreviewAnnotations] = useState<ToolPreviewAnnotation[]>([]);
  const [modelBbox2d, setModelBbox2d] = useState<[number, number, number, number] | undefined>(
    undefined
  );

  const activeProjectionJobId = useViewportStore((s) => s.activeProjectionJobId);
  const projectionProgress = useViewportStore((s) => s.projectionProgress);
  const activeTool = useViewportStore((s) => s.activeTool);
  const activeToolHint = useViewportStore((s) => s.activeToolHint);
  const measuredDistanceMm = useViewportStore((s) => s.measuredDistanceMm);
  const [isPanning, setIsPanning] = useState(false);

  const snapRafRef = useRef<number>(0);
  const pendingPointerRef = useRef<{
    clientX: number;
    clientY: number;
    button: number;
    shiftKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
  } | null>(null);
  const panDragRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    camX: number;
    camY: number;
  }>({ active: false, startX: 0, startY: 0, camX: 0, camY: 0 });

  const buildToolContext = (): ToolContext => {
    const vp = useViewportStore.getState();
    const docStore = useDocumentStore.getState();
    const layers = docStore.doc.layers;
    const enabled = new Set<number>(
      Object.values(layers)
        .filter((l) => l.visible && !l.frozen)
        .map((l) => l.id)
    );
    const hiddenExpanded = new Set<number>(
      expandHiddenNodes(docStore.doc.xcafNodes, docStore.doc.hiddenNodeIds)
    );
    const tolMm = 10 / Math.max(vp.pxPerMm, 1e-6);
    return {
      setMeasuredDistanceMm: (d: number | null) => vp.setMeasuredDistanceMm(d),
      selectEntity: (id: number | null) => vp.setSelectedEntityId(id),
      hitTestEntity: (pt) => {
        const hit = spatialIndex.hitTest(pt, tolMm, enabled);
        if (hit !== null && hiddenExpanded.has(hit)) return null;
        return hit;
      },
      getActiveLayerId: () => useViewportStore.getState().activeLayerId,
      getActiveViewId: () => useDocumentStore.getState().doc.activeViewId,
      getActiveSheetId: () => useDocumentStore.getState().doc.activeSheetId,
      getPxPerMm: () => useViewportStore.getState().pxPerMm,
      setStatusMessage: (msg) => useViewportStore.getState().setStatusMessage(msg),
      addSketchEntity: (entity) => useDocumentStore.getState().addSketchEntity(entity),
      addHatchRegion: (hatch) => useDocumentStore.getState().addHatchRegion(hatch),
      addDimension: (dim) => useDocumentStore.getState().addDimension(dim),
      addBalloon: (bal) => useDocumentStore.getState().addBalloon(bal),
      addRevisionCloud: (cloud) => useDocumentStore.getState().addRevisionCloud(cloud),
      addLeaderNote: (note) => useDocumentStore.getState().addLeaderNote(note),
      selectTyped: (kind, id) =>
        useViewportStore.getState().setSelection({ kind: kind as any, id }),
      getActiveToolHint: () => useViewportStore.getState().activeToolHint ?? "",
      setActiveToolHint: (hint) => useViewportStore.getState().setActiveToolHint(hint),
      createDerivedView: (view) => {
        if (onCreateDerivedViewRef.current) {
          onCreateDerivedViewRef.current(view);
          return useDocumentStore.getState().doc.activeViewId;
        }
        return useDocumentStore.getState().addView(view);
      },
      requestRender: () => scheduleRenderRef.current(),
    };
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const renderer = new WebGL2CadRenderer(canvas);
    rendererRef.current = renderer;

    let renderRafId = 0;
    let rebuildTimer: number | null = null;
    let disposed = false;
    let lastToolId = useViewportStore.getState().activeTool;

    const drawFrame = () => {
      renderRafId = 0;
      if (disposed) return;

      const vp = useViewportStore.getState();
      const doc = useDocumentStore.getState().doc;
      const snapshot = geometryStore.getSnapshot();
      const activeTool = toolRegistry.get(vp.activeTool);
      const overlaySegments = activeTool.getOverlaySegments?.() ?? [];
      const isSheet = vp.workspaceMode === "sheet";
      const hiddenExpanded = expandHiddenNodes(doc.xcafNodes, doc.hiddenNodeIds);

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const t0 = performance.now();
      renderer.render({
        snapshot,
        layers: doc.layers,
        cameraCenterXMm: vp.cameraCenterXMm,
        cameraCenterYMm: vp.cameraCenterYMm,
        pxPerMm: vp.pxPerMm * dpr,
        viewportWidthPx: canvas.width,
        viewportHeightPx: canvas.height,
        snapCandidate: vp.snapEnabled ? vp.activeSnap : null,
        overlaySegments,
        hiddenNodeIds: hiddenExpanded,
        highlightedNodeIds: vp.highlightedNodeIds,
        selectedEntityId: vp.selectedEntityId,
        nodeLayerOverrides: doc.nodeLayerOverrides,
        nodeColorOverrides: doc.nodeColorOverrides,
        backgroundColor: isSheet ? [0.96, 0.97, 0.985, 1.0] : [0.051, 0.067, 0.09, 1.0],
        viewTransform: computeSheetViewTransform(isSheet, snapshot.bbox2d),
      });
      const elapsed = Math.max(performance.now() - t0, 1);
      const approxFps = Math.min(120, Math.max(1, Math.round(1000 / elapsed)));
      if (vp.segmentCount !== snapshot.segmentCount || Math.abs(vp.fps - approxFps) >= 5) {
        vp.setMetrics(snapshot.segmentCount, approxFps);
      }
    };

    const scheduleRender = () => {
      if (disposed || renderRafId !== 0) return;
      renderRafId = requestAnimationFrame(drawFrame);
    };
    scheduleRenderRef.current = scheduleRender;

    const scheduleSpatialRebuild = (snap: ReturnType<typeof geometryStore.getSnapshot>) => {
      if (rebuildTimer !== null) {
        window.clearTimeout(rebuildTimer);
        rebuildTimer = null;
      }
      rebuildTimer = window.setTimeout(() => {
        rebuildTimer = null;
        if (disposed) return;
        if (geometryStore.getSnapshot().revision !== snap.revision) return;
        spatialIndex.rebuild(snap);
      }, 0);
    };

    const syncGeometry = () => {
      const snap = geometryStore.getSnapshot();
      setModelBbox2d([...snap.bbox2d] as [number, number, number, number]);
      useViewportStore.getState().setMetrics(snap.segmentCount, useViewportStore.getState().fps);
      if (snap.segmentCount > 0 && useViewportStore.getState().workspaceMode === "model") {
        useViewportStore
          .getState()
          .fitBounds(snap.bbox2d, canvas.clientWidth, canvas.clientHeight);
      }
      scheduleRender();
      scheduleSpatialRebuild(snap);
    };

    const unsubGeo = geometryStore.subscribe(syncGeometry);
    const unsubDoc = useDocumentStore.subscribe((state, prev) => {
      if (
        state.doc.layers !== prev.doc.layers ||
        state.doc.hiddenNodeIds !== prev.doc.hiddenNodeIds ||
        state.doc.nodeLayerOverrides !== prev.doc.nodeLayerOverrides ||
        state.doc.nodeColorOverrides !== prev.doc.nodeColorOverrides ||
        state.doc.activeViewId !== prev.doc.activeViewId ||
        state.doc.activeSheetId !== prev.doc.activeSheetId ||
        state.doc.sheets !== prev.doc.sheets ||
        state.doc.views !== prev.doc.views
      ) {
        scheduleRender();
      }
    });
    const unsubVp = useViewportStore.subscribe((state, prev) => {
      if (state.activeTool !== lastToolId) {
        try {
          toolRegistry.get(lastToolId).onDeactivate?.(buildToolContext());
        } catch {
          // ignore unregistered
        }
        lastToolId = state.activeTool;
        try {
          const tool = toolRegistry.get(lastToolId);
          tool.onActivate?.(buildToolContext());
          setPreviewAnnotations(tool.getPreviewAnnotations?.() ?? []);
        } catch {
          setPreviewAnnotations([]);
        }
      }

      if (state.workspaceMode !== prev.workspaceMode) {
        if (state.workspaceMode === "sheet") {
          const doc = useDocumentStore.getState().doc;
          const sheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
          if (sheet && !state.hasVisitedSheet[sheet.id]) {
            state.fitBounds(
              [0, 0, sheet.widthMm, sheet.heightMm],
              canvas.clientWidth,
              canvas.clientHeight
            );
          }
        } else {
          const snap = geometryStore.getSnapshot();
          if (snap.segmentCount > 0 && !state.hasVisitedModel) {
            state.fitBounds(snap.bbox2d, canvas.clientWidth, canvas.clientHeight);
          }
        }
      }

      // Explicitly ignore fps, statusMessage, and segmentCount to prevent render loops
      if (
        state.cameraCenterXMm !== prev.cameraCenterXMm ||
        state.cameraCenterYMm !== prev.cameraCenterYMm ||
        state.pxPerMm !== prev.pxPerMm ||
        state.activeSnap !== prev.activeSnap ||
        state.snapEnabled !== prev.snapEnabled ||
        state.activeTool !== prev.activeTool ||
        state.selectedEntityId !== prev.selectedEntityId ||
        state.highlightedNodeIds !== prev.highlightedNodeIds ||
        state.workspaceMode !== prev.workspaceMode ||
        state.measuredDistanceMm !== prev.measuredDistanceMm
      ) {
        scheduleRender();
      }
    });

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      const vp = useViewportStore.getState();
      const tool = toolRegistry.get(vp.activeTool);
      const handled = tool.onKeyDown?.(
        {
          key: e.key,
          shiftKey: e.shiftKey,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          altKey: e.altKey,
        },
        buildToolContext()
      );
      if (handled) {
        e.preventDefault();
        setPreviewAnnotations(tool.getPreviewAnnotations?.() ?? []);
        scheduleRender();
        return;
      }
      // Delete / Backspace removes the currently selected annotation/entity in Select mode
      if (
        vp.activeTool === "select" &&
        vp.selection &&
        (e.key === "Delete" || e.key === "Backspace")
      ) {
        const docStore = useDocumentStore.getState();
        const sel = vp.selection;
        const id = String(sel.id);
        if (sel.kind === "sketch") docStore.deleteSketchEntity(id);
        else if (sel.kind === "dimension") docStore.deleteDimension(id);
        else if (sel.kind === "hatch") docStore.deleteHatchRegion(id);
        else if (sel.kind === "balloon") docStore.deleteBalloon(id);
        else if (sel.kind === "bom") docStore.deleteBomTable(id);
        else if (sel.kind === "custom_table") docStore.deleteCustomTable(id);
        else if (sel.kind === "scale_bar") docStore.deleteScaleBar(id);
        else if (sel.kind === "compass") docStore.deleteCompass(id);
        else if (sel.kind === "rev_cloud") docStore.deleteRevisionCloud(id);
        else if (sel.kind === "leader_note") docStore.deleteLeaderNote(id);
        else return;
        e.preventDefault();
        vp.setSelection(null);
        scheduleRender();
      }
    };
    window.addEventListener("keydown", onKeyDown);

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cw = canvas.clientWidth;
      const ch = canvas.clientHeight;
      setViewportSize({ width: cw, height: ch });
      const w = Math.max(1, Math.floor(cw * dpr));
      const h = Math.max(1, Math.floor(ch * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      scheduleRender();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    if (geometryStore.getSnapshot().segmentCount === 0) {
      geometryStore.loadDemoFacilityFloorplan();
    } else {
      syncGeometry();
    }

    return () => {
      disposed = true;
      scheduleRenderRef.current = () => {};
      window.removeEventListener("keydown", onKeyDown);
      if (renderRafId !== 0) cancelAnimationFrame(renderRafId);
      if (snapRafRef.current !== 0) {
        cancelAnimationFrame(snapRafRef.current);
        snapRafRef.current = 0;
      }
      if (rebuildTimer !== null) window.clearTimeout(rebuildTimer);
      ro.disconnect();
      unsubGeo();
      unsubDoc();
      unsubVp();
      renderer.dispose();
      rendererRef.current = null;
    };
  }, []);

  const screenToWorldMm = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const vp = useViewportStore.getState();
    const sx = clientX - rect.left - rect.width * 0.5;
    const sy = rect.height * 0.5 - (clientY - rect.top);
    return {
      x: vp.cameraCenterXMm + sx / vp.pxPerMm,
      y: vp.cameraCenterYMm + sy / vp.pxPerMm,
      localX: clientX - rect.left,
      localY: clientY - rect.top,
    };
  };

  /**
   * Maps screen pixel coords into model-space mm.
   * In Model mode this equals screenToWorldMm; in Sheet mode it applies the inverse
   * of computeSheetViewportTransform so drawing/dimension tools land exactly under the cursor.
   */
  const screenToModelMm = (clientX: number, clientY: number) => {
    const w = screenToWorldMm(clientX, clientY);
    const vp = useViewportStore.getState();
    if (vp.workspaceMode !== "sheet") return w;
    const snap = geometryStore.getSnapshot();
    const vt = computeSheetViewTransform(true, snap.bbox2d);
    if (!vt || vt.scale <= 1e-9) return w;
    return {
      x: (w.x - vt.originMm.x) / vt.scale,
      y: (w.y - vt.originMm.y) / vt.scale,
      localX: w.localX,
      localY: w.localY,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const vp = useViewportStore.getState();
    const pt = screenToModelMm(e.clientX, e.clientY);

    if (e.button === 1 || (e.button === 0 && vp.activeTool === "pan")) {
      panDragRef.current = {
        active: true,
        startX: e.clientX,
        startY: e.clientY,
        camX: vp.cameraCenterXMm,
        camY: vp.cameraCenterYMm,
      };
      setIsPanning(true);
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    const snapped = vp.snapEnabled && vp.activeSnap ? vp.activeSnap.pointMm : { x: pt.x, y: pt.y };
    const tool = toolRegistry.get(vp.activeTool);
    tool.onPointerDown?.(
      {
        worldMm: snapped,
        screenX: pt.localX,
        screenY: pt.localY,
        button: e.button,
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
      },
      buildToolContext()
    );
    setPreviewAnnotations(tool.getPreviewAnnotations?.() ?? []);
    scheduleRenderRef.current();
  };

  const flushPointerMove = () => {
    snapRafRef.current = 0;
    const ev = pendingPointerRef.current;
    pendingPointerRef.current = null;
    if (!ev || !canvasRef.current || panDragRef.current.active) return;

    const vp = useViewportStore.getState();
    const doc = useDocumentStore.getState().doc;
    const pt = screenToModelMm(ev.clientX, ev.clientY);
    const enabled = new Set<number>(
      Object.values(doc.layers)
        .filter((l) => l.visible && !l.frozen)
        .map((l) => l.id)
    );
    const hiddenEntityIds = new Set<number>(expandHiddenNodes(doc.xcafNodes, doc.hiddenNodeIds));
    const snap = geometryStore.getSnapshot();
    const vt = vp.workspaceMode === "sheet" ? computeSheetViewTransform(true, snap.bbox2d) : null;
    const effectivePxPerMm = vt ? vp.pxPerMm * vt.scale : vp.pxPerMm;
    const tolMm = 12 / Math.max(effectivePxPerMm, 1e-6);
    const snapCand = vp.snapEnabled
      ? spatialIndex.findSnap({ x: pt.x, y: pt.y }, tolMm, enabled, {
          hiddenEntityIds,
          osnapModes: vp.osnapModes,
          sketchEntities: doc.sketchEntities,
        })
      : null;
    const worldPt = screenToWorldMm(ev.clientX, ev.clientY);
    vp.setCursorMm(
      vp.workspaceMode === "sheet" ? { x: worldPt.x, y: worldPt.y } : (snapCand ? snapCand.pointMm : { x: pt.x, y: pt.y }),
      snapCand
    );

    const tool = toolRegistry.get(vp.activeTool);
    tool.onPointerMove?.(
      {
        worldMm: snapCand ? snapCand.pointMm : { x: pt.x, y: pt.y },
        screenX: pt.localX,
        screenY: pt.localY,
        button: ev.button,
        shiftKey: ev.shiftKey,
        ctrlKey: ev.ctrlKey,
        metaKey: ev.metaKey,
      },
      buildToolContext()
    );
    if (vp.activeTool !== "select" && vp.activeTool !== "pan") {
      const nextPreview = tool.getPreviewAnnotations?.() ?? [];
      setPreviewAnnotations(nextPreview);
      scheduleRenderRef.current();
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const vp = useViewportStore.getState();
    if (panDragRef.current.active) {
      const dxPx = e.clientX - panDragRef.current.startX;
      const dyPx = e.clientY - panDragRef.current.startY;
      vp.setCamera(
        panDragRef.current.camX - dxPx / vp.pxPerMm,
        panDragRef.current.camY + dyPx / vp.pxPerMm,
        vp.pxPerMm
      );
      return;
    }

    pendingPointerRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      button: e.button,
      shiftKey: e.shiftKey,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
    };
    if (snapRafRef.current === 0) {
      snapRafRef.current = requestAnimationFrame(flushPointerMove);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (panDragRef.current.active) {
      panDragRef.current.active = false;
      setIsPanning(false);
      e.currentTarget.releasePointerCapture(e.pointerId);
      return;
    }
    const vp = useViewportStore.getState();
    const pt = screenToModelMm(e.clientX, e.clientY);
    const snapped = vp.snapEnabled && vp.activeSnap ? vp.activeSnap.pointMm : { x: pt.x, y: pt.y };
    const tool = toolRegistry.get(vp.activeTool);
    tool.onPointerUp?.(
      {
        worldMm: snapped,
        screenX: pt.localX,
        screenY: pt.localY,
        button: e.button,
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
      },
      buildToolContext()
    );
    setPreviewAnnotations(tool.getPreviewAnnotations?.() ?? []);
    scheduleRenderRef.current();
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const vp = useViewportStore.getState();
    const pt = screenToModelMm(e.clientX, e.clientY);
    const snapped = vp.snapEnabled && vp.activeSnap ? vp.activeSnap.pointMm : { x: pt.x, y: pt.y };
    const tool = toolRegistry.get(vp.activeTool);
    tool.onDoubleClick?.(
      {
        worldMm: snapped,
        screenX: pt.localX,
        screenY: pt.localY,
        button: e.button,
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
      },
      buildToolContext()
    );
    setPreviewAnnotations(tool.getPreviewAnnotations?.() ?? []);
    scheduleRenderRef.current();
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const vp = useViewportStore.getState();
    const before = screenToWorldMm(e.clientX, e.clientY);
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    const nextPxPerMm = Math.max(1e-5, Math.min(200, vp.pxPerMm * factor));
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left - rect.width * 0.5;
    const sy = rect.height * 0.5 - (e.clientY - rect.top);
    vp.setCamera(before.x - sx / nextPxPerMm, before.y - sy / nextPxPerMm, nextPxPerMm);
  };

  const canvasCursorClass =
    isPanning
      ? "cursor-grabbing"
      : activeTool === "pan"
      ? "cursor-grab"
      : activeTool === "select"
      ? "cursor-default"
      : "cursor-crosshair";

  return (
    <div className="viewport-stage">
      <canvas
        ref={canvasRef}
        className={`cad-canvas ${canvasCursorClass}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onDoubleClick={handleDoubleClick}
        onWheel={handleWheel}
        onContextMenu={(e) => e.preventDefault()}
      />
      <VectorOverlayLayer
        widthPx={viewportSize.width}
        heightPx={viewportSize.height}
        previewAnnotations={previewAnnotations}
        modelBbox2d={modelBbox2d}
      />
      {(activeToolHint || (activeTool === "measure" && measuredDistanceMm !== null)) && (
        <div className="tool-hud-pill">
          <span>
            {activeTool === "measure" && measuredDistanceMm !== null
              ? `Measured: ${measuredDistanceMm.toFixed(2)} mm`
              : activeToolHint}
          </span>
        </div>
      )}
      {activeProjectionJobId !== null && (
        <div className="progress-overlay">
          <div className="progress-bar-track">
            <div
              className="progress-bar-fill"
              style={{ width: `${Math.max(4, Math.min(100, projectionProgress?.percent ?? 10))}%` }}
            />
          </div>
          <span className="progress-label">
            {projectionProgress?.message || "Projecting view…"}
          </span>
          {onCancelProjection && (
            <button className="btn danger btn-mini" onClick={onCancelProjection}>
              Cancel
            </button>
          )}
        </div>
      )}
    </div>
  );
}
