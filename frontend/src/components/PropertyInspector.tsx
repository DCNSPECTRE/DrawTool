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
  const deleteBomTable = useDocumentStore((s) => s.deleteBomTable);
  const updateCustomTable = useDocumentStore((s) => s.updateCustomTable);
  const deleteCustomTable = useDocumentStore((s) => s.deleteCustomTable);
  const updateScaleBar = useDocumentStore((s) => s.updateScaleBar);
  const deleteScaleBar = useDocumentStore((s) => s.deleteScaleBar);
  const updateCompass = useDocumentStore((s) => s.updateCompass);
  const deleteCompass = useDocumentStore((s) => s.deleteCompass);
  const updateRevisionCloud = useDocumentStore((s) => s.updateRevisionCloud);
  const deleteRevisionCloud = useDocumentStore((s) => s.deleteRevisionCloud);
  const updateLeaderNote = useDocumentStore((s) => s.updateLeaderNote);
  const deleteLeaderNote = useDocumentStore((s) => s.deleteLeaderNote);
  const assignNodesToLayer = useDocumentStore((s) => s.assignNodesToLayer);
  const setNodesColorOverride = useDocumentStore((s) => s.setNodesColorOverride);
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
  } else if (selection?.kind === "scale_bar") {
    const sb = doc.scaleBars.find((x) => x.id === selection.id);
    if (sb) {
      body = (
        <div className="insp-body">
          <div className="insp-title">Scale Bar</div>
          <label className="insp-row">
            Label
            <input
              value={sb.label ?? ""}
              onChange={(e) => updateScaleBar(sb.id, { label: e.target.value || undefined })}
              placeholder="(auto scale)"
            />
          </label>
          <label className="insp-row">
            Units
            <select
              value={sb.units}
              onChange={(e) => updateScaleBar(sb.id, { units: e.target.value as "mm" | "m" | "ft" })}
            >
              <option value="mm">mm</option>
              <option value="m">m</option>
              <option value="ft">ft</option>
            </select>
          </label>
          <label className="insp-row">
            Style
            <select
              value={sb.style}
              onChange={(e) => updateScaleBar(sb.id, { style: e.target.value as "alternating" | "ticks" })}
            >
              <option value="alternating">Alternating</option>
              <option value="ticks">Ticks</option>
            </select>
          </label>
          <label className="insp-row">
            Width
            <input
              type="number"
              min={30}
              max={400}
              value={sb.widthMm}
              onChange={(e) => updateScaleBar(sb.id, { widthMm: Math.max(30, Number(e.target.value) || 80) })}
            />
          </label>
          <label className="insp-row">
            Divisions
            <input
              type="number"
              min={2}
              max={10}
              value={sb.divisions}
              onChange={(e) => updateScaleBar(sb.id, { divisions: Math.max(2, Math.min(10, Number(e.target.value) || 4)) })}
            />
          </label>
          <button
            className="btn danger"
            onClick={() => {
              deleteScaleBar(sb.id);
              setSelection(null);
            }}
          >
            Delete Scale Bar
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "compass") {
    const cmp = doc.compasses.find((x) => x.id === selection.id);
    if (cmp) {
      body = (
        <div className="insp-body">
          <div className="insp-title">Compass / North Arrow</div>
          <label className="insp-row">
            Style
            <select
              value={cmp.style}
              onChange={(e) =>
                updateCompass(cmp.id, { style: e.target.value as "north_arrow" | "compass_rose" })
              }
            >
              <option value="north_arrow">North Arrow</option>
              <option value="compass_rose">Compass Rose</option>
            </select>
          </label>
          <label className="insp-row">
            Rotation°
            <input
              type="number"
              step={5}
              value={cmp.rotationDeg}
              onChange={(e) => updateCompass(cmp.id, { rotationDeg: Number(e.target.value) || 0 })}
            />
          </label>
          <label className="insp-row">
            Radius
            <input
              type="number"
              min={6}
              max={80}
              value={cmp.radiusMm}
              onChange={(e) => updateCompass(cmp.id, { radiusMm: Math.max(6, Number(e.target.value) || 16) })}
            />
          </label>
          <label className="insp-row">
            Label
            <input
              value={cmp.label ?? "N"}
              onChange={(e) => updateCompass(cmp.id, { label: e.target.value || "N" })}
            />
          </label>
          <button
            className="btn danger"
            onClick={() => {
              deleteCompass(cmp.id);
              setSelection(null);
            }}
          >
            Delete Compass
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "rev_cloud") {
    const cl = doc.revisionClouds.find((x) => x.id === selection.id);
    if (cl) {
      body = (
        <div className="insp-body">
          <div className="insp-title">{cl.inverted ? "Reverse Cloud" : "Revision Cloud"}</div>
          <label className="insp-row">
            Direction
            <select
              value={cl.inverted ? "reverse" : "normal"}
              onChange={(e) => updateRevisionCloud(cl.id, { inverted: e.target.value === "reverse" })}
            >
              <option value="normal">Normal (Outward)</option>
              <option value="reverse">Reverse (Inward)</option>
            </select>
          </label>
          <label className="insp-row">
            Arc Chord
            <input
              type="number"
              min={2}
              step={2}
              value={Math.round(cl.arcChordMm)}
              onChange={(e) =>
                updateRevisionCloud(cl.id, { arcChordMm: Math.max(2, Number(e.target.value) || 15) })
              }
            />
          </label>
          {renderLayerSelect(cl.layerId, (layerId) => updateRevisionCloud(cl.id, { layerId }))}
          <button
            className="btn danger"
            onClick={() => {
              deleteRevisionCloud(cl.id);
              setSelection(null);
            }}
          >
            Delete Cloud
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "leader_note") {
    const nt = doc.leaderNotes.find((x) => x.id === selection.id);
    if (nt) {
      body = (
        <div className="insp-body">
          <div className="insp-title">{nt.hasLeader ? "Leader Note" : "Text Note"}</div>
          <label className="insp-col">
            Text
            <textarea
              className="insp-textarea"
              rows={4}
              value={nt.text}
              onChange={(e) => updateLeaderNote(nt.id, { text: e.target.value })}
            />
          </label>
          <label className="insp-row">
            Size (mm)
            <input
              type="number"
              min={1.5}
              step={0.5}
              value={Number(nt.fontSizeMm.toFixed(1))}
              onChange={(e) =>
                updateLeaderNote(nt.id, { fontSizeMm: Math.max(1.5, Number(e.target.value) || 3.5) })
              }
            />
          </label>
          <label className="insp-row">
            Leader
            <input
              type="checkbox"
              checked={nt.hasLeader}
              onChange={(e) => updateLeaderNote(nt.id, { hasLeader: e.target.checked })}
            />
          </label>
          {nt.hasLeader && (
            <label className="insp-row">
              Arrow
              <select
                value={nt.arrowStyle}
                onChange={(e) =>
                  updateLeaderNote(nt.id, {
                    arrowStyle: e.target.value as "closed_filled" | "open" | "dot" | "none",
                  })
                }
              >
                <option value="closed_filled">Closed Filled</option>
                <option value="open">Open</option>
                <option value="dot">Dot</option>
                <option value="none">None</option>
              </select>
            </label>
          )}
          {renderLayerSelect(nt.layerId, (layerId) => updateLeaderNote(nt.id, { layerId }))}
          <button
            className="btn danger"
            onClick={() => {
              deleteLeaderNote(nt.id);
              setSelection(null);
            }}
          >
            Delete Note
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "custom_table") {
    const tbl = doc.customTables.find((x) => x.id === selection.id);
    if (tbl) {
      body = (
        <div className="insp-body">
          <div className="insp-title">Custom Table</div>
          <label className="insp-row">
            Title
            <input
              value={tbl.title}
              onChange={(e) => updateCustomTable(tbl.id, { title: e.target.value })}
            />
          </label>
          <div className="insp-meta">
            {tbl.columns.length} cols × {tbl.rows.length} rows
          </div>
          <div className="insp-btn-row">
            <button
              className="btn"
              onClick={() =>
                updateCustomTable(tbl.id, {
                  rows: [...tbl.rows, tbl.columns.map(() => "")],
                })
              }
            >
              + Row
            </button>
            <button
              className="btn"
              onClick={() =>
                updateCustomTable(tbl.id, {
                  columns: [
                    ...tbl.columns,
                    { id: `c-${Date.now().toString(36)}`, header: `Col ${tbl.columns.length + 1}`, widthMm: 30 },
                  ],
                  rows: tbl.rows.map((r) => [...r, ""]),
                })
              }
            >
              + Col
            </button>
          </div>
          <button
            className="btn danger"
            onClick={() => {
              deleteCustomTable(tbl.id);
              setSelection(null);
            }}
          >
            Delete Table
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "bom") {
    const tbl = doc.bomTables.find((x) => x.id === selection.id);
    if (tbl) {
      body = (
        <div className="insp-body">
          <div className="insp-title">BOM Table</div>
          <div className="insp-meta">{tbl.rows.length} rows on sheet</div>
          <button
            className="btn danger"
            onClick={() => {
              deleteBomTable(tbl.id);
              setSelection(null);
            }}
          >
            Remove from Sheet
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "xcaf") {
    const node = doc.xcafNodes.find((n) => n.nodeId === selection.id);
    if (node) {
      const hidden = doc.hiddenNodeIds.includes(node.nodeId);
      const effRgba = doc.nodeColorOverrides[node.nodeId] ?? node.rgba;
      const hex = `#${(effRgba & 0xff).toString(16).padStart(2, "0")}${((effRgba >>> 8) & 0xff).toString(16).padStart(2, "0")}${((effRgba >>> 16) & 0xff).toString(16).padStart(2, "0")}`;
      const assignedLayer = doc.nodeLayerOverrides[node.nodeId];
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
          <label className="insp-row">
            Color
            <span style={{ display: "flex", gap: 4, alignItems: "center" }}>
              <input
                type="color"
                className="layer-color-input"
                value={hex}
                onChange={(e) => {
                  const clean = e.target.value.replace("#", "");
                  const r = parseInt(clean.slice(0, 2), 16) || 0;
                  const g = parseInt(clean.slice(2, 4), 16) || 0;
                  const b = parseInt(clean.slice(4, 6), 16) || 0;
                  setNodesColorOverride([node.nodeId], (r | (g << 8) | (b << 16) | (0xff << 24)) >>> 0);
                }}
              />
              {doc.nodeColorOverrides[node.nodeId] !== undefined && (
                <button
                  type="button"
                  className="btn-icon"
                  onClick={() => setNodesColorOverride([node.nodeId], null)}
                  title="Reset color"
                >
                  ↺
                </button>
              )}
            </span>
          </label>
          <label className="insp-row">
            Layer
            <select
              value={assignedLayer !== undefined ? String(assignedLayer) : ""}
              onChange={(e) =>
                assignNodesToLayer(
                  [node.nodeId],
                  e.target.value === "" ? null : Number(e.target.value)
                )
              }
            >
              <option value="">Default</option>
              {layers.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.id}: {l.name}
                </option>
              ))}
            </select>
          </label>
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
