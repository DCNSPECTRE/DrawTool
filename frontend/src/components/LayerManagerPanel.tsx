import { useDocumentStore } from "@/store/documentStore";

export function LayerManagerPanel() {
  const layers = useDocumentStore((s) => s.doc.layers);
  const toggleLayerVisibility = useDocumentStore((s) => s.toggleLayerVisibility);

  return (
    <aside className="panel">
      <div className="panel-header">Layer Table</div>
      <ul className="layer-list">
        {Object.values(layers).map((layer) => {
          const col = layer.colorOverrideRgba ?? layer.sourceRgbMatch ?? 0xffcbd5e1;
          const r = col & 0xff;
          const g = (col >> 8) & 0xff;
          const b = (col >> 16) & 0xff;
          return (
            <li key={layer.id} className="layer-item">
              <label className="layer-label">
                <input
                  type="checkbox"
                  checked={layer.visible}
                  onChange={() => toggleLayerVisibility(layer.id)}
                />
                <span
                  className="swatch"
                  style={{ backgroundColor: `rgb(${r},${g},${b})` }}
                />
                <span className="layer-name">{layer.name}</span>
              </label>
              <span className="layer-lw">{layer.lineweightMm.toFixed(2)}</span>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
