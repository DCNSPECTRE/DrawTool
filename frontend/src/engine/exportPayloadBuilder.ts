import type { CadDocumentData } from "@/store/documentStore";
import type {
  LayerEntry,
  LinetypeId,
  Point2DMm,
  VectorExportArc,
  VectorExportCircle,
  VectorExportLayerConfig,
  VectorExportLine,
  VectorExportOverlayPayload,
  VectorExportPolygon,
  VectorExportPolyline,
  VectorExportSheetConfig,
  VectorExportText,
  VectorExportViewTransform,
  XcafTreeNode,
} from "@/types/cad";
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
} from "./annotationSymbols";
import { buildBreakLinesGeometry, buildDetailCalloutGeometry, buildSectionCalloutGeometry } from "./derivedViewGeometry";
import { buildDimensionGeometry } from "./dimensionGeometry";
import { generateHatchLines } from "./hatchGeometry";
import {
  computeSheetLayout,
  computeSheetViewportTransform,
  computeViewSheetRects,
} from "./sheetLayout";
import { svgPathToPolylines } from "./titleBlockEngine";

export interface BuildExportOverlayOptions {
  mode?: "sheet" | "model";
  activeSheetId?: string;
  activeViewId?: number;
  modelBbox2d?: readonly [number, number, number, number];
  viewBboxes?: Map<number, [number, number, number, number]>;
}

const COLOR_DARK = 0xff0f172a;
const COLOR_MUTED = 0xff334155;
const COLOR_ACCENT = 0xff0369a1;
const COLOR_SECTION = 0xff1673f9; // #f97316 in ABGR packed RGBA
const COLOR_DETAIL = 0xfff755a8;  // #a855f7 in ABGR packed RGBA
const COLOR_BREAK = 0xff08b3ea;   // #eab308 in ABGR packed RGBA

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

export function buildExportOverlayPayload(
  doc: CadDocumentData,
  options?: BuildExportOverlayOptions
): VectorExportOverlayPayload {
  const mode = options?.mode ?? "model";
  const activeSheet =
    doc.sheets.find((s) => s.id === (options?.activeSheetId ?? doc.activeSheetId)) ??
    doc.sheets[0];
  const activeView =
    doc.views.find((v) => v.id === (options?.activeViewId ?? doc.activeViewId)) ??
    doc.views[0];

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
    }));

  const hiddenNodeIds = expandHiddenNodesTransitively(doc.xcafNodes, doc.hiddenNodeIds);

  const lines: VectorExportLine[] = [];
  const polylines: VectorExportPolyline[] = [];
  const circles: VectorExportCircle[] = [];
  const arcs: VectorExportArc[] = [];
  const polygons: VectorExportPolygon[] = [];
  const texts: VectorExportText[] = [];

  let sheet: VectorExportSheetConfig | undefined;
  let viewTransform: VectorExportViewTransform | undefined;
  const extraViews: NonNullable<VectorExportOverlayPayload["extraViews"]> = [];
  let originX = 0;
  let originY = 0;
  let scale = 1;

  if (mode === "sheet" && activeSheet) {
    const layout = computeSheetLayout(activeSheet, doc, activeView);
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

    const sheetViews = doc.views.filter((v) => v.sheetId === activeSheet.id && !v.suppressed);
    const viewRects = computeViewSheetRects(
      layout,
      sheetViews.length > 0 ? sheetViews : activeView ? [activeView] : []
    );
    const vr = (activeView ? viewRects.get(activeView.id) : undefined) ?? layout.viewportRect;
    const vt = computeSheetViewportTransform(layout, activeView, options?.modelBbox2d, vr);
    originX = vt.originMm.x;
    originY = vt.originMm.y;
    scale = vt.scale;

    viewTransform = {
      originMm: [originX, originY],
      scale,
      rotationDeg: activeView?.rotationDeg ?? 0,
      displayStyle: activeView?.displayStyle ?? "wireframe_color",
      clipRectMm: vt.clipRectMm,
    };

    for (const sv of sheetViews) {
      if (activeView && sv.id === activeView.id) continue;
      if (!sv.ed2dPath) continue;
      const svRect = viewRects.get(sv.id) ?? layout.viewportRect;
      const svBbox = options?.viewBboxes?.get(sv.id);
      const svVt = computeSheetViewportTransform(layout, sv, svBbox, svRect);
      extraViews.push({
        ed2dPath: sv.ed2dPath,
        viewTransform: {
          originMm: [svVt.originMm.x, svVt.originMm.y],
          scale: svVt.scale,
          rotationDeg: sv.rotationDeg ?? 0,
          displayStyle: sv.displayStyle ?? "wireframe_color",
          clipRectMm: svVt.clipRectMm,
        },
      });
    }

    const sheetLayerId = 0;
    // Border & viewport frame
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
      lineweightMm: 0.5,
      linetype: "Continuous",
    });
    polylines.push({
      points: rectToPolyline(vr.x, vr.y, vr.width, vr.height),
      closed: true,
      rgba: COLOR_MUTED,
      layerId: sheetLayerId,
      lineweightMm: 0.18,
      linetype: "Hidden",
    });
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
        rgba: COLOR_MUTED,
        layerId: sheetLayerId,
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
    for (const tr of layout.titleBlockRects) {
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
        const logoPolys = svgPathToPolylines(
          pathD,
          layout.titleBlockLogo.box,
          layout.titleBlockLogo.viewBox
        );
        for (const lp of logoPolys) {
          polylines.push({
            points: lp,
            closed: false,
            rgba: COLOR_DARK,
            layerId: sheetLayerId,
            lineweightMm: 0.25,
            linetype: "Continuous",
          });
        }
      }
    }
    for (const tt of layout.titleBlockTexts) {
      if (tt.label) {
        texts.push({
          x: tt.x,
          y: tt.y + tt.heightMm + 1.0,
          text: tt.label,
          heightMm: Math.max(1.2, 1.5),
          rotationDeg: 0,
          align: tt.align,
          rgba: COLOR_MUTED,
          layerId: sheetLayerId,
        });
      }
      texts.push({
        x: tt.x,
        y: tt.y,
        text: tt.text,
        heightMm: tt.heightMm,
        rotationDeg: 0,
        align: tt.align,
        rgba: tt.rgba ?? COLOR_DARK,
        layerId: sheetLayerId,
      });
    }

    // On-sheet BOM tables (already stored in sheet mm)
    for (const table of doc.bomTables) {
      if (table.sheetId !== activeSheet.id) continue;
      const colWidths = table.columnWidthsMm ?? [14, 34, 48, 30, 14, 18];
      const totalW = colWidths.reduce((a, b) => a + b, 0);
      const rowH = 6.5;
      const totalRows = table.rows.length + 1;
      const x0 = table.originMm.x;
      const yTop = table.originMm.y + totalRows * rowH;
      const headers = ["ITEM", "PART NO.", "DESCRIPTION", "MATERIAL", "QTY", "MASS"];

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
          rgba: COLOR_MUTED,
          layerId: sheetLayerId,
          lineweightMm: 0.18,
          linetype: "Continuous",
        });
      }
      let cx = x0;
      for (let ci = 0; ci < headers.length; ci++) {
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
          text: headers[ci],
          heightMm: 2.6,
          rotationDeg: 0,
          align: "left",
          rgba: COLOR_DARK,
          layerId: sheetLayerId,
        });
        cx += colWidths[ci] ?? 20;
      }
      table.rows.forEach((row, ri) => {
        const y = yTop - (ri + 1.65) * rowH;
        const cells = [
          String(row.itemNumber),
          row.partNumber,
          row.description,
          row.material,
          String(row.quantity),
          row.massKg.toFixed(1),
        ];
        let colX = x0;
        cells.forEach((val, ci) => {
          texts.push({
            x: colX + 1.5,
            y,
            text: val,
            heightMm: 2.3,
            rotationDeg: 0,
            align: "left",
            rgba: COLOR_DARK,
            layerId: sheetLayerId,
          });
          colX += colWidths[ci] ?? 20;
        });
      });
    }
  }

  // Transform model-space coordinates into output coordinates (sheet mm or model mm)
  const tx = (p: Point2DMm): [number, number] => [originX + p.x * scale, originY + p.y * scale];
  const ts = (len: number): number => len * scale;
  const textH = (rawMm: number): number => (mode === "sheet" ? Math.max(2.0, rawMm * scale) : Math.max(1.5, rawMm));

  // Section cut-fill loops on active view
  if (activeView?.cutLoops && activeView.cutLoops.length > 0) {
    const pat =
      activeView.zCut.cutFillHatchPattern === "CROSS"
        ? "ANSI32"
        : activeView.zCut.cutFillHatchPattern;
    for (const loop of activeView.cutLoops) {
      const boundary = loop.points.map(([x, y]) => ({ x, y }));
      const rgba = activeView.zCut.cutFillRgba || loop.rgba;
      polygons.push({
        points: boundary.map(tx),
        fillRgba: pat === "SOLID" ? rgba : null,
        strokeRgba: rgba,
        layerId: 0,
      });
      if (pat !== "SOLID") {
        const segs = generateHatchLines(boundary, pat, 2.0, 45);
        for (const s of segs) {
          const [x0, y0] = tx(s.p0);
          const [x1, y1] = tx(s.p1);
          lines.push({
            x0,
            y0,
            x1,
            y1,
            rgba,
            layerId: 0,
            lineweightMm: 0.18,
            linetype: "Continuous",
          });
        }
      }
    }
  }

  // User 2D hatches
  for (const h of doc.hatches) {
    const layer = doc.layers[h.layerId];
    if (!isLayerExportable(layer)) continue;
    const rgba = layer?.colorOverrideRgba ?? h.rgba;
    polygons.push({
      points: h.boundary.map(tx),
      fillRgba: h.pattern === "SOLID" ? rgba : null,
      strokeRgba: rgba,
      layerId: h.layerId,
    });
    if (h.pattern !== "SOLID") {
      const segs = generateHatchLines(h.boundary, h.pattern, h.scale, h.angleDeg);
      for (const s of segs) {
        const [x0, y0] = tx(s.p0);
        const [x1, y1] = tx(s.p1);
        lines.push({
          x0,
          y0,
          x1,
          y1,
          rgba,
          layerId: h.layerId,
          lineweightMm: 0.18,
          linetype: "Continuous",
        });
      }
    }
  }

  // 2D sketch entities
  for (const sk of doc.sketchEntities) {
    const layer = doc.layers[sk.layerId];
    if (!isLayerExportable(layer)) continue;
    const rgba = layer?.colorOverrideRgba ?? COLOR_DARK;
    const lw = layer?.lineweightMm ?? 0.25;
    const lt: LinetypeId = layer?.linetype ?? "Continuous";
    if (sk.kind === "line") {
      const [x0, y0] = tx(sk.p0);
      const [x1, y1] = tx(sk.p1);
      lines.push({ x0, y0, x1, y1, rgba, layerId: sk.layerId, lineweightMm: lw, linetype: lt });
    } else if (sk.kind === "polyline") {
      polylines.push({
        points: sk.points.map(tx),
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
          tx({ x: xMin, y: yMin }),
          tx({ x: xMax, y: yMin }),
          tx({ x: xMax, y: yMax }),
          tx({ x: xMin, y: yMax }),
        ],
        closed: true,
        rgba,
        layerId: sk.layerId,
        lineweightMm: lw,
        linetype: lt,
      });
    } else if (sk.kind === "circle") {
      const [cx, cy] = tx(sk.center);
      circles.push({
        cx,
        cy,
        radius: Math.max(0.05, ts(sk.radiusMm)),
        rgba,
        layerId: sk.layerId,
        lineweightMm: lw,
        linetype: lt,
      });
    } else if (sk.kind === "arc") {
      const [cx, cy] = tx(sk.center);
      arcs.push({
        cx,
        cy,
        radius: Math.max(0.05, ts(sk.radiusMm)),
        startDeg: (sk.startAngleRad * 180) / Math.PI,
        endDeg: (sk.endAngleRad * 180) / Math.PI,
        rgba,
        layerId: sk.layerId,
        lineweightMm: lw,
        linetype: lt,
      });
    } else if (sk.kind === "spline" && sk.controlPoints.length >= 2) {
      polylines.push({
        points: sk.controlPoints.map(tx),
        closed: false,
        rgba,
        layerId: sk.layerId,
        lineweightMm: lw,
        linetype: lt,
      });
    }
  }

  // Dimensions
  for (const dim of doc.dimensions) {
    const layer = doc.layers[dim.layerId];
    if (!isLayerExportable(layer)) continue;
    const prim = buildDimensionGeometry(dim, activeView);
    const rgba = layer?.colorOverrideRgba ?? COLOR_ACCENT;
    for (const l of prim.lines) {
      const [x0, y0] = tx(l.p0);
      const [x1, y1] = tx(l.p1);
      lines.push({
        x0,
        y0,
        x1,
        y1,
        rgba,
        layerId: dim.layerId,
        lineweightMm: 0.18,
        linetype: l.dashed ? "Hidden" : "Continuous",
      });
    }
    for (const a of prim.arcs) {
      const [cx, cy] = tx(a.center);
      arcs.push({
        cx,
        cy,
        radius: Math.max(0.05, ts(a.radiusMm)),
        startDeg: a.startDeg,
        endDeg: a.endDeg,
        rgba,
        layerId: dim.layerId,
        lineweightMm: 0.18,
        linetype: "Continuous",
      });
    }
    for (const pg of prim.polygons) {
      polygons.push({
        points: pg.map(tx),
        fillRgba: rgba,
        strokeRgba: rgba,
        layerId: dim.layerId,
      });
    }
    const [txX, txY] = tx({ x: prim.text.x, y: prim.text.y });
    texts.push({
      x: txX,
      y: txY,
      text: prim.text.value,
      heightMm: textH(prim.text.heightMm),
      rotationDeg: prim.text.rotationDeg,
      align: prim.text.align,
      rgba,
      layerId: dim.layerId,
    });
  }

  // Balloons
  const balloonRadiusOut = mode === "sheet" ? 4.2 : 120;
  for (const b of doc.balloons) {
    const layerId = b.layerId ?? 0;
    const layer = doc.layers[layerId];
    if (!isLayerExportable(layer)) continue;
    const rgba = COLOR_DARK;
    const [lx, ly] = tx(b.leaderTargetMm);
    const [bx, by] = tx(b.bubbleCenterMm);
    lines.push({
      x0: lx,
      y0: ly,
      x1: bx,
      y1: by,
      rgba,
      layerId,
      lineweightMm: 0.25,
      linetype: "Continuous",
    });

    if (b.shape === "triangle") {
      polylines.push({
        points: [
          [bx, by + balloonRadiusOut * 1.15],
          [bx - balloonRadiusOut * 1.05, by - balloonRadiusOut * 0.8],
          [bx + balloonRadiusOut * 1.05, by - balloonRadiusOut * 0.8],
        ],
        closed: true,
        rgba,
        layerId,
        lineweightMm: 0.35,
        linetype: "Continuous",
      });
    } else if (b.shape === "hexagon") {
      polylines.push({
        points: Array.from({ length: 6 }, (_, i) => {
          const ang = (Math.PI / 3) * i;
          return [
            bx + balloonRadiusOut * Math.cos(ang),
            by + balloonRadiusOut * Math.sin(ang),
          ] as [number, number];
        }),
        closed: true,
        rgba,
        layerId,
        lineweightMm: 0.35,
        linetype: "Continuous",
      });
    } else {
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
        y: by - balloonRadiusOut * 0.52,
        text: String(b.quantity ?? 1),
        heightMm: balloonRadiusOut * 0.55,
        rotationDeg: 0,
        align: "center",
        rgba,
        layerId,
      });
    }
    texts.push({
      x: bx,
      y: b.shape === "split_circle" ? by + balloonRadiusOut * 0.25 : by - balloonRadiusOut * 0.22,
      text: b.customLabel ?? String(b.itemNumber),
      heightMm: balloonRadiusOut * 0.72,
      rotationDeg: 0,
      align: "center",
      rgba,
      layerId,
    });
  }

  // Derived view callouts on active parent view
  for (const cv of doc.views) {
    if (cv.parentViewId !== activeView?.id) continue;
    if (cv.cuttingPlanePolyline && cv.cuttingPlanePolyline.length >= 2) {
      const g = buildSectionCalloutGeometry(cv.cuttingPlanePolyline, cv.label ?? "A", cv.sectionFlip);
      for (const l of g.lines) {
        const [x0, y0] = tx(l.p0);
        const [x1, y1] = tx(l.p1);
        lines.push({
          x0,
          y0,
          x1,
          y1,
          rgba: COLOR_SECTION,
          layerId: 0,
          lineweightMm: l.thick ? 0.7 : 0.25,
          linetype: l.dashed ? "Section" : "Continuous",
        });
      }
      for (const pg of g.arrows) {
        polygons.push({
          points: pg.map(tx),
          fillRgba: COLOR_SECTION,
          strokeRgba: COLOR_SECTION,
          layerId: 0,
        });
      }
      for (const lb of g.labels) {
        const [lx, ly] = tx({ x: lb.x, y: lb.y });
        texts.push({
          x: lx,
          y: ly,
          text: lb.text,
          heightMm: mode === "sheet" ? 4.0 : 120,
          rotationDeg: 0,
          align: "center",
          rgba: COLOR_SECTION,
          layerId: 0,
        });
      }
    }
    if (cv.kind === "detail" && cv.detailCenterMm && cv.detailRadiusMm) {
      const d = buildDetailCalloutGeometry(cv.detailCenterMm, cv.detailRadiusMm, cv.label ?? "B");
      const [cx, cy] = tx(d.center);
      circles.push({
        cx,
        cy,
        radius: Math.max(0.5, ts(d.radiusMm)),
        rgba: COLOR_DETAIL,
        layerId: 0,
        lineweightMm: 0.35,
        linetype: "Hidden",
      });
      const [p0x, p0y] = tx(d.leaderLine.p0);
      const [p1x, p1y] = tx(d.leaderLine.p1);
      lines.push({
        x0: p0x,
        y0: p0y,
        x1: p1x,
        y1: p1y,
        rgba: COLOR_DETAIL,
        layerId: 0,
        lineweightMm: 0.25,
        linetype: "Continuous",
      });
      const [lx, ly] = tx({ x: d.label.x, y: d.label.y });
      texts.push({
        x: lx,
        y: ly,
        text: d.label.text,
        heightMm: mode === "sheet" ? 3.5 : 100,
        rotationDeg: 0,
        align: "left",
        rgba: COLOR_DETAIL,
        layerId: 0,
      });
    }
  }

  // Break view zigzag lines
  if (
    activeView?.breakAxis &&
    activeView.breakIntervals &&
    activeView.breakIntervals.length > 0 &&
    options?.modelBbox2d
  ) {
    const brk = buildBreakLinesGeometry(
      options.modelBbox2d,
      activeView.breakAxis,
      activeView.breakIntervals,
      activeView.breakGapMm ?? 5
    );
    for (const pl of brk.polylines) {
      polylines.push({
        points: pl.map(tx),
        closed: false,
        rgba: COLOR_BREAK,
        layerId: 0,
        lineweightMm: 0.35,
        linetype: "Continuous",
      });
    }
  }

  // Helper for emitting Phase 3 manufacturing symbols
  const emitSymbol = (prims: SymbolPrimitives, layerId = 0) => {
    for (const l of prims.lines) {
      const [x0, y0] = tx(l.p0);
      const [x1, y1] = tx(l.p1);
      lines.push({
        x0,
        y0,
        x1,
        y1,
        rgba: COLOR_DARK,
        layerId,
        lineweightMm: 0.25,
        linetype: "Continuous",
      });
    }
    for (const c of prims.circles) {
      const [cx, cy] = tx(c.center);
      circles.push({
        cx,
        cy,
        radius: Math.max(0.4, ts(c.radiusMm)),
        rgba: COLOR_DARK,
        layerId,
        lineweightMm: 0.25,
        linetype: "Continuous",
      });
    }
    for (const pg of prims.polygons) {
      polygons.push({
        points: pg.points.map(tx),
        fillRgba: pg.filled ? COLOR_DARK : null,
        strokeRgba: COLOR_DARK,
        layerId,
      });
    }
    for (const t of prims.texts) {
      const [txX, txY] = tx({ x: t.x, y: t.y });
      texts.push({
        x: txX,
        y: txY,
        text: t.text,
        heightMm: textH(t.heightMm),
        rotationDeg: 0,
        align: t.align,
        rgba: COLOR_DARK,
        layerId,
      });
    }
  };

  const symSize = mode === "sheet" ? 7 / Math.max(scale, 1e-5) : 260;
  for (const frame of doc.gdtFrames ?? []) emitSymbol(buildGdtFramePrimitives(frame, symSize), frame.layerId);
  for (const tag of doc.datumTags ?? []) emitSymbol(buildDatumTagPrimitives(tag, symSize), 0);
  for (const sf of doc.surfaceFinishes ?? []) emitSymbol(buildSurfaceFinishPrimitives(sf, symSize), 0);
  for (const ws of doc.weldSymbols ?? []) emitSymbol(buildWeldSymbolPrimitives(ws, symSize * 1.15), 0);

  // On-sheet Revision & Hole tables
  const emitGridTable = (grid: TableGridGeometry) => {
    const yTop = grid.yBottom + grid.height;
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
        rgba: COLOR_MUTED,
        layerId: 0,
        lineweightMm: 0.18,
        linetype: "Continuous",
      });
    }
    let cx = grid.x0;
    grid.headers.forEach((h, ci) => {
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
        heightMm: 2.5,
        rotationDeg: 0,
        align: "left",
        rgba: COLOR_DARK,
        layerId: 0,
      });
      cx += grid.colWidths[ci] ?? 20;
    });
    grid.rows.forEach((cells, ri) => {
      const y = yTop - (ri + 1.65) * grid.rowHeight;
      let rx = grid.x0;
      cells.forEach((val, ci) => {
        texts.push({
          x: rx + 1.4,
          y,
          text: val,
          heightMm: 2.2,
          rotationDeg: 0,
          align: "left",
          rgba: COLOR_DARK,
          layerId: 0,
        });
        rx += grid.colWidths[ci] ?? 20;
      });
    });
  };
  if (mode === "sheet" && activeSheet) {
    for (const rt of doc.revisionTables ?? []) {
      if (rt.sheetId === activeSheet.id) emitGridTable(buildRevisionTableGrid(rt));
    }
    for (const ht of doc.holeTables ?? []) {
      emitGridTable(buildHoleTableGrid(ht));
    }
    for (const gt of doc.generalTables ?? []) {
      if (gt.sheetId === activeSheet.id) emitGridTable(buildGeneralTableGrid(gt));
    }
    for (const sym of doc.projectionSymbols ?? []) {
      if (sym.sheetId !== activeSheet.id) continue;
      const prims = buildProjectionAngleSymbolPrimitives(sym);
      for (const l of prims.lines) {
        lines.push({ x0: l.p0.x, y0: l.p0.y, x1: l.p1.x, y1: l.p1.y, rgba: COLOR_DARK, layerId: 0, lineweightMm: l.lineweightMm ?? 0.25, linetype: "Continuous" });
      }
      for (const c of prims.circles) {
        circles.push({ cx: c.center.x, cy: c.center.y, radius: c.radiusMm, rgba: COLOR_DARK, layerId: 0, lineweightMm: 0.35, linetype: "Continuous" });
      }
      for (const pg of prims.polygons) {
        polylines.push({ points: pg.points.map((p) => [p.x, p.y]), closed: true, rgba: COLOR_DARK, layerId: 0, lineweightMm: 0.35, linetype: "Continuous" });
      }
      for (const t of prims.texts) {
        texts.push({ x: t.x, y: t.y, text: t.text, heightMm: t.heightMm, rotationDeg: 0, align: t.align, rgba: COLOR_DARK, layerId: 0 });
      }
    }
    for (const note of doc.textNotes ?? []) {
      if (note.sheetId !== activeSheet.id) continue;
      texts.push({
        x: note.positionMm.x,
        y: note.positionMm.y,
        text: note.text,
        heightMm: note.fontSizeMm,
        rotationDeg: note.rotationDeg ?? 0,
        align: note.align ?? "left",
        rgba: COLOR_DARK,
        layerId: note.layerId,
      });
    }
    for (const ldr of doc.leaderNotes ?? []) {
      if (ldr.sheetId !== activeSheet.id) continue;
      lines.push({
        x0: ldr.arrowTipMm.x, y0: ldr.arrowTipMm.y,
        x1: ldr.elbowMm.x, y1: ldr.elbowMm.y,
        rgba: COLOR_DARK, layerId: ldr.layerId, lineweightMm: 0.25, linetype: "Continuous",
      });
      lines.push({
        x0: ldr.elbowMm.x, y0: ldr.elbowMm.y,
        x1: ldr.elbowMm.x + Math.max(10, ldr.text.length * ldr.fontSizeMm * 0.55), y1: ldr.elbowMm.y,
        rgba: COLOR_DARK, layerId: ldr.layerId, lineweightMm: 0.25, linetype: "Continuous",
      });
      texts.push({
        x: ldr.elbowMm.x + 1, y: ldr.elbowMm.y + 1,
        text: ldr.text, heightMm: ldr.fontSizeMm, rotationDeg: 0, align: "left", rgba: COLOR_DARK, layerId: ldr.layerId,
      });
    }
    for (const rc of doc.revisionClouds ?? []) {
      if (rc.sheetId !== activeSheet.id) continue;
      const pts = buildRevisionCloudPoints(rc);
      if (pts.length >= 3) {
        polylines.push({
          points: pts.map((p) => [p.x, p.y]),
          closed: true,
          rgba: 0xff2626dc,
          layerId: rc.layerId,
          lineweightMm: 0.35,
          linetype: "Continuous",
        });
      }
      if (rc.label) {
        texts.push({
          x: Math.max(rc.p0.x, rc.p1.x) + 2,
          y: Math.max(rc.p0.y, rc.p1.y) + 2,
          text: rc.label,
          heightMm: 3.0,
          rotationDeg: 0,
          align: "left",
          rgba: 0xff2626dc,
          layerId: rc.layerId,
        });
      }
    }
  }

  for (const cm of doc.centerMarks ?? []) {
    const prims = buildCenterMarkPrimitives(cm);
    for (const l of prims.lines) {
      lines.push({
        x0: originX + l.p0.x * scale, y0: originY + l.p0.y * scale,
        x1: originX + l.p1.x * scale, y1: originY + l.p1.y * scale,
        rgba: COLOR_MUTED, layerId: cm.layerId, lineweightMm: 0.18, linetype: "Center",
      });
    }
  }
  for (const cl of doc.centerlines ?? []) {
    const prims = buildCenterlinePrimitives(cl);
    for (const l of prims.lines) {
      lines.push({
        x0: originX + l.p0.x * scale, y0: originY + l.p0.y * scale,
        x1: originX + l.p1.x * scale, y1: originY + l.p1.y * scale,
        rgba: COLOR_MUTED, layerId: cl.layerId, lineweightMm: 0.18, linetype: "Center",
      });
    }
  }

  return {
    schemaVersion: 1,
    mode,
    ...(sheet ? { sheet } : {}),
    ...(viewTransform ? { viewTransform } : {}),
    ...(extraViews.length > 0 ? { extraViews } : {}),
    layers,
    hiddenNodeIds,
    lines,
    polylines,
    circles,
    arcs,
    polygons,
    texts,
  };
}
