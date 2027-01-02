import { useEffect, useMemo, useRef, useState } from "react";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import {
  ALL_LINETYPES,
  BODY_DISPLAY_OVERRIDE_OPTIONS,
  type BodyDisplayOverride,
  type IsoLineweightMm,
  type LinetypeId,
  type XcafTreeNode,
} from "@/types/cad";

const ROW_HEIGHT = 24;
const OVERSCAN = 8;

const LINEWEIGHTS: IsoLineweightMm[] = [0.13, 0.18, 0.25, 0.35, 0.5, 0.7, 1.0, 1.4, 2.0];
const QUICK_SWATCHES: ReadonlyArray<{ label: string; hex: string; rgba: number }> = [
  { label: "Conduit Green", hex: "#16a34a", rgba: 0xff4aa316 },
  { label: "Safety Red", hex: "#dc2626", rgba: 0xff2626dc },
  { label: "Pipe Blue", hex: "#2563eb", rgba: 0xffeb6325 },
];

interface FlatTreeRow {
  node: XcafTreeNode;
  depth: number;
  hasChildren: boolean;
  isExpanded: boolean;
}

function rgbaToHex(rgba: number): string {
  const r = (rgba & 0xff).toString(16).padStart(2, "0");
  const g = ((rgba >>> 8) & 0xff).toString(16).padStart(2, "0");
  const b = ((rgba >>> 16) & 0xff).toString(16).padStart(2, "0");
  return `#${r}${g}${b}`;
}

function hexToRgba(hex: string): number {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  return ((0xff << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

export function AssemblyTreePanel() {
  const nodes = useDocumentStore((s) => s.doc.xcafNodes);
  const projectName = useDocumentStore((s) => s.doc.projectName);
  const hiddenNodeIds = useDocumentStore((s) => s.doc.hiddenNodeIds);
  const activeViewId = useDocumentStore((s) => s.doc.activeViewId);
  const views = useDocumentStore((s) => s.doc.views);
  const layers = useDocumentStore((s) => s.doc.layers);
  const nodeLayerOverrides = useDocumentStore((s) => s.doc.nodeLayerOverrides);
  const nodeColorOverrides = useDocumentStore((s) => s.doc.nodeColorOverrides);
  const nodeOpacityOverrides = useDocumentStore((s) => s.doc.nodeOpacityOverrides);
  const nodeFillOpacityOverrides = useDocumentStore((s) => s.doc.nodeFillOpacityOverrides);
  const nodeLineweightOverrides = useDocumentStore((s) => s.doc.nodeLineweightOverrides);
  const nodeLinetypeOverrides = useDocumentStore((s) => s.doc.nodeLinetypeOverrides);
  const nodeDisplayStyleOverrides = useDocumentStore((s) => s.doc.nodeDisplayStyleOverrides);

  const toggleNodesVisibility = useDocumentStore((s) => s.toggleNodesVisibility);
  const isolateNodes = useDocumentStore((s) => s.isolateNodes);
  const showAllNodes = useDocumentStore((s) => s.showAllNodes);
  const assignNodesToLayer = useDocumentStore((s) => s.assignNodesToLayer);
  const setNodesColorOverride = useDocumentStore((s) => s.setNodesColorOverride);
  const setNodesOpacityOverride = useDocumentStore((s) => s.setNodesOpacityOverride);
  const setNodesFillOpacityOverride = useDocumentStore((s) => s.setNodesFillOpacityOverride);
  const setNodesLineweightOverride = useDocumentStore((s) => s.setNodesLineweightOverride);
  const setNodesLinetypeOverride = useDocumentStore((s) => s.setNodesLinetypeOverride);
  const setNodesDisplayStyleOverride = useDocumentStore((s) => s.setNodesDisplayStyleOverride);
  const resetNodesOverrides = useDocumentStore((s) => s.resetNodesOverrides);

  const selectedEntityId = useViewportStore((s) => s.selectedEntityId);
  const highlightedNodeIds = useViewportStore((s) => s.highlightedNodeIds);
  const setSelectedEntityId = useViewportStore((s) => s.setSelectedEntityId);
  const setHighlightedNodeIds = useViewportStore((s) => s.setHighlightedNodeIds);
  const clearSelection = useViewportStore((s) => s.clearSelection);

  const activeView = useMemo(
    () => views.find((v) => v.id === activeViewId) ?? views[0],
    [views, activeViewId]
  );

  const layerList = useMemo(
    () => Object.values(layers).sort((a, b) => a.id - b.id),
    [layers]
  );

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const lastClickedIndexRef = useRef<number | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(320);
  const [filterText, setFilterText] = useState("");
  const [expandedIds, setExpandedIds] = useState<Set<number>>(() => new Set());
  const [selectedTreeIds, setSelectedTreeIds] = useState<number[]>([]);
  const [overrideScope, setOverrideScope] = useState<"all" | "view">("view");

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    setViewportHeight(el.clientHeight || 320);
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setViewportHeight(Math.max(entry.contentRect.height, ROW_HEIGHT));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Auto-expand root/top-level assemblies whenever a new model loads
  useEffect(() => {
    const initial = new Set<number>();
    for (const n of nodes) {
      if (n.parentId === null && n.isAssembly) {
        initial.add(n.nodeId);
      }
    }
    setExpandedIds(initial);
    setSelectedTreeIds([]);
    lastClickedIndexRef.current = null;
  }, [nodes]);

  // Clear local multi-select whenever selection is cleared externally (Esc, paper click, Deselect)
  useEffect(() => {
    if (selectedEntityId === null && highlightedNodeIds.length === 0) {
      setSelectedTreeIds((prev) => (prev.length === 0 ? prev : []));
      lastClickedIndexRef.current = null;
    }
  }, [selectedEntityId, highlightedNodeIds.length]);

  const { childrenMap, nodeMap, roots } = useMemo(() => {
    const cMap = new Map<number, XcafTreeNode[]>();
    const nMap = new Map<number, XcafTreeNode>();
    const rootList: XcafTreeNode[] = [];
    for (const n of nodes) {
      nMap.set(n.nodeId, n);
    }
    for (const n of nodes) {
      if (n.parentId === null || !nMap.has(n.parentId)) {
        rootList.push(n);
      } else {
        const list = cMap.get(n.parentId);
        if (list) list.push(n);
        else cMap.set(n.parentId, [n]);
      }
    }
    return { childrenMap: cMap, nodeMap: nMap, roots: rootList };
  }, [nodes]);

  const scopeViewId = overrideScope === "view" ? activeView?.id : undefined;

  const hiddenSet = useMemo(() => {
    const merged = new Set(hiddenNodeIds);
    if (overrideScope === "view" && activeView?.hiddenNodeIds) {
      for (const id of activeView.hiddenNodeIds) merged.add(id);
    }
    return merged;
  }, [hiddenNodeIds, overrideScope, activeView?.hiddenNodeIds]);

  const searchHaystackMap = useMemo(() => {
    const map = new Map<number, string>();
    for (const n of nodes) {
      map.set(n.nodeId, `${n.name} ${n.partNumber ?? ""} ${n.material ?? ""}`.toLowerCase());
    }
    return map;
  }, [nodes]);

  const collectSubtreeIds = useMemo(() => {
    return (rootId: number): number[] => {
      const out: number[] = [];
      const stack = [rootId];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        out.push(cur);
        const kids = childrenMap.get(cur);
        if (kids) {
          for (const k of kids) stack.push(k.nodeId);
        }
      }
      return out;
    };
  }, [childrenMap]);

  const collectMultiSubtreeIds = useMemo(() => {
    return (ids: readonly number[]): number[] => {
      const seen = new Set<number>();
      for (const id of ids) {
        for (const sid of collectSubtreeIds(id)) seen.add(sid);
      }
      return Array.from(seen);
    };
  }, [collectSubtreeIds]);

  const flatRows = useMemo<FlatTreeRow[]>(() => {
    const q = filterText.trim().toLowerCase();
    const rows: FlatTreeRow[] = [];

    if (q.length > 0) {
      const visibleSet = new Set<number>();
      for (const n of nodes) {
        const hay = searchHaystackMap.get(n.nodeId) ?? "";
        if (hay.includes(q)) {
          let cur: XcafTreeNode | undefined = n;
          while (cur && !visibleSet.has(cur.nodeId)) {
            visibleSet.add(cur.nodeId);
            cur = cur.parentId !== null ? nodeMap.get(cur.parentId) : undefined;
          }
        }
      }
      const walkFiltered = (node: XcafTreeNode, depth: number) => {
        if (!visibleSet.has(node.nodeId)) return;
        const kids = childrenMap.get(node.nodeId) ?? [];
        rows.push({
          node,
          depth,
          hasChildren: kids.length > 0,
          isExpanded: true,
        });
        for (const k of kids) walkFiltered(k, depth + 1);
      };
      for (const r of roots) walkFiltered(r, 0);
      return rows;
    }

    const walk = (node: XcafTreeNode, depth: number) => {
      const kids = childrenMap.get(node.nodeId) ?? [];
      const isExpanded = expandedIds.has(node.nodeId);
      rows.push({
        node,
        depth,
        hasChildren: kids.length > 0,
        isExpanded,
      });
      if (isExpanded) {
        for (const k of kids) walk(k, depth + 1);
      }
    };
    for (const r of roots) walk(r, 0);
    return rows;
  }, [nodes, roots, childrenMap, nodeMap, expandedIds, filterText, searchHaystackMap]);

  useEffect(() => {
    if (viewportRef.current) {
      viewportRef.current.scrollTop = 0;
    }
    setScrollTop(0);
  }, [nodes, filterText]);

  const toggleExpand = (nodeId: number) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  };

  const effectiveSelectedIds = useMemo(() => {
    if (selectedTreeIds.length > 0) return selectedTreeIds;
    if (selectedEntityId !== null && nodeMap.has(selectedEntityId)) return [selectedEntityId];
    return [];
  }, [selectedTreeIds, selectedEntityId, nodeMap]);

  const effectiveSelectedSet = useMemo(() => new Set(effectiveSelectedIds), [effectiveSelectedIds]);

  const selectedSubtrees = useMemo(
    () => collectMultiSubtreeIds(effectiveSelectedIds),
    [collectMultiSubtreeIds, effectiveSelectedIds]
  );

  const handleSelectRow = (
    e: React.MouseEvent<HTMLLIElement>,
    node: XcafTreeNode,
    rowIndex: number
  ) => {
    let nextIds: number[];
    if (e.shiftKey && lastClickedIndexRef.current !== null) {
      const lo = Math.min(lastClickedIndexRef.current, rowIndex);
      const hi = Math.max(lastClickedIndexRef.current, rowIndex);
      const rangeIds = flatRows.slice(lo, hi + 1).map((r) => r.node.nodeId);
      if (e.ctrlKey || e.metaKey) {
        nextIds = Array.from(new Set([...selectedTreeIds, ...rangeIds]));
      } else {
        nextIds = rangeIds;
      }
    } else if (e.ctrlKey || e.metaKey) {
      const base = selectedTreeIds.length > 0 ? selectedTreeIds : selectedEntityId !== null ? [selectedEntityId] : [];
      if (base.includes(node.nodeId)) {
        nextIds = base.filter((id) => id !== node.nodeId);
      } else {
        nextIds = [...base, node.nodeId];
      }
      lastClickedIndexRef.current = rowIndex;
    } else {
      nextIds = [node.nodeId];
      lastClickedIndexRef.current = rowIndex;
    }

    setSelectedTreeIds(nextIds);
    const anchor = nextIds.length > 0 ? nextIds[nextIds.length - 1] : null;
    setSelectedEntityId(anchor);
    setHighlightedNodeIds(collectMultiSubtreeIds(nextIds));
  };

  const handleToggleVisibility = (node: XcafTreeNode) => {
    const subtree = collectSubtreeIds(node.nodeId);
    const shouldHide = !hiddenSet.has(node.nodeId);
    toggleNodesVisibility(subtree, shouldHide, scopeViewId);
  };

  const handleIsolateSelected = () => {
    if (effectiveSelectedIds.length === 0) return;
    isolateNodes(selectedSubtrees, scopeViewId);
  };

  const totalCount = flatRows.length;
  const totalHeight = totalCount * ROW_HEIGHT;
  const startIdx = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const endIdx = Math.min(
    totalCount,
    Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN
  );
  const visibleSlice = flatRows.slice(startIdx, endIdx);

  const primaryId = effectiveSelectedIds[effectiveSelectedIds.length - 1] ?? null;
  const primaryNode = primaryId !== null ? nodeMap.get(primaryId) : undefined;

  return (
    <aside className="panel tree-panel">
      <div className="panel-header-row">
        <span className="panel-header">
          Assembly ({nodes.length.toLocaleString()})
          {effectiveSelectedIds.length > 1 ? ` · ${effectiveSelectedIds.length} sel` : ""}
        </span>
        <div className="panel-actions">
          <button
            className="btn-mini"
            disabled={effectiveSelectedIds.length === 0}
            onClick={() => {
              setSelectedTreeIds([]);
              lastClickedIndexRef.current = null;
              clearSelection();
            }}
            title="Deselect selected parts (Esc)"
          >
            Deselect
          </button>
          <button
            className="btn-mini"
            disabled={effectiveSelectedIds.length === 0}
            onClick={handleIsolateSelected}
            title="Isolate selected assembly/parts"
          >
            Isolate
          </button>
          <button
            className="btn-mini"
            disabled={
              scopeViewId !== undefined
                ? (activeView?.hiddenNodeIds?.length ?? 0) === 0
                : hiddenNodeIds.length === 0
            }
            onClick={() => showAllNodes(scopeViewId)}
            title="Show all hidden parts"
          >
            Show All
          </button>
        </div>
      </div>
      <div className="panel-subtitle">{projectName}</div>
      <input
        type="search"
        className="tree-filter"
        placeholder="Filter parts (Ctrl/Shift multi-select)…"
        value={filterText}
        onChange={(e) => setFilterText(e.target.value)}
      />
      {primaryId !== null && primaryNode && (() => {
        const allSubtrees = selectedSubtrees;
        const effColor =
          (overrideScope === "view" ? activeView?.nodeColorOverrides?.[primaryId] : undefined) ??
          nodeColorOverrides[primaryId];
        const curRgba = effColor ?? primaryNode.rgba;
        const hasColorOverride = effColor !== undefined;

        const curDisplayStyle: BodyDisplayOverride =
          (overrideScope === "view" ? activeView?.nodeDisplayStyleOverrides?.[primaryId] : undefined) ??
          nodeDisplayStyleOverrides[primaryId] ??
          "auto";
        const curFillOpacity =
          (overrideScope === "view" ? activeView?.nodeFillOpacityOverrides?.[primaryId] : undefined) ??
          nodeFillOpacityOverrides[primaryId] ??
          1;
        const curOpacity =
          (overrideScope === "view" ? activeView?.nodeOpacityOverrides?.[primaryId] : undefined) ??
          nodeOpacityOverrides[primaryId] ??
          1;
        const curLw =
          (overrideScope === "view" ? activeView?.nodeLineweightOverrides?.[primaryId] : undefined) ??
          nodeLineweightOverrides[primaryId];
        const curLt =
          (overrideScope === "view" ? activeView?.nodeLinetypeOverrides?.[primaryId] : undefined) ??
          nodeLinetypeOverrides[primaryId];
        const assignedLayer =
          (overrideScope === "view" ? activeView?.nodeLayerOverrides?.[primaryId] : undefined) ??
          nodeLayerOverrides[primaryId];
        const anyHidden = effectiveSelectedIds.some((id) => hiddenSet.has(id));

        return (
          <div className="tree-override-bar">
            <div className="tree-override-grid">
              <div className="mini-seg-group full" title="Override scope">
                <button
                  type="button"
                  className={`mini-seg-btn ${overrideScope === "view" ? "active" : ""}`}
                  onClick={() => setOverrideScope("view")}
                >
                  Active View
                </button>
                <button
                  type="button"
                  className={`mini-seg-btn ${overrideScope === "all" ? "active" : ""}`}
                  onClick={() => setOverrideScope("all")}
                >
                  All Views
                </button>
              </div>
              <label className="tree-override-field" title="Override body display mode (mix wireframe & shaded)">
                <span>Body</span>
                <select
                  className="mini-select"
                  value={curDisplayStyle}
                  onChange={(e) => {
                    const val = e.target.value as BodyDisplayOverride;
                    setNodesDisplayStyleOverride(allSubtrees, val === "auto" ? null : val, scopeViewId);
                  }}
                >
                  {BODY_DISPLAY_OVERRIDE_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="tree-override-field" title="Shaded/colored body fill opacity">
                <span>Body Op</span>
                <input
                  type="range"
                  min={5}
                  max={100}
                  step={5}
                  value={Math.round(curFillOpacity * 100)}
                  onChange={(e) => {
                    const val = Number(e.target.value) / 100;
                    setNodesFillOpacityOverride(allSubtrees, val >= 0.99 ? null : val, scopeViewId);
                  }}
                />
                <span className="muted-hint">{Math.round(curFillOpacity * 100)}%</span>
              </label>
              <label className="tree-override-field" title="Line/edge opacity">
                <span>Line Op</span>
                <input
                  type="range"
                  min={5}
                  max={100}
                  step={5}
                  value={Math.round(curOpacity * 100)}
                  onChange={(e) => {
                    const val = Number(e.target.value) / 100;
                    setNodesOpacityOverride(allSubtrees, val >= 0.99 ? null : val, scopeViewId);
                  }}
                />
                <span className="muted-hint">{Math.round(curOpacity * 100)}%</span>
              </label>
              <div className="tree-override-field" title="Override color (wins over B/W styles)">
                <span>Color</span>
                <div className="ctx-swatch-row">
                  {QUICK_SWATCHES.map((sw) => (
                    <button
                      key={sw.hex}
                      type="button"
                      className="swatch-btn"
                      style={{ backgroundColor: sw.hex }}
                      title={sw.label}
                      onClick={() => setNodesColorOverride(allSubtrees, sw.rgba, scopeViewId)}
                    />
                  ))}
                  <input
                    type="color"
                    className="ctx-color-input"
                    value={rgbaToHex(curRgba)}
                    onChange={(e) =>
                      setNodesColorOverride(allSubtrees, hexToRgba(e.target.value), scopeViewId)
                    }
                  />
                  {hasColorOverride && (
                    <button
                      type="button"
                      className="btn-mini"
                      onClick={() => setNodesColorOverride(allSubtrees, null, scopeViewId)}
                      title="Clear color override"
                    >
                      ↺
                    </button>
                  )}
                </div>
              </div>
              <div className="dialog-row-2">
                <label className="tree-override-field" title="Lineweight override (mm)">
                  <span>Wt</span>
                  <select
                    className="mini-select"
                    value={curLw !== undefined ? String(curLw) : ""}
                    onChange={(e) =>
                      setNodesLineweightOverride(
                        allSubtrees,
                        e.target.value === "" ? null : (Number(e.target.value) as IsoLineweightMm),
                        scopeViewId
                      )
                    }
                  >
                    <option value="">Auto</option>
                    {LINEWEIGHTS.map((lw) => (
                      <option key={lw} value={lw}>
                        {lw.toFixed(2)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="tree-override-field" title="Linetype override">
                  <span>Type</span>
                  <select
                    className="mini-select"
                    value={curLt ?? ""}
                    onChange={(e) =>
                      setNodesLinetypeOverride(
                        allSubtrees,
                        e.target.value === "" ? null : (e.target.value as LinetypeId),
                        scopeViewId
                      )
                    }
                  >
                    <option value="">Auto</option>
                    {ALL_LINETYPES.map((lt) => (
                      <option key={lt.id} value={lt.id}>
                        {lt.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="tree-override-field" title="Assign selected parts to layer">
                <span>Layer</span>
                <select
                  className="mini-select"
                  value={assignedLayer !== undefined ? String(assignedLayer) : ""}
                  onChange={(e) =>
                    assignNodesToLayer(
                      allSubtrees,
                      e.target.value === "" ? null : Number(e.target.value),
                      scopeViewId
                    )
                  }
                >
                  <option value="">Default</option>
                  {layerList.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.id}: {l.name}
                    </option>
                  ))}
                </select>
              </label>
              <div className="panel-actions">
                <button
                  type="button"
                  className="btn-mini"
                  onClick={() => toggleNodesVisibility(allSubtrees, !anyHidden, scopeViewId)}
                >
                  {anyHidden ? "Show" : "Hide"}
                </button>
                <button
                  type="button"
                  className="btn-mini danger"
                  onClick={() => resetNodesOverrides(allSubtrees, scopeViewId)}
                  title="Reset appearance overrides in current scope"
                >
                  Reset
                </button>
              </div>
            </div>
          </div>
        );
      })()}
      <div
        ref={viewportRef}
        className="tree-viewport"
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        onClick={(e) => {
          const target = e.target as HTMLElement;
          if (e.target === e.currentTarget || target.classList.contains("tree-list")) {
            setSelectedTreeIds([]);
            lastClickedIndexRef.current = null;
            clearSelection();
          }
        }}
      >
        <ul className="tree-list tree-spacer" style={{ height: totalHeight }}>
          {visibleSlice.map((row, i) => {
            const { node, depth, hasChildren, isExpanded } = row;
            const index = startIdx + i;
            const effectiveRgba =
              (overrideScope === "view" ? activeView?.nodeColorOverrides?.[node.nodeId] : undefined) ??
              nodeColorOverrides[node.nodeId] ??
              node.rgba;
            const r = effectiveRgba & 0xff;
            const g = (effectiveRgba >> 8) & 0xff;
            const b = (effectiveRgba >> 16) & 0xff;
            const assignedLayerId =
              (overrideScope === "view" ? activeView?.nodeLayerOverrides?.[node.nodeId] : undefined) ??
              nodeLayerOverrides[node.nodeId];
            const isHidden = hiddenSet.has(node.nodeId);
            const isSelected = selectedEntityId === node.nodeId;
            const isMultiSelected = effectiveSelectedSet.has(node.nodeId);
            return (
              <li
                key={node.nodeId}
                className={`tree-item tree-item-virt ${isSelected ? "selected" : ""} ${isMultiSelected ? "multi-selected" : ""} ${isHidden ? "is-hidden" : ""}`}
                style={{
                  top: index * ROW_HEIGHT,
                  height: ROW_HEIGHT,
                  paddingLeft: 6 + depth * 12,
                }}
                onClick={(e) => handleSelectRow(e, node, index)}
              >
                <span className="tree-left">
                  {hasChildren ? (
                    <button
                      type="button"
                      className="tree-chevron"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleExpand(node.nodeId);
                      }}
                      aria-label={isExpanded ? "Collapse" : "Expand"}
                    >
                      {isExpanded ? "▾" : "▸"}
                    </button>
                  ) : (
                    <span className="tree-chevron-spacer" />
                  )}
                  <button
                    type="button"
                    className={`tree-eye ${isHidden ? "off" : ""}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleToggleVisibility(node);
                    }}
                    title={isHidden ? "Show node" : "Hide node"}
                  >
                    {isHidden ? "○" : "●"}
                  </button>
                  <span
                    className="swatch"
                    style={{ backgroundColor: `rgb(${r},${g},${b})` }}
                  />
                  <span className="tree-name" title={node.fullPath ?? node.name}>
                    {node.name}
                  </span>
                </span>
                <span className="tree-meta">
                  {assignedLayerId !== undefined && (
                    <span className="tree-layer-badge" title={`Layer ${assignedLayerId}`}>
                      L{assignedLayerId}
                    </span>
                  )}
                  ×{node.instanceCount}
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </aside>
  );
}
