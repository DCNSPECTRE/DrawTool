import { useMemo, useState } from "react";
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
import type { BomRow } from "@/types/cad";

export function BomTablePanel() {
  const doc = useDocumentStore((s) => s.doc);
  const setBomOverride = useDocumentStore((s) => s.setBomOverride);
  const upsertBomTable = useDocumentStore((s) => s.upsertBomTable);
  const renumberBalloons = useDocumentStore((s) => s.renumberBalloons);
  const updateBalloon = useDocumentStore((s) => s.updateBalloon);

  const setSelectedEntityId = useViewportStore((s) => s.setSelectedEntityId);
  const setHighlightedNodeIds = useViewportStore((s) => s.setHighlightedNodeIds);
  const setStatusMessage = useViewportStore((s) => s.setStatusMessage);

  const [respectHidden, setRespectHidden] = useState(false);
  const [editingNodeId, setEditingNodeId] = useState<number | null>(null);
  const [editPartNumber, setEditPartNumber] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editMaterial, setEditMaterial] = useState("");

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
    const originX = Math.max(24, activeSheet.widthMm - 180 - 16);
    const originY = Math.max(70, activeSheet.heightMm - 16 - (bom.rows.length + 1) * 6.5);
    const table = buildBomTable(activeSheet.id, { x: originX, y: originY }, bom.rows);
    upsertBomTable(table);
    setStatusMessage(`Placed BOM table (${bom.rows.length} rows) on ${activeSheet.number}`);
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

  return (
    <aside className="panel bom-panel">
      <div className="panel-header-row">
        <span className="panel-header">BOM ({bom.rows.length})</span>
        <div className="panel-actions">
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

      <div className="bom-list">
        {bom.rows.length === 0 ? (
          <div className="empty-hint">No leaf parts available for BOM.</div>
        ) : (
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
              {bom.rows.map((row) => {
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
            </tbody>
          </table>
        )}
      </div>

      <div className="panel-footer-meta">
        Total Mass: {totalMassKg.toFixed(2)} kg · Balloons: {doc.balloons.length}
      </div>
    </aside>
  );
}
