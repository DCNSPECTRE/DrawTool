import { useEffect, useMemo, useRef, useState } from "react";
import {
  buildBomTableGrid,
  buildCenterlinePrimitives,
  buildCenterMarkPrimitives,
  buildDatumTagPrimitives,
  buildGdtFramePrimitives,
  buildGeneralTableGrid,
  buildHoleTableGrid,
  buildProjectionAngleSymbolPrimitives,
  buildRevisionTableGrid,
  buildSurfaceFinishPrimitives,
  buildWeldSymbolPrimitives,
  type SymbolPrimitives,
  type TableGridGeometry,
} from "@/engine/annotationSymbols";
import { buildLeaderNoteGeometry, buildRevisionCloudGeometry } from "@/engine/annotationGeometry";
import { snapBalloonToMagneticLine } from "@/engine/balloonLayout";
import {
  buildBreakLinesGeometry,
  buildDetailCalloutGeometry,
  buildSectionCalloutGeometry,
} from "@/engine/derivedViewGeometry";
import {
  buildDimensionGeometry,
  formatDimensionLabel,
  resolveDimensionTextAngleDeg,
} from "@/engine/dimensionGeometry";
import { geometryStore } from "@/engine/geometryStore";
import { generateHatchLines } from "@/engine/hatchGeometry";
import { buildCompassGeometry, buildScaleBarGeometry } from "@/engine/sheetAnnotationsGeometry";
import {
  computeSheetLayout,
  computeSheetViewportTransform,
  computeViewSheetRects,
  getSheetZoneRef,
  getViewPivotMm,
  modelToSheetPoint,
  rotatePointAround,
  type SheetRectMm,
  type SheetViewportTransformResult,
} from "@/engine/sheetLayout";
import { computeWrappedCustomTableLayout } from "@/engine/tableClipboard";
import {
  applyBomColumnWidths,
  computeColumnDividerResize,
  computeTableFrameResize,
  type ResizableTableKind,
  type TableResizeHandle,
} from "@/engine/tableResize";
import { resolveEntityTextStyle, type EntityTextStyleOverrides } from "@/engine/textStyleResolver";
import { computeAlignedViewPosition } from "@/engine/viewAlignment";
import { formatScaleRatio } from "@/engine/viewPresets";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import { translateSketchEntity } from "@/tools/modifyTools";
import type { DrawingView, LinetypeId, Point2DMm, SketchEntity } from "@/types/cad";
import type { ToolPreviewAnnotation } from "@/types/tools";

export interface VectorOverlayLayerProps {
  widthPx: number;
  heightPx: number;
  previewAnnotations: ToolPreviewAnnotation[];
  toolTargetViewId?: number | null;
  modelBbox2d?: [number, number, number, number];
  onDoubleClickTitleBlock?: () => void;
  onEditView?: (viewId: number) => void;
  onEditTable?: (tableId: string) => void;
}

type DragTarget =
  | { kind: "view"; viewId: number; baseRect: SheetRectMm }
  | { kind: "view_label"; viewId: number; baseOffset: Point2DMm }
  | { kind: "callout_label"; viewId: number; baseOffset: Point2DMm }
  | { kind: "view_resize"; viewId: number; handle: "nw" | "ne" | "sw" | "se"; baseRect: SheetRectMm }
  | {
      kind: "table_resize";
      tableKind: ResizableTableKind;
      id: string;
      handle: TableResizeHandle;
      baseOriginMm: Point2DMm;
      baseColWidthsMm: number[];
      baseTotalHeightMm: number;
      baseRowHeightMm: number;
      effectiveRowSlots: number;
      fixedHeightMm: number;
    }
  | {
      kind: "table_col_resize";
      tableKind: ResizableTableKind;
      id: string;
      colIndex: number;
      baseColWidthsMm: number[];
    }
  | { kind: "projection_symbol"; id: string; basePos: Point2DMm }
  | { kind: "scale_bar"; id: string; basePos: Point2DMm }
  | { kind: "compass"; id: string; basePos: Point2DMm }
  | { kind: "text_note"; id: string; viewId?: number; basePos: Point2DMm }
  | { kind: "leader_note"; id: string; viewId?: number; baseTip: Point2DMm; baseElbow: Point2DMm }
  | { kind: "leader_tip"; id: string; viewId?: number; baseTip: Point2DMm }
  | { kind: "revision_cloud"; id: string; viewId?: number; baseP0: Point2DMm; baseP1: Point2DMm; basePoints?: Point2DMm[] }
  | { kind: "bom"; id: string; basePos: Point2DMm }
  | { kind: "custom_table"; id: string; basePos: Point2DMm }
  | { kind: "revision_table"; id: string; basePos: Point2DMm }
  | { kind: "hole_table"; id: string; basePos: Point2DMm }
  | { kind: "general_table"; id: string; basePos: Point2DMm }
  | { kind: "dimension"; id: string; viewId: number; basePos: Point2DMm }
  | { kind: "balloon"; id: string; viewId: number; basePos: Point2DMm }
  | { kind: "gdt"; id: string; viewId: number; basePos: Point2DMm }
  | { kind: "datum"; id: string; viewId: number; basePos: Point2DMm }
  | { kind: "surface_finish"; id: string; viewId: number; basePos: Point2DMm }
  | { kind: "weld"; id: string; viewId: number; basePos: Point2DMm }
  | { kind: "center_mark"; id: string; viewId: number; basePos: Point2DMm }
  | { kind: "centerline"; id: string; viewId: number; baseP0: Point2DMm; baseP1: Point2DMm }
  | { kind: "sketch"; id: string; viewId?: number; baseEntity: SketchEntity }
  | { kind: "hatch"; id: string; viewId?: number; space?: "view" | "sheet"; baseBoundary: Point2DMm[] }
  | { kind: "title_block"; sheetId: string; baseOffset: Point2DMm };

interface ActiveDragState {
  target: DragTarget;
  startClientX: number;
  startClientY: number;
  dxSheetMm: number;
  dySheetMm: number;
  activated: boolean;
  shiftKey?: boolean;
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
    case "Dashed":
      return "10,5";
    case "Dotted":
      return "2,4";
    case "DashDot":
      return "12,4,2,4";
    case "LongDash":
      return "18,5";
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
  toPt: (x: number, y: number) => { x: number; y: number }
): string {
  if (pts.length === 0) return "";
  if (pts.length === 1) {
    const p = toPt(pts[0].x, pts[0].y);
    return `M ${p.x} ${p.y}`;
  }
  if (pts.length === 2) {
    const p0 = toPt(pts[0].x, pts[0].y);
    const p1 = toPt(pts[1].x, pts[1].y);
    return `M ${p0.x} ${p0.y} L ${p1.x} ${p1.y}`;
  }
  const mapped = pts.map((p) => toPt(p.x, p.y));
  const sx = mapped.map((p) => p.x);
  const sy = mapped.map((p) => p.y);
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

function buildHatchPathD(
  segs: ReadonlyArray<{ p0: Point2DMm; p1: Point2DMm }>,
  ptFn: (x: number, y: number) => { x: number; y: number }
): string {
  if (segs.length === 0) return "";
  let d = "";
  for (let i = 0; i < segs.length; i++) {
    const a = ptFn(segs[i].p0.x, segs[i].p0.y);
    const b = ptFn(segs[i].p1.x, segs[i].p1.y);
    d += `M${a.x.toFixed(1)},${a.y.toFixed(1)}L${b.x.toFixed(1)},${b.y.toFixed(1)}`;
  }
  return d;
}

function expandHiddenNodeIds(
  nodes: ReadonlyArray<{ nodeId: number; parentId: number | null }>,
  hiddenIds: readonly number[]
): Set<number> {
  if (hiddenIds.length === 0) return new Set();
  const hidden = new Set<number>(hiddenIds);
  const children = new Map<number, number[]>();
  for (const n of nodes) {
    if (n.parentId === null) continue;
    const list = children.get(n.parentId);
    if (list) list.push(n.nodeId);
    else children.set(n.parentId, [n.nodeId]);
  }
  const stack = Array.from(hidden);
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const kids = children.get(cur);
    if (!kids) continue;
    for (const k of kids) {
      if (!hidden.has(k)) {
        hidden.add(k);
        stack.push(k);
      }
    }
  }
  return hidden;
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
  toolTargetViewId,
  modelBbox2d,
  onDoubleClickTitleBlock,
  onEditView,
  onEditTable,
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
  const updateCustomTable = useDocumentStore((s) => s.updateCustomTable);
  const updateScaleBar = useDocumentStore((s) => s.updateScaleBar);
  const updateCompass = useDocumentStore((s) => s.updateCompass);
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
  const updateCenterline = useDocumentStore((s) => s.updateCenterline);
  const updateSketchEntity = useDocumentStore((s) => s.updateSketchEntity);
  const updateHatchRegion = useDocumentStore((s) => s.updateHatchRegion);
  const updateTitleBlock = useDocumentStore((s) => s.updateTitleBlock);

  const cameraCenterXMm = useViewportStore((s) => s.cameraCenterXMm);
  const cameraCenterYMm = useViewportStore((s) => s.cameraCenterYMm);
  const pxPerMm = useViewportStore((s) => s.pxPerMm);
  const workspaceMode = useViewportStore((s) => s.workspaceMode);
  const activeTool = useViewportStore((s) => s.activeTool);
  const selection = useViewportStore((s) => s.selection);
  const setSelection = useViewportStore((s) => s.setSelection);
  const hoveredViewId = useViewportStore((s) => s.hoveredViewId);
  const uiTheme = useViewportStore((s) => s.uiTheme);
  const titleBlockEditMode = useViewportStore((s) => s.titleBlockEditMode);
  const editingTitleBlockFieldIndex = useViewportStore((s) => s.editingTitleBlockFieldIndex);
  const enterTitleBlockEditMode = useViewportStore((s) => s.enterTitleBlockEditMode);
  const setEditingTitleBlockFieldIndex = useViewportStore((s) => s.setEditingTitleBlockFieldIndex);

  const [geoRev, setGeoRev] = useState(0);
  useEffect(() => geometryStore.subscribe(() => setGeoRev((r) => r + 1)), []);

  const [inlineTbValue, setInlineTbValue] = useState("");
  const [hoveredTbFieldIdx, setHoveredTbFieldIdx] = useState<number | null>(null);
  const inlineInputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const skipBlurCommitRef = useRef(false);

  const [dragState, setDragState] = useState<ActiveDragState | null>(null);
  const dragRef = useRef<ActiveDragState | null>(null);
  const dragRafRef = useRef<number | null>(null);
  const pxPerMmRef = useRef(pxPerMm);
  pxPerMmRef.current = pxPerMm;
  const viewScaleMapRef = useRef<Map<number, number>>(new Map());
  const viewRotMapRef = useRef<Map<number, number>>(new Map());
  const isSheetRef = useRef(false);

  const activeSheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const activeView = doc.views.find((v) => v.id === doc.activeViewId) ?? doc.views[0];
  const isSheet = workspaceMode === "sheet" && !!activeSheet;
  isSheetRef.current = isSheet;
  const displayUnits = doc.displayUnits ?? "mm";
  const generalFontFamily = resolveEntityTextStyle(doc.textSettings, "general").fontFamily;

  const toSx = (xMm: number) => (xMm - cameraCenterXMm) * pxPerMm + widthPx * 0.5;
  const toSy = (yMm: number) => heightPx * 0.5 - (yMm - cameraCenterYMm) * pxPerMm;

  const sheetLayout = useMemo(() => {
    if (!isSheet || !activeSheet) return null;
    return computeSheetLayout(activeSheet, doc, activeView);
    // Narrow deps to fields actually read by computeSheetLayout so sketch/annotation edits don't rebuild sheetLayout
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isSheet,
    activeSheet,
    activeView,
    doc.projectName,
    doc.author,
    doc.revision,
    doc.documentDateIso,
    doc.sheets.length,
    doc.textSettings,
  ]);

  const sheetViews = useMemo(() => {
    if (!isSheet || !activeSheet) return [];
    return doc.views.filter((v) => v.sheetId === activeSheet.id && !v.suppressed);
  }, [isSheet, activeSheet, doc.views]);

  const userHatchLinesMap = useMemo(() => {
    const map = new Map<string, ReturnType<typeof generateHatchLines>>();
    for (const h of doc.hatches) {
      map.set(
        h.id,
        h.pattern === "SOLID" ? [] : generateHatchLines(h.boundary, h.pattern, h.scale, h.angleDeg)
      );
    }
    return map;
  }, [doc.hatches]);

  const hiddenNodeSetsByView = useMemo(() => {
    const map = new Map<number, Set<number>>();
    for (const v of doc.views) {
      const ids =
        v.hiddenNodeIds && v.hiddenNodeIds.length > 0
          ? [...doc.hiddenNodeIds, ...v.hiddenNodeIds]
          : doc.hiddenNodeIds;
      map.set(v.id, expandHiddenNodeIds(doc.xcafNodes, ids));
    }
    return map;
  }, [doc.views, doc.xcafNodes, doc.hiddenNodeIds]);

  const baseViewRects = useMemo(() => {
    if (!sheetLayout) return new Map<number, SheetRectMm>();
    return computeViewSheetRects(sheetLayout, sheetViews);
  }, [sheetLayout, sheetViews]);

  // Apply live drag preview deltas to views & alignment-locked orthogonal children, plus Shift-bypass snapping
  const { previewRects, activeAlignGuides } = useMemo(() => {
    const rects = new Map<number, SheetRectMm>(baseViewRects);
    const guides: Array<{ p0: Point2DMm; p1: Point2DMm }> = [];
    if (!dragState) return { previewRects: rects, activeAlignGuides: guides };

    if (dragState.target.kind === "view") {
      const targetId = dragState.target.viewId;
      const targetView = doc.views.find((v) => v.id === targetId);
      let { dx, dy } = clampViewDeltaForLock(targetView, dragState.dxSheetMm, dragState.dySheetMm);
      const targetBase = baseViewRects.get(targetId);
      if (targetView && !targetView.alignmentLocked && targetBase) {
        const viewCenters = sheetViews
          .filter((v) => v.id !== targetId)
          .map((v) => {
            const r = baseViewRects.get(v.id);
            return r ? { id: v.id, centerMm: { x: r.x + r.width * 0.5, y: r.y + r.height * 0.5 } } : null;
          })
          .filter((x): x is { id: number; centerMm: Point2DMm } => x !== null);
        const proposedCenter = {
          x: targetBase.x + targetBase.width * 0.5 + dx,
          y: targetBase.y + targetBase.height * 0.5 + dy,
        };
        const alignRes = computeAlignedViewPosition(targetView, proposedCenter, viewCenters, {
          shiftKey: Boolean(dragState.shiftKey),
          snapThresholdMm: 6,
          sheetWidthMm: activeSheet?.widthMm,
          sheetHeightMm: activeSheet?.heightMm,
        });
        dx += alignRes.centerMm.x - proposedCenter.x;
        dy += alignRes.centerMm.y - proposedCenter.y;
        guides.push(...alignRes.guideLines);
      }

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
          guides.push({
            p0: { x: pRect.x + pRect.width * 0.5, y: pRect.y + pRect.height * 0.5 },
            p1: { x: cRect.x + cRect.width * 0.5, y: cRect.y + cRect.height * 0.5 },
          });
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
    return { previewRects: rects, activeAlignGuides: guides };
  }, [baseViewRects, dragState, doc.views, sheetViews, activeSheet]);

  const viewMeta = useMemo(() => {
    const map = new Map<
      number,
      { rect: SheetRectMm; vt: SheetViewportTransformResult | null; bbox?: [number, number, number, number] }
    >();
    const scales = new Map<number, number>();
    const rots = new Map<number, number>();
    for (const sv of sheetViews) {
      const rect = previewRects.get(sv.id) ?? sheetLayout?.viewportRect;
      if (!rect) continue;
      const snap = geometryStore.getViewSnapshot(sv.id);
      const hasShaded = Boolean(snap?.shadedMesh && snap.shadedMesh.triangleCount > 0);
      const bbox =
        snap && (snap.segmentCount > 0 || hasShaded)
          ? snap.bbox2d
          : sv.id === activeView?.id
          ? modelBbox2d
          : undefined;
      const vt =
        isSheet && sheetLayout ? computeSheetViewportTransform(sheetLayout, sv, bbox, rect) : null;
      map.set(sv.id, { rect, vt, bbox });
      scales.set(sv.id, vt?.scale ?? 1);
      rots.set(sv.id, sv.rotationDeg ?? 0);
    }
    if (!isSheet && activeView) {
      scales.set(activeView.id, 1);
      rots.set(activeView.id, activeView.rotationDeg ?? 0);
    }
    viewScaleMapRef.current = scales;
    viewRotMapRef.current = rots;
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheetViews, previewRects, sheetLayout, isSheet, activeView, modelBbox2d, geoRev]);

  const cutLoopHatchesByView = useMemo(() => {
    const map = new Map<
      number,
      Array<{
        rgba: number;
        boundary: Point2DMm[];
        isSolid: boolean;
        lines: ReturnType<typeof generateHatchLines>;
      }>
    >();
    for (const v of doc.views) {
      if (!v.cutLoops || v.cutLoops.length === 0) continue;
      const hiddenSet = hiddenNodeSetsByView.get(v.id);
      const snap = geometryStore.getViewSnapshot(v.id);
      const hasShaded = Boolean(snap?.shadedMesh && snap.shadedMesh.triangleCount > 0);
      const bbox =
        snap && (snap.segmentCount > 0 || hasShaded)
          ? snap.bbox2d
          : v.id === activeView?.id
          ? modelBbox2d
          : undefined;
      const baseRect = baseViewRects.get(v.id) ?? sheetLayout?.viewportRect;
      const vt =
        isSheet && sheetLayout && baseRect
          ? computeSheetViewportTransform(sheetLayout, v, bbox, baseRect)
          : null;
      const vScale = vt?.scale ?? (v.scale || 1);
      const diag = bbox ? Math.hypot(bbox[2] - bbox[0], bbox[3] - bbox[1]) : 1000;
      const cutHatchScale = isSheet
        ? Math.max(0.05, 2.5 / (3.5 * Math.max(vScale, 1e-4)))
        : Math.max(0.15, diag / 180);
      const pat =
        v.zCut.cutFillHatchPattern === "CROSS" ? "ANSI32" : v.zCut.cutFillHatchPattern;
      const items = [];
      for (const loop of v.cutLoops) {
        if (hiddenSet && hiddenSet.has(loop.nodeId)) continue;
        const boundary = loop.points.map(([x, y]) => ({ x, y }));
        items.push({
          rgba: v.zCut.cutFillRgba || loop.rgba,
          boundary,
          isSolid: pat === "SOLID",
          lines: pat === "SOLID" ? [] : generateHatchLines(boundary, pat, cutHatchScale, 45),
        });
      }
      map.set(v.id, items);
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.views, hiddenNodeSetsByView, baseViewRects, sheetLayout, activeView?.id, modelBbox2d, isSheet, geoRev]);

  const getCoordHelpers = (viewId?: number) => {
    const resolvedId = viewId ?? activeView?.id;
    const view =
      resolvedId !== undefined ? doc.views.find((v) => v.id === resolvedId) ?? activeView : activeView;
    const meta = resolvedId !== undefined ? viewMeta.get(resolvedId) : undefined;
    const bbox = meta?.bbox ?? (resolvedId === activeView?.id ? modelBbox2d : undefined);
    const pivot = getViewPivotMm(view, bbox);
    const rotDeg = view?.rotationDeg ?? 0;
    const vt = isSheet ? meta?.vt ?? null : null;
    const scale = vt ? vt.scale : 1;
    const mPt = (xMm: number, yMm: number): { x: number; y: number } => {
      if (vt) {
        const sp = modelToSheetPoint({ x: xMm, y: yMm }, vt, pivot, rotDeg);
        return { x: toSx(sp.x), y: toSy(sp.y) };
      }
      const rp = rotatePointAround({ x: xMm, y: yMm }, pivot, rotDeg);
      return { x: toSx(rp.x), y: toSy(rp.y) };
    };
    const mPx = pxPerMm * scale;
    const mPts = (pts: readonly Point2DMm[]) =>
      pts
        .map((p) => {
          const sp = mPt(p.x, p.y);
          return `${sp.x.toFixed(1)},${sp.y.toFixed(1)}`;
        })
        .join(" ");
    return { mPt, mPx, mPts, scale, vt, rotDeg };
  };

  // Global window pointer handlers for reliable 60fps dragging across SVG/WebKit/WebView2
  useEffect(() => {
    const DRAG_THRESHOLD_PX = 3;

    const flushDragState = () => {
      dragRafRef.current = null;
      if (dragRef.current) {
        setDragState(dragRef.current);
      }
    };

    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dxPx = e.clientX - d.startClientX;
      const dyPx = e.clientY - d.startClientY;
      const activated = d.activated || Math.hypot(dxPx, dyPx) >= DRAG_THRESHOLD_PX;
      if (!activated) return;
      const ppm = Math.max(1e-5, pxPerMmRef.current);
      const dxSheetMm = dxPx / ppm;
      const dySheetMm = -dyPx / ppm;
      const next: ActiveDragState = { ...d, dxSheetMm, dySheetMm, activated: true, shiftKey: e.shiftKey };
      dragRef.current = next;
      if (dragRafRef.current === null) {
        dragRafRef.current = requestAnimationFrame(flushDragState);
      }
    };

    const onUp = () => {
      if (dragRafRef.current !== null) {
        cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
      const d = dragRef.current;
      if (!d) return;
      dragRef.current = null;
      setDragState(null);

      if (!d.activated) return;

      const vp = useViewportStore.getState();
      const snapGrid = (val: number) =>
        vp.gridSnapEnabled ? Math.round(val / vp.gridSpacingMm) * vp.gridSpacingMm : val;

      const movedDist = Math.hypot(d.dxSheetMm, d.dySheetMm);
      if (movedDist < 1e-4) return;

      const ds = useDocumentStore.getState();
      const t = d.target;

      if (t.kind === "view") {
        let dx = d.dxSheetMm;
        let dy = d.dySheetMm;
        const targetView = ds.doc.views.find((v) => v.id === t.viewId);
        const curSheet = ds.doc.sheets.find((s) => s.id === ds.doc.activeSheetId) ?? ds.doc.sheets[0];
        const curActiveView = ds.doc.views.find((v) => v.id === ds.doc.activeViewId) ?? ds.doc.views[0];
        if (targetView && !targetView.alignmentLocked && curSheet) {
          const layout = computeSheetLayout(curSheet, ds.doc, curActiveView);
          const onSheet = ds.doc.views.filter((v) => v.sheetId === curSheet.id && !v.suppressed);
          const rects = computeViewSheetRects(layout, onSheet.length > 0 ? onSheet : curActiveView ? [curActiveView] : []);
          const viewCenters = onSheet
            .filter((v) => v.id !== t.viewId)
            .map((v) => {
              const r = rects.get(v.id);
              return r ? { id: v.id, centerMm: { x: r.x + r.width * 0.5, y: r.y + r.height * 0.5 } } : null;
            })
            .filter((x): x is { id: number; centerMm: Point2DMm } => x !== null);
          const proposedCenter = {
            x: t.baseRect.x + t.baseRect.width * 0.5 + dx,
            y: t.baseRect.y + t.baseRect.height * 0.5 + dy,
          };
          const alignRes = computeAlignedViewPosition(targetView, proposedCenter, viewCenters, {
            shiftKey: Boolean(d.shiftKey),
            snapThresholdMm: 6,
            sheetWidthMm: curSheet.widthMm,
            sheetHeightMm: curSheet.heightMm,
          });
          dx += alignRes.centerMm.x - proposedCenter.x;
          dy += alignRes.centerMm.y - proposedCenter.y;
        }
        if (vp.gridSnapEnabled) {
          dx = snapGrid(t.baseRect.x + dx) - t.baseRect.x;
          dy = snapGrid(t.baseRect.y + dy) - t.baseRect.y;
        }
        moveViewWithAlignment(t.viewId, { x: dx, y: dy });
        return;
      }
      if (t.kind === "view_label") {
        const nextX = Number(snapGrid(t.baseOffset.x + d.dxSheetMm).toFixed(2));
        const nextY = Number(snapGrid(t.baseOffset.y + d.dySheetMm).toFixed(2));
        updateView(t.viewId, { labelOffsetMm: { x: nextX, y: nextY } });
        return;
      }
      if (t.kind === "callout_label") {
        const nextX = Number(snapGrid(t.baseOffset.x + d.dxSheetMm).toFixed(2));
        const nextY = Number(snapGrid(t.baseOffset.y + d.dySheetMm).toFixed(2));
        updateView(t.viewId, { calloutLabelOffsetMm: { x: nextX, y: nextY } });
        return;
      }
      if (t.kind === "title_block") {
        const sh = ds.doc.sheets.find((s) => s.id === t.sheetId);
        if (sh) {
          const nextX = Number(
            Math.max(-sh.widthMm * 0.85, Math.min(sh.widthMm * 0.85, snapGrid(t.baseOffset.x + d.dxSheetMm))).toFixed(2)
          );
          const nextY = Number(
            Math.max(-sh.heightMm * 0.25, Math.min(sh.heightMm * 0.9, snapGrid(t.baseOffset.y + d.dySheetMm))).toFixed(2)
          );
          updateTitleBlock(t.sheetId, { offsetXMm: nextX, offsetYMm: nextY });
        }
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
      if (t.kind === "scale_bar") {
        updateScaleBar(t.id, {
          originMm: {
            x: Number(snapGrid(t.basePos.x + d.dxSheetMm).toFixed(2)),
            y: Number(snapGrid(t.basePos.y + d.dySheetMm).toFixed(2)),
          },
        });
        return;
      }
      if (t.kind === "compass") {
        updateCompass(t.id, {
          originMm: {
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
      if (t.kind === "custom_table") {
        updateCustomTable(t.id, {
          originMm: {
            x: Number(snapGrid(t.basePos.x + d.dxSheetMm).toFixed(2)),
            y: Number(snapGrid(t.basePos.y + d.dySheetMm).toFixed(2)),
          },
        });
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

      if (t.kind === "table_resize") {
        const res = computeTableFrameResize({
          handle: t.handle,
          baseOriginMm: t.baseOriginMm,
          baseColWidthsMm: t.baseColWidthsMm,
          baseTotalHeightMm: t.baseTotalHeightMm,
          baseRowHeightMm: t.baseRowHeightMm,
          effectiveRowSlots: t.effectiveRowSlots,
          fixedHeightMm: t.fixedHeightMm,
          dxSheetMm: d.dxSheetMm,
          dySheetMm: d.dySheetMm,
        });
        if (t.tableKind === "custom_table") {
          const cur = ds.doc.customTables.find((x) => x.id === t.id);
          if (cur) {
            updateCustomTable(t.id, {
              originMm: res.originMm,
              rowHeightMm: res.rowHeightMm,
              columns: cur.columns.map((c, ci) => ({ ...c, widthMm: res.colWidthsMm[ci] ?? c.widthMm })),
            });
          }
        } else if (t.tableKind === "bom") {
          const cur = ds.doc.bomTables.find((x) => x.id === t.id);
          if (cur) {
            upsertBomTable({
              ...cur,
              originMm: res.originMm,
              rowHeightMm: res.rowHeightMm,
              ...applyBomColumnWidths(cur, res.colWidthsMm),
            });
          }
        } else if (t.tableKind === "general_table") {
          const cur = (ds.doc.generalTables ?? []).find((x) => x.id === t.id);
          if (cur) {
            upsertGeneralTable({
              ...cur,
              originMm: res.originMm,
              rowHeightMm: res.rowHeightMm,
              colWidthsMm: res.colWidthsMm,
            });
          }
        } else if (t.tableKind === "revision_table") {
          const cur = (ds.doc.revisionTables ?? []).find((x) => x.id === t.id);
          if (cur) {
            upsertRevisionTable({
              ...cur,
              originMm: res.originMm,
              rowHeightMm: res.rowHeightMm,
              colWidthsMm: res.colWidthsMm,
            });
          }
        } else if (t.tableKind === "hole_table") {
          const cur = (ds.doc.holeTables ?? []).find((x) => x.id === t.id);
          if (cur) {
            upsertHoleTable({
              ...cur,
              originMm: res.originMm,
              rowHeightMm: res.rowHeightMm,
              colWidthsMm: res.colWidthsMm,
            });
          }
        }
        return;
      }
      if (t.kind === "table_col_resize") {
        const nextCols = computeColumnDividerResize({
          colIndex: t.colIndex,
          baseColWidthsMm: t.baseColWidthsMm,
          dxSheetMm: d.dxSheetMm,
          keepTotalWidth: Boolean(d.shiftKey),
        });
        if (t.tableKind === "custom_table") {
          const cur = ds.doc.customTables.find((x) => x.id === t.id);
          if (cur) {
            updateCustomTable(t.id, {
              columns: cur.columns.map((c, ci) => ({ ...c, widthMm: nextCols[ci] ?? c.widthMm })),
            });
          }
        } else if (t.tableKind === "bom") {
          const cur = ds.doc.bomTables.find((x) => x.id === t.id);
          if (cur) {
            upsertBomTable({
              ...cur,
              ...applyBomColumnWidths(cur, nextCols),
            });
          }
        } else if (t.tableKind === "general_table") {
          const cur = (ds.doc.generalTables ?? []).find((x) => x.id === t.id);
          if (cur) {
            upsertGeneralTable({ ...cur, colWidthsMm: nextCols });
          }
        } else if (t.tableKind === "revision_table") {
          const cur = (ds.doc.revisionTables ?? []).find((x) => x.id === t.id);
          if (cur) {
            upsertRevisionTable({ ...cur, colWidthsMm: nextCols });
          }
        } else if (t.tableKind === "hole_table") {
          const cur = (ds.doc.holeTables ?? []).find((x) => x.id === t.id);
          if (cur) {
            upsertHoleTable({ ...cur, colWidthsMm: nextCols });
          }
        }
        return;
      }

      const scaleFor = (viewId?: number) => {
        if (!isSheetRef.current) return 1;
        if (viewId === undefined) return 1;
        return Math.max(viewScaleMapRef.current.get(viewId) ?? 1, 1e-5);
      };
      const sheetDeltaToModel = (viewId?: number): Point2DMm => {
        const s = scaleFor(viewId);
        const ux = d.dxSheetMm / s;
        const uy = d.dySheetMm / s;
        const rotDeg = viewId !== undefined ? viewRotMapRef.current.get(viewId) ?? 0 : 0;
        if (Math.abs(rotDeg) < 1e-6) return { x: ux, y: uy };
        const rad = (-rotDeg * Math.PI) / 180;
        const c = Math.cos(rad);
        const sn = Math.sin(rad);
        return { x: ux * c - uy * sn, y: ux * sn + uy * c };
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
          ...(t.basePoints
            ? {
                points: t.basePoints.map((p) => ({
                  x: Number((p.x + d.dxSheetMm).toFixed(2)),
                  y: Number((p.y + d.dySheetMm).toFixed(2)),
                })),
              }
            : {}),
        });
        return;
      }
      if (t.kind === "dimension") {
        const md = sheetDeltaToModel(t.viewId);
        updateDimension(t.id, {
          textPositionMm: {
            x: Number((t.basePos.x + md.x).toFixed(2)),
            y: Number((t.basePos.y + md.y).toFixed(2)),
          },
        });
        return;
      }
      if (t.kind === "balloon") {
        const s = scaleFor(t.viewId);
        const md = sheetDeltaToModel(t.viewId);
        const candidate: Point2DMm = {
          x: t.basePos.x + md.x,
          y: t.basePos.y + md.y,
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
        const md = sheetDeltaToModel(t.viewId);
        updateGdtFrame(t.id, {
          positionMm: {
            x: Number((t.basePos.x + md.x).toFixed(2)),
            y: Number((t.basePos.y + md.y).toFixed(2)),
          },
        });
        return;
      }
      if (t.kind === "datum") {
        const md = sheetDeltaToModel(t.viewId);
        updateDatumTag(t.id, {
          positionMm: {
            x: Number((t.basePos.x + md.x).toFixed(2)),
            y: Number((t.basePos.y + md.y).toFixed(2)),
          },
        });
        return;
      }
      if (t.kind === "surface_finish") {
        const md = sheetDeltaToModel(t.viewId);
        updateSurfaceFinish(t.id, {
          positionMm: {
            x: Number((t.basePos.x + md.x).toFixed(2)),
            y: Number((t.basePos.y + md.y).toFixed(2)),
          },
        });
        return;
      }
      if (t.kind === "weld") {
        const md = sheetDeltaToModel(t.viewId);
        updateWeldSymbol(t.id, {
          positionMm: {
            x: Number((t.basePos.x + md.x).toFixed(2)),
            y: Number((t.basePos.y + md.y).toFixed(2)),
          },
        });
        return;
      }
      if (t.kind === "center_mark") {
        const md = sheetDeltaToModel(t.viewId);
        updateCenterMark(t.id, {
          centerMm: {
            x: Number((t.basePos.x + md.x).toFixed(2)),
            y: Number((t.basePos.y + md.y).toFixed(2)),
          },
        });
        return;
      }
      if (t.kind === "centerline") {
        const md = sheetDeltaToModel(t.viewId);
        updateCenterline(t.id, {
          p0: {
            x: Number((t.baseP0.x + md.x).toFixed(2)),
            y: Number((t.baseP0.y + md.y).toFixed(2)),
          },
          p1: {
            x: Number((t.baseP1.x + md.x).toFixed(2)),
            y: Number((t.baseP1.y + md.y).toFixed(2)),
          },
        });
        return;
      }
      if (t.kind === "sketch") {
        const md = sheetDeltaToModel(t.viewId);
        const dx = vp.gridSnapEnabled ? snapGrid(md.x) : Number(md.x.toFixed(3));
        const dy = vp.gridSnapEnabled ? snapGrid(md.y) : Number(md.y.toFixed(3));
        const moved = translateSketchEntity(t.baseEntity, dx, dy);
        updateSketchEntity(t.id, moved);
        return;
      }
      if (t.kind === "hatch") {
        const delta = t.space === "sheet" ? { x: d.dxSheetMm, y: d.dySheetMm } : sheetDeltaToModel(t.viewId);
        const dx = vp.gridSnapEnabled ? snapGrid(delta.x) : delta.x;
        const dy = vp.gridSnapEnabled ? snapGrid(delta.y) : delta.y;
        updateHatchRegion(t.id, {
          boundary: t.baseBoundary.map((p) => ({
            x: Number((p.x + dx).toFixed(2)),
            y: Number((p.y + dy).toFixed(2)),
          })),
        });
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      if (dragRafRef.current !== null) {
        cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [
    moveViewWithAlignment,
    updateView,
    updateProjectionSymbol,
    updateScaleBar,
    updateCompass,
    updateTextNote,
    updateLeaderNote,
    updateRevisionCloud,
    upsertBomTable,
    updateCustomTable,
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
    updateCenterline,
    updateSketchEntity,
    updateHatchRegion,
    updateTitleBlock,
  ]);

  useEffect(() => {
    if (editingTitleBlockFieldIndex === null) return;
    const ds = useDocumentStore.getState();
    const sh = ds.doc.sheets.find((s) => s.id === ds.doc.activeSheetId) ?? ds.doc.sheets[0];
    const f = sh?.titleBlock.fields[editingTitleBlockFieldIndex];
    if (!f) {
      setEditingTitleBlockFieldIndex(null);
      return;
    }
    skipBlurCommitRef.current = false;
    setInlineTbValue(f.templateText);
    requestAnimationFrame(() => {
      inlineInputRef.current?.focus();
      inlineInputRef.current?.select?.();
    });
  }, [editingTitleBlockFieldIndex, activeSheet?.id, setEditingTitleBlockFieldIndex]);

  const canSelectSvg = activeTool === "select" && !titleBlockEditMode;

  const startDrag = (e: React.PointerEvent, target: DragTarget) => {
    if ((!canSelectSvg && target.kind !== "title_block") || e.button !== 0) return;
    e.stopPropagation();
    const state: ActiveDragState = {
      target,
      startClientX: e.clientX,
      startClientY: e.clientY,
      dxSheetMm: 0,
      dySheetMm: 0,
      activated: false,
    };
    dragRef.current = state;
  };

  const getSheetDragDelta = (kind: DragTarget["kind"], id: string): Point2DMm => {
    if (!dragState || !dragState.activated) return { x: 0, y: 0 };
    const t = dragState.target;
    if (t.kind === kind && "id" in t && t.id === id) {
      return { x: dragState.dxSheetMm, y: dragState.dySheetMm };
    }
    return { x: 0, y: 0 };
  };

  const getModelDragDelta = (kind: DragTarget["kind"], id: string, viewScale: number): Point2DMm => {
    if (!dragState || !dragState.activated) return { x: 0, y: 0 };
    const t = dragState.target;
    if (t.kind === kind && "id" in t && t.id === id) {
      const s = isSheet ? Math.max(viewScale, 1e-5) : 1;
      const ux = dragState.dxSheetMm / s;
      const uy = dragState.dySheetMm / s;
      const vid = "viewId" in t ? t.viewId : undefined;
      const rotDeg = vid !== undefined ? viewRotMapRef.current.get(vid) ?? 0 : 0;
      if (Math.abs(rotDeg) < 1e-6) return { x: ux, y: uy };
      const rad = (-rotDeg * Math.PI) / 180;
      const c = Math.cos(rad);
      const sn = Math.sin(rad);
      return { x: ux * c - uy * sn, y: ux * sn + uy * c };
    }
    return { x: 0, y: 0 };
  };

  const getDragTransformPx = (kind: DragTarget["kind"], id: string): string | undefined => {
    if (!dragState || !dragState.activated) return undefined;
    const t = dragState.target;
    if (t.kind === kind && "id" in t && t.id === id) {
      const dxPx = dragState.dxSheetMm * pxPerMm;
      const dyPx = -dragState.dySheetMm * pxPerMm;
      return `translate(${dxPx.toFixed(1)}, ${dyPx.toFixed(1)})`;
    }
    return undefined;
  };

  const isDraggingItem = (kind: DragTarget["kind"], id: string): boolean => {
    if (!dragState || !dragState.activated) return false;
    const t = dragState.target;
    return t.kind === kind && "id" in t && t.id === id;
  };

  const pickableClass = (isSel: boolean, isDrag: boolean): string | undefined => {
    if (!canSelectSvg) return undefined;
    return `cad-pickable${isSel ? " is-selected" : ""}${isDrag ? " is-dragging" : ""}`;
  };

  if (widthPx <= 0 || heightPx <= 0) return null;

  const strokeDefault = isSheet ? "#0f172a" : "#e2e8f0";
  const accentStroke = "#0284c7";
  const lwPx = (lwMm: number, min = 0.9) => Math.max(min, lwMm * pxPerMm * 1.15);

  const getPreviewGridTable = (
    tableKind: ResizableTableKind,
    id: string,
    baseOriginMm: Point2DMm,
    baseColWidthsMm: number[],
    baseRowHeightMm: number,
    rowCount: number
  ): { originMm: Point2DMm; colWidthsMm: number[]; rowHeightMm: number; draggingColIdx: number | null } => {
    const slots = Math.max(1, rowCount + 1);
    if (dragState?.target.kind === "table_resize" && dragState.target.tableKind === tableKind && dragState.target.id === id) {
      const res = computeTableFrameResize({
        handle: dragState.target.handle,
        baseOriginMm: dragState.target.baseOriginMm,
        baseColWidthsMm: dragState.target.baseColWidthsMm,
        baseTotalHeightMm: dragState.target.baseTotalHeightMm,
        baseRowHeightMm: dragState.target.baseRowHeightMm,
        effectiveRowSlots: dragState.target.effectiveRowSlots,
        fixedHeightMm: dragState.target.fixedHeightMm,
        dxSheetMm: dragState.dxSheetMm,
        dySheetMm: dragState.dySheetMm,
      });
      return { originMm: res.originMm, colWidthsMm: res.colWidthsMm, rowHeightMm: res.rowHeightMm, draggingColIdx: null };
    }
    if (dragState?.target.kind === "table_col_resize" && dragState.target.tableKind === tableKind && dragState.target.id === id) {
      const nextCols = computeColumnDividerResize({
        colIndex: dragState.target.colIndex,
        baseColWidthsMm: dragState.target.baseColWidthsMm,
        dxSheetMm: dragState.dxSheetMm,
        keepTotalWidth: Boolean(dragState.shiftKey),
      });
      return { originMm: baseOriginMm, colWidthsMm: nextCols, rowHeightMm: baseRowHeightMm, draggingColIdx: dragState.target.colIndex };
    }
    void slots;
    return { originMm: baseOriginMm, colWidthsMm: baseColWidthsMm, rowHeightMm: baseRowHeightMm, draggingColIdx: null };
  };

  const renderTableResizeChrome = (opts: {
    tableKind: ResizableTableKind;
    id: string;
    x0: number;
    yBottom: number;
    totalWidthMm: number;
    totalHeightMm: number;
    colWidthsMm: number[];
    baseOriginMm: Point2DMm;
    baseColWidthsMm: number[];
    baseTotalHeightMm: number;
    baseRowHeightMm: number;
    effectiveRowSlots: number;
    fixedHeightMm: number;
    draggingColIdx?: number | null;
  }) => {
    const {
      tableKind,
      id,
      x0,
      yBottom,
      totalWidthMm,
      totalHeightMm,
      colWidthsMm,
      baseOriginMm,
      baseColWidthsMm,
      baseTotalHeightMm,
      baseRowHeightMm,
      effectiveRowSlots,
      fixedHeightMm,
      draggingColIdx,
    } = opts;
    const yTop = yBottom + totalHeightMm;
    const sxL = toSx(x0);
    const sxR = toSx(x0 + totalWidthMm);
    const syT = toSy(yTop);
    const syB = toSy(yBottom);
    const hPx = Math.max(8, syB - syT);
    const sxM = 0.5 * (sxL + sxR);
    const syM = 0.5 * (syT + syB);

    const handles: Array<{ key: TableResizeHandle; cx: number; cy: number; cursor: string }> = [
      { key: "nw", cx: sxL, cy: syT, cursor: "nwse-resize" },
      { key: "n", cx: sxM, cy: syT, cursor: "ns-resize" },
      { key: "ne", cx: sxR, cy: syT, cursor: "nesw-resize" },
      { key: "e", cx: sxR, cy: syM, cursor: "ew-resize" },
      { key: "se", cx: sxR, cy: syB, cursor: "nwse-resize" },
      { key: "s", cx: sxM, cy: syB, cursor: "ns-resize" },
      { key: "sw", cx: sxL, cy: syB, cursor: "nesw-resize" },
      { key: "w", cx: sxL, cy: syM, cursor: "ew-resize" },
    ];

    let accX = x0;
    const colDividerEls = colWidthsMm.map((cw, ci) => {
      accX += cw;
      const dxPx = toSx(accX);
      const isDraggingThis = draggingColIdx === ci;
      return (
        <g key={`tcol-${tableKind}-${id}-${ci}`}>
          {isDraggingThis && (
            <line
              x1={dxPx}
              y1={syT}
              x2={dxPx}
              y2={syB}
              stroke={accentStroke}
              strokeWidth={1.8}
              strokeDasharray="4,2"
              pointerEvents="none"
            />
          )}
          <rect
            className="table-col-resize-handle"
            data-col-index={ci}
            x={dxPx - 4}
            y={syT}
            width={8}
            height={hPx}
            fill="transparent"
            pointerEvents="auto"
            style={{ cursor: "col-resize" }}
            onPointerDown={(e) => {
              e.stopPropagation();
              startDrag(e, {
                kind: "table_col_resize",
                tableKind,
                id,
                colIndex: ci,
                baseColWidthsMm: [...baseColWidthsMm],
              });
            }}
          >
            <title>Drag to resize column (Shift: keep total width)</title>
          </rect>
        </g>
      );
    });

    return (
      <g className="table-resize-chrome">
        {colDividerEls}
        {handles.map((h) => (
          <rect
            key={`th-${tableKind}-${id}-${h.key}`}
            className="table-resize-handle"
            data-handle={h.key}
            x={h.cx - 4}
            y={h.cy - 4}
            width={8}
            height={8}
            rx={1.2}
            fill="#ffffff"
            stroke={accentStroke}
            strokeWidth={1.5}
            pointerEvents="auto"
            style={{ cursor: h.cursor }}
            onPointerDown={(e) => {
              e.stopPropagation();
              startDrag(e, {
                kind: "table_resize",
                tableKind,
                id,
                handle: h.key,
                baseOriginMm: { ...baseOriginMm },
                baseColWidthsMm: [...baseColWidthsMm],
                baseTotalHeightMm,
                baseRowHeightMm,
                effectiveRowSlots,
                fixedHeightMm,
              });
            }}
          />
        ))}
      </g>
    );
  };

  const renderGridTable = (
    key: string,
    grid: TableGridGeometry,
    isSel: boolean,
    onPointerDown: (e: React.PointerEvent) => void,
    delta: Point2DMm = { x: 0, y: 0 },
    textStyleOverride?: EntityTextStyleOverrides,
    resizeChrome?: React.ReactNode
  ) => {
    const x0 = grid.x0 + delta.x;
    const yBottom = grid.yBottom + delta.y;
    const yTop = yBottom + grid.height;
    const tblStyle = resolveEntityTextStyle(doc.textSettings, "table", textStyleOverride);
    const tblFill = tblStyle.colorRgba !== undefined ? rgbaToCss(tblStyle.colorRgba) : "#0f172a";
    const cellFontMm = textStyleOverride?.fontSizeMm ?? tblStyle.fontSizeMm;
    const hdrFontMm = textStyleOverride?.fontSizeMm
      ? textStyleOverride.fontSizeMm * 1.09
      : Math.max(2.35, tblStyle.fontSizeMm * 1.07);
    const hdrFs = Math.max(5, hdrFontMm * pxPerMm);
    const cellFs = Math.max(4.5, cellFontMm * pxPerMm);
    const fitText = (text: string, colW: number, fontMm: number) => {
      const maxChars = Math.max(2, Math.floor((colW - 2.6) / Math.max(0.9, fontMm * 0.56)));
      return text.length > maxChars ? `${text.slice(0, Math.max(1, maxChars - 1))}…` : text;
    };
    const colXOffsets: number[] = [];
    let accX = x0;
    for (let ci = 0; ci < Math.max(grid.headers.length, grid.colWidths.length); ci++) {
      colXOffsets.push(accX);
      accX += grid.colWidths[ci] ?? 20;
    }
    return (
      <g
        key={key}
        className={pickableClass(isSel, Math.abs(delta.x) > 0 || Math.abs(delta.y) > 0)}
        pointerEvents={canSelectSvg ? "auto" : "none"}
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
          const colW = grid.colWidths[ci] ?? 20;
          const cx = colXOffsets[ci] ?? x0;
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
                fill={tblFill}
                fontSize={hdrFs}
                fontWeight={700}
                fontStyle={tblStyle.italic ? "italic" : undefined}
                fontFamily={tblStyle.fontFamily}
              >
                {fitText(h, colW, hdrFontMm)}
              </text>
            </g>
          );
        })}
        {grid.rows.map((cells, ri) => {
          const y = yTop - (ri + 1.65) * grid.rowHeight;
          return (
            <g key={`row-${ri}`}>
              {cells.map((val, ci) => {
                const colW = grid.colWidths[ci] ?? 20;
                const cx = colXOffsets[ci] ?? x0;
                return (
                  <text
                    key={`c-${ci}`}
                    x={toSx(cx + 1.4)}
                    y={toSy(y)}
                    fill={tblFill}
                    fontSize={cellFs}
                    fontWeight={tblStyle.bold ? 700 : 400}
                    fontStyle={tblStyle.italic ? "italic" : undefined}
                    fontFamily={tblStyle.fontFamily}
                  >
                    {fitText(val, colW, cellFontMm)}
                  </text>
                );
              })}
            </g>
          );
        })}
        {isSel && canSelectSvg && resizeChrome}
      </g>
    );
  };

  const renderSymbolPrimsModel = (
    key: string,
    prims: SymbolPrimitives,
    color: string,
    isSel: boolean,
    mPt: (x: number, y: number) => { x: number; y: number },
    mPx: number,
    mPts: (pts: readonly Point2DMm[]) => string,
    onPointerDown: (e: React.PointerEvent) => void,
    dashed?: boolean,
    dragTransform?: string
  ) => (
    <g
      key={key}
      className={pickableClass(isSel, Boolean(dragTransform))}
      transform={dragTransform}
      pointerEvents={canSelectSvg ? "auto" : "none"}
      onPointerDown={onPointerDown}
    >
      {canSelectSvg &&
        prims.lines.map((l, i) => {
          const p0 = mPt(l.p0.x, l.p0.y);
          const p1 = mPt(l.p1.x, l.p1.y);
          return (
            <line
              key={`lh-${i}`}
              className="cad-hit-halo"
              x1={p0.x}
              y1={p0.y}
              x2={p1.x}
              y2={p1.y}
              strokeWidth={14}
              pointerEvents="stroke"
            />
          );
        })}
      {canSelectSvg &&
        prims.circles.map((c, i) => {
          const cp = mPt(c.center.x, c.center.y);
          return (
            <circle
              key={`ch-${i}`}
              className="cad-hit-halo"
              cx={cp.x}
              cy={cp.y}
              r={Math.max(2, c.radiusMm * mPx)}
              strokeWidth={14}
              pointerEvents="stroke"
            />
          );
        })}
      {prims.lines.map((l, i) => {
        const p0 = mPt(l.p0.x, l.p0.y);
        const p1 = mPt(l.p1.x, l.p1.y);
        return (
          <line
            key={`l-${i}`}
            x1={p0.x}
            y1={p0.y}
            x2={p1.x}
            y2={p1.y}
            stroke={color}
            strokeWidth={isSel ? 2.1 : 1.3}
            strokeDasharray={dashed ? "10,3,2,3" : undefined}
          />
        );
      })}
      {prims.circles.map((c, i) => {
        const cp = mPt(c.center.x, c.center.y);
        return (
          <circle
            key={`c-${i}`}
            cx={cp.x}
            cy={cp.y}
            r={Math.max(2, c.radiusMm * mPx)}
            fill={c.filled ? color : "none"}
            stroke={color}
            strokeWidth={isSel ? 2.1 : 1.3}
          />
        );
      })}
      {prims.polygons.map((pg, i) => (
        <polygon
          key={`p-${i}`}
          points={mPts(pg.points)}
          fill={pg.filled ? color : "none"}
          stroke={color}
          strokeWidth={1.1}
        />
      ))}
      {prims.texts.map((t, i) => {
        const tp = mPt(t.x, t.y);
        return (
          <text
            key={`t-${i}`}
            x={tp.x}
            y={tp.y}
            fill={color}
            fontSize={Math.max(8, Math.min(18, t.heightMm * mPx))}
            fontWeight={t.bold ? 700 : 500}
            textAnchor={t.align === "center" ? "middle" : t.align === "right" ? "end" : "start"}
            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
          >
            {t.text}
          </text>
        );
      })}
    </g>
  );

  const renderViewContent = (
    view: DrawingView | undefined,
    layerMode: "both" | "clipped" | "unclipped" = "both"
  ) => {
    const showClipped = layerMode !== "unclipped";
    const showUnclipped = layerMode !== "clipped";
    const vid = view?.id;
    const isPrimary = !view || view.id === activeView?.id;
    const { mPt, mPx, mPts, scale, rotDeg } = getCoordHelpers(vid);
    const meta = vid !== undefined ? viewMeta.get(vid) : undefined;
    const bbox = meta?.bbox ?? (isPrimary ? modelBbox2d : undefined);

    const belongsHere = (entityViewId?: number) =>
      entityViewId === undefined ? isPrimary : entityViewId === vid;

    const cutLoopHatches =
      showClipped && vid !== undefined ? (cutLoopHatchesByView.get(vid) ?? []) : [];

    const symHeight = isSheet ? 7 / Math.max(scale, 1e-5) : 260;

    return (
      <>
        {/* Clipped: Section / Z-Cut Fill Loops */}
        {showClipped && cutLoopHatches.map((cl, i) => {
          const pathD = cl.isSolid ? "" : buildHatchPathD(cl.lines, mPt);
          return (
            <g key={`cut-${vid}-${i}`} pointerEvents="none">
              <polygon
                points={mPts(cl.boundary)}
                fill={cl.isSolid ? rgbaToCss(cl.rgba, 0.35) : rgbaToCss(cl.rgba, 0.12)}
                fillRule="evenodd"
                stroke={rgbaToCss(cl.rgba, 0.85)}
                strokeWidth={1.6}
              />
              {pathD && (
                <path
                  d={pathD}
                  fill="none"
                  stroke={rgbaToCss(cl.rgba, 0.65)}
                  strokeWidth={1}
                />
              )}
            </g>
          );
        })}

        {/* User 2D Hatch Regions (unclipped so hatches never vanish outside view box) */}
        {showUnclipped && doc.hatches
          .filter((h) => h.space !== "sheet" && belongsHere(h.viewId))
          .map((h) => {
            const layer = doc.layers[h.layerId];
            if (layer && (!layer.visible || layer.frozen)) return null;
            const isSel = selection?.kind === "hatch" && selection.id === h.id;
            const dragTf = getDragTransformPx("hatch", h.id);
            const baseRgba = layer?.colorOverrideRgba ?? h.rgba;
            const op = h.opacity ?? 0.35;
            const col = isSel ? accentStroke : rgbaToCss(baseRgba, Math.max(0.45, Math.min(1, op + 0.35)));
            const lines = userHatchLinesMap.get(h.id) ?? [];
            const pathD = h.pattern === "SOLID" ? "" : buildHatchPathD(lines, mPt);
            const polyPts = mPts(h.boundary);
            return (
              <g
                key={h.id}
                className={pickableClass(isSel, Boolean(dragTf))}
                transform={dragTf}
                pointerEvents={canSelectSvg ? "auto" : "none"}
                onPointerDown={(e) => {
                  if (!canSelectSvg) return;
                  setSelection({ kind: "hatch", id: h.id });
                  startDrag(e, {
                    kind: "hatch",
                    id: h.id,
                    viewId: h.viewId,
                    space: "view",
                    baseBoundary: h.boundary.map((p) => ({ ...p })),
                  });
                }}
              >
                {canSelectSvg && (
                  <polygon
                    className="cad-hit-halo"
                    points={polyPts}
                    strokeWidth={12}
                    pointerEvents="stroke"
                  />
                )}
                <polygon
                  points={polyPts}
                  fill={h.pattern === "SOLID" ? rgbaToCss(baseRgba, op) : rgbaToCss(baseRgba, Math.min(0.12, op * 0.25))}
                  fillRule="evenodd"
                  stroke={col}
                  strokeWidth={isSel ? 2 : 1}
                  pointerEvents={canSelectSvg ? "all" : "none"}
                />
                {pathD && (
                  <path
                    d={pathD}
                    fill="none"
                    stroke={col}
                    strokeWidth={0.9}
                    strokeOpacity={Math.max(0.15, Math.min(1, op + 0.4))}
                    pointerEvents="none"
                  />
                )}
              </g>
            );
          })}

        {/* 2D Sketch Entities (independent of view clip box, with wide 14px pick halos + left-click drag) */}
        {showUnclipped && doc.sketchEntities
          .filter((sk) => belongsHere(sk.viewId))
          .map((sk) => {
            const layer = doc.layers[sk.layerId];
            if (layer && (!layer.visible || layer.frozen)) return null;
            const isSel = selection?.kind === "sketch" && selection.id === sk.id;
            const dragTf = getDragTransformPx("sketch", sk.id);
            const stroke = isSel
              ? accentStroke
              : layer?.colorOverrideRgba
              ? rgbaToCss(layer.colorOverrideRgba)
              : strokeDefault;
            const strokeOp = isSel ? 1 : (sk.opacity ?? layer?.opacity ?? 1);
            const sw = Math.max(1.2, (layer?.lineweightMm ?? 0.25) * 4) + (isSel ? 1.2 : 0);
            const dash = linetypeDash(sk.linetype ?? layer?.linetype ?? "Continuous");
            const onSketchPointerDown = (e: React.PointerEvent) => {
              if (!canSelectSvg) return;
              setSelection({ kind: "sketch", id: sk.id });
              startDrag(e, {
                kind: "sketch",
                id: sk.id,
                viewId: sk.viewId,
                baseEntity: sk,
              });
            };
            const groupCls = pickableClass(isSel, Boolean(dragTf));
            if (sk.kind === "line") {
              const p0 = mPt(sk.p0.x, sk.p0.y);
              const p1 = mPt(sk.p1.x, sk.p1.y);
              return (
                <g
                  key={sk.id}
                  className={groupCls}
                  transform={dragTf}
                  pointerEvents={canSelectSvg ? "stroke" : "none"}
                  onPointerDown={onSketchPointerDown}
                >
                  {canSelectSvg && (
                    <line
                      className="cad-hit-halo"
                      x1={p0.x}
                      y1={p0.y}
                      x2={p1.x}
                      y2={p1.y}
                      strokeWidth={14}
                      pointerEvents="stroke"
                    />
                  )}
                  <line
                    x1={p0.x}
                    y1={p0.y}
                    x2={p1.x}
                    y2={p1.y}
                    stroke={stroke}
                    strokeOpacity={strokeOp}
                    strokeWidth={sw}
                    strokeDasharray={dash}
                    pointerEvents="none"
                  />
                </g>
              );
            }
            if (sk.kind === "rectangle") {
              const xMin = Math.min(sk.p0.x, sk.p1.x);
              const xMax = Math.max(sk.p0.x, sk.p1.x);
              const yMin = Math.min(sk.p0.y, sk.p1.y);
              const yMax = Math.max(sk.p0.y, sk.p1.y);
              const rectPts = mPts([
                { x: xMin, y: yMin },
                { x: xMax, y: yMin },
                { x: xMax, y: yMax },
                { x: xMin, y: yMax },
              ]);
              return (
                <g
                  key={sk.id}
                  className={groupCls}
                  transform={dragTf}
                  pointerEvents={canSelectSvg ? "stroke" : "none"}
                  onPointerDown={onSketchPointerDown}
                >
                  {canSelectSvg && (
                    <polygon
                      className="cad-hit-halo"
                      points={rectPts}
                      strokeWidth={14}
                      pointerEvents="stroke"
                    />
                  )}
                  <polygon
                    points={rectPts}
                    fill="none"
                    stroke={stroke}
                    strokeOpacity={strokeOp}
                    strokeWidth={sw}
                    strokeDasharray={dash}
                    pointerEvents="none"
                  />
                </g>
              );
            }
            if (sk.kind === "polyline") {
              const Tag = sk.closed ? "polygon" : "polyline";
              const polyPts = mPts(sk.points);
              return (
                <g
                  key={sk.id}
                  className={groupCls}
                  transform={dragTf}
                  pointerEvents={canSelectSvg ? "stroke" : "none"}
                  onPointerDown={onSketchPointerDown}
                >
                  {canSelectSvg && (
                    <Tag
                      className="cad-hit-halo"
                      points={polyPts}
                      strokeWidth={14}
                      pointerEvents="stroke"
                    />
                  )}
                  <Tag
                    points={polyPts}
                    fill="none"
                    stroke={stroke}
                    strokeOpacity={strokeOp}
                    strokeWidth={sw}
                    strokeDasharray={dash}
                    pointerEvents="none"
                  />
                </g>
              );
            }
            if (sk.kind === "circle") {
              const cp = mPt(sk.center.x, sk.center.y);
              const rPx = Math.max(1, sk.radiusMm * mPx);
              return (
                <g
                  key={sk.id}
                  className={groupCls}
                  transform={dragTf}
                  pointerEvents={canSelectSvg ? "stroke" : "none"}
                  onPointerDown={onSketchPointerDown}
                >
                  {canSelectSvg && (
                    <circle
                      className="cad-hit-halo"
                      cx={cp.x}
                      cy={cp.y}
                      r={rPx}
                      strokeWidth={14}
                      pointerEvents="stroke"
                    />
                  )}
                  <circle
                    cx={cp.x}
                    cy={cp.y}
                    r={rPx}
                    fill="none"
                    stroke={stroke}
                    strokeOpacity={strokeOp}
                    strokeWidth={sw}
                    strokeDasharray={dash}
                    pointerEvents="none"
                  />
                </g>
              );
            }
            if (sk.kind === "arc") {
              const sp = mPt(
                sk.center.x + sk.radiusMm * Math.cos(sk.startAngleRad),
                sk.center.y + sk.radiusMm * Math.sin(sk.startAngleRad)
              );
              const ep = mPt(
                sk.center.x + sk.radiusMm * Math.cos(sk.endAngleRad),
                sk.center.y + sk.radiusMm * Math.sin(sk.endAngleRad)
              );
              const rPx = Math.max(1, sk.radiusMm * mPx);
              const sweep = sk.endAngleRad - sk.startAngleRad;
              const largeArc = Math.abs(sweep) > Math.PI ? 1 : 0;
              const arcD = `M ${sp.x} ${sp.y} A ${rPx} ${rPx} 0 ${largeArc} ${sweep >= 0 ? 0 : 1} ${ep.x} ${ep.y}`;
              return (
                <g
                  key={sk.id}
                  className={groupCls}
                  transform={dragTf}
                  pointerEvents={canSelectSvg ? "stroke" : "none"}
                  onPointerDown={onSketchPointerDown}
                >
                  {canSelectSvg && (
                    <path
                      className="cad-hit-halo"
                      d={arcD}
                      strokeWidth={14}
                      pointerEvents="stroke"
                    />
                  )}
                  <path
                    d={arcD}
                    fill="none"
                    stroke={stroke}
                    strokeOpacity={strokeOp}
                    strokeWidth={sw}
                    strokeDasharray={dash}
                    pointerEvents="none"
                  />
                </g>
              );
            }
            if (sk.kind === "spline" && sk.controlPoints.length >= 2) {
              const splineD = buildSplineSvgPath(sk.controlPoints, mPt);
              return (
                <g
                  key={sk.id}
                  className={groupCls}
                  transform={dragTf}
                  pointerEvents={canSelectSvg ? "stroke" : "none"}
                  onPointerDown={onSketchPointerDown}
                >
                  {canSelectSvg && (
                    <path
                      className="cad-hit-halo"
                      d={splineD}
                      strokeWidth={14}
                      pointerEvents="stroke"
                    />
                  )}
                  <path
                    d={splineD}
                    fill="none"
                    stroke={stroke}
                    strokeOpacity={strokeOp}
                    strokeWidth={sw}
                    strokeDasharray={dash}
                    pointerEvents="none"
                  />
                </g>
              );
            }
            return null;
          })}

        {/* Center Marks & Centerlines */}
        {showUnclipped && (doc.centerMarks ?? [])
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
              mPt,
              mPx,
              mPts,
              (e) => {
                setSelection({ kind: "center_mark", id: cm.id });
                startDrag(e, { kind: "center_mark", id: cm.id, viewId: cm.viewId, basePos: cm.centerMm });
              }
            );
          })}
        {showUnclipped && (doc.centerlines ?? [])
          .filter((cl) => belongsHere(cl.viewId))
          .map((cl) => {
            const isSel = selection?.kind === "centerline" && selection.id === cl.id;
            const dragTf = getDragTransformPx("centerline", cl.id);
            return renderSymbolPrimsModel(
              cl.id,
              buildCenterlinePrimitives(cl),
              isSel ? accentStroke : "#64748b",
              isSel,
              mPt,
              mPx,
              mPts,
              (e) => {
                setSelection({ kind: "centerline", id: cl.id });
                startDrag(e, {
                  kind: "centerline",
                  id: cl.id,
                  viewId: cl.viewId,
                  baseP0: { ...cl.p0 },
                  baseP1: { ...cl.p1 },
                });
              },
              true,
              dragTf
            );
          })}

        {/* Dimensions (crisp black ink with white text halo on sheet) */}
        {showUnclipped && doc.dimensions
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
            const color = isSel ? accentStroke : isSheet ? "#0f172a" : "#38bdf8";
            return (
              <g
                key={dim.id}
                className={pickableClass(isSel, isDraggingItem("dimension", dim.id))}
                pointerEvents={canSelectSvg ? "auto" : "none"}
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
                {canSelectSvg &&
                  prim.lines.map((l, i) => {
                    const p0 = mPt(l.p0.x, l.p0.y);
                    const p1 = mPt(l.p1.x, l.p1.y);
                    return (
                      <line
                        key={`dlh-${i}`}
                        className="cad-hit-halo"
                        x1={p0.x}
                        y1={p0.y}
                        x2={p1.x}
                        y2={p1.y}
                        strokeWidth={14}
                        pointerEvents="stroke"
                      />
                    );
                  })}
                {prim.lines.map((l, i) => {
                  const p0 = mPt(l.p0.x, l.p0.y);
                  const p1 = mPt(l.p1.x, l.p1.y);
                  return (
                    <line
                      key={`dl-${i}`}
                      x1={p0.x}
                      y1={p0.y}
                      x2={p1.x}
                      y2={p1.y}
                      stroke={color}
                      strokeWidth={isSel ? 1.8 : 1.05}
                      strokeDasharray={l.dashed ? "5,3" : undefined}
                    />
                  );
                })}
                {prim.arcs.map((a, i) => {
                  const rPx = Math.max(1, a.radiusMm * mPx);
                  const sRad = (a.startDeg * Math.PI) / 180;
                  const eRad = (a.endDeg * Math.PI) / 180;
                  const sp = mPt(a.center.x + a.radiusMm * Math.cos(sRad), a.center.y + a.radiusMm * Math.sin(sRad));
                  const ep = mPt(a.center.x + a.radiusMm * Math.cos(eRad), a.center.y + a.radiusMm * Math.sin(eRad));
                  const delta = a.endDeg - a.startDeg;
                  const arcD = `M ${sp.x} ${sp.y} A ${rPx} ${rPx} 0 ${Math.abs(delta) > 180 ? 1 : 0} ${delta >= 0 ? 0 : 1} ${ep.x} ${ep.y}`;
                  return (
                    <g key={`da-${i}`}>
                      {canSelectSvg && (
                        <path className="cad-hit-halo" d={arcD} strokeWidth={14} pointerEvents="stroke" />
                      )}
                      <path
                        d={arcD}
                        fill="none"
                        stroke={color}
                        strokeWidth={isSel ? 1.8 : 1.05}
                      />
                    </g>
                  );
                })}
                {prim.polygons.map((pg, i) => (
                  <polygon key={`dp-${i}`} points={mPts(pg)} fill={color} stroke="none" />
                ))}
                {(() => {
                  const dimStyle = resolveEntityTextStyle(doc.textSettings, "dimension", dim);
                  const dimFill = isSel
                    ? accentStroke
                    : dimStyle.colorRgba !== undefined
                    ? rgbaToCss(dimStyle.colorRgba)
                    : color;
                  const dimFs = isSheet
                    ? Math.max(4, (dim.fontSizeMm ?? dimStyle.fontSizeMm) * pxPerMm)
                    : dim.fontSizeMm !== undefined
                    ? Math.max(4, dim.fontSizeMm * pxPerMm)
                    : Math.max(4, Math.min(18, prim.text.heightMm * mPx));
                  const tp = mPt(prim.text.x, prim.text.y);
                  const totalRotDeg = resolveDimensionTextAngleDeg(
                    prim.text.rotationDeg,
                    rotDeg,
                    effectiveDim
                  );
                  return (
                    <text
                      x={tp.x}
                      y={tp.y}
                      fill={dimFill}
                      stroke={isSheet ? "#ffffff" : "#0f172a"}
                      strokeWidth={isSheet ? 2.5 : 3}
                      paintOrder="stroke"
                      strokeLinejoin="round"
                      fontSize={dimFs}
                      fontWeight={dimStyle.bold ? 700 : isSheet ? 600 : 500}
                      fontStyle={dimStyle.italic ? "italic" : undefined}
                      textAnchor={
                        prim.text.align === "center"
                          ? "middle"
                          : prim.text.align === "right"
                          ? "end"
                          : "start"
                      }
                      dominantBaseline="central"
                      fontFamily={dimStyle.fontFamily}
                      transform={
                        Math.abs(totalRotDeg) > 0.1
                          ? `rotate(${-totalRotDeg} ${tp.x} ${tp.y})`
                          : undefined
                      }
                    >
                      {label}
                    </text>
                  );
                })()}
              </g>
            );
          })}

        {/* Balloons (sheet-mm scaled, filled arrowheads, double-click edits custom label) */}
        {showUnclipped && doc.balloons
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
            const lp = mPt(b.leaderTargetMm.x, b.leaderTargetMm.y);
            const bp = mPt(cxMm, cyMm);
            const lx = lp.x;
            const ly = lp.y;
            const bx = bp.x;
            const by = bp.y;
            const r = isSheet ? Math.max(8, Math.min(22, 4.2 * pxPerMm)) : 11;
            const dx = bx - lx;
            const dy = by - ly;
            const dist = Math.hypot(dx, dy);
            const ux = dist > 1e-3 ? dx / dist : 1;
            const uy = dist > 1e-3 ? dy / dist : 0;
            const ex = dist > r ? bx - ux * r : bx;
            const ey = dist > r ? by - uy * r : by;
            const ah = Math.max(6, Math.min(11, r * 0.72));
            const aw = ah * 0.36;
            const nx = -uy;
            const ny = ux;
            const displayLabel = b.customLabel ?? String(b.itemNumber);
            return (
              <g
                key={b.id}
                className={pickableClass(isSel, isDraggingItem("balloon", b.id))}
                pointerEvents={canSelectSvg ? "auto" : "none"}
                onPointerDown={(e) => {
                  setSelection({ kind: "balloon", id: b.id });
                  startDrag(e, {
                    kind: "balloon",
                    id: b.id,
                    viewId: b.viewId,
                    basePos: b.bubbleCenterMm,
                  });
                }}
                onDoubleClick={(e) => {
                  if (!canSelectSvg) return;
                  e.stopPropagation();
                  const next = window.prompt("Balloon label:", displayLabel);
                  if (next !== null && next.trim() !== "") {
                    const clean = next.trim();
                    updateBalloon(b.id, {
                      customLabel: clean,
                      ...(/^\d+$/.test(clean) ? { itemNumber: Number.parseInt(clean, 10) } : {}),
                    });
                  }
                }}
              >
                {canSelectSvg && (
                  <line
                    className="cad-hit-halo"
                    x1={lx}
                    y1={ly}
                    x2={ex}
                    y2={ey}
                    strokeWidth={14}
                    pointerEvents="stroke"
                  />
                )}
                <line x1={lx} y1={ly} x2={ex} y2={ey} stroke={color} strokeWidth={isSel ? 1.8 : 1.2} />
                {b.leaderStyle === "dot" ? (
                  <circle cx={lx} cy={ly} r={Math.max(2.5, r * 0.22)} fill={color} />
                ) : b.leaderStyle !== "none" && dist > 1 ? (
                  <polygon
                    points={`${lx.toFixed(1)},${ly.toFixed(1)} ${(lx + ux * ah + nx * aw).toFixed(1)},${(ly + uy * ah + ny * aw).toFixed(1)} ${(lx + ux * ah - nx * aw).toFixed(1)},${(ly + uy * ah - ny * aw).toFixed(1)}`}
                    fill={color}
                  />
                ) : null}
                {b.shape === "triangle" ? (
                  <polygon
                    points={`${bx},${by - r * 1.2} ${bx - r * 1.1},${by + r * 0.85} ${bx + r * 1.1},${by + r * 0.85}`}
                    fill={isSheet ? "#ffffff" : "#0f172a"}
                    stroke={color}
                    strokeWidth={1.5}
                  />
                ) : b.shape === "hexagon" ? (
                  <polygon
                    points={Array.from({ length: 6 }, (_, i) => {
                      const a = (Math.PI / 3) * i;
                      return `${bx + r * 1.1 * Math.cos(a)},${by + r * 1.1 * Math.sin(a)}`;
                    }).join(" ")}
                    fill={isSheet ? "#ffffff" : "#0f172a"}
                    stroke={color}
                    strokeWidth={1.5}
                  />
                ) : (
                  <circle
                    cx={bx}
                    cy={by}
                    r={r}
                    fill={isSheet ? "#ffffff" : "#0f172a"}
                    stroke={color}
                    strokeWidth={1.5}
                  />
                )}
                {b.shape === "split_circle" && (
                  <line x1={bx - r} y1={by} x2={bx + r} y2={by} stroke={color} strokeWidth={1.0} />
                )}
                {(() => {
                  const balStyle = resolveEntityTextStyle(doc.textSettings, "balloon", b);
                  const balFill = isSel
                    ? accentStroke
                    : balStyle.colorRgba !== undefined
                    ? rgbaToCss(balStyle.colorRgba)
                    : color;
                  const balFs = isSheet
                    ? Math.max(4, (b.fontSizeMm ?? balStyle.fontSizeMm) * pxPerMm)
                    : b.fontSizeMm !== undefined
                    ? Math.max(4, b.fontSizeMm * pxPerMm)
                    : Math.max(4, Math.min(13, r * 0.88));
                  return (
                    <>
                      <text
                        x={bx}
                        y={b.shape === "split_circle" ? by - r * 0.35 : by}
                        fill={balFill}
                        fontSize={balFs}
                        fontWeight={balStyle.bold ? 700 : 500}
                        fontStyle={balStyle.italic ? "italic" : undefined}
                        textAnchor="middle"
                        dominantBaseline="central"
                        fontFamily={balStyle.fontFamily}
                      >
                        {displayLabel}
                      </text>
                      {b.shape === "split_circle" && (
                        <text
                          x={bx}
                          y={by + r * 0.42}
                          fill={balFill}
                          fontSize={Math.max(6.5, balFs * 0.74)}
                          fontWeight={balStyle.bold ? 600 : 400}
                          fontStyle={balStyle.italic ? "italic" : undefined}
                          textAnchor="middle"
                          dominantBaseline="central"
                          fontFamily={balStyle.fontFamily}
                        >
                          {b.quantity ?? 1}
                        </text>
                      )}
                    </>
                  );
                })()}
              </g>
            );
          })}

        {/* Derived View Callouts on Parent View (black technical ink + zone refs on sheet) */}
        {showUnclipped && vid !== undefined &&
          doc.views
            .filter((v) => v.parentViewId === vid && !v.suppressed)
            .map((cv) => {
              const calloutCol = isSheet ? "#0f172a" : "#f97316";
              const detailCol = isSheet ? "#0f172a" : "#a855f7";
              let childZone = "";
              if (isSheet && sheetLayout && activeSheet && cv.showZoneRef !== false) {
                const cRect = previewRects.get(cv.id);
                if (cRect) {
                  const tb = activeSheet.titleBlock;
                  childZone = getSheetZoneRef(
                    sheetLayout,
                    { x: cRect.x + cRect.width * 0.5, y: cRect.y + cRect.height * 0.5 },
                    tb.zoneColumns,
                    tb.zoneRows,
                    tb.reverseZoneColumns,
                    tb.bottomToTopZoneRows
                  );
                }
              }
              const baseCalloutOff = cv.calloutLabelOffsetMm ?? { x: 0, y: 0 };
              const isDraggingCallout =
                dragState?.target.kind === "callout_label" && dragState.target.viewId === cv.id;
              const calloutOffX = baseCalloutOff.x + (isDraggingCallout ? dragState.dxSheetMm : 0);
              const calloutOffY = baseCalloutOff.y + (isDraggingCallout ? dragState.dySheetMm : 0);
              const calloutDxPx = calloutOffX * pxPerMm;
              const calloutDyPx = -calloutOffY * pxPerMm;
              const startCalloutLabelDrag = (e: React.PointerEvent) => {
                if (!canSelectSvg || e.button !== 0) return;
                e.stopPropagation();
                setActiveView(cv.id);
                setSelection({ kind: "view", id: cv.id });
                startDrag(e, { kind: "callout_label", viewId: cv.id, baseOffset: baseCalloutOff });
              };

              if (cv.cuttingPlanePolyline && cv.cuttingPlanePolyline.length >= 2) {
                const g = buildSectionCalloutGeometry(
                  cv.cuttingPlanePolyline,
                  cv.label ?? "A",
                  cv.sectionFlip
                );
                return (
                  <g key={`sec-call-${cv.id}`} pointerEvents="none">
                    {g.lines.map((l, i) => {
                      const p0 = mPt(l.p0.x, l.p0.y);
                      const p1 = mPt(l.p1.x, l.p1.y);
                      return (
                        <line
                          key={i}
                          x1={p0.x}
                          y1={p0.y}
                          x2={p1.x}
                          y2={p1.y}
                          stroke={calloutCol}
                          strokeWidth={l.thick ? 3 : 1.25}
                          strokeDasharray={l.dashed ? "10,5,3,5" : undefined}
                        />
                      );
                    })}
                    {g.arrows.map((pg, i) => (
                      <polygon key={i} points={mPts(pg)} fill={calloutCol} />
                    ))}
                    {g.labels.map((lb, i) => {
                      const lp = mPt(lb.x, lb.y);
                      return (
                        <text
                          key={i}
                          className="callout-label-handle"
                          x={lp.x + calloutDxPx}
                          y={lp.y + calloutDyPx}
                          fill={calloutCol}
                          stroke={isSheet ? "#ffffff" : undefined}
                          strokeWidth={isSheet ? 2.5 : undefined}
                          paintOrder={isSheet ? "stroke" : undefined}
                          fontSize={11}
                          fontWeight={700}
                          textAnchor="middle"
                          fontFamily={generalFontFamily}
                          pointerEvents={canSelectSvg ? "auto" : "none"}
                          style={{ cursor: isDraggingCallout ? "grabbing" : canSelectSvg ? "move" : "default" }}
                          onPointerDown={startCalloutLabelDrag}
                        >
                          {childZone ? `${lb.text} / ${childZone}` : lb.text}
                        </text>
                      );
                    })}
                  </g>
                );
              }
              if (cv.kind === "detail" && cv.detailCenterMm && cv.detailRadiusMm) {
                const d = buildDetailCalloutGeometry(
                  cv.detailCenterMm,
                  cv.detailRadiusMm,
                  cv.label ?? "B"
                );
                const detLabel = isSheet
                  ? (childZone ? `${cv.label ?? "B"} / ${childZone}` : (cv.label ?? "B"))
                  : d.label.text;
                const dc = mPt(d.center.x, d.center.y);
                const dl0 = mPt(d.leaderLine.p0.x, d.leaderLine.p0.y);
                const dl1 = mPt(d.leaderLine.p1.x, d.leaderLine.p1.y);
                const dlb = mPt(d.label.x, d.label.y);
                return (
                  <g key={`det-call-${cv.id}`} pointerEvents="none">
                    <circle
                      cx={dc.x}
                      cy={dc.y}
                      r={Math.max(4, d.radiusMm * mPx)}
                      fill="none"
                      stroke={detailCol}
                      strokeWidth={1.4}
                      strokeDasharray={isSheet ? "5,3" : "6,4"}
                    />
                    <line
                      x1={dl0.x}
                      y1={dl0.y}
                      x2={dl1.x}
                      y2={dl1.y}
                      stroke={detailCol}
                      strokeWidth={1.2}
                    />
                    <text
                      className="callout-label-handle"
                      x={dlb.x + calloutDxPx}
                      y={dlb.y + calloutDyPx}
                      fill={detailCol}
                      stroke={isSheet ? "#ffffff" : undefined}
                      strokeWidth={isSheet ? 2.5 : undefined}
                      paintOrder={isSheet ? "stroke" : undefined}
                      fontSize={10.5}
                      fontWeight={700}
                      fontFamily={generalFontFamily}
                      pointerEvents={canSelectSvg ? "auto" : "none"}
                      style={{ cursor: isDraggingCallout ? "grabbing" : canSelectSvg ? "move" : "default" }}
                      onPointerDown={startCalloutLabelDrag}
                    >
                      {detLabel}
                    </text>
                  </g>
                );
              }
              return null;
            })}

        {/* Clipped: Break View zigzag lines */}
        {showClipped && view?.breakAxis && view.breakIntervals && view.breakIntervals.length > 0 && bbox && (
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
                stroke={isSheet ? "#0f172a" : "#eab308"}
                strokeWidth={1.6}
              />
            ))}
          </g>
        )}

        {/* Unclipped: GD&T, Datum Tags, Surface Finish & Weld Symbols */}
        {showUnclipped && (doc.gdtFrames ?? [])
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
              mPt,
              mPx,
              mPts,
              (e) => {
                setSelection({ kind: "gdt", id: frame.id });
                startDrag(e, { kind: "gdt", id: frame.id, viewId: frame.viewId, basePos: frame.positionMm });
              }
            );
          })}
        {showUnclipped && (doc.datumTags ?? [])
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
              mPt,
              mPx,
              mPts,
              (e) => {
                setSelection({ kind: "datum", id: tag.id });
                startDrag(e, { kind: "datum", id: tag.id, viewId: tag.viewId, basePos: tag.positionMm });
              }
            );
          })}
        {showUnclipped && (doc.surfaceFinishes ?? [])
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
              mPt,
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
        {showUnclipped && (doc.weldSymbols ?? [])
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
              mPt,
              mPx,
              mPts,
              (e) => {
                setSelection({ kind: "weld", id: ws.id });
                startDrag(e, { kind: "weld", id: ws.id, viewId: ws.viewId, basePos: ws.positionMm });
              }
            );
          })}

        {/* Active Tool Live Preview Annotations (Model Space) */}
        {showUnclipped &&
          (!view || view.id === (toolTargetViewId ?? activeView?.id)) &&
          previewAnnotations
            .filter((pa) => pa.space !== "sheet")
            .map((pa, i) => {
            const stroke = rgbaToCss(pa.rgba);
            if (pa.kind === "circle") {
              const cp = mPt(pa.center.x, pa.center.y);
              return (
                <circle
                  key={`pa-${i}`}
                  cx={cp.x}
                  cy={cp.y}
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
              const tp = mPt(pa.positionMm.x, pa.positionMm.y);
              return (
                <text
                  key={`pa-${i}`}
                  x={tp.x}
                  y={tp.y}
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
              const sp = mPt(
                pa.center.x + pa.radiusMm * Math.cos(pa.startAngleRad),
                pa.center.y + pa.radiusMm * Math.sin(pa.startAngleRad)
              );
              const ep = mPt(
                pa.center.x + pa.radiusMm * Math.cos(pa.endAngleRad),
                pa.center.y + pa.radiusMm * Math.sin(pa.endAngleRad)
              );
              const sweep = pa.endAngleRad - pa.startAngleRad;
              const largeArc = Math.abs(sweep) > Math.PI ? 1 : 0;
              return (
                <path
                  key={`pa-${i}`}
                  d={`M ${sp.x} ${sp.y} A ${rPx} ${rPx} 0 ${largeArc} ${sweep >= 0 ? 0 : 1} ${ep.x} ${ep.y}`}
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

  const tbDragDelta: Point2DMm =
    dragState?.target.kind === "title_block" && dragState.target.sheetId === activeSheet?.id
      ? { x: dragState.dxSheetMm, y: dragState.dySheetMm }
      : { x: 0, y: 0 };
  const tbDragDxPx = tbDragDelta.x * pxPerMm;
  const tbDragDyPx = -tbDragDelta.y * pxPerMm;
  const isTbSelected =
    Boolean(activeSheet) &&
    ((selection?.kind === "title_block" && selection.id === activeSheet!.id) ||
      titleBlockEditMode);

  const commitInlineTbField = (fieldIdx: number, nextText: string) => {
    if (!activeSheet) return;
    const prevFields = activeSheet.titleBlock.fields;
    if (!prevFields[fieldIdx] || prevFields[fieldIdx].templateText === nextText) return;
    const nextFields = prevFields.map((f, i) =>
      i === fieldIdx ? { ...f, templateText: nextText } : f
    );
    updateTitleBlock(activeSheet.id, { fields: nextFields });
  };

  const renderTitleBlockGroup = () => {
    if (!isSheet || !sheetLayout || !activeSheet) return null;
    const tb = activeSheet.titleBlock;
    const trRect = sheetLayout.titleBlockRect;
    const tbSX = toSx(trRect.x);
    const tbSY = toSy(trRect.y + trRect.height);
    const tbSW = Math.max(1, trRect.width * pxPerMm);
    const tbSH = Math.max(1, trRect.height * pxPerMm);
    const gripW = Math.max(92, Math.min(138, tbSW * 0.42));
    const gripH = 20;
    const gripX = tbSX + Math.max(4, Math.min(tbSW - gripW - 4, tbSW * 0.5 - gripW * 0.5));
    const gripY = tbSY - gripH - 3;

    return (
      <g
        className="title-block-interactive-group"
        transform={
          tbDragDxPx !== 0 || tbDragDyPx !== 0
            ? `translate(${tbDragDxPx}, ${tbDragDyPx})`
            : undefined
        }
        pointerEvents={canSelectSvg || titleBlockEditMode ? "auto" : "none"}
        style={{
          cursor:
            dragState?.target.kind === "title_block"
              ? "grabbing"
              : titleBlockEditMode
              ? "grab"
              : canSelectSvg
              ? "pointer"
              : "default",
        }}
        onPointerDown={(e) => {
          if (!canSelectSvg && !titleBlockEditMode) return;
          if (e.button !== 0) return;
          setSelection({ kind: "title_block", id: activeSheet.id });
          if (titleBlockEditMode) {
            startDrag(e, {
              kind: "title_block",
              sheetId: activeSheet.id,
              baseOffset: { x: tb.offsetXMm ?? 0, y: tb.offsetYMm ?? 0 },
            });
          } else {
            e.stopPropagation();
          }
        }}
        onDoubleClick={(e) => {
          if (!canSelectSvg) return;
          e.stopPropagation();
          enterTitleBlockEditMode();
        }}
      >
        {!sheetLayout.omitTitleBlockOuterRect && (
          <rect
            x={tbSX}
            y={tbSY}
            width={tbSW}
            height={tbSH}
            fill="#ffffff"
            stroke="#0f172a"
            strokeWidth={1.6}
          />
        )}
        {sheetLayout.titleBlockRects.map((tr, i) => (
          <rect
            key={`tr-${i}`}
            x={toSx(tr.x)}
            y={toSy(tr.y + tr.height)}
            width={tr.width * pxPerMm}
            height={tr.height * pxPerMm}
            fill={tr.fillRgba ? rgbaToCss(tr.fillRgba) : "#ffffff"}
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
              pointerEvents="none"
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
        {sheetLayout.titleBlockLogoImage && (() => {
          const { box, dataUrl, opacity, preserveAspect } = sheetLayout.titleBlockLogoImage;
          return (
            <image
              href={dataUrl}
              x={toSx(box.x)}
              y={toSy(box.y + box.height)}
              width={Math.max(1, box.width * pxPerMm)}
              height={Math.max(1, box.height * pxPerMm)}
              opacity={opacity}
              preserveAspectRatio={preserveAspect ? "xMidYMid meet" : "none"}
              pointerEvents="none"
            />
          );
        })()}
        {sheetLayout.titleBlockLogoImage2 && (() => {
          const { box, dataUrl, opacity, preserveAspect } = sheetLayout.titleBlockLogoImage2;
          return (
            <image
              href={dataUrl}
              x={toSx(box.x)}
              y={toSy(box.y + box.height)}
              width={Math.max(1, box.width * pxPerMm)}
              height={Math.max(1, box.height * pxPerMm)}
              opacity={opacity}
              preserveAspectRatio={preserveAspect ? "xMidYMid meet" : "none"}
              pointerEvents="none"
            />
          );
        })()}
        <g pointerEvents="none">
          {sheetLayout.titleBlockTexts.map((tt, i) => {
            if (!tt.label && !tt.text.trim()) return null;
            const anchor =
              tt.align === "center" ? "middle" : tt.align === "right" ? "end" : "start";
            const tbStyle = resolveEntityTextStyle(doc.textSettings, "titleBlock", {
              textStylePresetId: tt.textStylePresetId,
              fontFamily: tt.fontFamily ?? tb.defaultFontFamily,
              bold: tt.bold,
              italic: tt.italic,
            });
            const fs = Math.max(1.2, tt.heightMm * pxPerMm);
            const labelFs = Math.max(0.8, 1.5 * pxPerMm);
            const lines = tt.text.replace(/\r\n/g, "\n").split("\n");
            const stepMm = tt.heightMm * 1.55;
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
                    fontFamily={tbStyle.fontFamily}
                  >
                    {tt.label}
                  </text>
                )}
                {lines.map((ln, li) =>
                  !ln ? null : (
                    <text
                      key={`tt-${i}-${li}`}
                      x={toSx(tt.x)}
                      y={toSy(tt.y - li * stepMm)}
                      fill={
                        tt.rgba
                          ? rgbaToCss(tt.rgba)
                          : tbStyle.colorRgba !== undefined
                          ? rgbaToCss(tbStyle.colorRgba)
                          : "#0f172a"
                      }
                      fontSize={fs}
                      textAnchor={anchor}
                      fontFamily={tbStyle.fontFamily}
                      fontWeight={tbStyle.bold ? 700 : 400}
                      fontStyle={tbStyle.italic ? "italic" : undefined}
                    >
                      {ln}
                    </text>
                  )
                )}
              </g>
            );
          })}
        </g>

        {/* Interactive per-field hitboxes while in Fusion-style edit mode */}
        {titleBlockEditMode &&
          sheetLayout.titleBlockFields.map((fld) => {
            const isEditing = editingTitleBlockFieldIndex === fld.index;
            const isHov = hoveredTbFieldIdx === fld.index;
            return (
              <rect
                key={`tbf-${fld.index}-${fld.key}`}
                data-tb-field-key={fld.key}
                className={`tb-sheet-field-hit${isEditing ? " active" : isHov ? " hover" : ""}`}
                x={toSx(fld.box.x)}
                y={toSy(fld.box.y + fld.box.height)}
                width={Math.max(4, fld.box.width * pxPerMm)}
                height={Math.max(4, fld.box.height * pxPerMm)}
                onPointerEnter={() => setHoveredTbFieldIdx(fld.index)}
                onPointerLeave={() =>
                  setHoveredTbFieldIdx((prev) => (prev === fld.index ? null : prev))
                }
                onPointerDown={(e) => {
                  e.stopPropagation();
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  setEditingTitleBlockFieldIndex(fld.index);
                }}
              >
                <title>
                  {fld.key}
                  {fld.resolvedText ? `: ${fld.resolvedText}` : " — click to edit"}
                </title>
              </rect>
            );
          })}

        {/* Selection / Edit outline & draggable Move Title Block grip */}
        {isTbSelected && (
          <g className="tb-selection-chrome">
            <rect
              x={tbSX - 1}
              y={tbSY - 1}
              width={tbSW + 2}
              height={tbSH + 2}
              fill="none"
              stroke="#0284c7"
              strokeWidth={titleBlockEditMode ? 2.2 : 1.6}
              strokeDasharray={titleBlockEditMode ? undefined : "6,3"}
              pointerEvents="none"
            />
            <g
              className="tb-move-handle"
              data-testid="tb-move-handle"
              style={{
                cursor: dragState?.target.kind === "title_block" ? "grabbing" : "grab",
              }}
              onPointerDown={(e) => {
                startDrag(e, {
                  kind: "title_block",
                  sheetId: activeSheet.id,
                  baseOffset: { x: tb.offsetXMm ?? 0, y: tb.offsetYMm ?? 0 },
                });
              }}
            >
              <rect
                x={gripX}
                y={gripY}
                width={gripW}
                height={gripH}
                rx={4}
                fill="#0284c7"
                stroke="#ffffff"
                strokeWidth={1.2}
              />
              <text
                x={gripX + gripW * 0.5}
                y={gripY + gripH * 0.5}
                fill="#ffffff"
                fontSize={10.5}
                fontWeight={600}
                textAnchor="middle"
                dominantBaseline="central"
                fontFamily="system-ui, -apple-system, sans-serif"
                pointerEvents="none"
              >
                ✥ Move Title Block
              </text>
            </g>
          </g>
        )}
      </g>
    );
  };

  const editingTbField =
    isSheet && titleBlockEditMode && editingTitleBlockFieldIndex !== null && sheetLayout
      ? sheetLayout.titleBlockFields.find((f) => f.index === editingTitleBlockFieldIndex) ?? null
      : null;

  return (
    <>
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
            const isCircularDetail = sv.kind === "detail" && sv.detailBoundaryStyle !== "rectangle";
            if (isCircularDetail) {
              const cx = vr.x + vr.width * 0.5;
              const cy = vr.y + vr.height * 0.5;
              const rad = Math.min(vr.width, vr.height) * 0.5;
              return (
                <clipPath key={`clip-${sv.id}`} id={`vp-clip-${sv.id}`}>
                  <circle cx={toSx(cx)} cy={toSy(cy)} r={Math.max(1, rad * pxPerMm)} />
                </clipPath>
              );
            }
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
          {sheetLayout.zoneOuterFrameRect && (
            <rect
              x={toSx(sheetLayout.zoneOuterFrameRect.x)}
              y={toSy(sheetLayout.zoneOuterFrameRect.y + sheetLayout.zoneOuterFrameRect.height)}
              width={sheetLayout.zoneOuterFrameRect.width * pxPerMm}
              height={sheetLayout.zoneOuterFrameRect.height * pxPerMm}
              fill="none"
              stroke="#0f172a"
              strokeWidth={lwPx(0.5, 1.2)}
            />
          )}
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

          {/* Modular Right-Hand Column Sections (clickable to edit/rename/remove) */}
          {sheetLayout.rightColumnSections && sheetLayout.rightColumnSections.length > 0 && (
            <g>
              {sheetLayout.rightColumnSections.map((sec) => {
                const isSel =
                  selection?.kind === "title_block_section" && selection.id === sec.id;
                const tbStyle = resolveEntityTextStyle(doc.textSettings, "titleBlock", {
                  fontFamily: activeSheet?.titleBlock.defaultFontFamily,
                });
                return (
                  <g
                    key={`rcol-${sec.id}`}
                    data-column-section-id={sec.id}
                    pointerEvents={canSelectSvg ? "auto" : "none"}
                    style={{ cursor: canSelectSvg ? "pointer" : "default" }}
                    onClick={(e) => {
                      e.stopPropagation();
                      useViewportStore
                        .getState()
                        .setSelection({ kind: "title_block_section", id: sec.id });
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      useViewportStore
                        .getState()
                        .setSelection({ kind: "title_block_section", id: sec.id });
                      onDoubleClickTitleBlock?.();
                    }}
                  >
                    <rect
                      x={toSx(sec.box.x)}
                      y={toSy(sec.box.y + sec.box.height)}
                      width={sec.box.width * pxPerMm}
                      height={sec.box.height * pxPerMm}
                      fill="#ffffff"
                      stroke={isSel ? "#0284c7" : "#0f172a"}
                      strokeWidth={isSel ? 2.0 : lwPx(0.45, 1.3)}
                    />
                    {sec.headerRect && (
                      <rect
                        x={toSx(sec.headerRect.x)}
                        y={toSy(sec.headerRect.y + sec.headerRect.height)}
                        width={sec.headerRect.width * pxPerMm}
                        height={sec.headerRect.height * pxPerMm}
                        fill={isSel ? "#e0f2fe" : "#f8fafc"}
                        stroke={isSel ? "#0284c7" : "#0f172a"}
                        strokeWidth={isSel ? 1.6 : lwPx(0.35, 1.1)}
                      />
                    )}
                    {sec.headerText && (
                      <text
                        x={toSx(sec.headerText.x)}
                        y={toSy(sec.headerText.y)}
                        fill={isSel ? "#0369a1" : "#0f172a"}
                        fontSize={Math.max(2.0, sec.headerText.heightMm * pxPerMm)}
                        textAnchor="middle"
                        dominantBaseline="central"
                        fontWeight={600}
                        fontFamily={sec.headerText.fontFamily ?? tbStyle.fontFamily}
                      >
                        {sec.headerText.text}
                      </text>
                    )}
                    {sec.bodyLines.map((bl, bi) => (
                      <text
                        key={`rcol-b-${sec.id}-${bi}`}
                        x={toSx(bl.x)}
                        y={toSy(bl.y)}
                        fill="#0f172a"
                        fontSize={Math.max(1.5, bl.heightMm * pxPerMm)}
                        textAnchor="start"
                        fontFamily={bl.fontFamily ?? tbStyle.fontFamily}
                      >
                        {bl.text}
                      </text>
                    ))}
                  </g>
                );
              })}
            </g>
          )}

          {/* Custom Title Block container (elevated above dimming veil when editing in-place) */}
          {!titleBlockEditMode && renderTitleBlockGroup()}
        </g>
      )}

      {/* Pass 1: Per-View Clipped Geometry (hatches / section cut-loops ONLY) */}
      {isSheet &&
        sheetViews.map((sv) => (
          <g key={`vp-clip-layer-${sv.id}`} clipPath={`url(#vp-clip-${sv.id})`}>
            {renderViewContent(sv, "clipped")}
          </g>
        ))}

      {/* Dashed Alignment Guide Lines While Dragging Views */}
      {isSheet &&
        activeAlignGuides.map((g, gi) => (
          <line
            key={`align-guide-${gi}`}
            x1={toSx(g.p0.x)}
            y1={toSy(g.p0.y)}
            x2={toSx(g.p1.x)}
            y2={toSy(g.p1.y)}
            stroke="#0284c7"
            strokeWidth={1.5}
            strokeDasharray="6,4"
            pointerEvents="none"
          />
        ))}

      {/* Sheet-Space Tool Preview Annotations (Section / Detail / Projected placement ghosts) */}
      {previewAnnotations
        .filter((pa) => pa.space === "sheet")
        .map((pa, i) => {
          const stroke = rgbaToCss(pa.rgba);
          if (pa.kind === "circle") {
            return (
              <circle
                key={`spa-${i}`}
                cx={toSx(pa.center.x)}
                cy={toSy(pa.center.y)}
                r={Math.max(2, pa.radiusMm * pxPerMm)}
                fill="rgba(15,23,42,0.06)"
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
                key={`spa-${i}`}
                points={pa.points.map((p) => `${toSx(p.x).toFixed(1)},${toSy(p.y).toFixed(1)}`).join(" ")}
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
                key={`spa-${i}`}
                x={toSx(pa.positionMm.x)}
                y={toSy(pa.positionMm.y)}
                fill={stroke}
                fontSize={Math.max(9, (pa.fontSizeMm ?? 3.5) * pxPerMm)}
                fontWeight={700}
                textAnchor="middle"
                dominantBaseline="central"
                fontFamily="Inter, -apple-system, BlinkMacSystemFont, sans-serif"
                pointerEvents="none"
              >
                {pa.text}
              </text>
            );
          }
          return null;
        })}

      {/* Sheet-Mode Circular Detail Borders, Hover-Only View Frames, 2-Line Captions & Handles */}
      {isSheet &&
        sheetLayout &&
        sheetViews.map((sv) => {
          const vr = previewRects.get(sv.id) ?? sheetLayout.viewportRect;
          const isAct = sv.id === activeView?.id;
          const isSel = selection?.kind === "view" && selection.id === sv.id;
          const isHov = sv.id === hoveredViewId;
          const isCircularDetail = sv.kind === "detail" && sv.detailBoundaryStyle !== "rectangle";
          const showChrome = isHov || isAct || isSel;
          const showBorder = sv.showBorder === true || showChrome;
          const showLabel = sv.showLabel !== false;
          const sx = toSx(vr.x);
          const syTop = toSy(vr.y + vr.height);
          const wPx = vr.width * pxPerMm;
          const hPx = vr.height * pxPerMm;
          const cxSheet = vr.x + vr.width * 0.5;
          const cySheet = vr.y + vr.height * 0.5;
          const rSheet = Math.min(vr.width, vr.height) * 0.5;
          const isDraggingThis = dragState?.target.kind === "view" && dragState.target.viewId === sv.id;

          const captionLine1 =
            sv.kind === "detail"
              ? `DETAIL ${sv.label ?? ""}`.trim()
              : sv.kind.startsWith("section")
              ? `SECTION ${sv.label ?? "A"}-${sv.label ?? "A"}`
              : (sv.name || sv.label || "VIEW").toUpperCase();
          let zoneSuffix = "";
          if (sv.showZoneRef !== false && sv.parentViewId !== undefined && activeSheet) {
            const pRect = previewRects.get(sv.parentViewId);
            if (pRect) {
              const tb = activeSheet.titleBlock;
              const pView = doc.views.find((v) => v.id === sv.parentViewId);
              const pSnap = pView ? geometryStore.getViewSnapshot(pView.id) : undefined;
              let refPt = { x: pRect.x + pRect.width * 0.5, y: pRect.y + pRect.height * 0.5 };
              if (pView && pSnap) {
                const pVt = computeSheetViewportTransform(sheetLayout, pView, pSnap.bbox2d, pRect);
                const pPivot = getViewPivotMm(pView, pSnap.bbox2d);
                const pRot = pView.rotationDeg ?? 0;
                if (sv.kind === "detail" && sv.detailCenterMm) {
                  refPt = modelToSheetPoint(sv.detailCenterMm, pVt, pPivot, pRot);
                } else if (sv.cuttingPlanePolyline && sv.cuttingPlanePolyline.length >= 2) {
                  const p0 = sv.cuttingPlanePolyline[0];
                  const p1 = sv.cuttingPlanePolyline[sv.cuttingPlanePolyline.length - 1];
                  refPt = modelToSheetPoint(
                    { x: 0.5 * (p0.x + p1.x), y: 0.5 * (p0.y + p1.y) },
                    pVt,
                    pPivot,
                    pRot
                  );
                }
              }
              const zr = getSheetZoneRef(
                sheetLayout,
                refPt,
                tb.zoneColumns,
                tb.zoneRows,
                tb.reverseZoneColumns,
                tb.bottomToTopZoneRows
              );
              if (zr) zoneSuffix = ` / ${zr}`;
            }
          }
          const captionLine2 = `SCALE ${formatScaleRatio(sv.scale).replace(":", "/")}${zoneSuffix}`;
          const baseLabelOff = sv.labelOffsetMm ?? { x: 0, y: 0 };
          const isDraggingLabel =
            dragState?.target.kind === "view_label" && dragState.target.viewId === sv.id;
          const labelOffX = baseLabelOff.x + (isDraggingLabel ? dragState.dxSheetMm : 0);
          const labelOffY = baseLabelOff.y + (isDraggingLabel ? dragState.dySheetMm : 0);
          const capXMm = cxSheet + labelOffX;
          const capYMm = (isCircularDetail ? cySheet - rSheet - 5.0 : vr.y - 5.0) + labelOffY;
          const capX = toSx(capXMm);
          const capY = toSy(capYMm);
          const line1Fs = Math.max(4.5, 3.2 * pxPerMm);
          const line2Fs = Math.max(4, 2.4 * pxPerMm);
          const line2Dy = Math.max(5.5, 3.8 * pxPerMm);
          const hitW = Math.max(
            44,
            Math.max(captionLine1.length * line1Fs * 0.62, captionLine2.length * line2Fs * 0.56) + 12
          );
          const hitTop = capY - line1Fs - 2;
          const hitH = line1Fs + line2Dy + line2Fs * 0.35 + 8;

          const startViewDrag = (e: React.PointerEvent) => {
            if (!canSelectSvg || e.button !== 0) return;
            setActiveView(sv.id);
            setSelection({ kind: "view", id: sv.id });
            startDrag(e, { kind: "view", viewId: sv.id, baseRect: vr });
          };
          const startViewLabelDrag = (e: React.PointerEvent) => {
            if (!canSelectSvg || e.button !== 0) return;
            e.stopPropagation();
            setActiveView(sv.id);
            setSelection({ kind: "view", id: sv.id });
            startDrag(e, { kind: "view_label", viewId: sv.id, baseOffset: baseLabelOff });
          };

          const handles: Array<{ key: "nw" | "ne" | "sw" | "se"; cx: number; cy: number; cursor: string }> = [
            { key: "nw", cx: sx, cy: syTop, cursor: "nwse-resize" },
            { key: "ne", cx: sx + wPx, cy: syTop, cursor: "nesw-resize" },
            { key: "sw", cx: sx, cy: syTop + hPx, cursor: "nesw-resize" },
            { key: "se", cx: sx + wPx, cy: syTop + hPx, cursor: "nwse-resize" },
          ];

          return (
            <g key={`vframe-${sv.id}`} className="view-frame-group">
              {/* Crisp solid circular boundary for Detail views */}
              {isCircularDetail && (
                <circle
                  cx={toSx(cxSheet)}
                  cy={toSy(cySheet)}
                  r={Math.max(4, rSheet * pxPerMm)}
                  fill="none"
                  stroke="#0f172a"
                  strokeWidth={1.6}
                  pointerEvents={canSelectSvg ? "stroke" : "none"}
                  style={{ cursor: isDraggingThis ? "grabbing" : "grab" }}
                  onPointerDown={startViewDrag}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onEditView?.(sv.id);
                  }}
                />
              )}
              {isSheet &&
                sv.kind === "detail" &&
                Boolean(doc.cachePath) &&
                (() => {
                  const dSnap = geometryStore.getViewSnapshot(sv.id);
                  const hasSegs = Boolean(dSnap && dSnap.segmentCount > 0);
                  const hasTris = Boolean(
                    dSnap?.shadedMesh && dSnap.shadedMesh.triangleCount > 0
                  );
                  if (hasSegs || hasTris) return null;
                  return (
                    <text
                      x={toSx(cxSheet)}
                      y={toSy(cySheet)}
                      fill="#64748b"
                      fontSize={Math.max(8, Math.min(12, rSheet * pxPerMm * 0.28))}
                      fontWeight={500}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontFamily="Inter, -apple-system, BlinkMacSystemFont, sans-serif"
                      pointerEvents="none"
                    >
                      Empty — click Re-project
                    </text>
                  );
                })()}
              {showBorder && (!isCircularDetail || isAct || isSel) && (
                <rect
                  x={sx}
                  y={syTop}
                  width={Math.max(0, wPx)}
                  height={Math.max(0, hPx)}
                  fill="none"
                  stroke={isAct || isSel ? "#0284c7" : "#94a3b8"}
                  strokeDasharray={isAct || isSel ? "7,4" : "4,4"}
                  strokeWidth={isAct || isSel ? 1.3 : 0.85}
                  pointerEvents="none"
                />
              )}
              {/* Invisible border stroke hit-target for dragging & double-clicking view */}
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
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onEditView?.(sv.id);
                  }}
                />
              )}
              {/* 2-Line Independently Movable Inventor View Caption */}
              {showLabel && (
                <g
                  className="view-label-group"
                  pointerEvents={canSelectSvg ? "auto" : "none"}
                  style={{ cursor: isDraggingLabel ? "grabbing" : canSelectSvg ? "move" : "default" }}
                  onPointerDown={startViewLabelDrag}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onEditView?.(sv.id);
                  }}
                >
                  <rect
                    x={capX - hitW * 0.5}
                    y={hitTop}
                    width={hitW}
                    height={hitH}
                    rx={3}
                    fill="transparent"
                    stroke={isDraggingLabel || isAct || isSel ? "#0284c7" : "none"}
                    strokeOpacity={isDraggingLabel ? 0.9 : 0.45}
                    strokeWidth={0.9}
                    strokeDasharray="3,2"
                  />
                  <text
                    x={capX}
                    y={capY}
                    fill="#0f172a"
                    fontSize={line1Fs}
                    fontWeight={700}
                    textAnchor="middle"
                    fontFamily={generalFontFamily}
                  >
                    {captionLine1}
                  </text>
                  <text
                    x={capX}
                    y={capY + line2Dy}
                    fill="#334155"
                    fontSize={line2Fs}
                    fontWeight={500}
                    textAnchor="middle"
                    fontFamily={generalFontFamily}
                  >
                    {captionLine2}
                  </text>
                </g>
              )}
              {showChrome && sv.parentViewId !== undefined && (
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

      {/* Pass 2: Independent Unclipped View Annotations (never clipped or occluded by view boxes) */}
      <g className="independent-view-annotations">
        {isSheet
          ? sheetViews.map((sv) => (
              <g key={`vp-annot-layer-${sv.id}`}>{renderViewContent(sv, "unclipped")}</g>
            ))
          : renderViewContent(activeView, "both")}
      </g>

      {/* Sheet-Space User 2D Hatch Regions (drawn outside views or on empty sheets) */}
      {isSheet &&
        doc.hatches
          .filter((h) => h.space === "sheet" && h.sheetId === activeSheet?.id)
          .map((h) => {
            const layer = doc.layers[h.layerId];
            if (layer && (!layer.visible || layer.frozen)) return null;
            const isSel = selection?.kind === "hatch" && selection.id === h.id;
            const dragTf = getDragTransformPx("hatch", h.id);
            const baseRgba = layer?.colorOverrideRgba ?? h.rgba;
            const op = h.opacity ?? 0.35;
            const col = isSel ? accentStroke : rgbaToCss(baseRgba, Math.max(0.45, Math.min(1, op + 0.35)));
            const lines = userHatchLinesMap.get(h.id) ?? [];
            const pathD =
              h.pattern === "SOLID"
                ? ""
                : buildHatchPathD(lines, (x, y) => ({ x: toSx(x), y: toSy(y) }));
            const ptsStr = h.boundary
              .map((p) => `${toSx(p.x).toFixed(1)},${toSy(p.y).toFixed(1)}`)
              .join(" ");
            return (
              <g
                key={h.id}
                className={`sheet-hatch-region${canSelectSvg ? ` ${pickableClass(isSel, Boolean(dragTf))}` : ""}`}
                transform={dragTf}
                pointerEvents={canSelectSvg ? "auto" : "none"}
                onPointerDown={(e) => {
                  if (!canSelectSvg) return;
                  setSelection({ kind: "hatch", id: h.id });
                  startDrag(e, {
                    kind: "hatch",
                    id: h.id,
                    space: "sheet",
                    baseBoundary: h.boundary.map((p) => ({ ...p })),
                  });
                }}
              >
                {canSelectSvg && (
                  <polygon
                    className="cad-hit-halo"
                    points={ptsStr}
                    strokeWidth={12}
                    pointerEvents="stroke"
                  />
                )}
                <polygon
                  points={ptsStr}
                  fill={
                    h.pattern === "SOLID"
                      ? rgbaToCss(baseRgba, op)
                      : rgbaToCss(baseRgba, Math.min(0.12, op * 0.25))
                  }
                  fillRule="evenodd"
                  stroke={col}
                  strokeWidth={isSel ? 2 : 1}
                  pointerEvents={canSelectSvg ? "all" : "none"}
                />
                {pathD && (
                  <path
                    d={pathD}
                    fill="none"
                    stroke={col}
                    strokeWidth={0.9}
                    strokeOpacity={Math.max(0.15, Math.min(1, op + 0.4))}
                    pointerEvents="none"
                  />
                )}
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
                className={`projection-symbol-group${canSelectSvg ? ` ${pickableClass(isSel, isDraggingItem("projection_symbol", ps.id))}` : ""}`}
                pointerEvents={canSelectSvg ? "auto" : "none"}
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
                    fontFamily={generalFontFamily}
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
            const tnStyle = resolveEntityTextStyle(doc.textSettings, "general", tn);
            const tnFill = isSel
              ? accentStroke
              : tnStyle.colorRgba !== undefined
              ? rgbaToCss(tnStyle.colorRgba)
              : "#0f172a";
            const fs = Math.max(4, (tn.fontSizeMm ?? tnStyle.fontSizeMm) * pxPerMm);
            const noteLines = tn.text.replace(/\r\n/g, "\n").split("\n");
            const lineStepPx = fs * 1.45;
            const maxLineLen = Math.max(4, ...noteLines.map((ln) => ln.length));
            return (
              <g
                key={tn.id}
                className={pickableClass(isSel, isDraggingItem("text_note", tn.id))}
                pointerEvents={canSelectSvg ? "auto" : "none"}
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
                    width={Math.max(24, maxLineLen * fs * 0.62 + 8)}
                    height={noteLines.length * lineStepPx + 5}
                    fill="rgba(255,255,255,0.9)"
                    stroke={isSel ? accentStroke : "#0f172a"}
                    strokeWidth={isSel ? 1.5 : 0.9}
                  />
                )}
                <text
                  x={toSx(x)}
                  y={toSy(y)}
                  fill={tnFill}
                  fontSize={fs}
                  fontWeight={tnStyle.bold ? 700 : 500}
                  fontStyle={tnStyle.italic ? "italic" : undefined}
                  textAnchor={tn.align === "center" ? "middle" : tn.align === "right" ? "end" : "start"}
                  fontFamily={tnStyle.fontFamily}
                >
                  {noteLines.map((ln, li) => (
                    <tspan key={li} x={toSx(x)} dy={li === 0 ? 0 : lineStepPx}>
                      {ln || "\u00a0"}
                    </tspan>
                  ))}
                </text>
              </g>
            );
          })}

      {/* Sheet-Space Leader Notes (draggable body + independent tip handle, multi-line & arrow styles) */}
      {isSheet &&
        (doc.leaderNotes ?? [])
          .filter((ln) => ln.sheetId === activeSheet?.id)
          .map((ln) => {
            const dBody = getSheetDragDelta("leader_note", ln.id);
            const dTip = getSheetDragDelta("leader_tip", ln.id);
            const moved = {
              ...ln,
              arrowTipMm: { x: ln.arrowTipMm.x + dBody.x + dTip.x, y: ln.arrowTipMm.y + dBody.y + dTip.y },
              elbowMm: { x: ln.elbowMm.x + dBody.x, y: ln.elbowMm.y + dBody.y },
            };
            const geom = buildLeaderNoteGeometry(moved);
            const isSel = selection?.kind === "leader_note" && selection.id === ln.id;
            const lnStyle = resolveEntityTextStyle(doc.textSettings, "leader", ln);
            const col = isSel ? accentStroke : ln.rgba ? rgbaToCss(ln.rgba) : "#0f172a";
            const textCol = isSel
              ? accentStroke
              : lnStyle.colorRgba !== undefined
              ? rgbaToCss(lnStyle.colorRgba)
              : col;
            const strokeOp = isSel ? 1 : (ln.opacity ?? 1);
            const dash = linetypeDash(ln.linetype ?? "Continuous");
            const fs = Math.max(4, (ln.fontSizeMm ?? lnStyle.fontSizeMm) * pxPerMm);
            const sxTip = toSx(moved.arrowTipMm.x);
            const syTip = toSy(moved.arrowTipMm.y);
            return (
              <g
                key={ln.id}
                className={pickableClass(isSel, isDraggingItem("leader_note", ln.id) || isDraggingItem("leader_tip", ln.id))}
                opacity={strokeOp}
                pointerEvents={canSelectSvg ? "auto" : "none"}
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
                {canSelectSvg &&
                  geom.leaderLines.map((l, i) => (
                    <line
                      key={`llh-${i}`}
                      className="cad-hit-halo"
                      x1={toSx(l.p0.x)}
                      y1={toSy(l.p0.y)}
                      x2={toSx(l.p1.x)}
                      y2={toSy(l.p1.y)}
                      strokeWidth={14}
                      pointerEvents="stroke"
                    />
                  ))}
                {geom.leaderLines.map((l, i) => (
                  <line
                    key={`ll-${i}`}
                    x1={toSx(l.p0.x)}
                    y1={toSy(l.p0.y)}
                    x2={toSx(l.p1.x)}
                    y2={toSy(l.p1.y)}
                    stroke={col}
                    strokeWidth={isSel ? 1.8 : 1.2}
                    strokeDasharray={dash}
                  />
                ))}
                {geom.arrowPolygon && (
                  <polygon
                    points={geom.arrowPolygon.map((p) => `${toSx(p.x).toFixed(1)},${toSy(p.y).toFixed(1)}`).join(" ")}
                    fill={col}
                    stroke={col}
                    strokeWidth={0.8}
                  />
                )}
                {geom.arrowLines.map((l, i) => (
                  <line
                    key={`al-${i}`}
                    x1={toSx(l.p0.x)}
                    y1={toSy(l.p0.y)}
                    x2={toSx(l.p1.x)}
                    y2={toSy(l.p1.y)}
                    stroke={col}
                    strokeWidth={1.3}
                  />
                ))}
                {geom.arrowDot && (
                  <circle
                    cx={toSx(geom.arrowDot.cx)}
                    cy={toSy(geom.arrowDot.cy)}
                    r={Math.max(2, geom.arrowDot.radius * pxPerMm)}
                    fill={col}
                  />
                )}
                <circle
                  cx={sxTip}
                  cy={syTip}
                  r={isSel ? 5 : 3.5}
                  fill={isSel ? "#ffffff" : "transparent"}
                  stroke={isSel ? col : "transparent"}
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
                {geom.lines.map((lineStr, idx) => (
                  <text
                    key={`lt-${idx}`}
                    x={toSx(geom.textAnchor.x)}
                    y={toSy(geom.textAnchor.y - idx * geom.lineHeightMm)}
                    fill={textCol}
                    fontSize={fs}
                    fontWeight={lnStyle.bold ? 700 : 500}
                    fontStyle={lnStyle.italic ? "italic" : undefined}
                    textAnchor={geom.textAlign === "right" ? "end" : "start"}
                    fontFamily={lnStyle.fontFamily}
                  >
                    {lineStr}
                  </text>
                ))}
              </g>
            );
          })}

      {/* Sheet-Space Revision Clouds (outward & reverse inward, polygon or box) */}
      {isSheet &&
        (doc.revisionClouds ?? [])
          .filter((rc) => rc.sheetId === activeSheet?.id)
          .map((rc) => {
            const d = getSheetDragDelta("revision_cloud", rc.id);
            const moved = {
              ...rc,
              p0: { x: rc.p0.x + d.x, y: rc.p0.y + d.y },
              p1: { x: rc.p1.x + d.x, y: rc.p1.y + d.y },
              ...(rc.points ? { points: rc.points.map((p) => ({ x: p.x + d.x, y: p.y + d.y })) } : {}),
            };
            const geom = buildRevisionCloudGeometry(moved);
            const isSel = selection?.kind === "revision_cloud" && selection.id === rc.id;
            const col = isSel ? accentStroke : rc.rgba ? rgbaToCss(rc.rgba) : rc.inverted ? "#ef4444" : "#dc2626";
            const strokeOp = isSel ? 1 : (rc.opacity ?? 1);
            const dash = linetypeDash(rc.linetype ?? "Continuous");
            const ptsForLabel = moved.points && moved.points.length > 0 ? moved.points : [moved.p0, moved.p1];
            const maxX = Math.max(...ptsForLabel.map((p) => p.x));
            const maxY = Math.max(...ptsForLabel.map((p) => p.y));
            const polyStr = geom.sampledPolyline
              .map((p) => `${toSx(p.x).toFixed(1)},${toSy(p.y).toFixed(1)}`)
              .join(" ");
            return (
              <g
                key={rc.id}
                className={pickableClass(isSel, isDraggingItem("revision_cloud", rc.id))}
                opacity={strokeOp}
                pointerEvents={canSelectSvg ? "auto" : "none"}
                onPointerDown={(e) => {
                  setSelection({ kind: "revision_cloud", id: rc.id });
                  startDrag(e, {
                    kind: "revision_cloud",
                    id: rc.id,
                    viewId: rc.viewId,
                    baseP0: rc.p0,
                    baseP1: rc.p1,
                    basePoints: rc.points ? rc.points.map((p) => ({ ...p })) : undefined,
                  });
                }}
              >
                {canSelectSvg && (
                  <polyline
                    className="cad-hit-halo"
                    points={polyStr}
                    strokeWidth={14}
                    pointerEvents="stroke"
                  />
                )}
                <polyline
                  points={polyStr}
                  fill={moved.inverted ? "rgba(239,68,68,0.04)" : "rgba(220,38,38,0.04)"}
                  stroke={col}
                  strokeWidth={isSel ? 2.2 : 1.5}
                  strokeDasharray={dash}
                />
                {moved.label && (
                  <text
                    x={toSx(maxX + 3)}
                    y={toSy(maxY)}
                    fill={col}
                    fontSize={Math.max(9, 3.2 * pxPerMm)}
                    fontWeight={700}
                    fontFamily={generalFontFamily}
                  >
                    {moved.label}
                  </text>
                )}
              </g>
            );
          })}

      {/* Draggable On-Sheet BOM Tables (honoring custom columns & interactive resize handles) */}
      {isSheet &&
        doc.bomTables
          .filter((t) => t.sheetId === activeSheet?.id)
          .map((table) => {
            const d = getSheetDragDelta("bom", table.id);
            const baseGrid = buildBomTableGrid(table);
            const preview = getPreviewGridTable(
              "bom",
              table.id,
              table.originMm,
              baseGrid.colWidths,
              baseGrid.rowHeight,
              table.rows.length
            );
            const grid: TableGridGeometry = {
              ...baseGrid,
              x0: preview.originMm.x,
              yBottom: preview.originMm.y,
              colWidths: preview.colWidthsMm,
              width: preview.colWidthsMm.reduce((a, b) => a + b, 0),
              rowHeight: preview.rowHeightMm,
              height: (table.rows.length + 1) * preview.rowHeightMm,
            };
            return renderGridTable(
              table.id,
              grid,
              selection?.kind === "bom" && selection.id === table.id,
              (e) => {
                setSelection({ kind: "bom", id: table.id });
                startDrag(e, { kind: "bom", id: table.id, basePos: table.originMm });
              },
              d,
              table,
              renderTableResizeChrome({
                tableKind: "bom",
                id: table.id,
                x0: grid.x0 + d.x,
                yBottom: grid.yBottom + d.y,
                totalWidthMm: grid.width,
                totalHeightMm: grid.height,
                colWidthsMm: grid.colWidths,
                baseOriginMm: table.originMm,
                baseColWidthsMm: baseGrid.colWidths,
                baseTotalHeightMm: baseGrid.height,
                baseRowHeightMm: baseGrid.rowHeight,
                effectiveRowSlots: Math.max(1, table.rows.length + 1),
                fixedHeightMm: 0,
                draggingColIdx: preview.draggingColIdx,
              })
            );
          })}

      {/* Draggable On-Sheet Custom Tables (wrapped multi-line + merged title banner + interactive resize handles) */}
      {isSheet &&
        doc.customTables
          .filter((t) => t.sheetId === activeSheet?.id)
          .map((table) => {
            const d = getSheetDragDelta("custom_table", table.id);
            const tblStyle = resolveEntityTextStyle(doc.textSettings, "table", table);
            const tblTextFill =
              tblStyle.colorRgba !== undefined ? rgbaToCss(tblStyle.colorRgba) : "#0f172a";
            const baseLay = computeWrappedCustomTableLayout({
              ...table,
              fontSizeMm: table.fontSizeMm ?? tblStyle.fontSizeMm,
            });
            const rowSlots = Math.max(1, (table.extraHeaderRows?.length ?? 0) + 1 + table.rows.length);
            const preview = getPreviewGridTable(
              "custom_table",
              table.id,
              table.originMm,
              baseLay.colWidthsMm,
              table.rowHeightMm ?? 5.5,
              table.rows.length
            );
            const lay =
              preview.draggingColIdx !== null ||
              (dragState?.target.kind === "table_resize" &&
                dragState.target.tableKind === "custom_table" &&
                dragState.target.id === table.id)
                ? computeWrappedCustomTableLayout({
                    ...table,
                    originMm: preview.originMm,
                    rowHeightMm: preview.rowHeightMm,
                    columns: table.columns.map((c, ci) => ({
                      ...c,
                      widthMm: preview.colWidthsMm[ci] ?? c.widthMm,
                    })),
                    fontSizeMm: table.fontSizeMm ?? tblStyle.fontSizeMm,
                  })
                : baseLay;
            const x0 = lay.x0Mm + d.x;
            const yBottom = lay.yBottomMm + d.y;
            const yTop = lay.yTopMm + d.y;
            const headerYTop = lay.headerYTopMm + d.y;
            const isSel = selection?.kind === "custom_table" && selection.id === table.id;
            const stroke = isSel ? accentStroke : "#0f172a";
            const gridStroke = "#334155";
            const titleFs = Math.max(2.6, lay.fontSizeMm * 1.18 * pxPerMm);
            const cellFs = Math.max(2.2, lay.fontSizeMm * pxPerMm);
            const padV = Math.max(1.1, lay.fontSizeMm * 0.55);
            const customTableResizeChrome =
              isSel && canSelectSvg
                ? renderTableResizeChrome({
                    tableKind: "custom_table",
                    id: table.id,
                    x0,
                    yBottom,
                    totalWidthMm: lay.totalWidthMm,
                    totalHeightMm: lay.totalHeightMm,
                    colWidthsMm: lay.colWidthsMm,
                    baseOriginMm: table.originMm,
                    baseColWidthsMm: baseLay.colWidthsMm,
                    baseTotalHeightMm: baseLay.totalHeightMm,
                    baseRowHeightMm: table.rowHeightMm ?? 5.5,
                    effectiveRowSlots: rowSlots,
                    fixedHeightMm: baseLay.titleHeightMm,
                    draggingColIdx: preview.draggingColIdx,
                  })
                : null;
            return (
              <g
                key={`ct-${table.id}`}
                className={pickableClass(isSel, isDraggingItem("custom_table", table.id))}
                pointerEvents={canSelectSvg ? "auto" : "none"}
                onPointerDown={(e) => {
                  setSelection({ kind: "custom_table", id: table.id });
                  startDrag(e, { kind: "custom_table", id: table.id, basePos: table.originMm });
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  onEditTable?.(table.id);
                }}
              >
                {/* White opaque sheet backing + outer frame */}
                <rect
                  x={toSx(x0)}
                  y={toSy(yTop)}
                  width={Math.max(1, lay.totalWidthMm * pxPerMm)}
                  height={Math.max(1, lay.totalHeightMm * pxPerMm)}
                  fill="rgba(255,255,255,0.98)"
                  stroke={stroke}
                  strokeWidth={isSel ? 2.0 : 1.25}
                />
                {/* Optional merged title banner */}
                {lay.showTitle && (
                  <>
                    <rect
                      x={toSx(x0)}
                      y={toSy(yTop)}
                      width={Math.max(1, lay.totalWidthMm * pxPerMm)}
                      height={Math.max(1, lay.titleHeightMm * pxPerMm)}
                      fill="#f1f5f9"
                      stroke="none"
                    />
                    <line
                      x1={toSx(x0)}
                      y1={toSy(headerYTop)}
                      x2={toSx(x0 + lay.totalWidthMm)}
                      y2={toSy(headerYTop)}
                      stroke={stroke}
                      strokeWidth={1.0}
                    />
                    <text
                      x={toSx(x0 + lay.totalWidthMm * 0.5)}
                      y={toSy(yTop - lay.titleHeightMm * 0.5)}
                      fill={isSel ? stroke : tblTextFill}
                      fontSize={titleFs}
                      fontWeight={700}
                      fontStyle={tblStyle.italic ? "italic" : undefined}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontFamily={tblStyle.fontFamily}
                    >
                      {table.title}
                    </text>
                  </>
                )}
                {/* Header background */}
                <rect
                  x={toSx(x0)}
                  y={toSy(headerYTop)}
                  width={Math.max(1, lay.totalWidthMm * pxPerMm)}
                  height={Math.max(1, lay.headerHeightMm * pxPerMm)}
                  fill="#f8fafc"
                  stroke="none"
                />
                {/* Header cells (supports multi-row & merged headings) */}
                {lay.headerCells.map((cell) => {
                  const cx = cell.xMm + d.x;
                  const cyTop = cell.yTopMm + d.y;
                  const cw = cell.widthMm;
                  const ch = cell.heightMm;
                  const totalTextH = cell.lines.length * lay.lineHeightMm;
                  const firstLineY = cell.centered
                    ? cyTop - Math.max(padV, (ch - totalTextH) * 0.5) - lay.fontSizeMm * 0.85
                    : cyTop - padV - lay.fontSizeMm * 0.85;
                  const tx = cell.centered ? toSx(cx + cw * 0.5) : toSx(cx + 1.2);
                  return (
                    <g key={`hc-${cell.row}-${cell.col}`}>
                      <rect
                        x={toSx(cx)}
                        y={toSy(cyTop)}
                        width={Math.max(1, cw * pxPerMm)}
                        height={Math.max(1, ch * pxPerMm)}
                        fill={cell.rowSpan > 1 || cell.colSpan > 1 ? "#eef2f7" : "none"}
                        stroke={gridStroke}
                        strokeWidth={0.65}
                      />
                      <text
                        x={tx}
                        y={toSy(firstLineY)}
                        fill={tblTextFill}
                        fontSize={cellFs}
                        fontWeight={700}
                        fontStyle={tblStyle.italic ? "italic" : undefined}
                        textAnchor={cell.centered ? "middle" : "start"}
                        fontFamily={tblStyle.fontFamily}
                      >
                        {cell.lines.map((lineStr, li) => (
                          <tspan
                            key={li}
                            x={tx}
                            dy={li === 0 ? 0 : lay.lineHeightMm * pxPerMm}
                          >
                            {lineStr}
                          </tspan>
                        ))}
                      </text>
                    </g>
                  );
                })}
                {/* Strong rule separating header block from body */}
                <line
                  x1={toSx(x0)}
                  y1={toSy(headerYTop - lay.headerHeightMm)}
                  x2={toSx(x0 + lay.totalWidthMm)}
                  y2={toSy(headerYTop - lay.headerHeightMm)}
                  stroke={stroke}
                  strokeWidth={1.0}
                />
                {/* Body cells (supports merged cells with no internal dividers) */}
                {lay.bodyCells.map((cell) => {
                  const cx = cell.xMm + d.x;
                  const cyTop = cell.yTopMm + d.y;
                  const cw = cell.widthMm;
                  const ch = cell.heightMm;
                  const firstLineY = cyTop - padV - lay.fontSizeMm * 0.85;
                  return (
                    <g key={`bc-${cell.row}-${cell.col}`}>
                      <rect
                        x={toSx(cx)}
                        y={toSy(cyTop)}
                        width={Math.max(1, cw * pxPerMm)}
                        height={Math.max(1, ch * pxPerMm)}
                        fill="none"
                        stroke={gridStroke}
                        strokeWidth={0.55}
                      />
                      <text
                        x={toSx(cx + 1.2)}
                        y={toSy(firstLineY)}
                        fill={tblTextFill}
                        fontSize={cellFs}
                        fontWeight={tblStyle.bold ? 700 : 400}
                        fontStyle={tblStyle.italic ? "italic" : undefined}
                        fontFamily={tblStyle.fontFamily}
                      >
                        {cell.lines.map((lineStr, li) => (
                          <tspan
                            key={li}
                            x={toSx(cx + 1.2)}
                            dy={li === 0 ? 0 : lay.lineHeightMm * pxPerMm}
                          >
                            {lineStr}
                          </tspan>
                        ))}
                      </text>
                    </g>
                  );
                })}
                {customTableResizeChrome}
              </g>
            );
          })}

      {/* Draggable On-Sheet Scale Bars */}
      {isSheet &&
        doc.scaleBars
          .filter((b) => b.sheetId === activeSheet?.id)
          .map((bar) => {
            const d = getSheetDragDelta("scale_bar", bar.id);
            const moved = { ...bar, originMm: { x: bar.originMm.x + d.x, y: bar.originMm.y + d.y } };
            const geom = buildScaleBarGeometry(moved, activeView?.scale ?? 0.01);
            const isSel = selection?.kind === "scale_bar" && selection.id === bar.id;
            const col = isSel ? accentStroke : "#0f172a";
            return (
              <g
                key={bar.id}
                className={`scale-bar-group${canSelectSvg ? ` ${pickableClass(isSel, isDraggingItem("scale_bar", bar.id))}` : ""}`}
                pointerEvents={canSelectSvg ? "auto" : "none"}
                onPointerDown={(e) => {
                  setSelection({ kind: "scale_bar", id: bar.id });
                  startDrag(e, { kind: "scale_bar", id: bar.id, basePos: bar.originMm });
                }}
              >
                <rect
                  x={toSx(geom.bboxMm.x)}
                  y={toSy(geom.bboxMm.y + geom.bboxMm.height)}
                  width={Math.max(16, geom.bboxMm.width * pxPerMm)}
                  height={Math.max(12, geom.bboxMm.height * pxPerMm)}
                  fill={isSel ? "rgba(2,132,199,0.08)" : "rgba(255,255,255,0.82)"}
                  stroke={isSel ? accentStroke : "transparent"}
                  strokeWidth={isSel ? 1.4 : 0}
                  strokeDasharray={isSel ? "4,2" : undefined}
                />
                {geom.rects.map((r, i) => (
                  <rect
                    key={`sr-${i}`}
                    x={toSx(r.x)}
                    y={toSy(r.y + r.height)}
                    width={Math.max(1, r.width * pxPerMm)}
                    height={Math.max(1, r.height * pxPerMm)}
                    fill={r.filled ? col : "#ffffff"}
                    stroke={col}
                    strokeWidth={0.9}
                  />
                ))}
                {geom.lines.map((l, i) => (
                  <line
                    key={`sl-${i}`}
                    x1={toSx(l.p0.x)}
                    y1={toSy(l.p0.y)}
                    x2={toSx(l.p1.x)}
                    y2={toSy(l.p1.y)}
                    stroke={col}
                    strokeWidth={1.1}
                  />
                ))}
                {geom.texts.map((t, i) => (
                  <text
                    key={`st-${i}`}
                    x={toSx(t.x)}
                    y={toSy(t.y)}
                    fill={col}
                    fontSize={Math.max(6, Math.min(12, t.heightMm * pxPerMm))}
                    fontWeight={t.bold ? 700 : 500}
                    textAnchor={t.align === "center" ? "middle" : t.align === "right" ? "end" : "start"}
                    fontFamily="Inter, -apple-system, BlinkMacSystemFont, sans-serif"
                  >
                    {t.text}
                  </text>
                ))}
              </g>
            );
          })}

      {/* Draggable On-Sheet Compasses / North Arrows */}
      {isSheet &&
        doc.compasses
          .filter((c) => c.sheetId === activeSheet?.id)
          .map((cmp) => {
            const d = getSheetDragDelta("compass", cmp.id);
            const moved = { ...cmp, originMm: { x: cmp.originMm.x + d.x, y: cmp.originMm.y + d.y } };
            const geom = buildCompassGeometry(moved);
            const isSel = selection?.kind === "compass" && selection.id === cmp.id;
            const col = isSel ? accentStroke : "#0f172a";
            return (
              <g
                key={cmp.id}
                className={`compass-group${canSelectSvg ? ` ${pickableClass(isSel, isDraggingItem("compass", cmp.id))}` : ""}`}
                pointerEvents={canSelectSvg ? "auto" : "none"}
                onPointerDown={(e) => {
                  setSelection({ kind: "compass", id: cmp.id });
                  startDrag(e, { kind: "compass", id: cmp.id, basePos: cmp.originMm });
                }}
              >
                <rect
                  x={toSx(geom.bboxMm.x)}
                  y={toSy(geom.bboxMm.y + geom.bboxMm.height)}
                  width={Math.max(20, geom.bboxMm.width * pxPerMm)}
                  height={Math.max(20, geom.bboxMm.height * pxPerMm)}
                  fill={isSel ? "rgba(2,132,199,0.08)" : "rgba(255,255,255,0.75)"}
                  stroke={isSel ? accentStroke : "transparent"}
                  strokeWidth={isSel ? 1.4 : 0}
                  strokeDasharray={isSel ? "4,2" : undefined}
                />
                {geom.circles.map((c, i) => (
                  <circle
                    key={`cc-${i}`}
                    cx={toSx(c.cx)}
                    cy={toSy(c.cy)}
                    r={Math.max(2, c.radius * pxPerMm)}
                    fill="none"
                    stroke={col}
                    strokeWidth={1.1}
                  />
                ))}
                {geom.lines.map((l, i) => (
                  <line
                    key={`cl-${i}`}
                    x1={toSx(l.p0.x)}
                    y1={toSy(l.p0.y)}
                    x2={toSx(l.p1.x)}
                    y2={toSy(l.p1.y)}
                    stroke={col}
                    strokeWidth={1.0}
                  />
                ))}
                {geom.polygons.map((pg, i) => (
                  <polygon
                    key={`cp-${i}`}
                    points={pg.points.map((p) => `${toSx(p.x).toFixed(1)},${toSy(p.y).toFixed(1)}`).join(" ")}
                    fill={pg.filled ? col : "#ffffff"}
                    stroke={col}
                    strokeWidth={0.9}
                  />
                ))}
                {geom.texts.map((t, i) => (
                  <text
                    key={`ct-${i}`}
                    x={toSx(t.x)}
                    y={toSy(t.y)}
                    fill={col}
                    fontSize={Math.max(7, Math.min(13, t.heightMm * pxPerMm))}
                    fontWeight={t.bold ? 700 : 600}
                    textAnchor="middle"
                    dominantBaseline="middle"
                    fontFamily="Inter, -apple-system, BlinkMacSystemFont, sans-serif"
                  >
                    {t.text}
                  </text>
                ))}
              </g>
            );
          })}

      {/* Draggable On-Sheet Revision Tables */}
      {isSheet &&
        (doc.revisionTables ?? [])
          .filter((rt) => rt.sheetId === activeSheet?.id)
          .map((rt) => {
            const d = getSheetDragDelta("revision_table", rt.id);
            const baseGrid = buildRevisionTableGrid(rt);
            const preview = getPreviewGridTable(
              "revision_table",
              rt.id,
              rt.originMm,
              baseGrid.colWidths,
              baseGrid.rowHeight,
              rt.rows.length
            );
            const grid: TableGridGeometry = {
              ...baseGrid,
              x0: preview.originMm.x,
              yBottom: preview.originMm.y,
              colWidths: preview.colWidthsMm,
              width: preview.colWidthsMm.reduce((a, b) => a + b, 0),
              rowHeight: preview.rowHeightMm,
              height: (rt.rows.length + 1) * preview.rowHeightMm,
            };
            return renderGridTable(
              `rev-${rt.id}`,
              grid,
              selection?.kind === "revision_table" && selection.id === rt.id,
              (e) => {
                setSelection({ kind: "revision_table", id: rt.id });
                startDrag(e, { kind: "revision_table", id: rt.id, basePos: rt.originMm });
              },
              d,
              rt,
              renderTableResizeChrome({
                tableKind: "revision_table",
                id: rt.id,
                x0: grid.x0 + d.x,
                yBottom: grid.yBottom + d.y,
                totalWidthMm: grid.width,
                totalHeightMm: grid.height,
                colWidthsMm: grid.colWidths,
                baseOriginMm: rt.originMm,
                baseColWidthsMm: baseGrid.colWidths,
                baseTotalHeightMm: baseGrid.height,
                baseRowHeightMm: baseGrid.rowHeight,
                effectiveRowSlots: Math.max(1, rt.rows.length + 1),
                fixedHeightMm: 0,
                draggingColIdx: preview.draggingColIdx,
              })
            );
          })}

      {/* Draggable On-Sheet Hole Tables */}
      {isSheet &&
        (doc.holeTables ?? [])
          .filter((ht) => sheetViews.some((v) => v.id === ht.viewId))
          .map((ht) => {
          const d = getSheetDragDelta("hole_table", ht.id);
          const baseGrid = buildHoleTableGrid(ht);
          const preview = getPreviewGridTable(
            "hole_table",
            ht.id,
            ht.originMm,
            baseGrid.colWidths,
            baseGrid.rowHeight,
            ht.rows.length
          );
          const grid: TableGridGeometry = {
            ...baseGrid,
            x0: preview.originMm.x,
            yBottom: preview.originMm.y,
            colWidths: preview.colWidthsMm,
            width: preview.colWidthsMm.reduce((a, b) => a + b, 0),
            rowHeight: preview.rowHeightMm,
            height: (ht.rows.length + 1) * preview.rowHeightMm,
          };
          return renderGridTable(
            `hole-${ht.id}`,
            grid,
            selection?.kind === "hole_table" && selection.id === ht.id,
            (e) => {
              setSelection({ kind: "hole_table", id: ht.id });
              startDrag(e, { kind: "hole_table", id: ht.id, basePos: ht.originMm });
            },
            d,
            ht,
            renderTableResizeChrome({
              tableKind: "hole_table",
              id: ht.id,
              x0: grid.x0 + d.x,
              yBottom: grid.yBottom + d.y,
              totalWidthMm: grid.width,
              totalHeightMm: grid.height,
              colWidthsMm: grid.colWidths,
              baseOriginMm: ht.originMm,
              baseColWidthsMm: baseGrid.colWidths,
              baseTotalHeightMm: baseGrid.height,
              baseRowHeightMm: baseGrid.rowHeight,
              effectiveRowSlots: Math.max(1, ht.rows.length + 1),
              fixedHeightMm: 0,
              draggingColIdx: preview.draggingColIdx,
            })
          );
        })}

      {/* Draggable On-Sheet General Tables */}
      {isSheet &&
        (doc.generalTables ?? [])
          .filter((gt) => gt.sheetId === activeSheet?.id)
          .map((gt) => {
            const d = getSheetDragDelta("general_table", gt.id);
            const baseGrid = buildGeneralTableGrid(gt);
            const preview = getPreviewGridTable(
              "general_table",
              gt.id,
              gt.originMm,
              baseGrid.colWidths,
              baseGrid.rowHeight,
              gt.rows.length
            );
            const grid: TableGridGeometry = {
              ...baseGrid,
              x0: preview.originMm.x,
              yBottom: preview.originMm.y,
              colWidths: preview.colWidthsMm,
              width: preview.colWidthsMm.reduce((a, b) => a + b, 0),
              rowHeight: preview.rowHeightMm,
              height: (gt.rows.length + 1) * preview.rowHeightMm,
            };
            return renderGridTable(
              `gen-${gt.id}`,
              grid,
              selection?.kind === "general_table" && selection.id === gt.id,
              (e) => {
                setSelection({ kind: "general_table", id: gt.id });
                startDrag(e, { kind: "general_table", id: gt.id, basePos: gt.originMm });
              },
              d,
              gt,
              renderTableResizeChrome({
                tableKind: "general_table",
                id: gt.id,
                x0: grid.x0 + d.x,
                yBottom: grid.yBottom + d.y,
                totalWidthMm: grid.width,
                totalHeightMm: grid.height,
                colWidthsMm: grid.colWidths,
                baseOriginMm: gt.originMm,
                baseColWidthsMm: baseGrid.colWidths,
                baseTotalHeightMm: baseGrid.height,
                baseRowHeightMm: baseGrid.rowHeight,
                effectiveRowSlots: Math.max(1, gt.rows.length + 1),
                fixedHeightMm: 0,
                draggingColIdx: preview.draggingColIdx,
              })
            );
          })}
      {/* Fusion-style dimming veil & elevated crisp Title Block while editing in-place */}
      {isSheet && titleBlockEditMode && (
        <g className="tb-edit-overlay-group">
          <rect
            className="tb-edit-dim-veil"
            x={0}
            y={0}
            width={widthPx}
            height={heightPx}
            fill={uiTheme === "dark" ? "rgba(15, 23, 42, 0.72)" : "rgba(226, 232, 240, 0.72)"}
            pointerEvents="none"
          />
          {renderTitleBlockGroup()}
        </g>
      )}
    </svg>

    {isSheet && titleBlockEditMode && editingTbField && (() => {
      const boxW = Math.max(240, Math.min(380, editingTbField.box.width * pxPerMm));
      const rawIsMulti =
        inlineTbValue.includes("\n") ||
        editingTbField.key === "drawing_title" ||
        editingTbField.key === "disclaimer";
      const boxH = rawIsMulti ? 104 : 62;
      const rawLeft = toSx(editingTbField.box.x) + tbDragDxPx;
      const rawTop = toSy(editingTbField.box.y + editingTbField.box.height) + tbDragDyPx;
      const bottomSafeMargin = 64;
      const topSafeMargin = 58;
      const left = Math.max(8, Math.min(Math.max(8, widthPx - boxW - 8), rawLeft));
      const preferredTop =
        rawTop + boxH > heightPx - bottomSafeMargin
          ? rawTop - boxH - 8
          : rawTop;
      const top = Math.max(
        topSafeMargin,
        Math.min(Math.max(topSafeMargin, heightPx - boxH - bottomSafeMargin), preferredTop)
      );

      const advanceField = (dir: -1 | 1) => {
        if (!sheetLayout) return;
        const fields = sheetLayout.titleBlockFields;
        const curPos = fields.findIndex((f) => f.index === editingTbField.index);
        if (curPos < 0) return;
        const nextPos = (curPos + dir + fields.length) % fields.length;
        setEditingTitleBlockFieldIndex(fields[nextPos].index);
      };

      const inlineTokens = [
        "{{project.name}}",
        "{{project.number}}",
        "{{sheet.number}}",
        "{{sheet.name}}",
        "{{sheet.total}}",
        "{{drawing.number}}",
        "{{paper.short}}",
        "{{scale}}",
        "{{date}}",
        "{{author}}",
        "{{revision}}",
        "{{company}}",
      ];

      return (
        <div className="tb-inline-editor-layer">
          <div
            className="tb-inline-editor-box"
            style={{ left, top, width: boxW }}
            onPointerDown={(e) => e.stopPropagation()}
            onBlur={(e) => {
              if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
              if (!skipBlurCommitRef.current) {
                commitInlineTbField(editingTbField.index, inlineTbValue);
              }
              skipBlurCommitRef.current = false;
              setEditingTitleBlockFieldIndex(null);
            }}
          >
            <div className="tb-inline-editor-hdr">
              <span className="tb-inline-editor-key" title={editingTbField.key}>
                {editingTbField.label || editingTbField.key}
              </span>
              <select
                className="cad-select-mini"
                aria-label="Insert token"
                value=""
                onChange={(e) => {
                  const tok = e.target.value;
                  if (!tok) return;
                  setInlineTbValue((prev) => `${prev}${prev ? " " : ""}${tok}`);
                  e.target.value = "";
                  requestAnimationFrame(() => inlineInputRef.current?.focus());
                }}
              >
                <option value="">+ Token…</option>
                {inlineTokens.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>
            {rawIsMulti ? (
              <textarea
                ref={(el) => { inlineInputRef.current = el; }}
                className="tb-inline-editor-input"
                rows={3}
                value={inlineTbValue}
                aria-label={`Edit ${editingTbField.key}`}
                onChange={(e) => setInlineTbValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    skipBlurCommitRef.current = true;
                    setEditingTitleBlockFieldIndex(null);
                  } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    skipBlurCommitRef.current = true;
                    commitInlineTbField(editingTbField.index, inlineTbValue);
                    setEditingTitleBlockFieldIndex(null);
                  } else if (e.key === "Tab") {
                    e.preventDefault();
                    skipBlurCommitRef.current = true;
                    commitInlineTbField(editingTbField.index, inlineTbValue);
                    advanceField(e.shiftKey ? -1 : 1);
                  }
                }}
              />
            ) : (
              <input
                ref={(el) => { inlineInputRef.current = el; }}
                type="text"
                className="tb-inline-editor-input"
                value={inlineTbValue}
                aria-label={`Edit ${editingTbField.key}`}
                onChange={(e) => setInlineTbValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    skipBlurCommitRef.current = true;
                    setEditingTitleBlockFieldIndex(null);
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    skipBlurCommitRef.current = true;
                    commitInlineTbField(editingTbField.index, inlineTbValue);
                    setEditingTitleBlockFieldIndex(null);
                  } else if (e.key === "Tab") {
                    e.preventDefault();
                    skipBlurCommitRef.current = true;
                    commitInlineTbField(editingTbField.index, inlineTbValue);
                    advanceField(e.shiftKey ? -1 : 1);
                  }
                }}
              />
            )}
          </div>
        </div>
      );
    })()}
    </>
  );
}
