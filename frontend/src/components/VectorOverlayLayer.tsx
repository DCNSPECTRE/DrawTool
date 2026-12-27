import { useMemo } from "react";
import { buildBreakLinesGeometry, buildDetailCalloutGeometry, buildSectionCalloutGeometry } from "@/engine/derivedViewGeometry";
import { buildDimensionGeometry } from "@/engine/dimensionGeometry";
import { generateHatchLines } from "@/engine/hatchGeometry";
import { computeSheetLayout, computeSheetViewportTransform } from "@/engine/sheetLayout";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import type { LinetypeId, Point2DMm } from "@/types/cad";
import type { ToolPreviewAnnotation } from "@/types/tools";

export interface VectorOverlayLayerProps {
  widthPx: number;
  heightPx: number;
  previewAnnotations: ToolPreviewAnnotation[];
  modelBbox2d?: [number, number, number, number];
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
}: VectorOverlayLayerProps) {
  const doc = useDocumentStore((s) => s.doc);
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

  const sheetVt = useMemo(() => {
    if (!isSheet || !sheetLayout) return null;
    return computeSheetViewportTransform(sheetLayout, activeView, modelBbox2d);
  }, [isSheet, sheetLayout, activeView, modelBbox2d]);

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
  const accentStroke = "#22d3ee";

  return (
    <svg
      className="vector-overlay-svg"
      width={widthPx}
      height={heightPx}
      viewBox={`0 0 ${widthPx} ${heightPx}`}
    >
      {isSheet && sheetLayout && (
        <defs>
          <clipPath id="sheet-viewport-clip">
            <rect
              x={toSx(sheetLayout.viewportRect.x)}
              y={toSy(sheetLayout.viewportRect.y + sheetLayout.viewportRect.height)}
              width={Math.max(0, sheetLayout.viewportRect.width * pxPerMm)}
              height={Math.max(0, sheetLayout.viewportRect.height * pxPerMm)}
            />
          </clipPath>
        </defs>
      )}
      {/* Sheet Paper Border, Zone Grid, Viewport Frame & Parametric Title Block */}
      {isSheet && sheetLayout && (
        <g className="sheet-frame-group" pointerEvents="none">
          <rect
            x={toSx(sheetLayout.outerRect.x)}
            y={toSy(sheetLayout.outerRect.y + sheetLayout.outerRect.height)}
            width={sheetLayout.outerRect.width * pxPerMm}
            height={sheetLayout.outerRect.height * pxPerMm}
            fill="none"
            stroke="#334155"
            strokeWidth={1.5}
          />
          <rect
            x={toSx(sheetLayout.borderRect.x)}
            y={toSy(sheetLayout.borderRect.y + sheetLayout.borderRect.height)}
            width={sheetLayout.borderRect.width * pxPerMm}
            height={sheetLayout.borderRect.height * pxPerMm}
            fill="none"
            stroke="#0f172a"
            strokeWidth={2}
          />
          <rect
            x={toSx(sheetLayout.viewportRect.x)}
            y={toSy(sheetLayout.viewportRect.y + sheetLayout.viewportRect.height)}
            width={sheetLayout.viewportRect.width * pxPerMm}
            height={sheetLayout.viewportRect.height * pxPerMm}
            fill="none"
            stroke="#64748b"
            strokeDasharray="6,4"
            strokeWidth={1}
          />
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
              fontSize={Math.max(8, zt.heightMm * pxPerMm)}
              textAnchor="middle"
              dominantBaseline="central"
              fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
            >
              {zt.text}
            </text>
          ))}
          <rect
            x={toSx(sheetLayout.titleBlockRect.x)}
            y={toSy(sheetLayout.titleBlockRect.y + sheetLayout.titleBlockRect.height)}
            width={sheetLayout.titleBlockRect.width * pxPerMm}
            height={sheetLayout.titleBlockRect.height * pxPerMm}
            fill="#f8fafc"
            stroke="#0f172a"
            strokeWidth={1.5}
          />
          {sheetLayout.titleBlockLines.map((tl, i) => (
            <line
              key={`tl-${i}`}
              x1={toSx(tl.p0.x)}
              y1={toSy(tl.p0.y)}
              x2={toSx(tl.p1.x)}
              y2={toSy(tl.p1.y)}
              stroke="#0f172a"
              strokeWidth={1}
            />
          ))}
          {sheetLayout.titleBlockTexts.map((tt, i) => (
            <text
              key={`tt-${i}`}
              x={toSx(tt.x)}
              y={toSy(tt.y)}
              fill="#0f172a"
              fontSize={Math.max(7, tt.heightMm * pxPerMm)}
              textAnchor="start"
              fontFamily="Helvetica, Arial, sans-serif"
              fontWeight={i === 0 ? 700 : 400}
            >
              {tt.text}
            </text>
          ))}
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
        return null;
      })}
      </g>
    </svg>
  );
}
