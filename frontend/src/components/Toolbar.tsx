import { useState } from "react";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import { geometryStore } from "@/engine/geometryStore";
import {
  importModelFile,
  openModelDialog,
  projectViewBinary,
  isTauriRuntime,
} from "@/bridge/tauriBridge";

function waitNextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

export function Toolbar() {
  const [isBusy, setIsBusy] = useState(false);

  const activeTool = useViewportStore((s) => s.activeTool);
  const snapEnabled = useViewportStore((s) => s.snapEnabled);
  const measured = useViewportStore((s) => s.measuredDistanceMm);
  const setActiveTool = useViewportStore((s) => s.setActiveTool);
  const toggleSnap = useViewportStore((s) => s.toggleSnap);
  const setStatus = useViewportStore((s) => s.setStatusMessage);

  const undo = useDocumentStore((s) => s.undo);
  const redo = useDocumentStore((s) => s.redo);
  const undoCount = useDocumentStore((s) => s.undoStack.length);
  const redoCount = useDocumentStore((s) => s.redoStack.length);
  const cachePath = useDocumentStore((s) => s.doc.cachePath);
  const activeView = useDocumentStore((s) =>
    s.doc.views.find((v) => v.id === s.doc.activeViewId)
  );
  const updateZCutPlane = useDocumentStore((s) => s.updateZCutPlane);
  const setLoadedModelInfo = useDocumentStore((s) => s.setLoadedModelInfo);

  const handleOpenModel = async () => {
    if (isBusy) return;
    if (!isTauriRuntime()) {
      geometryStore.loadDemoFacilityFloorplan();
      setStatus("Loaded built-in 48m x 24m Facility Demo (WebGL2 browser preview)");
      return;
    }
    try {
      const selected = await openModelDialog();
      if (!selected) return;

      setIsBusy(true);
      setStatus(`Importing ${selected}...`);
      await waitNextFrame();

      const tImport0 = performance.now();
      const summary = await importModelFile(selected);
      const importMs = summary.elapsedMs ?? performance.now() - tImport0;

      setLoadedModelInfo({
        sourceModelPath: selected,
        cachePath: summary.cachePath,
        sourceSha256: summary.sourceSha256,
        xcafNodes: summary.nodes,
      });

      if (activeView) {
        setStatus(
          `Projecting ${summary.instanceCount.toLocaleString()} instances (${(importMs / 1000).toFixed(2)}s import)...`
        );
        await waitNextFrame();

        const tProj0 = performance.now();
        const buf = await projectViewBinary({
          cachePath: summary.cachePath,
          viewId: activeView.id,
          viewMatrix: activeView.viewMatrix,
          zCut: activeView.zCut,
        });
        const projMs = performance.now() - tProj0;

        const tDec0 = performance.now();
        const snap = geometryStore.loadFromEd2dBuffer(buf);
        const decMs = performance.now() - tDec0;

        setStatus(
          `Loaded ${summary.instanceCount.toLocaleString()} inst / ${summary.protoCount.toLocaleString()} protos -> ${snap.segmentCount.toLocaleString()} segs (import ${(importMs / 1000).toFixed(2)}s, project ${(projMs / 1000).toFixed(2)}s, decode ${decMs.toFixed(0)}ms)`
        );
      }
    } catch (err) {
      setStatus(`Open error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleToggleZCut = async (enabled: boolean) => {
    if (!activeView) return;
    updateZCutPlane(activeView.id, { enabled });
    if (!isTauriRuntime() || !cachePath || isBusy) return;

    try {
      setIsBusy(true);
      setStatus(enabled ? "Applying Z-Cut projection..." : "Projecting full model...");
      await waitNextFrame();

      const nextZCut = { ...activeView.zCut, enabled };
      const tProj0 = performance.now();
      const buf = await projectViewBinary({
        cachePath,
        viewId: activeView.id,
        viewMatrix: activeView.viewMatrix,
        zCut: nextZCut,
      });
      const projMs = performance.now() - tProj0;

      const tDec0 = performance.now();
      const snap = geometryStore.loadFromEd2dBuffer(buf);
      const decMs = performance.now() - tDec0;

      setStatus(
        `${enabled ? "Z-Cut" : "Full view"} -> ${snap.segmentCount.toLocaleString()} segs (project ${(projMs / 1000).toFixed(2)}s, decode ${decMs.toFixed(0)}ms)`
      );
    } catch (err) {
      setStatus(`Re-projection error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleFitView = () => {
    const snap = geometryStore.getSnapshot();
    const canvas = document.querySelector<HTMLCanvasElement>(".cad-canvas");
    if (canvas && snap.segmentCount > 0) {
      useViewportStore
        .getState()
        .fitBounds(snap.bbox2d, canvas.clientWidth, canvas.clientHeight);
    }
  };

  return (
    <header className="toolbar">
      <div className="toolbar-group">
        <span className="brand-badge">DrawTool</span>
        <button className="btn primary" disabled={isBusy} onClick={handleOpenModel}>
          {isBusy
            ? "Working…"
            : isTauriRuntime()
            ? "Open 3D Model…"
            : "Reload Demo Layout"}
        </button>
        <button className="btn" onClick={handleFitView}>
          Fit View
        </button>
      </div>

      <div className="toolbar-group">
        <button
          className={`btn ${activeTool === "select" ? "active" : ""}`}
          onClick={() => setActiveTool("select")}
        >
          Select (V)
        </button>
        <button
          className={`btn ${activeTool === "pan" ? "active" : ""}`}
          onClick={() => setActiveTool("pan")}
        >
          Pan (H)
        </button>
        <button
          className={`btn ${activeTool === "measure" ? "active" : ""}`}
          onClick={() => setActiveTool("measure")}
        >
          Measure (M)
        </button>
        <button
          className={`btn ${snapEnabled ? "active" : ""}`}
          onClick={toggleSnap}
        >
          OSNAP {snapEnabled ? "ON" : "OFF"}
        </button>
      </div>

      <div className="toolbar-group">
        <button className="btn" disabled={undoCount === 0} onClick={undo}>
          Undo ({undoCount})
        </button>
        <button className="btn" disabled={redoCount === 0} onClick={redo}>
          Redo ({redoCount})
        </button>
      </div>

      {activeView && (
        <div className="toolbar-group">
          <label className="zcut-toggle">
            <input
              type="checkbox"
              disabled={isBusy}
              checked={activeView.zCut.enabled}
              onChange={(e) => {
                void handleToggleZCut(e.target.checked);
              }}
            />
            <span>Z-Cut ({activeView.zCut.zMinMm}..{activeView.zCut.zMaxMm} mm)</span>
          </label>
        </div>
      )}

      {measured !== null && (
        <div className="measure-pill">Dist: {measured.toFixed(2)} mm</div>
      )}
    </header>
  );
}
