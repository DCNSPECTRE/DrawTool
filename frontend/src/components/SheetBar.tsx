import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import { resolveTitleBlockTokens } from "@/types/cad";

export function SheetBar() {
  const sheets = useDocumentStore((s) => s.doc.sheets);
  const activeSheetId = useDocumentStore((s) => s.doc.activeSheetId);
  const projectName = useDocumentStore((s) => s.doc.projectName);
  const setActiveSheet = useDocumentStore((s) => s.setActiveSheet);
  const addSheet = useDocumentStore((s) => s.addSheet);

  const cursorMm = useViewportStore((s) => s.cursorMm);
  const activeSnap = useViewportStore((s) => s.activeSnap);
  const segmentCount = useViewportStore((s) => s.segmentCount);
  const fps = useViewportStore((s) => s.fps);
  const statusMessage = useViewportStore((s) => s.statusMessage);

  const activeSheet = sheets.find((s) => s.id === activeSheetId) ?? sheets[0];
  const titlePreview = activeSheet
    ? resolveTitleBlockTokens("{{project.name}} | {{sheet.number}} ({{scale}})", {
        projectName,
        sheetNumber: activeSheet.number,
        sheetName: activeSheet.name,
        scaleLabel: "1:100",
        dateIso: "2026-12-13",
      })
    : "";

  return (
    <footer className="sheet-bar">
      <div className="sheet-tabs">
        {sheets.map((s) => (
          <button
            key={s.id}
            className={`sheet-tab ${s.id === activeSheetId ? "active" : ""}`}
            onClick={() => setActiveSheet(s.id)}
          >
            {s.number}: {s.name} ({s.paperStandard})
          </button>
        ))}
        <button
          className="sheet-tab add"
          onClick={() => addSheet(`Detail Sheet ${sheets.length + 1}`)}
        >
          + Sheet
        </button>
      </div>

      <div className="status-readout">
        <span className="status-msg">{statusMessage}</span>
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
