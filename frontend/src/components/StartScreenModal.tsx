import { useEffect, useRef, useState } from "react";
import {
  isTauriRuntime,
  openTitleBlockImportDialog,
  readTextFile,
} from "@/bridge/tauriBridge";
import { BrandLogo, IconImport, IconOpen, IconSheet } from "@/components/CadIcons";
import {
  clearRecentProjects,
  loadRecentProjects,
  removeRecentProject,
  setShowSplashOnStartup,
  shouldShowSplashOnStartup,
  type RecentProjectEntry,
} from "@/engine/recentProjects";
import {
  ALL_BUILTIN_TITLE_BLOCK_PRESETS,
  BUILTIN_TITLE_BLOCK_PRESETS,
  importTitleBlockFromDxf,
  importTitleBlockFromSvg,
  loadCustomTitleBlockLibrary,
  parseTitleBlockTemplate,
  saveCustomTitleBlockToLibrary,
} from "@/engine/titleBlockEngine";
import {
  PAPER_DIMENSIONS_MM,
  type DisplayUnits,
  type PaperStandard,
  type ProjectionAngleStandard,
  type TitleBlockTemplate,
} from "@/types/cad";

export interface StartNewProjectOptions {
  projectName: string;
  paperStandard: PaperStandard;
  projectionStandard: ProjectionAngleStandard;
  displayUnits: DisplayUnits;
  template: TitleBlockTemplate;
}

export interface StartScreenModalProps {
  open: boolean;
  onClose: () => void;
  onStartNewProject: (opts: StartNewProjectOptions) => void;
  onOpenModel: () => void;
  onOpenEdraw: () => void;
  onOpenRecentProject: (path: string) => void;
  onOpenTemplateEditor: () => void;
  onExploreDemo: () => void;
}

const PAPER_OPTIONS: PaperStandard[] = [
  "ISO_A1",
  "ISO_A2",
  "ISO_A3",
  "ISO_A4",
  "ANSI_D",
  "ANSI_B",
  "ARCH_D",
];

function formatRelativeDate(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  const diffMin = Math.floor((Date.now() - t) / 60000);
  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(t).toLocaleDateString();
}

function TemplateThumbnail({
  template,
  paperStandard,
}: {
  template: TitleBlockTemplate;
  paperStandard: PaperStandard;
}) {
  const dims = PAPER_DIMENSIONS_MM[template.paperStandard ?? paperStandard];
  const W = dims.widthMm;
  const H = dims.heightMm;
  const mL = template.marginLeftMm ?? 15;
  const mR = template.marginRightMm ?? 10;
  const mT = template.marginTopMm ?? 10;
  const mB = template.marginBottomMm ?? 10;
  const borderW = Math.max(40, W - mL - mR);
  const borderH = Math.max(20, H - mT - mB);
  const isFullWidth = template.anchorMode === "full_width";
  const tbW = isFullWidth ? borderW : Math.min(template.widthMm ?? 180, borderW);
  const tbH = Math.min(template.heightMm ?? 52, borderH);
  const tbX = isFullWidth ? mL : W - mR - tbW;
  const tbY = H - mB - tbH;
  const hasLogo =
    template.vectorLogoPaths.length > 0 || Boolean(template.logoImage?.dataUrl);
  const rawTbW = template.widthMm ?? 180;
  const rawTbH = template.heightMm ?? 52;
  const scaleX = rawTbW > 0 ? tbW / rawTbW : 1;
  const scaleY = rawTbH > 0 ? tbH / rawTbH : 1;
  const visRightSecs = template.rightColumn?.enabled
    ? template.rightColumn.sections.filter((s) => s.visible !== false)
    : [];
  const rightColW =
    visRightSecs.length > 0 && template.rightColumn
      ? Math.min(borderW * 0.45, template.rightColumn.widthMm * scaleX)
      : 0;
  const rightColBottomOff = template.rightColumn
    ? template.rightColumn.bottomOffsetMm * scaleY
    : 0;
  const rightColH = Math.max(0, borderH - rightColBottomOff);

  return (
    <svg
      className="splash-tpl-thumb"
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    >
      <rect x={0} y={0} width={W} height={H} fill="#ffffff" stroke="#94a3b8" strokeWidth={Math.max(2, W * 0.005)} />
      {template.zoneGridOuterFrame && (
        <rect
          x={mL * 0.45}
          y={mT * 0.45}
          width={Math.max(10, W - (mL + mR) * 0.45)}
          height={Math.max(10, H - (mT + mB) * 0.45)}
          fill="none"
          stroke="#475569"
          strokeWidth={Math.max(1.2, W * 0.0028)}
        />
      )}
      <rect
        x={mL}
        y={mT}
        width={borderW}
        height={borderH}
        fill="#f8fafc"
        stroke="#0f172a"
        strokeWidth={Math.max(2, W * 0.005)}
      />
      {template.borderZoneGrid && (
        <g stroke="#cbd5e1" strokeWidth={Math.max(1, W * 0.002)}>
          {Array.from({ length: Math.max(0, template.zoneColumns - 1) }).map((_, i) => {
            const x = mL + (borderW * (i + 1)) / template.zoneColumns;
            return (
              <g key={`c-${i}`}>
                <line x1={x} y1={template.zoneGridOuterFrame ? mT * 0.45 : 0} x2={x} y2={mT} />
                <line x1={x} y1={H - mB} x2={x} y2={template.zoneGridOuterFrame ? H - mB * 0.45 : H} />
              </g>
            );
          })}
          {Array.from({ length: Math.max(0, template.zoneRows - 1) }).map((_, i) => {
            const y = mT + (borderH * (i + 1)) / template.zoneRows;
            return (
              <g key={`r-${i}`}>
                <line x1={template.zoneGridOuterFrame ? mL * 0.45 : 0} y1={y} x2={mL} y2={y} />
                <line x1={W - mR} y1={y} x2={template.zoneGridOuterFrame ? W - mR * 0.45 : W} y2={y} />
              </g>
            );
          })}
        </g>
      )}
      {visRightSecs.length > 0 && rightColW > 0 && rightColH > 0 && (
        <rect
          x={W - mR - rightColW}
          y={mT}
          width={rightColW}
          height={rightColH}
          fill="#fef3c7"
          fillOpacity={0.5}
          stroke="#0f172a"
          strokeWidth={Math.max(1.5, W * 0.003)}
        />
      )}
      {template.omitOuterRect && template.rects && template.rects.length > 0 ? (
        template.rects.map((r, ri) => (
          <rect
            key={`tr-${ri}`}
            x={tbX + r.xMm * scaleX}
            y={tbY + (tbH - (r.yMm + r.heightMm) * scaleY)}
            width={r.widthMm * scaleX}
            height={r.heightMm * scaleY}
            fill="#e0f2fe"
            fillOpacity={0.55}
            stroke="#0f172a"
            strokeWidth={Math.max(1.6, W * 0.0035)}
          />
        ))
      ) : (
        <rect
          x={tbX}
          y={tbY}
          width={tbW}
          height={tbH}
          fill="#e0f2fe"
          fillOpacity={0.55}
          stroke="#0f172a"
          strokeWidth={Math.max(1.8, W * 0.004)}
        />
      )}
      {(template.lines ?? []).slice(0, 24).map((ln, idx) => (
        <line
          key={`l-${idx}`}
          x1={tbX + ln.x0Mm * scaleX}
          y1={tbY + (tbH - ln.y0Mm * scaleY)}
          x2={tbX + ln.x1Mm * scaleX}
          y2={tbY + (tbH - ln.y1Mm * scaleY)}
          stroke="#334155"
          strokeWidth={Math.max(1, W * 0.002)}
        />
      ))}
      {hasLogo && (
        <rect
          x={tbX + (template.logoImage?.xMm ?? template.logoBox?.xMm ?? 3) * scaleX}
          y={
            tbY +
            (tbH -
              ((template.logoImage?.yMm ?? template.logoBox?.yMm ?? tbH - 16) +
                (template.logoImage?.heightMm ?? template.logoBox?.heightMm ?? 12)) *
                scaleY)
          }
          width={Math.max(8, (template.logoImage?.widthMm ?? template.logoBox?.widthMm ?? 28) * scaleX)}
          height={Math.max(6, (template.logoImage?.heightMm ?? template.logoBox?.heightMm ?? 12) * scaleY)}
          fill="#0284c7"
          fillOpacity={0.35}
          stroke="#0284c7"
          strokeWidth={Math.max(1, W * 0.002)}
        />
      )}
    </svg>
  );
}

export function StartScreenModal({
  open,
  onClose,
  onStartNewProject,
  onOpenModel,
  onOpenEdraw,
  onOpenRecentProject,
  onOpenTemplateEditor,
  onExploreDemo,
}: StartScreenModalProps) {
  const [recent, setRecent] = useState<RecentProjectEntry[]>([]);
  const [customTemplates, setCustomTemplates] = useState<TitleBlockTemplate[]>([]);
  const [selectedTplId, setSelectedTplId] = useState<string>(BUILTIN_TITLE_BLOCK_PRESETS[0].id);
  const [projectName, setProjectName] = useState("Untitled Drawing");
  const [paperStandard, setPaperStandard] = useState<PaperStandard>("ISO_A1");
  const [projectionStandard, setProjectionStandard] =
    useState<ProjectionAngleStandard>("third_angle");
  const [displayUnits, setDisplayUnits] = useState<DisplayUnits>("mm");
  const [showOnStartup, setShowOnStartup] = useState<boolean>(() => shouldShowSplashOnStartup());
  const [importNotice, setImportNotice] = useState<string>("");
  const importFileRef = useRef<HTMLInputElement | null>(null);

  const ingestSharedTemplate = (fileName: string, text: string) => {
    try {
      const lower = fileName.toLowerCase();
      const stem = fileName.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "");
      const parsed = lower.endsWith(".dxf")
        ? importTitleBlockFromDxf(text, stem)
        : lower.endsWith(".svg")
        ? importTitleBlockFromSvg(text, stem)
        : parseTitleBlockTemplate(text);
      const nextLib = saveCustomTitleBlockToLibrary(parsed);
      setCustomTemplates(nextLib);
      setSelectedTplId(parsed.id);
      if (parsed.paperStandard) setPaperStandard(parsed.paperStandard);
      if (parsed.projectionStandard) setProjectionStandard(parsed.projectionStandard);
      if (parsed.displayUnits) setDisplayUnits(parsed.displayUnits);
      setImportNotice(`Imported "${parsed.name}" into Local Library`);
    } catch (err) {
      setImportNotice(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleImportSharedTemplate = async () => {
    if (isTauriRuntime()) {
      try {
        const path = await openTitleBlockImportDialog();
        if (!path) return;
        const text = await readTextFile(path);
        ingestSharedTemplate(path, text);
      } catch (err) {
        setImportNotice(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    } else {
      importFileRef.current?.click();
    }
  };

  useEffect(() => {
    if (!open) return;
    setRecent(loadRecentProjects());
    setCustomTemplates(loadCustomTitleBlockLibrary());
    setImportNotice("");
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const allTemplates: Array<{ tpl: TitleBlockTemplate; isCustom: boolean }> = [
    ...ALL_BUILTIN_TITLE_BLOCK_PRESETS.map((tpl) => ({ tpl, isCustom: false })),
    ...customTemplates.map((tpl) => ({ tpl, isCustom: true })),
  ];
  const selectedEntry =
    allTemplates.find((x) => x.tpl.id === selectedTplId) ?? allTemplates[0];

  const handleStartNew = () => {
    if (!selectedEntry) return;
    onStartNewProject({
      projectName: projectName.trim() || "Untitled Drawing",
      paperStandard,
      projectionStandard,
      displayUnits,
      template: selectedEntry.tpl,
    });
  };

  return (
    <div className="modal-backdrop splash-backdrop" onClick={onClose}>
      <div
        className="modal-card splash-modal"
        role="dialog"
        aria-label="DrawTool Start Screen"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="splash-header">
          <div className="splash-brand">
            <BrandLogo size={36} />
            <div>
              <div className="splash-title">DrawTool</div>
              <div className="splash-subtitle">
                Precision 2D CAD Drafting &amp; Engineering Drawing Studio
              </div>
            </div>
          </div>
          <button
            type="button"
            className="btn-icon"
            onClick={onClose}
            aria-label="Close start screen"
            title="Dismiss (Esc)"
          >
            ×
          </button>
        </div>

        <div className="splash-body">
          {/* Left Quick-Actions Rail */}
          <aside className="splash-sidebar">
            <button type="button" className="splash-action primary" onClick={handleStartNew}>
              <IconSheet size={16} />
              <span>New Drawing</span>
            </button>
            <button
              type="button"
              className="splash-action"
              onClick={() => {
                onClose();
                onOpenModel();
              }}
            >
              <IconImport size={16} />
              <span>Import 3D CAD Model…</span>
            </button>
            <button
              type="button"
              className="splash-action"
              onClick={() => {
                onClose();
                onOpenEdraw();
              }}
            >
              <IconOpen size={16} />
              <span>Open .edraw Project…</span>
            </button>
            <button
              type="button"
              className="splash-action"
              onClick={() => {
                onClose();
                onOpenTemplateEditor();
              }}
            >
              <IconSheet size={16} />
              <span>Create Custom Template…</span>
            </button>
            <button
              type="button"
              className="splash-action subtle"
              onClick={() => {
                onExploreDemo();
                onClose();
              }}
            >
              <span>Explore Facility Demo</span>
            </button>

            <div className="splash-sidebar-spacer" />

            <label className="checkbox-row compact">
              <input
                type="checkbox"
                checked={showOnStartup}
                onChange={(e) => {
                  setShowOnStartup(e.target.checked);
                  setShowSplashOnStartup(e.target.checked);
                }}
              />
              Show start screen on launch
            </label>
          </aside>

          {/* Main Template Gallery + Project Setup + Recent Projects */}
          <section className="splash-main">
            <div className="splash-new-bar">
              <label className="dialog-field grow">
                <span>Project Name</span>
                <input
                  value={projectName}
                  onChange={(e) => setProjectName(e.target.value)}
                  placeholder="Enter drawing/project name…"
                />
              </label>
              <label className="dialog-field">
                <span>Sheet Size</span>
                <select
                  value={paperStandard}
                  onChange={(e) => setPaperStandard(e.target.value as PaperStandard)}
                >
                  {PAPER_OPTIONS.map((p) => (
                    <option key={p} value={p}>
                      {p.replace("_", " ")}
                    </option>
                  ))}
                </select>
              </label>
              <label className="dialog-field">
                <span>Projection</span>
                <select
                  value={projectionStandard}
                  onChange={(e) =>
                    setProjectionStandard(e.target.value as ProjectionAngleStandard)
                  }
                >
                  <option value="third_angle">3rd Angle (ASME)</option>
                  <option value="first_angle">1st Angle (ISO)</option>
                </select>
              </label>
              <label className="dialog-field small">
                <span>Units</span>
                <select
                  value={displayUnits}
                  onChange={(e) => setDisplayUnits(e.target.value as DisplayUnits)}
                >
                  <option value="mm">mm</option>
                  <option value="cm">cm</option>
                  <option value="m">m</option>
                  <option value="in">in</option>
                </select>
              </label>
            </div>

            <div className="splash-section-hdr">
              <span>Templates ({allTemplates.length})</span>
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <input
                  ref={importFileRef}
                  type="file"
                  accept=".json,.dxf,.svg"
                  style={{ display: "none" }}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    void file.text().then((txt) => ingestSharedTemplate(file.name, txt));
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  className="btn-mini"
                  onClick={() => void handleImportSharedTemplate()}
                  title="Import a shared .edtb.json, DXF, or SVG template into your Local Library"
                >
                  Import Shared Template (.edtb.json)…
                </button>
                <button
                  type="button"
                  className="btn-mini"
                  onClick={() => {
                    onClose();
                    onOpenTemplateEditor();
                  }}
                >
                  + New Custom Template
                </button>
              </div>
            </div>
            {importNotice && <div className="tb-notice" style={{ marginBottom: 6 }}>{importNotice}</div>}
            <div className="splash-tpl-grid">
              {allTemplates.map(({ tpl, isCustom }) => {
                const active = tpl.id === selectedEntry?.tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    className={`splash-tpl-card ${active ? "active" : ""}`}
                    onClick={() => {
                      setSelectedTplId(tpl.id);
                      if (tpl.paperStandard) setPaperStandard(tpl.paperStandard);
                      if (tpl.projectionStandard) setProjectionStandard(tpl.projectionStandard);
                      if (tpl.displayUnits) setDisplayUnits(tpl.displayUnits);
                    }}
                    onDoubleClick={handleStartNew}
                  >
                    <TemplateThumbnail template={tpl} paperStandard={paperStandard} />
                    <div className="splash-tpl-meta">
                      <span className="splash-tpl-name" title={tpl.name}>
                        {tpl.name}
                      </span>
                      <span className="splash-tpl-tag">
                        {isCustom ? "Custom" : "Built-in"} · {Math.round(tpl.widthMm ?? 180)}×
                        {Math.round(tpl.heightMm ?? 52)}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="splash-section-hdr" style={{ marginTop: 12 }}>
              <span>Recent Projects ({recent.length})</span>
              {recent.length > 0 && (
                <button
                  type="button"
                  className="btn-mini"
                  onClick={() => {
                    clearRecentProjects();
                    setRecent([]);
                  }}
                >
                  Clear List
                </button>
              )}
            </div>
            {recent.length === 0 ? (
              <div className="splash-empty-recent">
                No recent <code>.edraw</code> projects yet. Start a new drawing above or import a 3D STEP/IGES/glTF/IFC model.
              </div>
            ) : (
              <div className="splash-recent-list">
                {recent.map((r) => (
                  <div key={r.path} className="splash-recent-row">
                    <button
                      type="button"
                      className="splash-recent-open"
                      onClick={() => {
                        onOpenRecentProject(r.path);
                        onClose();
                      }}
                    >
                      <span className="splash-recent-name">{r.name}</span>
                      <span className="splash-recent-path">{r.path}</span>
                    </button>
                    <span className="muted-hint">{formatRelativeDate(r.lastOpenedIso)}</span>
                    <button
                      type="button"
                      className="btn-icon"
                      title="Remove from recent"
                      onClick={() => setRecent(removeRecentProject(r.path))}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
