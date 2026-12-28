import { useEffect, useMemo, useRef, useState } from "react";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import type { XcafTreeNode } from "@/types/cad";

const ROW_HEIGHT = 24;
const OVERSCAN = 8;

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
  const layers = useDocumentStore((s) => s.doc.layers);
  const nodeLayerOverrides = useDocumentStore((s) => s.doc.nodeLayerOverrides);
  const nodeColorOverrides = useDocumentStore((s) => s.doc.nodeColorOverrides);
  const toggleNodesVisibility = useDocumentStore((s) => s.toggleNodesVisibility);
  const isolateNodes = useDocumentStore((s) => s.isolateNodes);
  const showAllNodes = useDocumentStore((s) => s.showAllNodes);
  const assignNodesToLayer = useDocumentStore((s) => s.assignNodesToLayer);
  const setNodesColorOverride = useDocumentStore((s) => s.setNodesColorOverride);

  const selectedEntityId = useViewportStore((s) => s.selectedEntityId);
  const setSelectedEntityId = useViewportStore((s) => s.setSelectedEntityId);
  const setHighlightedNodeIds = useViewportStore((s) => s.setHighlightedNodeIds);

  const layerList = useMemo(
    () => Object.values(layers).sort((a, b) => a.id - b.id),
    [layers]
  );

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(320);
  const [filterText, setFilterText] = useState("");
  const [expandedIds, setExpandedIds] = useState<Set<number>>(() => new Set());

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
  }, [nodes]);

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

  const hiddenSet = useMemo(() => new Set(hiddenNodeIds), [hiddenNodeIds]);

  const collectSubtreeIds = (rootId: number): number[] => {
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

  const flatRows = useMemo<FlatTreeRow[]>(() => {
    const q = filterText.trim().toLowerCase();
    const rows: FlatTreeRow[] = [];

    if (q.length > 0) {
      const visibleSet = new Set<number>();
      for (const n of nodes) {
        const hay = `${n.name} ${n.partNumber ?? ""} ${n.material ?? ""}`.toLowerCase();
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
  }, [nodes, roots, childrenMap, nodeMap, expandedIds, filterText]);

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

  const handleSelectRow = (node: XcafTreeNode) => {
    const subtree = collectSubtreeIds(node.nodeId);
    setSelectedEntityId(node.nodeId);
    setHighlightedNodeIds(subtree);
  };

  const handleToggleVisibility = (node: XcafTreeNode) => {
    const subtree = collectSubtreeIds(node.nodeId);
    const shouldHide = !hiddenSet.has(node.nodeId);
    toggleNodesVisibility(subtree, shouldHide);
  };

  const handleIsolateSelected = () => {
    if (selectedEntityId === null) return;
    isolateNodes(collectSubtreeIds(selectedEntityId));
  };

  const totalCount = flatRows.length;
  const totalHeight = totalCount * ROW_HEIGHT;
  const startIdx = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const endIdx = Math.min(
    totalCount,
    Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN
  );
  const visibleSlice = flatRows.slice(startIdx, endIdx);

  return (
    <aside className="panel tree-panel">
      <div className="panel-header-row">
        <span className="panel-header">
          Assembly ({nodes.length.toLocaleString()})
        </span>
        <div className="panel-actions">
          <button
            className="btn-mini"
            disabled={selectedEntityId === null}
            onClick={handleIsolateSelected}
            title="Isolate selected assembly/part"
          >
            Isolate
          </button>
          <button
            className="btn-mini"
            disabled={hiddenNodeIds.length === 0}
            onClick={() => showAllNodes()}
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
        placeholder="Filter parts / PN / material..."
        value={filterText}
        onChange={(e) => setFilterText(e.target.value)}
      />
      {selectedEntityId !== null && nodeMap.has(selectedEntityId) && (() => {
        const selNode = nodeMap.get(selectedEntityId)!;
        const subtree = collectSubtreeIds(selectedEntityId);
        const curRgba = nodeColorOverrides[selectedEntityId] ?? selNode.rgba;
        const hasColorOverride = nodeColorOverrides[selectedEntityId] !== undefined;
        const assignedLayer = nodeLayerOverrides[selectedEntityId];
        return (
          <div className="tree-override-bar">
            <label className="tree-override-field" title="Override color for selected part/assembly">
              <span>Color</span>
              <input
                type="color"
                value={rgbaToHex(curRgba)}
                onChange={(e) => setNodesColorOverride(subtree, hexToRgba(e.target.value))}
              />
              {hasColorOverride && (
                <button
                  type="button"
                  className="btn-mini"
                  onClick={() => setNodesColorOverride(subtree, null)}
                  title="Reset custom color override"
                >
                  ↺
                </button>
              )}
            </label>
            <label className="tree-override-field" title="Assign selected part/assembly to layer">
              <span>Layer</span>
              <select
                className="mini-select"
                value={assignedLayer !== undefined ? String(assignedLayer) : ""}
                onChange={(e) =>
                  assignNodesToLayer(
                    subtree,
                    e.target.value === "" ? null : Number(e.target.value)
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
          </div>
        );
      })()}
      <div
        ref={viewportRef}
        className="tree-viewport"
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      >
        <ul className="tree-list tree-spacer" style={{ height: totalHeight }}>
          {visibleSlice.map((row, i) => {
            const { node, depth, hasChildren, isExpanded } = row;
            const index = startIdx + i;
            const effectiveRgba = nodeColorOverrides[node.nodeId] ?? node.rgba;
            const r = effectiveRgba & 0xff;
            const g = (effectiveRgba >> 8) & 0xff;
            const b = (effectiveRgba >> 16) & 0xff;
            const assignedLayerId = nodeLayerOverrides[node.nodeId];
            const isHidden = hiddenSet.has(node.nodeId);
            const isSelected = selectedEntityId === node.nodeId;
            return (
              <li
                key={node.nodeId}
                className={`tree-item tree-item-virt ${isSelected ? "selected" : ""} ${isHidden ? "is-hidden" : ""}`}
                style={{
                  top: index * ROW_HEIGHT,
                  height: ROW_HEIGHT,
                  paddingLeft: 6 + depth * 12,
                }}
                onClick={() => handleSelectRow(node)}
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
