import { useState } from "react";
import { IconFit, IconPan, IconSelect, IconSheet } from "@/components/CadIcons";
import { formatDimensionValue } from "@/engine/dimensionGeometry";
import { geometryStore } from "@/engine/geometryStore";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import type { StandardViewOrientation } from "@/types/cad";

export interface ViewportHudProps {
  onChangeOrientation: (orientation: StandardViewOrientation) => void;
  onOpenTitleBlockDesigner: () => void;
}

export function ViewportHud({
  onChangeOrientation,
  onOpenTitleBlockDesigner,
}: ViewportHudProps) {
  const [osnapOpen, setOsnapOpen] = useState(false);

  const activeTool = useViewportStore((s) => s.activeTool);
  const setActiveTool = useViewportStore((s) => s.setActiveTool);
  const workspaceMode = useViewportStore((s) => s.workspaceMode);
  const setWorkspaceMode = useViewportStore((s) => s.setWorkspaceMode);
  const snapEnabled = useViewportStore((s) => s.snapEnabled);
  const toggleSnap = useViewportStore((s) => s.toggleSnap);
  const orthoEnabled = useViewportStore((s) => s.orthoEnabled);
  const toggleOrtho = useViewportStore((s) => s.toggleOrtho);
  const gridSnapEnabled = useViewportStore((s) => s.gridSnapEnabled);
  const toggleGridSnap = useViewportStore((s) => s.toggleGridSnap);
  const osnapModes = useViewportStore((s) => s.osnapModes);
  const toggleOsnapMode = useViewportStore((s) => s.toggleOsnapMode);
  const measured = useViewportStore((s) => s.measuredDistanceMm);
  const titleBlockEditMode = useViewportStore((s) => s.titleBlockEditMode);

  const displayUnits = useDocumentStore((s) => s.doc.displayUnits ?? "mm");
  const activeSheetId = useDocumentStore((s) => s.doc.activeSheetId);
  const activeView = useDocumentStore((s) =>
    s.doc.views.find((v) => v.id === s.doc.activeViewId)
  );
  const orientation = activeView?.orientation ?? "top";

  const handleFit = () => {
    const canvas = document.querySelector<HTMLCanvasElement>(".cad-canvas");
    if (!canvas) return;
    const vp = useViewportStore.getState();
    if (vp.workspaceMode === "sheet") {
      const doc = useDocumentStore.getState().doc;
      const sheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
      if (sheet) {
        vp.fitBounds([0, 0, sheet.widthMm, sheet.heightMm], canvas.clientWidth, canvas.clientHeight);
      }
    } else {
      const snap = geometryStore.getSnapshot();
      if (snap.segmentCount > 0) {
        vp.fitBounds(snap.bbox2d, canvas.clientWidth, canvas.clientHeight);
      }
    }
  };

  return (
    <>
      {/* Top-Right Autodesk-style ViewCube */}
      {!titleBlockEditMode && (
        <div className="viewcube-widget" aria-label="View Orientation Cube">
          <div className="viewcube-top-row">
            <button
              className="vc-home"
              title="Isometric (Home View)"
              onClick={() => onChangeOrientation("isometric")}
            >
              ISO
            </button>
            <button
              className={`vc-face ${orientation === "top" ? "active" : ""}`}
              onClick={() => onChangeOrientation("top")}
            >
              TOP
            </button>
          </div>
          <div className="viewcube-mid-row">
            <button
              className={`vc-face ${orientation === "left" ? "active" : ""}`}
              onClick={() => onChangeOrientation("left")}
            >
              L
            </button>
            <button
              className={`vc-face center ${orientation === "front" ? "active" : ""}`}
              onClick={() => onChangeOrientation("front")}
            >
              FRONT
            </button>
            <button
              className={`vc-face ${orientation === "right" ? "active" : ""}`}
              onClick={() => onChangeOrientation("right")}
            >
              R
            </button>
          </div>
          <div className="viewcube-bot-row">
            <button
              className={`vc-face ${orientation === "bottom" ? "active" : ""}`}
              onClick={() => onChangeOrientation("bottom")}
            >
              BOT
            </button>
            <button
              className={`vc-face ${orientation === "back" ? "active" : ""}`}
              onClick={() => onChangeOrientation("back")}
            >
              BACK
            </button>
          </div>
        </div>
      )}

      {/* Bottom-Center Floating Navigation, Ortho, Grid & OSNAP Bar */}
      <div className="viewport-navbar">
        <button
          className={`nav-btn ${activeTool === "select" ? "active" : ""}`}
          title="Select & Drag (V)"
          onClick={() => setActiveTool("select")}
        >
          <IconSelect size={15} />
        </button>
        <button
          className={`nav-btn ${activeTool === "pan" ? "active" : ""}`}
          title="Pan (H or Middle-Drag)"
          onClick={() => setActiveTool("pan")}
        >
          <IconPan size={15} />
        </button>
        <button className="nav-btn" title="Zoom to Fit" onClick={handleFit}>
          <IconFit size={15} />
        </button>
        <span className="nav-sep" />
        <button
          className={`nav-btn wide ${workspaceMode === "sheet" ? "active" : ""}`}
          title="Toggle Sheet / Model Space"
          onClick={() =>
            setWorkspaceMode(workspaceMode === "sheet" ? "model" : "sheet", activeSheetId)
          }
        >
          {workspaceMode === "sheet" ? "SHEET" : "MODEL"}
        </button>
        <button
          className="nav-btn"
          title="Title Block Designer"
          onClick={onOpenTitleBlockDesigner}
        >
          <IconSheet size={15} />
        </button>
        <span className="nav-sep" />
        <button
          className={`nav-btn wide ${orthoEnabled ? "active" : ""}`}
          onClick={toggleOrtho}
          title="Toggle Orthogonal Lock (F8)"
        >
          ORTHO
        </button>
        <button
          className={`nav-btn wide ${gridSnapEnabled ? "active" : ""}`}
          onClick={toggleGridSnap}
          title="Toggle Grid Snap (F9)"
        >
          GRID
        </button>
        <div className="osnap-wrap">
          <button
            className={`nav-btn wide ${snapEnabled ? "active" : ""}`}
            onClick={toggleSnap}
            title="Toggle Object Snap (OSNAP)"
          >
            OSNAP {snapEnabled ? "ON" : "OFF"}
          </button>
          <button
            className="nav-btn caret"
            onClick={() => setOsnapOpen((v) => !v)}
            title="Configure OSNAP Modes"
          >
            ▾
          </button>
          {osnapOpen && (
            <div className="osnap-popover">
              {(["endpoint", "midpoint", "center", "nearest"] as const).map((mode) => (
                <label key={mode} className="osnap-item">
                  <input
                    type="checkbox"
                    checked={osnapModes[mode]}
                    onChange={() => toggleOsnapMode(mode)}
                  />
                  <span>{mode[0].toUpperCase() + mode.slice(1)}</span>
                </label>
              ))}
            </div>
          )}
        </div>
        {measured !== null && (
          <span className="nav-measure">{formatDimensionValue(measured, displayUnits, 1)}</span>
        )}
      </div>
    </>
  );
}
