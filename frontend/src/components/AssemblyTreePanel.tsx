import { useEffect, useMemo, useRef, useState } from "react";
import { useDocumentStore } from "@/store/documentStore";

const ROW_HEIGHT = 24;
const OVERSCAN = 8;

export function AssemblyTreePanel() {
  const nodes = useDocumentStore((s) => s.doc.xcafNodes);
  const projectName = useDocumentStore((s) => s.doc.projectName);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(320);
  const [filterText, setFilterText] = useState("");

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

  const filteredNodes = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return nodes;
    return nodes.filter((n) => n.name.toLowerCase().includes(q));
  }, [nodes, filterText]);

  useEffect(() => {
    if (viewportRef.current) {
      viewportRef.current.scrollTop = 0;
    }
    setScrollTop(0);
  }, [nodes, filterText]);

  const totalCount = filteredNodes.length;
  const totalHeight = totalCount * ROW_HEIGHT;
  const startIdx = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const endIdx = Math.min(
    totalCount,
    Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN
  );
  const visibleSlice = filteredNodes.slice(startIdx, endIdx);

  return (
    <aside className="panel tree-panel">
      <div className="panel-header">
        XCAF Assembly Tree ({nodes.length.toLocaleString()})
      </div>
      <div className="panel-subtitle">{projectName}</div>
      <input
        type="search"
        className="tree-filter"
        placeholder="Filter parts..."
        value={filterText}
        onChange={(e) => setFilterText(e.target.value)}
      />
      <div
        ref={viewportRef}
        className="tree-viewport"
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      >
        <ul className="tree-list tree-spacer" style={{ height: totalHeight }}>
          {visibleSlice.map((node, i) => {
            const index = startIdx + i;
            const r = node.rgba & 0xff;
            const g = (node.rgba >> 8) & 0xff;
            const b = (node.rgba >> 16) & 0xff;
            return (
              <li
                key={node.nodeId}
                className="tree-item tree-item-virt"
                style={{
                  top: index * ROW_HEIGHT,
                  height: ROW_HEIGHT,
                  paddingLeft: node.parentId === null ? 8 : 20,
                }}
              >
                <span
                  className="swatch"
                  style={{ backgroundColor: `rgb(${r},${g},${b})` }}
                />
                <span className="tree-name" title={node.name}>
                  {node.name}
                </span>
                <span className="tree-meta">×{node.instanceCount}</span>
              </li>
            );
          })}
        </ul>
      </div>
    </aside>
  );
}
