import { useEffect, useMemo, useRef, useState } from "react";
import { alignBalloonsMagnetically } from "@/engine/balloonLayout";
import {
  bomTableToCsv,
  buildBomTable,
  buildBomWithNodeIndex,
  getBomOverrideKey,
  syncBalloonsWithBom,
} from "@/engine/bomGenerator";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import type { BomRow, BomTableColumn, CustomTable } from "@/types/cad";

const BOM_ROW_HEIGHT = 36;
const BOM_OVERSCAN = 10;
const BOM_VIRTUALIZE_THRESHOLD = 100;

const DEFAULT_BOM_COLUMNS: BomTableColumn[] = [
  { key: "itemNumber", header: "ITEM", widthMm: 14 },
  { key: "partNumber", header: "PART NO.", widthMm: 34 },
  { key: "description", header: "DESCRIPTION", widthMm: 48 },
  { key: "material", header: "MATERIAL", widthMm: 30 },
  { key: "quantity", header: "QTY", widthMm: 14 },
  { key: "massKg", header: "MASS", widthMm: 18 },
];

export interface BomTablePanelProps {
  onEditTable?: (tableId: string) => void;
  onNewExcelTable?: () => void;
}

export function BomTablePanel({ onEditTable, onNewExcelTable }: BomTablePanelProps = {}) {
  const doc = useDocumentStore((s) => s.doc);
  const setBomOverride = useDocumentStore((s) => s.setBomOverride);
  const upsertBomTable = useDocumentStore((s) => s.upsertBomTable);
  const upsertCustomTable = useDocumentStore((s) => s.upsertCustomTable);
  const updateCustomTable = useDocumentStore((s) => s.updateCustomTable);
  const deleteCustomTable = useDocumentStore((s) => s.deleteCustomTable);
  const renumberBalloons = useDocumentStore((s) => s.renumberBalloons);
  const updateBalloon = useDocumentStore((s) => s.updateBalloon);

  const setSelectedEntityId = useViewportStore((s) => s.setSelectedEntityId);
  const setSelection = useViewportStore((s) => s.setSelection);
  const setHighlightedNodeIds = useViewportStore((s) => s.setHighlightedNodeIds);
  const setStatusMessage = useViewportStore((s) => s.setStatusMessage);
  const setWorkspaceMode = useViewportStore((s) => s.setWorkspaceMode);

  const [subTab, setSubTab] = useState<"bom" | "tables">("bom");
  const [respectHidden, setRespectHidden] = useState(false);
  const [editingNodeId, setEditingNodeId] = useState<number | null>(null);
  const [editPartNumber, setEditPartNumber] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editMaterial, setEditMaterial] = useState("");
  const [bomColumns, setBomColumns] = useState<BomTableColumn[]>(DEFAULT_BOM_COLUMNS);
  const [showColEditor, setShowColEditor] = useState(false);
  const [newColName, setNewColName] = useState("");
  const [selectedTableId, setSelectedTableId] = useState<string | null>(null);
  const bomListRef = useRef<HTMLDivElement | null>(null);
  const [bomScrollTop, setBomScrollTop] = useState(0);
  const [bomListHeight, setBomListHeight] = useState(320);

  useEffect(() => {
    const el = bomListRef.current;
    if (!el) return;
    setBomListHeight(el.clientHeight || 320);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setBomListHeight(Math.max(entry.contentRect.height, BOM_ROW_HEIGHT));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [subTab]);

  const bom = useMemo(
    () =>
      buildBomWithNodeIndex(doc.xcafNodes, doc.bomOverrides, {
        respectHiddenNodes: respectHidden,
        hiddenNodeIds: doc.hiddenNodeIds,
      }),
    [doc.xcafNodes, doc.bomOverrides, doc.hiddenNodeIds, respectHidden]
  );

  const totalMassKg = useMemo(
    () => bom.rows.reduce((sum, r) => sum + r.massKg, 0),
    [bom.rows]
  );

  const handlePlaceOnSheet = () => {
    const activeSheet =
      doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
    if (!activeSheet) return;
    const totalW = bomColumns.reduce((a, c) => a + c.widthMm, 0);
    const originX = Math.max(24, activeSheet.widthMm - totalW - 16);
    const originY = Math.max(70, activeSheet.heightMm - 16 - (bom.rows.length + 1) * 6.5);
    const table = buildBomTable(activeSheet.id, { x: originX, y: originY }, bom.rows);
    table.columns = bomColumns.map((c) => ({ ...c }));
    table.columnWidthsMm = bomColumns.map((c) => c.widthMm);
    upsertBomTable(table);
    setWorkspaceMode("sheet", activeSheet.id);
    setStatusMessage(
      `Placed BOM table (${bom.rows.length} rows, ${bomColumns.length} cols) on ${activeSheet.number}`
    );
  };

  const handleAddBomColumn = () => {
    const clean = newColName.trim();
    if (!clean) return;
    setBomColumns((prev) => [
      ...prev,
      { key: clean, header: clean.toUpperCase(), widthMm: 28 },
    ]);
    setNewColName("");
  };

  const createPresetTable = (preset: "blank" | "revision" | "equipment") => {
    const activeSheet =
      doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
    if (!activeSheet) return;
    const id = `tbl-${Date.now().toString(36)}`;
    const tableOrigin = {
      x: 165,
      y: Math.max(18, (activeSheet.titleBlock.marginBottomMm ?? 10) + 8),
    };
    let table: CustomTable;
    if (preset === "revision") {
      table = {
        id,
        sheetId: activeSheet.id,
        title: "Revision History",
        originMm: tableOrigin,
        columns: [
          { id: "rev", header: "REV", widthMm: 16 },
          { id: "date", header: "DATE", widthMm: 28 },
          { id: "by", header: "BY", widthMm: 24 },
          { id: "desc", header: "DESCRIPTION", widthMm: 64 },
        ],
        rows: [["A", new Date().toISOString().slice(0, 10), "ENG", "Initial release"]],
        rowHeightMm: 6.5,
      };
    } else if (preset === "equipment") {
      table = {
        id,
        sheetId: activeSheet.id,
        title: "Equipment Schedule",
        originMm: tableOrigin,
        columns: [
          { id: "tag", header: "TAG", widthMm: 22 },
          { id: "equip", header: "EQUIPMENT", widthMm: 46 },
          { id: "pwr", header: "POWER", widthMm: 24 },
          { id: "notes", header: "NOTES", widthMm: 44 },
        ],
        rows: [
          ["EQ-01", "Drive Unit", "5.5 kW", ""],
          ["EQ-02", "Control Panel", "400V 3P", ""],
        ],
        rowHeightMm: 6.5,
      };
    } else {
      table = {
        id,
        sheetId: activeSheet.id,
        title: "Custom Table",
        originMm: tableOrigin,
        columns: [
          { id: "c1", header: "COL 1", widthMm: 30 },
          { id: "c2", header: "COL 2", widthMm: 40 },
          { id: "c3", header: "COL 3", widthMm: 35 },
        ],
        rows: [["", "", ""]],
        rowHeightMm: 6.5,
      };
    }
    upsertCustomTable(table);
    setSelectedTableId(id);
    setSelection({ kind: "custom_table", id });
    setWorkspaceMode("sheet", activeSheet.id);
    setStatusMessage(`Placed "${table.title}" on ${activeSheet.number}`);
  };

  const handleSyncBalloons = () => {
    const updates = syncBalloonsWithBom(doc.balloons, bom);
    if (updates.length > 0) {
      renumberBalloons(updates);
      setStatusMessage(`Renumbered ${updates.length} balloon(s) to match BOM`);
    } else {
      setStatusMessage("All balloons match current BOM item numbers");
    }
  };

  const handleAlignBalloons = (orientation: "horizontal" | "vertical") => {
    if (doc.balloons.length < 2) return;
    const aligned = alignBalloonsMagnetically(doc.balloons, orientation);
    for (const u of aligned) {
      updateBalloon(u.id, {
        bubbleCenterMm: u.bubbleCenterMm,
        magneticLineId: u.magneticLineId,
      });
    }
    setStatusMessage(`Aligned ${aligned.length} balloons ${orientation}ly`);
  };

  const handleCopyCsv = async () => {
    const csv = bomTableToCsv(bom.rows);
    try {
      await navigator.clipboard.writeText(csv);
      setStatusMessage(`Copied BOM CSV (${bom.rows.length} rows) to clipboard`);
    } catch {
      setStatusMessage(`BOM CSV ready (${csv.length} bytes)`);
    }
  };

  const startEdit = (row: BomRow) => {
    setEditingNodeId(row.xcafNodeId);
    setEditPartNumber(row.partNumber);
    setEditDescription(row.description);
    setEditMaterial(row.material);
  };

  const saveEdit = (row: BomRow) => {
    const node = doc.xcafNodes.find((n) => n.nodeId === row.xcafNodeId);
    if (!node) return;
    const key = getBomOverrideKey(node);
    const existing = doc.bomOverrides[key];
    setBomOverride(key, {
      ...existing,
      xcafNodePath: key,
      partNumber: editPartNumber.trim() || undefined,
      description: editDescription.trim() || undefined,
      material: editMaterial.trim() || undefined,
    });
    setEditingNodeId(null);
  };

  const activeTable =
    doc.customTables.find((t) => t.id === selectedTableId) ?? doc.customTables[0] ?? null;

  return (
    <aside className="panel bom-panel">
      <div className="subtab-bar">
        <button
          type="button"
          className={`subtab-btn ${subTab === "bom" ? "active" : ""}`}
          onClick={() => setSubTab("bom")}
        >
          BOM ({bom.rows.length})
        </button>
        <button
          type="button"
          className={`subtab-btn ${subTab === "tables" ? "active" : ""}`}
          onClick={() => setSubTab("tables")}
        >
          Custom Tables ({doc.customTables.length})
        </button>
      </div>

      {subTab === "bom" ? (
        <>
          <div className="panel-header-row">
            <span className="panel-header">BOM ({bom.rows.length})</span>
            <div className="panel-actions">
              <button
                className="btn-mini"
                onClick={() => setShowColEditor((v) => !v)}
                title="Customize BOM columns"
              >
                Cols
              </button>
              <button
                className="btn-mini"
                onClick={handlePlaceOnSheet}
                title="Place or update BOM table on active sheet"
              >
                Place
              </button>
              <button
                className="btn-mini"
                onClick={handleSyncBalloons}
                title="Sync balloon item numbers with BOM"
              >
                Sync #
              </button>
              <button
                className="btn-mini"
                onClick={() => void handleCopyCsv()}
                title="Copy BOM as CSV"
              >
                CSV
              </button>
            </div>
          </div>

          {showColEditor && (
            <div className="bom-col-editor">
              {bomColumns.map((col, ci) => (
                <div key={`${col.key}-${ci}`} className="bom-col-chip">
                  <input
                    value={col.header}
                    onChange={(e) =>
                      setBomColumns((prev) =>
                        prev.map((c, i) => (i === ci ? { ...c, header: e.target.value } : c))
                      )
                    }
                    title={`Column key: ${col.key}`}
                  />
                  {bomColumns.length > 1 && (
                    <button
                      type="button"
                      className="btn-mini"
                      onClick={() =>
                        setBomColumns((prev) => prev.filter((_, i) => i !== ci))
                      }
                      title="Remove column"
                    >
                      ×
                    </button>
                  )}
                </div>
              ))}
              <div className="bom-col-add">
                <input
                  placeholder="New column key..."
                  value={newColName}
                  onChange={(e) => setNewColName(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleAddBomColumn()}
                />
                <button type="button" className="btn-mini" onClick={handleAddBomColumn}>
                  + Col
                </button>
              </div>
            </div>
          )}

          <div className="bom-toolbar">
            <label className="checkbox-row compact">
              <input
                type="checkbox"
                checked={respectHidden}
                onChange={(e) => setRespectHidden(e.target.checked)}
              />
              Visible only
            </label>
            <div className="panel-actions">
              <button
                className="btn-mini"
                disabled={doc.balloons.length < 2}
                onClick={() => handleAlignBalloons("horizontal")}
                title="Magnetically align balloons horizontally"
              >
                Align H
              </button>
              <button
                className="btn-mini"
                disabled={doc.balloons.length < 2}
                onClick={() => handleAlignBalloons("vertical")}
                title="Magnetically align balloons vertically"
              >
                Align V
              </button>
            </div>
          </div>

          <div
            ref={bomListRef}
            className="bom-list"
            onScroll={(e) => setBomScrollTop(e.currentTarget.scrollTop)}
          >
            {bom.rows.length === 0 ? (
              <div className="empty-hint">No leaf parts available for BOM.</div>
            ) : (
              (() => {
                const virtualize = bom.rows.length > BOM_VIRTUALIZE_THRESHOLD;
                const startIdx = virtualize
                  ? Math.max(0, Math.floor(bomScrollTop / BOM_ROW_HEIGHT) - BOM_OVERSCAN)
                  : 0;
                const endIdx = virtualize
                  ? Math.min(
                      bom.rows.length,
                      Math.ceil((bomScrollTop + bomListHeight) / BOM_ROW_HEIGHT) + BOM_OVERSCAN
                    )
                  : bom.rows.length;
                const padTop = virtualize ? startIdx * BOM_ROW_HEIGHT : 0;
                const padBottom = virtualize ? Math.max(0, (bom.rows.length - endIdx) * BOM_ROW_HEIGHT) : 0;
                const rowsToRender = virtualize ? bom.rows.slice(startIdx, endIdx) : bom.rows;
                return (
              <table className="bom-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Part No.</th>
                    <th>Qty</th>
                    <th>kg</th>
                  </tr>
                </thead>
                <tbody>
                  {padTop > 0 && (
                    <tr aria-hidden="true">
                      <td colSpan={4} style={{ height: padTop, padding: 0, border: 0 }} />
                    </tr>
                  )}
                  {rowsToRender.map((row) => {
                    const isEditing = editingNodeId === row.xcafNodeId;
                    return (
                      <tr
                        key={row.itemNumber}
                        className="bom-row"
                        onClick={() => {
                          setSelectedEntityId(row.xcafNodeId);
                          setHighlightedNodeIds([row.xcafNodeId]);
                        }}
                        onDoubleClick={() => startEdit(row)}
                        title={`${row.partNumber} | ${row.description || "—"} | ${row.material || "—"} (double-click to override)`}
                      >
                        <td>{row.itemNumber}</td>
                        <td>
                          {isEditing ? (
                            <div className="bom-edit-box" onClick={(e) => e.stopPropagation()}>
                              <input
                                value={editPartNumber}
                                placeholder="Part #"
                                onChange={(e) => setEditPartNumber(e.target.value)}
                              />
                              <input
                                value={editDescription}
                                placeholder="Description"
                                onChange={(e) => setEditDescription(e.target.value)}
                              />
                              <input
                                value={editMaterial}
                                placeholder="Material"
                                onChange={(e) => setEditMaterial(e.target.value)}
                              />
                              <div className="bom-edit-actions">
                                <button className="btn-mini" onClick={() => saveEdit(row)}>
                                  Save
                                </button>
                                <button
                                  className="btn-mini"
                                  onClick={() => setEditingNodeId(null)}
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="bom-cell-main">
                              <span className="bom-pn">{row.partNumber}</span>
                              {(row.material || row.description) && (
                                <span className="bom-sub">
                                  {[row.material, row.description].filter(Boolean).join(" · ")}
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="num">{row.quantity}</td>
                        <td className="num">{row.massKg.toFixed(1)}</td>
                      </tr>
                    );
                  })}
                  {padBottom > 0 && (
                    <tr aria-hidden="true">
                      <td colSpan={4} style={{ height: padBottom, padding: 0, border: 0 }} />
                    </tr>
                  )}
                </tbody>
              </table>
                );
              })()
            )}
          </div>

          <div className="panel-footer-meta">
            Total Mass: {totalMassKg.toFixed(2)} kg · Balloons: {doc.balloons.length}
          </div>
        </>
      ) : (
        <div className="custom-tables-pane">
          <div className="panel-header-row">
            <span className="panel-header">Presets</span>
            <div className="panel-actions">
              <button className="btn-mini" onClick={() => createPresetTable("blank")}>
                + Blank
              </button>
              <button className="btn-mini" onClick={() => createPresetTable("revision")}>
                + Revision
              </button>
              <button className="btn-mini" onClick={() => createPresetTable("equipment")}>
                + Equipment
              </button>
              <button
                type="button"
                className="btn-mini"
                onClick={() => onNewExcelTable?.()}
                title="Paste Excel / Google Sheets / CSV cells into a new table"
              >
                Paste Excel
              </button>
            </div>
          </div>

          {doc.customTables.length === 0 ? (
            <div className="empty-hint">Add a preset table or paste from Excel to place and edit it on the sheet.</div>
          ) : (
            <>
              <div className="panel-actions" style={{ flexWrap: "wrap", padding: "0 6px" }}>
                {doc.customTables.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className={`btn-mini ${activeTable?.id === t.id ? "active" : ""}`}
                    onClick={() => {
                      setSelectedTableId(t.id);
                      setSelection({ kind: "custom_table", id: t.id });
                    }}
                  >
                    {t.title}
                  </button>
                ))}
              </div>
              {activeTable && (
                <div className="custom-table-editor">
                  <div className="bom-col-add">
                    <input
                      value={activeTable.title}
                      onChange={(e) => updateCustomTable(activeTable.id, { title: e.target.value })}
                      placeholder="Table title"
                    />
                    <button
                      type="button"
                      className="btn-mini"
                      onClick={() => onEditTable?.(activeTable.id)}
                      title="Open full Table Editor & Excel Paste modal"
                    >
                      Edit Grid…
                    </button>
                    <button
                      type="button"
                      className="btn-mini"
                      onClick={() =>
                        updateCustomTable(activeTable.id, {
                          rows: [
                            ...activeTable.rows,
                            activeTable.columns.map(() => ""),
                          ],
                        })
                      }
                    >
                      + Row
                    </button>
                    <button
                      type="button"
                      className="btn-mini"
                      onClick={() => {
                        const cid = `c${Date.now().toString(36).slice(-3)}`;
                        updateCustomTable(activeTable.id, {
                          columns: [
                            ...activeTable.columns,
                            { id: cid, header: `COL ${activeTable.columns.length + 1}`, widthMm: 30 },
                          ],
                          rows: activeTable.rows.map((r) => [...r, ""]),
                        });
                      }}
                    >
                      + Col
                    </button>
                    <button
                      type="button"
                      className="btn-mini danger"
                      onClick={() => {
                        deleteCustomTable(activeTable.id);
                        setSelectedTableId(null);
                        setSelection(null);
                      }}
                    >
                      Del
                    </button>
                  </div>
                  <div className="custom-grid-scroll">
                    <table className="custom-edit-grid">
                      <thead>
                        <tr>
                          {activeTable.columns.map((col, ci) => (
                            <th key={col.id}>
                              <input
                                value={col.header}
                                onChange={(e) =>
                                  updateCustomTable(activeTable.id, {
                                    columns: activeTable.columns.map((c, i) =>
                                      i === ci ? { ...c, header: e.target.value } : c
                                    ),
                                  })
                                }
                              />
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {activeTable.rows.map((row, ri) => (
                          <tr key={ri}>
                            {activeTable.columns.map((col, ci) => (
                              <td key={col.id}>
                                <input
                                  value={row[ci] ?? ""}
                                  onChange={(e) =>
                                    updateCustomTable(activeTable.id, {
                                      rows: activeTable.rows.map((r, rIdx) =>
                                        rIdx === ri
                                          ? r.map((v, cIdx) => (cIdx === ci ? e.target.value : v))
                                          : r
                                      ),
                                    })
                                  }
                                />
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </aside>
  );
}
