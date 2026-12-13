import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import { geometryStore } from "@/engine/geometryStore";
import {
  importModelFile,
  openModelDialog,
  projectViewBinary,
  isTauriRuntime,
} from "@/bridge/tauriBridge";

export function Toolbar() {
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
  const activeView = useDocumentStore((s) =>
    s.doc.views.find((v) => v.id === s.doc.activeViewId)
  );
  const updateZCutPlane = useDocumentStore((s) => s.updateZCutPlane);
  const setLoadedModelInfo = useDocumentStore((s) => s.setLoadedModelInfo);

  const handleOpenModel = async () => {
    if (!isTauriRuntime()) {
      geometryStore.loadDemoFacilityFloorplan();
      setStatus("Loaded built-in 48m x 24m Facility Demo (WebGL2 browser preview)");
      return;
    }
    try {
      const selected = await openModelDialog();
      if (!selected) return;
      setStatus(`Importing ${selected}...`);
      const summary = await importModelFile(selected);
      setLoadedModelInfo({
        sourceModelPath: selected,
        cachePath: summary.cachePath,
        sourceSha256: summary.sourceSha256,
        xcafNodes: summary.nodes,
      });
      if (activeView) {
        const buf = await projectViewBinary({
          cachePath: summary.cachePath,
          viewId: activeView.id,
          viewMatrix: activeView.viewMatrix,
          zCut: activeView.zCut,
        });
        geometryStore.loadFromEd2dBuffer(buf);
        setStatus(
          `Loaded ${summary.instanceCount} instances (${summary.protoCount} protos) -> ${geometryStore.getSnapshot().segmentCount} 2D segments`
        );
      }
    } catch (err) {
      setStatus(`Open error: ${err instanceof Error ? err.message : String(err)}`);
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
        <button className="btn primary" onClick={handleOpenModel}>
          {isTauriRuntime() ? "Open 3D Model…" : "Reload Demo Layout"}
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
              checked={activeView.zCut.enabled}
              onChange={(e) =>
                updateZCutPlane(activeView.id, { enabled: e.target.checked })
              }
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
