import { useEffect, useRef } from "react";
import { geometryStore } from "@/engine/geometryStore";
import { spatialIndex } from "@/engine/spatialIndex";
import { WebGL2CadRenderer } from "@/engine/webgl2Renderer";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import { ToolRegistry } from "@/types/tools";

const toolRegistry = new ToolRegistry();

export function CadViewport() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<WebGL2CadRenderer | null>(null);
  const scheduleRenderRef = useRef<() => void>(() => {});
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

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const renderer = new WebGL2CadRenderer(canvas);
    rendererRef.current = renderer;

    let renderRafId = 0;
    let rebuildTimer: number | null = null;
    let disposed = false;

    const drawFrame = () => {
      renderRafId = 0;
      if (disposed) return;

      const vp = useViewportStore.getState();
      const doc = useDocumentStore.getState().doc;
      const snapshot = geometryStore.getSnapshot();
      const activeTool = toolRegistry.get(vp.activeTool);
      const overlaySegments = activeTool.getOverlaySegments?.() ?? [];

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
        // Skip stale rebuilds if a newer geometry revision arrived
        if (geometryStore.getSnapshot().revision !== snap.revision) return;
        spatialIndex.rebuild(snap);
      }, 0);
    };

    const syncGeometry = () => {
      const snap = geometryStore.getSnapshot();
      useViewportStore.getState().setMetrics(snap.segmentCount, useViewportStore.getState().fps);
      if (snap.segmentCount > 0) {
        useViewportStore
          .getState()
          .fitBounds(snap.bbox2d, canvas.clientWidth, canvas.clientHeight);
      }
      // Paint WebGL2 first frame before building the OSNAP spatial index
      scheduleRender();
      scheduleSpatialRebuild(snap);
    };

    const unsubGeo = geometryStore.subscribe(syncGeometry);
    const unsubDoc = useDocumentStore.subscribe((state, prev) => {
      if (state.doc.layers !== prev.doc.layers) {
        scheduleRender();
      }
    });
    const unsubVp = useViewportStore.subscribe((state, prev) => {
      // Explicitly ignore fps, statusMessage, and segmentCount to avoid render loops
      if (
        state.cameraCenterXMm !== prev.cameraCenterXMm ||
        state.cameraCenterYMm !== prev.cameraCenterYMm ||
        state.pxPerMm !== prev.pxPerMm ||
        state.activeSnap !== prev.activeSnap ||
        state.snapEnabled !== prev.snapEnabled ||
        state.activeTool !== prev.activeTool ||
        state.selectedEntityId !== prev.selectedEntityId ||
        state.measuredDistanceMm !== prev.measuredDistanceMm
      ) {
        scheduleRender();
      }
    });

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
      const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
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

  const buildToolContext = () => {
    const vp = useViewportStore.getState();
    const layers = useDocumentStore.getState().doc.layers;
    const enabled = new Set<number>(
      Object.values(layers)
        .filter((l) => l.visible && !l.frozen)
        .map((l) => l.id)
    );
    const tolMm = 10 / Math.max(vp.pxPerMm, 1e-6);
    return {
      setMeasuredDistanceMm: (d: number | null) => vp.setMeasuredDistanceMm(d),
      selectEntity: (id: number | null) => vp.setSelectedEntityId(id),
      hitTestEntity: (pt: { x: number; y: number }) =>
        spatialIndex.hitTest(pt, tolMm, enabled),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const vp = useViewportStore.getState();
    const pt = screenToWorldMm(e.clientX, e.clientY);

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
    scheduleRenderRef.current();
  };

  const flushPointerMove = () => {
    snapRafRef.current = 0;
    const ev = pendingPointerRef.current;
    pendingPointerRef.current = null;
    if (!ev || !canvasRef.current || panDragRef.current.active) return;

    const vp = useViewportStore.getState();
    const pt = screenToWorldMm(ev.clientX, ev.clientY);
    const layers = useDocumentStore.getState().doc.layers;
    const enabled = new Set<number>(
      Object.values(layers)
        .filter((l) => l.visible && !l.frozen)
        .map((l) => l.id)
    );
    const tolMm = 12 / Math.max(vp.pxPerMm, 1e-6);
    const snap = vp.snapEnabled
      ? spatialIndex.findSnap({ x: pt.x, y: pt.y }, tolMm, enabled)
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
    if (vp.activeTool === "measure") {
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
    const before = screenToWorldMm(e.clientX, e.clientY);
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    const nextPxPerMm = Math.max(1e-5, Math.min(200, vp.pxPerMm * factor));
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left - rect.width * 0.5;
    const sy = rect.height * 0.5 - (e.clientY - rect.top);
    vp.setCamera(before.x - sx / nextPxPerMm, before.y - sy / nextPxPerMm, nextPxPerMm);
  };

  return (
    <canvas
      ref={canvasRef}
      className="cad-canvas"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onWheel={handleWheel}
      onContextMenu={(e) => e.preventDefault()}
    />
  );
}
