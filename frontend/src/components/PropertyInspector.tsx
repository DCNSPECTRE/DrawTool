import { useEffect, useState } from "react";
import {
  DEFAULT_BOM_COL_WIDTHS,
  DEFAULT_HOLE_COL_WIDTHS,
  DEFAULT_REVISION_COL_WIDTHS,
  buildBomTableGrid,
  buildGeneralTableGrid,
  buildHoleTableGrid,
  buildRevisionTableGrid,
} from "@/engine/annotationSymbols";
import { buildSectionViewMatrix } from "@/engine/derivedViewGeometry";
import { geometryStore } from "@/engine/geometryStore";
import {
  computeDetailFrameSizeForScale,
  computeViewFrameSizeForScale,
  resizeViewRectKeepingCenter,
} from "@/engine/sheetLayout";
import {
  applyBomColumnWidths,
  computeAutoFitColumnWidths,
  scaleColumnWidthsToTotal,
} from "@/engine/tableResize";
import {
  downloadTemplateFile,
  DRAWING_COLUMN_SECTION_PRESETS,
  saveCustomTitleBlockToLibrary,
  type DrawingColumnSectionPresetId,
} from "@/engine/titleBlockEngine";
import {
  CAD_SCALE_PRESETS,
  formatScaleRatio,
  getViewPresetMatrix,
  parseScaleInput,
  STANDARD_VIEW_PRESETS,
  VIEW_DISPLAY_STYLES,
  type StandardPresetKey,
} from "@/engine/viewPresets";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import {
  ALL_LINETYPES,
  BODY_DISPLAY_OVERRIDE_OPTIONS,
  CAD_FONT_FAMILIES,
  type BalloonShape,
  type BodyDisplayOverride,
  type GdtCharacteristic,
  type HatchRegion,
  type IsoLineweightMm,
  type LinetypeId,
  type ProjectionAngleStandard,
  type ProjectionTier,
  type StandardViewOrientation,
  type TextStyleCategory,
  type TitleBlockColumnSection,
  type ViewDisplayStyle,
  type WeldSymbol,
} from "@/types/cad";

const LINEWEIGHTS: IsoLineweightMm[] = [0.13, 0.18, 0.25, 0.35, 0.5, 0.7, 1.0, 1.4, 2.0];

export interface PropertyInspectorProps {
  onChangeOrientation?: (orientation: StandardViewOrientation, viewId?: number) => void;
  onChangeTier?: (tier: ProjectionTier, viewId?: number) => void;
  onReprojectView?: (viewId: number) => void;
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

export function PropertyInspector({
  onChangeOrientation,
  onChangeTier,
  onReprojectView,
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
  const upsertBomTable = useDocumentStore((s) => s.upsertBomTable);
  const deleteBomTable = useDocumentStore((s) => s.deleteBomTable);
  const updateCustomTable = useDocumentStore((s) => s.updateCustomTable);
  const deleteCustomTable = useDocumentStore((s) => s.deleteCustomTable);
  const updateScaleBar = useDocumentStore((s) => s.updateScaleBar);
  const deleteScaleBar = useDocumentStore((s) => s.deleteScaleBar);
  const updateCompass = useDocumentStore((s) => s.updateCompass);
  const deleteCompass = useDocumentStore((s) => s.deleteCompass);
  const assignNodesToLayer = useDocumentStore((s) => s.assignNodesToLayer);
  const setNodesColorOverride = useDocumentStore((s) => s.setNodesColorOverride);
  const setNodesOpacityOverride = useDocumentStore((s) => s.setNodesOpacityOverride);
  const setNodesFillOpacityOverride = useDocumentStore((s) => s.setNodesFillOpacityOverride);
  const setNodesLineweightOverride = useDocumentStore((s) => s.setNodesLineweightOverride);
  const setNodesLinetypeOverride = useDocumentStore((s) => s.setNodesLinetypeOverride);
  const setNodesDisplayStyleOverride = useDocumentStore((s) => s.setNodesDisplayStyleOverride);
  const resetNodesOverrides = useDocumentStore((s) => s.resetNodesOverrides);
  const updateGdtFrame = useDocumentStore((s) => s.updateGdtFrame);
  const deleteGdtFrame = useDocumentStore((s) => s.deleteGdtFrame);
  const updateDatumTag = useDocumentStore((s) => s.updateDatumTag);
  const deleteDatumTag = useDocumentStore((s) => s.deleteDatumTag);
  const updateSurfaceFinish = useDocumentStore((s) => s.updateSurfaceFinish);
  const deleteSurfaceFinish = useDocumentStore((s) => s.deleteSurfaceFinish);
  const updateWeldSymbol = useDocumentStore((s) => s.updateWeldSymbol);
  const deleteWeldSymbol = useDocumentStore((s) => s.deleteWeldSymbol);
  const upsertRevisionTable = useDocumentStore((s) => s.upsertRevisionTable);
  const deleteRevisionTable = useDocumentStore((s) => s.deleteRevisionTable);
  const upsertHoleTable = useDocumentStore((s) => s.upsertHoleTable);
  const deleteHoleTable = useDocumentStore((s) => s.deleteHoleTable);
  const upsertGeneralTable = useDocumentStore((s) => s.upsertGeneralTable);
  const deleteGeneralTable = useDocumentStore((s) => s.deleteGeneralTable);
  const updateProjectionSymbol = useDocumentStore((s) => s.updateProjectionSymbol);
  const deleteProjectionSymbol = useDocumentStore((s) => s.deleteProjectionSymbol);
  const updateTextNote = useDocumentStore((s) => s.updateTextNote);
  const deleteTextNote = useDocumentStore((s) => s.deleteTextNote);
  const updateLeaderNote = useDocumentStore((s) => s.updateLeaderNote);
  const deleteLeaderNote = useDocumentStore((s) => s.deleteLeaderNote);
  const updateCenterMark = useDocumentStore((s) => s.updateCenterMark);
  const deleteCenterMark = useDocumentStore((s) => s.deleteCenterMark);
  const deleteCenterline = useDocumentStore((s) => s.deleteCenterline);
  const updateRevisionCloud = useDocumentStore((s) => s.updateRevisionCloud);
  const deleteRevisionCloud = useDocumentStore((s) => s.deleteRevisionCloud);
  const updateView = useDocumentStore((s) => s.updateView);
  const deleteView = useDocumentStore((s) => s.deleteView);
  const setViewScaleAndResize = useDocumentStore((s) => s.setViewScaleAndResize);
  const setViewAlignmentLocked = useDocumentStore((s) => s.setViewAlignmentLocked);
  const setViewOrientation = useDocumentStore((s) => s.setViewOrientation);
  const setViewProjectionTier = useDocumentStore((s) => s.setViewProjectionTier);
  const updateTitleBlock = useDocumentStore((s) => s.updateTitleBlock);
  const toggleNodesVisibility = useDocumentStore((s) => s.toggleNodesVisibility);
  const isolateNodes = useDocumentStore((s) => s.isolateNodes);

  const selection = useViewportStore((s) => s.selection);
  const workspaceMode = useViewportStore((s) => s.workspaceMode);
  const setSelection = useViewportStore((s) => s.setSelection);
  const clearSelection = useViewportStore((s) => s.clearSelection);
  const setStatus = useViewportStore((s) => s.setStatusMessage);
  const titleBlockEditMode = useViewportStore((s) => s.titleBlockEditMode);

  const layers = Object.values(doc.layers).sort((a, b) => a.id - b.id);
  const activeSheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const activeView = doc.views.find((v) => v.id === doc.activeViewId) ?? doc.views[0];
  const inspectedView =
    selection?.kind === "view"
      ? doc.views.find((v) => v.id === selection.id) ?? activeView
      : activeView;

  const [scaleDraft, setScaleDraft] = useState(
    inspectedView ? formatScaleRatio(inspectedView.scale) : "1:100"
  );
  const [overrideScope, setOverrideScope] = useState<"view" | "all">("view");

  useEffect(() => {
    if (inspectedView) {
      setScaleDraft(formatScaleRatio(inspectedView.scale));
    }
  }, [inspectedView?.id, inspectedView?.scale]);

  const applyCustomScale = () => {
    if (!inspectedView) return;
    const parsed = parseScaleInput(scaleDraft);
    if (parsed === null) {
      setScaleDraft(formatScaleRatio(inspectedView.scale));
      return;
    }
    const bbox = geometryStore.getViewSnapshot(inspectedView.id)?.bbox2d;
    setViewScaleAndResize(inspectedView.id, parsed, bbox);
    setStatus(`Scaled ${inspectedView.name} to ${formatScaleRatio(parsed)}`);
  };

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

  const renderTextStyleControls = (
    category: TextStyleCategory,
    current: {
      fontFamily?: string;
      fontSizeMm?: number;
      bold?: boolean;
      italic?: boolean;
      textColorRgba?: number;
      textStylePresetId?: string;
    },
    onPatch: (patch: {
      fontFamily?: string;
      fontSizeMm?: number;
      bold?: boolean;
      italic?: boolean;
      textColorRgba?: number;
      textStylePresetId?: string;
    }) => void
  ) => {
    const catDefault = doc.textSettings.defaults[category];
    const effSize = current.fontSizeMm ?? catDefault.fontSizeMm;
    const effColor = current.textColorRgba ?? catDefault.colorRgba ?? 0xff2a170f;
    const effBold = current.bold ?? catDefault.bold ?? false;
    const effItalic = current.italic ?? catDefault.italic ?? false;
    const curFont = current.fontFamily ?? "";
    const fontMatched = !curFont || CAD_FONT_FAMILIES.some((f) => f.value === curFont);

    return (
      <div className="insp-style-section">
        <div className="insp-sub-title">Text Style</div>
        <label className="insp-row">
          Preset
          <select
            value={current.textStylePresetId ?? ""}
            onChange={(e) => {
              const pid = e.target.value;
              if (!pid) {
                onPatch({ textStylePresetId: undefined });
                return;
              }
              const preset = doc.textSettings.presets.find((p) => p.id === pid);
              if (!preset) return;
              onPatch({
                textStylePresetId: pid,
                fontFamily: preset.style.fontFamily,
                fontSizeMm: preset.style.fontSizeMm,
                bold: preset.style.bold,
                italic: preset.style.italic,
                textColorRgba: preset.style.colorRgba,
              });
            }}
          >
            <option value="">Category Default</option>
            {doc.textSettings.presets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="insp-row">
          Font
          <select
            value={curFont}
            onChange={(e) => onPatch({ fontFamily: e.target.value || undefined })}
          >
            <option value="">Default</option>
            {CAD_FONT_FAMILIES.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
            {!fontMatched && <option value={curFont}>Custom: {curFont}</option>}
          </select>
        </label>
        <label className="insp-row">
          Size (mm)
          <input
            type="number"
            step={0.2}
            min={0.8}
            max={30}
            value={effSize}
            onChange={(e) =>
              onPatch({ fontSizeMm: Math.max(0.8, Math.min(30, Number(e.target.value) || catDefault.fontSizeMm)) })
            }
          />
        </label>
        <div className="insp-row">
          <span>Style</span>
          <div className="style-toggle-row">
            <button
              type="button"
              className={`style-toggle-btn ${effBold ? "active" : ""}`}
              title="Bold"
              onClick={() => onPatch({ bold: !effBold })}
            >
              <strong>B</strong>
            </button>
            <button
              type="button"
              className={`style-toggle-btn ${effItalic ? "active" : ""}`}
              title="Italic"
              onClick={() => onPatch({ italic: !effItalic })}
            >
              <em>I</em>
            </button>
            <input
              type="color"
              className="ctx-color-input"
              value={rgbaToHex(effColor)}
              title="Text color"
              onChange={(e) => onPatch({ textColorRgba: hexToRgba(e.target.value) })}
            />
            {current.textColorRgba !== undefined && (
              <button
                type="button"
                className="btn-mini"
                title="Reset text color"
                onClick={() => onPatch({ textColorRgba: undefined })}
              >
                ↺
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  const renderStrokeStyleControls = (
    linetype: LinetypeId | undefined,
    opacity: number | undefined,
    onPatch: (patch: { linetype?: LinetypeId; opacity?: number }) => void
  ) => {
    const curOp = opacity ?? 1;
    return (
      <div className="insp-style-section">
        <div className="insp-sub-title">Stroke Style</div>
        <label className="insp-row">
          Linetype
          <select
            value={linetype ?? "Continuous"}
            onChange={(e) => onPatch({ linetype: e.target.value as LinetypeId })}
          >
            {ALL_LINETYPES.map((lt) => (
              <option key={lt.id} value={lt.id}>
                {lt.label}
              </option>
            ))}
          </select>
        </label>
        <label className="insp-row">
          Opacity
          <span className="inline-input-row" style={{ flex: 1, justifyContent: "flex-end" }}>
            <input
              type="range"
              min={5}
              max={100}
              step={5}
              value={Math.round(curOp * 100)}
              onChange={(e) => {
                const v = Number(e.target.value) / 100;
                onPatch({ opacity: v >= 0.99 ? undefined : v });
              }}
            />
            <span className="muted-hint">{Math.round(curOp * 100)}%</span>
          </span>
        </label>
      </div>
    );
  };

  const renderTableSizeControls = (opts: {
    colWidthsMm: number[];
    colHeaders: string[];
    rowHeightMm: number;
    defaultColWidthsMm: number[];
    defaultRowHeightMm: number;
    rows: string[][];
    fontSizeMm?: number;
    onApplyWidths: (nextWidths: number[]) => void;
    onApplyRowHeight: (nextRowH: number) => void;
    onReset: () => void;
  }) => {
    const totalW = opts.colWidthsMm.reduce((a, b) => a + b, 0);
    return (
      <div className="insp-style-section">
        <div className="insp-sub-title">Table Size</div>
        <label className="insp-row">
          Total Width
          <input
            type="number"
            min={opts.colWidthsMm.length * 8}
            step={2}
            value={Number(totalW.toFixed(1))}
            onChange={(e) => {
              const target = Number(e.target.value);
              if (!Number.isFinite(target) || target <= 0) return;
              opts.onApplyWidths(scaleColumnWidthsToTotal(opts.colWidthsMm, target, 8));
            }}
          />
        </label>
        <label className="insp-row">
          Row Height
          <input
            type="number"
            min={4}
            max={30}
            step={0.5}
            value={opts.rowHeightMm}
            onChange={(e) => {
              const val = Math.max(4, Math.min(30, Number(e.target.value) || opts.defaultRowHeightMm));
              opts.onApplyRowHeight(val);
            }}
          />
        </label>
        <div className="insp-sub-title" style={{ marginTop: 4 }}>Column Widths (mm)</div>
        {opts.colWidthsMm.map((cw, ci) => (
          <label key={`cw-${ci}`} className="insp-row" title={opts.colHeaders[ci] ?? `Column ${ci + 1}`}>
            <span style={{ maxWidth: 88, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              C{ci + 1}: {opts.colHeaders[ci] ?? ""}
            </span>
            <input
              type="number"
              min={8}
              max={200}
              step={1}
              value={Number(cw.toFixed(1))}
              onChange={(e) => {
                const val = Math.max(8, Number(e.target.value) || 8);
                const next = [...opts.colWidthsMm];
                next[ci] = val;
                opts.onApplyWidths(next);
              }}
            />
          </label>
        ))}
        <div className="insp-btn-row">
          <button
            type="button"
            className="btn-mini"
            onClick={() => {
              const fitted = computeAutoFitColumnWidths(
                opts.colHeaders,
                opts.rows,
                opts.fontSizeMm ?? 2.4
              );
              opts.onApplyWidths(fitted);
            }}
          >
            Auto-Fit Columns
          </button>
          <button
            type="button"
            className="btn-mini"
            onClick={opts.onReset}
          >
            Reset Size
          </button>
        </div>
      </div>
    );
  };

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
          <label className="insp-row">
            Orientation
            <select
              value={dim.textOrientation ?? "aligned"}
              onChange={(e) =>
                updateDimension(dim.id, {
                  textOrientation: e.target.value as "aligned" | "horizontal" | "vertical",
                })
              }
            >
              <option value="aligned">Auto (Aligned)</option>
              <option value="horizontal">Horizontal</option>
              <option value="vertical">Vertical</option>
            </select>
          </label>
          <div className="insp-btn-row" style={{ flexWrap: "wrap", gap: 4 }}>
            <button
              type="button"
              className={`btn-mini${dim.textFlipped ? " active" : ""}`}
              style={
                dim.textFlipped
                  ? { background: "#0284c7", color: "#fff", borderColor: "#0284c7" }
                  : undefined
              }
              title="Rotate dimension text 180° (flip upside down / other way around)"
              onClick={() => updateDimension(dim.id, { textFlipped: !dim.textFlipped })}
            >
              Flip 180°
            </button>
            <button
              type="button"
              className="btn-mini"
              title="Rotate text -90°"
              onClick={() => {
                const raw = (dim.textRotationOffsetDeg ?? 0) - 90;
                const wrapped = ((((raw + 180) % 360) + 360) % 360) - 180;
                updateDimension(dim.id, {
                  textRotationOffsetDeg: Math.abs(wrapped) < 1e-6 ? undefined : wrapped,
                });
              }}
            >
              -90°
            </button>
            <button
              type="button"
              className="btn-mini"
              title="Rotate text +90°"
              onClick={() => {
                const raw = (dim.textRotationOffsetDeg ?? 0) + 90;
                const wrapped = ((((raw + 180) % 360) + 360) % 360) - 180;
                updateDimension(dim.id, {
                  textRotationOffsetDeg: Math.abs(wrapped) < 1e-6 ? undefined : wrapped,
                });
              }}
            >
              +90°
            </button>
            {(dim.textFlipped ||
              (dim.textRotationOffsetDeg ?? 0) !== 0 ||
              (dim.textOrientation && dim.textOrientation !== "aligned")) && (
              <button
                type="button"
                className="btn-mini"
                title="Reset dimension text angle and orientation"
                onClick={() =>
                  updateDimension(dim.id, {
                    textFlipped: undefined,
                    textRotationOffsetDeg: undefined,
                    textOrientation: undefined,
                  })
                }
              >
                0°
              </button>
            )}
          </div>
          <label className="insp-row">
            Text Angle°
            <input
              type="number"
              step={15}
              value={dim.textRotationOffsetDeg ?? 0}
              onChange={(e) => {
                const val = Number(e.target.value) || 0;
                updateDimension(dim.id, {
                  textRotationOffsetDeg: Math.abs(val) < 1e-6 ? undefined : val,
                });
              }}
            />
          </label>
          {renderLayerSelect(dim.layerId, (layerId) => updateDimension(dim.id, { layerId }))}
          {renderTextStyleControls("dimension", dim, (patch) => updateDimension(dim.id, patch))}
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
          {sk.kind === "spline" && (
            <div className="insp-meta">Control Points: {sk.controlPoints.length}</div>
          )}
          {renderLayerSelect(sk.layerId, (layerId) => updateSketchEntity(sk.id, { layerId }))}
          {renderStrokeStyleControls(sk.linetype, sk.opacity, (patch) =>
            updateSketchEntity(sk.id, patch)
          )}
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
      const curOpacity = h.opacity ?? 0.35;
      body = (
        <div className="insp-body">
          <div className="insp-title">
            Hatch Region{h.space === "sheet" ? " (Sheet)" : ""}
          </div>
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
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v)) {
                  updateHatchRegion(h.id, { scale: Math.max(0.1, v) });
                }
              }}
            />
          </label>
          <label className="insp-row">
            Angle°
            <input
              type="number"
              step={5}
              value={h.angleDeg}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v)) {
                  updateHatchRegion(h.id, { angleDeg: v });
                }
              }}
            />
          </label>
          <label className="insp-row">
            Color
            <input
              type="color"
              className="ctx-color-input"
              value={rgbaToHex(h.rgba)}
              onChange={(e) => updateHatchRegion(h.id, { rgba: hexToRgba(e.target.value) })}
            />
          </label>
          <label className="insp-row">
            Opacity ({Math.round(curOpacity * 100)}%)
            <input
              type="range"
              min={0.05}
              max={1}
              step={0.05}
              value={curOpacity}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v)) {
                  updateHatchRegion(h.id, { opacity: Math.max(0.05, Math.min(1, v)) });
                }
              }}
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
          {renderTextStyleControls("balloon", b, (patch) => updateBalloon(b.id, patch))}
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
      const scopeViewId = overrideScope === "view" ? activeView?.id : undefined;
      const hidden =
        doc.hiddenNodeIds.includes(node.nodeId) ||
        (overrideScope === "view" && (activeView?.hiddenNodeIds ?? []).includes(node.nodeId));
      const collectSubtree = (rootId: number): number[] => {
        const out: number[] = [];
        const stack = [rootId];
        while (stack.length > 0) {
          const cur = stack.pop()!;
          out.push(cur);
          for (const n of doc.xcafNodes) {
            if (n.parentId === cur) stack.push(n.nodeId);
          }
        }
        return out;
      };
      const subtree = collectSubtree(node.nodeId);
      const effColor =
        (scopeViewId !== undefined ? activeView?.nodeColorOverrides?.[node.nodeId] : undefined) ??
        doc.nodeColorOverrides[node.nodeId];
      const curRgba = effColor ?? node.rgba;
      const hasColorOverride = effColor !== undefined;
      const curDisplayStyle: BodyDisplayOverride =
        (scopeViewId !== undefined ? activeView?.nodeDisplayStyleOverrides?.[node.nodeId] : undefined) ??
        doc.nodeDisplayStyleOverrides[node.nodeId] ??
        "auto";
      const curFillOpacity =
        (scopeViewId !== undefined ? activeView?.nodeFillOpacityOverrides?.[node.nodeId] : undefined) ??
        doc.nodeFillOpacityOverrides[node.nodeId] ??
        1;
      const curLineOpacity =
        (scopeViewId !== undefined ? activeView?.nodeOpacityOverrides?.[node.nodeId] : undefined) ??
        doc.nodeOpacityOverrides[node.nodeId] ??
        1;
      const curLw =
        (scopeViewId !== undefined ? activeView?.nodeLineweightOverrides?.[node.nodeId] : undefined) ??
        doc.nodeLineweightOverrides[node.nodeId];
      const curLt =
        (scopeViewId !== undefined ? activeView?.nodeLinetypeOverrides?.[node.nodeId] : undefined) ??
        doc.nodeLinetypeOverrides[node.nodeId];
      const assignedLayer =
        (scopeViewId !== undefined ? activeView?.nodeLayerOverrides?.[node.nodeId] : undefined) ??
        doc.nodeLayerOverrides[node.nodeId];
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
          <label className="insp-row">
            Body Style
            <select
              value={curDisplayStyle}
              onChange={(e) => {
                const val = e.target.value as BodyDisplayOverride;
                setNodesDisplayStyleOverride(subtree, val === "auto" ? null : val, scopeViewId);
              }}
            >
              {BODY_DISPLAY_OVERRIDE_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <label className="insp-row">
            Body Opacity
            <span className="inline-input-row" style={{ flex: 1, justifyContent: "flex-end" }}>
              <input
                type="range"
                min={5}
                max={100}
                step={5}
                value={Math.round(curFillOpacity * 100)}
                onChange={(e) => {
                  const val = Number(e.target.value) / 100;
                  setNodesFillOpacityOverride(subtree, val >= 0.99 ? null : val, scopeViewId);
                }}
              />
              <span className="muted-hint">{Math.round(curFillOpacity * 100)}%</span>
            </span>
          </label>
          <label className="insp-row">
            Line Opacity
            <span className="inline-input-row" style={{ flex: 1, justifyContent: "flex-end" }}>
              <input
                type="range"
                min={5}
                max={100}
                step={5}
                value={Math.round(curLineOpacity * 100)}
                onChange={(e) => {
                  const val = Number(e.target.value) / 100;
                  setNodesOpacityOverride(subtree, val >= 0.99 ? null : val, scopeViewId);
                }}
              />
              <span className="muted-hint">{Math.round(curLineOpacity * 100)}%</span>
            </span>
          </label>
          <label className="insp-row">
            Color
            <span className="insp-btn-row" style={{ justifyContent: "flex-end", gap: 4 }}>
              <input
                type="color"
                value={rgbaToHex(curRgba)}
                onChange={(e) => setNodesColorOverride(subtree, hexToRgba(e.target.value), scopeViewId)}
              />
              {hasColorOverride && (
                <button
                  type="button"
                  className="btn-mini"
                  onClick={() => setNodesColorOverride(subtree, null, scopeViewId)}
                  title="Reset color override"
                >
                  ↺
                </button>
              )}
            </span>
          </label>
          <label className="insp-row">
            Linetype
            <select
              value={curLt ?? ""}
              onChange={(e) =>
                setNodesLinetypeOverride(
                  subtree,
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
          <label className="insp-row">
            Lineweight
            <select
              value={curLw !== undefined ? String(curLw) : ""}
              onChange={(e) =>
                setNodesLineweightOverride(
                  subtree,
                  e.target.value === "" ? null : (Number(e.target.value) as IsoLineweightMm),
                  scopeViewId
                )
              }
            >
              <option value="">Auto</option>
              {LINEWEIGHTS.map((lw) => (
                <option key={lw} value={lw}>
                  {lw.toFixed(2)} mm
                </option>
              ))}
            </select>
          </label>
          <label className="insp-row">
            Layer Override
            <select
              value={assignedLayer !== undefined ? String(assignedLayer) : ""}
              onChange={(e) =>
                assignNodesToLayer(
                  subtree,
                  e.target.value === "" ? null : Number(e.target.value),
                  scopeViewId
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
            <button className="btn" onClick={() => toggleNodesVisibility(subtree, !hidden, scopeViewId)}>
              {hidden ? "Show" : "Hide"}
            </button>
            <button className="btn" onClick={() => isolateNodes([node.nodeId])}>
              Isolate
            </button>
          </div>
          <button
            className="btn danger"
            onClick={() => resetNodesOverrides(subtree, scopeViewId)}
          >
            Reset Overrides
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "bom") {
    const table = doc.bomTables.find((t) => t.id === selection.id);
    if (table) {
      const bomGrid = buildBomTableGrid(table);
      body = (
        <div className="insp-body">
          <div className="insp-title">BOM Table ({table.rows.length} rows)</div>
          <div className="insp-meta">
            Columns: {bomGrid.colWidths.length}
          </div>
          {renderTableSizeControls({
            colWidthsMm: bomGrid.colWidths,
            colHeaders: bomGrid.headers,
            rowHeightMm: bomGrid.rowHeight,
            defaultColWidthsMm: [...DEFAULT_BOM_COL_WIDTHS],
            defaultRowHeightMm: 6.5,
            rows: bomGrid.rows,
            fontSizeMm: table.fontSizeMm,
            onApplyWidths: (nextWidths) =>
              upsertBomTable({ ...table, ...applyBomColumnWidths(table, nextWidths) }),
            onApplyRowHeight: (rowHeightMm) => upsertBomTable({ ...table, rowHeightMm }),
            onReset: () =>
              upsertBomTable({
                ...table,
                rowHeightMm: undefined,
                ...applyBomColumnWidths(
                  table,
                  bomGrid.colWidths.map((_, ci) => DEFAULT_BOM_COL_WIDTHS[ci] ?? 24)
                ),
              }),
          })}
          {renderTextStyleControls("table", table, (patch) =>
            upsertBomTable({ ...table, ...patch })
          )}
          <button
            className="btn danger"
            onClick={() => {
              deleteBomTable(table.id);
              setSelection(null);
            }}
          >
            Remove from Sheet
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
              onChange={(e) =>
                updateScaleBar(sb.id, { divisions: Math.max(2, Math.min(10, Number(e.target.value) || 4)) })
              }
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
  } else if (selection?.kind === "custom_table") {
    const tbl = doc.customTables.find((x) => x.id === selection.id);
    if (tbl) {
      body = (
        <div className="insp-body">
          <div className="insp-title">Custom Table ({tbl.rows.length}×{tbl.columns.length})</div>
          <label className="insp-row">
            Title
            <input
              value={tbl.title}
              onChange={(e) => updateCustomTable(tbl.id, { title: e.target.value })}
            />
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={tbl.showTitle !== false}
              onChange={(e) => updateCustomTable(tbl.id, { showTitle: e.target.checked })}
            />
            Show Title Row
          </label>
          {renderTableSizeControls({
            colWidthsMm: tbl.columns.map((c) => Math.max(8, c.widthMm || 24)),
            colHeaders: tbl.columns.map((c) => c.header),
            rowHeightMm: tbl.rowHeightMm ?? 5.5,
            defaultColWidthsMm: tbl.columns.map(() => 28),
            defaultRowHeightMm: 5.5,
            rows: tbl.rows,
            fontSizeMm: tbl.fontSizeMm,
            onApplyWidths: (nextWidths) =>
              updateCustomTable(tbl.id, {
                columns: tbl.columns.map((c, ci) => ({
                  ...c,
                  widthMm: nextWidths[ci] ?? c.widthMm,
                })),
              }),
            onApplyRowHeight: (rowHeightMm) => updateCustomTable(tbl.id, { rowHeightMm }),
            onReset: () =>
              updateCustomTable(tbl.id, {
                rowHeightMm: 5.5,
                columns: tbl.columns.map((c) => ({ ...c, widthMm: 28 })),
              }),
          })}
          <div className="insp-meta">Tip: drag handles or column dividers on the sheet, or double-click to edit cells.</div>
          {renderTextStyleControls("table", tbl, (patch) => updateCustomTable(tbl.id, patch))}
          <button
            className="btn danger"
            onClick={() => {
              deleteCustomTable(tbl.id);
              setSelection(null);
            }}
          >
            Delete Custom Table
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "projection_symbol") {
    const ps = (doc.projectionSymbols ?? []).find((x) => x.id === selection.id);
    if (ps) {
      body = (
        <div className="insp-body">
          <div className="insp-title">Projection Angle Symbol</div>
          <label className="insp-row">
            Standard
            <select
              value={ps.standard}
              onChange={(e) =>
                updateProjectionSymbol(ps.id, { standard: e.target.value as ProjectionAngleStandard })
              }
            >
              <option value="third_angle">3rd Angle (ASME)</option>
              <option value="first_angle">1st Angle (ISO)</option>
            </select>
          </label>
          <label className="insp-row">
            Size (mm)
            <input
              type="number"
              min={6}
              max={40}
              step={1}
              value={ps.sizeMm}
              onChange={(e) => updateProjectionSymbol(ps.id, { sizeMm: Math.max(6, Number(e.target.value) || 12) })}
            />
          </label>
          <label className="insp-row">
            X (mm)
            <input
              type="number"
              step={1}
              value={ps.positionMm.x}
              onChange={(e) => updateProjectionSymbol(ps.id, { positionMm: { ...ps.positionMm, x: Number(e.target.value) || 0 } })}
            />
          </label>
          <label className="insp-row">
            Y (mm)
            <input
              type="number"
              step={1}
              value={ps.positionMm.y}
              onChange={(e) => updateProjectionSymbol(ps.id, { positionMm: { ...ps.positionMm, y: Number(e.target.value) || 0 } })}
            />
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={ps.showLabel}
              onChange={(e) => updateProjectionSymbol(ps.id, { showLabel: e.target.checked })}
            />
            Show label
          </label>
          <button
            className="btn danger"
            onClick={() => {
              deleteProjectionSymbol(ps.id);
              setSelection(null);
            }}
          >
            Delete Symbol
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "text_note") {
    const tn = (doc.textNotes ?? []).find((x) => x.id === selection.id);
    if (tn) {
      body = (
        <div className="insp-body">
          <div className="insp-title">Text Note</div>
          <label className="insp-row">
            Text
            <input
              value={tn.text}
              onChange={(e) => updateTextNote(tn.id, { text: e.target.value })}
            />
          </label>
          <label className="insp-row">
            Rotation°
            <input
              type="number"
              step={15}
              value={tn.rotationDeg ?? 0}
              onChange={(e) => updateTextNote(tn.id, { rotationDeg: Number(e.target.value) || 0 })}
            />
          </label>
          <label className="insp-row">
            Align
            <select
              value={tn.align ?? "left"}
              onChange={(e) => updateTextNote(tn.id, { align: e.target.value as "left" | "center" | "right" })}
            >
              <option value="left">Left</option>
              <option value="center">Center</option>
              <option value="right">Right</option>
            </select>
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={!!tn.boxed}
              onChange={(e) => updateTextNote(tn.id, { boxed: e.target.checked })}
            />
            Box outline
          </label>
          {renderTextStyleControls("general", tn, (patch) => updateTextNote(tn.id, patch))}
          <button
            className="btn danger"
            onClick={() => {
              deleteTextNote(tn.id);
              setSelection(null);
            }}
          >
            Delete Note
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "leader_note") {
    const ln = (doc.leaderNotes ?? []).find((x) => x.id === selection.id);
    if (ln) {
      body = (
        <div className="insp-body">
          <div className="insp-title">Leader Note</div>
          <label className="insp-col">
            Text
            <textarea
              className="insp-textarea"
              rows={4}
              value={ln.text}
              onChange={(e) => updateLeaderNote(ln.id, { text: e.target.value })}
            />
          </label>
          <label className="insp-row">
            Arrow
            <select
              value={ln.arrowStyle ?? "closed_filled"}
              onChange={(e) =>
                updateLeaderNote(ln.id, {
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
          {renderLayerSelect(ln.layerId, (layerId) => updateLeaderNote(ln.id, { layerId }))}
          {renderTextStyleControls("leader", ln, (patch) => updateLeaderNote(ln.id, patch))}
          {renderStrokeStyleControls(ln.linetype, ln.opacity, (patch) =>
            updateLeaderNote(ln.id, patch)
          )}
          <button
            className="btn danger"
            onClick={() => {
              deleteLeaderNote(ln.id);
              setSelection(null);
            }}
          >
            Delete Leader
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "center_mark") {
    const cm = (doc.centerMarks ?? []).find((x) => x.id === selection.id);
    if (cm) {
      body = (
        <div className="insp-body">
          <div className="insp-title">Center Mark</div>
          <label className="insp-row">
            Radius
            <input
              type="number"
              min={1}
              step={1}
              value={cm.radiusMm}
              onChange={(e) => updateCenterMark(cm.id, { radiusMm: Math.max(1, Number(e.target.value) || 10) })}
            />
          </label>
          <label className="insp-row">
            Extension
            <input
              type="number"
              min={0}
              step={1}
              value={cm.extensionMm ?? 4}
              onChange={(e) => updateCenterMark(cm.id, { extensionMm: Math.max(0, Number(e.target.value) || 0) })}
            />
          </label>
          <button
            className="btn danger"
            onClick={() => {
              deleteCenterMark(cm.id);
              setSelection(null);
            }}
          >
            Delete Center Mark
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "centerline") {
    const cl = (doc.centerlines ?? []).find((x) => x.id === selection.id);
    if (cl) {
      body = (
        <div className="insp-body">
          <div className="insp-title">Centerline</div>
          <div className="insp-meta">
            Length: {Math.hypot(cl.p1.x - cl.p0.x, cl.p1.y - cl.p0.y).toFixed(1)} mm
          </div>
          <button
            className="btn danger"
            onClick={() => {
              deleteCenterline(cl.id);
              setSelection(null);
            }}
          >
            Delete Centerline
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "revision_cloud") {
    const rc = (doc.revisionClouds ?? []).find((x) => x.id === selection.id);
    if (rc) {
      body = (
        <div className="insp-body">
          <div className="insp-title">{rc.inverted ? "Reverse Cloud" : "Revision Cloud"}</div>
          <label className="insp-row">
            Direction
            <select
              value={rc.inverted ? "reverse" : "normal"}
              onChange={(e) =>
                updateRevisionCloud(rc.id, { inverted: e.target.value === "reverse" })
              }
            >
              <option value="normal">Normal (Outward)</option>
              <option value="reverse">Reverse (Inward)</option>
            </select>
          </label>
          <label className="insp-row">
            Label
            <input
              value={rc.label ?? ""}
              onChange={(e) => updateRevisionCloud(rc.id, { label: e.target.value || undefined })}
              placeholder="REV B"
            />
          </label>
          <label className="insp-row">
            Arc Chord
            <input
              type="number"
              min={2}
              step={2}
              value={Math.round(rc.arcChordMm ?? (rc.arcRadiusMm ? rc.arcRadiusMm * 1.8 : 12))}
              onChange={(e) =>
                updateRevisionCloud(rc.id, { arcChordMm: Math.max(2, Number(e.target.value) || 12) })
              }
            />
          </label>
          <label className="insp-row">
            Arc R (mm)
            <input
              type="number"
              min={2.5}
              step={0.5}
              value={rc.arcRadiusMm ?? 6}
              onChange={(e) => updateRevisionCloud(rc.id, { arcRadiusMm: Math.max(2.5, Number(e.target.value) || 6) })}
            />
          </label>
          {renderLayerSelect(rc.layerId, (layerId) => updateRevisionCloud(rc.id, { layerId }))}
          {renderStrokeStyleControls(rc.linetype, rc.opacity, (patch) =>
            updateRevisionCloud(rc.id, patch)
          )}
          <button
            className="btn danger"
            onClick={() => {
              deleteRevisionCloud(rc.id);
              setSelection(null);
            }}
          >
            Delete Rev Cloud
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "general_table") {
    const gt = (doc.generalTables ?? []).find((x) => x.id === selection.id);
    if (gt) {
      const gtGrid = buildGeneralTableGrid(gt);
      const gtDefaultCols = gt.headers.map((_, i) => (i === gt.headers.length - 1 ? 58 : 34));
      body = (
        <div className="insp-body">
          <div className="insp-title">General Table ({gt.rows.length} rows)</div>
          <label className="insp-row">
            Title
            <input
              value={gt.title}
              onChange={(e) => upsertGeneralTable({ ...gt, title: e.target.value })}
            />
          </label>
          {renderTableSizeControls({
            colWidthsMm: gtGrid.colWidths,
            colHeaders: gtGrid.headers,
            rowHeightMm: gtGrid.rowHeight,
            defaultColWidthsMm: gtDefaultCols,
            defaultRowHeightMm: 6.5,
            rows: gtGrid.rows,
            fontSizeMm: gt.fontSizeMm,
            onApplyWidths: (colWidthsMm) => upsertGeneralTable({ ...gt, colWidthsMm }),
            onApplyRowHeight: (rowHeightMm) => upsertGeneralTable({ ...gt, rowHeightMm }),
            onReset: () =>
              upsertGeneralTable({ ...gt, colWidthsMm: undefined, rowHeightMm: undefined }),
          })}
          {renderTextStyleControls("table", gt, (patch) =>
            upsertGeneralTable({ ...gt, ...patch })
          )}
          <button
            className="btn"
            onClick={() =>
              upsertGeneralTable({
                ...gt,
                rows: [
                  ...gt.rows,
                  [String(gt.rows.length + 1), "ITEM", "DESCRIPTION"],
                ],
              })
            }
          >
            + Add Row
          </button>
          <button
            className="btn danger"
            onClick={() => {
              deleteGeneralTable(gt.id);
              setSelection(null);
            }}
          >
            Delete Table
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "gdt") {
    const f = (doc.gdtFrames ?? []).find((x) => x.id === selection.id);
    if (f) {
      body = (
        <div className="insp-body">
          <div className="insp-title">GD&T Feature Control</div>
          <label className="insp-row">
            Symbol
            <select
              value={f.characteristic}
              onChange={(e) => updateGdtFrame(f.id, { characteristic: e.target.value as GdtCharacteristic })}
            >
              {(["position", "flatness", "straightness", "circularity", "cylindricity", "perpendicularity", "parallelism", "angularity", "concentricity", "runout"] as const).map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </label>
          <label className="insp-row">
            Tolerance
            <input type="number" step={0.05} value={f.toleranceMm} onChange={(e) => updateGdtFrame(f.id, { toleranceMm: Number(e.target.value) || 0 })} />
          </label>
          <label className="insp-row">
            Modifier
            <select value={f.materialModifier ?? ""} onChange={(e) => updateGdtFrame(f.id, { materialModifier: (e.target.value || undefined) as "M" | "L" | "S" | undefined })}>
              <option value="">None</option>
              <option value="M">MMC (M)</option>
              <option value="L">LMC (L)</option>
              <option value="S">RFS (S)</option>
            </select>
          </label>
          <label className="insp-row">
            Datums
            <input value={f.datums.join(",")} onChange={(e) => updateGdtFrame(f.id, { datums: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) })} />
          </label>
          <button className="btn danger" onClick={() => { deleteGdtFrame(f.id); setSelection(null); }}>
            Delete GD&T
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "datum") {
    const t = (doc.datumTags ?? []).find((x) => x.id === selection.id);
    if (t) {
      body = (
        <div className="insp-body">
          <div className="insp-title">Datum Tag</div>
          <label className="insp-row">
            Label
            <input value={t.label} maxLength={3} onChange={(e) => updateDatumTag(t.id, { label: e.target.value.toUpperCase() })} />
          </label>
          <button className="btn danger" onClick={() => { deleteDatumTag(t.id); setSelection(null); }}>
            Delete Datum
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "surface_finish") {
    const sf = (doc.surfaceFinishes ?? []).find((x) => x.id === selection.id);
    if (sf) {
      body = (
        <div className="insp-body">
          <div className="insp-title">Surface Finish</div>
          <label className="insp-row">
            Ra (µm)
            <input type="number" step={0.1} value={sf.raMicrons} onChange={(e) => updateSurfaceFinish(sf.id, { raMicrons: Number(e.target.value) || 0 })} />
          </label>
          <label className="checkbox-row">
            <input type="checkbox" checked={sf.machiningRequired} onChange={(e) => updateSurfaceFinish(sf.id, { machiningRequired: e.target.checked })} />
            Machining required
          </label>
          <button className="btn danger" onClick={() => { deleteSurfaceFinish(sf.id); setSelection(null); }}>
            Delete Symbol
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "weld") {
    const ws = (doc.weldSymbols ?? []).find((x) => x.id === selection.id);
    if (ws) {
      body = (
        <div className="insp-body">
          <div className="insp-title">Weld Symbol</div>
          <label className="insp-row">
            Type
            <select value={ws.weldType} onChange={(e) => updateWeldSymbol(ws.id, { weldType: e.target.value as WeldSymbol["weldType"] })}>
              <option value="fillet">Fillet</option>
              <option value="groove_v">V-Groove</option>
              <option value="plug">Plug</option>
              <option value="seam">Seam</option>
            </select>
          </label>
          <label className="insp-row">
            Leg (mm)
            <input type="number" step={0.5} value={ws.legSizeMm} onChange={(e) => updateWeldSymbol(ws.id, { legSizeMm: Number(e.target.value) || 0 })} />
          </label>
          <label className="checkbox-row">
            <input type="checkbox" checked={ws.allAround} onChange={(e) => updateWeldSymbol(ws.id, { allAround: e.target.checked })} />
            Weld all around
          </label>
          <label className="checkbox-row">
            <input type="checkbox" checked={ws.fieldWeld} onChange={(e) => updateWeldSymbol(ws.id, { fieldWeld: e.target.checked })} />
            Field weld
          </label>
          <button className="btn danger" onClick={() => { deleteWeldSymbol(ws.id); setSelection(null); }}>
            Delete Weld
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "revision_table") {
    const rt = (doc.revisionTables ?? []).find((x) => x.id === selection.id);
    if (rt) {
      const rtGrid = buildRevisionTableGrid(rt);
      body = (
        <div className="insp-body">
          <div className="insp-title">Revision Table ({rt.rows.length})</div>
          {renderTableSizeControls({
            colWidthsMm: rtGrid.colWidths,
            colHeaders: rtGrid.headers,
            rowHeightMm: rtGrid.rowHeight,
            defaultColWidthsMm: [...DEFAULT_REVISION_COL_WIDTHS],
            defaultRowHeightMm: 6.5,
            rows: rtGrid.rows,
            fontSizeMm: rt.fontSizeMm,
            onApplyWidths: (colWidthsMm) => upsertRevisionTable({ ...rt, colWidthsMm }),
            onApplyRowHeight: (rowHeightMm) => upsertRevisionTable({ ...rt, rowHeightMm }),
            onReset: () =>
              upsertRevisionTable({ ...rt, colWidthsMm: undefined, rowHeightMm: undefined }),
          })}
          {renderTextStyleControls("table", rt, (patch) =>
            upsertRevisionTable({ ...rt, ...patch })
          )}
          <button
            className="btn"
            onClick={() =>
              upsertRevisionTable({
                ...rt,
                rows: [
                  ...rt.rows,
                  {
                    rev: String.fromCharCode(65 + rt.rows.length),
                    date: doc.documentDateIso,
                    author: doc.author,
                    description: "Updated drawing",
                  },
                ],
              })
            }
          >
            + Add Revision Row
          </button>
          <button className="btn danger" onClick={() => { deleteRevisionTable(rt.id); setSelection(null); }}>
            Delete Table
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "hole_table") {
    const ht = (doc.holeTables ?? []).find((x) => x.id === selection.id);
    if (ht) {
      const htGrid = buildHoleTableGrid(ht);
      body = (
        <div className="insp-body">
          <div className="insp-title">Hole Table ({ht.rows.length})</div>
          {renderTableSizeControls({
            colWidthsMm: htGrid.colWidths,
            colHeaders: htGrid.headers,
            rowHeightMm: htGrid.rowHeight,
            defaultColWidthsMm: [...DEFAULT_HOLE_COL_WIDTHS],
            defaultRowHeightMm: 6.5,
            rows: htGrid.rows,
            fontSizeMm: ht.fontSizeMm,
            onApplyWidths: (colWidthsMm) => upsertHoleTable({ ...ht, colWidthsMm }),
            onApplyRowHeight: (rowHeightMm) => upsertHoleTable({ ...ht, rowHeightMm }),
            onReset: () =>
              upsertHoleTable({ ...ht, colWidthsMm: undefined, rowHeightMm: undefined }),
          })}
          {renderTextStyleControls("table", ht, (patch) =>
            upsertHoleTable({ ...ht, ...patch })
          )}
          <button className="btn danger" onClick={() => { deleteHoleTable(ht.id); setSelection(null); }}>
            Delete Table
          </button>
        </div>
      );
    }
  } else if (selection?.kind === "title_block" && activeSheet) {
    const tb = activeSheet.titleBlock;
    const isEditingTb = titleBlockEditMode;
    const offX = tb.offsetXMm ?? 0;
    const offY = tb.offsetYMm ?? 0;
    body = (
      <div className="insp-body">
        <div className="insp-title">Title Block</div>
        <div className="insp-meta">
          <div>{tb.name}</div>
          <div>
            {activeSheet.paperStandard} · {tb.fields.length} fields
            {tb.anchorMode === "full_width" ? " · Full-width strip" : ""}
          </div>
        </div>
        <label className="insp-row">
          Offset X (mm)
          <input
            type="number"
            step={1}
            value={offX}
            onChange={(e) =>
              updateTitleBlock(activeSheet.id, { offsetXMm: Number(e.target.value) || 0 })
            }
          />
        </label>
        <label className="insp-row">
          Offset Y (mm)
          <input
            type="number"
            step={1}
            value={offY}
            onChange={(e) =>
              updateTitleBlock(activeSheet.id, { offsetYMm: Number(e.target.value) || 0 })
            }
          />
        </label>
        <button
          type="button"
          className="btn"
          disabled={Math.abs(offX) < 0.01 && Math.abs(offY) < 0.01}
          onClick={() => updateTitleBlock(activeSheet.id, { offsetXMm: 0, offsetYMm: 0 })}
        >
          Reset Position (0, 0)
        </button>
        <div className="insp-subsection">
          <div className="insp-subtitle">Actions</div>
          <button
            type="button"
            className={`btn ${isEditingTb ? "primary" : ""}`}
            onClick={() => {
              const vp = useViewportStore.getState();
              if (vp.titleBlockEditMode) vp.exitTitleBlockEditMode();
              else vp.enterTitleBlockEditMode();
            }}
          >
            {isEditingTb ? "Finish Editing Title Block" : "Edit Fields In-Place"}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              saveCustomTitleBlockToLibrary({
                ...tb,
                paperStandard: activeSheet.paperStandard,
                sheetWidthMm: activeSheet.widthMm,
                sheetHeightMm: activeSheet.heightMm,
                sourceFormat: tb.sourceFormat === "builtin" ? "custom" : tb.sourceFormat,
              });
              useViewportStore
                .getState()
                .setStatusMessage(`Saved "${tb.name}" to Local Template Library`);
            }}
          >
            Save to Local Library
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              const fname = downloadTemplateFile(
                {
                  ...tb,
                  paperStandard: activeSheet.paperStandard,
                  sheetWidthMm: activeSheet.widthMm,
                  sheetHeightMm: activeSheet.heightMm,
                },
                { author: doc.author }
              );
              useViewportStore
                .getState()
                .setStatusMessage(`Exported shareable template: ${fname}`);
            }}
          >
            Export Shareable (.edtb.json)
          </button>
        </div>
      </div>
    );
  } else if (selection?.kind === "title_block_section" && activeSheet) {
    const rc = activeSheet.titleBlock.rightColumn;
    const focusedSecId = String(selection.id);
    const applyRc = (nextRc: NonNullable<typeof rc>) => {
      updateTitleBlock(activeSheet.id, { rightColumn: nextRc });
    };
    const updateSec = (secId: string, patch: Partial<TitleBlockColumnSection>) => {
      if (!rc) return;
      applyRc({
        ...rc,
        sections: rc.sections.map((s) => (s.id === secId ? { ...s, ...patch } : s)),
      });
    };
    const moveSec = (idx: number, dir: -1 | 1) => {
      if (!rc) return;
      const target = idx + dir;
      if (target < 0 || target >= rc.sections.length) return;
      const next = [...rc.sections];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item);
      applyRc({ ...rc, sections: next });
    };
    const removeSec = (secId: string) => {
      if (!rc) return;
      applyRc({ ...rc, sections: rc.sections.filter((s) => s.id !== secId) });
      if (focusedSecId === secId) setSelection(null);
    };
    const addSec = () => {
      const baseRc = rc ?? {
        enabled: true,
        widthMm: 165,
        bottomOffsetMm: activeSheet.titleBlock.heightMm ?? 52,
        sections: [],
      };
      const newId = `sec-${Date.now().toString(36)}`;
      applyRc({
        ...baseRc,
        enabled: true,
        sections: [
          ...baseRc.sections,
          {
            id: newId,
            title: "NEW SECTION",
            bodyText: "",
            heightWeight: 1.0,
            showHeader: true,
            headerHeightMm: 9,
            visible: true,
          },
        ],
      });
      setSelection({ kind: "title_block_section", id: newId });
    };

    body = (
      <div className="insp-body">
        <div className="insp-title">Sheet Column Sections</div>
        <label className="insp-row">
          Preset
          <select
            defaultValue=""
            onChange={(e) => {
              const pid = e.target.value as DrawingColumnSectionPresetId | "";
              if (!pid) return;
              const preset = DRAWING_COLUMN_SECTION_PRESETS.find((p) => p.id === pid);
              if (!preset) return;
              applyRc({
                enabled: preset.enabled,
                widthMm: rc?.widthMm ?? 165,
                bottomOffsetMm: rc?.bottomOffsetMm ?? activeSheet.titleBlock.heightMm ?? 52,
                sections: preset.sections.map((s) => ({ ...s })),
              });
              setStatus(`Applied column preset: ${preset.label}`);
              e.target.value = "";
            }}
          >
            <option value="">Apply drawing-type preset…</option>
            {DRAWING_COLUMN_SECTION_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <div className="insp-btn-row">
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={Boolean(rc?.enabled)}
              onChange={(e) => {
                const base = rc ?? {
                  enabled: e.target.checked,
                  widthMm: 165,
                  bottomOffsetMm: activeSheet.titleBlock.heightMm ?? 52,
                  sections: DRAWING_COLUMN_SECTION_PRESETS[0].sections.map((s) => ({ ...s })),
                };
                applyRc({ ...base, enabled: e.target.checked });
              }}
            />
            Enable Right Column
          </label>
        </div>
        {rc && (
          <>
            <label className="insp-row">
              Width (mm)
              <input
                type="number"
                min={40}
                max={320}
                step={5}
                value={rc.widthMm}
                onChange={(e) =>
                  applyRc({ ...rc, widthMm: Math.max(40, Number(e.target.value) || 165) })
                }
              />
            </label>
            <div className="col-sec-list">
              {rc.sections.map((sec, idx) => (
                <div
                  key={sec.id}
                  className={`col-sec-card ${sec.id === focusedSecId ? "active" : ""}`}
                >
                  <div className="col-sec-hdr">
                    <input
                      type="text"
                      value={sec.title}
                      aria-label={`Section ${idx + 1} title`}
                      placeholder="Section title"
                      onChange={(e) => updateSec(sec.id, { title: e.target.value })}
                    />
                  </div>
                  <div className="col-sec-meta">
                    <label className="checkbox-row compact">
                      <input
                        type="checkbox"
                        checked={sec.visible !== false}
                        onChange={(e) => updateSec(sec.id, { visible: e.target.checked })}
                      />
                      Visible
                    </label>
                    <label className="col-sec-wt">
                      Wt
                      <input
                        type="number"
                        min={0.3}
                        max={6}
                        step={0.1}
                        value={sec.heightWeight}
                        onChange={(e) =>
                          updateSec(sec.id, {
                            heightWeight: Math.max(0.2, Math.min(6, Number(e.target.value) || 1)),
                          })
                        }
                      />
                    </label>
                    <div style={{ display: "flex", gap: 3, marginLeft: "auto" }}>
                      <button
                        type="button"
                        className="btn-mini"
                        disabled={idx === 0}
                        title="Move up"
                        onClick={() => moveSec(idx, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="btn-mini"
                        disabled={idx === rc.sections.length - 1}
                        title="Move down"
                        onClick={() => moveSec(idx, 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="btn-mini danger"
                        title="Remove section"
                        onClick={() => removeSec(sec.id)}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                  <textarea
                    rows={3}
                    value={sec.bodyText ?? ""}
                    placeholder="Section notes (supports {{date}}, {{scale}}, etc.)"
                    aria-label={`Section ${idx + 1} notes`}
                    onChange={(e) => updateSec(sec.id, { bodyText: e.target.value })}
                  />
                </div>
              ))}
            </div>
          </>
        )}
        <button type="button" className="btn" onClick={addSec}>
          + Add Column Section
        </button>
      </div>
    );
  }

  if (!body && inspectedView) {
    const rect = inspectedView.viewportRectMm;
    const presetMatch = CAD_SCALE_PRESETS.find((p) => Math.abs(p.value - inspectedView.scale) < 1e-5);
    const rc = activeSheet?.titleBlock.rightColumn;
    body = (
      <div className="insp-body">
        <div className="insp-title">View: {inspectedView.name}</div>
        <label className="insp-row">
          Name
          <input
            value={inspectedView.name}
            onChange={(e) => updateView(inspectedView.id, { name: e.target.value })}
          />
        </label>
        <label className="insp-row">
          Preset
          <select
            value={presetMatch ? String(presetMatch.value) : "__custom__"}
            onChange={(e) => {
              if (e.target.value === "__custom__") return;
              const s = Number(e.target.value);
              const bbox = geometryStore.getViewSnapshot(inspectedView.id)?.bbox2d;
              setViewScaleAndResize(inspectedView.id, s, bbox);
            }}
          >
            {!presetMatch && <option value="__custom__">{formatScaleRatio(inspectedView.scale)}</option>}
            {CAD_SCALE_PRESETS.map((p) => (
              <option key={p.label} value={String(p.value)}>{p.label}</option>
            ))}
          </select>
        </label>
        <label className="insp-row">
          Ratio
          <input
            value={scaleDraft}
            onChange={(e) => setScaleDraft(e.target.value)}
            onBlur={applyCustomScale}
            onKeyDown={(e) => e.key === "Enter" && applyCustomScale()}
            placeholder="1:100 or 2:1"
          />
        </label>
        <label className="insp-row">
          Style
          <select
            value={inspectedView.displayStyle ?? "wireframe_color"}
            onChange={(e) =>
              updateView(inspectedView.id, { displayStyle: e.target.value as ViewDisplayStyle })
            }
          >
            {VIEW_DISPLAY_STYLES.map((st) => (
              <option key={st.id} value={st.id}>{st.shortLabel}</option>
            ))}
          </select>
        </label>
        {!inspectedView.kind.startsWith("section") ? (
          <label className="insp-row">
            Orient
            <select
              value={inspectedView.orientation ?? "top"}
              onChange={(e) => {
                const orientation = e.target.value as StandardViewOrientation;
                if (onChangeOrientation) {
                  onChangeOrientation(orientation, inspectedView.id);
                } else {
                  setViewOrientation(inspectedView.id, orientation, getViewPresetMatrix(orientation));
                }
              }}
            >
              {(Object.keys(STANDARD_VIEW_PRESETS) as StandardPresetKey[]).map((o) => (
                <option key={o} value={o}>{STANDARD_VIEW_PRESETS[o].label}</option>
              ))}
              {inspectedView.orientation === "custom" && <option value="custom">Custom</option>}
            </select>
          </label>
        ) : (
          <div className="insp-style-section">
            <div className="insp-sub-title">Section Options</div>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={Boolean(inspectedView.sectionFlip)}
                onChange={(e) => {
                  const nextFlip = e.target.checked;
                  const parent =
                    inspectedView.parentViewId !== undefined
                      ? doc.views.find((v) => v.id === inspectedView.parentViewId)
                      : undefined;
                  const updatedMatrix =
                    inspectedView.cuttingPlanePolyline && inspectedView.cuttingPlanePolyline.length >= 2
                      ? buildSectionViewMatrix(
                          parent?.viewMatrix ?? getViewPresetMatrix(parent?.orientation ?? "top"),
                          inspectedView.cuttingPlanePolyline,
                          nextFlip
                        )
                      : undefined;
                  updateView(inspectedView.id, {
                    sectionFlip: nextFlip,
                    ...(updatedMatrix ? { viewMatrix: updatedMatrix } : {}),
                  });
                  onReprojectView?.(inspectedView.id);
                }}
              />
              Flip Section Direction
            </label>
            <label className="insp-row">
              Depth (mm)
              <input
                type="number"
                placeholder="(unbounded)"
                value={inspectedView.sectionDepthMm ?? ""}
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  const depth = raw === "" ? undefined : Math.max(0, Number(raw) || 0);
                  updateView(inspectedView.id, {
                    sectionDepthMm: depth && depth > 0 ? depth : undefined,
                  });
                }}
              />
            </label>
            <button
              type="button"
              className="btn"
              onClick={() => onReprojectView?.(inspectedView.id)}
            >
              Re-project Section
            </button>
          </div>
        )}
        <label className="insp-row">
          Tier
          <select
            value={inspectedView.projectionTier}
            onChange={(e) => {
              const tier = e.target.value as ProjectionTier;
              if (onChangeTier) {
                onChangeTier(tier, inspectedView.id);
              } else {
                setViewProjectionTier(inspectedView.id, tier);
              }
            }}
          >
            <option value="FastPreview">FastPreview</option>
            <option value="HlrPoly">HlrPoly</option>
            <option value="HlrExact">HlrExact</option>
          </select>
        </label>
        {inspectedView.kind === "detail" && (
          <div className="insp-style-section">
            <div className="insp-sub-title">Detail Options</div>
            <label className="insp-row">
              Boundary
              <select
                value={inspectedView.detailBoundaryStyle ?? "circle"}
                onChange={(e) => {
                  updateView(inspectedView.id, {
                    detailBoundaryStyle: e.target.value as "circle" | "rectangle",
                  });
                  onReprojectView?.(inspectedView.id);
                }}
              >
                <option value="circle">Circle</option>
                <option value="rectangle">Rectangle</option>
              </select>
            </label>
            <label className="insp-row">
              Radius (mm)
              <input
                type="number"
                min={1}
                step={5}
                value={Math.round(inspectedView.detailRadiusMm ?? 100)}
                onChange={(e) => {
                  const r = Math.max(1, Number(e.target.value) || 1);
                  updateView(inspectedView.id, { detailRadiusMm: r });
                }}
                onBlur={() => onReprojectView?.(inspectedView.id)}
                onKeyDown={(e) => e.key === "Enter" && onReprojectView?.(inspectedView.id)}
              />
            </label>
          </div>
        )}
        {onReprojectView && !inspectedView.kind.startsWith("section") && (
          <button
            type="button"
            className="btn"
            onClick={() => onReprojectView(inspectedView.id)}
          >
            Re-project View
          </button>
        )}
        <label className="insp-row">
          Rotate°
          <input
            type="number"
            step={15}
            value={inspectedView.rotationDeg ?? 0}
            onChange={(e) => {
              const nextRot = Number(e.target.value) || 0;
              const patch: Partial<typeof inspectedView> = { rotationDeg: nextRot };
              const snap = geometryStore.getViewSnapshot(inspectedView.id);
              if (
                rect &&
                inspectedView.kind !== "detail" &&
                snap &&
                snap.segmentCount > 0
              ) {
                patch.viewportRectMm = resizeViewRectKeepingCenter(
                  rect,
                  snap.bbox2d,
                  inspectedView.scale,
                  28,
                  nextRot
                );
              }
              updateView(inspectedView.id, patch);
            }}
          />
        </label>
        {rect && (
          <>
            <div className="insp-meta">
              Pos: ({rect.x.toFixed(1)}, {rect.y.toFixed(1)}) mm · Size: {rect.width.toFixed(1)}×{rect.height.toFixed(1)} mm
            </div>
            <button
              className="btn"
              onClick={() => {
                if (inspectedView.kind === "detail" && inspectedView.detailRadiusMm) {
                  const sz = computeDetailFrameSizeForScale(
                    inspectedView.detailRadiusMm,
                    inspectedView.scale,
                    20
                  );
                  updateView(inspectedView.id, {
                    viewportRectMm: {
                      x: Number((rect.x + (rect.width - sz.width) * 0.5).toFixed(2)),
                      y: Number((rect.y + (rect.height - sz.height) * 0.5).toFixed(2)),
                      width: sz.width,
                      height: sz.height,
                    },
                  });
                  return;
                }
                const snap = geometryStore.getViewSnapshot(inspectedView.id);
                if (snap && snap.segmentCount > 0) {
                  updateView(inspectedView.id, {
                    viewportRectMm: resizeViewRectKeepingCenter(
                      rect,
                      snap.bbox2d,
                      inspectedView.scale,
                      28,
                      inspectedView.rotationDeg ?? 0
                    ),
                  });
                } else {
                  const sz = computeViewFrameSizeForScale(
                    [0, 0, 48000, 24000],
                    inspectedView.scale,
                    28,
                    inspectedView.rotationDeg ?? 0
                  );
                  updateView(inspectedView.id, {
                    viewportRectMm: {
                      x: rect.x + (rect.width - sz.width) * 0.5,
                      y: rect.y + (rect.height - sz.height) * 0.5,
                      width: sz.width,
                      height: sz.height,
                    },
                  });
                }
              }}
            >
              Reset Frame to Scale
            </button>
          </>
        )}
        {inspectedView.parentViewId !== undefined && (
          <div className="insp-btn-row">
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={!!inspectedView.alignmentLocked}
                onChange={(e) => setViewAlignmentLocked(inspectedView.id, e.target.checked)}
              />
              Lock alignment to parent
            </label>
            <button
              className="btn"
              onClick={() => setViewAlignmentLocked(inspectedView.id, true)}
            >
              Re-align
            </button>
          </div>
        )}
        <div className="insp-btn-row">
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={inspectedView.showLabel !== false}
              onChange={(e) => updateView(inspectedView.id, { showLabel: e.target.checked })}
            />
            Label
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={inspectedView.showBorder !== false}
              onChange={(e) => updateView(inspectedView.id, { showBorder: e.target.checked })}
            />
            Border
          </label>
        </div>
        {((inspectedView.labelOffsetMm &&
          Math.hypot(inspectedView.labelOffsetMm.x, inspectedView.labelOffsetMm.y) > 0.05) ||
          (inspectedView.calloutLabelOffsetMm &&
            Math.hypot(inspectedView.calloutLabelOffsetMm.x, inspectedView.calloutLabelOffsetMm.y) > 0.05)) && (
          <div className="insp-btn-row">
            {inspectedView.labelOffsetMm &&
              Math.hypot(inspectedView.labelOffsetMm.x, inspectedView.labelOffsetMm.y) > 0.05 && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => updateView(inspectedView.id, { labelOffsetMm: undefined })}
                >
                  Reset Label Pos
                </button>
              )}
            {inspectedView.calloutLabelOffsetMm &&
              Math.hypot(inspectedView.calloutLabelOffsetMm.x, inspectedView.calloutLabelOffsetMm.y) > 0.05 && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => updateView(inspectedView.id, { calloutLabelOffsetMm: undefined })}
                >
                  Reset Callout Pos
                </button>
              )}
          </div>
        )}
        <div className="insp-subsection">
          <div className="insp-subtitle">Cut / Z-Cut Hatch</div>
          <label className="insp-row">
            Pattern
            <select
              value={inspectedView.zCut.cutFillHatchPattern}
              onChange={(e) =>
                updateView(inspectedView.id, {
                  zCut: {
                    ...inspectedView.zCut,
                    cutFillHatchPattern: e.target.value as typeof inspectedView.zCut.cutFillHatchPattern,
                  },
                })
              }
            >
              {(["SOLID", "ANSI31", "ANSI32", "ISO_STEEL", "CONCRETE", "CROSS"] as const).map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          </label>
          <label className="insp-row">
            Color
            <input
              type="color"
              className="ctx-color-input"
              value={rgbaToHex(inspectedView.zCut.cutFillRgba || 0xffb8a394)}
              onChange={(e) =>
                updateView(inspectedView.id, {
                  zCut: {
                    ...inspectedView.zCut,
                    cutFillRgba: hexToRgba(e.target.value),
                  },
                })
              }
            />
          </label>
        </div>
        <div className="insp-meta">
          <div>Kind: {inspectedView.kind} · Angle: {doc.projectionStandard === "first_angle" ? "1st" : "3rd"}</div>
          <div>Sketches: {doc.sketchEntities.length} · Dims: {doc.dimensions.length}</div>
          <div>Notes: {(doc.textNotes ?? []).length + (doc.leaderNotes ?? []).length} · Balloons: {doc.balloons.length}</div>
        </div>
        {workspaceMode === "sheet" && activeSheet && (
          <div className="insp-subsection">
            <div className="insp-subtitle">Sheet Column Sections</div>
            <div className="insp-meta">
              <div>
                {rc?.enabled
                  ? `${rc.sections.filter((s) => s.visible !== false).length} visible / ${rc.sections.length} total (${rc.widthMm} mm)`
                  : "Right column disabled"}
              </div>
            </div>
            <button
              type="button"
              className="btn"
              onClick={() => {
                const targetId = rc?.sections[0]?.id ?? "manage";
                setSelection({ kind: "title_block_section", id: targetId });
              }}
            >
              Edit Column Sections…
            </button>
          </div>
        )}
        {doc.views.length > 1 && (
          <button
            className="btn danger"
            onClick={() => {
              deleteView(inspectedView.id);
              setSelection(null);
            }}
          >
            Delete View
          </button>
        )}
      </div>
    );
  }

  return (
    <aside className="right-rail">
      <div className="panel-header insp-header-row">
        <span>Properties</span>
        {selection !== null && (
          <button
            type="button"
            className="btn-mini"
            onClick={() => clearSelection()}
            title="Clear selection (Esc)"
          >
            Deselect
          </button>
        )}
      </div>
      {body}
    </aside>
  );
}
