import { getViewPresetMatrix } from "@/engine/viewPresets";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import type { BalloonShape, HatchRegion, ProjectionTier, StandardViewOrientation } from "@/types/cad";

export interface PropertyInspectorProps {
  onChangeOrientation?: (orientation: StandardViewOrientation) => void;
  onChangeTier?: (tier: ProjectionTier) => void;
}

export function PropertyInspector({
  onChangeOrientation,
  onChangeTier,
}: PropertyInspectorProps = {}) {
  const doc = useDocumentStore((s) => s.doc);
  const updateDimension = useDocumentStore((s) => s.updateDimension);
  const deleteDimension = useDocumentStore((s) => s.deleteDimension);
  const updateSketchEntity = useDocumentStore((s) => s.updateSketchEntity);
  const deleteSketchEntity = useDocumentStore((s) => s.deleteSketchEntity);
  const updateHatchRegion = useDocumentStore((s) => s.updateHatchRegion);
  const deleteHatchRegion = useDocumentStore((s) => s.deleteHatchRegion);
  const updateBalloon = useDocumentStore((s) => s.updateBalloon);
  const deleteBalloon = useDocumentStore((s) => s.deleteBalloon);
  const updateView = useDocumentStore((s) => s.updateView);
  const setViewOrientation = useDocumentStore((s) => s.setViewOrientation);
  const setViewProjectionTier = useDocumentStore((s) => s.setViewProjectionTier);
  const toggleNodesVisibility = useDocumentStore((s) => s.toggleNodesVisibility);
  const isolateNodes = useDocumentStore((s) => s.isolateNodes);

  const selection = useViewportStore((s) => s.selection);
  const setSelection = useViewportStore((s) => s.setSelection);

  const layers = Object.values(doc.layers).sort((a, b) => a.id - b.id);
  const activeView = doc.views.find((v) => v.id === doc.activeViewId) ?? doc.views[0];

  const renderLayerSelect = (value: number, onChange: (id: number) => void) => (
    <label className="insp-row">
      Layer
      <select value={value} onChange={(e) => onChange(Number(e.target.value))}>
        {layers.map((l) => (
          <option key={l.id} value={l.id}>
            {l.id}: {l.name}
          </option>
        ))}
      </select>
    </label>
  );

  let body: React.ReactNode = null;

  if (selection?.kind === "dimension") {
    const dim = doc.dimensions.find((d) => d.id === selection.id);
    if (dim) {
      body = (
        <div className="insp-body">
          <div className="insp-title">Dimension ({dim.kind})</div>
          <label className="insp-row">
            Value
            <input readOnly value={dim.measuredValueMm.toFixed(dim.precision ?? 1)} />
          </label>
          <label className="insp-row">
            Override
            <input
              value={dim.overrideText ?? ""}
              onChange={(e) => updateDimension(dim.id, { overrideText: e.target.value || undefined })}
              placeholder="(auto)"
            />
          </label>
          <label className="insp-row">
            Prefix
            <input
              value={dim.prefix ?? ""}
              onChange={(e) => updateDimension(dim.id, { prefix: e.target.value || undefined })}
            />
          </label>
          <label className="insp-row">
            Suffix
            <input
              value={dim.suffix ?? ""}
              onChange={(e) => updateDimension(dim.id, { suffix: e.target.value || undefined })}
            />
          </label>
          <label className="insp-row">
            +Tol (mm)
            <input
              type="number"
              step="0.1"
              value={dim.toleranceUpperMm ?? ""}
              onChange={(e) =>
                updateDimension(dim.id, {
                  toleranceUpperMm: e.target.value === "" ? undefined : Number(e.target.value),
                })
              }
            />
          </label>
          <label className="insp-row">
            -Tol (mm)
            <input
              type="number"
              step="0.1"
              value={dim.toleranceLowerMm ?? ""}
              onChange={(e) =>
                updateDimension(dim.id, {
                  toleranceLowerMm: e.target.value === "" ? undefined : Number(e.target.value),
                })
              }
            />
          </label>
          <label className="insp-row">
            Precision
            <input
              type="number"
              min={0}
              max={4}
              value={dim.precision ?? 1}
              onChange={(e) =>
                updateDimension(dim.id, { precision: Math.max(0, Math.min(4, Number(e.target.value))) })
              }
            />
          </label>
          {renderLayerSelect(dim.layerId, (layerId) => updateDimension(dim.id, { layerId }))}
          <button
            className="btn danger"
            onClick={() => {
              deleteDimension(dim.id);
              setSelection(null);
            }}
          >
            Delete Dimension
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "sketch") {
    const sk = doc.sketchEntities.find((s) => s.id === selection.id);
    if (sk) {
      body = (
        <div className="insp-body">
          <div className="insp-title">Sketch ({sk.kind})</div>
          <div className="insp-meta">ID: {sk.id}</div>
          {sk.kind === "circle" && (
            <div className="insp-meta">
              Center: ({sk.center.x.toFixed(1)}, {sk.center.y.toFixed(1)}) mm<br />
              Radius: {sk.radiusMm.toFixed(2)} mm
            </div>
          )}
          {sk.kind === "line" && (
            <div className="insp-meta">
              Length: {Math.hypot(sk.p1.x - sk.p0.x, sk.p1.y - sk.p0.y).toFixed(2)} mm
            </div>
          )}
          {renderLayerSelect(sk.layerId, (layerId) => updateSketchEntity(sk.id, { layerId }))}
          <button
            className="btn danger"
            onClick={() => {
              deleteSketchEntity(sk.id);
              setSelection(null);
            }}
          >
            Delete Sketch
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "hatch") {
    const h = doc.hatches.find((x) => x.id === selection.id);
    if (h) {
      body = (
        <div className="insp-body">
          <div className="insp-title">Hatch Region</div>
          <label className="insp-row">
            Pattern
            <select
              value={h.pattern}
              onChange={(e) =>
                updateHatchRegion(h.id, { pattern: e.target.value as HatchRegion["pattern"] })
              }
            >
              {(["SOLID", "ANSI31", "ANSI32", "ISO_STEEL", "CONCRETE"] as const).map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          </label>
          <label className="insp-row">
            Scale
            <input
              type="number"
              min={0.1}
              step={0.1}
              value={h.scale}
              onChange={(e) => updateHatchRegion(h.id, { scale: Math.max(0.1, Number(e.target.value)) })}
            />
          </label>
          <label className="insp-row">
            Angle°
            <input
              type="number"
              step={5}
              value={h.angleDeg}
              onChange={(e) => updateHatchRegion(h.id, { angleDeg: Number(e.target.value) })}
            />
          </label>
          {renderLayerSelect(h.layerId, (layerId) => updateHatchRegion(h.id, { layerId }))}
          <button
            className="btn danger"
            onClick={() => {
              deleteHatchRegion(h.id);
              setSelection(null);
            }}
          >
            Delete Hatch
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "balloon") {
    const b = doc.balloons.find((x) => x.id === selection.id);
    if (b) {
      body = (
        <div className="insp-body">
          <div className="insp-title">Balloon Callout</div>
          <label className="insp-row">
            Item #
            <input
              type="number"
              min={1}
              value={b.itemNumber}
              onChange={(e) => updateBalloon(b.id, { itemNumber: Math.max(1, Number(e.target.value)) })}
            />
          </label>
          <label className="insp-row">
            Shape
            <select
              value={b.shape}
              onChange={(e) => updateBalloon(b.id, { shape: e.target.value as BalloonShape })}
            >
              {(["circle", "split_circle", "triangle", "hexagon"] as const).map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </label>
          <label className="insp-row">
            Label
            <input
              value={b.customLabel ?? ""}
              onChange={(e) => updateBalloon(b.id, { customLabel: e.target.value || undefined })}
              placeholder="(item #)"
            />
          </label>
          <button
            className="btn danger"
            onClick={() => {
              deleteBalloon(b.id);
              setSelection(null);
            }}
          >
            Delete Balloon
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "xcaf") {
    const node = doc.xcafNodes.find((n) => n.nodeId === selection.id);
    if (node) {
      const hidden = doc.hiddenNodeIds.includes(node.nodeId);
      body = (
        <div className="insp-body">
          <div className="insp-title">{node.name}</div>
          <div className="insp-meta">
            <div><strong>Path:</strong> {node.fullPath ?? node.name}</div>
            {node.partNumber && <div><strong>Part #:</strong> {node.partNumber}</div>}
            {node.description && <div><strong>Desc:</strong> {node.description}</div>}
            {node.material && <div><strong>Material:</strong> {node.material}</div>}
            {node.massKg !== undefined && node.massKg > 0 && (
              <div><strong>Mass:</strong> {node.massKg.toFixed(2)} kg</div>
            )}
            <div><strong>Instances:</strong> {node.instanceCount}</div>
            {node.customProperties &&
              Object.entries(node.customProperties).map(([k, v]) => (
                <div key={k}><strong>{k}:</strong> {v}</div>
              ))}
          </div>
          <div className="insp-btn-row">
            <button
              className="btn"
              onClick={() => toggleNodesVisibility([node.nodeId], !hidden)}
            >
              {hidden ? "Show" : "Hide"}
            </button>
            <button className="btn" onClick={() => isolateNodes([node.nodeId])}>
              Isolate
            </button>
          </div>
        </div>
      );
    }
  }

  if (!body && activeView) {
    body = (
      <div className="insp-body">
        <div className="insp-title">Active View</div>
        <label className="insp-row">
          Name
          <input
            value={activeView.name}
            onChange={(e) => updateView(activeView.id, { name: e.target.value })}
          />
        </label>
        <label className="insp-row">
          Scale
          <input
            type="number"
            step="0.005"
            min="0.0001"
            value={activeView.scale}
            onChange={(e) =>
              updateView(activeView.id, { scale: Math.max(0.0001, Number(e.target.value) || 0.01) })
            }
          />
        </label>
        <label className="insp-row">
          Orient
          <select
            value={activeView.orientation ?? "top"}
            onChange={(e) => {
              const orientation = e.target.value as StandardViewOrientation;
              if (onChangeOrientation) {
                onChangeOrientation(orientation);
              } else {
                setViewOrientation(activeView.id, orientation, getViewPresetMatrix(orientation));
              }
            }}
          >
            {(["top", "front", "back", "left", "right", "isometric"] as const).map((o) => (
              <option key={o} value={o}>{o}</option>
            ))}
          </select>
        </label>
        <label className="insp-row">
          Tier
          <select
            value={activeView.projectionTier}
            onChange={(e) => {
              const tier = e.target.value as ProjectionTier;
              if (onChangeTier) {
                onChangeTier(tier);
              } else {
                setViewProjectionTier(activeView.id, tier);
              }
            }}
          >
            <option value="FastPreview">FastPreview</option>
            <option value="HlrPoly">HlrPoly</option>
            <option value="HlrExact">HlrExact</option>
          </select>
        </label>
        <div className="insp-meta">
          <div>Kind: {activeView.kind}</div>
          <div>Sketches: {doc.sketchEntities.length}</div>
          <div>Dimensions: {doc.dimensions.length}</div>
          <div>Hatches: {doc.hatches.length}</div>
          <div>Balloons: {doc.balloons.length}</div>
        </div>
      </div>
    );
  }

  return (
    <aside className="right-rail">
      <div className="panel-header">Properties</div>
      {body}
    </aside>
  );
}
