import { useEffect, useState } from "react";
import { parseExcelClipboardToCustomTable } from "@/engine/tableClipboard";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import { CAD_FONT_FAMILIES, type CustomTable, type TableMergedCell } from "@/types/cad";

export interface TableEditorModalProps {
  tableId: string | null;
  onClose: () => void;
}

interface CellSelection {
  section: "header" | "body";
  anchorRow: number;
  anchorCol: number;
  focusRow: number;
  focusCol: number;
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
    extraHeaderRows: [],
    rows: [
      ["1", "", ""],
      ["2", "", ""],
    ],
    mergedCells: [],
    rowHeightMm: 5.5,
    fontSizeMm: 2.2,
    showTitle: true,
  };
}

function cloneTable(t: CustomTable): CustomTable {
  return {
    ...t,
    columns: t.columns.map((c) => ({ ...c })),
    extraHeaderRows: t.extraHeaderRows ? t.extraHeaderRows.map((r) => [...r]) : [],
    rows: t.rows.map((r) => [...r]),
    mergedCells: t.mergedCells ? t.mergedCells.map((m) => ({ ...m })) : [],
  };
}

function buildMergeLookup(
  merges: readonly TableMergedCell[],
  section: "header" | "body",
  rowCount: number,
  colCount: number
) {
  const anchorMap = new Map<string, TableMergedCell>();
  const covered = new Set<string>();
  for (const m of merges) {
    if (m.section !== section) continue;
    if (m.row < 0 || m.col < 0 || m.row >= rowCount || m.col >= colCount) continue;
    const rs = Math.max(1, Math.min(m.rowSpan, rowCount - m.row));
    const cs = Math.max(1, Math.min(m.colSpan, colCount - m.col));
    if (rs === 1 && cs === 1) continue;
    const key = `${m.row}:${m.col}`;
    if (covered.has(key)) continue;
    anchorMap.set(key, { section, row: m.row, col: m.col, rowSpan: rs, colSpan: cs });
    for (let dr = 0; dr < rs; dr++) {
      for (let dc = 0; dc < cs; dc++) {
        if (dr === 0 && dc === 0) continue;
        covered.add(`${m.row + dr}:${m.col + dc}`);
      }
    }
  }
  return { anchorMap, covered };
}

function normalizeSelRect(sel: CellSelection | null) {
  if (!sel) return null;
  return {
    section: sel.section,
    r0: Math.min(sel.anchorRow, sel.focusRow),
    r1: Math.max(sel.anchorRow, sel.focusRow),
    c0: Math.min(sel.anchorCol, sel.focusCol),
    c1: Math.max(sel.anchorCol, sel.focusCol),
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
    existing ? cloneTable(existing) : makeEmptyTable(activeSheetId)
  );
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);
  const [cellSel, setCellSel] = useState<CellSelection | null>(null);

  useEffect(() => {
    const found = tableId ? doc.customTables.find((t) => t.id === tableId) : undefined;
    if (found) {
      setDraft(cloneTable(found));
    } else {
      setDraft(makeEmptyTable(activeSheetId));
    }
    setPasteNotice(null);
    setCellSel(null);
  }, [tableId, activeSheetId, doc.customTables]);

  const extraHeaders = draft.extraHeaderRows ?? [];
  const merges = draft.mergedCells ?? [];
  const totalHeaderRows = extraHeaders.length + 1;
  const colCount = draft.columns.length;

  const headerLookup = buildMergeLookup(merges, "header", totalHeaderRows, colCount);
  const bodyLookup = buildMergeLookup(merges, "body", draft.rows.length, colCount);

  const selRect = normalizeSelRect(cellSel);
  const isCellSelected = (section: "header" | "body", r: number, c: number) => {
    if (!selRect || selRect.section !== section) return false;
    return r >= selRect.r0 && r <= selRect.r1 && c >= selRect.c0 && c <= selRect.c1;
  };
  const canMerge = Boolean(
    selRect && (selRect.r1 > selRect.r0 || selRect.c1 > selRect.c0)
  );
  const hasMergeInSel = Boolean(
    selRect &&
      merges.some(
        (m) =>
          m.section === selRect.section &&
          m.row <= selRect.r1 &&
          m.row + m.rowSpan - 1 >= selRect.r0 &&
          m.col <= selRect.c1 &&
          m.col + m.colSpan - 1 >= selRect.c0
      )
  );

  const handleCellClick = (
    e: React.MouseEvent,
    section: "header" | "body",
    row: number,
    col: number
  ) => {
    if (e.shiftKey && cellSel && cellSel.section === section) {
      setCellSel({ ...cellSel, focusRow: row, focusCol: col });
    } else {
      setCellSel({ section, anchorRow: row, anchorCol: col, focusRow: row, focusCol: col });
    }
  };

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
      fontFamily: draft.fontFamily,
      bold: draft.bold,
      italic: draft.italic,
      textColorRgba: draft.textColorRgba,
      textStylePresetId: draft.textStylePresetId,
      showTitle: draft.showTitle ?? true,
      extraHeaderRows: [],
      mergedCells: [],
    });
    setCellSel(null);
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

  const updateExtraHeaderCell = (hi: number, ci: number, value: string) => {
    setDraft((prev) => ({
      ...prev,
      extraHeaderRows: (prev.extraHeaderRows ?? []).map((row, rIdx) =>
        rIdx === hi ? row.map((cell, cIdx) => (cIdx === ci ? value : cell)) : row
      ),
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

  const addHeaderRow = () => {
    setDraft((prev) => {
      const shiftedMerges = (prev.mergedCells ?? []).map((m) =>
        m.section === "header" ? { ...m, row: m.row + 1 } : m
      );
      return {
        ...prev,
        extraHeaderRows: [prev.columns.map(() => ""), ...(prev.extraHeaderRows ?? [])],
        mergedCells: shiftedMerges,
      };
    });
    setCellSel(null);
    setPasteNotice("Added group header row — Shift-click cells in the top row and click Merge Cells.");
  };

  const removeExtraHeaderRow = (hi: number) => {
    setDraft((prev) => {
      const nextExtra = (prev.extraHeaderRows ?? []).filter((_, idx) => idx !== hi);
      const nextMerges = (prev.mergedCells ?? [])
        .filter((m) => {
          if (m.section !== "header") return true;
          return !(m.row <= hi && m.row + m.rowSpan - 1 >= hi);
        })
        .map((m) => (m.section === "header" && m.row > hi ? { ...m, row: m.row - 1 } : m));
      return { ...prev, extraHeaderRows: nextExtra, mergedCells: nextMerges };
    });
    setCellSel(null);
  };

  const handleMergeCells = () => {
    if (!selRect || !canMerge) return;
    setDraft((prev) => {
      const curExtra = prev.extraHeaderRows ?? [];
      const allHeaderMat = [...curExtra, prev.columns.map((c) => c.header)];
      const targetMat = selRect.section === "header" ? allHeaderMat : prev.rows;

      // Collect non-empty text from covered region into the top-left anchor
      const parts: string[] = [];
      for (let r = selRect.r0; r <= selRect.r1; r++) {
        for (let c = selRect.c0; c <= selRect.c1; c++) {
          const val = (targetMat[r]?.[c] ?? "").trim();
          if (val) parts.push(val);
        }
      }
      const mergedText = parts.join(" ");

      // Remove overlapping merges in this section
      const keptMerges = (prev.mergedCells ?? []).filter((m) => {
        if (m.section !== selRect.section) return true;
        const disjoint =
          m.row + m.rowSpan - 1 < selRect.r0 ||
          m.row > selRect.r1 ||
          m.col + m.colSpan - 1 < selRect.c0 ||
          m.col > selRect.c1;
        return disjoint;
      });
      keptMerges.push({
        section: selRect.section,
        row: selRect.r0,
        col: selRect.c0,
        rowSpan: selRect.r1 - selRect.r0 + 1,
        colSpan: selRect.c1 - selRect.c0 + 1,
      });

      if (selRect.section === "header") {
        const nextExtra = curExtra.map((r) => [...r]);
        const nextCols = prev.columns.map((c) => ({ ...c }));
        for (let r = selRect.r0; r <= selRect.r1; r++) {
          for (let c = selRect.c0; c <= selRect.c1; c++) {
            const val = r === selRect.r0 && c === selRect.c0 ? mergedText : "";
            if (r < nextExtra.length) nextExtra[r][c] = val;
            else nextCols[c].header = val;
          }
        }
        return { ...prev, extraHeaderRows: nextExtra, columns: nextCols, mergedCells: keptMerges };
      }

      const nextRows = prev.rows.map((r) => [...r]);
      for (let r = selRect.r0; r <= selRect.r1; r++) {
        for (let c = selRect.c0; c <= selRect.c1; c++) {
          nextRows[r][c] = r === selRect.r0 && c === selRect.c0 ? mergedText : "";
        }
      }
      return { ...prev, rows: nextRows, mergedCells: keptMerges };
    });
    setCellSel({
      section: selRect.section,
      anchorRow: selRect.r0,
      anchorCol: selRect.c0,
      focusRow: selRect.r0,
      focusCol: selRect.c0,
    });
  };

  const handleUnmergeCells = () => {
    if (!selRect) return;
    setDraft((prev) => ({
      ...prev,
      mergedCells: (prev.mergedCells ?? []).filter((m) => {
        if (m.section !== selRect.section) return true;
        const overlaps =
          m.row <= selRect.r1 &&
          m.row + m.rowSpan - 1 >= selRect.r0 &&
          m.col <= selRect.c1 &&
          m.col + m.colSpan - 1 >= selRect.c0;
        return !overlaps;
      }),
    }));
  };

  const addRow = () => {
    setDraft((prev) => ({
      ...prev,
      rows: [...prev.rows, prev.columns.map(() => "")],
    }));
  };

  const removeRow = (ri: number) => {
    setDraft((prev) => {
      if (prev.rows.length <= 1) return prev;
      const nextMerges = (prev.mergedCells ?? [])
        .filter((m) => {
          if (m.section !== "body") return true;
          return !(m.row <= ri && m.row + m.rowSpan - 1 >= ri);
        })
        .map((m) => (m.section === "body" && m.row > ri ? { ...m, row: m.row - 1 } : m));
      return {
        ...prev,
        rows: prev.rows.filter((_, idx) => idx !== ri),
        mergedCells: nextMerges,
      };
    });
    setCellSel(null);
  };

  const addCol = () => {
    setDraft((prev) => ({
      ...prev,
      columns: [
        ...prev.columns,
        { id: `c${prev.columns.length + 1}`, header: `COL ${prev.columns.length + 1}`, widthMm: 26 },
      ],
      extraHeaderRows: (prev.extraHeaderRows ?? []).map((r) => [...r, ""]),
      rows: prev.rows.map((r) => [...r, ""]),
    }));
  };

  const removeCol = (ci: number) => {
    setDraft((prev) => {
      if (prev.columns.length <= 1) return prev;
      const nextMerges = (prev.mergedCells ?? [])
        .filter((m) => !(m.col <= ci && m.col + m.colSpan - 1 >= ci))
        .map((m) => (m.col > ci ? { ...m, col: m.col - 1 } : m));
      return {
        ...prev,
        columns: prev.columns.filter((_, idx) => idx !== ci),
        extraHeaderRows: (prev.extraHeaderRows ?? []).map((r) => r.filter((_, idx) => idx !== ci)),
        rows: prev.rows.map((r) => r.filter((_, idx) => idx !== ci)),
        mergedCells: nextMerges,
      };
    });
    setCellSel(null);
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
          <button type="button" className="btn btn-mini" onClick={addHeaderRow} title="Add a group header row above column headers">
            + Header Row
          </button>
          <button type="button" className="btn btn-mini" onClick={addRow}>+ Row</button>
          <button type="button" className="btn btn-mini" onClick={addCol}>+ Column</button>
          <span className="toolbar-sep" />
          <button
            type="button"
            className="btn btn-mini btn-primary"
            disabled={!canMerge}
            onClick={handleMergeCells}
            title="Click a cell, then Shift-click another cell in the same section to select a range and merge"
          >
            Merge Cells
          </button>
          <button
            type="button"
            className="btn btn-mini"
            disabled={!hasMergeInSel}
            onClick={handleUnmergeCells}
            title="Split merged cell(s) in selection"
          >
            Unmerge
          </button>
          <span className="muted-hint">
            Tip: Click a cell, then <strong>Shift+Click</strong> another to merge headings or cells.
          </span>
        </div>

        <div className="table-grid-scroll">
          <table className="table-editor-grid">
            <thead>
              {extraHeaders.map((hRow, hi) => (
                <tr key={`eh-${hi}`} className="table-extra-header-row">
                  <th className="row-idx-col">H{hi + 1}</th>
                  {draft.columns.map((col, ci) => {
                    if (headerLookup.covered.has(`${hi}:${ci}`)) return null;
                    const span = headerLookup.anchorMap.get(`${hi}:${ci}`);
                    const sel = isCellSelected("header", hi, ci);
                    return (
                      <th
                        key={`eh-${hi}-${col.id}`}
                        colSpan={span?.colSpan ?? 1}
                        rowSpan={span?.rowSpan ?? 1}
                        className={`table-cell-selectable ${sel ? "cell-selected" : ""} ${span ? "cell-merged" : ""}`}
                        onClick={(e) => handleCellClick(e, "header", hi, ci)}
                      >
                        <input
                          value={hRow[ci] ?? ""}
                          onChange={(e) => updateExtraHeaderCell(hi, ci, e.target.value)}
                          placeholder={span ? "GROUP HEADING" : "Group…"}
                          style={{ textAlign: span ? "center" : "left", fontWeight: 700 }}
                        />
                      </th>
                    );
                  })}
                  <th className="row-del-col">
                    <button
                      type="button"
                      className="btn-icon"
                      title="Delete header row"
                      onClick={() => removeExtraHeaderRow(hi)}
                    >
                      ×
                    </button>
                  </th>
                </tr>
              ))}
              <tr>
                <th className="row-idx-col">#</th>
                {draft.columns.map((col, ci) => {
                  const mainHrIdx = extraHeaders.length;
                  if (headerLookup.covered.has(`${mainHrIdx}:${ci}`)) return null;
                  const span = headerLookup.anchorMap.get(`${mainHrIdx}:${ci}`);
                  const sel = isCellSelected("header", mainHrIdx, ci);
                  return (
                    <th
                      key={col.id}
                      colSpan={span?.colSpan ?? 1}
                      rowSpan={span?.rowSpan ?? 1}
                      className={`table-cell-selectable ${sel ? "cell-selected" : ""} ${span ? "cell-merged" : ""}`}
                      onClick={(e) => handleCellClick(e, "header", mainHrIdx, ci)}
                    >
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
                  );
                })}
                <th className="row-del-col" />
              </tr>
            </thead>
            <tbody>
              {draft.rows.map((row, ri) => (
                <tr key={ri}>
                  <td className="row-idx-col">{ri + 1}</td>
                  {draft.columns.map((col, ci) => {
                    if (bodyLookup.covered.has(`${ri}:${ci}`)) return null;
                    const span = bodyLookup.anchorMap.get(`${ri}:${ci}`);
                    const sel = isCellSelected("body", ri, ci);
                    return (
                      <td
                        key={col.id}
                        colSpan={span?.colSpan ?? 1}
                        rowSpan={span?.rowSpan ?? 1}
                        className={`table-cell-selectable ${sel ? "cell-selected" : ""} ${span ? "cell-merged" : ""}`}
                        onClick={(e) => handleCellClick(e, "body", ri, ci)}
                      >
                        <textarea
                          rows={2}
                          value={row[ci] ?? ""}
                          onChange={(e) => updateCell(ri, ci, e.target.value)}
                        />
                      </td>
                    );
                  })}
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
