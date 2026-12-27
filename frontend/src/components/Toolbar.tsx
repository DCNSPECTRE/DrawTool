import { useEffect, useState } from "react";
import { isTauriRuntime, type ExportFormat } from "@/bridge/tauriBridge";
import { geometryStore } from "@/engine/geometryStore";
import { STANDARD_VIEW_PRESETS, type StandardPresetKey } from "@/engine/viewPresets";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import type { ProjectionTier, StandardViewOrientation } from "@/types/cad";
import type { ToolId } from "@/types/tools";

export interface ToolbarProps {
  isBusy: boolean;
  onOpenModel: () => void;
  onOpenEdraw: () => void;
  onSaveEdraw: () => void;
  onExportVector: (format: ExportFormat) => void;
  onChangeOrientation: (orientation: StandardViewOrientation) => void;
  onChangeTier: (tier: ProjectionTier) => void;
  onApplyZCut: (enabled: boolean, zMinMm: number, zMaxMm: number) => void;
  onCancelProjection: () => void;
  onOpenDerivedViewDialog: () => void;
  onSelectView: (viewId: number) => void;
}

const TOOL_BUTTONS: Array<{ group: string; items: Array<{ id: ToolId; label: string; title?: string }> }> = [
  {
    group: "Nav",
    items: [
      { id: "select", label: "Select", title: "V" },
      { id: "pan", label: "Pan", title: "H" },
      { id: "measure", label: "Measure", title: "M" },
    ],
  },
  {
    group: "Sketch",
    items: [
      { id: "sketch_line", label: "Line", title: "L" },
      { id: "sketch_polyline", label: "Poly", title: "P" },
      { id: "sketch_rect", label: "Rect", title: "R" },
      { id: "sketch_circle", label: "Circle", title: "C" },
      { id: "sketch_hatch", label: "Hatch", title: "K" },
    ],
  },
  {
    group: "Dim",
    items: [
      { id: "dimension_linear", label: "Lin", title: "D" },
      { id: "dimension_baseline", label: "Base", title: "Shift+D" },
      { id: "dimension_ordinate", label: "Ord", title: "O" },
      { id: "dimension_angular", label: "Ang", title: "A" },
      { id: "dimension_radial", label: "Rad", title: "Shift+R" },
      { id: "dimension_diameter", label: "Dia", title: "Shift+O" },
    ],
  },
  {
    group: "Views",
    items: [
      { id: "balloon", label: "Balloon", title: "B" },
      { id: "section_view", label: "Section", title: "X" },
      { id: "detail_view", label: "Detail", title: "T" },
      { id: "break_view", label: "Break", title: "J" },
    ],
  },
];

export function Toolbar({
  isBusy,
  onOpenModel,
  onOpenEdraw,
  onSaveEdraw,
  onExportVector,
  onChangeOrientation,
  onChangeTier,
  onApplyZCut,
  onCancelProjection,
  onOpenDerivedViewDialog,
  onSelectView,
}: ToolbarProps) {
  const activeTool = useViewportStore((s) => s.activeTool);
  const snapEnabled = useViewportStore((s) => s.snapEnabled);
  const measured = useViewportStore((s) => s.measuredDistanceMm);
  const activeProjectionJobId = useViewportStore((s) => s.activeProjectionJobId);
  const setActiveTool = useViewportStore((s) => s.setActiveTool);
  const toggleSnap = useViewportStore((s) => s.toggleSnap);

  const undo = useDocumentStore((s) => s.undo);
  const redo = useDocumentStore((s) => s.redo);
  const undoCount = useDocumentStore((s) => s.undoStack.length);
  const redoCount = useDocumentStore((s) => s.redoStack.length);
  const views = useDocumentStore((s) => s.doc.views);
  const activeViewId = useDocumentStore((s) => s.doc.activeViewId);
  const activeView = views.find((v) => v.id === activeViewId) ?? views[0];

  const [zMinDraft, setZMinDraft] = useState(String(activeView?.zCut.zMinMm ?? 1000));
  const [zMaxDraft, setZMaxDraft] = useState(String(activeView?.zCut.zMaxMm ?? 2500));

  useEffect(() => {
    if (!activeView) return;
    setZMinDraft(String(activeView.zCut.zMinMm));
    setZMaxDraft(String(activeView.zCut.zMaxMm));
  }, [activeView?.id, activeView?.zCut.zMinMm, activeView?.zCut.zMaxMm]);

  const handleFitView = () => {
    const snap = geometryStore.getSnapshot();
    const canvas = document.querySelector<HTMLCanvasElement>(".cad-canvas");
    if (!canvas) return;
    const vp = useViewportStore.getState();
    if (vp.workspaceMode === "sheet") {
      const doc = useDocumentStore.getState().doc;
      const sheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
      if (sheet) vp.fitBounds([0, 0, sheet.widthMm, sheet.heightMm], canvas.clientWidth, canvas.clientHeight);
    } else if (snap.segmentCount > 0) {
      vp.fitBounds(snap.bbox2d, canvas.clientWidth, canvas.clientHeight);
    }
  };

  const commitZBounds = (enabledOverride?: boolean) => {
    if (!activeView) return;
    const zMin = Number(zMinDraft);
    const zMax = Number(zMaxDraft);
    const safeMin = Number.isFinite(zMin) ? zMin : activeView.zCut.zMinMm;
    const safeMax = Number.isFinite(zMax) ? zMax : activeView.zCut.zMaxMm;
    const nextEnabled = enabledOverride !== undefined ? enabledOverride : activeView.zCut.enabled;
    onApplyZCut(nextEnabled, Math.min(safeMin, safeMax), Math.max(safeMin, safeMax));
  };

  return (
    <header className="toolbar">
      <div className="toolbar-row">
        <div className="toolbar-group">
          <span className="brand-badge">DrawTool</span>
          <button className="btn primary" disabled={isBusy} onClick={onOpenModel}>
            {isBusy ? "Working…" : isTauriRuntime() ? "Open 3D…" : "Reload Demo"}
          </button>
          <button className="btn" disabled={isBusy} onClick={onOpenEdraw}>
            Open .edraw
          </button>
          <button className="btn" disabled={isBusy} onClick={onSaveEdraw}>
            Save .edraw
          </button>
          <span className="toolbar-sep" />
          <button className="btn" disabled={isBusy} onClick={() => onExportVector("dxf")}>
            DXF
          </button>
          <button className="btn" disabled={isBusy} onClick={() => onExportVector("svg")}>
            SVG
          </button>
          <button className="btn" disabled={isBusy} onClick={() => onExportVector("pdf")}>
            PDF
          </button>
        </div>

        {activeView && (
          <div className="toolbar-group">
            {views.length > 1 && (
              <select
                className="mini-select"
                value={activeView.id}
                onChange={(e) => onSelectView(Number(e.target.value))}
                title="Active View"
              >
                {views.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            )}
            <select
              className="mini-select"
              value={activeView.orientation ?? "top"}
              disabled={isBusy}
              onChange={(e) => onChangeOrientation(e.target.value as StandardViewOrientation)}
              title="Standard View Orientation"
            >
              {(Object.keys(STANDARD_VIEW_PRESETS) as StandardPresetKey[]).map((key) => (
                <option key={key} value={key}>
                  {STANDARD_VIEW_PRESETS[key].label}
                </option>
              ))}
              {activeView.orientation === "custom" && <option value="custom">Custom</option>}
            </select>
            <select
              className="mini-select"
              value={activeView.projectionTier}
              disabled={isBusy}
              onChange={(e) => onChangeTier(e.target.value as ProjectionTier)}
              title="Projection Engine Tier"
            >
              <option value="FastPreview">Fast Preview</option>
              <option value="HlrPoly">Poly HLR</option>
              <option value="HlrExact">Exact HLR</option>
            </select>
            {activeProjectionJobId !== null && (
              <button className="btn danger" onClick={onCancelProjection}>
                Cancel
              </button>
            )}
            <label className="zcut-toggle">
              <input
                type="checkbox"
                disabled={isBusy}
                checked={activeView.zCut.enabled}
                onChange={(e) => commitZBounds(e.target.checked)}
              />
              <span>Z-Cut</span>
            </label>
            <input
              type="number"
              className="mini-input"
              value={zMinDraft}
              onChange={(e) => setZMinDraft(e.target.value)}
              onBlur={() => commitZBounds()}
              onKeyDown={(e) => e.key === "Enter" && commitZBounds()}
              title="Z min (mm)"
            />
            <span className="toolbar-dash">..</span>
            <input
              type="number"
              className="mini-input"
              value={zMaxDraft}
              onChange={(e) => setZMaxDraft(e.target.value)}
              onBlur={() => commitZBounds()}
              onKeyDown={(e) => e.key === "Enter" && commitZBounds()}
              title="Z max (mm)"
            />
            <button className="btn" onClick={handleFitView}>
              Fit
            </button>
          </div>
        )}
      </div>

      <div className="toolbar-row secondary">
        {TOOL_BUTTONS.map((grp) => (
          <div key={grp.group} className="toolbar-group">
            <span className="group-label">{grp.group}</span>
            {grp.items.map((item) => (
              <button
                key={item.id}
                className={`btn btn-compact ${activeTool === item.id ? "active" : ""}`}
                title={item.title}
                onClick={() => setActiveTool(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
        ))}
        <button className="btn btn-compact" onClick={onOpenDerivedViewDialog}>
          Derived View…
        </button>

        <div className="toolbar-group push-right">
          <button
            className={`btn btn-compact ${snapEnabled ? "active" : ""}`}
            onClick={toggleSnap}
          >
            OSNAP {snapEnabled ? "ON" : "OFF"}
          </button>
          <button className="btn btn-compact" disabled={undoCount === 0} onClick={undo}>
            Undo ({undoCount})
          </button>
          <button className="btn btn-compact" disabled={redoCount === 0} onClick={redo}>
            Redo ({redoCount})
          </button>
          {measured !== null && (
            <div className="measure-pill">Dist: {measured.toFixed(2)} mm</div>
          )}
        </div>
      </div>
    </header>
  );
}
