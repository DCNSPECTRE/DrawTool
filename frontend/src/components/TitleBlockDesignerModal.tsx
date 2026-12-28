import { useEffect, useRef, useState } from "react";
import {
  isTauriRuntime,
  openSvgLogoDialog,
  openTitleBlockImportDialog,
  readTextFile,
  saveTitleBlockTemplateDialog,
  writeTextFile,
} from "@/bridge/tauriBridge";
import {
  BUILTIN_TITLE_BLOCK_PRESETS,
  createGridTitleBlockTemplate,
  deleteCustomTitleBlockFromLibrary,
  extractSvgLogoPaths,
  importTitleBlockFromDxf,
  importTitleBlockFromSvg,
  loadCustomTitleBlockLibrary,
  parseTitleBlockTemplate,
  saveCustomTitleBlockToLibrary,
  serializeTitleBlockTemplate,
} from "@/engine/titleBlockEngine";
import { formatScaleRatio } from "@/engine/viewPresets";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import {
  CAD_FONT_FAMILIES,
  PAPER_DIMENSIONS_MM,
  resolveTitleBlockTokens,
  type PaperStandard,
  type TitleBlockField,
  type TitleBlockTemplate,
} from "@/types/cad";

export interface TitleBlockDesignerModalProps {
  open: boolean;
  initialTab?: "design" | "import" | "page";
  onClose: () => void;
}

const PAPER_OPTIONS: PaperStandard[] = [
  "ISO_A0", "ISO_A1", "ISO_A2", "ISO_A3", "ISO_A4",
  "ANSI_A", "ANSI_B", "ANSI_C", "ANSI_D", "ANSI_E",
  "ARCH_A", "ARCH_B", "ARCH_C", "ARCH_D", "ARCH_E",
  "CUSTOM_ROLL",
];

const TOKEN_CHIPS = [
  "{{project.name}}",
  "{{sheet.number}}",
  "{{sheet.name}}",
  "{{sheet.total}}",
  "{{drawing.number}}",
  "{{paper.size}}",
  "{{scale}}",
  "{{date}}",
  "{{author}}",
  "{{revision}}",
  "{{company}}",
  "{{checkedBy}}",
  "{{approvedBy}}",
];

function cloneTb(tb: TitleBlockTemplate): TitleBlockTemplate {
  return {
    ...tb,
    vectorLogoPaths: [...tb.vectorLogoPaths],
    fields: tb.fields.map((f) => ({ ...f })),
    lines: tb.lines ? tb.lines.map((l) => ({ ...l })) : [],
    rects: tb.rects ? tb.rects.map((r) => ({ ...r })) : [],
    logoBox: tb.logoBox ? { ...tb.logoBox } : undefined,
    logoViewBox: tb.logoViewBox ? [...tb.logoViewBox] as [number, number, number, number] : undefined,
  };
}

export function TitleBlockDesignerModal({
  open,
  initialTab = "design",
  onClose,
}: TitleBlockDesignerModalProps) {
  const doc = useDocumentStore((s) => s.doc);
  const updateDocumentMetadata = useDocumentStore((s) => s.updateDocumentMetadata);
  const updateSheet = useDocumentStore((s) => s.updateSheet);
  const applyTitleBlockTemplate = useDocumentStore((s) => s.applyTitleBlockTemplate);
  const setStatus = useViewportStore((s) => s.setStatusMessage);

  const activeSheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const activeView = doc.views.find((v) => v.id === doc.activeViewId) ?? doc.views[0];

  const [tab, setTab] = useState<"design" | "import" | "page">(initialTab);
  const [draft, setDraft] = useState<TitleBlockTemplate>(() =>
    activeSheet ? cloneTb(activeSheet.titleBlock) : cloneTb(BUILTIN_TITLE_BLOCK_PRESETS[0])
  );
  const [library, setLibrary] = useState<TitleBlockTemplate[]>([]);
  const [selectedFieldIdx, setSelectedFieldIdx] = useState<number>(0);
  const [showRawTokens, setShowRawTokens] = useState(false);
  const [notice, setNotice] = useState<string>("");

  // Document & sheet metadata draft
  const [projectName, setProjectName] = useState(doc.projectName);
  const [author, setAuthor] = useState(doc.author);
  const [revision, setRevision] = useState(doc.revision);
  const [dateIso, setDateIso] = useState(doc.documentDateIso);
  const [sheetNumber, setSheetNumber] = useState(activeSheet?.number ?? "S-101");
  const [sheetName, setSheetName] = useState(activeSheet?.name ?? "Sheet 1");
  const [paperStandard, setPaperStandard] = useState<PaperStandard>(activeSheet?.paperStandard ?? "ISO_A1");
  const [sheetW, setSheetW] = useState(activeSheet?.widthMm ?? 841);
  const [sheetH, setSheetH] = useState(activeSheet?.heightMm ?? 594);

  // Grid builder
  const [gridCols, setGridCols] = useState(4);
  const [gridRows, setGridRows] = useState(3);

  const svgPreviewRef = useRef<SVGSVGElement | null>(null);
  const dragFieldRef = useRef<{ idx: number; offsetX: number; offsetY: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const logoInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open || !activeSheet) return;
    setTab(initialTab);
    setDraft(cloneTb(activeSheet.titleBlock));
    setLibrary(loadCustomTitleBlockLibrary());
    setProjectName(doc.projectName);
    setAuthor(doc.author);
    setRevision(doc.revision);
    setDateIso(doc.documentDateIso);
    setSheetNumber(activeSheet.number);
    setSheetName(activeSheet.name);
    setPaperStandard(activeSheet.paperStandard);
    setSheetW(activeSheet.widthMm);
    setSheetH(activeSheet.heightMm);
    setSelectedFieldIdx(0);
    setNotice("");
  }, [open, initialTab, activeSheet, doc]);

  if (!open || !activeSheet) return null;

  const tbW = draft.widthMm ?? 180;
  const tbH = draft.heightMm ?? 52;
  const selectedField: TitleBlockField | undefined = draft.fields[selectedFieldIdx];

  const tokenCtx = {
    projectName,
    sheetNumber,
    sheetName,
    sheetTotal: doc.sheets.length,
    paperSize: paperStandard,
    drawingNumber: sheetNumber,
    scaleLabel: formatScaleRatio(activeView?.scale ?? 0.01),
    dateIso,
    author,
    revision,
  };

  const ingestTitleBlockText = (filename: string, text: string) => {
    const lower = filename.toLowerCase();
    const stem = filename.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "");
    let imported: TitleBlockTemplate;
    if (lower.endsWith(".dxf")) {
      imported = importTitleBlockFromDxf(text, stem);
    } else if (lower.endsWith(".svg")) {
      imported = importTitleBlockFromSvg(text, stem);
    } else {
      imported = parseTitleBlockTemplate(text);
    }
    setDraft(cloneTb(imported));
    setSelectedFieldIdx(0);
    setTab("design");
    setNotice(`Imported "${imported.name}" (${imported.lines?.length ?? 0} lines, ${imported.fields.length} fields)`);
  };

  const handleImportTemplate = async () => {
    try {
      if (isTauriRuntime()) {
        const path = await openTitleBlockImportDialog();
        if (!path) return;
        const text = await readTextFile(path);
        ingestTitleBlockText(path, text);
      } else {
        fileInputRef.current?.click();
      }
    } catch (err) {
      setNotice(`Import error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleImportLogo = async () => {
    try {
      if (isTauriRuntime()) {
        const path = await openSvgLogoDialog();
        if (!path) return;
        const svgText = await readTextFile(path);
        const { paths, viewBox } = extractSvgLogoPaths(svgText);
        if (paths.length === 0) {
          setNotice("No <path>, <polyline>, or <polygon> elements found in SVG logo.");
          return;
        }
        setDraft((prev) => ({
          ...prev,
          vectorLogoPaths: paths,
          logoViewBox: viewBox,
          logoBox: prev.logoBox ?? { xMm: 2, yMm: Math.max(2, tbH - 18), widthMm: 36, heightMm: 15 },
        }));
        setNotice(`Embedded SVG logo (${paths.length} vector paths)`);
      } else {
        logoInputRef.current?.click();
      }
    } catch (err) {
      setNotice(`Logo import error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleExportTemplate = async () => {
    const json = serializeTitleBlockTemplate(draft);
    const defaultName = `${draft.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "title-block"}.edtb.json`;
    try {
      if (isTauriRuntime()) {
        const out = await saveTitleBlockTemplateDialog(defaultName);
        if (!out) return;
        await writeTextFile(out, json);
        setNotice(`Exported template to ${out}`);
      } else {
        const blob = new Blob([json], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = defaultName;
        a.click();
        URL.revokeObjectURL(url);
        setNotice(`Downloaded ${defaultName}`);
      }
    } catch (err) {
      setNotice(`Export error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSaveToLibrary = () => {
    const saved = saveCustomTitleBlockToLibrary({
      ...draft,
      id: draft.id.startsWith("iso-") || draft.id.startsWith("ansi-") || draft.id.startsWith("arch-") || draft.id.startsWith("minimal-")
        ? `custom-${Date.now().toString(36)}`
        : draft.id,
      sourceFormat: draft.sourceFormat === "builtin" ? "custom" : draft.sourceFormat,
    });
    setLibrary(saved);
    setNotice(`Saved "${draft.name}" to your Title Block Library`);
  };

  const handleApply = (applyToAll: boolean) => {
    updateDocumentMetadata({ projectName, author, revision, documentDateIso: dateIso });
    updateSheet(activeSheet.id, {
      number: sheetNumber,
      name: sheetName,
      paperStandard,
      widthMm: Math.max(50, Number(sheetW) || 841),
      heightMm: Math.max(50, Number(sheetH) || 594),
    });
    applyTitleBlockTemplate(activeSheet.id, draft, applyToAll);
    setStatus(applyToAll ? `Applied "${draft.name}" to all sheets` : `Applied "${draft.name}" to ${sheetNumber}`);
    onClose();
  };

  const updateSelectedField = (patch: Partial<TitleBlockField>) => {
    setDraft((prev) => ({
      ...prev,
      fields: prev.fields.map((f, i) => (i === selectedFieldIdx ? { ...f, ...patch } : f)),
    }));
  };

  const handlePreviewPointerDown = (idx: number, e: React.PointerEvent<SVGElement>) => {
    const svg = svgPreviewRef.current;
    if (!svg) return;
    e.stopPropagation();
    const rect = svg.getBoundingClientRect();
    const mmX = ((e.clientX - rect.left) / rect.width) * (tbW + 1.6) - 0.8;
    const mmY = tbH + 0.8 - ((e.clientY - rect.top) / rect.height) * (tbH + 1.6);
    const f = draft.fields[idx];
    setSelectedFieldIdx(idx);
    dragFieldRef.current = { idx, offsetX: mmX - f.xMm, offsetY: mmY - f.yMm };
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  };

  const handlePreviewPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragFieldRef.current || !svgPreviewRef.current) return;
    const rect = svgPreviewRef.current.getBoundingClientRect();
    const mmX = ((e.clientX - rect.left) / rect.width) * (tbW + 1.6) - 0.8;
    const mmY = tbH + 0.8 - ((e.clientY - rect.top) / rect.height) * (tbH + 1.6);
    const { idx, offsetX, offsetY } = dragFieldRef.current;
    const nx = Number(Math.max(1, Math.min(tbW - 2, mmX - offsetX)).toFixed(1));
    const ny = Number(Math.max(1, Math.min(tbH - 2, mmY - offsetY)).toFixed(1));
    setDraft((prev) => ({
      ...prev,
      fields: prev.fields.map((f, i) => (i === idx ? { ...f, xMm: nx, yMm: ny } : f)),
    }));
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card modal-xl"
        role="dialog"
        aria-modal="true"
        aria-label="Title Block Designer & Importer"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span>Title Block Designer & Importer</span>
          <div className="modal-tabs">
            <button className={tab === "design" ? "active" : ""} onClick={() => setTab("design")}>
              Visual Designer
            </button>
            <button className={tab === "import" ? "active" : ""} onClick={() => setTab("import")}>
              Presets & Import
            </button>
            <button className={tab === "page" ? "active" : ""} onClick={() => setTab("page")}>
              Page Outline & Margins
            </button>
          </div>
          <button className="btn-icon" onClick={onClose}>×</button>
        </div>

        {/* Hidden browser file inputs for non-Tauri preview */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".dxf,.svg,.json"
          style={{ display: "none" }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            void file.text().then((txt) => ingestTitleBlockText(file.name, txt));
            e.target.value = "";
          }}
        />
        <input
          ref={logoInputRef}
          type="file"
          accept=".svg"
          style={{ display: "none" }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            void file.text().then((svgText) => {
              const { paths, viewBox } = extractSvgLogoPaths(svgText);
              if (paths.length === 0) {
                setNotice("No vector paths found in SVG logo.");
                return;
              }
              setDraft((prev) => ({
                ...prev,
                vectorLogoPaths: paths,
                logoViewBox: viewBox,
                logoBox: prev.logoBox ?? { xMm: 2, yMm: Math.max(2, tbH - 18), widthMm: 36, heightMm: 15 },
              }));
              setNotice(`Embedded logo (${paths.length} paths)`);
            });
            e.target.value = "";
          }}
        />

        <div className="modal-body tb-designer-body">
          {notice && <div className="tb-notice">{notice}</div>}

          {/* Interactive Live Preview Canvas */}
          <div className="tb-preview-wrap">
            <div className="tb-preview-toolbar">
              <span className="tb-preview-title">
                {draft.name}
                {!/×|x\d/i.test(draft.name) ? ` (${Math.round(tbW)} × ${Math.round(tbH)} mm)` : ""}
              </span>
              <div className="tb-tool-group">
                <button
                  className="btn-mini"
                  onClick={() =>
                    setDraft((p) => ({
                      ...p,
                      fields: [
                        ...p.fields,
                        {
                          key: `custom_${p.fields.length + 1}`,
                          label: "FIELD",
                          templateText: "{{project.name}}",
                          xMm: 6,
                          yMm: Math.round(tbH * 0.5),
                          fontSizeMm: 3.0,
                        },
                      ],
                    }))
                  }
                >
                  + Field
                </button>
                <button
                  className="btn-mini"
                  onClick={() =>
                    setDraft((p) => ({
                      ...p,
                      lines: [...(p.lines ?? []), { x0Mm: 0, y0Mm: tbH * 0.5, x1Mm: tbW, y1Mm: tbH * 0.5, lineweightMm: 0.25 }],
                    }))
                  }
                >
                  + H-Line
                </button>
                <button
                  className="btn-mini"
                  onClick={() =>
                    setDraft((p) => ({
                      ...p,
                      lines: [...(p.lines ?? []), { x0Mm: tbW * 0.5, y0Mm: 0, x1Mm: tbW * 0.5, y1Mm: tbH, lineweightMm: 0.25 }],
                    }))
                  }
                >
                  + V-Line
                </button>
                <button
                  className="btn-mini"
                  onClick={() =>
                    setDraft((p) => ({
                      ...p,
                      rects: [...(p.rects ?? []), { xMm: 2, yMm: 2, widthMm: tbW - 4, heightMm: tbH - 4, lineweightMm: 0.35 }],
                    }))
                  }
                >
                  + Box
                </button>
                <button className="btn-mini" onClick={() => void handleImportLogo()}>
                  + SVG Logo
                </button>
                <label className="checkbox-row compact">
                  <input type="checkbox" checked={showRawTokens} onChange={(e) => setShowRawTokens(e.target.checked)} />
                  Raw Tokens
                </label>
              </div>
            </div>

            <svg
              ref={svgPreviewRef}
              className="tb-preview-svg"
              viewBox={`-0.8 -0.8 ${tbW + 1.6} ${tbH + 1.6}`}
              onPointerMove={handlePreviewPointerMove}
              onPointerUp={() => { dragFieldRef.current = null; }}
              onPointerLeave={() => { dragFieldRef.current = null; }}
            >
              <rect x={0} y={0} width={tbW} height={tbH} fill="#ffffff" stroke="#0f172a" strokeWidth={0.7} />
              {(draft.rects ?? []).map((r, i) => (
                <rect
                  key={`pr-${i}`}
                  x={r.xMm}
                  y={tbH - r.yMm - r.heightMm}
                  width={r.widthMm}
                  height={r.heightMm}
                  fill={r.fillRgba ? "#f8fafc" : "none"}
                  stroke="#0f172a"
                  strokeWidth={Math.max(0.25, r.lineweightMm ?? 0.35)}
                />
              ))}
              {(draft.lines ?? []).map((l, i) => (
                <line
                  key={`pl-${i}`}
                  x1={l.x0Mm}
                  y1={tbH - l.y0Mm}
                  x2={l.x1Mm}
                  y2={tbH - l.y1Mm}
                  stroke="#0f172a"
                  strokeWidth={Math.max(0.2, l.lineweightMm ?? 0.25)}
                />
              ))}
              {draft.vectorLogoPaths.length > 0 && draft.logoBox && (
                <svg
                  x={draft.logoBox.xMm}
                  y={tbH - draft.logoBox.yMm - draft.logoBox.heightMm}
                  width={draft.logoBox.widthMm}
                  height={draft.logoBox.heightMm}
                  viewBox={(draft.logoViewBox ?? [0, 0, 100, 100]).join(" ")}
                  preserveAspectRatio="xMidYMid meet"
                >
                  {draft.vectorLogoPaths.map((d, i) => (
                    <path key={i} d={d} fill="#0f172a" />
                  ))}
                </svg>
              )}
              {draft.fields.map((f, idx) => {
                const isSel = idx === selectedFieldIdx;
                const display = showRawTokens ? f.templateText : resolveTitleBlockTokens(f.templateText, tokenCtx);
                const anchor = f.align === "center" ? "middle" : f.align === "right" ? "end" : "start";
                return (
                  <g
                    key={`${f.key}-${idx}`}
                    style={{ cursor: "move" }}
                    onPointerDown={(e) => handlePreviewPointerDown(idx, e)}
                  >
                    {f.label && (
                      <text
                        x={f.xMm}
                        y={tbH - f.yMm - f.fontSizeMm - 0.8}
                        fill="#64748b"
                        fontSize={1.5}
                        textAnchor={anchor}
                        fontWeight={600}
                      >
                        {f.label}
                      </text>
                    )}
                    <text
                      x={f.xMm}
                      y={tbH - f.yMm}
                      fill={isSel ? "#0284c7" : "#0f172a"}
                      fontSize={Math.max(1.8, f.fontSizeMm)}
                      textAnchor={anchor}
                      fontWeight={f.bold ? 700 : 400}
                    >
                      {display || f.label || f.key}
                    </text>
                    {isSel && (
                      <circle cx={f.xMm} cy={tbH - f.yMm} r={1.1} fill="#0284c7" />
                    )}
                  </g>
                );
              })}
            </svg>
            <div className="tb-hint">Tip: Drag any text field directly on the canvas to reposition it.</div>
          </div>

          {/* Tab Panels */}
          {tab === "design" && (
            <div className="tb-split">
              <div className="tb-col">
                <div className="tb-subhdr">Fields ({draft.fields.length})</div>
                <div className="tb-field-list">
                  {draft.fields.map((f, idx) => (
                    <button
                      key={`${f.key}-${idx}`}
                      className={`tb-field-pill ${idx === selectedFieldIdx ? "active" : ""}`}
                      onClick={() => setSelectedFieldIdx(idx)}
                    >
                      <span>{f.label || f.key}</span>
                      <span className="tb-field-xy">({f.xMm.toFixed(0)}, {f.yMm.toFixed(0)})</span>
                    </button>
                  ))}
                </div>
                <div className="tb-subhdr" style={{ marginTop: 10 }}>Custom Grid Generator</div>
                <div className="rib-inline-row">
                  <label className="mini-lbl">Cols <input type="number" min={1} max={8} className="cad-num" value={gridCols} onChange={(e) => setGridCols(Number(e.target.value))} /></label>
                  <label className="mini-lbl">Rows <input type="number" min={1} max={8} className="cad-num" value={gridRows} onChange={(e) => setGridRows(Number(e.target.value))} /></label>
                  <button
                    className="btn-mini"
                    onClick={() => {
                      const next = createGridTitleBlockTemplate({
                        name: draft.name,
                        widthMm: tbW,
                        heightMm: tbH,
                        cols: gridCols,
                        rows: gridRows,
                      });
                      setDraft(next);
                      setSelectedFieldIdx(0);
                      setNotice(`Generated ${gridCols}×${gridRows} grid title block`);
                    }}
                  >
                    Build Grid
                  </button>
                </div>
              </div>

              <div className="tb-col">
                <div className="tb-subhdr">Selected Field</div>
                {selectedField ? (
                  <div className="form-grid">
                    <label>
                      Header Label
                      <input value={selectedField.label ?? ""} onChange={(e) => updateSelectedField({ label: e.target.value || undefined })} />
                    </label>
                    <label>
                      Font Size (mm)
                      <input type="number" step={0.2} min={1.2} max={18} value={selectedField.fontSizeMm} onChange={(e) => updateSelectedField({ fontSizeMm: Math.max(1.2, Number(e.target.value) || 3) })} />
                    </label>
                    <label className="span-2">
                      Text / Token Template
                      <input value={selectedField.templateText} onChange={(e) => updateSelectedField({ templateText: e.target.value })} />
                    </label>
                    <label>
                      X (mm)
                      <input type="number" step={0.5} value={selectedField.xMm} onChange={(e) => updateSelectedField({ xMm: Number(e.target.value) || 0 })} />
                    </label>
                    <label>
                      Y (mm)
                      <input type="number" step={0.5} value={selectedField.yMm} onChange={(e) => updateSelectedField({ yMm: Number(e.target.value) || 0 })} />
                    </label>
                    <label>
                      Font Family
                      <select
                        value={selectedField.fontFamily ?? ""}
                        onChange={(e) => updateSelectedField({ fontFamily: e.target.value || undefined })}
                      >
                        <option value="">Template Default</option>
                        {CAD_FONT_FAMILIES.map((ff) => (
                          <option key={ff.value} value={ff.value}>{ff.label}</option>
                        ))}
                        {selectedField.fontFamily &&
                          !CAD_FONT_FAMILIES.some((ff) => ff.value === selectedField.fontFamily) && (
                            <option value={selectedField.fontFamily}>Custom: {selectedField.fontFamily}</option>
                          )}
                      </select>
                    </label>
                    <label>
                      Align
                      <select value={selectedField.align ?? "left"} onChange={(e) => updateSelectedField({ align: e.target.value as "left" | "center" | "right" })}>
                        <option value="left">Left</option>
                        <option value="center">Center</option>
                        <option value="right">Right</option>
                      </select>
                    </label>
                    <div className="style-toggle-row" style={{ alignSelf: "end", paddingBottom: 4 }}>
                      <label className="checkbox-row">
                        <input type="checkbox" checked={!!selectedField.bold} onChange={(e) => updateSelectedField({ bold: e.target.checked })} />
                        Bold
                      </label>
                      <label className="checkbox-row">
                        <input type="checkbox" checked={!!selectedField.italic} onChange={(e) => updateSelectedField({ italic: e.target.checked })} />
                        Italic
                      </label>
                    </div>
                  </div>
                ) : (
                  <div className="empty-hint">Select or add a field.</div>
                )}
                <div className="token-chips">
                  {TOKEN_CHIPS.map((tok) => (
                    <button
                      key={tok}
                      type="button"
                      className="token-chip"
                      onClick={() => selectedField && updateSelectedField({ templateText: `${selectedField.templateText}${selectedField.templateText ? " " : ""}${tok}` })}
                    >
                      {tok}
                    </button>
                  ))}
                </div>
                {selectedField && (
                  <div className="tb-inline-actions">
                    <button
                      className="btn danger btn-mini"
                      onClick={() => {
                        setDraft((p) => ({
                          ...p,
                          fields: p.fields.filter((_, i) => i !== selectedFieldIdx),
                        }));
                        setSelectedFieldIdx(0);
                      }}
                    >
                      Delete Field
                    </button>
                    {draft.vectorLogoPaths.length > 0 && (
                      <button
                        className="btn btn-mini"
                        onClick={() => setDraft((p) => ({ ...p, vectorLogoPaths: [] }))}
                      >
                        Clear Logo
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === "import" && (
            <div className="tb-import-panel">
              <div className="tb-import-actions">
                <button className="btn primary" onClick={() => void handleImportTemplate()}>
                  Import Title Block (DXF / SVG / .edtb.json)…
                </button>
                <button className="btn" onClick={() => void handleImportLogo()}>
                  Embed Vector SVG Logo…
                </button>
                <button className="btn" onClick={handleSaveToLibrary}>
                  Save to Library
                </button>
                <button className="btn" onClick={() => void handleExportTemplate()}>
                  Export .edtb.json…
                </button>
              </div>
              <div className="tb-subhdr">Built-In CAD Title Block Standards</div>
              <div className="tb-preset-grid">
                {BUILTIN_TITLE_BLOCK_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    className={`tb-preset-card ${draft.id === preset.id ? "active" : ""}`}
                    onClick={() => {
                      setDraft(cloneTb(preset));
                      setSelectedFieldIdx(0);
                      setNotice(`Loaded preset: ${preset.name}`);
                    }}
                  >
                    <strong>{preset.name}</strong>
                    <span>{preset.fields.length} fields · {preset.lines?.length ?? 0} lines</span>
                  </button>
                ))}
              </div>
              <div className="tb-subhdr">Saved Custom Templates ({library.length})</div>
              {library.length === 0 ? (
                <div className="empty-hint">No custom templates saved yet. Import a DXF/SVG or customize a preset and click Save to Library.</div>
              ) : (
                <div className="tb-preset-grid">
                  {library.map((item) => (
                    <div key={item.id} className="tb-preset-card">
                      <button
                        className="tb-preset-load"
                        onClick={() => {
                          setDraft(cloneTb(item));
                          setSelectedFieldIdx(0);
                          setNotice(`Loaded custom template: ${item.name}`);
                        }}
                      >
                        <strong>{item.name}</strong>
                        <span>{item.sourceFormat ?? "custom"} · {item.fields.length} fields</span>
                      </button>
                      <button
                        className="btn-icon-sm"
                        title="Delete from library"
                        onClick={() => setLibrary(deleteCustomTitleBlockFromLibrary(item.id))}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === "page" && (
            <div className="form-grid">
              <label>
                Template Name
                <input value={draft.name} onChange={(e) => setDraft((p) => ({ ...p, name: e.target.value }))} />
              </label>
              <label>
                Paper Standard
                <select
                  value={paperStandard}
                  onChange={(e) => {
                    const std = e.target.value as PaperStandard;
                    const d = PAPER_DIMENSIONS_MM[std];
                    setPaperStandard(std);
                    setSheetW(d.widthMm);
                    setSheetH(d.heightMm);
                  }}
                >
                  {PAPER_OPTIONS.map((p) => <option key={p} value={p}>{p}</option>)}
                </select>
              </label>
              <label>
                Project Name
                <input value={projectName} onChange={(e) => setProjectName(e.target.value)} />
              </label>
              <label>
                Author
                <input value={author} onChange={(e) => setAuthor(e.target.value)} />
              </label>
              <label>
                Revision
                <input value={revision} onChange={(e) => setRevision(e.target.value)} />
              </label>
              <label>
                Date (ISO)
                <input type="date" value={dateIso} onChange={(e) => setDateIso(e.target.value)} />
              </label>
              <label>
                Sheet Number
                <input value={sheetNumber} onChange={(e) => setSheetNumber(e.target.value)} />
              </label>
              <label>
                Sheet Name
                <input value={sheetName} onChange={(e) => setSheetName(e.target.value)} />
              </label>
              <label>
                Sheet Width (mm)
                <input type="number" value={sheetW} onChange={(e) => setSheetW(Number(e.target.value))} />
              </label>
              <label>
                Sheet Height (mm)
                <input type="number" value={sheetH} onChange={(e) => setSheetH(Number(e.target.value))} />
              </label>
              <label>
                Margin Left (mm)
                <input type="number" value={draft.marginLeftMm ?? 20} onChange={(e) => setDraft((p) => ({ ...p, marginLeftMm: Number(e.target.value) }))} />
              </label>
              <label>
                Margin Right (mm)
                <input type="number" value={draft.marginRightMm ?? 10} onChange={(e) => setDraft((p) => ({ ...p, marginRightMm: Number(e.target.value) }))} />
              </label>
              <label>
                Margin Top (mm)
                <input type="number" value={draft.marginTopMm ?? 10} onChange={(e) => setDraft((p) => ({ ...p, marginTopMm: Number(e.target.value) }))} />
              </label>
              <label>
                Margin Bottom (mm)
                <input type="number" value={draft.marginBottomMm ?? 10} onChange={(e) => setDraft((p) => ({ ...p, marginBottomMm: Number(e.target.value) }))} />
              </label>
              <label>
                Title Block Width (mm)
                <input type="number" value={tbW} onChange={(e) => setDraft((p) => ({ ...p, widthMm: Math.max(40, Number(e.target.value) || 180) }))} />
              </label>
              <label>
                Title Block Height (mm)
                <input type="number" value={tbH} onChange={(e) => setDraft((p) => ({ ...p, heightMm: Math.max(20, Number(e.target.value) || 52) }))} />
              </label>
              <label>
                Zone Columns
                <input type="number" min={2} max={16} value={draft.zoneColumns} onChange={(e) => setDraft((p) => ({ ...p, zoneColumns: Number(e.target.value) || 8 }))} />
              </label>
              <label>
                Zone Rows
                <input type="number" min={2} max={12} value={draft.zoneRows} onChange={(e) => setDraft((p) => ({ ...p, zoneRows: Number(e.target.value) || 6 }))} />
              </label>
              <label className="checkbox-row">
                <input type="checkbox" checked={draft.borderZoneGrid} onChange={(e) => setDraft((p) => ({ ...p, borderZoneGrid: e.target.checked }))} />
                Show zone grid border
              </label>
              <label className="checkbox-row">
                <input type="checkbox" checked={!!draft.showCenterMarks} onChange={(e) => setDraft((p) => ({ ...p, showCenterMarks: e.target.checked }))} />
                ISO 5457 centering marks
              </label>
              <label className="checkbox-row">
                <input type="checkbox" checked={!!draft.showCropMarks} onChange={(e) => setDraft((p) => ({ ...p, showCropMarks: e.target.checked }))} />
                Corner crop marks
              </label>
              <label>
                Border Lineweight (mm)
                <input type="number" step={0.1} min={0.25} max={2.0} value={draft.outerBorderLineweightMm ?? 0.7} onChange={(e) => setDraft((p) => ({ ...p, outerBorderLineweightMm: Number(e.target.value) || 0.7 }))} />
              </label>
              <label>
                Title Block Font
                <select
                  value={draft.defaultFontFamily ?? ""}
                  onChange={(e) => setDraft((p) => ({ ...p, defaultFontFamily: e.target.value || undefined }))}
                >
                  <option value="">Document Default</option>
                  {CAD_FONT_FAMILIES.map((ff) => (
                    <option key={ff.value} value={ff.value}>{ff.label}</option>
                  ))}
                  {draft.defaultFontFamily &&
                    !CAD_FONT_FAMILIES.some((ff) => ff.value === draft.defaultFontFamily) && (
                      <option value={draft.defaultFontFamily}>Custom: {draft.defaultFontFamily}</option>
                    )}
                </select>
              </label>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn" onClick={() => handleApply(true)}>Apply to All Sheets</button>
          <button className="btn primary" onClick={() => handleApply(false)}>Apply to Sheet</button>
        </div>
      </div>
    </div>
  );
}
