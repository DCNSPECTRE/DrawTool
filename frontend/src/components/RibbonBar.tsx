import { useEffect, useState } from "react";
import { isTauriRuntime, type ExportFormat } from "@/bridge/tauriBridge";
import {
  BrandLogo,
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
import { alignBalloonsMagnetically, generateAutoBalloons } from "@/engine/balloonLayout";
import { buildBomTable, buildBomWithNodeIndex } from "@/engine/bomGenerator";
import { geometryStore } from "@/engine/geometryStore";
import { resizeViewRectKeepingCenter } from "@/engine/sheetLayout";
import {
  createIndustrialA1DrawingTemplate,
  createInventorIsoTitleBlock,
} from "@/engine/titleBlockEngine";
import {
  CAD_SCALE_PRESETS,
  formatScaleRatio,
  parseScaleInput,
  STANDARD_VIEW_PRESETS,
  VIEW_DISPLAY_STYLES,
  type StandardPresetKey,
} from "@/engine/viewPresets";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore, type RibbonTab } from "@/store/viewportStore";
import {
  PAPER_DIMENSIONS_MM,
  type DisplayUnits,
  type PaperStandard,
  type PdfExportQuality,
  type ProjectionAngleStandard,
  type ProjectionTier,
  type StandardViewOrientation,
  type ViewDisplayStyle,
} from "@/types/cad";

export interface RibbonBarProps {
  isBusy: boolean;
  onOpenModel: () => void;
  onOpenEdraw: () => void;
  onSaveEdraw: () => void;
  onExportVector: (format: ExportFormat) => void;
  onOpenExportDialog?: (format?: ExportFormat) => void;
  pdfQuality?: PdfExportQuality;
  onChangePdfQuality?: (quality: PdfExportQuality) => void;
  onChangeOrientation: (orientation: StandardViewOrientation) => void;
  onChangeTier: (tier: ProjectionTier) => void;
  onApplyZCut: (enabled: boolean, zMinMm: number, zMaxMm: number) => void;
  onCancelProjection: () => void;
  onOpenDerivedViewDialog: () => void;
  onCreateThreeViewLayout: () => void;
  onOpenTitleBlockDesigner: (initialTab?: "design" | "columns" | "import" | "page") => void;
  onSelectView: (viewId: number) => void;
  onOpenBaseViewDialog?: () => void;
  onEditView?: (viewId: number) => void;
  onPasteExcelTable?: () => void;
  onOpenTextStyles?: () => void;
  onOpenStartScreen?: () => void;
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
  onOpenExportDialog,
  pdfQuality = "standard",
  onChangePdfQuality,
  onChangeOrientation,
  onChangeTier,
  onApplyZCut,
  onCancelProjection,
  onOpenDerivedViewDialog,
  onCreateThreeViewLayout,
  onOpenTitleBlockDesigner,
  onSelectView,
  onOpenBaseViewDialog,
  onEditView,
  onPasteExcelTable,
  onOpenTextStyles,
  onOpenStartScreen,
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
  const setSelection = useViewportStore((s) => s.setSelection);

  const doc = useDocumentStore((s) => s.doc);
  const undo = useDocumentStore((s) => s.undo);
  const redo = useDocumentStore((s) => s.redo);
  const undoCount = useDocumentStore((s) => s.undoStack.length);
  const redoCount = useDocumentStore((s) => s.redoStack.length);
  const addSheet = useDocumentStore((s) => s.addSheet);
  const updateSheet = useDocumentStore((s) => s.updateSheet);
  const updateTitleBlock = useDocumentStore((s) => s.updateTitleBlock);
  const updateView = useDocumentStore((s) => s.updateView);
  const setViewScaleAndResize = useDocumentStore((s) => s.setViewScaleAndResize);
  const setViewAlignmentLocked = useDocumentStore((s) => s.setViewAlignmentLocked);
  const setProjectionStandard = useDocumentStore((s) => s.setProjectionStandard);
  const setDisplayUnits = useDocumentStore((s) => s.setDisplayUnits);
  const addProjectionSymbol = useDocumentStore((s) => s.addProjectionSymbol);
  const addScaleBar = useDocumentStore((s) => s.addScaleBar);
  const addCompass = useDocumentStore((s) => s.addCompass);
  const upsertCustomTable = useDocumentStore((s) => s.upsertCustomTable);
  const addBalloon = useDocumentStore((s) => s.addBalloon);
  const updateBalloon = useDocumentStore((s) => s.updateBalloon);
  const upsertBomTable = useDocumentStore((s) => s.upsertBomTable);
  const upsertRevisionTable = useDocumentStore((s) => s.upsertRevisionTable);
  const upsertHoleTable = useDocumentStore((s) => s.upsertHoleTable);
  const upsertGeneralTable = useDocumentStore((s) => s.upsertGeneralTable);

  const activeView = doc.views.find((v) => v.id === doc.activeViewId) ?? doc.views[0];
  const activeSheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const projectionStandard: ProjectionAngleStandard = doc.projectionStandard ?? "third_angle";
  const displayUnits: DisplayUnits = doc.displayUnits ?? "mm";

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

  const handleScaleSelectChange = (raw: string) => {
    if (!activeView) return;
    if (raw === "__custom__") {
      const entered = window.prompt("Enter view scale ratio (e.g. 1:50, 2:1, 1/75, or 0.02):", formatScaleRatio(activeView.scale));
      if (!entered) return;
      const parsed = parseScaleInput(entered);
      if (parsed === null) {
        setStatus(`Invalid scale "${entered}" — expected e.g. 1:50 or 0.02`);
        return;
      }
      const bbox = geometryStore.getViewSnapshot(activeView.id)?.bbox2d;
      setViewScaleAndResize(activeView.id, parsed, bbox);
      setStatus(`Scaled ${activeView.name} to ${formatScaleRatio(parsed)}`);
      return;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return;
    const bbox = geometryStore.getViewSnapshot(activeView.id)?.bbox2d;
    setViewScaleAndResize(activeView.id, parsed, bbox);
    setStatus(`Scaled ${activeView.name} to ${formatScaleRatio(parsed)}`);
  };

  const handlePlaceProjectionSymbol = (standard: ProjectionAngleStandard) => {
    if (!activeSheet) return;
    const count = (doc.projectionSymbols ?? []).filter((p) => p.sheetId === activeSheet.id).length;
    const tbW = activeSheet.titleBlock.widthMm ?? 180;
    const marginR = activeSheet.titleBlock.marginRightMm ?? 10;
    const marginB = activeSheet.titleBlock.marginBottomMm ?? 10;
    const x = Math.max(60, activeSheet.widthMm - marginR - tbW - 44 - (count % 4) * 68);
    const y = Math.max(24, marginB + 22 + Math.floor(count / 4) * 32);
    const id = `psym-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    addProjectionSymbol({
      id,
      sheetId: activeSheet.id,
      standard,
      positionMm: { x, y },
      sizeMm: 12,
      showLabel: true,
    });
    setWorkspaceMode("sheet", activeSheet.id);
    setActiveTool("select");
    setSelection({ kind: "projection_symbol", id });
    setStatus(
      `Placed movable ${standard === "third_angle" ? "3rd Angle" : "1st Angle"} symbol — drag anywhere on sheet`
    );
  };

  const handlePlaceScaleBar = () => {
    if (!activeSheet) return;
    const count = doc.scaleBars.filter((s) => s.sheetId === activeSheet.id).length;
    const id = `sb-${Date.now().toString(36)}`;
    addScaleBar({
      id,
      sheetId: activeSheet.id,
      originMm: { x: 40 + (count % 3) * 110, y: 26 + Math.floor(count / 3) * 20 },
      widthMm: 90,
      heightMm: 4.5,
      divisions: 4,
      units: displayUnits === "in" ? "ft" : displayUnits === "m" ? "m" : "mm",
      style: "alternating",
    });
    setWorkspaceMode("sheet", activeSheet.id);
    setActiveTool("select");
    setSelection({ kind: "scale_bar", id });
    setStatus("Placed Scale Bar — drag to reposition or edit in Properties");
  };

  const handlePlaceCompass = () => {
    if (!activeSheet) return;
    const count = doc.compasses.filter((c) => c.sheetId === activeSheet.id).length;
    const id = `cmp-${Date.now().toString(36)}`;
    addCompass({
      id,
      sheetId: activeSheet.id,
      originMm: {
        x: Math.max(60, activeSheet.widthMm - (activeSheet.titleBlock.widthMm ?? 180) - 42 - (count % 3) * 40),
        y: Math.max(30, (activeSheet.titleBlock.marginBottomMm ?? 10) + 26 + Math.floor(count / 3) * 38),
      },
      radiusMm: 16,
      rotationDeg: 0,
      style: "north_arrow",
      label: "N",
    });
    setWorkspaceMode("sheet", activeSheet.id);
    setActiveTool("select");
    setSelection({ kind: "compass", id });
    setStatus("Placed Compass / North Arrow — drag to reposition or rotate in Properties");
  };

  const handlePlaceCustomTable = () => {
    if (!activeSheet) return;
    const id = `tbl-${Date.now().toString(36)}`;
    upsertCustomTable({
      id,
      sheetId: activeSheet.id,
      title: "Custom Table",
      originMm: {
        x: 165,
        y: Math.max(18, (activeSheet.titleBlock.marginBottomMm ?? 10) + 8),
      },
      columns: [
        { id: "c1", header: "COL 1", widthMm: 30 },
        { id: "c2", header: "COL 2", widthMm: 40 },
        { id: "c3", header: "COL 3", widthMm: 35 },
      ],
      rows: [
        ["", "", ""],
        ["", "", ""],
      ],
      rowHeightMm: 6.5,
    });
    setWorkspaceMode("sheet", activeSheet.id);
    setActiveTool("select");
    setSelection({ kind: "custom_table", id });
    setStatus("Placed Custom Table — edit cells in the BOM → Custom Tables tab");
  };

  const handlePlaceBom = () => {
    if (!activeSheet) return;
    const bom = buildBomWithNodeIndex(doc.xcafNodes, doc.bomOverrides);
    const x = Math.max(24, activeSheet.widthMm - 180 - 16);
    const y = Math.max(70, activeSheet.heightMm - 20 - (bom.rows.length + 1) * 6.5);
    upsertBomTable(buildBomTable(activeSheet.id, { x, y }, bom.rows));
    setWorkspaceMode("sheet", activeSheet.id);
    setStatus(`Placed BOM table (${bom.rows.length} rows) on ${activeSheet.number}`);
  };

  const handleAutoBalloon = () => {
    if (!activeView) return;
    const bom = buildBomWithNodeIndex(doc.xcafNodes, doc.bomOverrides);
    const snap = geometryStore.getViewSnapshot(activeView.id) ?? geometryStore.getSnapshot();
    const bbox: [number, number, number, number] =
      snap.segmentCount > 0 ? snap.bbox2d : [0, 0, 48000, 24000];
    const generated = generateAutoBalloons(bom.rows, activeView.id, bbox, doc.balloons);
    if (generated.length === 0) {
      setStatus("All BOM items already have balloons on this view");
      return;
    }
    for (const b of generated) addBalloon(b);
    setStatus(`Auto-placed ${generated.length} BOM balloon(s) on ${activeView.name}`);
  };

  const handleAlignBalloons = () => {
    if (!activeView) return;
    const viewBalloons = doc.balloons.filter((b) => b.viewId === activeView.id);
    if (viewBalloons.length < 2) {
      setStatus("Need at least 2 balloons on active view to align");
      return;
    }
    const updates = alignBalloonsMagnetically(viewBalloons, "vertical");
    for (const u of updates) {
      updateBalloon(u.id, { bubbleCenterMm: u.bubbleCenterMm, magneticLineId: u.magneticLineId });
    }
    setStatus(`Magnetically aligned ${updates.length} balloon(s)`);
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
      originMm: existing?.originMm ?? {
        x: (activeSheet.titleBlock.marginLeftMm ?? 20) + 6,
        y: activeSheet.heightMm - 26 - (rows.length + 1) * 6.5,
      },
      rows,
    });
    setWorkspaceMode("sheet", activeSheet.id);
    setStatus(`Placed Revision Table on ${activeSheet.number}`);
  };

  const handlePlaceHoleTable = () => {
    if (!activeSheet || !activeView) return;
    const circles = doc.sketchEntities.filter((s) => s.kind === "circle");
    const rows =
      circles.length > 0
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
    setWorkspaceMode("sheet", activeSheet.id);
    setStatus(`Placed Hole Table (${rows.length} entries)`);
  };

  const handlePlaceGeneralTable = () => {
    if (!activeSheet) return;
    const id = `gtbl-${Date.now().toString(36)}`;
    upsertGeneralTable({
      id,
      sheetId: activeSheet.id,
      title: "General Notes",
      originMm: { x: (activeSheet.titleBlock.marginLeftMm ?? 20) + 8, y: 120 },
      headers: ["ITEM", "SPEC", "NOTES"],
      colWidthsMm: [18, 34, 82],
      rows: [
        ["1", "MATERIAL", "S355 STRUCTURAL STEEL"],
        ["2", "FINISH", "HOT-DIP GALVANIZED"],
        ["3", "TOLERANCE", "ISO 2768-mK"],
      ],
    });
    setWorkspaceMode("sheet", activeSheet.id);
    setActiveTool("select");
    setSelection({ kind: "general_table", id });
    setStatus(`Placed General Table on ${activeSheet.number} — drag to reposition`);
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

  const scalePresetMatched = activeView
    ? CAD_SCALE_PRESETS.some((p) => Math.abs(p.value - activeView.scale) < 1e-5)
    : false;

  return (
    <header className="fusion-header">
      {/* Quick Access Bar */}
      <div className="qab">
        <div className="qab-left">
          <div className="app-brand">
            <BrandLogo size={22} />
            <span className="app-logo-text">DrawTool</span>
          </div>
          {onOpenStartScreen && (
            <button
              className="qab-btn"
              title="Start Screen — New project, templates & recent files"
              onClick={onOpenStartScreen}
            >
              <span>Start</span>
            </button>
          )}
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
          {onOpenExportDialog && (
            <button
              className="qab-btn"
              title="Open Export Options (PDF quality, DXF, DWG, SVG)"
              disabled={isBusy}
              onClick={() => onOpenExportDialog("pdf")}
            >
              <span>Export…</span>
            </button>
          )}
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
              onClick={() => setWorkspaceMode("sheet", activeSheet?.id)}
              title="Drafting Sheet (Outlined Page)"
            >
              Sheet
            </button>
            <button
              className={workspaceMode === "model" ? "active" : ""}
              onClick={() => setWorkspaceMode("model", activeSheet?.id)}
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
                <button
                  type="button"
                  className="rib-btn accent"
                  onClick={() => onOpenBaseViewDialog?.()}
                  title="Place a new Base View on the active sheet"
                >
                  <span className="rib-icon"><IconCube /></span>
                  <span className="rib-label">Base View</span>
                </button>
                {toolBtn("projected_view", "Projected", <IconSheet />, "Place Projected Orthographic/Iso View (Shift+P)")}
                <button
                  type="button"
                  className="rib-btn accent"
                  disabled={isBusy}
                  onClick={onCreateThreeViewLayout}
                  title="Generate Front + Top + Side + Shaded Isometric layout using active projection standard"
                >
                  <span className="rib-icon"><IconRect /></span>
                  <span className="rib-label">3-View + Iso</span>
                </button>
                {toolBtn("auxiliary_view", "Auxiliary", <IconAngle />, "Auxiliary View from inclined edge")}
                {toolBtn("section_view", "Section", <IconSection />, "Section View (X)")}
                {toolBtn("detail_view", "Detail", <IconDetail />, "Detail View (T)")}
                {toolBtn("break_view", "Break", <IconBreak />, "Break View (J)")}
                <button
                  type="button"
                  className="rib-btn"
                  disabled={!activeView}
                  onClick={() => activeView && onEditView?.(activeView.id)}
                  title="Edit active view properties (scale, style, orientation, boundary)"
                >
                  <span className="rib-icon"><IconSheet /></span>
                  <span className="rib-label">Edit View</span>
                </button>
                <button type="button" className="rib-btn" onClick={onOpenDerivedViewDialog}>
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
                    <span>Scale</span>
                    <select
                      className="cad-select"
                      aria-label="View Scale"
                      value={
                        scalePresetMatched
                          ? String(CAD_SCALE_PRESETS.find((p) => Math.abs(p.value - activeView.scale) < 1e-5)!.value)
                          : "__current__"
                      }
                      onChange={(e) => handleScaleSelectChange(e.target.value)}
                    >
                      {!scalePresetMatched && (
                        <option value="__current__">{formatScaleRatio(activeView.scale)}</option>
                      )}
                      {CAD_SCALE_PRESETS.map((p) => (
                        <option key={p.label} value={String(p.value)}>{p.label}</option>
                      ))}
                      <option value="__custom__">Custom…</option>
                    </select>
                    <span>Style</span>
                    <select
                      className="cad-select"
                      aria-label="View Display Style"
                      value={activeView.displayStyle ?? "wireframe_color"}
                      onChange={(e) =>
                        updateView(activeView.id, { displayStyle: e.target.value as ViewDisplayStyle })
                      }
                    >
                      {VIEW_DISPLAY_STYLES.map((st) => (
                        <option key={st.id} value={st.id}>{st.label}</option>
                      ))}
                    </select>
                  </div>
                  <div className="rib-inline-row">
                    <span>Angle</span>
                    <div className="rib-mini-seg" role="group" aria-label="Projection Angle Standard">
                      <button
                        type="button"
                        className={projectionStandard === "third_angle" ? "active" : ""}
                        onClick={() => {
                          setProjectionStandard("third_angle");
                          setStatus("Projection standard: 3rd Angle (ASME/AU/US)");
                        }}
                      >
                        3rd
                      </button>
                      <button
                        type="button"
                        className={projectionStandard === "first_angle" ? "active" : ""}
                        onClick={() => {
                          setProjectionStandard("first_angle");
                          setStatus("Projection standard: 1st Angle (ISO/EU)");
                        }}
                      >
                        1st
                      </button>
                    </div>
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
                    {activeView.parentViewId !== undefined && (
                      <button
                        type="button"
                        className={`btn-mini ${activeView.alignmentLocked ? "active" : ""}`}
                        onClick={() => setViewAlignmentLocked(activeView.id, !activeView.alignmentLocked)}
                        title="Toggle projection alignment lock to parent view"
                      >
                        {activeView.alignmentLocked ? "Unlock Align" : "Lock Align"}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-mini"
                      onClick={() => {
                        const nextRot = ((activeView.rotationDeg ?? 0) + 90) % 360;
                        const snap = geometryStore.getViewSnapshot(activeView.id);
                        const patch: Partial<typeof activeView> = { rotationDeg: nextRot };
                        if (
                          activeView.viewportRectMm &&
                          activeView.kind !== "detail" &&
                          snap &&
                          snap.segmentCount > 0
                        ) {
                          patch.viewportRectMm = resizeViewRectKeepingCenter(
                            activeView.viewportRectMm,
                            snap.bbox2d,
                            activeView.scale,
                            28,
                            nextRot
                          );
                        }
                        updateView(activeView.id, patch);
                      }}
                      title="Rotate view 90° counter-clockwise"
                    >
                      ↻ 90°
                    </button>
                  </div>
                </div>
                <div className="rib-panel-title">Scale, Style & Projection</div>
              </div>
            )}

            <div className="rib-panel">
              <div className="rib-controls">
                <button type="button" className="rib-btn" onClick={handleFit}>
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
                {toolBtn("sketch_spline", "Spline", <IconPolyline />, "Smooth Spline")}
                {toolBtn("sketch_hatch", "Hatch", <IconHatch />, "Hatch Region (K)")}
              </div>
              <div className="rib-panel-title">2D Geometry</div>
            </div>
            <div className="rib-panel">
              <div className="rib-controls">
                {toolBtn("modify_move", "Move", <IconMove />, "Move Selected Sketch (Shift+M)")}
                {toolBtn("modify_rotate", "Rotate", <IconArc />, "Rotate Selected Sketch (Shift+E)")}
                {toolBtn("modify_offset", "Offset", <IconOffset />, "Offset Selected Sketch (Shift+F)")}
                {toolBtn("modify_mirror", "Mirror", <IconMirror />, "Mirror Selected Sketch (Shift+I)")}
                {toolBtn("modify_trim", "Trim", <IconBreak />, "Trim Line Segment")}
                {toolBtn("modify_fillet", "Fillet", <IconArc />, "Fillet Corner Between 2 Lines")}
                {toolBtn("modify_array", "Pattern", <IconRect />, "Linear Pattern Selected Sketch")}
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
                {toolBtn("dimension_chain", "Chain", <IconDim />, "Chain / Continuous Dimension")}
                {toolBtn("dimension_ordinate", "Ordinate", <IconDim />, "Ordinate Dimension (O)")}
                {toolBtn("dimension_angular", "Angular", <IconAngle />, "Angular Dimension (A)")}
                {toolBtn("dimension_radial", "Radial", <IconCircle />, "Radial Dimension (Shift+R)")}
                {toolBtn("dimension_diameter", "Diameter", <IconCircle />, "Diameter Dimension (Shift+O)")}
                {toolBtn("hole_callout", "Hole Callout", <IconCircle />, "Hole / Thread Callout")}
              </div>
              <div className="rib-panel-title">Dimensions</div>
            </div>
            <div className="rib-panel">
              <div className="rib-controls">
                {toolBtn("center_mark", "Center Mark", <IconCircle />, "Center Mark Crosshair")}
                {toolBtn("centerline", "Centerline", <IconLine />, "Centerline Segment")}
                {toolBtn("text_note", "Text", <IconSheet />, "Place Movable Text Note (Shift+T)")}
                {toolBtn("leader_note", "Leader", <IconBalloon />, "Leader Note with Arrow")}
                {toolBtn("revision_cloud", "Rev Cloud", <IconRect />, "Revision Cloud Box/Polygon (Outward)")}
                {toolBtn("rev_cloud_reverse", "Rev Cloud (In)", <IconRect />, "Reverse Revision Cloud (Inward, Shift+U)")}
                <button
                  type="button"
                  className="rib-btn"
                  onClick={handlePlaceScaleBar}
                  title="Place movable graphic Scale Bar on sheet"
                >
                  <span className="rib-icon"><IconDim /></span>
                  <span className="rib-label">+ Scale Bar</span>
                </button>
                <button
                  type="button"
                  className="rib-btn"
                  onClick={handlePlaceCompass}
                  title="Place movable Compass / North Arrow on sheet"
                >
                  <span className="rib-icon"><IconAngle /></span>
                  <span className="rib-label">+ Compass</span>
                </button>
                <button
                  type="button"
                  className="rib-btn accent"
                  onClick={() => onOpenTextStyles?.()}
                  title="Configure custom fonts, sizes, defaults, and text style presets"
                >
                  <span className="rib-icon"><IconSheet /></span>
                  <span className="rib-label">Text Styles…</span>
                </button>
              </div>
              <div className="rib-panel-title">Centerlines & Notes</div>
            </div>
            <div className="rib-panel">
              <div className="rib-controls">
                {toolBtn("gdt_fcf", "GD&T", <IconGdt />, "Feature Control Frame (G)")}
                {toolBtn("datum_tag", "Datum", <IconDatum />, "Datum Identifier (Shift+A)")}
                {toolBtn("surface_finish", "Surface", <IconSurface />, "Surface Finish (F)")}
                {toolBtn("weld_symbol", "Weld", <IconWeld />, "Weld Symbol (W)")}
                <button
                  type="button"
                  className="rib-btn"
                  onClick={() => handlePlaceProjectionSymbol("third_angle")}
                  title="Place movable ISO 128-30 3rd Angle Projection symbol"
                >
                  <span className="rib-icon"><IconAngle /></span>
                  <span className="rib-label">+ 3rd Angle Sym</span>
                </button>
                <button
                  type="button"
                  className="rib-btn"
                  onClick={() => handlePlaceProjectionSymbol("first_angle")}
                  title="Place movable ISO 128-30 1st Angle Projection symbol"
                >
                  <span className="rib-icon"><IconAngle /></span>
                  <span className="rib-label">+ 1st Angle Sym</span>
                </button>
              </div>
              <div className="rib-panel-title">GD&T & Symbols</div>
            </div>
          </>
        )}

        {ribbonTab === "tables" && (
          <>
            <div className="rib-panel">
              <div className="rib-controls">
                <button type="button" className="rib-btn" onClick={handlePlaceBom}>
                  <span className="rib-icon"><IconTable /></span>
                  <span className="rib-label">Parts List / BOM</span>
                </button>
                {toolBtn("balloon", "Balloon", <IconBalloon />, "Balloon Callout (B)")}
                <button type="button" className="rib-btn" onClick={handleAutoBalloon} title="Auto-place BOM balloons on active view">
                  <span className="rib-icon"><IconBalloon /></span>
                  <span className="rib-label">Auto-Balloon</span>
                </button>
                <button type="button" className="rib-btn" onClick={handleAlignBalloons} title="Align balloons magnetically">
                  <span className="rib-icon"><IconLine /></span>
                  <span className="rib-label">Align Balloons</span>
                </button>
              </div>
              <div className="rib-panel-title">Bill of Materials</div>
            </div>
            <div className="rib-panel">
              <div className="rib-controls">
                <button type="button" className="rib-btn" onClick={handlePlaceRevisionTable}>
                  <span className="rib-icon"><IconTable /></span>
                  <span className="rib-label">Revision Table</span>
                </button>
                <button type="button" className="rib-btn" onClick={handlePlaceHoleTable}>
                  <span className="rib-icon"><IconTable /></span>
                  <span className="rib-label">Hole Table</span>
                </button>
                <button type="button" className="rib-btn" onClick={handlePlaceGeneralTable}>
                  <span className="rib-icon"><IconTable /></span>
                  <span className="rib-label">General Table</span>
                </button>
                <button type="button" className="rib-btn" onClick={handlePlaceCustomTable}>
                  <span className="rib-icon"><IconTable /></span>
                  <span className="rib-label">+ Custom Table</span>
                </button>
                <button
                  type="button"
                  className="rib-btn accent"
                  onClick={() => onPasteExcelTable?.()}
                  title="Paste Excel / Google Sheets / CSV cells into a wrapped sheet table"
                >
                  <span className="rib-icon"><IconTable /></span>
                  <span className="rib-label">Paste Excel Table</span>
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
                <button
                  type="button"
                  className="rib-btn accent"
                  onClick={() => {
                    setWorkspaceMode("sheet", activeSheet.id);
                    const canvas = document.querySelector<HTMLCanvasElement>(".cad-canvas");
                    if (canvas && canvas.clientWidth > 0 && canvas.clientHeight > 0) {
                      useViewportStore
                        .getState()
                        .fitBounds(
                          [0, 0, activeSheet.widthMm, activeSheet.heightMm],
                          canvas.clientWidth,
                          canvas.clientHeight
                        );
                    }
                    useViewportStore.getState().enterTitleBlockEditMode();
                    setStatus("Editing Title Block — click any field to edit or drag the handle to move");
                  }}
                  title="Edit title block fields directly on the sheet (greys out rest of drawing)"
                >
                  <span className="rib-icon"><IconSheet /></span>
                  <span className="rib-label">Edit Title Block</span>
                </button>
                <button type="button" className="rib-btn accent" onClick={() => onOpenTitleBlockDesigner("design")} title="Open separate full-workspace Title Block Studio">
                  <span className="rib-icon"><IconSheet /></span>
                  <span className="rib-label">Title Block Studio</span>
                </button>
                <button
                  type="button"
                  className="rib-btn accent"
                  onClick={() => {
                    updateSheet(activeSheet.id, {
                      paperStandard: "ISO_A1",
                      widthMm: 841,
                      heightMm: 594,
                    });
                    updateTitleBlock(activeSheet.id, createIndustrialA1DrawingTemplate());
                    setWorkspaceMode("sheet", activeSheet.id);
                    const canvas = document.querySelector<HTMLCanvasElement>(".cad-canvas");
                    if (canvas && canvas.clientWidth > 0 && canvas.clientHeight > 0) {
                      useViewportStore
                        .getState()
                        .fitBounds([0, 0, 841, 594], canvas.clientWidth, canvas.clientHeight);
                    }
                    setStatus(
                      "Applied Industrial A1 layout (12×8 boxed grid + editable/removable right-column sections — click any section header to edit)"
                    );
                  }}
                  title="Switch sheet to ISO A1 (841×594mm) with full-width bottom strip, dual logo slots, and modular right-hand column sections"
                >
                  <span className="rib-icon"><IconSheet /></span>
                  <span className="rib-label">Industrial A1</span>
                </button>
                <button
                  type="button"
                  className="rib-btn accent"
                  onClick={() => {
                    updateSheet(activeSheet.id, {
                      paperStandard: "ISO_A1",
                      widthMm: 841,
                      heightMm: 594,
                    });
                    updateTitleBlock(activeSheet.id, createInventorIsoTitleBlock());
                    setWorkspaceMode("sheet", activeSheet.id);
                    const canvas = document.querySelector<HTMLCanvasElement>(".cad-canvas");
                    if (canvas && canvas.clientWidth > 0 && canvas.clientHeight > 0) {
                      useViewportStore
                        .getState()
                        .fitBounds([0, 0, 841, 594], canvas.clientWidth, canvas.clientHeight);
                    }
                    setStatus("Applied Inventor A1 (12×8 zone grid) title block");
                  }}
                  title="Switch sheet to ISO A1 (841×594mm) with Inventor 12×8 zone grid title block"
                >
                  <span className="rib-icon"><IconSheet /></span>
                  <span className="rib-label">Inventor A1 (12×8)</span>
                </button>
                <button type="button" className="rib-btn" onClick={() => onOpenTitleBlockDesigner("import")}>
                  <span className="rib-icon"><IconImport /></span>
                  <span className="rib-label">Import DXF/SVG</span>
                </button>
                <button type="button" className="rib-btn" onClick={() => onOpenTitleBlockDesigner("page")}>
                  <span className="rib-icon"><IconRect /></span>
                  <span className="rib-label">Margins & Outline</span>
                </button>
                <button
                  type="button"
                  className="rib-btn"
                  onClick={() => onOpenTextStyles?.()}
                  title="Configure default fonts, sizes, and presets for all text fields"
                >
                  <span className="rib-icon"><IconSheet /></span>
                  <span className="rib-label">Text Styles…</span>
                </button>
              </div>
              <div className="rib-panel-title">Title Blocks</div>
            </div>
            <div className="rib-panel">
              <div className="rib-stack">
                <div className="rib-inline-row">
                  <span>Standard</span>
                  <select
                    className="cad-select"
                    value={projectionStandard}
                    onChange={(e) => setProjectionStandard(e.target.value as ProjectionAngleStandard)}
                  >
                    <option value="third_angle">3rd Angle (ASME)</option>
                    <option value="first_angle">1st Angle (ISO)</option>
                  </select>
                  <span>Units</span>
                  <select
                    className="cad-select"
                    value={displayUnits}
                    onChange={(e) => setDisplayUnits(e.target.value as DisplayUnits)}
                  >
                    <option value="mm">mm</option>
                    <option value="cm">cm</option>
                    <option value="m">m</option>
                    <option value="in">in</option>
                  </select>
                </div>
                <div className="rib-inline-row">
                  <button
                    type="button"
                    className="btn-mini"
                    onClick={() => handlePlaceProjectionSymbol("third_angle")}
                  >
                    + 3rd Angle Sym
                  </button>
                  <button
                    type="button"
                    className="btn-mini"
                    onClick={() => handlePlaceProjectionSymbol("first_angle")}
                  >
                    + 1st Angle Sym
                  </button>
                  <button
                    type="button"
                    className="btn-mini"
                    onClick={handlePlaceScaleBar}
                  >
                    + Scale Bar
                  </button>
                  <button
                    type="button"
                    className="btn-mini"
                    onClick={handlePlaceCompass}
                  >
                    + Compass
                  </button>
                </div>
              </div>
              <div className="rib-panel-title">Standards & Symbols</div>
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
                    type="button"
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
                <button
                  type="button"
                  className="rib-btn accent"
                  disabled={isBusy}
                  onClick={() => onExportVector("pdf")}
                  title={`Export PDF (${pdfQuality} quality with FlateDecode compression)`}
                >
                  <span className="rib-icon"><IconExport /></span>
                  <span className="rib-label">Export PDF</span>
                </button>
                <div className="rib-stack" style={{ justifyContent: "center" }}>
                  <label className="rib-inline-row" style={{ gap: 4 }}>
                    <span>Quality</span>
                    <select
                      className="cad-select"
                      aria-label="PDF Export Quality"
                      value={pdfQuality}
                      onChange={(e) => onChangePdfQuality?.(e.target.value as PdfExportQuality)}
                    >
                      <option value="draft">Draft</option>
                      <option value="standard">Standard</option>
                      <option value="high">High</option>
                      <option value="maximum">Maximum</option>
                    </select>
                  </label>
                </div>
                <button
                  type="button"
                  className="rib-btn"
                  disabled={isBusy}
                  onClick={() => (onOpenExportDialog ? onOpenExportDialog("dxf") : onExportVector("dxf"))}
                  title="Export DXF R2010/R12 (AutoCAD & MicroStation compatible)"
                >
                  <span className="rib-icon"><IconExport /></span>
                  <span className="rib-label">Export DXF</span>
                </button>
                <button
                  type="button"
                  className="rib-btn"
                  disabled={isBusy}
                  onClick={() => (onOpenExportDialog ? onOpenExportDialog("dwg") : onExportVector("dwg"))}
                  title="Export AutoCAD DWG (uses external ODA File Converter or dxf2dwg)"
                >
                  <span className="rib-icon"><IconExport /></span>
                  <span className="rib-label">Export DWG</span>
                </button>
                <button type="button" className="rib-btn" disabled={isBusy} onClick={() => onExportVector("svg")}>
                  <span className="rib-icon"><IconExport /></span>
                  <span className="rib-label">Export SVG</span>
                </button>
                {onOpenExportDialog && (
                  <button
                    type="button"
                    className="rib-btn accent"
                    disabled={isBusy}
                    onClick={() => onOpenExportDialog("pdf")}
                    title="Open Export Dialog (PDF quality, DXF R2010/R12, MicroStation profile, DWG)"
                  >
                    <span className="rib-icon"><IconExport /></span>
                    <span className="rib-label">Export Options…</span>
                  </button>
                )}
              </div>
              <div className="rib-panel-title">Zero-GPL Vector Output</div>
            </div>
            <div className="rib-panel">
              <div className="rib-controls">
                <button type="button" className="rib-btn" disabled={isBusy} onClick={onSaveEdraw}>
                  <span className="rib-icon"><IconSave /></span>
                  <span className="rib-label">Save .edraw</span>
                </button>
                <button type="button" className="rib-btn" disabled={isBusy} onClick={onOpenEdraw}>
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
