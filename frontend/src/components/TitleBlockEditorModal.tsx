import { useEffect, useState } from "react";
import { formatScaleRatio } from "@/engine/viewPresets";
import { useDocumentStore } from "@/store/documentStore";
import { resolveTitleBlockTokens, type TitleBlockField } from "@/types/cad";

export interface TitleBlockEditorModalProps {
  open: boolean;
  onClose: () => void;
}

export function TitleBlockEditorModal({ open, onClose }: TitleBlockEditorModalProps) {
  const doc = useDocumentStore((s) => s.doc);
  const updateDocumentMetadata = useDocumentStore((s) => s.updateDocumentMetadata);
  const updateSheet = useDocumentStore((s) => s.updateSheet);
  const updateTitleBlock = useDocumentStore((s) => s.updateTitleBlock);

  const activeSheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const activeView = doc.views.find((v) => v.id === doc.activeViewId) ?? doc.views[0];

  const [projectName, setProjectName] = useState(doc.projectName);
  const [author, setAuthor] = useState(doc.author);
  const [revision, setRevision] = useState(doc.revision);
  const [dateIso, setDateIso] = useState(doc.documentDateIso);
  const [sheetNumber, setSheetNumber] = useState(activeSheet?.number ?? "S-101");
  const [sheetName, setSheetName] = useState(activeSheet?.name ?? "Sheet 1");
  const [zoneCols, setZoneCols] = useState(activeSheet?.titleBlock.zoneColumns ?? 8);
  const [zoneRows, setZoneRows] = useState(activeSheet?.titleBlock.zoneRows ?? 6);
  const [borderGrid, setBorderGrid] = useState(activeSheet?.titleBlock.borderZoneGrid ?? true);
  const [fields, setFields] = useState<TitleBlockField[]>(
    activeSheet?.titleBlock.fields.map((f) => ({ ...f })) ?? []
  );

  useEffect(() => {
    if (!open || !activeSheet) return;
    setProjectName(doc.projectName);
    setAuthor(doc.author);
    setRevision(doc.revision);
    setDateIso(doc.documentDateIso);
    setSheetNumber(activeSheet.number);
    setSheetName(activeSheet.name);
    setZoneCols(activeSheet.titleBlock.zoneColumns);
    setZoneRows(activeSheet.titleBlock.zoneRows);
    setBorderGrid(activeSheet.titleBlock.borderZoneGrid);
    setFields(activeSheet.titleBlock.fields.map((f) => ({ ...f })));
  }, [open, doc, activeSheet]);

  if (!open || !activeSheet) return null;

  const tokenCtx = {
    projectName,
    sheetNumber,
    sheetName,
    scaleLabel: formatScaleRatio(activeView?.scale ?? 0.01),
    dateIso,
    author,
    revision,
  };

  const handleSave = () => {
    updateDocumentMetadata({
      projectName,
      author,
      revision,
      documentDateIso: dateIso,
    });
    updateSheet(activeSheet.id, {
      number: sheetNumber,
      name: sheetName,
    });
    updateTitleBlock(activeSheet.id, {
      borderZoneGrid: borderGrid,
      zoneColumns: Math.max(2, Math.min(16, Number(zoneCols) || 8)),
      zoneRows: Math.max(2, Math.min(12, Number(zoneRows) || 6)),
      fields,
    });
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span>Title Block & Sheet Metadata</span>
          <button className="btn-icon" onClick={onClose}>×</button>
        </div>
        <div className="modal-body">
          <div className="form-grid">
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
              Zone Columns
              <input
                type="number"
                min={2}
                max={16}
                value={zoneCols}
                onChange={(e) => setZoneCols(Number(e.target.value))}
              />
            </label>
            <label>
              Zone Rows
              <input
                type="number"
                min={2}
                max={12}
                value={zoneRows}
                onChange={(e) => setZoneRows(Number(e.target.value))}
              />
            </label>
          </div>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={borderGrid}
              onChange={(e) => setBorderGrid(e.target.checked)}
            />
            Show alphanumeric zone grid border
          </label>
          <div className="token-hint">
            Tokens: <code>{"{{project.name}}"}</code> <code>{"{{sheet.number}}"}</code>{" "}
            <code>{"{{sheet.name}}"}</code> <code>{"{{scale}}"}</code>{" "}
            <code>{"{{date}}"}</code> <code>{"{{author}}"}</code>{" "}
            <code>{"{{revision}}"}</code>
          </div>
          <div className="field-editor-list">
            {fields.map((f, idx) => (
              <div key={f.key} className="field-editor-row">
                <span className="field-key">{f.key}</span>
                <input
                  value={f.templateText}
                  onChange={(e) => {
                    const val = e.target.value;
                    setFields((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, templateText: val } : item))
                    );
                  }}
                />
                <span className="field-preview">
                  {resolveTitleBlockTokens(f.templateText, tokenCtx)}
                </span>
              </div>
            ))}
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" onClick={handleSave}>Apply</button>
        </div>
      </div>
    </div>
  );
}
