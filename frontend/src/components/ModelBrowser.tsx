import { useState } from "react";
import { AssemblyTreePanel } from "@/components/AssemblyTreePanel";
import { BomTablePanel } from "@/components/BomTablePanel";
import { LayerManagerPanel } from "@/components/LayerManagerPanel";
import { formatScaleRatio } from "@/engine/viewPresets";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";

export interface ModelBrowserProps {
  onSelectView: (viewId: number) => void;
  onOpenTitleBlockDesigner: (initialTab?: "design" | "import" | "page") => void;
  onOpenDerivedViewDialog: () => void;
  onEditView?: (viewId: number) => void;
  onEditTable?: (tableId: string) => void;
  onNewExcelTable?: () => void;
}

type BrowserTab = "browser" | "layers" | "bom";

export function ModelBrowser({
  onSelectView,
  onOpenTitleBlockDesigner,
  onOpenDerivedViewDialog,
  onEditView,
  onEditTable,
  onNewExcelTable,
}: ModelBrowserProps) {
  const [tab, setTab] = useState<BrowserTab>("browser");
  const [sheetOpen, setSheetOpen] = useState(true);
  const [viewsOpen, setViewsOpen] = useState(true);

  const doc = useDocumentStore((s) => s.doc);
  const setActiveSheet = useDocumentStore((s) => s.setActiveSheet);
  const deleteView = useDocumentStore((s) => s.deleteView);
  const setWorkspaceMode = useViewportStore((s) => s.setWorkspaceMode);
  const switchActiveSheetCamera = useViewportStore((s) => s.switchActiveSheetCamera);

  const activeSheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];

  return (
    <aside className="browser-rail">
      <div className="browser-tabs">
        <button className={tab === "browser" ? "active" : ""} onClick={() => setTab("browser")}>
          Browser
        </button>
        <button className={tab === "layers" ? "active" : ""} onClick={() => setTab("layers")}>
          Layers
        </button>
        <button className={tab === "bom" ? "active" : ""} onClick={() => setTab("bom")}>
          BOM
        </button>
      </div>

      {tab === "browser" && (
        <div className="browser-body">
          <div className="browser-doc-node" title={doc.projectName}>
            <span className="browser-node-dot" />
            <span className="browser-doc-name">{doc.projectName}</span>
          </div>

          {/* Sheet & Outline Resources */}
          <div className="browser-section">
            <button className="browser-section-hdr" onClick={() => setSheetOpen((v) => !v)}>
              <span>{sheetOpen ? "▾" : "▸"}</span>
              <span>Sheets & Outline ({doc.sheets.length})</span>
            </button>
            {sheetOpen && (
              <div className="browser-section-items">
                {doc.sheets.map((s) => (
                  <div
                    key={s.id}
                    className={`browser-item ${s.id === doc.activeSheetId ? "active" : ""}`}
                    onClick={() => {
                      setActiveSheet(s.id);
                      if (useViewportStore.getState().workspaceMode === "sheet") {
                        switchActiveSheetCamera(s.id);
                      } else {
                        setWorkspaceMode("sheet", s.id);
                      }
                    }}
                  >
                    <span className="browser-item-name">{s.number}: {s.name}</span>
                    <span className="browser-item-meta">{s.paperStandard.replace("_", " ")}</span>
                  </div>
                ))}
                {activeSheet && (
                  <div
                    className="browser-item sub"
                    onDoubleClick={() => onOpenTitleBlockDesigner("design")}
                    onClick={() => onOpenTitleBlockDesigner("design")}
                    title="Click to edit or import Title Block"
                  >
                    <span className="browser-item-name">Title Block: {activeSheet.titleBlock.name}</span>
                    <span className="browser-item-meta">Edit</span>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Named & Derived Views */}
          <div className="browser-section">
            <div className="browser-section-row">
              <button className="browser-section-hdr" onClick={() => setViewsOpen((v) => !v)}>
                <span>{viewsOpen ? "▾" : "▸"}</span>
                <span>Drawing Views ({doc.views.length})</span>
              </button>
              <button className="btn-mini" onClick={onOpenDerivedViewDialog} title="Create Derived View">
                + View
              </button>
            </div>
            {viewsOpen && (
              <div className="browser-section-items">
                {doc.views.map((v) => (
                  <div
                    key={v.id}
                    className={`browser-item ${v.id === doc.activeViewId ? "active" : ""}`}
                    onClick={() => onSelectView(v.id)}
                    onDoubleClick={() => onEditView?.(v.id)}
                    title="Click to select, double-click to edit view properties"
                  >
                    <span className="browser-item-name">
                      {v.parentViewId !== undefined && (
                        <span
                          className={`browser-view-tag ${v.alignmentLocked ? "locked" : "free"}`}
                          title={v.alignmentLocked ? "Alignment locked to parent" : "Free position"}
                        >
                          {v.alignmentLocked ? "L" : "F"}
                        </span>
                      )}
                      {v.name}
                    </span>
                    <span className="browser-item-actions">
                      <span className="browser-item-meta">{formatScaleRatio(v.scale)}</span>
                      {doc.views.length > 1 && (
                        <button
                          type="button"
                          className="btn-icon-sm"
                          title="Delete view"
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteView(v.id);
                          }}
                        >
                          ×
                        </button>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Assembly Tree (virtualized) */}
          <div className="browser-tree-host">
            <AssemblyTreePanel />
          </div>
        </div>
      )}

      {tab === "layers" && <LayerManagerPanel />}
      {tab === "bom" && (
        <BomTablePanel onEditTable={onEditTable} onNewExcelTable={onNewExcelTable} />
      )}
    </aside>
  );
}
