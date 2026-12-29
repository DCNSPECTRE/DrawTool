import { useEffect, useState } from "react";
import { parseExcelClipboardToCustomTable } from "@/engine/tableClipboard";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import { CAD_FONT_FAMILIES, type CustomTable } from "@/types/cad";

export interface TableEditorModalProps {
  tableId: string | null;
  onClose: () => void;
}

function makeEmptyTable(sheetId: string): CustomTable {
  return {
    id: `tbl-${Date.now().toString(36)}`,
    sheetId,
    title: "EQUIPMENT DESIGNATION",
    originMm: { x: 40, y: 36 },
    columns: [
      { id: "c1", header: "ITEM", widthMm: 16 },
      { id: "c2", header: "PART NUMBER", widthMm: 36 },
      { id: "c3", header: "DESCRIPTION", widthMm: 62 },
    ],
    rows: [
      ["1", "", ""],
      ["2", "", ""],
    ],
    rowHeightMm: 5.5,
    fontSizeMm: 2.2,
    showTitle: true,
  };
}

export function TableEditorModal({ tableId, onClose }: TableEditorModalProps) {
  const doc = useDocumentStore((s) => s.doc);
  const upsertCustomTable = useDocumentStore((s) => s.upsertCustomTable);
  const deleteCustomTable = useDocumentStore((s) => s.deleteCustomTable);
  const setSelection = useViewportStore((s) => s.setSelection);
  const setStatusMessage = useViewportStore((s) => s.setStatusMessage);

  const existing = tableId ? doc.customTables.find((t) => t.id === tableId) : undefined;
  const activeSheetId = doc.activeSheetId || doc.sheets[0]?.id || "sheet-1";

  const [draft, setDraft] = useState<CustomTable>(() =>
    existing
      ? {
          ...existing,
          columns: existing.columns.map((c) => ({ ...c })),
          rows: existing.rows.map((r) => [...r]),
        }
      : makeEmptyTable(activeSheetId)
  );
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);

  useEffect(() => {
    const found = tableId ? doc.customTables.find((t) => t.id === tableId) : undefined;
    if (found) {
      setDraft({
        ...found,
        columns: found.columns.map((c) => ({ ...c })),
        rows: found.rows.map((r) => [...r]),
      });
    } else {
      setDraft(makeEmptyTable(activeSheetId));
    }
    setPasteNotice(null);
  }, [tableId, activeSheetId, doc.customTables]);

  const applyClipboardText = (raw: string) => {
    const parsed = parseExcelClipboardToCustomTable(
      raw,
      draft.sheetId,
      draft.originMm,
      draft.title || "Custom Table"
    );
    if (!parsed) {
      setPasteNotice("No tabular data detected. Copy cells from Excel, Sheets, or CSV.");
      return;
    }
    setDraft({
      ...parsed,
      id: draft.id,
      originMm: { ...draft.originMm },
      fontSizeMm: draft.fontSizeMm ?? parsed.fontSizeMm,
      showTitle: draft.showTitle ?? true,
    });
    setPasteNotice(`Imported ${parsed.rows.length} rows × ${parsed.columns.length} columns.`);
  };

  const handleReadClipboardButton = async () => {
    try {
      const text = await navigator.clipboard.readText();
      applyClipboardText(text);
    } catch {
      setPasteNotice("Clipboard permission unavailable — click the paste box below and press Ctrl+V / Cmd+V.");
    }
  };

  const updateCol = (ci: number, patch: { header?: string; widthMm?: number }) => {
    setDraft((prev) => ({
      ...prev,
      columns: prev.columns.map((c, idx) => (idx === ci ? { ...c, ...patch } : c)),
    }));
  };

  const updateCell = (ri: number, ci: number, value: string) => {
    setDraft((prev) => ({
      ...prev,
      rows: prev.rows.map((r, rIdx) =>
        rIdx === ri ? r.map((cell, cIdx) => (cIdx === ci ? value : cell)) : r
      ),
    }));
  };

  const addRow = () => {
    setDraft((prev) => ({
      ...prev,
      rows: [...prev.rows, prev.columns.map(() => "")],
    }));
  };

  const removeRow = (ri: number) => {
    setDraft((prev) => ({
      ...prev,
      rows: prev.rows.length > 1 ? prev.rows.filter((_, idx) => idx !== ri) : prev.rows,
    }));
  };

  const addCol = () => {
    setDraft((prev) => ({
      ...prev,
      columns: [
        ...prev.columns,
        { id: `c${prev.columns.length + 1}`, header: `COL ${prev.columns.length + 1}`, widthMm: 26 },
      ],
      rows: prev.rows.map((r) => [...r, ""]),
    }));
  };

  const removeCol = (ci: number) => {
    setDraft((prev) => {
      if (prev.columns.length <= 1) return prev;
      return {
        ...prev,
        columns: prev.columns.filter((_, idx) => idx !== ci),
        rows: prev.rows.map((r) => r.filter((_, idx) => idx !== ci)),
      };
    });
  };

  const handleSave = () => {
    upsertCustomTable(draft);
    setSelection({ kind: "custom_table", id: draft.id });
    setStatusMessage(`Saved table "${draft.title || "Custom Table"}"`);
    onClose();
  };

  const handleDelete = () => {
    if (existing) {
      deleteCustomTable(existing.id);
      setStatusMessage(`Deleted table "${existing.title || "Custom Table"}"`);
    }
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card table-editor-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span>{existing ? "Edit Custom Table" : "Paste / Create Excel Table"}</span>
          <button className="btn-icon" onClick={onClose}>×</button>
        </div>

        <div className="table-paste-banner">
          <textarea
            className="table-paste-drop"
            rows={2}
            placeholder="Paste cells directly from Excel / Google Sheets / CSV here (Ctrl+V / Cmd+V)…"
            onPaste={(e) => {
              const txt = e.clipboardData.getData("text/plain");
              if (txt.trim()) {
                e.preventDefault();
                applyClipboardText(txt);
              }
            }}
            onChange={(e) => {
              const v = e.target.value;
              if (v.includes("\t") && v.includes("\n")) {
                applyClipboardText(v);
                e.target.value = "";
              }
            }}
          />
          <button type="button" className="btn btn-primary btn-mini" onClick={handleReadClipboardButton}>
            Paste from Clipboard
          </button>
        </div>
        {pasteNotice && <div className="table-paste-notice">{pasteNotice}</div>}

        <div className="table-meta-row">
          <label className="dialog-field grow">
            <span>Table Title</span>
            <input
              value={draft.title ?? ""}
              onChange={(e) => setDraft((p) => ({ ...p, title: e.target.value }))}
            />
          </label>
          <label className="dialog-check">
            <input
              type="checkbox"
              checked={draft.showTitle !== false}
              onChange={(e) => setDraft((p) => ({ ...p, showTitle: e.target.checked }))}
            />
            Show Title
          </label>
          <label className="dialog-field small">
            <span>Font (mm)</span>
            <input
              type="number"
              step={0.2}
              min={1.4}
              max={6}
              value={draft.fontSizeMm ?? 2.2}
              onChange={(e) =>
                setDraft((p) => ({
                  ...p,
                  fontSizeMm: Math.max(1.4, Math.min(6, Number(e.target.value) || 2.2)),
                }))
              }
            />
          </label>
          <label className="dialog-field">
            <span>Font Family</span>
            <select
              value={draft.fontFamily ?? ""}
              onChange={(e) =>
                setDraft((p) => ({ ...p, fontFamily: e.target.value || undefined }))
              }
            >
              <option value="">Table Default</option>
              {CAD_FONT_FAMILIES.map((ff) => (
                <option key={ff.value} value={ff.value}>
                  {ff.label}
                </option>
              ))}
              {draft.fontFamily &&
                !CAD_FONT_FAMILIES.some((ff) => ff.value === draft.fontFamily) && (
                  <option value={draft.fontFamily}>Custom: {draft.fontFamily}</option>
                )}
            </select>
          </label>
          <label className="dialog-field">
            <span>Preset</span>
            <select
              value={draft.textStylePresetId ?? ""}
              onChange={(e) => {
                const pid = e.target.value;
                if (!pid) {
                  setDraft((p) => ({ ...p, textStylePresetId: undefined }));
                  return;
                }
                const preset = doc.textSettings.presets.find((pr) => pr.id === pid);
                if (!preset) return;
                setDraft((p) => ({
                  ...p,
                  textStylePresetId: pid,
                  fontFamily: preset.style.fontFamily,
                  fontSizeMm: preset.style.fontSizeMm,
                  bold: preset.style.bold,
                  italic: preset.style.italic,
                  textColorRgba: preset.style.colorRgba,
                }));
              }}
            >
              <option value="">None</option>
              {doc.textSettings.presets.map((pr) => (
                <option key={pr.id} value={pr.id}>
                  {pr.name}
                </option>
              ))}
            </select>
          </label>
          <div className="style-toggle-row" style={{ alignSelf: "end" }}>
            <button
              type="button"
              className={`style-toggle-btn ${draft.bold ? "active" : ""}`}
              title="Bold"
              onClick={() => setDraft((p) => ({ ...p, bold: !p.bold }))}
            >
              <strong>B</strong>
            </button>
            <button
              type="button"
              className={`style-toggle-btn ${draft.italic ? "active" : ""}`}
              title="Italic"
              onClick={() => setDraft((p) => ({ ...p, italic: !p.italic }))}
            >
              <em>I</em>
            </button>
          </div>
        </div>

        <div className="table-toolbar-row">
          <button type="button" className="btn btn-mini" onClick={addRow}>+ Row</button>
          <button type="button" className="btn btn-mini" onClick={addCol}>+ Column</button>
          <span className="muted-hint">
            Multi-line cells wrap automatically inside each column width on sheet &amp; PDF.
          </span>
        </div>

        <div className="table-grid-scroll">
          <table className="table-editor-grid">
            <thead>
              <tr>
                <th className="row-idx-col">#</th>
                {draft.columns.map((col, ci) => (
                  <th key={col.id}>
                    <div className="col-head-edit">
                      <input
                        value={col.header}
                        onChange={(e) => updateCol(ci, { header: e.target.value })}
                        placeholder={`COL ${ci + 1}`}
                      />
                      <div className="col-head-sub">
                        <input
                          type="number"
                          min={8}
                          max={160}
                          step={1}
                          title="Column width (mm)"
                          value={col.widthMm}
                          onChange={(e) =>
                            updateCol(ci, { widthMm: Math.max(8, Number(e.target.value) || 24) })
                          }
                        />
                        <span>mm</span>
                        {draft.columns.length > 1 && (
                          <button type="button" className="btn-icon" title="Remove column" onClick={() => removeCol(ci)}>
                            ×
                          </button>
                        )}
                      </div>
                    </div>
                  </th>
                ))}
                <th className="row-del-col" />
              </tr>
            </thead>
            <tbody>
              {draft.rows.map((row, ri) => (
                <tr key={ri}>
                  <td className="row-idx-col">{ri + 1}</td>
                  {draft.columns.map((col, ci) => (
                    <td key={col.id}>
                      <textarea
                        rows={2}
                        value={row[ci] ?? ""}
                        onChange={(e) => updateCell(ri, ci, e.target.value)}
                      />
                    </td>
                  ))}
                  <td className="row-del-col">
                    {draft.rows.length > 1 && (
                      <button type="button" className="btn-icon" title="Delete row" onClick={() => removeRow(ri)}>
                        ×
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="modal-footer">
          {existing ? (
            <button type="button" className="btn danger" onClick={handleDelete}>
              Delete Table
            </button>
          ) : (
            <span />
          )}
          <div className="modal-footer-right">
            <button type="button" className="btn" onClick={onClose}>Cancel</button>
            <button type="button" className="btn btn-primary" onClick={handleSave}>
              Save Table
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
