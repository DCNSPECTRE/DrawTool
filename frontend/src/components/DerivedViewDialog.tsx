import { useEffect, useState } from "react";
import { buildSectionViewMatrix } from "@/engine/derivedViewGeometry";
import { geometryStore } from "@/engine/geometryStore";
import {
  computeDetailFrameSizeForScale,
  computeViewFrameSizeForScale,
} from "@/engine/sheetLayout";
import { useDocumentStore } from "@/store/documentStore";
import type { DrawingView } from "@/types/cad";

export interface DerivedViewDialogProps {
  open: boolean;
  onClose: () => void;
  onCreateView: (view: Omit<DrawingView, "id">) => void;
}

type DerivedMode = "section" | "detail" | "break";

function nextLabel(views: readonly DrawingView[]): string {
  const used = new Set(views.map((v) => v.label).filter(Boolean));
  for (let i = 0; i < 26; i++) {
    const ch = String.fromCharCode(65 + i);
    if (!used.has(ch)) return ch;
  }
  return `V${views.length + 1}`;
}

export function DerivedViewDialog({ open, onClose, onCreateView }: DerivedViewDialogProps) {
  const doc = useDocumentStore((s) => s.doc);
  const activeView = doc.views.find((v) => v.id === doc.activeViewId) ?? doc.views[0];

  const [mode, setMode] = useState<DerivedMode>("section");
  const [label, setLabel] = useState(() => nextLabel(doc.views));
  const [sectionFlip, setSectionFlip] = useState(false);
  const [sectionDepthMm, setSectionDepthMm] = useState<string>("");
  const [secX0, setSecX0] = useState(-1000);
  const [secY0, setSecY0] = useState(0);
  const [secX1, setSecX1] = useState(1000);
  const [secY1, setSecY1] = useState(0);

  const [detCx, setDetCx] = useState(0);
  const [detCy, setDetCy] = useState(0);
  const [detRadius, setDetRadius] = useState(500);
  const [detScaleMult, setDetScaleMult] = useState(2);

  const [breakAxis, setBreakAxis] = useState<"x" | "y">("x");
  const [breakStart, setBreakStart] = useState(1000);
  const [breakEnd, setBreakEnd] = useState(4000);
  const [breakGap, setBreakGap] = useState(50);

  useEffect(() => {
    if (!open || !activeView) return;
    setLabel(nextLabel(useDocumentStore.getState().doc.views));
    setSectionFlip(false);
    setSectionDepthMm("");
    const snap = geometryStore.getViewSnapshot(activeView.id) ?? geometryStore.getSnapshot();
    const bb = snap?.bbox2d;
    if (bb && bb[2] > bb[0] && bb[3] > bb[1]) {
      const spanX = bb[2] - bb[0];
      const spanY = bb[3] - bb[1];
      const midX = 0.5 * (bb[0] + bb[2]);
      const midY = 0.5 * (bb[1] + bb[3]);
      const pad = Math.max(10, spanX * 0.08);
      setSecX0(Math.round(bb[0] - pad));
      setSecY0(Math.round(midY));
      setSecX1(Math.round(bb[2] + pad));
      setSecY1(Math.round(midY));
      setDetCx(Math.round(midX));
      setDetCy(Math.round(midY));
      setDetRadius(Math.max(1, Math.round(Math.min(spanX, spanY) * 0.18)));
      const s = Math.max(activeView.scale ?? 0.01, 1e-4);
      const bStart = Math.round(bb[0] + spanX * 0.35);
      const bEnd = Math.round(bb[0] + spanX * 0.65);
      setBreakStart(bStart);
      setBreakEnd(bEnd);
      setBreakGap(Math.max(5, Math.round(Math.min((bEnd - bStart) * 0.25, 4 / s))));
    }
  }, [open, activeView?.id]);

  if (!open || !activeView) return null;

  const handleSubmit = () => {
    const safeLabel = (label.trim() || nextLabel(doc.views)).toUpperCase();
    const baseZCut = { ...activeView.zCut, enabled: false };
    const snap = geometryStore.getViewSnapshot(activeView.id) ?? geometryStore.getSnapshot();
    const pRect = activeView.viewportRectMm;
    const placeRect = (w: number, h: number): DrawingView["viewportRectMm"] | undefined => {
      if (!pRect) return undefined;
      return {
        x: Number((pRect.x + pRect.width + 14).toFixed(2)),
        y: Number((pRect.y + (pRect.height - h) * 0.5).toFixed(2)),
        width: Number(w.toFixed(2)),
        height: Number(h.toFixed(2)),
      };
    };

    if (mode === "section") {
      const polyline = [
        { x: Number(secX0) || 0, y: Number(secY0) || 0 },
        { x: Number(secX1) || 1000, y: Number(secY1) || 0 },
      ];
      const sz =
        snap && snap.segmentCount > 0
          ? computeViewFrameSizeForScale(snap.bbox2d, activeView.scale, 48)
          : { width: 120, height: 84 };
      const viewportRectMm = placeRect(sz.width, sz.height);
      onCreateView({
        sheetId: doc.activeSheetId,
        name: `Section ${safeLabel}-${safeLabel}`,
        label: safeLabel,
        kind: "section_full",
        orientation: "custom",
        projectionTier: activeView.projectionTier,
        displayStyle: activeView.displayStyle ?? "wireframe_no_hidden_bw",
        scale: activeView.scale,
        originMm: { x: 0, y: 0 },
        viewMatrix: buildSectionViewMatrix(activeView.viewMatrix, polyline, sectionFlip),
        zCut: baseZCut,
        parentViewId: activeView.id,
        cuttingPlanePolyline: polyline,
        sectionFlip,
        showLabel: true,
        showBorder: false,
        ...(viewportRectMm ? { viewportRectMm } : {}),
        ...(sectionDepthMm.trim() !== "" && Number(sectionDepthMm) > 0
          ? { sectionDepthMm: Number(sectionDepthMm) }
          : {}),
      });
    } else if (mode === "detail") {
      const detScale = activeView.scale * Math.max(1, Number(detScaleMult) || 2);
      const detR = Math.max(1, Number(detRadius) || 500);
      const sz = computeDetailFrameSizeForScale(detR, detScale, 20);
      const viewportRectMm = placeRect(sz.width, sz.height);
      onCreateView({
        sheetId: doc.activeSheetId,
        name: `Detail ${safeLabel}`,
        label: safeLabel,
        kind: "detail",
        orientation: activeView.orientation ?? "top",
        projectionTier: activeView.projectionTier,
        displayStyle: "shaded_color",
        detailBoundaryStyle: "circle",
        scale: detScale,
        originMm: { x: 0, y: 0 },
        viewMatrix: [...activeView.viewMatrix],
        zCut: baseZCut,
        parentViewId: activeView.id,
        detailCenterMm: { x: Number(detCx) || 0, y: Number(detCy) || 0 },
        detailRadiusMm: detR,
        showLabel: true,
        showBorder: false,
        ...(viewportRectMm ? { viewportRectMm } : {}),
      });
    } else {
      const s = Math.min(Number(breakStart) || 0, Number(breakEnd) || 100);
      const e = Math.max(Number(breakStart) || 0, Number(breakEnd) || 100);
      const gap = Math.max(1, Number(breakGap) || 50);
      const effGap = Math.min(gap, Math.max(1, e - s));
      const compressedBbox: [number, number, number, number] | null =
        snap && snap.segmentCount > 0
          ? breakAxis === "x"
            ? [snap.bbox2d[0], snap.bbox2d[1], Math.max(snap.bbox2d[0] + 10, snap.bbox2d[2] - (e - s - effGap)), snap.bbox2d[3]]
            : [snap.bbox2d[0], snap.bbox2d[1], snap.bbox2d[2], Math.max(snap.bbox2d[1] + 10, snap.bbox2d[3] - (e - s - effGap))]
          : null;
      const sz = compressedBbox
        ? computeViewFrameSizeForScale(compressedBbox, activeView.scale, 28, activeView.rotationDeg ?? 0)
        : { width: pRect?.width ?? 120, height: pRect?.height ?? 84 };
      const viewportRectMm = placeRect(sz.width, sz.height);
      onCreateView({
        sheetId: doc.activeSheetId,
        name: `${activeView.name} (Break ${safeLabel})`,
        label: safeLabel,
        kind: "break",
        orientation: activeView.orientation ?? "top",
        projectionTier: activeView.projectionTier,
        displayStyle: activeView.displayStyle ?? "wireframe_no_hidden_bw",
        scale: activeView.scale,
        originMm: { x: 0, y: 0 },
        viewMatrix: [...activeView.viewMatrix],
        zCut: baseZCut,
        parentViewId: activeView.id,
        breakAxis,
        breakIntervals: [{ startMm: s, endMm: Math.max(s + 1, e) }],
        breakGapMm: gap,
        showLabel: true,
        showBorder: false,
        ...(viewportRectMm ? { viewportRectMm } : {}),
      });
    }
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span>Create Derived View</span>
          <button className="btn-icon" onClick={onClose}>×</button>
        </div>
        <div className="modal-body">
          <div className="form-grid">
            <label>
              View Type
              <select value={mode} onChange={(e) => setMode(e.target.value as DerivedMode)}>
                <option value="section">Section View</option>
                <option value="detail">Detail View</option>
                <option value="break">Break View</option>
              </select>
            </label>
            <label>
              Callout Label
              <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={4} />
            </label>
          </div>

          {mode === "section" && (
            <>
              <div className="form-grid">
                <label>
                  Start X (mm)
                  <input type="number" value={secX0} onChange={(e) => setSecX0(Number(e.target.value))} />
                </label>
                <label>
                  Start Y (mm)
                  <input type="number" value={secY0} onChange={(e) => setSecY0(Number(e.target.value))} />
                </label>
                <label>
                  End X (mm)
                  <input type="number" value={secX1} onChange={(e) => setSecX1(Number(e.target.value))} />
                </label>
                <label>
                  End Y (mm)
                  <input type="number" value={secY1} onChange={(e) => setSecY1(Number(e.target.value))} />
                </label>
                <label>
                  Depth Limit (mm)
                  <input
                    type="number"
                    placeholder="(unbounded)"
                    value={sectionDepthMm}
                    onChange={(e) => setSectionDepthMm(e.target.value)}
                  />
                </label>
              </div>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={sectionFlip}
                  onChange={(e) => setSectionFlip(e.target.checked)}
                />
                Flip viewing direction
              </label>
            </>
          )}

          {mode === "detail" && (
            <div className="form-grid">
              <label>
                Center X (mm)
                <input type="number" value={detCx} onChange={(e) => setDetCx(Number(e.target.value))} />
              </label>
              <label>
                Center Y (mm)
                <input type="number" value={detCy} onChange={(e) => setDetCy(Number(e.target.value))} />
              </label>
              <label>
                Radius (mm)
                <input
                  type="number"
                  min={1}
                  value={detRadius}
                  onChange={(e) => setDetRadius(Number(e.target.value))}
                />
              </label>
              <label>
                Scale Multiplier
                <input
                  type="number"
                  min={1}
                  step={0.5}
                  value={detScaleMult}
                  onChange={(e) => setDetScaleMult(Number(e.target.value))}
                />
              </label>
            </div>
          )}

          {mode === "break" && (
            <div className="form-grid">
              <label>
                Break Axis
                <select value={breakAxis} onChange={(e) => setBreakAxis(e.target.value as "x" | "y")}>
                  <option value="x">Horizontal (X)</option>
                  <option value="y">Vertical (Y)</option>
                </select>
              </label>
              <label>
                Gap (mm)
                <input
                  type="number"
                  min={1}
                  value={breakGap}
                  onChange={(e) => setBreakGap(Number(e.target.value))}
                />
              </label>
              <label>
                Remove Start (mm)
                <input type="number" value={breakStart} onChange={(e) => setBreakStart(Number(e.target.value))} />
              </label>
              <label>
                Remove End (mm)
                <input type="number" value={breakEnd} onChange={(e) => setBreakEnd(Number(e.target.value))} />
              </label>
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" onClick={handleSubmit}>Create View</button>
        </div>
      </div>
    </div>
  );
}
