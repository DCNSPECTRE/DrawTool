import { useMemo } from "react";
import {
  buildDatumTagPrimitives,
  buildGdtFramePrimitives,
  buildHoleTableGrid,
  buildRevisionTableGrid,
  buildSurfaceFinishPrimitives,
  buildWeldSymbolPrimitives,
  type SymbolPrimitives,
  type TableGridGeometry,
} from "@/engine/annotationSymbols";
import { buildBreakLinesGeometry, buildDetailCalloutGeometry, buildSectionCalloutGeometry } from "@/engine/derivedViewGeometry";
import { buildDimensionGeometry } from "@/engine/dimensionGeometry";
import { generateHatchLines } from "@/engine/hatchGeometry";
import { computeSheetLayout, computeSheetViewportTransform, computeViewSheetRects } from "@/engine/sheetLayout";
import { formatScaleRatio } from "@/engine/viewPresets";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import type { LinetypeId, Point2DMm } from "@/types/cad";
import type { ToolPreviewAnnotation } from "@/types/tools";

export interface VectorOverlayLayerProps {
  widthPx: number;
  heightPx: number;
  previewAnnotations: ToolPreviewAnnotation[];
  modelBbox2d?: [number, number, number, number];
  onDoubleClickTitleBlock?: () => void;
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

export function VectorOverlayLayer({
  widthPx,
  heightPx,
  previewAnnotations,
  modelBbox2d,
  onDoubleClickTitleBlock,
}: VectorOverlayLayerProps) {
  const doc = useDocumentStore((s) => s.doc);
  const setActiveView = useDocumentStore((s) => s.setActiveView);
  const cameraCenterXMm = useViewportStore((s) => s.cameraCenterXMm);
  const cameraCenterYMm = useViewportStore((s) => s.cameraCenterYMm);
  const pxPerMm = useViewportStore((s) => s.pxPerMm);
  const workspaceMode = useViewportStore((s) => s.workspaceMode);
  const activeTool = useViewportStore((s) => s.activeTool);
  const selection = useViewportStore((s) => s.selection);
  const setSelection = useViewportStore((s) => s.setSelection);

  const activeSheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const activeView = doc.views.find((v) => v.id === doc.activeViewId) ?? doc.views[0];
  const isSheet = workspaceMode === "sheet" && !!activeSheet;

  const toSx = (xMm: number) => (xMm - cameraCenterXMm) * pxPerMm + widthPx * 0.5;
  const toSy = (yMm: number) => heightPx * 0.5 - (yMm - cameraCenterYMm) * pxPerMm;

  const sheetLayout = useMemo(() => {
    if (!isSheet || !activeSheet) return null;
    return computeSheetLayout(activeSheet, doc, activeView);
  }, [isSheet, activeSheet, doc, activeView]);

  const sheetViews = useMemo(() => {
    if (!isSheet || !activeSheet) return [];
    const onSheet = doc.views.filter((v) => v.sheetId === activeSheet.id);
    return onSheet.length > 0 ? onSheet : activeView ? [activeView] : [];
  }, [isSheet, activeSheet, doc.views, activeView]);

  const viewRects = useMemo(() => {
    if (!sheetLayout) return new Map();
    return computeViewSheetRects(sheetLayout, sheetViews);
  }, [sheetLayout, sheetViews]);

  const activeViewRect = activeView ? viewRects.get(activeView.id) : undefined;

  const sheetVt = useMemo(() => {
    if (!isSheet || !sheetLayout) return null;
    return computeSheetViewportTransform(sheetLayout, activeView, modelBbox2d, activeViewRect);
  }, [isSheet, sheetLayout, activeView, modelBbox2d, activeViewRect]);

  const toModelSx = (xMm: number) =>
    sheetVt ? toSx(sheetVt.originMm.x + xMm * sheetVt.scale) : toSx(xMm);
  const toModelSy = (yMm: number) =>
    sheetVt ? toSy(sheetVt.originMm.y + yMm * sheetVt.scale) : toSy(yMm);
  const modelPxPerMm = sheetVt ? pxPerMm * sheetVt.scale : pxPerMm;
  const modelPtsStr = (pts: readonly Point2DMm[]) =>
    pts.map((p) => `${toModelSx(p.x).toFixed(1)},${toModelSy(p.y).toFixed(1)}`).join(" ");

  const cutLoopHatches = useMemo(() => {
    if (!activeView?.cutLoops || activeView.cutLoops.length === 0) return [];
    const pat = activeView.zCut.cutFillHatchPattern === "CROSS" ? "ANSI32" : activeView.zCut.cutFillHatchPattern;
    return activeView.cutLoops.map((loop) => {
      const boundary = loop.points.map(([x, y]) => ({ x, y }));
      return {
        rgba: activeView.zCut.cutFillRgba || loop.rgba,
        boundary,
        isSolid: pat === "SOLID",
        lines: pat === "SOLID" ? [] : generateHatchLines(boundary, pat, 2.0, 45),
      };
    });
  }, [activeView]);

  const canSelectSvg = activeTool === "select";

  if (widthPx <= 0 || heightPx <= 0) return null;

  const strokeDefault = isSheet ? "#0f172a" : "#e2e8f0";
  const accentStroke = "#0284c7";
  const lwPx = (lwMm: number, min = 0.9) => Math.max(min, lwMm * pxPerMm * 1.15);

  const renderGridTable = (
    key: string,
    grid: TableGridGeometry,
    isSel: boolean,
    onClick: (e: React.MouseEvent) => void
  ) => {
    const yTop = grid.yBottom + grid.height;
    return (
      <g key={key} pointerEvents={canSelectSvg ? "auto" : "none"} onClick={onClick}>
        <rect
          x={toSx(grid.x0)}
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
              x1={toSx(grid.x0)}
              y1={toSy(y)}
              x2={toSx(grid.x0 + grid.width)}
              y2={toSy(y)}
              stroke="#334155"
              strokeWidth={ri === 1 ? 1.1 : 0.7}
            />
          );
        })}
        {grid.headers.map((h, ci) => {
          const cx = grid.x0 + grid.colWidths.slice(0, ci).reduce((a, b) => a + b, 0);
          return (
            <g key={`h-${ci}`}>
              {ci > 0 && (
                <line
                  x1={toSx(cx)}
                  y1={toSy(yTop)}
                  x2={toSx(cx)}
                  y2={toSy(grid.yBottom)}
                  stroke="#334155"
                  strokeWidth={0.7}
                />
              )}
              <text
                x={toSx(cx + 1.4)}
                y={toSy(yTop - grid.rowHeight * 0.65)}
                fill="#0f172a"
                fontSize={Math.max(6, 2.5 * pxPerMm)}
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
                const cx = grid.x0 + grid.colWidths.slice(0, ci).reduce((a, b) => a + b, 0);
                return (
                  <text
                    key={`c-${ci}`}
                    x={toSx(cx + 1.4)}
                    y={toSy(y)}
                    fill="#0f172a"
                    fontSize={Math.max(5.5, 2.3 * pxPerMm)}
                    fontFamily="Inter, -apple-system, BlinkMacSystemFont, sans-serif"
                  >
                    {val.slice(0, 26)}
                  </text>
                );
              })}
            </g>
          );
        })}
      </g>
    );
  };

  const renderSymbolPrims = (
    key: string,
    prims: SymbolPrimitives,
    color: string,
    isSel: boolean,
    onClick: (e: React.MouseEvent) => void
  ) => (
    <g key={key} pointerEvents={canSelectSvg ? "auto" : "none"} onClick={onClick} style={{ cursor: canSelectSvg ? "pointer" : "default" }}>
      {prims.lines.map((l, i) => (
        <line
          key={`l-${i}`}
          x1={toModelSx(l.p0.x)}
          y1={toModelSy(l.p0.y)}
          x2={toModelSx(l.p1.x)}
          y2={toModelSy(l.p1.y)}
          stroke={color}
          strokeWidth={isSel ? 2.1 : 1.3}
        />
      ))}
      {prims.circles.map((c, i) => (
        <circle
          key={`c-${i}`}
          cx={toModelSx(c.center.x)}
          cy={toModelSy(c.center.y)}
          r={Math.max(2, c.radiusMm * modelPxPerMm)}
          fill={c.filled ? color : "none"}
          stroke={color}
          strokeWidth={isSel ? 2.1 : 1.3}
        />
      ))}
      {prims.polygons.map((pg, i) => (
        <polygon
          key={`p-${i}`}
          points={modelPtsStr(pg.points)}
          fill={pg.filled ? color : "none"}
          stroke={color}
          strokeWidth={1.1}
        />
      ))}
      {prims.texts.map((t, i) => (
        <text
          key={`t-${i}`}
          x={toModelSx(t.x)}
          y={toModelSy(t.y)}
          fill={color}
          fontSize={Math.max(9, Math.min(18, t.heightMm * modelPxPerMm))}
          fontWeight={t.bold ? 700 : 500}
          textAnchor={t.align === "center" ? "middle" : t.align === "right" ? "end" : "start"}
          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        >
          {t.text}
        </text>
      ))}
    </g>
  );

  const clipRect = activeViewRect ?? sheetLayout?.viewportRect;

  return (
    <svg
      className="vector-overlay-svg"
      width={widthPx}
      height={heightPx}
      viewBox={`0 0 ${widthPx} ${heightPx}`}
    >
      {isSheet && clipRect && (
        <defs>
          <clipPath id="sheet-viewport-clip">
            <rect
              x={toSx(clipRect.x)}
              y={toSy(clipRect.y + clipRect.height)}
              width={Math.max(0, clipRect.width * pxPerMm)}
              height={Math.max(0, clipRect.height * pxPerMm)}
            />
          </clipPath>
        </defs>
      )}
      {/* Sheet Paper Border, Zone Grid, Center/Crop Marks, Multi-View Frames & Parametric Title Block */}
      {isSheet && sheetLayout && (
        <g className="sheet-frame-group" pointerEvents="none">
          {/* Outer physical paper edge */}
          <rect
            x={toSx(sheetLayout.outerRect.x)}
            y={toSy(sheetLayout.outerRect.y + sheetLayout.outerRect.height)}
            width={sheetLayout.outerRect.width * pxPerMm}
            height={sheetLayout.outerRect.height * pxPerMm}
            fill="none"
            stroke="#1e293b"
            strokeWidth={1.6}
          />
          {/* Inner drawing border frame */}
          <rect
            x={toSx(sheetLayout.borderRect.x)}
            y={toSy(sheetLayout.borderRect.y + sheetLayout.borderRect.height)}
            width={sheetLayout.borderRect.width * pxPerMm}
            height={sheetLayout.borderRect.height * pxPerMm}
            fill="none"
            stroke="#0f172a"
            strokeWidth={lwPx(sheetLayout.outerBorderLineweightMm, 1.8)}
          />
          {/* Corner crop / trim marks */}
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
          {/* ISO 5457 centering marks */}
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
          {/* View frames (supports multiple views per sheet) */}
          {sheetViews.map((sv) => {
            const vr = viewRects.get(sv.id) ?? sheetLayout.viewportRect;
            const isAct = sv.id === activeView?.id;
            return (
              <g key={`vframe-${sv.id}`}>
                <rect
                  x={toSx(vr.x)}
                  y={toSy(vr.y + vr.height)}
                  width={vr.width * pxPerMm}
                  height={vr.height * pxPerMm}
                  fill="none"
                  stroke={isAct ? "#0284c7" : "#94a3b8"}
                  strokeDasharray={isAct ? "7,4" : "4,4"}
                  strokeWidth={isAct ? 1.2 : 0.9}
                />
                <text
                  x={toSx(vr.x + 2)}
                  y={toSy(vr.y + 2)}
                  fill={isAct ? "#0369a1" : "#475569"}
                  fontSize={Math.max(8, 3.0 * pxPerMm)}
                  fontWeight={600}
                  fontFamily="Inter, -apple-system, BlinkMacSystemFont, sans-serif"
                  pointerEvents={canSelectSvg ? "auto" : "none"}
                  style={{ cursor: canSelectSvg ? "pointer" : "default" }}
                  onClick={(e) => {
                    if (!canSelectSvg) return;
                    e.stopPropagation();
                    setActiveView(sv.id);
                    setSelection({ kind: "view", id: sv.id });
                  }}
                >
                  {`${sv.name.toUpperCase()} — SCALE ${formatScaleRatio(sv.scale)}`}
                </text>
              </g>
            );
          })}
          {/* Alphanumeric zone grid ticks & labels */}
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
              const bx = toSx(box.x);
              const by = toSy(box.y + box.height);
              const bw = Math.max(1, box.width * pxPerMm);
              const bh = Math.max(1, box.height * pxPerMm);
              return (
                <svg
                  x={bx}
                  y={by}
                  width={bw}
                  height={bh}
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

      {/* On-Sheet BOM Tables */}
      {isSheet &&
        doc.bomTables
          .filter((t) => t.sheetId === activeSheet?.id)
          .map((table) => {
            const colWidths = table.columnWidthsMm ?? [14, 34, 48, 30, 14, 18];
            const totalW = colWidths.reduce((a, b) => a + b, 0);
            const rowH = 6.5;
            const totalRows = table.rows.length + 1;
            const x0 = table.originMm.x;
            const yTop = table.originMm.y + totalRows * rowH;
            const headers = ["ITEM", "PART NO.", "DESCRIPTION", "MATERIAL", "QTY", "MASS"];
            const isSel = selection?.kind === "bom" && selection.id === table.id;
            return (
              <g
                key={table.id}
                pointerEvents={canSelectSvg ? "auto" : "none"}
                onClick={(e) => {
                  if (!canSelectSvg) return;
                  e.stopPropagation();
                  setSelection({ kind: "bom", id: table.id });
                }}
              >
                <rect
                  x={toSx(x0)}
                  y={toSy(yTop)}
                  width={totalW * pxPerMm}
                  height={totalRows * rowH * pxPerMm}
                  fill="#ffffff"
                  stroke={isSel ? accentStroke : "#0f172a"}
                  strokeWidth={isSel ? 2 : 1.2}
                />
                {Array.from({ length: totalRows + 1 }, (_, ri) => {
                  const y = yTop - ri * rowH;
                  return (
                    <line
                      key={`hr-${ri}`}
                      x1={toSx(x0)}
                      y1={toSy(y)}
                      x2={toSx(x0 + totalW)}
                      y2={toSy(y)}
                      stroke="#334155"
                      strokeWidth={0.8}
                    />
                  );
                })}
                {headers.map((h, ci) => {
                  const cx = x0 + colWidths.slice(0, ci).reduce((a, b) => a + b, 0);
                  return (
                    <g key={`hc-${ci}`}>
                      {ci > 0 && (
                        <line
                          x1={toSx(cx)}
                          y1={toSy(yTop)}
                          x2={toSx(cx)}
                          y2={toSy(yTop - totalRows * rowH)}
                          stroke="#334155"
                          strokeWidth={0.7}
                        />
                      )}
                      <text
                        x={toSx(cx + 1.5)}
                        y={toSy(yTop - rowH * 0.65)}
                        fill="#0f172a"
                        fontSize={Math.max(6, 2.8 * pxPerMm)}
                        fontWeight={700}
                      >
                        {h}
                      </text>
                    </g>
                  );
                })}
                {table.rows.map((row, ri) => {
                  const y = yTop - (ri + 1.65) * rowH;
                  const cells = [
                    String(row.itemNumber),
                    row.partNumber,
                    row.description,
                    row.material,
                    String(row.quantity),
                    row.massKg.toFixed(1),
                  ];
                  return (
                    <g key={`br-${row.itemNumber}`}>
                      {cells.map((val, ci) => {
                        const cx = x0 + colWidths.slice(0, ci).reduce((a, b) => a + b, 0);
                        return (
                          <text
                            key={`bc-${ci}`}
                            x={toSx(cx + 1.5)}
                            y={toSy(y)}
                            fill="#0f172a"
                            fontSize={Math.max(5.5, 2.5 * pxPerMm)}
                          >
                            {val.slice(0, 18)}
                          </text>
                        );
                      })}
                    </g>
                  );
                })}
              </g>
            );
          })}

      {/* Model-Space Annotations (aligned & clipped to sheet viewport in Sheet mode) */}
      <g clipPath={isSheet && sheetLayout ? "url(#sheet-viewport-clip)" : undefined}>
      {/* Section Cut-Fill Loops */}
      {cutLoopHatches.map((cl, i) => (
        <g key={`cut-${i}`} pointerEvents="none">
          <polygon
            points={modelPtsStr(cl.boundary)}
            fill={cl.isSolid ? rgbaToCss(cl.rgba, 0.35) : rgbaToCss(cl.rgba, 0.12)}
            stroke={rgbaToCss(cl.rgba, 0.85)}
            strokeWidth={1.6}
          />
          {cl.lines.map((seg, li) => (
            <line
              key={`cl-${li}`}
              x1={toModelSx(seg.p0.x)}
              y1={toModelSy(seg.p0.y)}
              x2={toModelSx(seg.p1.x)}
              y2={toModelSy(seg.p1.y)}
              stroke={rgbaToCss(cl.rgba, 0.65)}
              strokeWidth={1}
            />
          ))}
        </g>
      ))}

      {/* User 2D Hatch Regions */}
      {doc.hatches.map((h) => {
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
              points={modelPtsStr(h.boundary)}
              fill={h.pattern === "SOLID" ? rgbaToCss(h.rgba, 0.35) : "rgba(148,163,184,0.06)"}
              stroke={col}
              strokeWidth={isSel ? 2 : 1}
            />
            {lines.map((seg, li) => (
              <line
                key={li}
                x1={toModelSx(seg.p0.x)}
                y1={toModelSy(seg.p0.y)}
                x2={toModelSx(seg.p1.x)}
                y2={toModelSy(seg.p1.y)}
                stroke={col}
                strokeWidth={0.9}
              />
            ))}
          </g>
        );
      })}

      {/* 2D Sketch Entities */}
      {doc.sketchEntities.map((sk) => {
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
              x1={toModelSx(sk.p0.x)}
              y1={toModelSy(sk.p0.y)}
              x2={toModelSx(sk.p1.x)}
              y2={toModelSy(sk.p1.y)}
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
              x={toModelSx(rx)}
              y={toModelSy(ryMax)}
              width={Math.abs(sk.p1.x - sk.p0.x) * modelPxPerMm}
              height={Math.abs(sk.p1.y - sk.p0.y) * modelPxPerMm}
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
              points={modelPtsStr(sk.points)}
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
              cx={toModelSx(sk.center.x)}
              cy={toModelSy(sk.center.y)}
              r={Math.max(1, sk.radiusMm * modelPxPerMm)}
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
          const sx = toModelSx(sk.center.x + sk.radiusMm * Math.cos(sk.startAngleRad));
          const sy = toModelSy(sk.center.y + sk.radiusMm * Math.sin(sk.startAngleRad));
          const ex = toModelSx(sk.center.x + sk.radiusMm * Math.cos(sk.endAngleRad));
          const ey = toModelSy(sk.center.y + sk.radiusMm * Math.sin(sk.endAngleRad));
          const rPx = Math.max(1, sk.radiusMm * modelPxPerMm);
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
            <polyline
              key={sk.id}
              points={modelPtsStr(sk.controlPoints)}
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

      {/* Dimensions */}
      {doc.dimensions.map((dim) => {
        const layer = doc.layers[dim.layerId];
        if (layer && (!layer.visible || layer.frozen)) return null;
        const prim = buildDimensionGeometry(dim, activeView);
        const isSel = selection?.kind === "dimension" && selection.id === dim.id;
        const color = isSel ? accentStroke : isSheet ? "#0369a1" : "#38bdf8";
        return (
          <g
            key={dim.id}
            pointerEvents={canSelectSvg ? "auto" : "none"}
            onClick={(e) => {
              if (!canSelectSvg) return;
              e.stopPropagation();
              setSelection({ kind: "dimension", id: dim.id });
            }}
          >
            {prim.lines.map((l, i) => (
              <line
                key={`dl-${i}`}
                x1={toModelSx(l.p0.x)}
                y1={toModelSy(l.p0.y)}
                x2={toModelSx(l.p1.x)}
                y2={toModelSy(l.p1.y)}
                stroke={color}
                strokeWidth={isSel ? 1.8 : 1.1}
                strokeDasharray={l.dashed ? "5,3" : undefined}
              />
            ))}
            {prim.arcs.map((a, i) => {
              const rPx = Math.max(1, a.radiusMm * modelPxPerMm);
              const sRad = (a.startDeg * Math.PI) / 180;
              const eRad = (a.endDeg * Math.PI) / 180;
              const sx = toModelSx(a.center.x + a.radiusMm * Math.cos(sRad));
              const sy = toModelSy(a.center.y + a.radiusMm * Math.sin(sRad));
              const ex = toModelSx(a.center.x + a.radiusMm * Math.cos(eRad));
              const ey = toModelSy(a.center.y + a.radiusMm * Math.sin(eRad));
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
              <polygon key={`dp-${i}`} points={modelPtsStr(pg)} fill={color} stroke="none" />
            ))}
            <text
              x={toModelSx(prim.text.x)}
              y={toModelSy(prim.text.y)}
              fill={color}
              fontSize={Math.max(10, Math.min(18, prim.text.heightMm * modelPxPerMm))}
              textAnchor={prim.text.align === "center" ? "middle" : prim.text.align === "right" ? "end" : "start"}
              fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
              transform={
                Math.abs(prim.text.rotationDeg) > 0.1
                  ? `rotate(${-prim.text.rotationDeg} ${toModelSx(prim.text.x)} ${toModelSy(prim.text.y)})`
                  : undefined
              }
            >
              {prim.text.value}
            </text>
          </g>
        );
      })}

      {/* Balloons */}
      {doc.balloons.map((b) => {
        const isSel = selection?.kind === "balloon" && selection.id === b.id;
        const color = isSel ? accentStroke : isSheet ? "#0f172a" : "#facc15";
        const bx = toModelSx(b.bubbleCenterMm.x);
        const by = toModelSy(b.bubbleCenterMm.y);
        const r = 11;
        return (
          <g
            key={b.id}
            pointerEvents={canSelectSvg ? "auto" : "none"}
            onClick={(e) => {
              if (!canSelectSvg) return;
              e.stopPropagation();
              setSelection({ kind: "balloon", id: b.id });
            }}
          >
            <line
              x1={toModelSx(b.leaderTargetMm.x)}
              y1={toModelSy(b.leaderTargetMm.y)}
              x2={bx}
              y2={by}
              stroke={color}
              strokeWidth={1.3}
            />
            <circle cx={toModelSx(b.leaderTargetMm.x)} cy={toModelSy(b.leaderTargetMm.y)} r={3} fill={color} />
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
      {doc.views
        .filter((v) => v.parentViewId === activeView?.id)
        .map((cv) => {
          if (cv.cuttingPlanePolyline && cv.cuttingPlanePolyline.length >= 2) {
            const g = buildSectionCalloutGeometry(cv.cuttingPlanePolyline, cv.label ?? "A", cv.sectionFlip);
            return (
              <g key={`sec-call-${cv.id}`} pointerEvents="none">
                {g.lines.map((l, i) => (
                  <line
                    key={i}
                    x1={toModelSx(l.p0.x)}
                    y1={toModelSy(l.p0.y)}
                    x2={toModelSx(l.p1.x)}
                    y2={toModelSy(l.p1.y)}
                    stroke="#f97316"
                    strokeWidth={l.thick ? 3 : 1.4}
                    strokeDasharray={l.dashed ? "10,5,3,5" : undefined}
                  />
                ))}
                {g.arrows.map((pg, i) => (
                  <polygon key={i} points={modelPtsStr(pg)} fill="#f97316" />
                ))}
                {g.labels.map((lb, i) => (
                  <text
                    key={i}
                    x={toModelSx(lb.x)}
                    y={toModelSy(lb.y)}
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
            const d = buildDetailCalloutGeometry(cv.detailCenterMm, cv.detailRadiusMm, cv.label ?? "B");
            return (
              <g key={`det-call-${cv.id}`} pointerEvents="none">
                <circle
                  cx={toModelSx(d.center.x)}
                  cy={toModelSy(d.center.y)}
                  r={Math.max(4, d.radiusMm * modelPxPerMm)}
                  fill="none"
                  stroke="#a855f7"
                  strokeWidth={1.6}
                  strokeDasharray="6,4"
                />
                <line
                  x1={toModelSx(d.leaderLine.p0.x)}
                  y1={toModelSy(d.leaderLine.p0.y)}
                  x2={toModelSx(d.leaderLine.p1.x)}
                  y2={toModelSy(d.leaderLine.p1.y)}
                  stroke="#a855f7"
                  strokeWidth={1.3}
                />
                <text x={toModelSx(d.label.x)} y={toModelSy(d.label.y)} fill="#a855f7" fontSize={11} fontWeight={700}>
                  {d.label.text}
                </text>
              </g>
            );
          }
          return null;
        })}

      {/* Break View zigzag lines when active view has break intervals */}
      {activeView?.breakAxis && activeView.breakIntervals && activeView.breakIntervals.length > 0 && modelBbox2d && (
        <g pointerEvents="none">
          {buildBreakLinesGeometry(
            modelBbox2d,
            activeView.breakAxis,
            activeView.breakIntervals,
            activeView.breakGapMm ?? 5
          ).polylines.map((pl, i) => (
            <polyline
              key={`brk-${i}`}
              points={modelPtsStr(pl)}
              fill="none"
              stroke="#eab308"
              strokeWidth={1.6}
            />
          ))}
        </g>
      )}

      {/* Active Tool Live Preview Annotations */}
      {previewAnnotations.map((pa, i) => {
        const stroke = rgbaToCss(pa.rgba);
        if (pa.kind === "circle") {
          return (
            <circle
              key={`pa-${i}`}
              cx={toModelSx(pa.center.x)}
              cy={toModelSy(pa.center.y)}
              r={Math.max(1, pa.radiusMm * modelPxPerMm)}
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
              points={modelPtsStr(pa.points)}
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
              x={toModelSx(pa.positionMm.x)}
              y={toModelSy(pa.positionMm.y)}
              fill={stroke}
              fontSize={12}
              pointerEvents="none"
            >
              {pa.text}
            </text>
          );
        }
        if (pa.kind === "arc") {
          const rPx = Math.max(1, pa.radiusMm * modelPxPerMm);
          const sx = toModelSx(pa.center.x + pa.radiusMm * Math.cos(pa.startAngleRad));
          const sy = toModelSy(pa.center.y + pa.radiusMm * Math.sin(pa.startAngleRad));
          const ex = toModelSx(pa.center.x + pa.radiusMm * Math.cos(pa.endAngleRad));
          const ey = toModelSy(pa.center.y + pa.radiusMm * Math.sin(pa.endAngleRad));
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

      {/* Phase 3: GD&T Feature Control Frames, Datum Tags, Surface Finish & Weld Symbols */}
      {(doc.gdtFrames ?? []).map((frame) => {
        const isSel = selection?.kind === "gdt" && selection.id === frame.id;
        return renderSymbolPrims(
          `gdt-${frame.id}`,
          buildGdtFramePrimitives(frame, isSheet ? 7 / Math.max(sheetVt?.scale ?? 1, 1e-5) : 260),
          isSel ? accentStroke : strokeDefault,
          isSel,
          (e) => {
            if (!canSelectSvg) return;
            e.stopPropagation();
            setSelection({ kind: "gdt", id: frame.id });
          }
        );
      })}
      {(doc.datumTags ?? []).map((tag) => {
        const isSel = selection?.kind === "datum" && selection.id === tag.id;
        return renderSymbolPrims(
          `dat-${tag.id}`,
          buildDatumTagPrimitives(tag, isSheet ? 7 / Math.max(sheetVt?.scale ?? 1, 1e-5) : 260),
          isSel ? accentStroke : strokeDefault,
          isSel,
          (e) => {
            if (!canSelectSvg) return;
            e.stopPropagation();
            setSelection({ kind: "datum", id: tag.id });
          }
        );
      })}
      {(doc.surfaceFinishes ?? []).map((sf) => {
        const isSel = selection?.kind === "surface_finish" && selection.id === sf.id;
        return renderSymbolPrims(
          `sf-${sf.id}`,
          buildSurfaceFinishPrimitives(sf, isSheet ? 7 / Math.max(sheetVt?.scale ?? 1, 1e-5) : 260),
          isSel ? accentStroke : strokeDefault,
          isSel,
          (e) => {
            if (!canSelectSvg) return;
            e.stopPropagation();
            setSelection({ kind: "surface_finish", id: sf.id });
          }
        );
      })}
      {(doc.weldSymbols ?? []).map((ws) => {
        const isSel = selection?.kind === "weld" && selection.id === ws.id;
        return renderSymbolPrims(
          `ws-${ws.id}`,
          buildWeldSymbolPrimitives(ws, isSheet ? 8 / Math.max(sheetVt?.scale ?? 1, 1e-5) : 300),
          isSel ? accentStroke : strokeDefault,
          isSel,
          (e) => {
            if (!canSelectSvg) return;
            e.stopPropagation();
            setSelection({ kind: "weld", id: ws.id });
          }
        );
      })}
      </g>

      {/* On-Sheet Revision Tables & Hole Tables */}
      {isSheet &&
        (doc.revisionTables ?? [])
          .filter((rt) => rt.sheetId === activeSheet?.id)
          .map((rt) =>
            renderGridTable(
              `rev-${rt.id}`,
              buildRevisionTableGrid(rt),
              selection?.kind === "revision_table" && selection.id === rt.id,
              (e) => {
                if (!canSelectSvg) return;
                e.stopPropagation();
                setSelection({ kind: "revision_table", id: rt.id });
              }
            )
          )}
      {isSheet &&
        (doc.holeTables ?? []).map((ht) =>
          renderGridTable(
            `hole-${ht.id}`,
            buildHoleTableGrid(ht),
            selection?.kind === "hole_table" && selection.id === ht.id,
            (e) => {
              if (!canSelectSvg) return;
              e.stopPropagation();
              setSelection({ kind: "hole_table", id: ht.id });
            }
          )
        )}
    </svg>
  );
}
