import { useEffect, useState } from "react";
import { VIEW_DISPLAY_STYLES } from "@/engine/viewPresets";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import type { IsoLineweightMm, ViewDisplayStyle, XcafTreeNode } from "@/types/cad";
import type { CanvasContextMenuRequest } from "./CadViewport";

const QUICK_COLORS: ReadonlyArray<{ label: string; hex: string; rgba: number }> = [
  { label: "Conduit Green", hex: "#16a34a", rgba: 0xff4aa316 },
  { label: "Safety Red", hex: "#dc2626", rgba: 0xff2626dc },
  { label: "Pipe Blue", hex: "#2563eb", rgba: 0xffeb6325 },
  { label: "Amber", hex: "#d97706", rgba: 0xff0677d9 },
  { label: "Slate", hex: "#475569", rgba: 0xff695547 },
];

const QUICK_OPACITIES = [1.0, 0.6, 0.35, 0.15];
const QUICK_LINEWEIGHTS: IsoLineweightMm[] = [0.13, 0.25, 0.5, 0.7];

function hexToPackedRgba(hex: string): number {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  return (r | (g << 8) | (b << 16) | (0xff << 24)) >>> 0;
}

function collectSubtree(nodes: readonly XcafTreeNode[], rootId: number): number[] {
  const children = new Map<number, number[]>();
  for (const n of nodes) {
    if (n.parentId === null) continue;
    const list = children.get(n.parentId);
    if (list) list.push(n.nodeId);
    else children.set(n.parentId, [n.nodeId]);
  }
  const out: number[] = [];
  const stack = [rootId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    out.push(cur);
    const kids = children.get(cur);
    if (kids) for (const k of kids) stack.push(k);
  }
  return out;
}

export interface CanvasContextMenuProps {
  request: CanvasContextMenuRequest;
  onClose: () => void;
  onEditView?: (viewId: number) => void;
  onOpenBaseViewDialog?: () => void;
  onPasteExcelTable?: () => void;
  onFitSheet?: () => void;
}

export function CanvasContextMenu({
  request,
  onClose,
  onEditView,
  onOpenBaseViewDialog,
  onPasteExcelTable,
  onFitSheet,
}: CanvasContextMenuProps) {
  const doc = useDocumentStore((s) => s.doc);
  const setNodesOpacityOverride = useDocumentStore((s) => s.setNodesOpacityOverride);
  const setNodesColorOverride = useDocumentStore((s) => s.setNodesColorOverride);
  const setNodesLineweightOverride = useDocumentStore((s) => s.setNodesLineweightOverride);
  const assignNodesToLayer = useDocumentStore((s) => s.assignNodesToLayer);
  const toggleNodesVisibility = useDocumentStore((s) => s.toggleNodesVisibility);
  const isolateNodes = useDocumentStore((s) => s.isolateNodes);
  const resetNodesOverrides = useDocumentStore((s) => s.resetNodesOverrides);
  const updateView = useDocumentStore((s) => s.updateView);
  const deleteView = useDocumentStore((s) => s.deleteView);
  const setActiveTool = useViewportStore((s) => s.setActiveTool);
  const setStatusMessage = useViewportStore((s) => s.setStatusMessage);

  const [scope, setScope] = useState<"view" | "all">("view");

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest(".canvas-context-menu")) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("mousedown", onOutside);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onOutside);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const left = Math.max(8, Math.min(request.x, (typeof window !== "undefined" ? window.innerWidth : 1280) - 270));
  const top = Math.max(8, Math.min(request.y, (typeof window !== "undefined" ? window.innerHeight : 720) - 380));

  const layers = Object.values(doc.layers).sort((a, b) => a.id - b.id);

  if (request.target.kind === "part") {
    const { nodeId, viewId } = request.target;
    const node = doc.xcafNodes.find((n) => n.nodeId === nodeId);
    const view = doc.views.find((v) => v.id === viewId);
    const subtree = collectSubtree(doc.xcafNodes, nodeId);
    const scopeViewId = scope === "view" ? viewId : undefined;

    const currentOpacity =
      (scopeViewId !== undefined ? view?.nodeOpacityOverrides?.[nodeId] : undefined) ??
      doc.nodeOpacityOverrides[nodeId] ??
      1;
    const currentLw =
      (scopeViewId !== undefined ? view?.nodeLineweightOverrides?.[nodeId] : undefined) ??
      doc.nodeLineweightOverrides[nodeId];
    const currentLayer =
      (scopeViewId !== undefined ? view?.nodeLayerOverrides?.[nodeId] : undefined) ??
      doc.nodeLayerOverrides[nodeId] ??
      "";

    return (
      <div className="canvas-context-menu" style={{ left, top }}>
        <div className="ctx-header">
          <span className="ctx-title">{node?.name ?? `Part #${nodeId}`}</span>
          <div className="mini-seg-group">
            <button
              className={`mini-seg-btn ${scope === "view" ? "active" : ""}`}
              onClick={() => setScope("view")}
            >
              This View
            </button>
            <button
              className={`mini-seg-btn ${scope === "all" ? "active" : ""}`}
              onClick={() => setScope("all")}
            >
              All Views
            </button>
          </div>
        </div>

        <div className="ctx-section">
          <span className="ctx-label">Opacity</span>
          <div className="ctx-pill-row">
            {QUICK_OPACITIES.map((op) => (
              <button
                key={op}
                className={`ctx-pill ${Math.abs(currentOpacity - op) < 0.02 ? "active" : ""}`}
                onClick={() => {
                  setNodesOpacityOverride(subtree, op >= 0.99 ? null : op, scopeViewId);
                  setStatusMessage(`Set opacity ${Math.round(op * 100)}% (${scope === "view" ? "this view" : "all views"})`);
                  onClose();
                }}
              >
                {Math.round(op * 100)}%
              </button>
            ))}
          </div>
        </div>

        <div className="ctx-section">
          <span className="ctx-label">Color Override</span>
          <div className="ctx-swatch-row">
            {QUICK_COLORS.map((c) => (
              <button
                key={c.hex}
                type="button"
                className="swatch-btn"
                style={{ backgroundColor: c.hex }}
                title={c.label}
                onClick={() => {
                  setNodesColorOverride(subtree, c.rgba, scopeViewId);
                  setStatusMessage(`Color override: ${c.label}`);
                  onClose();
                }}
              />
            ))}
            <input
              type="color"
              className="ctx-color-input"
              title="Custom color"
              defaultValue="#16a34a"
              onChange={(e) => {
                setNodesColorOverride(subtree, hexToPackedRgba(e.target.value), scopeViewId);
              }}
            />
            <button
              className="ctx-pill"
              onClick={() => {
                setNodesColorOverride(subtree, null, scopeViewId);
                onClose();
              }}
            >
              Clear
            </button>
          </div>
        </div>

        <div className="ctx-section">
          <span className="ctx-label">Lineweight (mm)</span>
          <div className="ctx-pill-row">
            {QUICK_LINEWEIGHTS.map((lw) => (
              <button
                key={lw}
                className={`ctx-pill ${currentLw === lw ? "active" : ""}`}
                onClick={() => {
                  setNodesLineweightOverride(subtree, lw, scopeViewId);
                  onClose();
                }}
              >
                {lw.toFixed(2)}
              </button>
            ))}
          </div>
        </div>

        <div className="ctx-section">
          <span className="ctx-label">Assign Layer</span>
          <select
            className="ctx-select"
            value={currentLayer}
            onChange={(e) => {
              const val = e.target.value;
              assignNodesToLayer(subtree, val === "" ? null : Number(val), scopeViewId);
              onClose();
            }}
          >
            <option value="">Default (Auto)</option>
            {layers.map((l) => (
              <option key={l.id} value={l.id}>
                {l.id}: {l.name}
              </option>
            ))}
          </select>
        </div>

        <div className="ctx-sep" />
        <button
          className="ctx-item"
          onClick={() => {
            toggleNodesVisibility(subtree, true, scopeViewId);
            onClose();
          }}
        >
          Hide Part ({scope === "view" ? "This View" : "All Views"})
        </button>
        <button
          className="ctx-item"
          onClick={() => {
            isolateNodes(subtree);
            onClose();
          }}
        >
          Isolate Part
        </button>
        <button
          className="ctx-item danger"
          onClick={() => {
            resetNodesOverrides(subtree, scopeViewId);
            onClose();
          }}
        >
          Reset Overrides
        </button>
      </div>
    );
  }

  if (request.target.kind === "view") {
    const viewId = request.target.viewId;
    const view = doc.views.find((v) => v.id === viewId);
    if (!view) return null;
    return (
      <div className="canvas-context-menu" style={{ left, top }}>
        <div className="ctx-header">
          <span className="ctx-title">{view.name}</span>
        </div>
        <button
          className="ctx-item strong"
          onClick={() => {
            onEditView?.(view.id);
            onClose();
          }}
        >
          Edit View…
        </button>
        <button
          className="ctx-item"
          onClick={() => {
            setActiveTool("projected_view");
            onClose();
          }}
        >
          Projected View
        </button>
        <button
          className="ctx-item"
          onClick={() => {
            setActiveTool("section_view");
            onClose();
          }}
        >
          Section View
        </button>
        <button
          className="ctx-item"
          onClick={() => {
            setActiveTool("detail_view");
            onClose();
          }}
        >
          Detail View
        </button>
        <div className="ctx-sep" />
        <div className="ctx-section">
          <span className="ctx-label">Display Style</span>
          <select
            className="ctx-select"
            value={view.displayStyle ?? "wireframe_no_hidden_bw"}
            onChange={(e) => {
              updateView(view.id, { displayStyle: e.target.value as ViewDisplayStyle });
              onClose();
            }}
          >
            {VIEW_DISPLAY_STYLES.map((st) => (
              <option key={st.id} value={st.id}>
                {st.label}
              </option>
            ))}
          </select>
        </div>
        <button
          className="ctx-item"
          onClick={() => {
            updateView(view.id, { alignmentLocked: view.alignmentLocked === false });
            onClose();
          }}
        >
          {view.alignmentLocked === false ? "Lock Alignment" : "Unlock Alignment"}
        </button>
        <button
          className="ctx-item"
          onClick={() => {
            updateView(view.id, { rotationDeg: ((view.rotationDeg ?? 0) + 90) % 360 });
            onClose();
          }}
        >
          Rotate 90° CW
        </button>
        {doc.views.length > 1 && (
          <>
            <div className="ctx-sep" />
            <button
              className="ctx-item danger"
              onClick={() => {
                deleteView(view.id);
                onClose();
              }}
            >
              Delete View
            </button>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="canvas-context-menu" style={{ left, top }}>
      <div className="ctx-header">
        <span className="ctx-title">Sheet Actions</span>
      </div>
      <button
        className="ctx-item strong"
        onClick={() => {
          onOpenBaseViewDialog?.();
          onClose();
        }}
      >
        Place Base View…
      </button>
      <button
        className="ctx-item"
        onClick={() => {
          onPasteExcelTable?.();
          onClose();
        }}
      >
        Paste Excel Table…
      </button>
      <button
        className="ctx-item"
        onClick={() => {
          onFitSheet?.();
          onClose();
        }}
      >
        Fit Sheet
      </button>
    </div>
  );
}
