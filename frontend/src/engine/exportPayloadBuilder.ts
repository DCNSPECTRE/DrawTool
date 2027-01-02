import type { CadDocumentData } from "@/store/documentStore";
import type {
  BodyDisplayOverride,
  LayerEntry,
  LinetypeId,
  Point2DMm,
  TextStyleCategory,
  VectorExportArc,
  VectorExportCircle,
  VectorExportDxfOptions,
  VectorExportImage,
  VectorExportLayerConfig,
  VectorExportLine,
  VectorExportOverlayPayload,
  VectorExportPdfOptions,
  VectorExportPolygon,
  VectorExportPolyline,
  VectorExportSheetConfig,
  VectorExportText,
  VectorExportViewTransform,
  XcafTreeNode,
} from "@/types/cad";
import { applyRgbaOpacity, resolveEntityTextStyle, type EntityTextStyleOverrides } from "./textStyleResolver";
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
} from "./annotationSymbols";
import { buildLeaderNoteGeometry, buildRevisionCloudGeometry } from "./annotationGeometry";
import { buildBreakLinesGeometry, buildDetailCalloutGeometry, buildSectionCalloutGeometry } from "./derivedViewGeometry";
import { buildDimensionGeometry, formatDimensionLabel, resolveDimensionTextAngleDeg } from "./dimensionGeometry";
import { generateHatchLines } from "./hatchGeometry";
import { buildCompassGeometry, buildScaleBarGeometry } from "./sheetAnnotationsGeometry";
import {
  computeSheetLayout,
  computeSheetViewportTransform,
  computeViewSheetRects,
  getSheetZoneRef,
  getViewPivotMm,
  modelToSheetPoint,
  type SheetLayoutGeometry,
  type SheetRectMm,
} from "./sheetLayout";
import { computeWrappedCustomTableLayout } from "./tableClipboard";
import { svgPathToStyledPolylines } from "./titleBlockEngine";
import { formatScaleRatio } from "./viewPresets";

export interface BuildExportOverlayOptions {
  mode?: "sheet" | "model";
  activeSheetId?: string;
  activeViewId?: number;
  modelBbox2d?: readonly [number, number, number, number];
  viewBboxes?: Map<number, [number, number, number, number]>;
  pdfOptions?: VectorExportPdfOptions;
  dxfOptions?: VectorExportDxfOptions;
  images?: VectorExportImage[];
}

const COLOR_DARK = 0xff2a170f;   // #0f172a in ABGR packed RGBA
const COLOR_MUTED = 0xff554133;  // #334155 in ABGR packed RGBA
const COLOR_ACCENT = 0xffa16903; // #0369a1 in ABGR packed RGBA
const COLOR_WHITE = 0xffffffff;
const COLOR_SECTION = 0xff1673f9; // #f97316 in ABGR packed RGBA
const COLOR_DETAIL = 0xfff755a8;  // #a855f7 in ABGR packed RGBA
const COLOR_BREAK = 0xff08b3ea;   // #eab308 in ABGR packed RGBA
const MONO_FONT_STACK = "ui-monospace, SFMono-Regular, Menlo, monospace";

function sampleCatmullRom(pts: readonly Point2DMm[], segmentsPerSpan = 8): Point2DMm[] {
  if (pts.length < 3) return [...pts];
  const out: Point2DMm[] = [pts[0]];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    for (let s = 1; s <= segmentsPerSpan; s++) {
      const t = s / segmentsPerSpan;
      const t2 = t * t;
      const t3 = t2 * t;
      const x =
        0.5 *
        (2 * p1.x +
          (-p0.x + p2.x) * t +
          (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
          (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);
      const y =
        0.5 *
        (2 * p1.y +
          (-p0.y + p2.y) * t +
          (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
          (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3);
      out.push({ x, y });
    }
  }
  return out;
}

function expandHiddenNodesTransitively(
  nodes: readonly XcafTreeNode[],
  hiddenNodeIds: readonly number[]
): number[] {
  const hidden = new Set<number>(hiddenNodeIds);
  if (hidden.size === 0) return [];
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
  return Array.from(hidden).sort((a, b) => a - b);
}

function toStringRecord<T>(map: Record<number, T> | undefined): Record<string, T> | undefined {
  if (!map) return undefined;
  const entries = Object.entries(map);
  if (entries.length === 0) return undefined;
  const out: Record<string, T> = {};
  for (const [k, v] of entries) {
    out[k] = v;
  }
  return out;
}

function toColorRecord(map: Record<number, number> | undefined): Record<string, number> | undefined {
  if (!map) return undefined;
  const entries = Object.entries(map);
  if (entries.length === 0) return undefined;
  const out: Record<string, number> = {};
  for (const [k, v] of entries) {
    out[k] = v >>> 0;
  }
  return out;
}

function isLayerExportable(layer: LayerEntry | undefined): boolean {
  if (!layer) return true;
  return layer.visible && !layer.frozen && layer.plottable;
}

function rectToPolyline(x: number, y: number, w: number, h: number): Array<[number, number]> {
  return [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ];
}

function buildViewCaptionLine1(kind: string, name: string, label?: string): string {
  const lbl = (label ?? "").trim();
  if (kind === "detail") return lbl ? `DETAIL ${lbl}` : (name || "DETAIL").toUpperCase();
  if (kind.startsWith("section")) return `SECTION ${lbl || "A"}-${lbl || "A"}`;
  return (name || lbl || "VIEW").toUpperCase();
}

export function buildExportOverlayPayload(
  doc: CadDocumentData,
  options?: BuildExportOverlayOptions
): VectorExportOverlayPayload {
  const mode = options?.mode ?? "model";
  const activeSheet =
    doc.sheets.find((s) => s.id === (options?.activeSheetId ?? doc.activeSheetId)) ??
    doc.sheets[0];
  const sheetViews =
    mode === "sheet" && activeSheet
      ? doc.views.filter((v) => v.sheetId === activeSheet.id && !v.suppressed)
      : [];
  const requestedViewId = options?.activeViewId ?? doc.activeViewId;
  const activeView =
    mode === "sheet" && activeSheet
      ? sheetViews.find((v) => v.id === requestedViewId) ?? sheetViews[0]
      : doc.views.find((v) => v.id === requestedViewId) ?? doc.views[0];
  const activeSheetViewIds = new Set<number>(sheetViews.map((v) => v.id));

  const layers: VectorExportLayerConfig[] = Object.values(doc.layers)
    .sort((a, b) => a.id - b.id)
    .map((l) => ({
      id: l.id,
      name: l.name,
      visible: l.visible,
      frozen: l.frozen,
      plottable: l.plottable,
      colorOverrideRgba: l.colorOverrideRgba,
      lineweightMm: l.lineweightMm,
      linetype: l.linetype,
      opacity: l.opacity ?? 1.0,
    }));

  const hiddenNodeIds = expandHiddenNodesTransitively(doc.xcafNodes, doc.hiddenNodeIds);
  const generalFont = resolveEntityTextStyle(doc.textSettings, "general").fontFamily;

  const lines: VectorExportLine[] = [];
  const polylines: VectorExportPolyline[] = [];
  const circles: VectorExportCircle[] = [];
  const arcs: VectorExportArc[] = [];
  const polygons: VectorExportPolygon[] = [];
  const texts: VectorExportText[] = [];

  let sheet: VectorExportSheetConfig | undefined;
  let sheetLayout: SheetLayoutGeometry | undefined;
  let viewTransform: VectorExportViewTransform | undefined;
  const extraViews: NonNullable<VectorExportOverlayPayload["extraViews"]> = [];
  const viewClipIndexMap = new Map<number, number>();
  const viewTransformMap = new Map<
    number,
    {
      originX: number;
      originY: number;
      scale: number;
      rect: SheetRectMm;
      rotationDeg: number;
      pivotMm: Point2DMm;
    }
  >();
  let originX = 0;
  let originY = 0;
  let scale = 1;

  const pushTextHalo = (
    cx: number,
    cy: number,
    textStr: string,
    heightMm: number,
    rotDeg: number,
    align: "left" | "center" | "right",
    layerId: number
  ) => {
    const w = Math.max(heightMm * 0.8, textStr.length * heightMm * 0.62) + heightMm * 0.5;
    const h = heightMm * 1.25;
    const x0 = align === "center" ? -w * 0.5 : align === "right" ? -w : -heightMm * 0.2;
    const x1 = x0 + w;
    const y0 = -h * 0.5;
    const y1 = h * 0.5;
    const rad = (rotDeg * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const rpt = (lx: number, ly: number): [number, number] => [cx + lx * c - ly * s, cy + lx * s + ly * c];
    polygons.push({
      points: [rpt(x0, y0), rpt(x1, y0), rpt(x1, y1), rpt(x0, y1)],
      fillRgba: COLOR_WHITE,
      strokeRgba: null,
      layerId,
    });
  };

  const buildViewExportTransform = (
    v: (typeof doc.views)[number],
    vtOrigin: Point2DMm,
    vtScale: number,
    clipRectMm: [number, number, number, number] | undefined,
    vr: SheetRectMm | undefined,
    pivotMm: Point2DMm | undefined
  ): VectorExportViewTransform => {
    const isCircularDetail = vr !== undefined && v.kind === "detail" && v.detailBoundaryStyle !== "rectangle";
    const clipCircleMm: [number, number, number] | undefined = isCircularDetail && vr
      ? [vr.x + vr.width * 0.5, vr.y + vr.height * 0.5, Math.min(vr.width, vr.height) * 0.5]
      : undefined;
    const perViewHidden =
      v.hiddenNodeIds && v.hiddenNodeIds.length > 0
        ? expandHiddenNodesTransitively(doc.xcafNodes, v.hiddenNodeIds)
        : undefined;
    const nLayer = toStringRecord(v.nodeLayerOverrides);
    const nColor = toColorRecord(v.nodeColorOverrides);
    const nOpacity = toStringRecord(v.nodeOpacityOverrides);
    const nFillOpacity = toStringRecord(v.nodeFillOpacityOverrides);
    const nLw = toStringRecord(v.nodeLineweightOverrides);
    const nLt = toStringRecord(v.nodeLinetypeOverrides);
    const nDisplay = toStringRecord(v.nodeDisplayStyleOverrides);

    return {
      originMm: [vtOrigin.x, vtOrigin.y],
      scale: vtScale,
      rotationDeg: v.rotationDeg ?? 0,
      ...(pivotMm ? { rotCenterMm: [pivotMm.x, pivotMm.y] } : {}),
      displayStyle: v.displayStyle ?? "wireframe_color",
      ...(clipRectMm ? { clipRectMm } : {}),
      ...(clipCircleMm ? { clipCircleMm } : {}),
      ...(perViewHidden && perViewHidden.length > 0 ? { hiddenNodeIds: perViewHidden } : {}),
      ...(nLayer ? { nodeLayerOverrides: nLayer } : {}),
      ...(nColor ? { nodeColorOverrides: nColor } : {}),
      ...(nOpacity ? { nodeOpacityOverrides: nOpacity } : {}),
      ...(nFillOpacity ? { nodeFillOpacityOverrides: nFillOpacity } : {}),
      ...(nLw ? { nodeLineweightOverrides: nLw } : {}),
      ...(nLt ? { nodeLinetypeOverrides: nLt } : {}),
      ...(nDisplay ? { nodeDisplayStyleOverrides: nDisplay } : {}),
    };
  };

  if (mode === "model" && activeView) {
    const modelBbox = options?.viewBboxes?.get(activeView.id) ?? options?.modelBbox2d;
    const pivotMm = modelBbox ? getViewPivotMm(activeView, modelBbox) : undefined;
    viewTransform = buildViewExportTransform(
      activeView,
      { x: 0, y: 0 },
      1.0,
      undefined,
      undefined,
      pivotMm
    );
    viewClipIndexMap.set(activeView.id, 0);
  }

  if (mode === "sheet" && activeSheet) {
    const layout = computeSheetLayout(activeSheet, doc, activeView);
    sheetLayout = layout;
    sheet = {
      paperStandard: activeSheet.paperStandard,
      widthMm: activeSheet.widthMm,
      heightMm: activeSheet.heightMm,
      marginLeftMm: layout.marginLeftMm,
      marginMm: layout.marginMm,
      zoneColumns: activeSheet.titleBlock.zoneColumns,
      zoneRows: activeSheet.titleBlock.zoneRows,
      sheetNumber: activeSheet.number,
      sheetName: activeSheet.name,
    };

    const viewRects = computeViewSheetRects(layout, sheetViews);
    const vr = (activeView ? viewRects.get(activeView.id) : undefined) ?? layout.viewportRect;
    const primaryBbox = activeView ? (options?.viewBboxes?.get(activeView.id) ?? options?.modelBbox2d) : options?.modelBbox2d;
    const vt = computeSheetViewportTransform(layout, activeView, primaryBbox, vr);
    originX = vt.originMm.x;
    originY = vt.originMm.y;
    scale = vt.scale;

    if (activeView) {
      const pivotMm = primaryBbox ? getViewPivotMm(activeView, primaryBbox) : undefined;
      viewTransform = buildViewExportTransform(activeView, vt.originMm, vt.scale, vt.clipRectMm, vr, pivotMm);
      viewClipIndexMap.set(activeView.id, 0);
      viewTransformMap.set(activeView.id, {
        originX,
        originY,
        scale,
        rect: vr,
        rotationDeg: activeView.rotationDeg ?? 0,
        pivotMm: pivotMm ?? getViewPivotMm(activeView, primaryBbox),
      });
    } else {
      viewTransform = {
        originMm: [originX, originY],
        scale,
        rotationDeg: 0,
        displayStyle: "wireframe_color",
        clipRectMm: vt.clipRectMm,
      };
    }

    for (const sv of sheetViews) {
      const svRect = viewRects.get(sv.id) ?? layout.viewportRect;
      const svBbox = options?.viewBboxes?.get(sv.id);
      const svVt = computeSheetViewportTransform(layout, sv, svBbox, svRect);
      const svPivot = svBbox ? getViewPivotMm(sv, svBbox) : undefined;
      if (!activeView || sv.id !== activeView.id) {
        viewTransformMap.set(sv.id, {
          originX: svVt.originMm.x,
          originY: svVt.originMm.y,
          scale: svVt.scale,
          rect: svRect,
          rotationDeg: sv.rotationDeg ?? 0,
          pivotMm: svPivot ?? getViewPivotMm(sv, svBbox),
        });
        if (sv.ed2dPath) {
          viewClipIndexMap.set(sv.id, 1 + extraViews.length);
          extraViews.push({
            ed2dPath: sv.ed2dPath,
            viewTransform: buildViewExportTransform(sv, svVt.originMm, svVt.scale, svVt.clipRectMm, svRect, svPivot),
          });
        }
      }
    }

    const sheetLayerId = 0;
    // Border (viewport boundary is hover-only unless sv.showBorder is true; clipRectMm still clips model geometry)
    polylines.push({
      points: rectToPolyline(
        layout.borderRect.x,
        layout.borderRect.y,
        layout.borderRect.width,
        layout.borderRect.height
      ),
      closed: true,
      rgba: COLOR_DARK,
      layerId: sheetLayerId,
      lineweightMm: layout.outerBorderLineweightMm,
      linetype: "Continuous",
    });
    if (layout.zoneOuterFrameRect) {
      polylines.push({
        points: rectToPolyline(
          layout.zoneOuterFrameRect.x,
          layout.zoneOuterFrameRect.y,
          layout.zoneOuterFrameRect.width,
          layout.zoneOuterFrameRect.height
        ),
        closed: true,
        rgba: COLOR_DARK,
        layerId: sheetLayerId,
        lineweightMm: layout.outerBorderLineweightMm,
        linetype: "Continuous",
      });
    }
    for (const zl of layout.zoneLines) {
      lines.push({
        x0: zl.p0.x,
        y0: zl.p0.y,
        x1: zl.p1.x,
        y1: zl.p1.y,
        rgba: COLOR_DARK,
        layerId: sheetLayerId,
        lineweightMm: zl.lineweightMm,
        linetype: "Continuous",
      });
    }
    for (const zt of layout.zoneLabels) {
      texts.push({
        x: zt.x,
        y: zt.y,
        text: zt.text,
        heightMm: zt.heightMm,
        rotationDeg: 0,
        align: zt.align,
        vAlign: "middle",
        rgba: COLOR_MUTED,
        layerId: sheetLayerId,
        fontFamily: MONO_FONT_STACK,
      });
    }
    // Centering marks (ISO 5457) & corner crop marks
    for (const cm of [...layout.centerMarkLines, ...layout.cropMarkLines]) {
      lines.push({
        x0: cm.p0.x,
        y0: cm.p0.y,
        x1: cm.p1.x,
        y1: cm.p1.y,
        rgba: COLOR_DARK,
        layerId: sheetLayerId,
        lineweightMm: cm.lineweightMm,
        linetype: "Continuous",
      });
    }
    if (!layout.omitTitleBlockOuterRect) {
      polygons.push({
        points: rectToPolyline(
          layout.titleBlockRect.x,
          layout.titleBlockRect.y,
          layout.titleBlockRect.width,
          layout.titleBlockRect.height
        ),
        fillRgba: COLOR_WHITE,
        strokeRgba: null,
        layerId: sheetLayerId,
      });
      polylines.push({
        points: rectToPolyline(
          layout.titleBlockRect.x,
          layout.titleBlockRect.y,
          layout.titleBlockRect.width,
          layout.titleBlockRect.height
        ),
        closed: true,
        rgba: COLOR_DARK,
        layerId: sheetLayerId,
        lineweightMm: 0.5,
        linetype: "Continuous",
      });
    }
    for (const tr of layout.titleBlockRects) {
      polygons.push({
        points: rectToPolyline(tr.x, tr.y, tr.width, tr.height),
        fillRgba: tr.fillRgba ?? COLOR_WHITE,
        strokeRgba: null,
        layerId: sheetLayerId,
      });
      polylines.push({
        points: rectToPolyline(tr.x, tr.y, tr.width, tr.height),
        closed: true,
        rgba: tr.strokeRgba ?? COLOR_DARK,
        layerId: sheetLayerId,
        lineweightMm: tr.lineweightMm,
        linetype: "Continuous",
      });
    }
    for (const tl of layout.titleBlockLines) {
      lines.push({
        x0: tl.p0.x,
        y0: tl.p0.y,
        x1: tl.p1.x,
        y1: tl.p1.y,
        rgba: tl.rgba ?? COLOR_DARK,
        layerId: sheetLayerId,
        lineweightMm: tl.lineweightMm,
        linetype: tl.dashed ? "Hidden" : "Continuous",
      });
    }
    if (layout.titleBlockLogo) {
      for (const pathD of layout.titleBlockLogo.paths) {
        const logoPolys = svgPathToStyledPolylines(
          pathD,
          layout.titleBlockLogo.box,
          layout.titleBlockLogo.viewBox
        );
        for (const lp of logoPolys) {
          if (lp.closed && lp.points.length >= 3) {
            polygons.push({
              points: lp.points,
              fillRgba: COLOR_DARK,
              strokeRgba: COLOR_DARK,
              layerId: sheetLayerId,
              lineweightMm: 0.18,
            });
          } else {
            polylines.push({
              points: lp.points,
              closed: lp.closed,
              rgba: COLOR_DARK,
              layerId: sheetLayerId,
              lineweightMm: 0.25,
              linetype: "Continuous",
            });
          }
        }
      }
    }
    const resolveText = (cat: TextStyleCategory, entity?: EntityTextStyleOverrides) =>
      resolveEntityTextStyle(doc.textSettings, cat, entity);
    if (layout.rightColumnSections && layout.rightColumnSections.length > 0) {
      const colStyle = resolveText("titleBlock", {
        fontFamily: activeSheet.titleBlock.defaultFontFamily,
      });
      const colRgba = colStyle.colorRgba ?? COLOR_DARK;
      for (const sec of layout.rightColumnSections) {
        polygons.push({
          points: rectToPolyline(sec.box.x, sec.box.y, sec.box.width, sec.box.height),
          fillRgba: COLOR_WHITE,
          strokeRgba: null,
          layerId: sheetLayerId,
        });
        polylines.push({
          points: rectToPolyline(sec.box.x, sec.box.y, sec.box.width, sec.box.height),
          closed: true,
          rgba: COLOR_DARK,
          layerId: sheetLayerId,
          lineweightMm: 0.45,
          linetype: "Continuous",
        });
        if (sec.headerRect) {
          polygons.push({
            points: rectToPolyline(
              sec.headerRect.x,
              sec.headerRect.y,
              sec.headerRect.width,
              sec.headerRect.height
            ),
            fillRgba: 0xfffcfaf8,
            strokeRgba: null,
            layerId: sheetLayerId,
          });
          polylines.push({
            points: rectToPolyline(
              sec.headerRect.x,
              sec.headerRect.y,
              sec.headerRect.width,
              sec.headerRect.height
            ),
            closed: true,
            rgba: COLOR_DARK,
            layerId: sheetLayerId,
            lineweightMm: 0.35,
            linetype: "Continuous",
          });
        }
        if (sec.headerText) {
          texts.push({
            x: sec.headerText.x,
            y: sec.headerText.y,
            text: sec.headerText.text,
            heightMm: sec.headerText.heightMm,
            rotationDeg: 0,
            align: sec.headerText.align,
            vAlign: "middle",
            rgba: colRgba,
            layerId: sheetLayerId,
            fontFamily: sec.headerText.fontFamily ?? colStyle.fontFamily,
            bold: true,
            italic: colStyle.italic,
            ...(sec.headerRect
              ? {
                  clipRectMm: [
                    sec.headerRect.x,
                    sec.headerRect.y,
                    sec.headerRect.width,
                    sec.headerRect.height,
                  ] as [number, number, number, number],
                }
              : {}),
          });
        }
        for (const bl of sec.bodyLines) {
          texts.push({
            x: bl.x,
            y: bl.y,
            text: bl.text,
            heightMm: bl.heightMm,
            rotationDeg: 0,
            align: bl.align,
            rgba: colRgba,
            layerId: sheetLayerId,
            fontFamily: bl.fontFamily ?? colStyle.fontFamily,
            bold: colStyle.bold,
            italic: colStyle.italic,
            clipRectMm: [
              sec.box.x + 1,
              sec.box.y + 1,
              Math.max(1, sec.box.width - 2),
              Math.max(1, sec.box.height - 2),
            ],
          });
        }
      }
    }
    for (const tt of layout.titleBlockTexts) {
      const ttStyle = resolveText("titleBlock", {
        textStylePresetId: tt.textStylePresetId,
        fontFamily: tt.fontFamily ?? activeSheet.titleBlock.defaultFontFamily,
        bold: tt.bold,
        italic: tt.italic,
      });
      const fieldH = tt.heightMm || ttStyle.fontSizeMm;
      if (tt.label) {
        texts.push({
          x: tt.x,
          y: tt.y + fieldH + 1.0,
          text: tt.label,
          heightMm: Math.max(1.2, 1.5),
          rotationDeg: 0,
          align: tt.align,
          rgba: COLOR_MUTED,
          layerId: sheetLayerId,
          fontFamily: ttStyle.fontFamily,
          bold: true,
        });
      }
      const splitLines = tt.text.replace(/\r\n/g, "\n").split("\n");
      const stepMm = fieldH * 1.55;
      splitLines.forEach((ln, li) => {
        if (!ln.trim()) return;
        texts.push({
          x: tt.x,
          y: tt.y - li * stepMm,
          text: ln,
          heightMm: fieldH,
          rotationDeg: 0,
          align: tt.align,
          rgba: tt.rgba ?? ttStyle.colorRgba ?? COLOR_DARK,
          layerId: sheetLayerId,
          fontFamily: ttStyle.fontFamily,
          bold: ttStyle.bold,
          italic: ttStyle.italic,
        });
      });
    }

    // On-sheet BOM tables (already stored in sheet mm, respecting custom columns)
    for (const table of doc.bomTables) {
      if (table.sheetId !== activeSheet.id) continue;
      const bomStyle = resolveText("table", table);
      const bomRgba = bomStyle.colorRgba ?? COLOR_DARK;
      const bomGrid = buildBomTableGrid(table);
      const cols =
        table.columns && table.columns.length > 0
          ? table.columns.map((c, ci) => ({ ...c, widthMm: bomGrid.colWidths[ci] ?? c.widthMm }))
          : [
              { key: "itemNumber", header: "ITEM", widthMm: bomGrid.colWidths[0] ?? 14 },
              { key: "partNumber", header: "PART NO.", widthMm: bomGrid.colWidths[1] ?? 34 },
              { key: "description", header: "DESCRIPTION", widthMm: bomGrid.colWidths[2] ?? 48 },
              { key: "material", header: "MATERIAL", widthMm: bomGrid.colWidths[3] ?? 30 },
              { key: "quantity", header: "QTY", widthMm: bomGrid.colWidths[4] ?? 14 },
              { key: "massKg", header: "MASS", widthMm: bomGrid.colWidths[5] ?? 18 },
            ];
      const totalW = bomGrid.width;
      const rowH = bomGrid.rowHeight;
      const totalRows = table.rows.length + 1;
      const x0 = bomGrid.x0;
      const yTop = bomGrid.yBottom + totalRows * rowH;

      // White table backing + subtle header band fill
      polygons.push({
        points: rectToPolyline(x0, table.originMm.y, totalW, totalRows * rowH),
        fillRgba: COLOR_WHITE,
        strokeRgba: null,
        layerId: sheetLayerId,
      });
      polygons.push({
        points: rectToPolyline(x0, yTop - rowH, totalW, rowH),
        fillRgba: 0xfffcfaf8,
        strokeRgba: null,
        layerId: sheetLayerId,
      });
      polylines.push({
        points: rectToPolyline(x0, table.originMm.y, totalW, totalRows * rowH),
        closed: true,
        rgba: COLOR_DARK,
        layerId: sheetLayerId,
        lineweightMm: 0.35,
        linetype: "Continuous",
      });
      for (let ri = 1; ri < totalRows; ri++) {
        const y = yTop - ri * rowH;
        lines.push({
          x0,
          y0: y,
          x1: x0 + totalW,
          y1: y,
          rgba: ri === 1 ? COLOR_DARK : COLOR_MUTED,
          layerId: sheetLayerId,
          lineweightMm: ri === 1 ? 0.30 : 0.18,
          linetype: "Continuous",
        });
      }
      let cx = x0;
      const bomHeaderH = table.fontSizeMm
        ? table.fontSizeMm * 1.09
        : Math.max(2.35, bomStyle.fontSizeMm * 1.07);
      for (let ci = 0; ci < cols.length; ci++) {
        const colW = cols[ci].widthMm;
        if (ci > 0) {
          lines.push({
            x0: cx,
            y0: yTop,
            x1: cx,
            y1: table.originMm.y,
            rgba: COLOR_MUTED,
            layerId: sheetLayerId,
            lineweightMm: 0.18,
            linetype: "Continuous",
          });
        }
        texts.push({
          x: cx + 1.5,
          y: yTop - rowH * 0.65,
          text: cols[ci].header,
          heightMm: bomHeaderH,
          rotationDeg: 0,
          align: "left",
          rgba: bomRgba,
          layerId: sheetLayerId,
          fontFamily: bomStyle.fontFamily,
          bold: true,
          italic: bomStyle.italic,
          clipRectMm: [cx + 0.5, yTop - rowH, Math.max(1, colW - 1), rowH],
        });
        cx += colW;
      }
      table.rows.forEach((row, ri) => {
        const y = yTop - (ri + 1.65) * rowH;
        let colX = x0;
        cols.forEach((col) => {
          let val = "";
          if (col.key === "itemNumber") val = String(row.itemNumber);
          else if (col.key === "partNumber") val = row.partNumber;
          else if (col.key === "description") val = row.description;
          else if (col.key === "material") val = row.material;
          else if (col.key === "quantity") val = String(row.quantity);
          else if (col.key === "massKg") val = row.massKg.toFixed(1);
          else val = row.customProperties?.[col.key] ?? "";
          texts.push({
            x: colX + 1.5,
            y,
            text: val,
            heightMm: table.fontSizeMm ?? bomStyle.fontSizeMm,
            rotationDeg: 0,
            align: "left",
            rgba: bomRgba,
            layerId: sheetLayerId,
            fontFamily: bomStyle.fontFamily,
            bold: bomStyle.bold,
            italic: bomStyle.italic,
            clipRectMm: [colX + 0.5, yTop - (ri + 2) * rowH, Math.max(1, col.widthMm - 1), rowH],
          });
          colX += col.widthMm;
        });
      });
    }

    // On-sheet Custom Tables (shared wrapped multi-line layout)
    for (const table of doc.customTables) {
      if (table.sheetId !== activeSheet.id) continue;
      const tblLayer = table.layerId ?? sheetLayerId;
      if (!isLayerExportable(doc.layers[tblLayer])) continue;
      const tblStyle = resolveText("table", table);
      const tblRgba = tblStyle.colorRgba ?? COLOR_DARK;
      const tbl = computeWrappedCustomTableLayout({
        ...table,
        fontSizeMm: table.fontSizeMm ?? tblStyle.fontSizeMm,
      });
      const x0 = tbl.x0Mm;
      const padV = Math.max(1.1, tbl.fontSizeMm * 0.55);

      polygons.push({
        points: rectToPolyline(x0, tbl.yBottomMm, tbl.totalWidthMm, tbl.totalHeightMm),
        fillRgba: COLOR_WHITE,
        strokeRgba: null,
        layerId: tblLayer,
      });
      if (tbl.showTitle && table.title) {
        polygons.push({
          points: rectToPolyline(x0, tbl.headerYTopMm, tbl.totalWidthMm, tbl.titleHeightMm),
          fillRgba: 0xfff9f5f1, // #f1f5f9 in ABGR
          strokeRgba: null,
          layerId: tblLayer,
        });
      }
      polylines.push({
        points: rectToPolyline(x0, tbl.yBottomMm, tbl.totalWidthMm, tbl.totalHeightMm),
        closed: true,
        rgba: COLOR_DARK,
        layerId: tblLayer,
        lineweightMm: 0.35,
        linetype: "Continuous",
      });
      if (tbl.showTitle && table.title) {
        lines.push({
          x0,
          y0: tbl.headerYTopMm,
          x1: x0 + tbl.totalWidthMm,
          y1: tbl.headerYTopMm,
          rgba: COLOR_DARK,
          layerId: tblLayer,
          lineweightMm: 0.25,
          linetype: "Continuous",
        });
        texts.push({
          x: x0 + tbl.totalWidthMm * 0.5,
          y: tbl.yTopMm - tbl.titleHeightMm * 0.5,
          text: table.title,
          heightMm: tbl.fontSizeMm * 1.18,
          rotationDeg: 0,
          align: "center",
          vAlign: "middle",
          rgba: tblRgba,
          layerId: tblLayer,
          fontFamily: tblStyle.fontFamily,
          bold: true,
          italic: tblStyle.italic,
          clipRectMm: [x0, tbl.headerYTopMm, tbl.totalWidthMm, tbl.titleHeightMm],
        });
      }
      // Header bottom divider (strong rule separating header block from body)
      const headerBottom = tbl.headerYTopMm - tbl.headerHeightMm;
      lines.push({
        x0,
        y0: headerBottom,
        x1: x0 + tbl.totalWidthMm,
        y1: headerBottom,
        rgba: COLOR_DARK,
        layerId: tblLayer,
        lineweightMm: 0.28,
        linetype: "Continuous",
      });
      // Header cells (supports multi-row & merged headings)
      for (const cell of tbl.headerCells) {
        polygons.push({
          points: rectToPolyline(cell.xMm, cell.yTopMm - cell.heightMm, cell.widthMm, cell.heightMm),
          fillRgba: cell.centered ? 0xfff7f2ee : 0xfffcfaf8, // #eef2f7 / #f8fafc in ABGR
          strokeRgba: null,
          layerId: tblLayer,
        });
        polylines.push({
          points: rectToPolyline(cell.xMm, cell.yTopMm - cell.heightMm, cell.widthMm, cell.heightMm),
          closed: true,
          rgba: COLOR_MUTED,
          layerId: tblLayer,
          lineweightMm: 0.18,
          linetype: "Continuous",
        });
        const totalTextH = cell.lines.length * tbl.lineHeightMm;
        const topBase = cell.centered
          ? cell.yTopMm - Math.max(padV, (cell.heightMm - totalTextH) * 0.5) - tbl.fontSizeMm * 0.85
          : cell.yTopMm - padV - tbl.fontSizeMm * 0.85;
        const hdrClip: [number, number, number, number] = [
          cell.xMm + 0.4,
          cell.yTopMm - cell.heightMm,
          Math.max(1, cell.widthMm - 0.8),
          cell.heightMm,
        ];
        cell.lines.forEach((ln, li) => {
          if (!ln) return;
          texts.push({
            x: cell.centered ? cell.xMm + cell.widthMm * 0.5 : cell.xMm + 1.2,
            y: topBase - li * tbl.lineHeightMm,
            text: ln,
            heightMm: tbl.fontSizeMm,
            rotationDeg: 0,
            align: cell.centered ? "center" : "left",
            rgba: tblRgba,
            layerId: tblLayer,
            fontFamily: tblStyle.fontFamily,
            bold: true,
            italic: tblStyle.italic,
            clipRectMm: hdrClip,
          });
        });
      }
      // Body cells (supports merged cells with no internal dividers)
      for (const cell of tbl.bodyCells) {
        polylines.push({
          points: rectToPolyline(cell.xMm, cell.yTopMm - cell.heightMm, cell.widthMm, cell.heightMm),
          closed: true,
          rgba: COLOR_MUTED,
          layerId: tblLayer,
          lineweightMm: 0.18,
          linetype: "Continuous",
        });
        const bodyClip: [number, number, number, number] = [
          cell.xMm + 0.4,
          cell.yTopMm - cell.heightMm,
          Math.max(1, cell.widthMm - 0.8),
          cell.heightMm,
        ];
        cell.lines.forEach((ln, li) => {
          if (!ln) return;
          texts.push({
            x: cell.xMm + 1.2,
            y: cell.yTopMm - padV - tbl.fontSizeMm * 0.85 - li * tbl.lineHeightMm,
            text: ln,
            heightMm: tbl.fontSizeMm,
            rotationDeg: 0,
            align: "left",
            rgba: tblRgba,
            layerId: tblLayer,
            fontFamily: tblStyle.fontFamily,
            bold: tblStyle.bold,
            italic: tblStyle.italic,
            clipRectMm: bodyClip,
          });
        });
      }
    }

    // Circular Detail borders, optional rectangular view borders & 2-line Inventor view captions with zone cross-references
    const tb = activeSheet.titleBlock;
    for (const sv of sheetViews) {
      const svT = viewTransformMap.get(sv.id);
      if (!svT) continue;
      const vr = svT.rect;
      const isCircularDetail = sv.kind === "detail" && sv.detailBoundaryStyle !== "rectangle";
      const cx = vr.x + vr.width * 0.5;
      const cy = vr.y + vr.height * 0.5;
      const r = Math.min(vr.width, vr.height) * 0.5;
      if (isCircularDetail) {
        circles.push({
          cx,
          cy,
          radius: r,
          rgba: COLOR_DARK,
          layerId: sheetLayerId,
          lineweightMm: 0.35,
          linetype: "Continuous",
        });
      } else if (sv.showBorder === true) {
        polylines.push({
          points: rectToPolyline(vr.x, vr.y, vr.width, vr.height),
          closed: true,
          rgba: COLOR_MUTED,
          layerId: sheetLayerId,
          lineweightMm: 0.25,
          linetype: "Continuous",
        });
      }
      if (sv.showLabel !== false) {
        const labelOffX = sv.labelOffsetMm?.x ?? 0;
        const labelOffY = sv.labelOffsetMm?.y ?? 0;
        const capX = cx + labelOffX;
        const capY = (isCircularDetail ? cy - r - 5.0 : vr.y - 5.0) + labelOffY;
        const line1 = buildViewCaptionLine1(sv.kind, sv.name, sv.label);
        let zoneSuffix = "";
        if (sv.showZoneRef !== false && sv.parentViewId !== undefined) {
          const ptT = viewTransformMap.get(sv.parentViewId);
          if (ptT) {
            let refPt: Point2DMm = { x: ptT.rect.x + ptT.rect.width * 0.5, y: ptT.rect.y + ptT.rect.height * 0.5 };
            const pView = doc.views.find((v) => v.id === sv.parentViewId);
            if (sv.kind === "detail" && sv.detailCenterMm) {
              refPt = modelToSheetPoint(
                sv.detailCenterMm,
                { originMm: { x: ptT.originX, y: ptT.originY }, scale: ptT.scale },
                ptT.pivotMm,
                ptT.rotationDeg
              );
            } else if (sv.cuttingPlanePolyline && sv.cuttingPlanePolyline.length >= 2) {
              const p0 = sv.cuttingPlanePolyline[0];
              const p1 = sv.cuttingPlanePolyline[sv.cuttingPlanePolyline.length - 1];
              refPt = modelToSheetPoint(
                { x: 0.5 * (p0.x + p1.x), y: 0.5 * (p0.y + p1.y) },
                { originMm: { x: ptT.originX, y: ptT.originY }, scale: ptT.scale },
                ptT.pivotMm,
                ptT.rotationDeg
              );
            } else if (pView?.viewportRectMm) {
              refPt = {
                x: ptT.rect.x + ptT.rect.width * 0.5,
                y: ptT.rect.y + ptT.rect.height * 0.5,
              };
            }
            const zRef = getSheetZoneRef(
              layout,
              refPt,
              tb.zoneColumns,
              tb.zoneRows,
              tb.reverseZoneColumns,
              tb.bottomToTopZoneRows
            );
            if (zRef) zoneSuffix = ` / ${zRef}`;
          }
        }
        const capStyle = resolveText("general");
        texts.push({
          x: capX,
          y: capY,
          text: line1,
          heightMm: 3.2,
          rotationDeg: 0,
          align: "center",
          rgba: COLOR_DARK,
          layerId: sheetLayerId,
          fontFamily: capStyle.fontFamily,
          bold: true,
        });
        texts.push({
          x: capX,
          y: capY - 3.8,
          text: `SCALE ${formatScaleRatio(sv.scale).replace(":", "/")}${zoneSuffix}`,
          heightMm: 2.4,
          rotationDeg: 0,
          align: "center",
          rgba: COLOR_MUTED,
          layerId: sheetLayerId,
          fontFamily: capStyle.fontFamily,
        });
      }
    }

    // On-sheet Scale Bars
    for (const bar of doc.scaleBars) {
      if (bar.sheetId !== activeSheet.id) continue;
      const barView = bar.viewId !== undefined ? doc.views.find((v) => v.id === bar.viewId) : undefined;
      const geom = buildScaleBarGeometry(bar, barView?.scale ?? activeView?.scale ?? 0.01);
      for (const r of geom.rects) {
        polygons.push({
          points: rectToPolyline(r.x, r.y, r.width, r.height),
          fillRgba: r.filled ? COLOR_DARK : COLOR_WHITE,
          strokeRgba: COLOR_DARK,
          layerId: sheetLayerId,
          lineweightMm: 0.25,
        });
      }
      for (const l of geom.lines) {
        lines.push({
          x0: l.p0.x,
          y0: l.p0.y,
          x1: l.p1.x,
          y1: l.p1.y,
          rgba: COLOR_DARK,
          layerId: sheetLayerId,
          lineweightMm: 0.25,
          linetype: "Continuous",
        });
      }
      for (const t of geom.texts) {
        texts.push({
          x: t.x,
          y: t.y,
          text: t.text,
          heightMm: t.heightMm,
          rotationDeg: 0,
          align: t.align,
          vAlign: "middle",
          rgba: COLOR_DARK,
          layerId: sheetLayerId,
          fontFamily: generalFont,
          bold: t.bold,
        });
      }
    }

    // On-sheet Compasses
    for (const compass of doc.compasses) {
      if (compass.sheetId !== activeSheet.id) continue;
      const geom = buildCompassGeometry(compass);
      for (const c of geom.circles) {
        circles.push({
          cx: c.cx,
          cy: c.cy,
          radius: c.radius,
          rgba: COLOR_DARK,
          layerId: sheetLayerId,
          lineweightMm: 0.25,
          linetype: "Continuous",
        });
      }
      for (const l of geom.lines) {
        lines.push({
          x0: l.p0.x,
          y0: l.p0.y,
          x1: l.p1.x,
          y1: l.p1.y,
          rgba: COLOR_DARK,
          layerId: sheetLayerId,
          lineweightMm: 0.25,
          linetype: "Continuous",
        });
      }
      for (const pg of geom.polygons) {
        polygons.push({
          points: pg.points.map((p) => [p.x, p.y]),
          fillRgba: pg.filled ? COLOR_DARK : COLOR_WHITE,
          strokeRgba: COLOR_DARK,
          layerId: sheetLayerId,
          lineweightMm: 0.25,
        });
      }
      for (const t of geom.texts) {
        texts.push({
          x: t.x,
          y: t.y,
          text: t.text,
          heightMm: t.heightMm,
          rotationDeg: 0,
          align: t.align,
          vAlign: "middle",
          rgba: COLOR_DARK,
          layerId: sheetLayerId,
          fontFamily: generalFont,
          bold: t.bold,
        });
      }
    }
  }

  const belongsToExport = (viewId?: number, sheetId?: string): boolean => {
    if (mode === "sheet" && activeSheet) {
      if (sheetId && sheetId !== activeSheet.id) return false;
      if (viewId !== undefined) return activeSheetViewIds.has(viewId);
      return activeView !== undefined || sheetId === activeSheet.id;
    }
    if (viewId !== undefined && activeView) return viewId === activeView.id;
    return true;
  };

  // Transform model-space coordinates into output coordinates (sheet mm or model mm)
  const getVt = (viewId?: number) => {
    if (viewId !== undefined) {
      const hit = viewTransformMap.get(viewId);
      if (hit) return hit;
    }
    const activeHit = activeView ? viewTransformMap.get(activeView.id) : undefined;
    if (activeHit) return activeHit;
    return {
      originX,
      originY,
      scale,
      rotationDeg: activeView?.rotationDeg ?? 0,
      pivotMm: getViewPivotMm(activeView, options?.modelBbox2d),
    };
  };
  const txFor = (viewId?: number) => {
    const vt = getVt(viewId);
    return (p: Point2DMm): [number, number] => {
      if (mode !== "sheet") {
        const rad = (vt.rotationDeg * Math.PI) / 180;
        if (Math.abs(rad) > 1e-6) {
          const c = Math.cos(rad);
          const s = Math.sin(rad);
          const rx = p.x - vt.pivotMm.x;
          const ry = p.y - vt.pivotMm.y;
          return [vt.pivotMm.x + rx * c - ry * s, vt.pivotMm.y + rx * s + ry * c];
        }
        return [vt.originX + p.x * vt.scale, vt.originY + p.y * vt.scale];
      }
      const out = modelToSheetPoint(
        p,
        { originMm: { x: vt.originX, y: vt.originY }, scale: vt.scale },
        vt.pivotMm,
        vt.rotationDeg
      );
      return [out.x, out.y];
    };
  };
  const tsFor = (viewId?: number) => {
    const vt = getVt(viewId);
    return (len: number): number => len * vt.scale;
  };
  const textHFor = (viewId: number | undefined, rawMm: number): number => {
    const s = getVt(viewId).scale;
    return mode === "sheet" ? Math.max(2.0, rawMm * s) : Math.max(1.5, rawMm);
  };
  const globalHiddenSet = new Set<number>(hiddenNodeIds);

  // Section cut-fill loops on all active sheet views (or active view in model mode)
  const cutTargetViews =
    mode === "sheet" && activeSheet
      ? sheetViews
      : activeView
      ? [activeView]
      : [];
  for (const cv of cutTargetViews) {
    if (!cv.cutLoops || cv.cutLoops.length === 0) continue;
    const cvTx = txFor(cv.id);
    const cvClipIdx = viewClipIndexMap.get(cv.id);
    const cvScale = Math.max(getVt(cv.id).scale, 1e-4);
    const cvBbox = options?.viewBboxes?.get(cv.id) ?? options?.modelBbox2d;
    const cvDiag = cvBbox ? Math.hypot(cvBbox[2] - cvBbox[0], cvBbox[3] - cvBbox[1]) : 3600;
    const hatchScale =
      mode === "sheet"
        ? Math.max(0.05, 2.5 / (3.5 * cvScale))
        : Math.max(0.15, cvDiag / 180);
    const pat =
      cv.zCut.cutFillHatchPattern === "CROSS"
        ? "ANSI32"
        : cv.zCut.cutFillHatchPattern;
    const viewHiddenSet =
      cv.hiddenNodeIds && cv.hiddenNodeIds.length > 0
        ? new Set<number>(expandHiddenNodesTransitively(doc.xcafNodes, cv.hiddenNodeIds))
        : null;
    for (const loop of cv.cutLoops) {
      if (globalHiddenSet.has(loop.nodeId) || viewHiddenSet?.has(loop.nodeId)) continue;
      const boundary = loop.points.map(([x, y]) => ({ x, y }));
      const baseRgba = cv.zCut.cutFillRgba || loop.rgba;
      const fillRgba =
        pat === "SOLID"
          ? applyRgbaOpacity(baseRgba, 0.35)
          : applyRgbaOpacity(baseRgba, 0.12);
      polygons.push({
        points: boundary.map(cvTx),
        fillRgba,
        strokeRgba: baseRgba,
        layerId: 0,
        lineweightMm: 0.18,
        ...(cvClipIdx !== undefined ? { clipViewIndex: cvClipIdx } : {}),
      });
      if (pat !== "SOLID") {
        const segs = generateHatchLines(boundary, pat, hatchScale, 45);
        for (const s of segs) {
          const [x0, y0] = cvTx(s.p0);
          const [x1, y1] = cvTx(s.p1);
          lines.push({
            x0,
            y0,
            x1,
            y1,
            rgba: baseRgba,
            layerId: 0,
            lineweightMm: 0.18,
            linetype: "Continuous",
            ...(cvClipIdx !== undefined ? { clipViewIndex: cvClipIdx } : {}),
          });
        }
      }
    }
  }

  // User 2D hatches (supports both model-space view hatches and sheet-space hatches)
  for (const h of doc.hatches) {
    const layer = doc.layers[h.layerId];
    if (!isLayerExportable(layer)) continue;
    const isSheetSpace = h.space === "sheet";
    if (isSheetSpace) {
      if (mode !== "sheet" || !activeSheet || h.sheetId !== activeSheet.id) continue;
    } else if (!belongsToExport(h.viewId, h.sheetId)) {
      continue;
    }
    const hTx = isSheetSpace ? ((p: Point2DMm): [number, number] => [p.x, p.y]) : txFor(h.viewId);
    const baseRgba = layer?.colorOverrideRgba ?? h.rgba;
    const strokeRgba = applyRgbaOpacity(baseRgba, h.opacity ?? layer?.opacity);
    const fillRgba =
      h.pattern === "SOLID"
        ? applyRgbaOpacity(baseRgba, (h.opacity ?? 0.35) * (layer?.opacity ?? 1.0))
        : applyRgbaOpacity(baseRgba, 0.08 * (h.opacity ?? 1.0) * (layer?.opacity ?? 1.0));
    polygons.push({
      points: h.boundary.map(hTx),
      fillRgba,
      strokeRgba,
      layerId: h.layerId,
      lineweightMm: 0.18,
    });
    if (h.pattern !== "SOLID") {
      const segs = generateHatchLines(h.boundary, h.pattern, h.scale, h.angleDeg);
      for (const s of segs) {
        const [x0, y0] = hTx(s.p0);
        const [x1, y1] = hTx(s.p1);
        lines.push({
          x0,
          y0,
          x1,
          y1,
          rgba: strokeRgba,
          layerId: h.layerId,
          lineweightMm: 0.18,
          linetype: "Continuous",
        });
      }
    }
  }

  // 2D sketch entities
  for (const sk of doc.sketchEntities) {
    if (!belongsToExport(sk.viewId, sk.sheetId)) continue;
    const layer = doc.layers[sk.layerId];
    if (!isLayerExportable(layer)) continue;
    const sTx = txFor(sk.viewId);
    const sTs = tsFor(sk.viewId);
    const viewRotDeg = (doc.views.find((v) => v.id === sk.viewId) ?? activeView)?.rotationDeg ?? 0;
    const baseRgba = layer?.colorOverrideRgba ?? COLOR_DARK;
    const rgba = applyRgbaOpacity(baseRgba, sk.opacity ?? layer?.opacity);
    const lw = layer?.lineweightMm ?? 0.25;
    const lt: LinetypeId = sk.linetype ?? layer?.linetype ?? "Continuous";
    if (sk.kind === "line") {
      const [x0, y0] = sTx(sk.p0);
      const [x1, y1] = sTx(sk.p1);
      lines.push({ x0, y0, x1, y1, rgba, layerId: sk.layerId, lineweightMm: lw, linetype: lt });
    } else if (sk.kind === "polyline") {
      polylines.push({
        points: sk.points.map(sTx),
        closed: sk.closed,
        rgba,
        layerId: sk.layerId,
        lineweightMm: lw,
        linetype: lt,
      });
    } else if (sk.kind === "rectangle") {
      const xMin = Math.min(sk.p0.x, sk.p1.x);
      const xMax = Math.max(sk.p0.x, sk.p1.x);
      const yMin = Math.min(sk.p0.y, sk.p1.y);
      const yMax = Math.max(sk.p0.y, sk.p1.y);
      polylines.push({
        points: [
          sTx({ x: xMin, y: yMin }),
          sTx({ x: xMax, y: yMin }),
          sTx({ x: xMax, y: yMax }),
          sTx({ x: xMin, y: yMax }),
        ],
        closed: true,
        rgba,
        layerId: sk.layerId,
        lineweightMm: lw,
        linetype: lt,
      });
    } else if (sk.kind === "circle") {
      const [cx, cy] = sTx(sk.center);
      circles.push({
        cx,
        cy,
        radius: Math.max(0.05, sTs(sk.radiusMm)),
        rgba,
        layerId: sk.layerId,
        lineweightMm: lw,
        linetype: lt,
      });
    } else if (sk.kind === "arc") {
      const [cx, cy] = sTx(sk.center);
      arcs.push({
        cx,
        cy,
        radius: Math.max(0.05, sTs(sk.radiusMm)),
        startDeg: (sk.startAngleRad * 180) / Math.PI + viewRotDeg,
        endDeg: (sk.endAngleRad * 180) / Math.PI + viewRotDeg,
        rgba,
        layerId: sk.layerId,
        lineweightMm: lw,
        linetype: lt,
      });
    } else if (sk.kind === "spline" && sk.controlPoints.length >= 2) {
      polylines.push({
        points: sampleCatmullRom(sk.controlPoints).map(sTx),
        closed: false,
        rgba,
        layerId: sk.layerId,
        lineweightMm: lw,
        linetype: lt,
      });
    }
  }

  // Dimensions (crisp black ink on sheet mode, honoring displayUnits & text styles)
  for (const dim of doc.dimensions) {
    if (!belongsToExport(dim.viewId)) continue;
    const layer = doc.layers[dim.layerId];
    if (!isLayerExportable(layer)) continue;
    const ownerView = doc.views.find((v) => v.id === dim.viewId) ?? activeView;
    const dTx = txFor(dim.viewId);
    const dTs = tsFor(dim.viewId);
    const prim = buildDimensionGeometry(dim, ownerView);
    const dimLabel = formatDimensionLabel(dim, doc.displayUnits ?? "mm");
    const viewRotDeg = ownerView?.rotationDeg ?? 0;
    const dimStyle = resolveEntityTextStyle(doc.textSettings, "dimension", dim);
    const rgba = applyRgbaOpacity(
      layer?.colorOverrideRgba ?? (mode === "sheet" ? COLOR_DARK : COLOR_ACCENT),
      layer?.opacity
    );
    const dimTextRgba = applyRgbaOpacity(dimStyle.colorRgba ?? rgba, layer?.opacity);
    const dimLw = layer?.lineweightMm ?? 0.18;
    for (const l of prim.lines) {
      const [x0, y0] = dTx(l.p0);
      const [x1, y1] = dTx(l.p1);
      lines.push({
        x0,
        y0,
        x1,
        y1,
        rgba,
        layerId: dim.layerId,
        lineweightMm: dimLw,
        linetype: l.dashed ? "Hidden" : "Continuous",
      });
    }
    for (const a of prim.arcs) {
      const [cx, cy] = dTx(a.center);
      arcs.push({
        cx,
        cy,
        radius: Math.max(0.05, dTs(a.radiusMm)),
        startDeg: a.startDeg + viewRotDeg,
        endDeg: a.endDeg + viewRotDeg,
        rgba,
        layerId: dim.layerId,
        lineweightMm: dimLw,
        linetype: "Continuous",
      });
    }
    for (const pg of prim.polygons) {
      polygons.push({
        points: pg.map(dTx),
        fillRgba: rgba,
        strokeRgba: rgba,
        layerId: dim.layerId,
        lineweightMm: dimLw,
      });
    }
    const [txX, txY] = dTx({ x: prim.text.x, y: prim.text.y });
    const dimFontH =
      mode === "sheet"
        ? dim.fontSizeMm ?? dimStyle.fontSizeMm
        : dim.fontSizeMm !== undefined
        ? dim.fontSizeMm
        : textHFor(dim.viewId, prim.text.heightMm);
    const dimRotDeg = resolveDimensionTextAngleDeg(prim.text.rotationDeg, viewRotDeg, dim);
    if (mode === "sheet") {
      pushTextHalo(txX, txY, dimLabel, dimFontH, dimRotDeg, prim.text.align, dim.layerId);
    }
    texts.push({
      x: txX,
      y: txY,
      text: dimLabel,
      heightMm: dimFontH,
      rotationDeg: dimRotDeg,
      align: prim.text.align,
      vAlign: "middle",
      rgba: dimTextRgba,
      layerId: dim.layerId,
      fontFamily: dimStyle.fontFamily,
      bold: dimStyle.bold,
      italic: dimStyle.italic,
    });
  }

  // Balloons (filled arrowhead / dot leaders + opaque white bubble fill matching Inventor)
  const balloonRadiusOut = mode === "sheet" ? 4.2 : 120;
  for (const b of doc.balloons) {
    if (!belongsToExport(b.viewId)) continue;
    const layerId = b.layerId ?? 0;
    const layer = doc.layers[layerId];
    if (!isLayerExportable(layer)) continue;
    const bTx = txFor(b.viewId);
    const balStyle = resolveEntityTextStyle(doc.textSettings, "balloon", b);
    const rgba = applyRgbaOpacity(layer?.colorOverrideRgba ?? COLOR_DARK, layer?.opacity);
    const balTextRgba = applyRgbaOpacity(balStyle.colorRgba ?? rgba, layer?.opacity);
    const [lx, ly] = bTx(b.leaderTargetMm);
    const [bx, by] = bTx(b.bubbleCenterMm);
    const dx = bx - lx;
    const dy = by - ly;
    const dist = Math.hypot(dx, dy);
    const ux = dist > 1e-4 ? dx / dist : 1;
    const uy = dist > 1e-4 ? dy / dist : 0;
    const leaderEndX = dist > balloonRadiusOut ? bx - ux * balloonRadiusOut : bx;
    const leaderEndY = dist > balloonRadiusOut ? by - uy * balloonRadiusOut : by;

    lines.push({
      x0: lx,
      y0: ly,
      x1: leaderEndX,
      y1: leaderEndY,
      rgba,
      layerId,
      lineweightMm: 0.25,
      linetype: "Continuous",
    });

    if (b.leaderStyle === "dot") {
      const dr = mode === "sheet" ? 0.9 : 24;
      const dotPts: Array<[number, number]> = Array.from({ length: 12 }, (_, i) => {
        const ang = (Math.PI * 2 * i) / 12;
        return [lx + dr * Math.cos(ang), ly + dr * Math.sin(ang)];
      });
      polygons.push({
        points: dotPts,
        fillRgba: rgba,
        strokeRgba: rgba,
        layerId,
        lineweightMm: 0.18,
      });
    } else if (b.leaderStyle !== "none" && dist > 1e-3) {
      const ah = mode === "sheet" ? 3.2 : 85;
      const aw = mode === "sheet" ? 1.1 : 30;
      const px = -uy;
      const py = ux;
      polygons.push({
        points: [
          [lx, ly],
          [lx + ux * ah + px * aw, ly + uy * ah + py * aw],
          [lx + ux * ah - px * aw, ly + uy * ah - py * aw],
        ],
        fillRgba: rgba,
        strokeRgba: rgba,
        layerId,
      });
    }

    if (b.shape === "triangle") {
      const triPts: Array<[number, number]> = [
        [bx, by + balloonRadiusOut * 1.15],
        [bx - balloonRadiusOut * 1.05, by - balloonRadiusOut * 0.8],
        [bx + balloonRadiusOut * 1.05, by - balloonRadiusOut * 0.8],
      ];
      polygons.push({ points: triPts, fillRgba: COLOR_WHITE, strokeRgba: rgba, layerId, lineweightMm: 0.35 });
    } else if (b.shape === "hexagon") {
      const hexPts: Array<[number, number]> = Array.from({ length: 6 }, (_, i) => {
        const ang = (Math.PI / 3) * i;
        return [bx + balloonRadiusOut * Math.cos(ang), by + balloonRadiusOut * Math.sin(ang)];
      });
      polygons.push({ points: hexPts, fillRgba: COLOR_WHITE, strokeRgba: rgba, layerId, lineweightMm: 0.35 });
    } else {
      const circPts: Array<[number, number]> = Array.from({ length: 24 }, (_, i) => {
        const ang = (Math.PI * 2 * i) / 24;
        return [bx + balloonRadiusOut * Math.cos(ang), by + balloonRadiusOut * Math.sin(ang)];
      });
      polygons.push({ points: circPts, fillRgba: COLOR_WHITE, strokeRgba: null, layerId });
      circles.push({
        cx: bx,
        cy: by,
        radius: balloonRadiusOut,
        rgba,
        layerId,
        lineweightMm: 0.35,
        linetype: "Continuous",
      });
    }
    const balFontH =
      mode === "sheet"
        ? b.fontSizeMm ?? balStyle.fontSizeMm ?? balloonRadiusOut * 0.72
        : b.fontSizeMm ?? balloonRadiusOut * 0.72;
    if (b.shape === "split_circle") {
      lines.push({
        x0: bx - balloonRadiusOut,
        y0: by,
        x1: bx + balloonRadiusOut,
        y1: by,
        rgba,
        layerId,
        lineweightMm: 0.18,
        linetype: "Continuous",
      });
      texts.push({
        x: bx,
        y: by - balloonRadiusOut * 0.45,
        text: String(b.quantity ?? 1),
        heightMm: balFontH * 0.78,
        rotationDeg: 0,
        align: "center",
        vAlign: "middle",
        rgba: balTextRgba,
        layerId,
        fontFamily: balStyle.fontFamily,
        bold: balStyle.bold,
        italic: balStyle.italic,
      });
    }
    texts.push({
      x: bx,
      y: b.shape === "split_circle" ? by + balloonRadiusOut * 0.45 : by,
      text: b.customLabel ?? String(b.itemNumber),
      heightMm: balFontH,
      rotationDeg: 0,
      align: "center",
      vAlign: "middle",
      rgba: balTextRgba,
      layerId,
      fontFamily: balStyle.fontFamily,
      bold: balStyle.bold,
      italic: balStyle.italic,
    });
  }

  // Derived view callouts on all parent views on the active sheet (black ink + zone refs on sheet)
  const calloutSectionCol = mode === "sheet" ? COLOR_DARK : COLOR_SECTION;
  const calloutDetailCol = mode === "sheet" ? COLOR_DARK : COLOR_DETAIL;
  for (const cv of doc.views) {
    if (cv.parentViewId === undefined || cv.suppressed) continue;
    const isParentVisible =
      mode === "sheet"
        ? viewTransformMap.has(cv.parentViewId)
        : cv.parentViewId === activeView?.id;
    if (!isParentVisible) continue;
    const pTx = txFor(cv.parentViewId);
    const pTs = tsFor(cv.parentViewId);

    let childZoneRef = "";
    if (mode === "sheet" && sheetLayout && activeSheet && cv.showZoneRef !== false) {
      const cvT = viewTransformMap.get(cv.id);
      if (cvT) {
        const tb = activeSheet.titleBlock;
        childZoneRef = getSheetZoneRef(
          sheetLayout,
          { x: cvT.rect.x + cvT.rect.width * 0.5, y: cvT.rect.y + cvT.rect.height * 0.5 },
          tb.zoneColumns,
          tb.zoneRows,
          tb.reverseZoneColumns,
          tb.bottomToTopZoneRows
        );
      }
    }

    const calloutOffX = mode === "sheet"
      ? (cv.calloutLabelOffsetMm?.x ?? 0)
      : (cv.calloutLabelOffsetMm?.x ?? 0) / Math.max(pTs(1), 1e-6);
    const calloutOffY = mode === "sheet"
      ? (cv.calloutLabelOffsetMm?.y ?? 0)
      : (cv.calloutLabelOffsetMm?.y ?? 0) / Math.max(pTs(1), 1e-6);

    if (cv.cuttingPlanePolyline && cv.cuttingPlanePolyline.length >= 2) {
      const g = buildSectionCalloutGeometry(cv.cuttingPlanePolyline, cv.label ?? "A", cv.sectionFlip);
      for (const l of g.lines) {
        const [x0, y0] = pTx(l.p0);
        const [x1, y1] = pTx(l.p1);
        lines.push({
          x0,
          y0,
          x1,
          y1,
          rgba: calloutSectionCol,
          layerId: 0,
          lineweightMm: l.thick ? 0.7 : 0.25,
          linetype: l.dashed ? "Section" : "Continuous",
        });
      }
      for (const pg of g.arrows) {
        polygons.push({
          points: pg.map(pTx),
          fillRgba: calloutSectionCol,
          strokeRgba: calloutSectionCol,
          layerId: 0,
        });
      }
      for (const lb of g.labels) {
        const [lx, ly] = pTx({ x: lb.x, y: lb.y });
        const lblText = childZoneRef ? `${lb.text} / ${childZoneRef}` : lb.text;
        const lblH = mode === "sheet" ? 3.5 : 120;
        if (mode === "sheet") {
          pushTextHalo(lx + calloutOffX, ly + calloutOffY, lblText, lblH, 0, "center", 0);
        }
        texts.push({
          x: lx + calloutOffX,
          y: ly + calloutOffY,
          text: lblText,
          heightMm: lblH,
          rotationDeg: 0,
          align: "center",
          vAlign: "middle",
          rgba: calloutSectionCol,
          layerId: 0,
          fontFamily: generalFont,
          bold: true,
        });
      }
    }
    if (cv.kind === "detail" && cv.detailCenterMm && cv.detailRadiusMm) {
      const d = buildDetailCalloutGeometry(cv.detailCenterMm, cv.detailRadiusMm, cv.label ?? "B");
      const [cx, cy] = pTx(d.center);
      circles.push({
        cx,
        cy,
        radius: Math.max(0.5, pTs(d.radiusMm)),
        rgba: calloutDetailCol,
        layerId: 0,
        lineweightMm: 0.35,
        linetype: "Hidden",
      });
      const [p0x, p0y] = pTx(d.leaderLine.p0);
      const [p1x, p1y] = pTx(d.leaderLine.p1);
      lines.push({
        x0: p0x,
        y0: p0y,
        x1: p1x,
        y1: p1y,
        rgba: calloutDetailCol,
        layerId: 0,
        lineweightMm: 0.25,
        linetype: "Continuous",
      });
      const [lx, ly] = pTx({ x: d.label.x, y: d.label.y });
      const detText = mode === "sheet"
        ? (childZoneRef ? `${cv.label ?? "B"} / ${childZoneRef}` : (cv.label ?? "B"))
        : d.label.text;
      const detH = mode === "sheet" ? 3.4 : 100;
      if (mode === "sheet") {
        pushTextHalo(lx + calloutOffX, ly + calloutOffY, detText, detH, 0, "left", 0);
      }
      texts.push({
        x: lx + calloutOffX,
        y: ly + calloutOffY,
        text: detText,
        heightMm: detH,
        rotationDeg: 0,
        align: "left",
        vAlign: "middle",
        rgba: calloutDetailCol,
        layerId: 0,
        fontFamily: generalFont,
        bold: true,
      });
    }
  }

  // Break view zigzag lines across all active sheet views (or active view in model mode)
  const breakLineRgba = mode === "sheet" ? COLOR_DARK : COLOR_BREAK;
  for (const bv of cutTargetViews) {
    if (!bv.breakAxis || !bv.breakIntervals || bv.breakIntervals.length === 0) continue;
    const bvBbox =
      options?.viewBboxes?.get(bv.id) ??
      (bv.id === activeView?.id ? options?.modelBbox2d : undefined);
    if (!bvBbox) continue;
    const bvTx = txFor(bv.id);
    const bvClipIdx = viewClipIndexMap.get(bv.id);
    const brk = buildBreakLinesGeometry(
      bvBbox,
      bv.breakAxis,
      bv.breakIntervals,
      bv.breakGapMm ?? 5
    );
    for (const pl of brk.polylines) {
      polylines.push({
        points: pl.map(bvTx),
        closed: false,
        rgba: breakLineRgba,
        layerId: 0,
        lineweightMm: 0.35,
        linetype: "Continuous",
        ...(bvClipIdx !== undefined ? { clipViewIndex: bvClipIdx } : {}),
      });
    }
  }

  // Helper for emitting Phase 3 manufacturing symbols
  const emitSymbol = (prims: SymbolPrimitives, layerId = 0, viewId?: number) => {
    if (!belongsToExport(viewId)) return;
    const layer = doc.layers[layerId];
    if (!isLayerExportable(layer)) return;
    const sTx = txFor(viewId);
    const sTs = tsFor(viewId);
    const viewRotDeg = (doc.views.find((v) => v.id === viewId) ?? activeView)?.rotationDeg ?? 0;
    const symRgba = applyRgbaOpacity(layer?.colorOverrideRgba ?? COLOR_DARK, layer?.opacity);
    for (const l of prims.lines) {
      const [x0, y0] = sTx(l.p0);
      const [x1, y1] = sTx(l.p1);
      lines.push({
        x0,
        y0,
        x1,
        y1,
        rgba: symRgba,
        layerId,
        lineweightMm: l.lineweightMm ?? layer?.lineweightMm ?? 0.25,
        linetype: "Continuous",
      });
    }
    for (const c of prims.circles) {
      const [cx, cy] = sTx(c.center);
      const r = Math.max(0.4, sTs(c.radiusMm));
      if (c.filled) {
        polygons.push({
          points: Array.from({ length: 16 }, (_, i) => {
            const ang = (Math.PI * 2 * i) / 16;
            return [cx + r * Math.cos(ang), cy + r * Math.sin(ang)] as [number, number];
          }),
          fillRgba: symRgba,
          strokeRgba: symRgba,
          layerId,
          lineweightMm: 0.18,
        });
      } else {
        circles.push({
          cx,
          cy,
          radius: r,
          rgba: symRgba,
          layerId,
          lineweightMm: 0.25,
          linetype: "Continuous",
        });
      }
    }
    for (const pg of prims.polygons) {
      polygons.push({
        points: pg.points.map(sTx),
        fillRgba: pg.filled ? symRgba : COLOR_WHITE,
        strokeRgba: symRgba,
        layerId,
        lineweightMm: 0.25,
      });
    }
    for (const t of prims.texts) {
      const [txX, txY] = sTx({ x: t.x, y: t.y });
      texts.push({
        x: txX,
        y: txY,
        text: t.text,
        heightMm: textHFor(viewId, t.heightMm),
        rotationDeg: viewRotDeg,
        align: t.align,
        vAlign: "middle",
        rgba: symRgba,
        layerId,
        fontFamily: MONO_FONT_STACK,
        bold: t.bold,
      });
    }
  };

  const symSizeFor = (viewId?: number) => {
    const s = getVt(viewId).scale;
    return mode === "sheet" ? 7 / Math.max(s, 1e-5) : 260;
  };
  for (const frame of doc.gdtFrames ?? []) emitSymbol(buildGdtFramePrimitives(frame, symSizeFor(frame.viewId)), frame.layerId, frame.viewId);
  for (const tag of doc.datumTags ?? []) emitSymbol(buildDatumTagPrimitives(tag, symSizeFor(tag.viewId)), 0, tag.viewId);
  for (const sf of doc.surfaceFinishes ?? []) emitSymbol(buildSurfaceFinishPrimitives(sf, symSizeFor(sf.viewId)), 0, sf.viewId);
  for (const ws of doc.weldSymbols ?? []) emitSymbol(buildWeldSymbolPrimitives(ws, symSizeFor(ws.viewId) * 1.15), 0, ws.viewId);

  // On-sheet Revision, Hole & General tables
  const emitGridTable = (grid: TableGridGeometry, textOverride?: EntityTextStyleOverrides) => {
    const tblStyle = resolveEntityTextStyle(doc.textSettings, "table", textOverride);
    const tblRgba = tblStyle.colorRgba ?? COLOR_DARK;
    const yTop = grid.yBottom + grid.height;
    polygons.push({
      points: rectToPolyline(grid.x0, grid.yBottom, grid.width, grid.height),
      fillRgba: COLOR_WHITE,
      strokeRgba: null,
      layerId: 0,
    });
    polygons.push({
      points: rectToPolyline(grid.x0, yTop - grid.rowHeight, grid.width, grid.rowHeight),
      fillRgba: 0xfffcfaf8,
      strokeRgba: null,
      layerId: 0,
    });
    polylines.push({
      points: rectToPolyline(grid.x0, grid.yBottom, grid.width, grid.height),
      closed: true,
      rgba: COLOR_DARK,
      layerId: 0,
      lineweightMm: 0.35,
      linetype: "Continuous",
    });
    for (let ri = 1; ri <= grid.rows.length; ri++) {
      const y = yTop - ri * grid.rowHeight;
      lines.push({
        x0: grid.x0,
        y0: y,
        x1: grid.x0 + grid.width,
        y1: y,
        rgba: ri === 1 ? COLOR_DARK : COLOR_MUTED,
        layerId: 0,
        lineweightMm: ri === 1 ? 0.30 : 0.18,
        linetype: "Continuous",
      });
    }
    let cx = grid.x0;
    const gridHeaderH = textOverride?.fontSizeMm
      ? textOverride.fontSizeMm * 1.09
      : Math.max(2.35, tblStyle.fontSizeMm * 1.07);
    grid.headers.forEach((h, ci) => {
      const colW = grid.colWidths[ci] ?? 20;
      if (ci > 0) {
        lines.push({
          x0: cx,
          y0: yTop,
          x1: cx,
          y1: grid.yBottom,
          rgba: COLOR_MUTED,
          layerId: 0,
          lineweightMm: 0.18,
          linetype: "Continuous",
        });
      }
      texts.push({
        x: cx + 1.4,
        y: yTop - grid.rowHeight * 0.65,
        text: h,
        heightMm: gridHeaderH,
        rotationDeg: 0,
        align: "left",
        rgba: tblRgba,
        layerId: 0,
        fontFamily: tblStyle.fontFamily,
        bold: true,
        italic: tblStyle.italic,
        clipRectMm: [cx + 0.5, yTop - grid.rowHeight, Math.max(1, colW - 1), grid.rowHeight],
      });
      cx += colW;
    });
    grid.rows.forEach((cells, ri) => {
      const y = yTop - (ri + 1.65) * grid.rowHeight;
      let rx = grid.x0;
      cells.forEach((val, ci) => {
        const colW = grid.colWidths[ci] ?? 20;
        texts.push({
          x: rx + 1.4,
          y,
          text: val,
          heightMm: textOverride?.fontSizeMm ?? tblStyle.fontSizeMm,
          rotationDeg: 0,
          align: "left",
          rgba: tblRgba,
          layerId: 0,
          fontFamily: tblStyle.fontFamily,
          bold: tblStyle.bold,
          italic: tblStyle.italic,
          clipRectMm: [
            rx + 0.5,
            yTop - (ri + 2) * grid.rowHeight,
            Math.max(1, colW - 1),
            grid.rowHeight,
          ],
        });
        rx += colW;
      });
    });
  };
  if (mode === "sheet" && activeSheet) {
    for (const rt of doc.revisionTables ?? []) {
      if (rt.sheetId === activeSheet.id) emitGridTable(buildRevisionTableGrid(rt), rt);
    }
    for (const ht of doc.holeTables ?? []) {
      if (activeSheetViewIds.has(ht.viewId)) emitGridTable(buildHoleTableGrid(ht), ht);
    }
    for (const gt of doc.generalTables ?? []) {
      if (gt.sheetId === activeSheet.id) emitGridTable(buildGeneralTableGrid(gt), gt);
    }
    for (const sym of doc.projectionSymbols ?? []) {
      if (sym.sheetId !== activeSheet.id) continue;
      const prims = buildProjectionAngleSymbolPrimitives(sym);
      for (const l of prims.lines) {
        lines.push({
          x0: l.p0.x,
          y0: l.p0.y,
          x1: l.p1.x,
          y1: l.p1.y,
          rgba: COLOR_DARK,
          layerId: 0,
          lineweightMm: l.lineweightMm ?? 0.25,
          linetype: "Center",
        });
      }
      for (const c of prims.circles) {
        circles.push({ cx: c.center.x, cy: c.center.y, radius: c.radiusMm, rgba: COLOR_DARK, layerId: 0, lineweightMm: 0.35, linetype: "Continuous" });
      }
      for (const pg of prims.polygons) {
        polylines.push({ points: pg.points.map((p) => [p.x, p.y]), closed: true, rgba: COLOR_DARK, layerId: 0, lineweightMm: 0.35, linetype: "Continuous" });
      }
      for (const t of prims.texts) {
        texts.push({ x: t.x, y: t.y, text: t.text, heightMm: t.heightMm, rotationDeg: 0, align: t.align, rgba: COLOR_DARK, layerId: 0, fontFamily: generalFont, bold: t.bold });
      }
    }
    for (const note of doc.textNotes ?? []) {
      if (note.sheetId !== activeSheet.id) continue;
      const layer = doc.layers[note.layerId];
      if (!isLayerExportable(layer)) continue;
      const noteStyle = resolveEntityTextStyle(doc.textSettings, "general", note);
      const noteH = note.fontSizeMm ?? noteStyle.fontSizeMm;
      const noteRgba = applyRgbaOpacity(noteStyle.colorRgba ?? COLOR_DARK, layer?.opacity);
      const noteLines = note.text.replace(/\r\n/g, "\n").split("\n");
      const lineStep = noteH * 1.45;
      if (note.boxed) {
        const maxLen = Math.max(4, ...noteLines.map((ln) => ln.length));
        const bw = maxLen * noteH * 0.62 + noteH * 1.2;
        const bh = noteLines.length * lineStep + noteH * 0.8;
        const bx =
          note.align === "center"
            ? note.positionMm.x - bw * 0.5
            : note.align === "right"
            ? note.positionMm.x - bw + noteH * 0.4
            : note.positionMm.x - noteH * 0.6;
        const by = note.positionMm.y - (noteLines.length - 1) * lineStep - noteH * 0.5;
        polygons.push({
          points: rectToPolyline(bx, by, bw, bh),
          fillRgba: COLOR_WHITE,
          strokeRgba: noteRgba,
          layerId: note.layerId,
          lineweightMm: 0.25,
        });
      }
      const rotRad = ((note.rotationDeg ?? 0) * Math.PI) / 180;
      const dxDown = Math.sin(rotRad);
      const dyDown = -Math.cos(rotRad);
      noteLines.forEach((ln, li) => {
        if (!ln.length && noteLines.length > 1) return;
        texts.push({
          x: note.positionMm.x + li * lineStep * dxDown,
          y: note.positionMm.y + li * lineStep * dyDown,
          text: ln,
          heightMm: noteH,
          rotationDeg: note.rotationDeg ?? 0,
          align: note.align ?? "left",
          rgba: noteRgba,
          layerId: note.layerId,
          fontFamily: noteStyle.fontFamily,
          bold: noteStyle.bold,
          italic: noteStyle.italic,
        });
      });
    }
    for (const ldr of doc.leaderNotes ?? []) {
      if (ldr.sheetId !== activeSheet.id) continue;
      const layer = doc.layers[ldr.layerId];
      if (!isLayerExportable(layer)) continue;
      const ldrStyle = resolveEntityTextStyle(doc.textSettings, "leader", ldr);
      const effFontSize = ldr.fontSizeMm ?? ldrStyle.fontSizeMm;
      const baseRgba = ldr.rgba ?? layer?.colorOverrideRgba ?? COLOR_DARK;
      const rgba = applyRgbaOpacity(baseRgba, ldr.opacity ?? layer?.opacity);
      const textRgba = applyRgbaOpacity(ldrStyle.colorRgba ?? baseRgba, ldr.opacity ?? layer?.opacity);
      const lt: LinetypeId = ldr.linetype ?? layer?.linetype ?? "Continuous";
      const geom = buildLeaderNoteGeometry({ ...ldr, fontSizeMm: effFontSize });
      for (const l of geom.leaderLines) {
        lines.push({
          x0: l.p0.x, y0: l.p0.y,
          x1: l.p1.x, y1: l.p1.y,
          rgba, layerId: ldr.layerId, lineweightMm: layer?.lineweightMm ?? 0.25, linetype: lt,
        });
      }
      if (geom.arrowPolygon) {
        polygons.push({
          points: geom.arrowPolygon.map((p) => [p.x, p.y]),
          fillRgba: rgba,
          strokeRgba: rgba,
          layerId: ldr.layerId,
        });
      }
      for (const l of geom.arrowLines) {
        lines.push({
          x0: l.p0.x, y0: l.p0.y,
          x1: l.p1.x, y1: l.p1.y,
          rgba, layerId: ldr.layerId, lineweightMm: layer?.lineweightMm ?? 0.25, linetype: "Continuous",
        });
      }
      if (geom.arrowDot) {
        const dr = geom.arrowDot.radius;
        polygons.push({
          points: Array.from({ length: 12 }, (_, i) => {
            const ang = (Math.PI * 2 * i) / 12;
            return [geom.arrowDot!.cx + dr * Math.cos(ang), geom.arrowDot!.cy + dr * Math.sin(ang)] as [number, number];
          }),
          fillRgba: rgba,
          strokeRgba: rgba,
          layerId: ldr.layerId,
          lineweightMm: 0.18,
        });
      }
      geom.lines.forEach((lineStr, idx) => {
        texts.push({
          x: geom.textAnchor.x,
          y: geom.textAnchor.y - idx * geom.lineHeightMm,
          text: lineStr,
          heightMm: effFontSize,
          rotationDeg: 0,
          align: geom.textAlign,
          rgba: textRgba,
          layerId: ldr.layerId,
          fontFamily: ldrStyle.fontFamily,
          bold: ldrStyle.bold,
          italic: ldrStyle.italic,
        });
      });
    }
    for (const rc of doc.revisionClouds ?? []) {
      if (rc.sheetId !== activeSheet.id) continue;
      const layer = doc.layers[rc.layerId];
      if (!isLayerExportable(layer)) continue;
      const baseRgba = rc.rgba ?? layer?.colorOverrideRgba ?? (rc.inverted ? 0xff4444ef : 0xff2626dc);
      const rgba = applyRgbaOpacity(baseRgba, rc.opacity ?? layer?.opacity);
      const lt: LinetypeId = rc.linetype ?? layer?.linetype ?? "Continuous";
      const geom = buildRevisionCloudGeometry(rc);
      if (geom.sampledPolyline.length >= 2) {
        polylines.push({
          points: geom.sampledPolyline.map((p) => [p.x, p.y]),
          closed: false,
          rgba,
          layerId: rc.layerId,
          lineweightMm: layer?.lineweightMm ?? 0.35,
          linetype: lt,
        });
      }
      if (rc.label) {
        const pts = rc.points && rc.points.length > 0 ? rc.points : [rc.p0, rc.p1];
        const maxX = Math.max(...pts.map((p) => p.x));
        const maxY = Math.max(...pts.map((p) => p.y));
        texts.push({
          x: maxX + 3,
          y: maxY,
          text: rc.label,
          heightMm: 3.2,
          rotationDeg: 0,
          align: "left",
          rgba,
          layerId: rc.layerId,
          fontFamily: generalFont,
          bold: true,
        });
      }
    }
  }

  for (const cm of doc.centerMarks ?? []) {
    if (!belongsToExport(cm.viewId)) continue;
    const cmTx = txFor(cm.viewId);
    const prims = buildCenterMarkPrimitives(cm);
    for (const l of prims.lines) {
      const [x0, y0] = cmTx(l.p0);
      const [x1, y1] = cmTx(l.p1);
      lines.push({
        x0, y0, x1, y1,
        rgba: COLOR_MUTED, layerId: cm.layerId, lineweightMm: 0.18, linetype: "Center",
      });
    }
  }
  for (const cl of doc.centerlines ?? []) {
    if (!belongsToExport(cl.viewId)) continue;
    const clTx = txFor(cl.viewId);
    const prims = buildCenterlinePrimitives(cl);
    for (const l of prims.lines) {
      const [x0, y0] = clTx(l.p0);
      const [x1, y1] = clTx(l.p1);
      lines.push({
        x0, y0, x1, y1,
        rgba: COLOR_MUTED, layerId: cl.layerId, lineweightMm: 0.18, linetype: "Center",
      });
    }
  }

  const nodeLayerOverridesOut = toStringRecord(doc.nodeLayerOverrides) ?? {};
  const nodeColorOverridesOut = toColorRecord(doc.nodeColorOverrides) ?? {};
  const nodeOpacityOverridesOut = toStringRecord(doc.nodeOpacityOverrides);
  const nodeFillOpacityOverridesOut = toStringRecord(doc.nodeFillOpacityOverrides);
  const nodeLineweightOverridesOut = toStringRecord(doc.nodeLineweightOverrides);
  const nodeLinetypeOverridesOut = toStringRecord(doc.nodeLinetypeOverrides);
  const nodeDisplayStyleOverridesOut = toStringRecord<BodyDisplayOverride>(doc.nodeDisplayStyleOverrides);

  return {
    schemaVersion: 1,
    mode,
    ...(sheet ? { sheet } : {}),
    ...(viewTransform ? { viewTransform } : {}),
    ...(extraViews.length > 0 ? { extraViews } : {}),
    ...(options?.pdfOptions ? { pdfOptions: options.pdfOptions } : {}),
    ...(options?.dxfOptions ? { dxfOptions: options.dxfOptions } : {}),
    layers,
    hiddenNodeIds,
    nodeLayerOverrides: nodeLayerOverridesOut,
    nodeColorOverrides: nodeColorOverridesOut,
    ...(nodeOpacityOverridesOut ? { nodeOpacityOverrides: nodeOpacityOverridesOut } : {}),
    ...(nodeFillOpacityOverridesOut ? { nodeFillOpacityOverrides: nodeFillOpacityOverridesOut } : {}),
    ...(nodeLineweightOverridesOut ? { nodeLineweightOverrides: nodeLineweightOverridesOut } : {}),
    ...(nodeLinetypeOverridesOut ? { nodeLinetypeOverrides: nodeLinetypeOverridesOut } : {}),
    ...(nodeDisplayStyleOverridesOut ? { nodeDisplayStyleOverrides: nodeDisplayStyleOverridesOut } : {}),
    lines,
    polylines,
    circles,
    arcs,
    polygons,
    texts,
    ...(options?.images && options.images.length > 0 ? { images: options.images } : {}),
  };
}
