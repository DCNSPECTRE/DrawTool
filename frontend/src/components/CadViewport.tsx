import { useEffect, useRef, useState } from "react";
import { VectorOverlayLayer } from "@/components/VectorOverlayLayer";
import { geometryStore } from "@/engine/geometryStore";
import {
  computeSheetLayout,
  computeSheetViewportTransform as computeSharedSheetVt,
  computeViewSheetRects,
} from "@/engine/sheetLayout";
import { spatialIndex, type SnapCandidate } from "@/engine/spatialIndex";
import { WebGL2CadRenderer, type SheetViewportTransform } from "@/engine/webgl2Renderer";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import {
  DatumTagTool,
  GdtTool,
  SketchArcTool,
  SurfaceFinishTool,
  WeldSymbolTool,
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
import { MirrorSketchTool, MoveSketchTool, OffsetSketchTool } from "@/tools/modifyTools";
import {
  SketchCircleTool,
  SketchHatchTool,
  SketchLineTool,
  SketchPolylineTool,
  SketchRectTool,
} from "@/tools/sketchTools";
import type { DrawingView, XcafTreeNode } from "@/types/cad";
import {
  ToolRegistry,
  type ToolContext,
  type ToolOverlaySegment,
  type ToolPreviewAnnotation,
} from "@/types/tools";

const toolRegistry = new ToolRegistry();
toolRegistry.register(new SketchLineTool());
toolRegistry.register(new SketchPolylineTool());
toolRegistry.register(new SketchRectTool());
toolRegistry.register(new SketchCircleTool());
toolRegistry.register(new SketchArcTool());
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
toolRegistry.register(new GdtTool());
toolRegistry.register(new DatumTagTool());
toolRegistry.register(new SurfaceFinishTool());
toolRegistry.register(new WeldSymbolTool());
toolRegistry.register(new MoveSketchTool());
toolRegistry.register(new OffsetSketchTool());
toolRegistry.register(new MirrorSketchTool());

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

function getActiveSheetContext(bbox: readonly [number, number, number, number]): {
  paperRect: [number, number, number, number];
  vt: SheetViewportTransform;
} | null {
  const { doc } = useDocumentStore.getState();
  const activeSheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const activeView = doc.views.find((v) => v.id === doc.activeViewId) ?? doc.views[0];
  if (!activeSheet) return null;
  const layout = computeSheetLayout(activeSheet, doc, activeView);
  const sheetViews = doc.views.filter((v) => v.sheetId === activeSheet.id);
  const rects = computeViewSheetRects(
    layout,
    sheetViews.length > 0 ? sheetViews : activeView ? [activeView] : []
  );
  const viewRect = activeView ? rects.get(activeView.id) : undefined;
  const vt = computeSharedSheetVt(layout, activeView, bbox, viewRect);
  return {
    paperRect: [0, 0, activeSheet.widthMm, activeSheet.heightMm],
    vt,
  };
}

export interface CadViewportProps {
  onCreateDerivedView?: (view: Omit<DrawingView, "id">) => void;
  onCancelProjection?: () => void;
  onOpenTitleBlockModal?: () => void;
  hud?: React.ReactNode;
}

export function CadViewport({
  onCreateDerivedView,
  onCancelProjection,
  onOpenTitleBlockModal,
  hud,
}: CadViewportProps) {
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
    const isSheet = vp.workspaceMode === "sheet";
    const sheetCtx = isSheet ? getActiveSheetContext(geometryStore.getSnapshot().bbox2d) : null;
    const effScale = sheetCtx ? sheetCtx.vt.scale : 1;
    const tolMm = 10 / Math.max(vp.pxPerMm * effScale, 1e-6);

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
      getPxPerMm: () => useViewportStore.getState().pxPerMm * effScale,
      setStatusMessage: (msg) => useViewportStore.getState().setStatusMessage(msg),
      addSketchEntity: (entity) => useDocumentStore.getState().addSketchEntity(entity),
      updateSketchEntity: (id, patch) =>
        useDocumentStore.getState().updateSketchEntity(id, patch),
      getSketchEntities: () => useDocumentStore.getState().doc.sketchEntities,
      getSelectedSketchId: () => {
        const sel = useViewportStore.getState().selection;
        return sel?.kind === "sketch" && typeof sel.id === "string" ? sel.id : null;
      },
      addHatchRegion: (hatch) => useDocumentStore.getState().addHatchRegion(hatch),
      addDimension: (dim) => useDocumentStore.getState().addDimension(dim),
      addBalloon: (bal) => useDocumentStore.getState().addBalloon(bal),
      addGdtFrame: (frame) => useDocumentStore.getState().addGdtFrame(frame),
      addDatumTag: (tag) => useDocumentStore.getState().addDatumTag(tag),
      addSurfaceFinish: (sym) => useDocumentStore.getState().addSurfaceFinish(sym),
      addWeldSymbol: (sym) => useDocumentStore.getState().addWeldSymbol(sym),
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
      const rawOverlaySegments = activeTool.getOverlaySegments?.() ?? [];
      const isSheet = vp.workspaceMode === "sheet";
      const isLight = vp.uiTheme === "light";
      const hiddenExpanded = expandHiddenNodes(doc.xcafNodes, doc.hiddenNodeIds);

      const sheetCtx = isSheet ? getActiveSheetContext(snapshot.bbox2d) : null;
      const vt = sheetCtx?.vt ?? null;

      // Transform model-space rubber-band overlay & snap markers into sheet mm when in Sheet mode
      let overlaySegments: ToolOverlaySegment[] = rawOverlaySegments;
      let snapCandidate: SnapCandidate | null = vp.snapEnabled ? vp.activeSnap : null;
      if (vt) {
        const s = vt.scale;
        const ox = vt.originMm.x;
        const oy = vt.originMm.y;
        overlaySegments = rawOverlaySegments.map((seg) => ({
          ...seg,
          p0: { x: ox + seg.p0.x * s, y: oy + seg.p0.y * s },
          p1: { x: ox + seg.p1.x * s, y: oy + seg.p1.y * s },
        }));
        if (snapCandidate) {
          snapCandidate = {
            ...snapCandidate,
            pointMm: {
              x: ox + snapCandidate.pointMm.x * s,
              y: oy + snapCandidate.pointMm.y * s,
            },
          };
        }
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const t0 = performance.now();
      const backgroundColor: [number, number, number, number] = isSheet
        ? isLight
          ? [0.835, 0.863, 0.902, 1.0] // Autodesk-style drafting desk (#d5dce6)
          : [0.09, 0.11, 0.14, 1.0] // Dark slate desk (#171c24)
        : isLight
        ? [0.95, 0.965, 0.98, 1.0]
        : [0.051, 0.067, 0.09, 1.0];

      renderer.render({
        snapshot,
        layers: doc.layers,
        cameraCenterXMm: vp.cameraCenterXMm,
        cameraCenterYMm: vp.cameraCenterYMm,
        pxPerMm: vp.pxPerMm * dpr,
        viewportWidthPx: canvas.width,
        viewportHeightPx: canvas.height,
        snapCandidate,
        overlaySegments,
        hiddenNodeIds: hiddenExpanded,
        highlightedNodeIds: vp.highlightedNodeIds,
        selectedEntityId: vp.selectedEntityId,
        backgroundColor,
        sheetPaperRectMm: sheetCtx?.paperRect ?? null,
        sheetPaperColor: [1.0, 1.0, 1.0, 1.0],
        viewTransform: vt,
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
      const vp = useViewportStore.getState();
      if (snap.segmentCount > 0 && vp.workspaceMode === "model") {
        vp.fitBounds(snap.bbox2d, canvas.clientWidth, canvas.clientHeight);
      }
      scheduleRender();
      scheduleSpatialRebuild(snap);
    };

    const fitSheetNow = () => {
      const doc = useDocumentStore.getState().doc;
      const sheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
      if (sheet && canvas.clientWidth > 0 && canvas.clientHeight > 0) {
        useViewportStore
          .getState()
          .fitBounds([0, 0, sheet.widthMm, sheet.heightMm], canvas.clientWidth, canvas.clientHeight);
      }
    };

    const unsubGeo = geometryStore.subscribe(syncGeometry);
    const unsubDoc = useDocumentStore.subscribe((state, prev) => {
      if (
        state.doc.layers !== prev.doc.layers ||
        state.doc.hiddenNodeIds !== prev.doc.hiddenNodeIds ||
        state.doc.activeViewId !== prev.doc.activeViewId ||
        state.doc.activeSheetId !== prev.doc.activeSheetId ||
        state.doc.sheets !== prev.doc.sheets ||
        state.doc.views !== prev.doc.views
      ) {
        if (state.doc.activeSheetId !== prev.doc.activeSheetId && useViewportStore.getState().workspaceMode === "sheet") {
          fitSheetNow();
        }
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
          fitSheetNow();
        } else {
          const snap = geometryStore.getSnapshot();
          if (snap.segmentCount > 0) {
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
        state.uiTheme !== prev.uiTheme ||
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

    if (useViewportStore.getState().workspaceMode === "sheet") {
      fitSheetNow();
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

  const screenToCameraMm = (clientX: number, clientY: number) => {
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

  const screenToModelMm = (clientX: number, clientY: number) => {
    const camPt = screenToCameraMm(clientX, clientY);
    const vp = useViewportStore.getState();
    if (vp.workspaceMode !== "sheet") return { ...camPt, effScale: 1 };
    const ctx = getActiveSheetContext(geometryStore.getSnapshot().bbox2d);
    if (!ctx) return { ...camPt, effScale: 1 };
    const s = Math.max(ctx.vt.scale, 1e-6);
    return {
      x: (camPt.x - ctx.vt.originMm.x) / s,
      y: (camPt.y - ctx.vt.originMm.y) / s,
      localX: camPt.localX,
      localY: camPt.localY,
      effScale: s,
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
    const tolMm = 12 / Math.max(vp.pxPerMm * pt.effScale, 1e-6);
    const snap = vp.snapEnabled
      ? spatialIndex.findSnap({ x: pt.x, y: pt.y }, tolMm, enabled, {
          hiddenEntityIds,
          osnapModes: vp.osnapModes,
          sketchEntities: doc.sketchEntities,
        })
      : null;
    vp.setCursorMm(snap ? snap.pointMm : { x: pt.x, y: pt.y }, snap);

    const tool = toolRegistry.get(vp.activeTool);
    tool.onPointerMove?.(
      {
        worldMm: snap ? snap.pointMm : { x: pt.x, y: pt.y },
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
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const vp = useViewportStore.getState();
    const before = screenToCameraMm(e.clientX, e.clientY);
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    const nextPxPerMm = Math.max(1e-5, Math.min(200, vp.pxPerMm * factor));
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left - rect.width * 0.5;
    const sy = rect.height * 0.5 - (e.clientY - rect.top);
    vp.setCamera(before.x - sx / nextPxPerMm, before.y - sy / nextPxPerMm, nextPxPerMm);
  };

  return (
    <div className="viewport-stage">
      <canvas
        ref={canvasRef}
        className="cad-canvas"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onWheel={handleWheel}
        onContextMenu={(e) => e.preventDefault()}
      />
      <VectorOverlayLayer
        widthPx={viewportSize.width}
        heightPx={viewportSize.height}
        previewAnnotations={previewAnnotations}
        modelBbox2d={modelBbox2d}
        onDoubleClickTitleBlock={onOpenTitleBlockModal}
      />
      {hud}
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
