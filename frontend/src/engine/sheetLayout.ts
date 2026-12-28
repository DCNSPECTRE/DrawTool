import {
  resolveTitleBlockTokens,
  type DrawingSheet,
  type DrawingView,
  type Point2DMm,
} from "@/types/cad";
import type { CadDocumentData } from "@/store/documentStore";
import { formatScaleRatio } from "./viewPresets";

export interface SheetRectMm {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SheetLineMm {
  p0: Point2DMm;
  p1: Point2DMm;
  lineweightMm: number;
}

export interface SheetTextMm {
  x: number;
  y: number;
  text: string;
  heightMm: number;
  align: "left" | "center" | "right";
}

export interface SheetLayoutGeometry {
  outerRect: SheetRectMm;
  borderRect: SheetRectMm;
  viewportRect: SheetRectMm;
  titleBlockRect: SheetRectMm;
  zoneLines: SheetLineMm[];
  zoneLabels: SheetTextMm[];
  titleBlockLines: SheetLineMm[];
  titleBlockTexts: SheetTextMm[];
  marginLeftMm: number;
  marginMm: number;
}

export function computeSheetLayout(
  sheet: DrawingSheet,
  doc: Pick<CadDocumentData, "projectName" | "author" | "revision" | "documentDateIso">,
  activeView?: Pick<DrawingView, "scale">
): SheetLayoutGeometry {
  const W = sheet.widthMm;
  const H = sheet.heightMm;
  const marginLeftMm = W >= 400 ? 20 : 12;
  const marginMm = 10;

  const borderX = marginLeftMm;
  const borderY = marginMm;
  const borderW = Math.max(40, W - marginLeftMm - marginMm);
  const borderH = Math.max(40, H - 2 * marginMm);

  const tbW = Math.min(180, borderW * 0.45);
  const tbH = Math.min(52, borderH * 0.25);
  const tbX = borderX + borderW - tbW;
  const tbY = borderY;

  const zoneLines: SheetLineMm[] = [];
  const zoneLabels: SheetTextMm[] = [];
  const cols = Math.max(0, sheet.titleBlock.zoneColumns || 8);
  const rows = Math.max(0, sheet.titleBlock.zoneRows || 6);

  if (sheet.titleBlock.borderZoneGrid && cols > 0 && rows > 0) {
    const colW = borderW / cols;
    const rowH = borderH / rows;
    const tickLen = 4;
    for (let c = 1; c < cols; c++) {
      const x = borderX + c * colW;
      zoneLines.push(
        { p0: { x, y: borderY }, p1: { x, y: borderY + tickLen }, lineweightMm: 0.25 },
        { p0: { x, y: borderY + borderH - tickLen }, p1: { x, y: borderY + borderH }, lineweightMm: 0.25 }
      );
    }
    for (let c = 0; c < cols; c++) {
      const cx = borderX + (c + 0.5) * colW;
      const num = String(c + 1);
      zoneLabels.push(
        { x: cx, y: borderY - 4.5, text: num, heightMm: 3, align: "center" },
        { x: cx, y: borderY + borderH + 2.5, text: num, heightMm: 3, align: "center" }
      );
    }
    for (let r = 1; r < rows; r++) {
      const y = borderY + r * rowH;
      zoneLines.push(
        { p0: { x: borderX, y }, p1: { x: borderX + tickLen, y }, lineweightMm: 0.25 },
        { p0: { x: borderX + borderW - tickLen, y }, p1: { x: borderX + borderW, y }, lineweightMm: 0.25 }
      );
    }
    for (let r = 0; r < rows; r++) {
      const cy = borderY + borderH - (r + 0.5) * rowH - 1;
      const letter = String.fromCharCode(65 + (r % 26));
      zoneLabels.push(
        { x: borderX - 4, y: cy, text: letter, heightMm: 3, align: "center" },
        { x: borderX + borderW + 4, y: cy, text: letter, heightMm: 3, align: "center" }
      );
    }
  }

  const titleBlockLines: SheetLineMm[] = [
    { p0: { x: tbX, y: tbY + tbH * 0.62 }, p1: { x: tbX + tbW, y: tbY + tbH * 0.62 }, lineweightMm: 0.35 },
    { p0: { x: tbX, y: tbY + tbH * 0.31 }, p1: { x: tbX + tbW, y: tbY + tbH * 0.31 }, lineweightMm: 0.25 },
    { p0: { x: tbX + tbW * 0.62, y: tbY }, p1: { x: tbX + tbW * 0.62, y: tbY + tbH * 0.31 }, lineweightMm: 0.25 },
  ];

  const tokenCtx = {
    projectName: doc.projectName,
    sheetNumber: sheet.number,
    sheetName: sheet.name,
    scaleLabel: formatScaleRatio(activeView?.scale ?? 0.01),
    dateIso: doc.documentDateIso,
    author: doc.author,
    revision: doc.revision,
  };

  const titleBlockTexts: SheetTextMm[] = sheet.titleBlock.fields.map((f, idx) => {
    const resolved = resolveTitleBlockTokens(f.templateText, tokenCtx);
    // Anchor fields cleanly inside the computed lower-right title block box
    const relY = idx === 0 ? tbH * 0.76 : idx === 1 ? tbH * 0.43 : tbH * 0.12;
    return {
      x: tbX + 5,
      y: tbY + relY,
      text: resolved,
      heightMm: Math.min(f.fontSizeMm || 4, tbH * 0.2),
      align: "left",
    };
  });

  // Primary model viewport inside the border, above the title block
  const viewportRect: SheetRectMm = {
    x: borderX + 6,
    y: borderY + tbH + 6,
    width: Math.max(20, borderW - 12),
    height: Math.max(20, borderH - tbH - 12),
  };

  return {
    outerRect: { x: 0, y: 0, width: W, height: H },
    borderRect: { x: borderX, y: borderY, width: borderW, height: borderH },
    viewportRect,
    titleBlockRect: { x: tbX, y: tbY, width: tbW, height: tbH },
    zoneLines,
    zoneLabels,
    titleBlockLines,
    titleBlockTexts,
    marginLeftMm,
    marginMm,
  };
}

export interface SheetViewportTransformResult {
  originMm: Point2DMm;
  scale: number;
  clipRectMm: [number, number, number, number];
  /** Tight bounding box of the projected model on the sheet (mm), used for hover-only boundary */
  viewBoxRectMm: SheetRectMm;
}

export function computeSheetViewportTransform(
  layout: SheetLayoutGeometry,
  activeView?: Pick<DrawingView, "scale" | "sheetOffsetMm">,
  modelBbox2d?: readonly [number, number, number, number]
): SheetViewportTransformResult {
  const vr = layout.viewportRect;
  const offX = activeView?.sheetOffsetMm?.x ?? 0;
  const offY = activeView?.sheetOffsetMm?.y ?? 0;
  let originX = vr.x + vr.width * 0.5 + offX;
  let originY = vr.y + vr.height * 0.5 + offY;
  let scale = activeView?.scale && activeView.scale > 0 ? activeView.scale : 0.01;
  let viewBoxRectMm: SheetRectMm = {
    x: vr.x + offX,
    y: vr.y + offY,
    width: vr.width,
    height: vr.height,
  };

  if (modelBbox2d && modelBbox2d[2] > modelBbox2d[0] && modelBbox2d[3] > modelBbox2d[1]) {
    const spanX = Math.max(modelBbox2d[2] - modelBbox2d[0], 1e-3);
    const spanY = Math.max(modelBbox2d[3] - modelBbox2d[1], 1e-3);
    const fitScale = Math.min((vr.width * 0.92) / spanX, (vr.height * 0.92) / spanY);
    scale =
      activeView && activeView.scale > 0 && activeView.scale <= fitScale * 1.05
        ? activeView.scale
        : fitScale;
    const cx = 0.5 * (modelBbox2d[0] + modelBbox2d[2]);
    const cy = 0.5 * (modelBbox2d[1] + modelBbox2d[3]);
    originX = vr.x + vr.width * 0.5 - cx * scale + offX;
    originY = vr.y + vr.height * 0.5 - cy * scale + offY;

    const padMm = 6;
    const minSx = originX + modelBbox2d[0] * scale - padMm;
    const minSy = originY + modelBbox2d[1] * scale - padMm;
    const maxSx = originX + modelBbox2d[2] * scale + padMm;
    const maxSy = originY + modelBbox2d[3] * scale + padMm;
    viewBoxRectMm = {
      x: minSx,
      y: minSy,
      width: Math.max(20, maxSx - minSx),
      height: Math.max(20, maxSy - minSy),
    };
  }

  return {
    originMm: { x: originX, y: originY },
    scale,
    clipRectMm: [vr.x, vr.y, vr.x + vr.width, vr.y + vr.height],
    viewBoxRectMm,
  };
}
