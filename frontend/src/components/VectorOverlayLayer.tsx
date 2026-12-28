import { useEffect, useMemo, useRef, useState } from "react";
import {
  buildCenterlinePrimitives,
  buildCenterMarkPrimitives,
  buildDatumTagPrimitives,
  buildGdtFramePrimitives,
  buildGeneralTableGrid,
  buildHoleTableGrid,
  buildProjectionAngleSymbolPrimitives,
  buildRevisionCloudPoints,
  buildRevisionTableGrid,
  buildSurfaceFinishPrimitives,
  buildWeldSymbolPrimitives,
  type SymbolPrimitives,
  type TableGridGeometry,
} from "@/engine/annotationSymbols";
import { snapBalloonToMagneticLine } from "@/engine/balloonLayout";
import {
  buildBreakLinesGeometry,
  buildDetailCalloutGeometry,
  buildSectionCalloutGeometry,
} from "@/engine/derivedViewGeometry";
import { buildDimensionGeometry, formatDimensionLabel } from "@/engine/dimensionGeometry";
import { geometryStore } from "@/engine/geometryStore";
import { generateHatchLines } from "@/engine/hatchGeometry";
import {
  computeSheetLayout,
  computeSheetViewportTransform,
  computeViewSheetRects,
  type SheetRectMm,
  type SheetViewportTransformResult,
} from "@/engine/sheetLayout";
import { formatScaleRatio, VIEW_DISPLAY_STYLES } from "@/engine/viewPresets";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import type { DrawingView, LinetypeId, Point2DMm } from "@/types/cad";
import type { ToolPreviewAnnotation } from "@/types/tools";

export interface VectorOverlayLayerProps {
  widthPx: number;
  heightPx: number;
  previewAnnotations: ToolPreviewAnnotation[];
  modelBbox2d?: [number, number, number, number];
  onDoubleClickTitleBlock?: () => void;
}

type DragTarget =
  | { kind: "view"; viewId: number; baseRect: SheetRectMm }
  | { kind: "view_resize"; viewId: number; handle: "nw" | "ne" | "sw" | "se"; baseRect: SheetRectMm }
  | { kind: "projection_symbol"; id: string; basePos: Point2DMm }
  | { kind: "text_note"; id: string; viewId?: number; basePos: Point2DMm }
  | { kind: "leader_note"; id: string; viewId?: number; baseTip: Point2DMm; baseElbow: Point2DMm }
  | { kind: "leader_tip"; id: string; viewId?: number; baseTip: Point2DMm }
  | { kind: "revision_cloud"; id: string; viewId?: number; baseP0: Point2DMm; baseP1: Point2DMm }
  | { kind: "bom"; id: string; basePos: Point2DMm }
  | { kind: "revision_table"; id: string; basePos: Point2DMm }
  | { kind: "hole_table"; id: string; basePos: Point2DMm }
  | { kind: "general_table"; id: string; basePos: Point2DMm }
  | { kind: "dimension"; id: string; viewId: number; basePos: Point2DMm }
  | { kind: "balloon"; id: string; viewId: number; basePos: Point2DMm }
  | { kind: "gdt"; id: string; viewId: number; basePos: Point2DMm }
  | { kind: "datum"; id: string; viewId: number; basePos: Point2DMm }
  | { kind: "surface_finish"; id: string; viewId: number; basePos: Point2DMm }
  | { kind: "weld"; id: string; viewId: number; basePos: Point2DMm }
  | { kind: "center_mark"; id: string; viewId: number; basePos: Point2DMm };

interface ActiveDragState {
  target: DragTarget;
  startClientX: number;
  startClientY: number;
  dxSheetMm: number;
  dySheetMm: number;
}

function rgbaToCss(rgba: number, alphaOverride?: number): string {
  const r = rgba & 0xff;
  const g = (rgba >>> 8) & 0xff;
  const b = (rgba >>> 16) & 0xff;
  const a = alphaOverride !== undefined ? alphaOverride : ((rgba >>> 24) & 0xff) / 255;
  return `rgba(${r},${g},${b},${a.toFixed(3)})`;
}

function linetypeDash(lt: LinetypeId): string | undefined {
  switch (lt) {
    case "Hidden":
      return "8,5";
    case "Center":
      return "14,4,3,4";
    case "Phantom":
      return "14,4,3,4,3,4";
    case "Section":
      return "12,4,2,4";
    default:
      return undefined;
  }
}

function buildSplineSvgPath(
  pts: readonly Point2DMm[],
  toX: (x: number) => number,
  toY: (y: number) => number
): string {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M ${toX(pts[0].x)} ${toY(pts[0].y)}`;
  if (pts.length === 2) {
    return `M ${toX(pts[0].x)} ${toY(pts[0].y)} L ${toX(pts[1].x)} ${toY(pts[1].y)}`;
  }
  const sx = pts.map((p) => toX(p.x));
  const sy = pts.map((p) => toY(p.y));
  let d = `M ${sx[0].toFixed(1)} ${sy[0].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0x = sx[Math.max(0, i - 1)];
    const p0y = sy[Math.max(0, i - 1)];
    const p1x = sx[i];
    const p1y = sy[i];
    const p2x = sx[i + 1];
    const p2y = sy[i + 1];
    const p3x = sx[Math.min(pts.length - 1, i + 2)];
    const p3y = sy[Math.min(pts.length - 1, i + 2)];
    const cp1x = p1x + (p2x - p0x) / 6;
    const cp1y = p1y + (p2y - p0y) / 6;
    const cp2x = p2x - (p3x - p1x) / 6;
    const cp2y = p2y - (p3y - p1y) / 6;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2x.toFixed(1)} ${p2y.toFixed(1)}`;
  }
  return d;
}

function getStyleShortLabel(style?: DrawingView["displayStyle"]): string {
  if (!style || style === "wireframe_color") return "";
  return VIEW_DISPLAY_STYLES.find((s) => s.id === style)?.shortLabel ?? "";
}

function clampViewDeltaForLock(
  view: DrawingView | undefined,
  dx: number,
  dy: number
): { dx: number; dy: number } {
  if (!view || !view.alignmentLocked || view.parentViewId === undefined) {
    return { dx, dy };
  }
  const dir = view.projectionDirection;
  if (dir === "above" || dir === "below") return { dx: 0, dy };
  if (dir === "left" || dir === "right") return { dx, dy: 0 };
  return { dx, dy };
}

function computeResizedRect(
  base: SheetRectMm,
  handle: "nw" | "ne" | "sw" | "se",
  dx: number,
  dy: number
): SheetRectMm {
  let x0 = base.x;
  let y0 = base.y;
  let x1 = base.x + base.width;
  let y1 = base.y + base.height;
  if (handle === "nw" || handle === "sw") x0 += dx;
  if (handle === "ne" || handle === "se") x1 += dx;
  if (handle === "sw" || handle === "se") y0 += dy;
  if (handle === "nw" || handle === "ne") y1 += dy;
  const minW = 24;
  const minH = 18;
  if (x1 - x0 < minW) {
    if (handle === "nw" || handle === "sw") x0 = x1 - minW;
    else x1 = x0 + minW;
  }
  if (y1 - y0 < minH) {
    if (handle === "sw" || handle === "se") y0 = y1 - minH;
    else y1 = y0 + minH;
  }
  return {
    x: Number(x0.toFixed(2)),
    y: Number(y0.toFixed(2)),
    width: Number((x1 - x0).toFixed(2)),
    height: Number((y1 - y0).toFixed(2)),
  };
}

export function VectorOverlayLayer({
  widthPx,
  heightPx,
  previewAnnotations,
  modelBbox2d,
  onDoubleClickTitleBlock,
}: VectorOverlayLayerProps) {
  const doc = useDocumentStore((s) => s.doc);
  const setActiveView = useDocumentStore((s) => s.setActiveView);
  const updateView = useDocumentStore((s) => s.updateView);
  const moveViewWithAlignment = useDocumentStore((s) => s.moveViewWithAlignment);
  const setViewAlignmentLocked = useDocumentStore((s) => s.setViewAlignmentLocked);
  const updateProjectionSymbol = useDocumentStore((s) => s.updateProjectionSymbol);
  const updateTextNote = useDocumentStore((s) => s.updateTextNote);
  const updateLeaderNote = useDocumentStore((s) => s.updateLeaderNote);
  const updateRevisionCloud = useDocumentStore((s) => s.updateRevisionCloud);
  const upsertBomTable = useDocumentStore((s) => s.upsertBomTable);
  const upsertRevisionTable = useDocumentStore((s) => s.upsertRevisionTable);
  const upsertHoleTable = useDocumentStore((s) => s.upsertHoleTable);
  const upsertGeneralTable = useDocumentStore((s) => s.upsertGeneralTable);
  const updateDimension = useDocumentStore((s) => s.updateDimension);
  const updateBalloon = useDocumentStore((s) => s.updateBalloon);
  const updateGdtFrame = useDocumentStore((s) => s.updateGdtFrame);
  const updateDatumTag = useDocumentStore((s) => s.updateDatumTag);
  const updateSurfaceFinish = useDocumentStore((s) => s.updateSurfaceFinish);
  const updateWeldSymbol = useDocumentStore((s) => s.updateWeldSymbol);
  const updateCenterMark = useDocumentStore((s) => s.updateCenterMark);

  const cameraCenterXMm = useViewportStore((s) => s.cameraCenterXMm);
  const cameraCenterYMm = useViewportStore((s) => s.cameraCenterYMm);
  const pxPerMm = useViewportStore((s) => s.pxPerMm);
  const workspaceMode = useViewportStore((s) => s.workspaceMode);
  const activeTool = useViewportStore((s) => s.activeTool);
  const selection = useViewportStore((s) => s.selection);
  const setSelection = useViewportStore((s) => s.setSelection);

  const [geoRev, setGeoRev] = useState(0);
  useEffect(() => geometryStore.subscribe(() => setGeoRev((r) => r + 1)), []);

  const [dragState, setDragState] = useState<ActiveDragState | null>(null);
  const dragRef = useRef<ActiveDragState | null>(null);
  const pxPerMmRef = useRef(pxPerMm);
  pxPerMmRef.current = pxPerMm;
  const viewScaleMapRef = useRef<Map<number, number>>(new Map());
  const isSheetRef = useRef(false);

  const activeSheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const activeView = doc.views.find((v) => v.id === doc.activeViewId) ?? doc.views[0];
  const isSheet = workspaceMode === "sheet" && !!activeSheet;
  isSheetRef.current = isSheet;
  const displayUnits = doc.displayUnits ?? "mm";

  const toSx = (xMm: number) => (xMm - cameraCenterXMm) * pxPerMm + widthPx * 0.5;
  const toSy = (yMm: number) => heightPx * 0.5 - (yMm - cameraCenterYMm) * pxPerMm;

  const sheetLayout = useMemo(() => {
    if (!isSheet || !activeSheet) return null;
    return computeSheetLayout(activeSheet, doc, activeView);
  }, [isSheet, activeSheet, doc, activeView]);

  const sheetViews = useMemo(() => {
    if (!isSheet || !activeSheet) return [];
    const onSheet = doc.views.filter((v) => v.sheetId === activeSheet.id && !v.suppressed);
    return onSheet.length > 0 ? onSheet : activeView && !activeView.suppressed ? [activeView] : [];
  }, [isSheet, activeSheet, doc.views, activeView]);

  const baseViewRects = useMemo(() => {
    if (!sheetLayout) return new Map<number, SheetRectMm>();
    return computeViewSheetRects(sheetLayout, sheetViews);
  }, [sheetLayout, sheetViews]);

  // Apply live drag preview deltas to views & alignment-locked orthogonal children
  const { previewRects, activeAlignGuide } = useMemo(() => {
    const rects = new Map<number, SheetRectMm>(baseViewRects);
    let guide: { p0: Point2DMm; p1: Point2DMm } | null = null;
    if (!dragState) return { previewRects: rects, activeAlignGuide: guide };

    if (dragState.target.kind === "view") {
      const targetId = dragState.target.viewId;
      const targetView = doc.views.find((v) => v.id === targetId);
      const { dx, dy } = clampViewDeltaForLock(targetView, dragState.dxSheetMm, dragState.dySheetMm);
      const deltas = new Map<number, { ddx: number; ddy: number }>([[targetId, { ddx: dx, ddy: dy }]]);
      const queue: Array<{ id: number; ddx: number; ddy: number }> = [{ id: targetId, ddx: dx, ddy: dy }];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        for (const child of doc.views) {
          if (child.parentViewId !== cur.id || !child.alignmentLocked || deltas.has(child.id)) continue;
          const cdir = child.projectionDirection;
          const cdx = cdir === "above" || cdir === "below" ? cur.ddx : 0;
          const cdy = cdir === "left" || cdir === "right" ? cur.ddy : 0;
          if (Math.abs(cdx) > 1e-6 || Math.abs(cdy) > 1e-6) {
            deltas.set(child.id, { ddx: cdx, ddy: cdy });
            queue.push({ id: child.id, ddx: cdx, ddy: cdy });
          }
        }
      }
      for (const [vid, delta] of deltas.entries()) {
        const base = baseViewRects.get(vid);
        if (base) {
          rects.set(vid, {
            ...base,
            x: base.x + delta.ddx,
            y: base.y + delta.ddy,
          });
        }
      }
      if (targetView?.alignmentLocked && targetView.parentViewId !== undefined) {
        const pRect = rects.get(targetView.parentViewId);
        const cRect = rects.get(targetId);
        if (pRect && cRect) {
          guide = {
            p0: { x: pRect.x + pRect.width * 0.5, y: pRect.y + pRect.height * 0.5 },
            p1: { x: cRect.x + cRect.width * 0.5, y: cRect.y + cRect.height * 0.5 },
          };
        }
      }
    } else if (dragState.target.kind === "view_resize") {
      const next = computeResizedRect(
        dragState.target.baseRect,
        dragState.target.handle,
        dragState.dxSheetMm,
        dragState.dySheetMm
      );
      rects.set(dragState.target.viewId, next);
    }
    return { previewRects: rects, activeAlignGuide: guide };
  }, [baseViewRects, dragState, doc.views]);

  const viewMeta = useMemo(() => {
    const map = new Map<
      number,
      { rect: SheetRectMm; vt: SheetViewportTransformResult | null; bbox?: [number, number, number, number] }
    >();
    const scales = new Map<number, number>();
    for (const sv of sheetViews) {
      const rect = previewRects.get(sv.id) ?? sheetLayout?.viewportRect;
      if (!rect) continue;
      const snap = geometryStore.getViewSnapshot(sv.id);
      const bbox =
        snap && snap.segmentCount > 0
          ? snap.bbox2d
          : sv.id === activeView?.id
          ? modelBbox2d
          : undefined;
      const vt =
        isSheet && sheetLayout ? computeSheetViewportTransform(sheetLayout, sv, bbox, rect) : null;
      map.set(sv.id, { rect, vt, bbox });
      scales.set(sv.id, vt?.scale ?? 1);
    }
    if (!isSheet && activeView) {
      scales.set(activeView.id, 1);
    }
    viewScaleMapRef.current = scales;
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheetViews, previewRects, sheetLayout, isSheet, activeView, modelBbox2d, geoRev]);

  const getCoordHelpers = (viewId?: number) => {
    const resolvedId = viewId ?? activeView?.id;
    const meta = resolvedId !== undefined ? viewMeta.get(resolvedId) : undefined;
    const vt = isSheet ? meta?.vt ?? null : null;
    const scale = vt ? vt.scale : 1;
    const ox = vt ? vt.originMm.x : 0;
    const oy = vt ? vt.originMm.y : 0;
    const mx = (xMm: number) => (vt ? toSx(ox + xMm * scale) : toSx(xMm));
    const my = (yMm: number) => (vt ? toSy(oy + yMm * scale) : toSy(yMm));
    const mPx = pxPerMm * scale;
    const mPts = (pts: readonly Point2DMm[]) =>
      pts.map((p) => `${mx(p.x).toFixed(1)},${my(p.y).toFixed(1)}`).join(" ");
    return { mx, my, mPx, mPts, scale, vt };
  };

  // Global window pointer handlers for reliable 60fps dragging across SVG/WebKit/WebView2
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const ppm = Math.max(1e-5, pxPerMmRef.current);
      const dxSheetMm = (e.clientX - d.startClientX) / ppm;
      const dySheetMm = (d.startClientY - e.clientY) / ppm;
      const next: ActiveDragState = { ...d, dxSheetMm, dySheetMm };
      dragRef.current = next;
      setDragState(next);
    };

    const onUp = () => {
      const d = dragRef.current;
      if (!d) return;
      dragRef.current = null;
      setDragState(null);

      const vp = useViewportStore.getState();
      const snapGrid = (val: number) =>
        vp.gridSnapEnabled ? Math.round(val / vp.gridSpacingMm) * vp.gridSpacingMm : val;

      const movedDist = Math.hypot(d.dxSheetMm, d.dySheetMm);
      if (movedDist < 0.2) return;

      const ds = useDocumentStore.getState();
      const t = d.target;

      if (t.kind === "view") {
        let dx = d.dxSheetMm;
        let dy = d.dySheetMm;
        if (vp.gridSnapEnabled) {
          dx = snapGrid(t.baseRect.x + dx) - t.baseRect.x;
          dy = snapGrid(t.baseRect.y + dy) - t.baseRect.y;
        }
        moveViewWithAlignment(t.viewId, { x: dx, y: dy });
        return;
      }
      if (t.kind === "view_resize") {
        const nextRect = computeResizedRect(t.baseRect, t.handle, d.dxSheetMm, d.dySheetMm);
        updateView(t.viewId, { viewportRectMm: nextRect });
        return;
      }
      if (t.kind === "projection_symbol") {
        updateProjectionSymbol(t.id, {
          positionMm: {
            x: Number(snapGrid(t.basePos.x + d.dxSheetMm).toFixed(2)),
            y: Number(snapGrid(t.basePos.y + d.dySheetMm).toFixed(2)),
          },
        });
        return;
      }
      if (t.kind === "bom") {
        const cur = ds.doc.bomTables.find((x) => x.id === t.id);
        if (cur) {
          upsertBomTable({
            ...cur,
            originMm: {
              x: Number(snapGrid(t.basePos.x + d.dxSheetMm).toFixed(2)),
              y: Number(snapGrid(t.basePos.y + d.dySheetMm).toFixed(2)),
            },
          });
        }
        return;
      }
      if (t.kind === "revision_table") {
        const cur = (ds.doc.revisionTables ?? []).find((x) => x.id === t.id);
        if (cur) {
          upsertRevisionTable({
            ...cur,
            originMm: {
              x: Number(snapGrid(t.basePos.x + d.dxSheetMm).toFixed(2)),
              y: Number(snapGrid(t.basePos.y + d.dySheetMm).toFixed(2)),
            },
          });
        }
        return;
      }
      if (t.kind === "hole_table") {
        const cur = (ds.doc.holeTables ?? []).find((x) => x.id === t.id);
        if (cur) {
          upsertHoleTable({
            ...cur,
            originMm: {
              x: Number(snapGrid(t.basePos.x + d.dxSheetMm).toFixed(2)),
              y: Number(snapGrid(t.basePos.y + d.dySheetMm).toFixed(2)),
            },
          });
        }
        return;
      }
      if (t.kind === "general_table") {
        const cur = (ds.doc.generalTables ?? []).find((x) => x.id === t.id);
        if (cur) {
          upsertGeneralTable({
            ...cur,
            originMm: {
              x: Number(snapGrid(t.basePos.x + d.dxSheetMm).toFixed(2)),
              y: Number(snapGrid(t.basePos.y + d.dySheetMm).toFixed(2)),
            },
          });
        }
        return;
      }

      const scaleFor = (viewId?: number) => {
        if (!isSheetRef.current) return 1;
        if (viewId === undefined) return 1;
        return Math.max(viewScaleMapRef.current.get(viewId) ?? 1, 1e-5);
      };

      if (t.kind === "text_note") {
        updateTextNote(t.id, {
          positionMm: {
            x: Number(snapGrid(t.basePos.x + d.dxSheetMm).toFixed(2)),
            y: Number(snapGrid(t.basePos.y + d.dySheetMm).toFixed(2)),
          },
        });
        return;
      }
      if (t.kind === "leader_note") {
        updateLeaderNote(t.id, {
          arrowTipMm: {
            x: Number((t.baseTip.x + d.dxSheetMm).toFixed(2)),
            y: Number((t.baseTip.y + d.dySheetMm).toFixed(2)),
          },
          elbowMm: {
            x: Number((t.baseElbow.x + d.dxSheetMm).toFixed(2)),
            y: Number((t.baseElbow.y + d.dySheetMm).toFixed(2)),
          },
        });
        return;
      }
      if (t.kind === "leader_tip") {
        updateLeaderNote(t.id, {
          arrowTipMm: {
            x: Number((t.baseTip.x + d.dxSheetMm).toFixed(2)),
            y: Number((t.baseTip.y + d.dySheetMm).toFixed(2)),
          },
        });
        return;
      }
      if (t.kind === "revision_cloud") {
        updateRevisionCloud(t.id, {
          p0: {
            x: Number((t.baseP0.x + d.dxSheetMm).toFixed(2)),
            y: Number((t.baseP0.y + d.dySheetMm).toFixed(2)),
          },
          p1: {
            x: Number((t.baseP1.x + d.dxSheetMm).toFixed(2)),
            y: Number((t.baseP1.y + d.dySheetMm).toFixed(2)),
          },
        });
        return;
      }
      if (t.kind === "dimension") {
        const s = scaleFor(t.viewId);
        updateDimension(t.id, {
          textPositionMm: {
            x: Number((t.basePos.x + d.dxSheetMm / s).toFixed(2)),
            y: Number((t.basePos.y + d.dySheetMm / s).toFixed(2)),
          },
        });
        return;
      }
      if (t.kind === "balloon") {
        const s = scaleFor(t.viewId);
        const candidate: Point2DMm = {
          x: t.basePos.x + d.dxSheetMm / s,
          y: t.basePos.y + d.dySheetMm / s,
        };
        const others = ds.doc.balloons.filter((b) => b.id !== t.id && b.viewId === t.viewId);
        const snapped = snapBalloonToMagneticLine(candidate, others, 8 / s);
        updateBalloon(t.id, {
          bubbleCenterMm: {
            x: Number(snapped.pointMm.x.toFixed(2)),
            y: Number(snapped.pointMm.y.toFixed(2)),
          },
          magneticLineId: snapped.magneticLineId,
        });
        return;
      }
      if (t.kind === "gdt") {
        const s = scaleFor(t.viewId);
        updateGdtFrame(t.id, {
          positionMm: {
            x: Number((t.basePos.x + d.dxSheetMm / s).toFixed(2)),
            y: Number((t.basePos.y + d.dySheetMm / s).toFixed(2)),
          },
        });
        return;
      }
      if (t.kind === "datum") {
        const s = scaleFor(t.viewId);
        updateDatumTag(t.id, {
          positionMm: {
            x: Number((t.basePos.x + d.dxSheetMm / s).toFixed(2)),
            y: Number((t.basePos.y + d.dySheetMm / s).toFixed(2)),
          },
        });
        return;
      }
      if (t.kind === "surface_finish") {
        const s = scaleFor(t.viewId);
        updateSurfaceFinish(t.id, {
          positionMm: {
            x: Number((t.basePos.x + d.dxSheetMm / s).toFixed(2)),
            y: Number((t.basePos.y + d.dySheetMm / s).toFixed(2)),
          },
        });
        return;
      }
      if (t.kind === "weld") {
        const s = scaleFor(t.viewId);
        updateWeldSymbol(t.id, {
          positionMm: {
            x: Number((t.basePos.x + d.dxSheetMm / s).toFixed(2)),
            y: Number((t.basePos.y + d.dySheetMm / s).toFixed(2)),
          },
        });
        return;
      }
      if (t.kind === "center_mark") {
        const s = scaleFor(t.viewId);
        updateCenterMark(t.id, {
          centerMm: {
            x: Number((t.basePos.x + d.dxSheetMm / s).toFixed(2)),
            y: Number((t.basePos.y + d.dySheetMm / s).toFixed(2)),
          },
        });
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [
    moveViewWithAlignment,
    updateView,
    updateProjectionSymbol,
    updateTextNote,
    updateLeaderNote,
    updateRevisionCloud,
    upsertBomTable,
    upsertRevisionTable,
    upsertHoleTable,
    upsertGeneralTable,
    updateDimension,
    updateBalloon,
    updateGdtFrame,
    updateDatumTag,
    updateSurfaceFinish,
    updateWeldSymbol,
    updateCenterMark,
  ]);

  const canSelectSvg = activeTool === "select";

  const startDrag = (e: React.PointerEvent, target: DragTarget) => {
    if (!canSelectSvg || e.button !== 0) return;
    e.stopPropagation();
    const state: ActiveDragState = {
      target,
      startClientX: e.clientX,
      startClientY: e.clientY,
      dxSheetMm: 0,
      dySheetMm: 0,
    };
    dragRef.current = state;
    setDragState(state);
  };

  const getSheetDragDelta = (kind: DragTarget["kind"], id: string): Point2DMm => {
    if (!dragState) return { x: 0, y: 0 };
    const t = dragState.target;
    if (t.kind === kind && "id" in t && t.id === id) {
      return { x: dragState.dxSheetMm, y: dragState.dySheetMm };
    }
    return { x: 0, y: 0 };
  };

  const getModelDragDelta = (kind: DragTarget["kind"], id: string, viewScale: number): Point2DMm => {
    if (!dragState) return { x: 0, y: 0 };
    const t = dragState.target;
    if (t.kind === kind && "id" in t && t.id === id) {
      const s = isSheet ? Math.max(viewScale, 1e-5) : 1;
      return { x: dragState.dxSheetMm / s, y: dragState.dySheetMm / s };
    }
    return { x: 0, y: 0 };
  };

  if (widthPx <= 0 || heightPx <= 0) return null;

  const strokeDefault = isSheet ? "#0f172a" : "#e2e8f0";
  const accentStroke = "#0284c7";
  const lwPx = (lwMm: number, min = 0.9) => Math.max(min, lwMm * pxPerMm * 1.15);

  const renderGridTable = (
    key: string,
    grid: TableGridGeometry,
    isSel: boolean,
    onPointerDown: (e: React.PointerEvent) => void,
    delta: Point2DMm = { x: 0, y: 0 }
  ) => {
    const x0 = grid.x0 + delta.x;
    const yBottom = grid.yBottom + delta.y;
    const yTop = yBottom + grid.height;
    return (
      <g
        key={key}
        pointerEvents={canSelectSvg ? "auto" : "none"}
        style={{ cursor: canSelectSvg ? "move" : "default" }}
        onPointerDown={onPointerDown}
      >
        <rect
          x={toSx(x0)}
          y={toSy(yTop)}
          width={grid.width * pxPerMm}
          height={grid.height * pxPerMm}
          fill="#ffffff"
          stroke={isSel ? accentStroke : "#0f172a"}
          strokeWidth={isSel ? 2 : 1.2}
        />
        {Array.from({ length: grid.rows.length + 2 }, (_, ri) => {
          const y = yTop - ri * grid.rowHeight;
          return (
            <line
              key={`r-${ri}`}
              x1={toSx(x0)}
              y1={toSy(y)}
              x2={toSx(x0 + grid.width)}
              y2={toSy(y)}
              stroke="#334155"
              strokeWidth={ri === 1 ? 1.1 : 0.7}
            />
          );
        })}
        {grid.headers.map((h, ci) => {
          const cx = x0 + grid.colWidths.slice(0, ci).reduce((a, b) => a + b, 0);
          return (
            <g key={`h-${ci}`}>
              {ci > 0 && (
                <line
                  x1={toSx(cx)}
                  y1={toSy(yTop)}
                  x2={toSx(cx)}
                  y2={toSy(yBottom)}
                  stroke="#334155"
                  strokeWidth={0.7}
                />
              )}
              <text
                x={toSx(cx + 1.4)}
                y={toSy(yTop - grid.rowHeight * 0.65)}
                fill="#0f172a"
                fontSize={Math.max(5, 2.35 * pxPerMm)}
                fontWeight={700}
                fontFamily="Inter, -apple-system, BlinkMacSystemFont, sans-serif"
              >
                {h}
              </text>
            </g>
          );
        })}
        {grid.rows.map((cells, ri) => {
          const y = yTop - (ri + 1.65) * grid.rowHeight;
          return (
            <g key={`row-${ri}`}>
              {cells.map((val, ci) => {
                const cx = x0 + grid.colWidths.slice(0, ci).reduce((a, b) => a + b, 0);
                return (
                  <text
                    key={`c-${ci}`}
                    x={toSx(cx + 1.4)}
                    y={toSy(y)}
                    fill="#0f172a"
                    fontSize={Math.max(4.5, 2.15 * pxPerMm)}
                    fontFamily="Inter, -apple-system, BlinkMacSystemFont, sans-serif"
                  >
                    {val.slice(0, 28)}
                  </text>
                );
              })}
            </g>
          );
        })}
      </g>
    );
  };

  const renderSymbolPrimsModel = (
    key: string,
    prims: SymbolPrimitives,
    color: string,
    isSel: boolean,
    mx: (x: number) => number,
    my: (y: number) => number,
    mPx: number,
    mPts: (pts: readonly Point2DMm[]) => string,
    onPointerDown: (e: React.PointerEvent) => void,
    dashed?: boolean
  ) => (
    <g
      key={key}
      pointerEvents={canSelectSvg ? "auto" : "none"}
      onPointerDown={onPointerDown}
      style={{ cursor: canSelectSvg ? "move" : "default" }}
    >
      {prims.lines.map((l, i) => (
        <line
          key={`l-${i}`}
          x1={mx(l.p0.x)}
          y1={my(l.p0.y)}
          x2={mx(l.p1.x)}
          y2={my(l.p1.y)}
          stroke={color}
          strokeWidth={isSel ? 2.1 : 1.3}
          strokeDasharray={dashed ? "10,3,2,3" : undefined}
        />
      ))}
      {prims.circles.map((c, i) => (
        <circle
          key={`c-${i}`}
          cx={mx(c.center.x)}
          cy={my(c.center.y)}
          r={Math.max(2, c.radiusMm * mPx)}
          fill={c.filled ? color : "none"}
          stroke={color}
          strokeWidth={isSel ? 2.1 : 1.3}
        />
      ))}
      {prims.polygons.map((pg, i) => (
        <polygon
          key={`p-${i}`}
          points={mPts(pg.points)}
          fill={pg.filled ? color : "none"}
          stroke={color}
          strokeWidth={1.1}
        />
      ))}
      {prims.texts.map((t, i) => (
        <text
          key={`t-${i}`}
          x={mx(t.x)}
          y={my(t.y)}
          fill={color}
          fontSize={Math.max(8, Math.min(18, t.heightMm * mPx))}
          fontWeight={t.bold ? 700 : 500}
          textAnchor={t.align === "center" ? "middle" : t.align === "right" ? "end" : "start"}
          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        >
          {t.text}
        </text>
      ))}
    </g>
  );

  const renderViewContent = (view: DrawingView | undefined) => {
    const vid = view?.id;
    const isPrimary = !view || view.id === activeView?.id;
    const { mx, my, mPx, mPts, scale } = getCoordHelpers(vid);
    const meta = vid !== undefined ? viewMeta.get(vid) : undefined;
    const bbox = meta?.bbox ?? (isPrimary ? modelBbox2d : undefined);

    const belongsHere = (entityViewId?: number) =>
      entityViewId === undefined ? isPrimary : entityViewId === vid;

    const cutLoopHatches =
      view?.cutLoops && view.cutLoops.length > 0
        ? view.cutLoops.map((loop) => {
            const pat =
              view.zCut.cutFillHatchPattern === "CROSS" ? "ANSI32" : view.zCut.cutFillHatchPattern;
            const boundary = loop.points.map(([x, y]) => ({ x, y }));
            return {
              rgba: view.zCut.cutFillRgba || loop.rgba,
              boundary,
              isSolid: pat === "SOLID",
              lines: pat === "SOLID" ? [] : generateHatchLines(boundary, pat, 2.0, 45),
            };
          })
        : [];

    const symHeight = isSheet ? 7 / Math.max(scale, 1e-5) : 260;

    return (
      <>
        {/* Section Cut-Fill Loops */}
        {cutLoopHatches.map((cl, i) => (
          <g key={`cut-${vid}-${i}`} pointerEvents="none">
            <polygon
              points={mPts(cl.boundary)}
              fill={cl.isSolid ? rgbaToCss(cl.rgba, 0.35) : rgbaToCss(cl.rgba, 0.12)}
              stroke={rgbaToCss(cl.rgba, 0.85)}
              strokeWidth={1.6}
            />
            {cl.lines.map((seg, li) => (
              <line
                key={`cl-${li}`}
                x1={mx(seg.p0.x)}
                y1={my(seg.p0.y)}
                x2={mx(seg.p1.x)}
                y2={my(seg.p1.y)}
                stroke={rgbaToCss(cl.rgba, 0.65)}
                strokeWidth={1}
              />
            ))}
          </g>
        ))}

        {/* User 2D Hatch Regions */}
        {doc.hatches
          .filter((h) => belongsHere(h.viewId))
          .map((h) => {
            const layer = doc.layers[h.layerId];
            if (layer && (!layer.visible || layer.frozen)) return null;
            const isSel = selection?.kind === "hatch" && selection.id === h.id;
            const col = isSel ? accentStroke : rgbaToCss(layer?.colorOverrideRgba ?? h.rgba, 0.8);
            const lines = generateHatchLines(h.boundary, h.pattern, h.scale, h.angleDeg);
            return (
              <g
                key={h.id}
                pointerEvents={canSelectSvg ? "auto" : "none"}
                onClick={(e) => {
                  if (!canSelectSvg) return;
                  e.stopPropagation();
                  setSelection({ kind: "hatch", id: h.id });
                }}
              >
                <polygon
                  points={mPts(h.boundary)}
                  fill={h.pattern === "SOLID" ? rgbaToCss(h.rgba, 0.35) : "rgba(148,163,184,0.06)"}
                  stroke={col}
                  strokeWidth={isSel ? 2 : 1}
                />
                {lines.map((seg, li) => (
                  <line
                    key={li}
                    x1={mx(seg.p0.x)}
                    y1={my(seg.p0.y)}
                    x2={mx(seg.p1.x)}
                    y2={my(seg.p1.y)}
                    stroke={col}
                    strokeWidth={0.9}
                  />
                ))}
              </g>
            );
          })}

        {/* 2D Sketch Entities */}
        {doc.sketchEntities
          .filter((sk) => belongsHere(sk.viewId))
          .map((sk) => {
            const layer = doc.layers[sk.layerId];
            if (layer && (!layer.visible || layer.frozen)) return null;
            const isSel = selection?.kind === "sketch" && selection.id === sk.id;
            const stroke = isSel
              ? accentStroke
              : layer?.colorOverrideRgba
              ? rgbaToCss(layer.colorOverrideRgba)
              : strokeDefault;
            const sw = Math.max(1.2, (layer?.lineweightMm ?? 0.25) * 4) + (isSel ? 1.2 : 0);
            const dash = linetypeDash(layer?.linetype ?? "Continuous");
            const onClick = (e: React.MouseEvent) => {
              if (!canSelectSvg) return;
              e.stopPropagation();
              setSelection({ kind: "sketch", id: sk.id });
            };
            if (sk.kind === "line") {
              return (
                <line
                  key={sk.id}
                  x1={mx(sk.p0.x)}
                  y1={my(sk.p0.y)}
                  x2={mx(sk.p1.x)}
                  y2={my(sk.p1.y)}
                  stroke={stroke}
                  strokeWidth={sw}
                  strokeDasharray={dash}
                  pointerEvents={canSelectSvg ? "stroke" : "none"}
                  onClick={onClick}
                />
              );
            }
            if (sk.kind === "rectangle") {
              const rx = Math.min(sk.p0.x, sk.p1.x);
              const ryMax = Math.max(sk.p0.y, sk.p1.y);
              return (
                <rect
                  key={sk.id}
                  x={mx(rx)}
                  y={my(ryMax)}
                  width={Math.abs(sk.p1.x - sk.p0.x) * mPx}
                  height={Math.abs(sk.p1.y - sk.p0.y) * mPx}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={sw}
                  strokeDasharray={dash}
                  pointerEvents={canSelectSvg ? "stroke" : "none"}
                  onClick={onClick}
                />
              );
            }
            if (sk.kind === "polyline") {
              const Tag = sk.closed ? "polygon" : "polyline";
              return (
                <Tag
                  key={sk.id}
                  points={mPts(sk.points)}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={sw}
                  strokeDasharray={dash}
                  pointerEvents={canSelectSvg ? "stroke" : "none"}
                  onClick={onClick}
                />
              );
            }
            if (sk.kind === "circle") {
              return (
                <circle
                  key={sk.id}
                  cx={mx(sk.center.x)}
                  cy={my(sk.center.y)}
                  r={Math.max(1, sk.radiusMm * mPx)}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={sw}
                  strokeDasharray={dash}
                  pointerEvents={canSelectSvg ? "stroke" : "none"}
                  onClick={onClick}
                />
              );
            }
            if (sk.kind === "arc") {
              const sx = mx(sk.center.x + sk.radiusMm * Math.cos(sk.startAngleRad));
              const sy = my(sk.center.y + sk.radiusMm * Math.sin(sk.startAngleRad));
              const ex = mx(sk.center.x + sk.radiusMm * Math.cos(sk.endAngleRad));
              const ey = my(sk.center.y + sk.radiusMm * Math.sin(sk.endAngleRad));
              const rPx = Math.max(1, sk.radiusMm * mPx);
              const sweep = sk.endAngleRad - sk.startAngleRad;
              const largeArc = Math.abs(sweep) > Math.PI ? 1 : 0;
              return (
                <path
                  key={sk.id}
                  d={`M ${sx} ${sy} A ${rPx} ${rPx} 0 ${largeArc} ${sweep >= 0 ? 0 : 1} ${ex} ${ey}`}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={sw}
                  strokeDasharray={dash}
                  pointerEvents={canSelectSvg ? "stroke" : "none"}
                  onClick={onClick}
                />
              );
            }
            if (sk.kind === "spline" && sk.controlPoints.length >= 2) {
              return (
                <path
                  key={sk.id}
                  d={buildSplineSvgPath(sk.controlPoints, mx, my)}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={sw}
                  strokeDasharray={dash}
                  pointerEvents={canSelectSvg ? "stroke" : "none"}
                  onClick={onClick}
                />
              );
            }
            return null;
          })}

        {/* Center Marks & Centerlines */}
        {(doc.centerMarks ?? [])
          .filter((cm) => belongsHere(cm.viewId))
          .map((cm) => {
            const d = getModelDragDelta("center_mark", cm.id, scale);
            const moved = { ...cm, centerMm: { x: cm.centerMm.x + d.x, y: cm.centerMm.y + d.y } };
            const isSel = selection?.kind === "center_mark" && selection.id === cm.id;
            return renderSymbolPrimsModel(
              cm.id,
              buildCenterMarkPrimitives(moved),
              isSel ? accentStroke : "#64748b",
              isSel,
              mx,
              my,
              mPx,
              mPts,
              (e) => {
                setSelection({ kind: "center_mark", id: cm.id });
                startDrag(e, { kind: "center_mark", id: cm.id, viewId: cm.viewId, basePos: cm.centerMm });
              }
            );
          })}
        {(doc.centerlines ?? [])
          .filter((cl) => belongsHere(cl.viewId))
          .map((cl) => {
            const isSel = selection?.kind === "centerline" && selection.id === cl.id;
            return renderSymbolPrimsModel(
              cl.id,
              buildCenterlinePrimitives(cl),
              isSel ? accentStroke : "#64748b",
              isSel,
              mx,
              my,
              mPx,
              mPts,
              (e) => {
                e.stopPropagation();
                setSelection({ kind: "centerline", id: cl.id });
              },
              true
            );
          })}

        {/* Dimensions (formatted in active displayUnits, text drag supported) */}
        {doc.dimensions
          .filter((dim) => belongsHere(dim.viewId))
          .map((dim) => {
            const layer = doc.layers[dim.layerId];
            if (layer && (!layer.visible || layer.frozen)) return null;
            const d = getModelDragDelta("dimension", dim.id, scale);
            const effectiveDim =
              Math.abs(d.x) > 0 || Math.abs(d.y) > 0
                ? {
                    ...dim,
                    textPositionMm: {
                      x: dim.textPositionMm.x + d.x,
                      y: dim.textPositionMm.y + d.y,
                    },
                  }
                : dim;
            const prim = buildDimensionGeometry(effectiveDim, view);
            const label = formatDimensionLabel(effectiveDim, displayUnits);
            const isSel = selection?.kind === "dimension" && selection.id === dim.id;
            const color = isSel ? accentStroke : isSheet ? "#0369a1" : "#38bdf8";
            return (
              <g
                key={dim.id}
                pointerEvents={canSelectSvg ? "auto" : "none"}
                style={{ cursor: canSelectSvg ? "move" : "default" }}
                onPointerDown={(e) => {
                  setSelection({ kind: "dimension", id: dim.id });
                  startDrag(e, {
                    kind: "dimension",
                    id: dim.id,
                    viewId: dim.viewId,
                    basePos: dim.textPositionMm,
                  });
                }}
              >
                {prim.lines.map((l, i) => (
                  <line
                    key={`dl-${i}`}
                    x1={mx(l.p0.x)}
                    y1={my(l.p0.y)}
                    x2={mx(l.p1.x)}
                    y2={my(l.p1.y)}
                    stroke={color}
                    strokeWidth={isSel ? 1.8 : 1.1}
                    strokeDasharray={l.dashed ? "5,3" : undefined}
                  />
                ))}
                {prim.arcs.map((a, i) => {
                  const rPx = Math.max(1, a.radiusMm * mPx);
                  const sRad = (a.startDeg * Math.PI) / 180;
                  const eRad = (a.endDeg * Math.PI) / 180;
                  const sx = mx(a.center.x + a.radiusMm * Math.cos(sRad));
                  const sy = my(a.center.y + a.radiusMm * Math.sin(sRad));
                  const ex = mx(a.center.x + a.radiusMm * Math.cos(eRad));
                  const ey = my(a.center.y + a.radiusMm * Math.sin(eRad));
                  const delta = a.endDeg - a.startDeg;
                  return (
                    <path
                      key={`da-${i}`}
                      d={`M ${sx} ${sy} A ${rPx} ${rPx} 0 ${Math.abs(delta) > 180 ? 1 : 0} ${delta >= 0 ? 0 : 1} ${ex} ${ey}`}
                      fill="none"
                      stroke={color}
                      strokeWidth={isSel ? 1.8 : 1.1}
                    />
                  );
                })}
                {prim.polygons.map((pg, i) => (
                  <polygon key={`dp-${i}`} points={mPts(pg)} fill={color} stroke="none" />
                ))}
                <text
                  x={mx(prim.text.x)}
                  y={my(prim.text.y)}
                  fill={color}
                  fontSize={Math.max(9, Math.min(18, prim.text.heightMm * mPx))}
                  textAnchor={
                    prim.text.align === "center"
                      ? "middle"
                      : prim.text.align === "right"
                      ? "end"
                      : "start"
                  }
                  fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  transform={
                    Math.abs(prim.text.rotationDeg) > 0.1
                      ? `rotate(${-prim.text.rotationDeg} ${mx(prim.text.x)} ${my(prim.text.y)})`
                      : undefined
                  }
                >
                  {label}
                </text>
              </g>
            );
          })}

        {/* Balloons (draggable with magnetic snap preview) */}
        {doc.balloons
          .filter((b) => belongsHere(b.viewId))
          .map((b) => {
            const d = getModelDragDelta("balloon", b.id, scale);
            const rawCx = b.bubbleCenterMm.x + d.x;
            const rawCy = b.bubbleCenterMm.y + d.y;
            let cxMm = rawCx;
            let cyMm = rawCy;
            if (Math.abs(d.x) > 0 || Math.abs(d.y) > 0) {
              const others = doc.balloons.filter((o) => o.id !== b.id && o.viewId === b.viewId);
              const snapped = snapBalloonToMagneticLine({ x: rawCx, y: rawCy }, others, 8 / Math.max(scale, 1e-5));
              cxMm = snapped.pointMm.x;
              cyMm = snapped.pointMm.y;
            }
            const isSel = selection?.kind === "balloon" && selection.id === b.id;
            const color = isSel ? accentStroke : isSheet ? "#0f172a" : "#facc15";
            const bx = mx(cxMm);
            const by = my(cyMm);
            const r = 11;
            return (
              <g
                key={b.id}
                pointerEvents={canSelectSvg ? "auto" : "none"}
                style={{ cursor: canSelectSvg ? "move" : "default" }}
                onPointerDown={(e) => {
                  setSelection({ kind: "balloon", id: b.id });
                  startDrag(e, {
                    kind: "balloon",
                    id: b.id,
                    viewId: b.viewId,
                    basePos: b.bubbleCenterMm,
                  });
                }}
              >
                <line
                  x1={mx(b.leaderTargetMm.x)}
                  y1={my(b.leaderTargetMm.y)}
                  x2={bx}
                  y2={by}
                  stroke={color}
                  strokeWidth={1.3}
                />
                <circle cx={mx(b.leaderTargetMm.x)} cy={my(b.leaderTargetMm.y)} r={3} fill={color} />
                {b.shape === "triangle" ? (
                  <polygon
                    points={`${bx},${by - r * 1.2} ${bx - r * 1.1},${by + r * 0.85} ${bx + r * 1.1},${by + r * 0.85}`}
                    fill={isSheet ? "#ffffff" : "#0f172a"}
                    stroke={color}
                    strokeWidth={1.6}
                  />
                ) : b.shape === "hexagon" ? (
                  <polygon
                    points={Array.from({ length: 6 }, (_, i) => {
                      const a = (Math.PI / 3) * i;
                      return `${bx + r * 1.1 * Math.cos(a)},${by + r * 1.1 * Math.sin(a)}`;
                    }).join(" ")}
                    fill={isSheet ? "#ffffff" : "#0f172a"}
                    stroke={color}
                    strokeWidth={1.6}
                  />
                ) : (
                  <circle
                    cx={bx}
                    cy={by}
                    r={r}
                    fill={isSheet ? "#ffffff" : "#0f172a"}
                    stroke={color}
                    strokeWidth={1.6}
                  />
                )}
                {b.shape === "split_circle" && (
                  <line x1={bx - r} y1={by} x2={bx + r} y2={by} stroke={color} strokeWidth={1.1} />
                )}
                <text
                  x={bx}
                  y={b.shape === "split_circle" ? by - 4 : by}
                  fill={color}
                  fontSize={9.5}
                  fontWeight={700}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                >
                  {b.customLabel ?? b.itemNumber}
                </text>
                {b.shape === "split_circle" && (
                  <text
                    x={bx}
                    y={by + 5}
                    fill={color}
                    fontSize={8}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  >
                    {b.quantity ?? 1}
                  </text>
                )}
              </g>
            );
          })}

        {/* Derived View Callouts on Parent View */}
        {vid !== undefined &&
          doc.views
            .filter((v) => v.parentViewId === vid)
            .map((cv) => {
              if (cv.cuttingPlanePolyline && cv.cuttingPlanePolyline.length >= 2) {
                const g = buildSectionCalloutGeometry(
                  cv.cuttingPlanePolyline,
                  cv.label ?? "A",
                  cv.sectionFlip
                );
                return (
                  <g key={`sec-call-${cv.id}`} pointerEvents="none">
                    {g.lines.map((l, i) => (
                      <line
                        key={i}
                        x1={mx(l.p0.x)}
                        y1={my(l.p0.y)}
                        x2={mx(l.p1.x)}
                        y2={my(l.p1.y)}
                        stroke="#f97316"
                        strokeWidth={l.thick ? 3 : 1.4}
                        strokeDasharray={l.dashed ? "10,5,3,5" : undefined}
                      />
                    ))}
                    {g.arrows.map((pg, i) => (
                      <polygon key={i} points={mPts(pg)} fill="#f97316" />
                    ))}
                    {g.labels.map((lb, i) => (
                      <text
                        key={i}
                        x={mx(lb.x)}
                        y={my(lb.y)}
                        fill="#f97316"
                        fontSize={12}
                        fontWeight={700}
                        textAnchor="middle"
                      >
                        {lb.text}
                      </text>
                    ))}
                  </g>
                );
              }
              if (cv.kind === "detail" && cv.detailCenterMm && cv.detailRadiusMm) {
                const d = buildDetailCalloutGeometry(
                  cv.detailCenterMm,
                  cv.detailRadiusMm,
                  cv.label ?? "B"
                );
                return (
                  <g key={`det-call-${cv.id}`} pointerEvents="none">
                    <circle
                      cx={mx(d.center.x)}
                      cy={my(d.center.y)}
                      r={Math.max(4, d.radiusMm * mPx)}
                      fill="none"
                      stroke="#a855f7"
                      strokeWidth={1.6}
                      strokeDasharray="6,4"
                    />
                    <line
                      x1={mx(d.leaderLine.p0.x)}
                      y1={my(d.leaderLine.p0.y)}
                      x2={mx(d.leaderLine.p1.x)}
                      y2={my(d.leaderLine.p1.y)}
                      stroke="#a855f7"
                      strokeWidth={1.3}
                    />
                    <text
                      x={mx(d.label.x)}
                      y={my(d.label.y)}
                      fill="#a855f7"
                      fontSize={11}
                      fontWeight={700}
                    >
                      {d.label.text}
                    </text>
                  </g>
                );
              }
              return null;
            })}

        {/* Break View zigzag lines */}
        {view?.breakAxis && view.breakIntervals && view.breakIntervals.length > 0 && bbox && (
          <g pointerEvents="none">
            {buildBreakLinesGeometry(
              bbox,
              view.breakAxis,
              view.breakIntervals,
              view.breakGapMm ?? 5
            ).polylines.map((pl, i) => (
              <polyline
                key={`brk-${vid}-${i}`}
                points={mPts(pl)}
                fill="none"
                stroke="#eab308"
                strokeWidth={1.6}
              />
            ))}
          </g>
        )}

        {/* GD&T, Datum Tags, Surface Finish & Weld Symbols */}
        {(doc.gdtFrames ?? [])
          .filter((f) => belongsHere(f.viewId))
          .map((frame) => {
            const d = getModelDragDelta("gdt", frame.id, scale);
            const moved = {
              ...frame,
              positionMm: { x: frame.positionMm.x + d.x, y: frame.positionMm.y + d.y },
            };
            const isSel = selection?.kind === "gdt" && selection.id === frame.id;
            return renderSymbolPrimsModel(
              `gdt-${frame.id}`,
              buildGdtFramePrimitives(moved, symHeight),
              isSel ? accentStroke : strokeDefault,
              isSel,
              mx,
              my,
              mPx,
              mPts,
              (e) => {
                setSelection({ kind: "gdt", id: frame.id });
                startDrag(e, { kind: "gdt", id: frame.id, viewId: frame.viewId, basePos: frame.positionMm });
              }
            );
          })}
        {(doc.datumTags ?? [])
          .filter((t) => belongsHere(t.viewId))
          .map((tag) => {
            const d = getModelDragDelta("datum", tag.id, scale);
            const moved = {
              ...tag,
              positionMm: { x: tag.positionMm.x + d.x, y: tag.positionMm.y + d.y },
            };
            const isSel = selection?.kind === "datum" && selection.id === tag.id;
            return renderSymbolPrimsModel(
              `dat-${tag.id}`,
              buildDatumTagPrimitives(moved, symHeight),
              isSel ? accentStroke : strokeDefault,
              isSel,
              mx,
              my,
              mPx,
              mPts,
              (e) => {
                setSelection({ kind: "datum", id: tag.id });
                startDrag(e, { kind: "datum", id: tag.id, viewId: tag.viewId, basePos: tag.positionMm });
              }
            );
          })}
        {(doc.surfaceFinishes ?? [])
          .filter((sf) => belongsHere(sf.viewId))
          .map((sf) => {
            const d = getModelDragDelta("surface_finish", sf.id, scale);
            const moved = {
              ...sf,
              positionMm: { x: sf.positionMm.x + d.x, y: sf.positionMm.y + d.y },
            };
            const isSel = selection?.kind === "surface_finish" && selection.id === sf.id;
            return renderSymbolPrimsModel(
              `sf-${sf.id}`,
              buildSurfaceFinishPrimitives(moved, symHeight),
              isSel ? accentStroke : strokeDefault,
              isSel,
              mx,
              my,
              mPx,
              mPts,
              (e) => {
                setSelection({ kind: "surface_finish", id: sf.id });
                startDrag(e, {
                  kind: "surface_finish",
                  id: sf.id,
                  viewId: sf.viewId,
                  basePos: sf.positionMm,
                });
              }
            );
          })}
        {(doc.weldSymbols ?? [])
          .filter((ws) => belongsHere(ws.viewId))
          .map((ws) => {
            const d = getModelDragDelta("weld", ws.id, scale);
            const moved = {
              ...ws,
              positionMm: { x: ws.positionMm.x + d.x, y: ws.positionMm.y + d.y },
            };
            const isSel = selection?.kind === "weld" && selection.id === ws.id;
            return renderSymbolPrimsModel(
              `ws-${ws.id}`,
              buildWeldSymbolPrimitives(moved, isSheet ? 8 / Math.max(scale, 1e-5) : 300),
              isSel ? accentStroke : strokeDefault,
              isSel,
              mx,
              my,
              mPx,
              mPts,
              (e) => {
                setSelection({ kind: "weld", id: ws.id });
                startDrag(e, { kind: "weld", id: ws.id, viewId: ws.viewId, basePos: ws.positionMm });
              }
            );
          })}

        {/* Active Tool Live Preview Annotations */}
        {isPrimary &&
          previewAnnotations.map((pa, i) => {
            const stroke = rgbaToCss(pa.rgba);
            if (pa.kind === "circle") {
              return (
                <circle
                  key={`pa-${i}`}
                  cx={mx(pa.center.x)}
                  cy={my(pa.center.y)}
                  r={Math.max(1, pa.radiusMm * mPx)}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={1.5}
                  strokeDasharray={pa.dashed ? "6,4" : undefined}
                  pointerEvents="none"
                />
              );
            }
            if (pa.kind === "polyline") {
              const Tag = pa.closed ? "polygon" : "polyline";
              return (
                <Tag
                  key={`pa-${i}`}
                  points={mPts(pa.points)}
                  fill={pa.fillRgba ? rgbaToCss(pa.fillRgba) : "none"}
                  stroke={stroke}
                  strokeWidth={1.5}
                  strokeDasharray={pa.dashed ? "6,4" : undefined}
                  pointerEvents="none"
                />
              );
            }
            if (pa.kind === "text") {
              return (
                <text
                  key={`pa-${i}`}
                  x={mx(pa.positionMm.x)}
                  y={my(pa.positionMm.y)}
                  fill={stroke}
                  fontSize={12}
                  pointerEvents="none"
                >
                  {pa.text}
                </text>
              );
            }
            if (pa.kind === "arc") {
              const rPx = Math.max(1, pa.radiusMm * mPx);
              const sx = mx(pa.center.x + pa.radiusMm * Math.cos(pa.startAngleRad));
              const sy = my(pa.center.y + pa.radiusMm * Math.sin(pa.startAngleRad));
              const ex = mx(pa.center.x + pa.radiusMm * Math.cos(pa.endAngleRad));
              const ey = my(pa.center.y + pa.radiusMm * Math.sin(pa.endAngleRad));
              const sweep = pa.endAngleRad - pa.startAngleRad;
              const largeArc = Math.abs(sweep) > Math.PI ? 1 : 0;
              return (
                <path
                  key={`pa-${i}`}
                  d={`M ${sx} ${sy} A ${rPx} ${rPx} 0 ${largeArc} ${sweep >= 0 ? 0 : 1} ${ex} ${ey}`}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={1.5}
                  strokeDasharray={pa.dashed ? "6,4" : undefined}
                  pointerEvents="none"
                />
              );
            }
            return null;
          })}
      </>
    );
  };

  return (
    <svg
      className="vector-overlay-svg"
      width={widthPx}
      height={heightPx}
      viewBox={`0 0 ${widthPx} ${heightPx}`}
    >
      {isSheet && (
        <defs>
          {sheetViews.map((sv) => {
            const vr = previewRects.get(sv.id) ?? sheetLayout?.viewportRect;
            if (!vr) return null;
            return (
              <clipPath key={`clip-${sv.id}`} id={`vp-clip-${sv.id}`}>
                <rect
                  x={toSx(vr.x)}
                  y={toSy(vr.y + vr.height)}
                  width={Math.max(0, vr.width * pxPerMm)}
                  height={Math.max(0, vr.height * pxPerMm)}
                />
              </clipPath>
            );
          })}
        </defs>
      )}

      {/* Sheet Paper Border, Zone Grid, Center/Crop Marks & Parametric Title Block */}
      {isSheet && sheetLayout && (
        <g className="sheet-frame-group" pointerEvents="none">
          <rect
            x={toSx(sheetLayout.outerRect.x)}
            y={toSy(sheetLayout.outerRect.y + sheetLayout.outerRect.height)}
            width={sheetLayout.outerRect.width * pxPerMm}
            height={sheetLayout.outerRect.height * pxPerMm}
            fill="none"
            stroke="#1e293b"
            strokeWidth={1.6}
          />
          <rect
            x={toSx(sheetLayout.borderRect.x)}
            y={toSy(sheetLayout.borderRect.y + sheetLayout.borderRect.height)}
            width={sheetLayout.borderRect.width * pxPerMm}
            height={sheetLayout.borderRect.height * pxPerMm}
            fill="none"
            stroke="#0f172a"
            strokeWidth={lwPx(sheetLayout.outerBorderLineweightMm, 1.8)}
          />
          {sheetLayout.cropMarkLines.map((cl, i) => (
            <line
              key={`crop-${i}`}
              x1={toSx(cl.p0.x)}
              y1={toSy(cl.p0.y)}
              x2={toSx(cl.p1.x)}
              y2={toSy(cl.p1.y)}
              stroke="#0f172a"
              strokeWidth={lwPx(cl.lineweightMm, 1.2)}
            />
          ))}
          {sheetLayout.centerMarkLines.map((cm, i) => (
            <line
              key={`cm-${i}`}
              x1={toSx(cm.p0.x)}
              y1={toSy(cm.p0.y)}
              x2={toSx(cm.p1.x)}
              y2={toSy(cm.p1.y)}
              stroke="#0f172a"
              strokeWidth={lwPx(cm.lineweightMm, 1.4)}
            />
          ))}
          {sheetLayout.zoneLines.map((zl, i) => (
            <line
              key={`zl-${i}`}
              x1={toSx(zl.p0.x)}
              y1={toSy(zl.p0.y)}
              x2={toSx(zl.p1.x)}
              y2={toSy(zl.p1.y)}
              stroke="#0f172a"
              strokeWidth={1}
            />
          ))}
          {sheetLayout.zoneLabels.map((zt, i) => (
            <text
              key={`zt-${i}`}
              x={toSx(zt.x)}
              y={toSy(zt.y)}
              fill="#334155"
              fontSize={Math.max(7.5, zt.heightMm * pxPerMm)}
              textAnchor="middle"
              dominantBaseline="central"
              fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
            >
              {zt.text}
            </text>
          ))}

          {/* Custom Title Block container + double-click to edit */}
          <g
            pointerEvents={canSelectSvg ? "auto" : "none"}
            style={{ cursor: canSelectSvg ? "pointer" : "default" }}
            onDoubleClick={(e) => {
              e.stopPropagation();
              onDoubleClickTitleBlock?.();
            }}
          >
            <rect
              x={toSx(sheetLayout.titleBlockRect.x)}
              y={toSy(sheetLayout.titleBlockRect.y + sheetLayout.titleBlockRect.height)}
              width={sheetLayout.titleBlockRect.width * pxPerMm}
              height={sheetLayout.titleBlockRect.height * pxPerMm}
              fill="#ffffff"
              stroke="#0f172a"
              strokeWidth={1.6}
            />
            {sheetLayout.titleBlockRects.map((tr, i) => (
              <rect
                key={`tr-${i}`}
                x={toSx(tr.x)}
                y={toSy(tr.y + tr.height)}
                width={tr.width * pxPerMm}
                height={tr.height * pxPerMm}
                fill={tr.fillRgba ? rgbaToCss(tr.fillRgba) : "none"}
                stroke={tr.strokeRgba ? rgbaToCss(tr.strokeRgba) : "#0f172a"}
                strokeWidth={lwPx(tr.lineweightMm, 1.0)}
              />
            ))}
            {sheetLayout.titleBlockLines.map((tl, i) => (
              <line
                key={`tl-${i}`}
                x1={toSx(tl.p0.x)}
                y1={toSy(tl.p0.y)}
                x2={toSx(tl.p1.x)}
                y2={toSy(tl.p1.y)}
                stroke={tl.rgba ? rgbaToCss(tl.rgba) : "#0f172a"}
                strokeWidth={lwPx(tl.lineweightMm, 0.9)}
                strokeDasharray={tl.dashed ? "5,3" : undefined}
              />
            ))}
            {sheetLayout.titleBlockLogo && (() => {
              const { box, viewBox, paths } = sheetLayout.titleBlockLogo;
              const [vbX, vbY, vbW, vbH] = viewBox;
              return (
                <svg
                  x={toSx(box.x)}
                  y={toSy(box.y + box.height)}
                  width={Math.max(1, box.width * pxPerMm)}
                  height={Math.max(1, box.height * pxPerMm)}
                  viewBox={`${vbX} ${vbY} ${vbW} ${vbH}`}
                  preserveAspectRatio="xMidYMid meet"
                >
                  {paths.map((d, pi) => (
                    <path
                      key={`logo-${pi}`}
                      d={d}
                      fill="#0f172a"
                      fillOpacity={0.9}
                      stroke="#0f172a"
                      strokeWidth={0.5}
                    />
                  ))}
                </svg>
              );
            })()}
            {sheetLayout.titleBlockTexts.map((tt, i) => {
              const anchor =
                tt.align === "center" ? "middle" : tt.align === "right" ? "end" : "start";
              const fs = Math.max(1.2, tt.heightMm * pxPerMm);
              const labelFs = Math.max(0.8, 1.5 * pxPerMm);
              return (
                <g key={`tt-${i}`}>
                  {tt.label && (
                    <text
                      x={toSx(tt.x)}
                      y={toSy(tt.y + tt.heightMm + 0.9)}
                      fill="#64748b"
                      fontSize={labelFs}
                      textAnchor={anchor}
                      fontWeight={600}
                      fontFamily="Inter, -apple-system, BlinkMacSystemFont, sans-serif"
                    >
                      {tt.label}
                    </text>
                  )}
                  <text
                    x={toSx(tt.x)}
                    y={toSy(tt.y)}
                    fill={tt.rgba ? rgbaToCss(tt.rgba) : "#0f172a"}
                    fontSize={fs}
                    textAnchor={anchor}
                    fontFamily="Inter, -apple-system, BlinkMacSystemFont, sans-serif"
                    fontWeight={tt.bold ? 700 : 400}
                  >
                    {tt.text}
                  </text>
                </g>
              );
            })}
          </g>
        </g>
      )}

      {/* Per-View Clipped Model-Space Content */}
      {isSheet ? (
        sheetViews.map((sv) => (
          <g key={`vp-content-${sv.id}`} clipPath={`url(#vp-clip-${sv.id})`}>
            {renderViewContent(sv)}
          </g>
        ))
      ) : (
        <g>{renderViewContent(activeView)}</g>
      )}

      {/* Dashed Alignment Guide Line While Dragging a Locked Child View */}
      {isSheet && activeAlignGuide && (
        <line
          x1={toSx(activeAlignGuide.p0.x)}
          y1={toSy(activeAlignGuide.p0.y)}
          x2={toSx(activeAlignGuide.p1.x)}
          y2={toSy(activeAlignGuide.p1.y)}
          stroke="#0284c7"
          strokeWidth={1.5}
          strokeDasharray="6,4"
          pointerEvents="none"
        />
      )}

      {/* Sheet-Mode Interactive View Frames, Drag Bars, Alignment Lock Pills & Resize Handles */}
      {isSheet &&
        sheetLayout &&
        sheetViews.map((sv) => {
          const vr = previewRects.get(sv.id) ?? sheetLayout.viewportRect;
          const isAct = sv.id === activeView?.id;
          const isSel = selection?.kind === "view" && selection.id === sv.id;
          const showBorder = sv.showBorder !== false || isAct || isSel;
          const showLabel = sv.showLabel !== false;
          const styleShort = getStyleShortLabel(sv.displayStyle);
          const sx = toSx(vr.x);
          const syTop = toSy(vr.y + vr.height);
          const wPx = vr.width * pxPerMm;
          const hPx = vr.height * pxPerMm;
          const isDraggingThis = dragState?.target.kind === "view" && dragState.target.viewId === sv.id;

          const startViewDrag = (e: React.PointerEvent) => {
            if (!canSelectSvg || e.button !== 0) return;
            setActiveView(sv.id);
            setSelection({ kind: "view", id: sv.id });
            startDrag(e, { kind: "view", viewId: sv.id, baseRect: vr });
          };

          const handles: Array<{ key: "nw" | "ne" | "sw" | "se"; cx: number; cy: number; cursor: string }> = [
            { key: "nw", cx: sx, cy: syTop, cursor: "nwse-resize" },
            { key: "ne", cx: sx + wPx, cy: syTop, cursor: "nesw-resize" },
            { key: "sw", cx: sx, cy: syTop + hPx, cursor: "nesw-resize" },
            { key: "se", cx: sx + wPx, cy: syTop + hPx, cursor: "nwse-resize" },
          ];

          return (
            <g key={`vframe-${sv.id}`} className="view-frame-group">
              {showBorder && (
                <rect
                  x={sx}
                  y={syTop}
                  width={Math.max(0, wPx)}
                  height={Math.max(0, hPx)}
                  fill="none"
                  stroke={isAct || isSel ? "#0284c7" : "#94a3b8"}
                  strokeDasharray={isAct || isSel ? "7,4" : "4,4"}
                  strokeWidth={isAct || isSel ? 1.4 : 0.9}
                  pointerEvents="none"
                />
              )}
              {/* Invisible border stroke hit-target for dragging view anywhere on sheet */}
              {canSelectSvg && (
                <rect
                  x={sx}
                  y={syTop}
                  width={Math.max(0, wPx)}
                  height={Math.max(0, hPx)}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={10}
                  style={{ cursor: isDraggingThis ? "grabbing" : "grab" }}
                  pointerEvents="stroke"
                  onPointerDown={startViewDrag}
                />
              )}
              {/* Draggable Caption + Lock Pill */}
              {showLabel && (
                <g
                  pointerEvents={canSelectSvg ? "auto" : "none"}
                  style={{ cursor: isDraggingThis ? "grabbing" : canSelectSvg ? "grab" : "default" }}
                  onPointerDown={startViewDrag}
                >
                  <text
                    x={sx + 4}
                    y={syTop + hPx + 12}
                    fill={isAct ? "#0369a1" : "#475569"}
                    fontSize={Math.max(8, Math.min(12, 3.0 * pxPerMm))}
                    fontWeight={600}
                    fontFamily="Inter, -apple-system, BlinkMacSystemFont, sans-serif"
                  >
                    {`${sv.name.toUpperCase()} — SCALE ${formatScaleRatio(sv.scale)}${styleShort ? ` · ${styleShort}` : ""}`}
                  </text>
                </g>
              )}
              {sv.parentViewId !== undefined && (
                <g
                  className="view-lock-badge"
                  pointerEvents={canSelectSvg ? "auto" : "none"}
                  style={{ cursor: canSelectSvg ? "pointer" : "default" }}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    if (!canSelectSvg) return;
                    e.stopPropagation();
                    setViewAlignmentLocked(sv.id, !sv.alignmentLocked);
                  }}
                >
                  <rect
                    x={sx + 4}
                    y={syTop + 4}
                    width={sv.alignmentLocked ? 66 : 52}
                    height={16}
                    rx={3}
                    fill={sv.alignmentLocked ? "#dbeafe" : "#fef3c7"}
                    stroke={sv.alignmentLocked ? "#0284c7" : "#d97706"}
                    strokeWidth={0.9}
                  />
                  <text
                    x={sx + 9}
                    y={syTop + 15}
                    fill={sv.alignmentLocked ? "#0369a1" : "#92400e"}
                    fontSize={9.5}
                    fontWeight={700}
                    fontFamily="Inter, -apple-system, BlinkMacSystemFont, sans-serif"
                  >
                    {sv.alignmentLocked ? "Aligned" : "Free"}
                  </text>
                </g>
              )}
              {/* Top center subtle drag pill on active/selected view */}
              {(isAct || isSel) && canSelectSvg && (
                <g
                  pointerEvents="auto"
                  style={{ cursor: isDraggingThis ? "grabbing" : "grab" }}
                  onPointerDown={startViewDrag}
                >
                  <rect
                    x={sx + wPx * 0.5 - 24}
                    y={syTop - 8}
                    width={48}
                    height={12}
                    rx={3}
                    fill="#0284c7"
                  />
                  <line x1={sx + wPx * 0.5 - 10} y1={syTop - 3} x2={sx + wPx * 0.5 + 10} y2={syTop - 3} stroke="#ffffff" strokeWidth={1.2} />
                  <line x1={sx + wPx * 0.5 - 10} y1={syTop - 0.5} x2={sx + wPx * 0.5 + 10} y2={syTop - 0.5} stroke="#ffffff" strokeWidth={1.2} />
                </g>
              )}
              {/* 4 Corner Resize Handles */}
              {(isAct || isSel) &&
                canSelectSvg &&
                handles.map((h) => (
                  <rect
                    key={h.key}
                    className="view-resize-handle"
                    x={h.cx - 4.5}
                    y={h.cy - 4.5}
                    width={9}
                    height={9}
                    rx={1.5}
                    fill="#ffffff"
                    stroke="#0284c7"
                    strokeWidth={1.6}
                    style={{ cursor: h.cursor }}
                    pointerEvents="auto"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setActiveView(sv.id);
                      setSelection({ kind: "view", id: sv.id });
                      startDrag(e, {
                        kind: "view_resize",
                        viewId: sv.id,
                        handle: h.key,
                        baseRect: vr,
                      });
                    }}
                  />
                ))}
            </g>
          );
        })}

      {/* Sheet-Space Movable ISO 128-30 Projection Angle Symbols */}
      {isSheet &&
        (doc.projectionSymbols ?? [])
          .filter((ps) => ps.sheetId === activeSheet?.id)
          .map((ps) => {
            const d = getSheetDragDelta("projection_symbol", ps.id);
            const moved = {
              ...ps,
              positionMm: { x: ps.positionMm.x + d.x, y: ps.positionMm.y + d.y },
            };
            const prims = buildProjectionAngleSymbolPrimitives(moved);
            const isSel = selection?.kind === "projection_symbol" && selection.id === ps.id;
            const col = isSel ? accentStroke : "#0f172a";
            const bw = Math.max(moved.sizeMm * 4.4, moved.showLabel ? 56 : 0);
            const bx = moved.positionMm.x - bw * 0.5;
            const by = moved.positionMm.y - moved.sizeMm * (moved.showLabel ? 1.55 : 1.0);
            const bh = moved.sizeMm * (moved.showLabel ? 2.65 : 2.0);
            return (
              <g
                key={ps.id}
                className="projection-symbol-group"
                pointerEvents={canSelectSvg ? "auto" : "none"}
                style={{ cursor: canSelectSvg ? "move" : "default" }}
                onPointerDown={(e) => {
                  setSelection({ kind: "projection_symbol", id: ps.id });
                  startDrag(e, { kind: "projection_symbol", id: ps.id, basePos: ps.positionMm });
                }}
              >
                <rect
                  x={toSx(bx)}
                  y={toSy(by + bh)}
                  width={Math.max(24, bw * pxPerMm)}
                  height={Math.max(16, bh * pxPerMm)}
                  fill={isSel ? "rgba(2,132,199,0.08)" : "rgba(255,255,255,0.85)"}
                  stroke={isSel ? accentStroke : "#cbd5e1"}
                  strokeWidth={isSel ? 1.5 : 0.8}
                  strokeDasharray={isSel ? "4,2" : undefined}
                />
                {prims.lines.map((l, i) => (
                  <line
                    key={`l-${i}`}
                    x1={toSx(l.p0.x)}
                    y1={toSy(l.p0.y)}
                    x2={toSx(l.p1.x)}
                    y2={toSy(l.p1.y)}
                    stroke={col}
                    strokeWidth={0.9}
                    strokeDasharray="6,2,1.5,2"
                  />
                ))}
                {prims.circles.map((c, i) => (
                  <circle
                    key={`c-${i}`}
                    cx={toSx(c.center.x)}
                    cy={toSy(c.center.y)}
                    r={Math.max(2, c.radiusMm * pxPerMm)}
                    fill="none"
                    stroke={col}
                    strokeWidth={1.3}
                  />
                ))}
                {prims.polygons.map((pg, i) => (
                  <polygon
                    key={`p-${i}`}
                    points={pg.points.map((p) => `${toSx(p.x).toFixed(1)},${toSy(p.y).toFixed(1)}`).join(" ")}
                    fill="none"
                    stroke={col}
                    strokeWidth={1.3}
                  />
                ))}
                {prims.texts.map((t, i) => (
                  <text
                    key={`t-${i}`}
                    x={toSx(t.x)}
                    y={toSy(t.y)}
                    fill={col}
                    fontSize={Math.max(4.5, Math.min(11, t.heightMm * pxPerMm))}
                    fontWeight={700}
                    textAnchor="middle"
                    fontFamily="Inter, -apple-system, BlinkMacSystemFont, sans-serif"
                  >
                    {t.text}
                  </text>
                ))}
              </g>
            );
          })}

      {/* Sheet-Space Text Notes */}
      {isSheet &&
        (doc.textNotes ?? [])
          .filter((tn) => tn.sheetId === activeSheet?.id)
          .map((tn) => {
            const d = getSheetDragDelta("text_note", tn.id);
            const x = tn.positionMm.x + d.x;
            const y = tn.positionMm.y + d.y;
            const isSel = selection?.kind === "text_note" && selection.id === tn.id;
            const fs = Math.max(8, tn.fontSizeMm * pxPerMm);
            return (
              <g
                key={tn.id}
                pointerEvents={canSelectSvg ? "auto" : "none"}
                style={{ cursor: canSelectSvg ? "move" : "default" }}
                transform={tn.rotationDeg ? `rotate(${-tn.rotationDeg} ${toSx(x)} ${toSy(y)})` : undefined}
                onPointerDown={(e) => {
                  setSelection({ kind: "text_note", id: tn.id });
                  startDrag(e, { kind: "text_note", id: tn.id, viewId: tn.viewId, basePos: tn.positionMm });
                }}
              >
                {(tn.boxed || isSel) && (
                  <rect
                    x={toSx(x) - 4}
                    y={toSy(y) - fs - 2}
                    width={Math.max(24, tn.text.length * fs * 0.62 + 8)}
                    height={fs + 7}
                    fill="rgba(255,255,255,0.9)"
                    stroke={isSel ? accentStroke : "#0f172a"}
                    strokeWidth={isSel ? 1.5 : 0.9}
                  />
                )}
                <text
                  x={toSx(x)}
                  y={toSy(y)}
                  fill={isSel ? accentStroke : "#0f172a"}
                  fontSize={fs}
                  fontWeight={tn.bold ? 700 : 500}
                  textAnchor={tn.align === "center" ? "middle" : tn.align === "right" ? "end" : "start"}
                  fontFamily="Inter, -apple-system, BlinkMacSystemFont, sans-serif"
                >
                  {tn.text}
                </text>
              </g>
            );
          })}

      {/* Sheet-Space Leader Notes (draggable body + independent tip handle) */}
      {isSheet &&
        (doc.leaderNotes ?? [])
          .filter((ln) => ln.sheetId === activeSheet?.id)
          .map((ln) => {
            const dBody = getSheetDragDelta("leader_note", ln.id);
            const dTip = getSheetDragDelta("leader_tip", ln.id);
            const tip = { x: ln.arrowTipMm.x + dBody.x + dTip.x, y: ln.arrowTipMm.y + dBody.y + dTip.y };
            const elbow = { x: ln.elbowMm.x + dBody.x, y: ln.elbowMm.y + dBody.y };
            const isSel = selection?.kind === "leader_note" && selection.id === ln.id;
            const col = isSel ? accentStroke : "#0f172a";
            const dir = elbow.x >= tip.x ? 1 : -1;
            const shelfLen = Math.max(12, ln.text.length * ln.fontSizeMm * 0.62 + 4);
            const sxTip = toSx(tip.x);
            const syTip = toSy(tip.y);
            const sxElb = toSx(elbow.x);
            const syElb = toSy(elbow.y);
            const sxEnd = toSx(elbow.x + dir * shelfLen);
            const fs = Math.max(8, ln.fontSizeMm * pxPerMm);
            return (
              <g
                key={ln.id}
                pointerEvents={canSelectSvg ? "auto" : "none"}
                style={{ cursor: canSelectSvg ? "move" : "default" }}
                onPointerDown={(e) => {
                  setSelection({ kind: "leader_note", id: ln.id });
                  startDrag(e, {
                    kind: "leader_note",
                    id: ln.id,
                    viewId: ln.viewId,
                    baseTip: ln.arrowTipMm,
                    baseElbow: ln.elbowMm,
                  });
                }}
              >
                <polyline
                  points={`${sxTip},${syTip} ${sxElb},${syElb} ${sxEnd},${syElb}`}
                  fill="none"
                  stroke={col}
                  strokeWidth={isSel ? 1.8 : 1.2}
                />
                <circle
                  cx={sxTip}
                  cy={syTip}
                  r={isSel ? 5 : 3.5}
                  fill={isSel ? "#ffffff" : col}
                  stroke={col}
                  strokeWidth={1.5}
                  style={{ cursor: canSelectSvg ? "crosshair" : "default" }}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    setSelection({ kind: "leader_note", id: ln.id });
                    startDrag(e, {
                      kind: "leader_tip",
                      id: ln.id,
                      viewId: ln.viewId,
                      baseTip: ln.arrowTipMm,
                    });
                  }}
                />
                <text
                  x={dir > 0 ? sxElb + 3 : sxElb - 3}
                  y={syElb - 4}
                  fill={col}
                  fontSize={fs}
                  fontWeight={600}
                  textAnchor={dir > 0 ? "start" : "end"}
                  fontFamily="Inter, -apple-system, BlinkMacSystemFont, sans-serif"
                >
                  {ln.text}
                </text>
              </g>
            );
          })}

      {/* Sheet-Space Revision Clouds */}
      {isSheet &&
        (doc.revisionClouds ?? [])
          .filter((rc) => rc.sheetId === activeSheet?.id)
          .map((rc) => {
            const d = getSheetDragDelta("revision_cloud", rc.id);
            const moved = {
              ...rc,
              p0: { x: rc.p0.x + d.x, y: rc.p0.y + d.y },
              p1: { x: rc.p1.x + d.x, y: rc.p1.y + d.y },
            };
            const pts = buildRevisionCloudPoints(moved);
            const isSel = selection?.kind === "revision_cloud" && selection.id === rc.id;
            const col = isSel ? accentStroke : "#dc2626";
            return (
              <g
                key={rc.id}
                pointerEvents={canSelectSvg ? "auto" : "none"}
                style={{ cursor: canSelectSvg ? "move" : "default" }}
                onPointerDown={(e) => {
                  setSelection({ kind: "revision_cloud", id: rc.id });
                  startDrag(e, {
                    kind: "revision_cloud",
                    id: rc.id,
                    viewId: rc.viewId,
                    baseP0: rc.p0,
                    baseP1: rc.p1,
                  });
                }}
              >
                <polygon
                  points={pts.map((p) => `${toSx(p.x).toFixed(1)},${toSy(p.y).toFixed(1)}`).join(" ")}
                  fill="rgba(220,38,38,0.04)"
                  stroke={col}
                  strokeWidth={isSel ? 2.2 : 1.5}
                />
                {moved.label && (
                  <text
                    x={toSx(Math.max(moved.p0.x, moved.p1.x) + 3)}
                    y={toSy(Math.max(moved.p0.y, moved.p1.y))}
                    fill={col}
                    fontSize={Math.max(9, 3.2 * pxPerMm)}
                    fontWeight={700}
                    fontFamily="Inter, -apple-system, BlinkMacSystemFont, sans-serif"
                  >
                    {moved.label}
                  </text>
                )}
              </g>
            );
          })}

      {/* Draggable On-Sheet BOM Tables */}
      {isSheet &&
        doc.bomTables
          .filter((t) => t.sheetId === activeSheet?.id)
          .map((table) => {
            const d = getSheetDragDelta("bom", table.id);
            const colWidths = table.columnWidthsMm ?? [14, 34, 48, 30, 14, 18];
            const rowHeight = 6.5;
            const grid: TableGridGeometry = {
              x0: table.originMm.x,
              yBottom: table.originMm.y,
              width: colWidths.reduce((a, b) => a + b, 0),
              height: (table.rows.length + 1) * rowHeight,
              rowHeight,
              colWidths,
              headers: ["ITEM", "PART NO.", "DESCRIPTION", "MATERIAL", "QTY", "MASS"],
              rows: table.rows.map((row) => [
                String(row.itemNumber),
                row.partNumber,
                row.description,
                row.material,
                String(row.quantity),
                row.massKg.toFixed(1),
              ]),
            };
            return renderGridTable(
              table.id,
              grid,
              selection?.kind === "bom" && selection.id === table.id,
              (e) => {
                setSelection({ kind: "bom", id: table.id });
                startDrag(e, { kind: "bom", id: table.id, basePos: table.originMm });
              },
              d
            );
          })}

      {/* Draggable On-Sheet Revision Tables */}
      {isSheet &&
        (doc.revisionTables ?? [])
          .filter((rt) => rt.sheetId === activeSheet?.id)
          .map((rt) =>
            renderGridTable(
              `rev-${rt.id}`,
              buildRevisionTableGrid(rt),
              selection?.kind === "revision_table" && selection.id === rt.id,
              (e) => {
                setSelection({ kind: "revision_table", id: rt.id });
                startDrag(e, { kind: "revision_table", id: rt.id, basePos: rt.originMm });
              },
              getSheetDragDelta("revision_table", rt.id)
            )
          )}

      {/* Draggable On-Sheet Hole Tables */}
      {isSheet &&
        (doc.holeTables ?? []).map((ht) =>
          renderGridTable(
            `hole-${ht.id}`,
            buildHoleTableGrid(ht),
            selection?.kind === "hole_table" && selection.id === ht.id,
            (e) => {
              setSelection({ kind: "hole_table", id: ht.id });
              startDrag(e, { kind: "hole_table", id: ht.id, basePos: ht.originMm });
            },
            getSheetDragDelta("hole_table", ht.id)
          )
        )}

      {/* Draggable On-Sheet General Tables */}
      {isSheet &&
        (doc.generalTables ?? [])
          .filter((gt) => gt.sheetId === activeSheet?.id)
          .map((gt) =>
            renderGridTable(
              `gen-${gt.id}`,
              buildGeneralTableGrid(gt),
              selection?.kind === "general_table" && selection.id === gt.id,
              (e) => {
                setSelection({ kind: "general_table", id: gt.id });
                startDrag(e, { kind: "general_table", id: gt.id, basePos: gt.originMm });
              },
              getSheetDragDelta("general_table", gt.id)
            )
          )}
    </svg>
  );
}
