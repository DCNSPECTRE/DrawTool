import { formatScaleRatio } from "@/engine/viewPresets";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import {
  PAPER_DIMENSIONS_MM,
  resolveTitleBlockTokens,
  type PaperStandard,
} from "@/types/cad";

const PAPER_OPTIONS: PaperStandard[] = [
  "ISO_A0",
  "ISO_A1",
  "ISO_A2",
  "ISO_A3",
  "ISO_A4",
  "ANSI_A",
  "ANSI_B",
  "ANSI_C",
  "ANSI_D",
  "ANSI_E",
  "ARCH_A",
  "ARCH_B",
  "ARCH_C",
  "ARCH_D",
  "ARCH_E",
  "CUSTOM_ROLL",
];

export interface SheetBarProps {
  onOpenTitleBlockModal?: () => void;
}

export function SheetBar({ onOpenTitleBlockModal }: SheetBarProps) {
  const sheets = useDocumentStore((s) => s.doc.sheets);
  const activeSheetId = useDocumentStore((s) => s.doc.activeSheetId);
  const activeViewId = useDocumentStore((s) => s.doc.activeViewId);
  const views = useDocumentStore((s) => s.doc.views);
  const projectName = useDocumentStore((s) => s.doc.projectName);
  const author = useDocumentStore((s) => s.doc.author);
  const revision = useDocumentStore((s) => s.doc.revision);
  const documentDateIso = useDocumentStore((s) => s.doc.documentDateIso);
  const setActiveSheet = useDocumentStore((s) => s.setActiveSheet);
  const addSheet = useDocumentStore((s) => s.addSheet);
  const updateSheet = useDocumentStore((s) => s.updateSheet);
  const deleteSheet = useDocumentStore((s) => s.deleteSheet);

  const workspaceMode = useViewportStore((s) => s.workspaceMode);
  const setWorkspaceMode = useViewportStore((s) => s.setWorkspaceMode);
  const switchActiveSheetCamera = useViewportStore((s) => s.switchActiveSheetCamera);
  const cursorMm = useViewportStore((s) => s.cursorMm);
  const activeSnap = useViewportStore((s) => s.activeSnap);
  const segmentCount = useViewportStore((s) => s.segmentCount);
  const fps = useViewportStore((s) => s.fps);
  const statusMessage = useViewportStore((s) => s.statusMessage);

  const activeSheet = sheets.find((s) => s.id === activeSheetId) ?? sheets[0];
  const activeView = views.find((v) => v.id === activeViewId) ?? views[0];
  const scaleLabel = formatScaleRatio(activeView?.scale ?? 0.01);

  const titlePreview = activeSheet
    ? resolveTitleBlockTokens("{{project.name}} | {{sheet.number}} ({{scale}} | {{date}})", {
        projectName,
        sheetNumber: activeSheet.number,
        sheetName: activeSheet.name,
        scaleLabel,
        dateIso: documentDateIso,
        author,
        revision,
      })
    : "";

  return (
    <footer className="sheet-bar">
      <div className="sheet-tabs">
        <div className="mode-switch">
          <button
            className={`sheet-tab ${workspaceMode === "model" ? "active" : ""}`}
            onClick={() => setWorkspaceMode("model", activeSheet?.id)}
          >
            Model
          </button>
          <button
            className={`sheet-tab ${workspaceMode === "sheet" ? "active" : ""}`}
            onClick={() => setWorkspaceMode("sheet", activeSheet?.id)}
          >
            Sheet
          </button>
        </div>

        {sheets.map((s) => (
          <div
            key={s.id}
            className={`sheet-tab-wrap ${s.id === activeSheetId ? "active" : ""}`}
          >
            <button
              className={`sheet-tab ${s.id === activeSheetId ? "active" : ""}`}
              onClick={() => {
                setActiveSheet(s.id);
                switchActiveSheetCamera(s.id);
              }}
            >
              {s.number}: {s.name}
            </button>
            {sheets.length > 1 && (
              <button
                className="sheet-close"
                onClick={() => deleteSheet(s.id)}
                title="Delete sheet"
              >
                ×
              </button>
            )}
          </div>
        ))}
        <button
          className="sheet-tab add"
          onClick={() => addSheet(`Detail Sheet ${sheets.length + 1}`, activeSheet?.paperStandard ?? "ISO_A1")}
        >
          + Sheet
        </button>

        {activeSheet && (
          <>
            <select
              className="mini-select"
              value={activeSheet.paperStandard}
              onChange={(e) => {
                const std = e.target.value as PaperStandard;
                const dims = PAPER_DIMENSIONS_MM[std];
                updateSheet(activeSheet.id, {
                  paperStandard: std,
                  widthMm: dims.widthMm,
                  heightMm: dims.heightMm,
                });
              }}
              title="Paper Standard"
            >
              {PAPER_OPTIONS.map((std) => (
                <option key={std} value={std}>
                  {std}
                </option>
              ))}
            </select>
            {onOpenTitleBlockModal && (
              <button className="sheet-tab" onClick={onOpenTitleBlockModal}>
                Title Block Studio…
              </button>
            )}
          </>
        )}
      </div>

      <div className="status-readout">
        <span className="status-msg" title={statusMessage}>{statusMessage}</span>
        <span className="title-preview">{titlePreview}</span>
        <span>
          XY: {cursorMm.x.toFixed(1)}, {cursorMm.y.toFixed(1)} mm
          {activeSnap ? ` [${activeSnap.kind.toUpperCase()}]` : ""}
        </span>
        <span>{segmentCount.toLocaleString()} segs</span>
        <span>{fps} FPS</span>
      </div>
    </footer>
  );
}
