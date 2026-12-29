import { useState } from "react";
import {
  AUTO_LAYER_STRATEGIES,
  generateSmartAutoLayers,
  type AutoLayerStrategy,
} from "@/engine/autoLayering";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import { ALL_LINETYPES, type IsoLineweightMm, type LinetypeId } from "@/types/cad";

const LINEWEIGHTS: IsoLineweightMm[] = [0.13, 0.18, 0.25, 0.35, 0.5, 0.7, 1.0, 1.4, 2.0];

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
  const nodeColorOverrides = useDocumentStore((s) => s.doc.nodeColorOverrides);
  const addLayer = useDocumentStore((s) => s.addLayer);
  const updateLayer = useDocumentStore((s) => s.updateLayer);
  const deleteLayer = useDocumentStore((s) => s.deleteLayer);
  const setLayerColorOverride = useDocumentStore((s) => s.setLayerColorOverride);
  const setNodesColorOverride = useDocumentStore((s) => s.setNodesColorOverride);
  const applyAutoColorAndLayers = useDocumentStore((s) => s.applyAutoColorAndLayers);

  const activeLayerId = useViewportStore((s) => s.activeLayerId);
  const setActiveLayerId = useViewportStore((s) => s.setActiveLayerId);
  const setStatus = useViewportStore((s) => s.setStatusMessage);

  const [strategy, setStrategy] = useState<AutoLayerStrategy>("smart_category");

  const layerList = Object.values(layers).sort((a, b) => a.id - b.id);
  const hasAnyColors =
    layerList.some((l) => l.colorOverrideRgba !== null) ||
    Object.keys(nodeColorOverrides).length > 0;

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
    const result = generateSmartAutoLayers(xcafNodes, layers, strategy);
    applyAutoColorAndLayers(result.layers, result.nodeLayerMap, undefined);
    const stratLabel = AUTO_LAYER_STRATEGIES.find((s) => s.id === strategy)?.label ?? strategy;
    setStatus(
      `Auto-colored (${stratLabel}): ${Object.keys(result.layers).length - 1} layers assigned to ${result.nodeLayerMap.size} parts`
    );
  };

  const handleClearColors = () => {
    for (const l of layerList) {
      if (l.colorOverrideRgba !== null) setLayerColorOverride(l.id, null);
    }
    const ids = Object.keys(nodeColorOverrides).map(Number).filter(Number.isFinite);
    if (ids.length > 0) setNodesColorOverride(ids, null);
    setStatus("Cleared all layer & node color overrides");
  };

  return (
    <aside className="panel layer-panel">
      <div className="panel-header-row">
        <span className="panel-header">Layers ({layerList.length})</span>
        <div className="panel-actions">
          <button className="btn-mini" onClick={handleAddLayer} title="Add layer">
            + Layer
          </button>
          {hasAnyColors && (
            <button
              className="btn-mini"
              onClick={handleClearColors}
              title="Reset all layer and node color overrides back to default/B&W"
            >
              Clear Colors
            </button>
          )}
        </div>
      </div>
      <div className="layer-auto-row">
        <select
          className="mini-select"
          value={strategy}
          onChange={(e) => setStrategy(e.target.value as AutoLayerStrategy)}
          title="Auto-color grouping strategy"
        >
          {AUTO_LAYER_STRATEGIES.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
        <button
          className="btn-mini"
          onClick={handleAutoLayer}
          disabled={xcafNodes.length === 0}
          title="Group parts into semantic CAD layers with distinct print-friendly colors"
        >
          Auto Color &amp; Layer
        </button>
      </div>
      <div
        className="layer-legend-bar"
        title="Layer flags: V = Visible, F = Freeze (hides & skips snap/export), L = Lock (read-only), P = Plot (include in PDF/SVG/DXF export)"
      >
        <span><strong>V</strong> Visible</span>
        <span><strong>F</strong> Freeze</span>
        <span><strong>L</strong> Lock</span>
        <span><strong>P</strong> Plot</span>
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
                    {ALL_LINETYPES.map((lt) => (
                      <option key={lt.id} value={lt.id}>
                        {lt.label}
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
