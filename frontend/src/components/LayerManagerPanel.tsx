import { generateAutoLayersFromXcaf } from "@/engine/autoLayering";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import type { IsoLineweightMm, LinetypeId } from "@/types/cad";

const LINEWEIGHTS: IsoLineweightMm[] = [0.13, 0.18, 0.25, 0.35, 0.5, 0.7, 1.0, 1.4, 2.0];
const LINETYPES: LinetypeId[] = ["Continuous", "Hidden", "Center", "Phantom", "Section"];

function rgbaToCssHex(rgba: number): string {
  const r = (rgba & 0xff).toString(16).padStart(2, "0");
  const g = ((rgba >>> 8) & 0xff).toString(16).padStart(2, "0");
  const b = ((rgba >>> 16) & 0xff).toString(16).padStart(2, "0");
  return `#${r}${g}${b}`;
}

function cssHexToPackedRgba(hex: string): number {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  return (r | (g << 8) | (b << 16) | (0xff << 24)) >>> 0;
}

export function LayerManagerPanel() {
  const layers = useDocumentStore((s) => s.doc.layers);
  const xcafNodes = useDocumentStore((s) => s.doc.xcafNodes);
  const addLayer = useDocumentStore((s) => s.addLayer);
  const updateLayer = useDocumentStore((s) => s.updateLayer);
  const deleteLayer = useDocumentStore((s) => s.deleteLayer);
  const setLayerColorOverride = useDocumentStore((s) => s.setLayerColorOverride);
  const applyAutoColorAndLayers = useDocumentStore((s) => s.applyAutoColorAndLayers);

  const activeLayerId = useViewportStore((s) => s.activeLayerId);
  const setActiveLayerId = useViewportStore((s) => s.setActiveLayerId);
  const setStatus = useViewportStore((s) => s.setStatusMessage);

  const layerList = Object.values(layers).sort((a, b) => a.id - b.id);

  const handleAddLayer = () => {
    const id = addLayer({
      name: `Layer ${layerList.length}`,
      visible: true,
      frozen: false,
      locked: false,
      colorOverrideRgba: null,
      lineweightMm: 0.25,
      linetype: "Continuous",
      plottable: true,
      sourceRgbMatch: 0xffcbd5e1,
    });
    setActiveLayerId(id);
  };

  const handleAutoLayer = () => {
    if (xcafNodes.length === 0) {
      setStatus("Auto Color & Layer: import a 3D model first");
      return;
    }
    const result = generateAutoLayersFromXcaf(xcafNodes, layers);
    const colorMap = new Map<number, number>();
    for (const node of xcafNodes) {
      if (node.isAssembly || node.suppressed) continue;
      if (node.rgba) colorMap.set(node.nodeId, node.rgba >>> 0);
    }
    applyAutoColorAndLayers(result.layers, result.nodeLayerMap, colorMap);
    setStatus(
      `Auto-applied ${Object.keys(result.layers).length} layers and colors to ${result.nodeLayerMap.size} parts`
    );
  };

  return (
    <aside className="panel layer-panel">
      <div className="panel-header-row">
        <span className="panel-header">Layers ({layerList.length})</span>
        <div className="panel-actions">
          <button className="btn-mini" onClick={handleAddLayer} title="Add layer">
            + Layer
          </button>
          <button
            className="btn-mini"
            onClick={handleAutoLayer}
            disabled={xcafNodes.length === 0}
            title="Auto-create layers and apply colors from 3D model appearances"
          >
            Auto Color &amp; Layer
          </button>
        </div>
      </div>
      <div className="layer-scroll">
        <ul className="layer-list">
          {layerList.map((layer) => {
            const col = layer.colorOverrideRgba ?? layer.sourceRgbMatch ?? 0xffcbd5e1;
            const isActive = activeLayerId === layer.id;
            return (
              <li
                key={layer.id}
                className={`layer-card ${isActive ? "active" : ""}`}
                onClick={() => setActiveLayerId(layer.id)}
              >
                <div className="layer-card-top">
                  <span className="layer-name" title={layer.name}>
                    {layer.id}: {layer.name}
                  </span>
                  {layer.id !== 0 && (
                    <button
                      type="button"
                      className="btn-icon"
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteLayer(layer.id);
                      }}
                      title="Delete layer"
                    >
                      ×
                    </button>
                  )}
                </div>
                <div className="layer-card-controls" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    className={`flag-btn ${layer.visible ? "on" : ""}`}
                    onClick={() => updateLayer(layer.id, { visible: !layer.visible })}
                    title="Visibility On/Off"
                  >
                    V
                  </button>
                  <button
                    type="button"
                    className={`flag-btn ${layer.frozen ? "warn" : ""}`}
                    onClick={() => updateLayer(layer.id, { frozen: !layer.frozen })}
                    title="Freeze/Thaw"
                  >
                    F
                  </button>
                  <button
                    type="button"
                    className={`flag-btn ${layer.locked ? "warn" : ""}`}
                    onClick={() => updateLayer(layer.id, { locked: !layer.locked })}
                    title="Lock/Unlock"
                  >
                    L
                  </button>
                  <button
                    type="button"
                    className={`flag-btn ${layer.plottable ? "on" : ""}`}
                    onClick={() => updateLayer(layer.id, { plottable: !layer.plottable })}
                    title="Plot/No-Plot"
                  >
                    P
                  </button>
                  <input
                    type="color"
                    className="layer-color-input"
                    value={rgbaToCssHex(col)}
                    onChange={(e) =>
                      setLayerColorOverride(layer.id, cssHexToPackedRgba(e.target.value))
                    }
                    title="Color override"
                  />
                  {layer.colorOverrideRgba !== null && (
                    <button
                      type="button"
                      className="btn-icon"
                      onClick={() => setLayerColorOverride(layer.id, null)}
                      title="Reset to 3D RGB color"
                    >
                      ↺
                    </button>
                  )}
                  <select
                    className="mini-select"
                    value={layer.lineweightMm}
                    onChange={(e) =>
                      updateLayer(layer.id, {
                        lineweightMm: Number(e.target.value) as IsoLineweightMm,
                      })
                    }
                    title="ISO Lineweight (mm)"
                  >
                    {LINEWEIGHTS.map((lw) => (
                      <option key={lw} value={lw}>
                        {lw.toFixed(2)}
                      </option>
                    ))}
                  </select>
                  <select
                    className="mini-select"
                    value={layer.linetype}
                    onChange={(e) =>
                      updateLayer(layer.id, { linetype: e.target.value as LinetypeId })
                    }
                    title="Linetype"
                  >
                    {LINETYPES.map((lt) => (
                      <option key={lt} value={lt}>
                        {lt}
                      </option>
                    ))}
                  </select>
                  <select
                    className="mini-select"
                    value={String(Math.round((layer.opacity ?? 1) * 100))}
                    onChange={(e) => {
                      const pct = Number(e.target.value);
                      updateLayer(layer.id, { opacity: pct >= 100 ? undefined : pct / 100 });
                    }}
                    title="Layer Opacity"
                  >
                    <option value="100">100%</option>
                    <option value="75">75%</option>
                    <option value="50">50%</option>
                    <option value="30">30%</option>
                    <option value="15">15%</option>
                  </select>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </aside>
  );
}
