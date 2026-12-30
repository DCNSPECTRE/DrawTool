import { useEffect, useState } from "react";
import { buildSectionViewMatrix } from "@/engine/derivedViewGeometry";
import {
  computeSheetLayout,
  computeViewFrameSizeForScale,
  resizeViewRectKeepingCenter,
} from "@/engine/sheetLayout";
import { geometryStore } from "@/engine/geometryStore";
import {
  CAD_SCALE_PRESETS,
  VIEW_DISPLAY_STYLES,
  formatScaleRatio,
  getViewPresetMatrix,
  parseScaleInput,
} from "@/engine/viewPresets";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import type {
  DrawingView,
  ProjectionTier,
  StandardViewOrientation,
  ViewDisplayStyle,
  ViewKind,
} from "@/types/cad";

const ORIENTATIONS: ReadonlyArray<{ id: StandardViewOrientation; label: string; kind: ViewKind }> = [
  { id: "front", label: "Front", kind: "orthographic" },
  { id: "top", label: "Top", kind: "orthographic" },
  { id: "right", label: "Right", kind: "orthographic" },
  { id: "left", label: "Left", kind: "orthographic" },
  { id: "back", label: "Back", kind: "orthographic" },
  { id: "bottom", label: "Bottom", kind: "orthographic" },
  { id: "isometric", label: "Iso", kind: "isometric" },
  { id: "dimetric", label: "Dimetric", kind: "dimetric" },
  { id: "trimetric", label: "Trimetric", kind: "trimetric" },
];

export interface ViewPropertiesDialogProps {
  mode: "create_base" | "edit";
  viewId?: number;
  onClose: () => void;
  onReprojectView?: (viewId: number) => void;
  onCreateBaseView?: (spec: Omit<DrawingView, "id">) => void;
}

export function ViewPropertiesDialog({
  mode,
  viewId,
  onClose,
  onReprojectView,
  onCreateBaseView,
}: ViewPropertiesDialogProps) {
  const doc = useDocumentStore((s) => s.doc);
  const updateView = useDocumentStore((s) => s.updateView);
  const setStatusMessage = useViewportStore((s) => s.setStatusMessage);

  const view = mode === "edit" ? doc.views.find((v) => v.id === viewId) ?? doc.views[0] : undefined;

  const [name, setName] = useState(view?.name ?? "Base View");
  const [label, setLabel] = useState(view?.label ?? "FRONT");
  const [orientation, setOrientation] = useState<StandardViewOrientation>(view?.orientation ?? "front");
  const [rotationDeg, setRotationDeg] = useState(view?.rotationDeg ?? 0);
  const [scale, setScale] = useState(view?.scale ?? 0.01);
  const [scaleText, setScaleText] = useState(formatScaleRatio(view?.scale ?? 0.01));
  const [displayStyle, setDisplayStyle] = useState<ViewDisplayStyle>(
    view?.displayStyle ?? "wireframe_no_hidden_bw"
  );
  const [projectionTier, setProjectionTier] = useState<ProjectionTier>(
    view?.projectionTier ?? "HlrPoly"
  );
  const [detailBoundaryStyle, setDetailBoundaryStyle] = useState<"circle" | "rectangle">(
    view?.detailBoundaryStyle ?? "circle"
  );
  const [sectionFlip, setSectionFlip] = useState(Boolean(view?.sectionFlip));
  const [sectionDepthMm, setSectionDepthMm] = useState<string>(
    view?.sectionDepthMm !== undefined ? String(view.sectionDepthMm) : ""
  );
  const [alignmentLocked, setAlignmentLocked] = useState(view?.alignmentLocked !== false);
  const [showLabel, setShowLabel] = useState(view?.showLabel !== false);
  const [showZoneRef, setShowZoneRef] = useState(view?.showZoneRef !== false);
  const [showBorder, setShowBorder] = useState(Boolean(view?.showBorder));

  useEffect(() => {
    if (mode === "edit" && view) {
      setName(view.name);
      setLabel(view.label ?? "");
      setOrientation(view.orientation ?? "top");
      setRotationDeg(view.rotationDeg ?? 0);
      setScale(view.scale);
      setScaleText(formatScaleRatio(view.scale));
      setDisplayStyle(view.displayStyle ?? "wireframe_no_hidden_bw");
      setProjectionTier(view.projectionTier);
      setDetailBoundaryStyle(view.detailBoundaryStyle ?? "circle");
      setSectionFlip(Boolean(view.sectionFlip));
      setSectionDepthMm(view.sectionDepthMm !== undefined ? String(view.sectionDepthMm) : "");
      setAlignmentLocked(view.alignmentLocked !== false);
      setShowLabel(view.showLabel !== false);
      setShowZoneRef(view.showZoneRef !== false);
      setShowBorder(Boolean(view.showBorder));
    } else if (mode === "create_base") {
      setName("Base View");
      setLabel("BASE");
      setOrientation("front");
      setRotationDeg(0);
      setScale(0.01);
      setScaleText("1:100");
      setDisplayStyle("wireframe_no_hidden_bw");
      setProjectionTier("HlrPoly");
      setShowLabel(true);
      setShowZoneRef(true);
      setShowBorder(false);
    }
  }, [mode, view?.id]);

  const handleScaleSelect = (val: string) => {
    const parsed = Number(val);
    if (Number.isFinite(parsed) && parsed > 0) {
      setScale(parsed);
      setScaleText(formatScaleRatio(parsed));
    }
  };

  const handleScaleTextBlur = () => {
    const parsed = parseScaleInput(scaleText);
    if (parsed !== null && parsed > 0) {
      setScale(parsed);
      setScaleText(formatScaleRatio(parsed));
    } else {
      setScaleText(formatScaleRatio(scale));
    }
  };

  const isSection = Boolean(view?.kind.startsWith("section"));
  const isDetail = view?.kind === "detail";

  const handleApply = () => {
    const parsedScale = parseScaleInput(scaleText) ?? scale;
    const finalScale = Math.max(0.0001, Math.min(100, parsedScale));
    const orientDef = ORIENTATIONS.find((o) => o.id === orientation);
    const nextMatrix = getViewPresetMatrix(orientation);
    const depthNum = sectionDepthMm.trim() === "" ? undefined : Number(sectionDepthMm);

    if (mode === "create_base") {
      const sheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
      const layout = sheet ? computeSheetLayout(sheet, doc, view) : null;
      const snap = geometryStore.getSnapshot();
      const sz = computeViewFrameSizeForScale(snap.bbox2d, finalScale, 60);
      const cx = layout ? layout.viewportRect.x + layout.viewportRect.width * 0.5 : 320;
      const cy = layout ? layout.viewportRect.y + layout.viewportRect.height * 0.5 : 260;

      onCreateBaseView?.({
        sheetId: sheet?.id ?? doc.activeSheetId,
        name: name.trim() || `${orientDef?.label ?? "Base"} View`,
        label: label.trim() || orientDef?.label.toUpperCase() || "BASE",
        kind: orientDef?.kind ?? "orthographic",
        orientation,
        projectionTier,
        displayStyle,
        scale: finalScale,
        originMm: { x: 0, y: 0 },
        viewMatrix: nextMatrix,
        rotationDeg,
        zCut: {
          enabled: false,
          zMinMm: 0,
          zMaxMm: 1000,
          cutFillHatchPattern: "ANSI31",
          cutFillRgba: 0xff94a3b8,
        },
        alignmentLocked: false,
        showLabel,
        showZoneRef,
        showBorder,
        viewportRectMm: {
          x: Number((cx - sz.width * 0.5).toFixed(2)),
          y: Number((cy - sz.height * 0.5).toFixed(2)),
          width: sz.width,
          height: sz.height,
        },
      });
      setStatusMessage(`Placed Base View "${name.trim() || "Base View"}" (${formatScaleRatio(finalScale)})`);
      onClose();
      return;
    }

    if (!view) return;
    const scaleChanged = Math.abs(finalScale - view.scale) > 1e-6;
    const rotChanged = Math.abs(rotationDeg - (view.rotationDeg ?? 0)) > 1e-6;
    const needsReproject =
      orientation !== view.orientation ||
      projectionTier !== view.projectionTier ||
      (isDetail && detailBoundaryStyle !== (view.detailBoundaryStyle ?? "circle")) ||
      (isSection && sectionFlip !== Boolean(view.sectionFlip)) ||
      (isSection && depthNum !== view.sectionDepthMm);

    let updatedMatrix: number[] | undefined;
    if (
      isSection &&
      view.cuttingPlanePolyline &&
      view.cuttingPlanePolyline.length >= 2 &&
      (sectionFlip !== Boolean(view.sectionFlip) || orientation !== view.orientation)
    ) {
      const parent =
        view.parentViewId !== undefined
          ? doc.views.find((p) => p.id === view.parentViewId)
          : undefined;
      updatedMatrix = buildSectionViewMatrix(
        parent?.viewMatrix ?? getViewPresetMatrix(parent?.orientation ?? "top"),
        view.cuttingPlanePolyline,
        sectionFlip
      );
    } else if (orientation !== view.orientation) {
      updatedMatrix = nextMatrix;
    }

    const viewSnap = geometryStore.getViewSnapshot(view.id);
    const resizedRect =
      rotChanged && !scaleChanged && !isDetail && view.viewportRectMm && viewSnap && viewSnap.segmentCount > 0
        ? resizeViewRectKeepingCenter(
            view.viewportRectMm,
            viewSnap.bbox2d,
            finalScale,
            28,
            rotationDeg
          )
        : undefined;

    updateView(view.id, {
      name: name.trim() || view.name,
      label: label.trim() || view.label,
      orientation,
      ...(updatedMatrix ? { viewMatrix: updatedMatrix } : {}),
      rotationDeg,
      ...(resizedRect ? { viewportRectMm: resizedRect } : {}),
      displayStyle,
      projectionTier,
      ...(isDetail ? { detailBoundaryStyle } : {}),
      ...(isSection ? { sectionFlip, sectionDepthMm: Number.isFinite(depthNum) ? depthNum : undefined } : {}),
      alignmentLocked,
      showLabel,
      showZoneRef,
      showBorder,
    });
    if (scaleChanged) {
      useDocumentStore
        .getState()
        .setViewScaleAndResize(view.id, finalScale, viewSnap?.bbox2d);
    }
    if (needsReproject) {
      onReprojectView?.(view.id);
    }
    setStatusMessage(`Updated view "${name.trim() || view.name}" (${formatScaleRatio(finalScale)})`);
    onClose();
  };

  return (
    <div className="view-props-dialog" role="dialog" aria-label={mode === "create_base" ? "Base View" : "Drawing View"}>
      <div className="modal-header">
        <span>{mode === "create_base" ? "Drawing View — Base" : `Drawing View — ${view?.name ?? ""}`}</span>
        <button className="btn-icon" onClick={onClose}>×</button>
      </div>

      <div className="dialog-body">
        <div className="dialog-row-2">
          <label className="dialog-field">
            <span>View Name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="dialog-field small">
            <span>Label</span>
            <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="A" />
          </label>
        </div>

        <div className="dialog-section">
          <span className="dialog-section-label">Orientation</span>
          <div className="orient-grid">
            {ORIENTATIONS.map((o) => (
              <button
                key={o.id}
                type="button"
                className={`pill-btn ${orientation === o.id ? "active" : ""}`}
                onClick={() => setOrientation(o.id)}
              >
                {o.label}
              </button>
            ))}
          </div>
          <div className="dialog-inline-row">
            <button
              type="button"
              className="btn btn-mini"
              onClick={() => setRotationDeg((r) => (r + 270) % 360)}
            >
              ↺ 90° CCW
            </button>
            <span className="muted-hint">Rot: {rotationDeg}°</span>
            <button
              type="button"
              className="btn btn-mini"
              onClick={() => setRotationDeg((r) => (r + 90) % 360)}
            >
              ↻ 90° CW
            </button>
          </div>
        </div>

        <div className="dialog-row-2">
          <label className="dialog-field">
            <span>Scale Preset</span>
            <select
              value={CAD_SCALE_PRESETS.find((p) => Math.abs(p.value - scale) < 1e-6)?.value ?? ""}
              onChange={(e) => handleScaleSelect(e.target.value)}
            >
              <option value="">Custom</option>
              {CAD_SCALE_PRESETS.map((p) => (
                <option key={p.label} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <label className="dialog-field small">
            <span>Custom</span>
            <input
              value={scaleText}
              onChange={(e) => setScaleText(e.target.value)}
              onBlur={handleScaleTextBlur}
              placeholder="1:50"
            />
          </label>
        </div>

        <div className="dialog-section">
          <span className="dialog-section-label">Display Style</span>
          <div className="style-btn-grid">
            {VIEW_DISPLAY_STYLES.map((st) => (
              <button
                key={st.id}
                type="button"
                className={`pill-btn ${displayStyle === st.id ? "active" : ""}`}
                onClick={() => setDisplayStyle(st.id)}
                title={st.label}
              >
                {st.shortLabel}
              </button>
            ))}
          </div>
        </div>

        <div className="dialog-section">
          <span className="dialog-section-label">Projection Quality</span>
          <div className="mini-seg-group full">
            {(["FastPreview", "HlrPoly", "HlrExact"] as ProjectionTier[]).map((t) => (
              <button
                key={t}
                type="button"
                className={`mini-seg-btn ${projectionTier === t ? "active" : ""}`}
                onClick={() => setProjectionTier(t)}
              >
                {t}
              </button>
            ))}
          </div>
        </div>

        {isDetail && (
          <div className="dialog-section">
            <span className="dialog-section-label">Detail Boundary</span>
            <div className="mini-seg-group">
              <button
                type="button"
                className={`mini-seg-btn ${detailBoundaryStyle === "circle" ? "active" : ""}`}
                onClick={() => setDetailBoundaryStyle("circle")}
              >
                Circle
              </button>
              <button
                type="button"
                className={`mini-seg-btn ${detailBoundaryStyle === "rectangle" ? "active" : ""}`}
                onClick={() => setDetailBoundaryStyle("rectangle")}
              >
                Rectangle
              </button>
            </div>
          </div>
        )}

        {isSection && (
          <div className="dialog-row-2">
            <label className="dialog-check">
              <input
                type="checkbox"
                checked={sectionFlip}
                onChange={(e) => setSectionFlip(e.target.checked)}
              />
              Flip Section Direction
            </label>
            <label className="dialog-field small">
              <span>Depth (mm)</span>
              <input
                type="number"
                value={sectionDepthMm}
                onChange={(e) => setSectionDepthMm(e.target.value)}
                placeholder="Full"
              />
            </label>
          </div>
        )}

        <div className="dialog-checks-grid">
          <label className="dialog-check">
            <input
              type="checkbox"
              checked={alignmentLocked}
              onChange={(e) => setAlignmentLocked(e.target.checked)}
            />
            Lock Alignment
          </label>
          <label className="dialog-check">
            <input
              type="checkbox"
              checked={showLabel}
              onChange={(e) => setShowLabel(e.target.checked)}
            />
            Show Label
          </label>
          <label className="dialog-check">
            <input
              type="checkbox"
              checked={showZoneRef}
              onChange={(e) => setShowZoneRef(e.target.checked)}
            />
            Show Zone Ref
          </label>
          <label className="dialog-check">
            <input
              type="checkbox"
              checked={showBorder}
              onChange={(e) => setShowBorder(e.target.checked)}
            />
            Pin Border
          </label>
        </div>
      </div>

      <div className="modal-footer">
        <span />
        <div className="modal-footer-right">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={handleApply}>
            {mode === "create_base" ? "Place Base View" : "Apply"}
          </button>
        </div>
      </div>
    </div>
  );
}
