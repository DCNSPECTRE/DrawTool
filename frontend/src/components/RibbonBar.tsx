import { useEffect, useState } from "react";
import { isTauriRuntime, type ExportFormat } from "@/bridge/tauriBridge";
import {
  IconAngle,
  IconArc,
  IconBalloon,
  IconBreak,
  IconCircle,
  IconCube,
  IconDatum,
  IconDetail,
  IconDim,
  IconExport,
  IconFit,
  IconGdt,
  IconHatch,
  IconImport,
  IconLine,
  IconMeasure,
  IconMirror,
  IconMove,
  IconOffset,
  IconOpen,
  IconPanelLeft,
  IconPanelRight,
  IconPolyline,
  IconRect,
  IconRedo,
  IconSave,
  IconSection,
  IconSheet,
  IconSurface,
  IconTable,
  IconTheme,
  IconUndo,
  IconWeld,
} from "@/components/CadIcons";
import { buildBomTable, buildBomWithNodeIndex } from "@/engine/bomGenerator";
import { geometryStore } from "@/engine/geometryStore";
import { STANDARD_VIEW_PRESETS, type StandardPresetKey } from "@/engine/viewPresets";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore, type RibbonTab } from "@/store/viewportStore";
import {
  PAPER_DIMENSIONS_MM,
  type PaperStandard,
  type ProjectionTier,
  type StandardViewOrientation,
} from "@/types/cad";

export interface RibbonBarProps {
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
  onOpenTitleBlockDesigner: (initialTab?: "design" | "import" | "page") => void;
  onSelectView: (viewId: number) => void;
}

const TABS: Array<{ id: RibbonTab; label: string }> = [
  { id: "create", label: "CREATE" },
  { id: "sketch", label: "SKETCH & MODIFY" },
  { id: "annotate", label: "ANNOTATE" },
  { id: "tables", label: "TABLES & BOM" },
  { id: "sheet", label: "SHEET & TITLE BLOCK" },
  { id: "export", label: "EXPORT" },
];

const QUICK_PAPERS: PaperStandard[] = [
  "ISO_A4",
  "ISO_A3",
  "ISO_A2",
  "ISO_A1",
  "ISO_A0",
  "ANSI_B",
  "ANSI_D",
  "ARCH_D",
  "CUSTOM_ROLL",
];

export function RibbonBar({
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
  onOpenTitleBlockDesigner,
  onSelectView,
}: RibbonBarProps) {
  const ribbonTab = useViewportStore((s) => s.ribbonTab);
  const setRibbonTab = useViewportStore((s) => s.setRibbonTab);
  const activeTool = useViewportStore((s) => s.activeTool);
  const setActiveTool = useViewportStore((s) => s.setActiveTool);
  const workspaceMode = useViewportStore((s) => s.workspaceMode);
  const setWorkspaceMode = useViewportStore((s) => s.setWorkspaceMode);
  const uiTheme = useViewportStore((s) => s.uiTheme);
  const toggleUiTheme = useViewportStore((s) => s.toggleUiTheme);
  const leftBrowserOpen = useViewportStore((s) => s.leftBrowserOpen);
  const rightInspectorOpen = useViewportStore((s) => s.rightInspectorOpen);
  const toggleLeftBrowser = useViewportStore((s) => s.toggleLeftBrowser);
  const toggleRightInspector = useViewportStore((s) => s.toggleRightInspector);
  const activeProjectionJobId = useViewportStore((s) => s.activeProjectionJobId);
  const setStatus = useViewportStore((s) => s.setStatusMessage);

  const doc = useDocumentStore((s) => s.doc);
  const undo = useDocumentStore((s) => s.undo);
  const redo = useDocumentStore((s) => s.redo);
  const undoCount = useDocumentStore((s) => s.undoStack.length);
  const redoCount = useDocumentStore((s) => s.redoStack.length);
  const addSheet = useDocumentStore((s) => s.addSheet);
  const updateSheet = useDocumentStore((s) => s.updateSheet);
  const updateTitleBlock = useDocumentStore((s) => s.updateTitleBlock);
  const upsertBomTable = useDocumentStore((s) => s.upsertBomTable);
  const upsertRevisionTable = useDocumentStore((s) => s.upsertRevisionTable);
  const upsertHoleTable = useDocumentStore((s) => s.upsertHoleTable);

  const activeView = doc.views.find((v) => v.id === doc.activeViewId) ?? doc.views[0];
  const activeSheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];

  const [zMinDraft, setZMinDraft] = useState(String(activeView?.zCut.zMinMm ?? 1000));
  const [zMaxDraft, setZMaxDraft] = useState(String(activeView?.zCut.zMaxMm ?? 2500));

  useEffect(() => {
    if (!activeView) return;
    setZMinDraft(String(activeView.zCut.zMinMm));
    setZMaxDraft(String(activeView.zCut.zMaxMm));
  }, [activeView?.id, activeView?.zCut.zMinMm, activeView?.zCut.zMaxMm]);

  const commitZBounds = (enabledOverride?: boolean) => {
    if (!activeView) return;
    const zMin = Number(zMinDraft);
    const zMax = Number(zMaxDraft);
    const safeMin = Number.isFinite(zMin) ? zMin : activeView.zCut.zMinMm;
    const safeMax = Number.isFinite(zMax) ? zMax : activeView.zCut.zMaxMm;
    onApplyZCut(enabledOverride ?? activeView.zCut.enabled, Math.min(safeMin, safeMax), Math.max(safeMin, safeMax));
  };

  const handleFit = () => {
    const canvas = document.querySelector<HTMLCanvasElement>(".cad-canvas");
    if (!canvas) return;
    const vp = useViewportStore.getState();
    if (vp.workspaceMode === "sheet" && activeSheet) {
      vp.fitBounds([0, 0, activeSheet.widthMm, activeSheet.heightMm], canvas.clientWidth, canvas.clientHeight);
    } else {
      const snap = geometryStore.getSnapshot();
      if (snap.segmentCount > 0) vp.fitBounds(snap.bbox2d, canvas.clientWidth, canvas.clientHeight);
    }
  };

  const handlePlaceBom = () => {
    if (!activeSheet) return;
    const bom = buildBomWithNodeIndex(doc.xcafNodes, doc.bomOverrides);
    const x = Math.max(24, activeSheet.widthMm - 180 - 16);
    const y = Math.max(70, activeSheet.heightMm - 20 - (bom.rows.length + 1) * 6.5);
    upsertBomTable(buildBomTable(activeSheet.id, { x, y }, bom.rows));
    setWorkspaceMode("sheet");
    setStatus(`Placed BOM table (${bom.rows.length} rows) on ${activeSheet.number}`);
  };

  const handlePlaceRevisionTable = () => {
    if (!activeSheet) return;
    const existing = (doc.revisionTables ?? []).find((r) => r.sheetId === activeSheet.id);
    const rows = existing?.rows ?? [
      { rev: doc.revision || "A", date: doc.documentDateIso, author: doc.author || "DrawTool", description: "Initial Release" },
    ];
    upsertRevisionTable({
      id: existing?.id ?? `rev-${activeSheet.id}`,
      sheetId: activeSheet.id,
      originMm: existing?.originMm ?? { x: (activeSheet.titleBlock.marginLeftMm ?? 20) + 6, y: activeSheet.heightMm - 26 - (rows.length + 1) * 6.5 },
      rows,
    });
    setWorkspaceMode("sheet");
    setStatus(`Placed Revision Table on ${activeSheet.number}`);
  };

  const handlePlaceHoleTable = () => {
    if (!activeSheet || !activeView) return;
    const circles = doc.sketchEntities.filter((s) => s.kind === "circle");
    const rows = circles.length > 0
      ? circles.map((c, idx) => ({
          tag: `H${idx + 1}`,
          xMm: c.kind === "circle" ? c.center.x : 0,
          yMm: c.kind === "circle" ? c.center.y : 0,
          diameterMm: c.kind === "circle" ? c.radiusMm * 2 : 0,
          depthMm: null,
          threadSpec: "THRU",
        }))
      : [{ tag: "H1", xMm: 0, yMm: 0, diameterMm: 24, depthMm: null, threadSpec: "M24" }];
    upsertHoleTable({
      id: `hole-${activeView.id}`,
      viewId: activeView.id,
      originMm: { x: (activeSheet.titleBlock.marginLeftMm ?? 20) + 6, y: 80 },
      rows,
    });
    setWorkspaceMode("sheet");
    setStatus(`Placed Hole Table (${rows.length} entries)`);
  };

  const toolBtn = (id: typeof activeTool, label: string, icon: React.ReactNode, title?: string) => (
    <button
      type="button"
      className={`rib-btn ${activeTool === id ? "active" : ""}`}
      title={title ?? label}
      onClick={() => setActiveTool(id)}
    >
      <span className="rib-icon">{icon}</span>
      <span className="rib-label">{label}</span>
    </button>
  );

  return (
    <header className="fusion-header">
      {/* Quick Access Bar */}
      <div className="qab">
        <div className="qab-left">
          <div className="app-brand">
            <span className="app-logo-mark">DT</span>
            <span className="app-logo-text">DrawTool</span>
          </div>
          <div className="qab-divider" />
          <button className="qab-btn" title="Open 3D CAD Model (STEP/IGES/glTF/IFC)" disabled={isBusy} onClick={onOpenModel}>
            <IconOpen size={15} />
            <span>{isTauriRuntime() ? "Open" : "Demo"}</span>
          </button>
          <button className="qab-btn" title="Open .edraw project" disabled={isBusy} onClick={onOpenEdraw}>
            <span>.edraw</span>
          </button>
          <button className="qab-btn" title="Save Project (Ctrl/Cmd+S)" disabled={isBusy} onClick={onSaveEdraw}>
            <IconSave size={15} />
          </button>
          <div className="qab-divider" />
          <button className="qab-btn" title="Undo (Ctrl/Cmd+Z)" disabled={undoCount === 0} onClick={undo}>
            <IconUndo size={15} />
          </button>
          <button className="qab-btn" title="Redo (Ctrl/Cmd+Shift+Z)" disabled={redoCount === 0} onClick={redo}>
            <IconRedo size={15} />
          </button>
          <div className="qab-divider" />
          <button className="qab-btn primary" title="Export PDF" disabled={isBusy} onClick={() => onExportVector("pdf")}>
            <IconExport size={14} />
            <span>Export PDF</span>
          </button>
        </div>

        <div className="qab-center">
          <span className="doc-title-badge" title={doc.edrawProjectPath ?? doc.projectName}>
            {doc.projectName} — {activeSheet?.number ?? "S-101"}
          </span>
        </div>

        <div className="qab-right">
          <div className="workspace-segmented">
            <button
              className={workspaceMode === "sheet" ? "active" : ""}
              onClick={() => setWorkspaceMode("sheet")}
              title="Drafting Sheet (Outlined Page)"
            >
              Sheet
            </button>
            <button
              className={workspaceMode === "model" ? "active" : ""}
              onClick={() => setWorkspaceMode("model")}
              title="Unbounded Model Space"
            >
              Model
            </button>
          </div>
          <button className="qab-btn" onClick={toggleUiTheme} title={`Switch to ${uiTheme === "light" ? "Dark" : "Light"} Theme`}>
            <IconTheme size={15} />
          </button>
          <button className={`qab-btn ${leftBrowserOpen ? "active" : ""}`} onClick={toggleLeftBrowser} title="Toggle Browser Panel">
            <IconPanelLeft size={15} />
          </button>
          <button className={`qab-btn ${rightInspectorOpen ? "active" : ""}`} onClick={toggleRightInspector} title="Toggle Properties Inspector">
            <IconPanelRight size={15} />
          </button>
        </div>
      </div>

      {/* Ribbon Tab Strip */}
      <nav className="ribbon-tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={ribbonTab === t.id}
            className={`ribbon-tab ${ribbonTab === t.id ? "active" : ""}`}
            onClick={() => setRibbonTab(t.id)}
          >
            {t.label}
          </button>
        ))}
        {activeProjectionJobId !== null && (
          <button className="ribbon-cancel-btn" onClick={onCancelProjection}>
            Cancel Projection
          </button>
        )}
      </nav>

      {/* Ribbon Command Surface */}
      <div className="ribbon-body">
        {ribbonTab === "create" && (
          <>
            <div className="rib-panel">
              <div className="rib-controls">
                <button className="rib-btn accent" disabled={isBusy} onClick={onOpenModel}>
                  <span className="rib-icon"><IconCube /></span>
                  <span className="rib-label">{isTauriRuntime() ? "Base Model" : "Reload Demo"}</span>
                </button>
                <button className="rib-btn" onClick={() => setActiveTool("section_view")}>
                  <span className="rib-icon"><IconSection /></span>
                  <span className="rib-label">Section</span>
                </button>
                <button className="rib-btn" onClick={() => setActiveTool("detail_view")}>
                  <span className="rib-icon"><IconDetail /></span>
                  <span className="rib-label">Detail</span>
                </button>
                <button className="rib-btn" onClick={() => setActiveTool("break_view")}>
                  <span className="rib-icon"><IconBreak /></span>
                  <span className="rib-label">Break</span>
                </button>
                <button className="rib-btn" onClick={onOpenDerivedViewDialog}>
                  <span className="rib-icon"><IconSheet /></span>
                  <span className="rib-label">Derived…</span>
                </button>
              </div>
              <div className="rib-panel-title">Drawing Views</div>
            </div>

            {activeView && (
              <div className="rib-panel">
                <div className="rib-stack">
                  <div className="rib-inline-row">
                    <span>View</span>
                    <select className="cad-select" value={activeView.id} onChange={(e) => onSelectView(Number(e.target.value))}>
                      {doc.views.map((v) => (
                        <option key={v.id} value={v.id}>{v.name}</option>
                      ))}
                    </select>
                    <span>Orient</span>
                    <select
                      className="cad-select"
                      disabled={isBusy}
                      value={activeView.orientation ?? "top"}
                      onChange={(e) => onChangeOrientation(e.target.value as StandardViewOrientation)}
                    >
                      {(Object.keys(STANDARD_VIEW_PRESETS) as StandardPresetKey[]).map((key) => (
                        <option key={key} value={key}>{STANDARD_VIEW_PRESETS[key].label}</option>
                      ))}
                      {activeView.orientation === "custom" && <option value="custom">Custom</option>}
                    </select>
                  </div>
                  <div className="rib-inline-row">
                    <span>Tier</span>
                    <select
                      className="cad-select"
                      disabled={isBusy}
                      value={activeView.projectionTier}
                      onChange={(e) => onChangeTier(e.target.value as ProjectionTier)}
                    >
                      <option value="FastPreview">Fast Preview</option>
                      <option value="HlrPoly">Poly HLR</option>
                      <option value="HlrExact">Exact HLR</option>
                    </select>
                    <label className="rib-check">
                      <input
                        type="checkbox"
                        disabled={isBusy}
                        checked={activeView.zCut.enabled}
                        onChange={(e) => commitZBounds(e.target.checked)}
                      />
                      Z-Cut
                    </label>
                    <input
                      type="number"
                      className="cad-num"
                      value={zMinDraft}
                      onChange={(e) => setZMinDraft(e.target.value)}
                      onBlur={() => commitZBounds()}
                      onKeyDown={(e) => e.key === "Enter" && commitZBounds()}
                      title="Z Min (mm)"
                    />
                    <span>–</span>
                    <input
                      type="number"
                      className="cad-num"
                      value={zMaxDraft}
                      onChange={(e) => setZMaxDraft(e.target.value)}
                      onBlur={() => commitZBounds()}
                      onKeyDown={(e) => e.key === "Enter" && commitZBounds()}
                      title="Z Max (mm)"
                    />
                  </div>
                </div>
                <div className="rib-panel-title">Projection & Z-Cut</div>
              </div>
            )}

            <div className="rib-panel">
              <div className="rib-controls">
                <button className="rib-btn" onClick={handleFit}>
                  <span className="rib-icon"><IconFit /></span>
                  <span className="rib-label">Fit View</span>
                </button>
                {toolBtn("measure", "Measure", <IconMeasure />, "Measure Distance (M)")}
              </div>
              <div className="rib-panel-title">Inspect</div>
            </div>
          </>
        )}

        {ribbonTab === "sketch" && (
          <>
            <div className="rib-panel">
              <div className="rib-controls">
                {toolBtn("sketch_line", "Line", <IconLine />, "Line (L)")}
                {toolBtn("sketch_polyline", "Polyline", <IconPolyline />, "Polyline (P)")}
                {toolBtn("sketch_rect", "Rectangle", <IconRect />, "Rectangle (R)")}
                {toolBtn("sketch_circle", "Circle", <IconCircle />, "Circle (C)")}
                {toolBtn("sketch_arc", "Arc", <IconArc />, "3-Point Arc (U)")}
                {toolBtn("sketch_hatch", "Hatch", <IconHatch />, "Hatch Region (K)")}
              </div>
              <div className="rib-panel-title">2D Geometry</div>
            </div>
            <div className="rib-panel">
              <div className="rib-controls">
                {toolBtn("modify_move", "Move", <IconMove />, "Move Selected Sketch (Shift+M)")}
                {toolBtn("modify_offset", "Offset", <IconOffset />, "Offset Selected Sketch (Shift+F)")}
                {toolBtn("modify_mirror", "Mirror", <IconMirror />, "Mirror Selected Sketch (Shift+I)")}
              </div>
              <div className="rib-panel-title">Modify Sketch</div>
            </div>
          </>
        )}

        {ribbonTab === "annotate" && (
          <>
            <div className="rib-panel">
              <div className="rib-controls">
                {toolBtn("dimension_linear", "Linear", <IconDim />, "Linear Dimension (D)")}
                {toolBtn("dimension_baseline", "Baseline", <IconDim />, "Baseline Dimension (Shift+D)")}
                {toolBtn("dimension_ordinate", "Ordinate", <IconDim />, "Ordinate Dimension (O)")}
                {toolBtn("dimension_angular", "Angular", <IconAngle />, "Angular Dimension (A)")}
                {toolBtn("dimension_radial", "Radial", <IconCircle />, "Radial Dimension (Shift+R)")}
                {toolBtn("dimension_diameter", "Diameter", <IconCircle />, "Diameter Dimension (Shift+O)")}
              </div>
              <div className="rib-panel-title">Dimensions</div>
            </div>
            <div className="rib-panel">
              <div className="rib-controls">
                {toolBtn("gdt_fcf", "GD&T", <IconGdt />, "Feature Control Frame (G)")}
                {toolBtn("datum_tag", "Datum", <IconDatum />, "Datum Identifier (Shift+A)")}
                {toolBtn("surface_finish", "Surface", <IconSurface />, "Surface Finish (F)")}
                {toolBtn("weld_symbol", "Weld", <IconWeld />, "Weld Symbol (W)")}
              </div>
              <div className="rib-panel-title">GD&T & Symbols</div>
            </div>
          </>
        )}

        {ribbonTab === "tables" && (
          <>
            <div className="rib-panel">
              <div className="rib-controls">
                <button className="rib-btn" onClick={handlePlaceBom}>
                  <span className="rib-icon"><IconTable /></span>
                  <span className="rib-label">Parts List / BOM</span>
                </button>
                {toolBtn("balloon", "Balloon", <IconBalloon />, "Balloon Callout (B)")}
              </div>
              <div className="rib-panel-title">Bill of Materials</div>
            </div>
            <div className="rib-panel">
              <div className="rib-controls">
                <button className="rib-btn" onClick={handlePlaceRevisionTable}>
                  <span className="rib-icon"><IconTable /></span>
                  <span className="rib-label">Revision Table</span>
                </button>
                <button className="rib-btn" onClick={handlePlaceHoleTable}>
                  <span className="rib-icon"><IconTable /></span>
                  <span className="rib-label">Hole Table</span>
                </button>
              </div>
              <div className="rib-panel-title">Engineering Tables</div>
            </div>
          </>
        )}

        {ribbonTab === "sheet" && activeSheet && (
          <>
            <div className="rib-panel">
              <div className="rib-controls">
                <button className="rib-btn accent" onClick={() => onOpenTitleBlockDesigner("design")}>
                  <span className="rib-icon"><IconSheet /></span>
                  <span className="rib-label">Title Block Designer</span>
                </button>
                <button className="rib-btn" onClick={() => onOpenTitleBlockDesigner("import")}>
                  <span className="rib-icon"><IconImport /></span>
                  <span className="rib-label">Import DXF/SVG</span>
                </button>
                <button className="rib-btn" onClick={() => onOpenTitleBlockDesigner("page")}>
                  <span className="rib-icon"><IconRect /></span>
                  <span className="rib-label">Margins & Outline</span>
                </button>
              </div>
              <div className="rib-panel-title">Title Blocks</div>
            </div>
            <div className="rib-panel">
              <div className="rib-stack">
                <div className="rib-inline-row">
                  <span>Paper</span>
                  <select
                    className="cad-select"
                    value={activeSheet.paperStandard}
                    onChange={(e) => {
                      const std = e.target.value as PaperStandard;
                      const dims = PAPER_DIMENSIONS_MM[std];
                      updateSheet(activeSheet.id, { paperStandard: std, widthMm: dims.widthMm, heightMm: dims.heightMm });
                    }}
                  >
                    {QUICK_PAPERS.map((p) => (
                      <option key={p} value={p}>{p}</option>
                    ))}
                  </select>
                  <button
                    className="btn-mini"
                    onClick={() => addSheet(`Sheet ${doc.sheets.length + 1}`, activeSheet.paperStandard)}
                  >
                    + New Sheet
                  </button>
                </div>
                <div className="rib-inline-row">
                  <label className="rib-check">
                    <input
                      type="checkbox"
                      checked={activeSheet.titleBlock.borderZoneGrid}
                      onChange={(e) => updateTitleBlock(activeSheet.id, { borderZoneGrid: e.target.checked })}
                    />
                    Zone Grid
                  </label>
                  <label className="rib-check">
                    <input
                      type="checkbox"
                      checked={!!activeSheet.titleBlock.showCenterMarks}
                      onChange={(e) => updateTitleBlock(activeSheet.id, { showCenterMarks: e.target.checked })}
                    />
                    Center Marks
                  </label>
                  <label className="rib-check">
                    <input
                      type="checkbox"
                      checked={!!activeSheet.titleBlock.showCropMarks}
                      onChange={(e) => updateTitleBlock(activeSheet.id, { showCropMarks: e.target.checked })}
                    />
                    Crop Marks
                  </label>
                </div>
              </div>
              <div className="rib-panel-title">Page Setup</div>
            </div>
          </>
        )}

        {ribbonTab === "export" && (
          <>
            <div className="rib-panel">
              <div className="rib-controls">
                <button className="rib-btn accent" disabled={isBusy} onClick={() => onExportVector("pdf")}>
                  <span className="rib-icon"><IconExport /></span>
                  <span className="rib-label">Export PDF</span>
                </button>
                <button className="rib-btn" disabled={isBusy} onClick={() => onExportVector("dxf")}>
                  <span className="rib-icon"><IconExport /></span>
                  <span className="rib-label">Export DXF</span>
                </button>
                <button className="rib-btn" disabled={isBusy} onClick={() => onExportVector("svg")}>
                  <span className="rib-icon"><IconExport /></span>
                  <span className="rib-label">Export SVG</span>
                </button>
              </div>
              <div className="rib-panel-title">Zero-GPL Vector Output</div>
            </div>
            <div className="rib-panel">
              <div className="rib-controls">
                <button className="rib-btn" disabled={isBusy} onClick={onSaveEdraw}>
                  <span className="rib-icon"><IconSave /></span>
                  <span className="rib-label">Save .edraw</span>
                </button>
                <button className="rib-btn" disabled={isBusy} onClick={onOpenEdraw}>
                  <span className="rib-icon"><IconOpen /></span>
                  <span className="rib-label">Open .edraw</span>
                </button>
              </div>
              <div className="rib-panel-title">Project Archive</div>
            </div>
          </>
        )}
      </div>
    </header>
  );
}
