import { useDocumentStore } from "@/store/documentStore";

export function AssemblyTreePanel() {
  const nodes = useDocumentStore((s) => s.doc.xcafNodes);
  const projectName = useDocumentStore((s) => s.doc.projectName);

  return (
    <aside className="panel">
      <div className="panel-header">XCAF Assembly Tree</div>
      <div className="panel-subtitle">{projectName}</div>
      <ul className="tree-list">
        {nodes.map((node) => {
          const r = node.rgba & 0xff;
          const g = (node.rgba >> 8) & 0xff;
          const b = (node.rgba >> 16) & 0xff;
          return (
            <li
              key={node.nodeId}
              className="tree-item"
              style={{ paddingLeft: node.parentId === null ? 8 : 20 }}
            >
              <span
                className="swatch"
                style={{ backgroundColor: `rgb(${r},${g},${b})` }}
              />
              <span className="tree-name">{node.name}</span>
              <span className="tree-meta">×{node.instanceCount}</span>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
