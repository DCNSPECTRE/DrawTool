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
  rgba?: number;
  dashed?: boolean;
}

export interface SheetStyledRectMm extends SheetRectMm {
  fillRgba?: number;
  strokeRgba?: number;
  lineweightMm: number;
}

export interface SheetTextMm {
  x: number;
  y: number;
  text: string;
  label?: string;
  heightMm: number;
  align: "left" | "center" | "right";
  bold?: boolean;
  italic?: boolean;
  fontFamily?: string;
  rgba?: number;
  textStylePresetId?: string;
}

export interface SheetLogoGeometry {
  box: SheetRectMm;
  viewBox: [number, number, number, number];
  paths: string[];
}

export interface SheetImageLogoGeometry {
  box: SheetRectMm;
  dataUrl: string;
  opacity: number;
  preserveAspect: boolean;
}

export interface SheetColumnSectionGeometry {
  id: string;
  title: string;
  box: SheetRectMm;
  headerRect?: SheetRectMm;
  headerText?: SheetTextMm;
  bodyLines: SheetTextMm[];
}

export interface SheetTitleBlockFieldGeometry {
  index: number; // exact index in sheet.titleBlock.fields
  key: string;
  label?: string;
  templateText: string;
  resolvedText: string;
  x: number;
  y: number;
  heightMm: number;
  align: "left" | "center" | "right";
  bold?: boolean;
  italic?: boolean;
  fontFamily?: string;
  box: SheetRectMm; // clickable bounding box in sheet mm
}

export interface SheetLayoutGeometry {
  outerRect: SheetRectMm;
  borderRect: SheetRectMm;
  outerBorderLineweightMm: number;
  viewportRect: SheetRectMm;
  titleBlockRect: SheetRectMm;
  titleBlockAnchorBaseMm: Point2DMm;
  omitTitleBlockOuterRect?: boolean;
  zoneOuterFrameRect?: SheetRectMm;
  zoneLines: SheetLineMm[];
  zoneLabels: SheetTextMm[];
  centerMarkLines: SheetLineMm[];
  cropMarkLines: SheetLineMm[];
  titleBlockRects: SheetStyledRectMm[];
  titleBlockLines: SheetLineMm[];
  titleBlockTexts: SheetTextMm[];
  titleBlockFields: SheetTitleBlockFieldGeometry[];
  titleBlockLogo?: SheetLogoGeometry;
  titleBlockLogoImage?: SheetImageLogoGeometry;
  titleBlockLogoImage2?: SheetImageLogoGeometry;
  rightColumnRect?: SheetRectMm;
  rightColumnSections?: SheetColumnSectionGeometry[];
  marginLeftMm: number;
  marginRightMm: number;
  marginTopMm: number;
  marginBottomMm: number;
  marginMm: number;
}

export function computeSheetLayout(
  sheet: DrawingSheet,
  doc: Pick<CadDocumentData, "projectName" | "author" | "revision" | "documentDateIso"> & {
    sheets?: readonly DrawingSheet[];
    textSettings?: CadDocumentData["textSettings"];
  },
  activeView?: Pick<DrawingView, "scale">
): SheetLayoutGeometry {
  const W = sheet.widthMm;
  const H = sheet.heightMm;
  const tb = sheet.titleBlock;

  const defaultMarginLeft = W >= 400 ? 20 : 12;
  const marginLeftMm = tb.marginLeftMm ?? defaultMarginLeft;
  const marginRightMm = tb.marginRightMm ?? 10;
  const marginTopMm = tb.marginTopMm ?? 10;
  const marginBottomMm = tb.marginBottomMm ?? 10;
  const outerBorderLineweightMm = tb.outerBorderLineweightMm ?? 0.5;

  const borderX = marginLeftMm;
  const borderY = marginBottomMm;
  const borderW = Math.max(40, W - marginLeftMm - marginRightMm);
  const borderH = Math.max(40, H - marginTopMm - marginBottomMm);

  const rawTbW = tb.widthMm ?? Math.min(180, borderW * 0.45);
  const rawTbH = tb.heightMm ?? Math.min(52, borderH * 0.25);
  const isFullWidth = tb.anchorMode === "full_width";
  const tbW = isFullWidth ? borderW : Math.min(rawTbW, borderW);
  const tbH = Math.min(rawTbH, borderH * 0.55);
  const baseTbX = isFullWidth ? borderX : borderX + borderW - tbW;
  const baseTbY = borderY;
  const tbX = baseTbX + (tb.offsetXMm ?? 0);
  const tbY = baseTbY + (tb.offsetYMm ?? 0);
  const scaleX = rawTbW > 0 ? tbW / rawTbW : 1;
  const scaleY = rawTbH > 0 ? tbH / rawTbH : 1;

  const zoneLines: SheetLineMm[] = [];
  const zoneLabels: SheetTextMm[] = [];
  let zoneOuterFrameRect: SheetRectMm | undefined;
  const cols = Math.max(0, tb.zoneColumns || 8);
  const rows = Math.max(0, tb.zoneRows || 6);

  if (tb.borderZoneGrid && cols > 0 && rows > 0) {
    const colW = borderW / cols;
    const rowH = borderH / rows;
    if (tb.zoneGridOuterFrame) {
      const framePad = Math.max(
        4,
        Math.min(marginLeftMm, marginRightMm, marginTopMm, marginBottomMm) * 0.55
      );
      const outerX = borderX - framePad;
      const outerY = borderY - framePad;
      const outerW = borderW + framePad * 2;
      const outerH = borderH + framePad * 2;
      zoneOuterFrameRect = { x: outerX, y: outerY, width: outerW, height: outerH };
      for (let c = 1; c < cols; c++) {
        const x = borderX + c * colW;
        zoneLines.push(
          { p0: { x, y: outerY }, p1: { x, y: borderY }, lineweightMm: 0.25 },
          { p0: { x, y: borderY + borderH }, p1: { x, y: outerY + outerH }, lineweightMm: 0.25 }
        );
      }
      for (let c = 0; c < cols; c++) {
        const cx = borderX + (c + 0.5) * colW;
        const num = String(tb.reverseZoneColumns ? cols - c : c + 1);
        zoneLabels.push(
          { x: cx, y: borderY - framePad * 0.5, text: num, heightMm: 2.8, align: "center" },
          { x: cx, y: borderY + borderH + framePad * 0.5, text: num, heightMm: 2.8, align: "center" }
        );
      }
      for (let r = 1; r < rows; r++) {
        const y = borderY + r * rowH;
        zoneLines.push(
          { p0: { x: outerX, y }, p1: { x: borderX, y }, lineweightMm: 0.25 },
          { p0: { x: borderX + borderW, y }, p1: { x: outerX + outerW, y }, lineweightMm: 0.25 }
        );
      }
      for (let r = 0; r < rows; r++) {
        const cy = tb.bottomToTopZoneRows
          ? borderY + (r + 0.5) * rowH
          : borderY + borderH - (r + 0.5) * rowH;
        const letter = String.fromCharCode(65 + (r % 26));
        zoneLabels.push(
          { x: borderX - framePad * 0.5, y: cy, text: letter, heightMm: 2.8, align: "center" },
          { x: borderX + borderW + framePad * 0.5, y: cy, text: letter, heightMm: 2.8, align: "center" }
        );
      }
    } else {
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
        const num = String(tb.reverseZoneColumns ? cols - c : c + 1);
        zoneLabels.push(
          { x: cx, y: Math.max(2.5, borderY - 4.5), text: num, heightMm: 3, align: "center" },
          { x: cx, y: Math.min(H - 2.5, borderY + borderH + 2.5), text: num, heightMm: 3, align: "center" }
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
        const cy = tb.bottomToTopZoneRows
          ? borderY + (r + 0.5) * rowH - 1
          : borderY + borderH - (r + 0.5) * rowH - 1;
        const letter = String.fromCharCode(65 + (r % 26));
        zoneLabels.push(
          { x: Math.max(3.5, borderX - 4), text: letter, y: cy, heightMm: 3, align: "center" },
          { x: Math.min(W - 3.5, borderX + borderW + 4), y: cy, text: letter, heightMm: 3, align: "center" }
        );
      }
    }
  }

  // ISO 5457 centering marks on all four edges
  const centerMarkLines: SheetLineMm[] = [];
  if (tb.showCenterMarks) {
    const cx = borderX + borderW * 0.5;
    const cy = borderY + borderH * 0.5;
    const ext = 5;
    centerMarkLines.push(
      { p0: { x: cx, y: Math.max(0, borderY - ext) }, p1: { x: cx, y: borderY + ext }, lineweightMm: 0.5 },
      { p0: { x: cx, y: borderY + borderH - ext }, p1: { x: cx, y: Math.min(H, borderY + borderH + ext) }, lineweightMm: 0.5 },
      { p0: { x: Math.max(0, borderX - ext), y: cy }, p1: { x: borderX + ext, y: cy }, lineweightMm: 0.5 },
      { p0: { x: borderX + borderW - ext, y: cy }, p1: { x: Math.min(W, borderX + borderW + ext), y: cy }, lineweightMm: 0.5 }
    );
  }

  // Corner crop/trim marks at paper perimeter
  const cropMarkLines: SheetLineMm[] = [];
  if (tb.showCropMarks) {
    const len = 8;
    cropMarkLines.push(
      { p0: { x: 0, y: 0 }, p1: { x: len, y: 0 }, lineweightMm: 0.5 },
      { p0: { x: 0, y: 0 }, p1: { x: 0, y: len }, lineweightMm: 0.5 },
      { p0: { x: W - len, y: 0 }, p1: { x: W, y: 0 }, lineweightMm: 0.5 },
      { p0: { x: W, y: 0 }, p1: { x: W, y: len }, lineweightMm: 0.5 },
      { p0: { x: 0, y: H }, p1: { x: len, y: H }, lineweightMm: 0.5 },
      { p0: { x: 0, y: H - len }, p1: { x: 0, y: H }, lineweightMm: 0.5 },
      { p0: { x: W - len, y: H }, p1: { x: W, y: H }, lineweightMm: 0.5 },
      { p0: { x: W, y: H - len }, p1: { x: W, y: H }, lineweightMm: 0.5 }
    );
  }

  const tokenCtx = {
    projectName: doc.projectName,
    sheetNumber: sheet.number,
    sheetName: sheet.name,
    sheetTotal: doc.sheets?.length ?? 1,
    paperSize: sheet.paperStandard,
    drawingNumber: sheet.number,
    scaleLabel: formatScaleRatio(activeView?.scale ?? 0.01),
    dateIso: doc.documentDateIso,
    author: doc.author,
    revision: doc.revision,
  };

  const hasPrimaryLogo = Boolean(tb.logoImage?.dataUrl) || tb.vectorLogoPaths.length > 0;
  const hasSecondaryLogo = Boolean(tb.secondaryLogoImage?.dataUrl);
  const indexedVisibleFields = tb.fields
    .map((field, index) => ({ field, index }))
    .filter(({ field }) => {
      if (field.key === "logo_1_placeholder" && hasPrimaryLogo) return false;
      if (field.key === "logo_2_placeholder" && hasSecondaryLogo) return false;
      return true;
    });
  const visibleFields = indexedVisibleFields.map((x) => x.field);

  let titleBlockRects: SheetStyledRectMm[] = [];
  let titleBlockLines: SheetLineMm[] = [];
  let titleBlockTexts: SheetTextMm[] = [];
  let titleBlockFields: SheetTitleBlockFieldGeometry[] = [];
  let titleBlockLogo: SheetLogoGeometry | undefined;

  const minScale = Math.min(scaleX, scaleY);
  const hasCustomGeometry = (tb.lines && tb.lines.length > 0) || (tb.rects && tb.rects.length > 0);
  if (hasCustomGeometry) {
    titleBlockRects = (tb.rects ?? []).map((r) => ({
      x: tbX + r.xMm * scaleX,
      y: tbY + r.yMm * scaleY,
      width: r.widthMm * scaleX,
      height: r.heightMm * scaleY,
      fillRgba: r.fillRgba,
      strokeRgba: r.strokeRgba,
      lineweightMm: r.lineweightMm ?? 0.35,
    }));
    titleBlockLines = (tb.lines ?? []).map((l) => ({
      p0: { x: tbX + l.x0Mm * scaleX, y: tbY + l.y0Mm * scaleY },
      p1: { x: tbX + l.x1Mm * scaleX, y: tbY + l.y1Mm * scaleY },
      lineweightMm: l.lineweightMm ?? 0.25,
      rgba: l.rgba,
      dashed: l.dashed,
    }));
    titleBlockTexts = indexedVisibleFields.map(({ field: f }) => ({
      x: tbX + f.xMm * scaleX,
      y: tbY + f.yMm * scaleY,
      text: resolveTitleBlockTokens(f.templateText, tokenCtx),
      label: f.label,
      heightMm: Math.max(1.5, (f.fontSizeMm || doc.textSettings?.defaults?.titleBlock?.fontSizeMm || 3.2) * minScale),
      align: f.align ?? "left",
      bold: f.bold,
      italic: f.italic,
      fontFamily: f.fontFamily,
      rgba: f.rgba,
      textStylePresetId: f.textStylePresetId,
    }));
    titleBlockFields = indexedVisibleFields.map(({ field: f, index }) => {
      const fx = tbX + f.xMm * scaleX;
      const fy = tbY + f.yMm * scaleY;
      const resolvedText = resolveTitleBlockTokens(f.templateText, tokenCtx);
      const effH = Math.max(1.5, (f.fontSizeMm || doc.textSettings?.defaults?.titleBlock?.fontSizeMm || 3.2) * minScale);
      let box: SheetRectMm;
      if (f.widthMm && f.heightMm) {
        const w = f.widthMm * scaleX;
        const h = f.heightMm * scaleY;
        const bx =
          f.align === "center"
            ? fx - w * 0.5
            : f.align === "right"
            ? fx - w
            : Math.max(tbX, fx - 2 * scaleX);
        const by = Math.max(tbY, fy - 1.8 * scaleY);
        box = { x: bx, y: by, width: w, height: h };
      } else {
        const lines = (resolvedText || f.templateText || " ").replace(/\r\n/g, "\n").split("\n");
        const maxChars = Math.max(6, ...lines.map((l) => l.length));
        const w = Math.max(14 * scaleX, Math.min(tbW * 0.85, maxChars * effH * 0.68 + 6));
        const h = Math.max(5.5 * scaleY, lines.length * effH * 1.55 + (f.label ? 2.5 : 1.0));
        const bx =
          f.align === "center"
            ? fx - w * 0.5
            : f.align === "right"
            ? fx - w
            : Math.max(tbX, fx - 1.5);
        const by = Math.max(tbY, fy - (lines.length - 1) * effH * 1.55 - 1.8);
        box = { x: bx, y: by, width: w, height: h };
      }
      return {
        index,
        key: f.key,
        label: f.label,
        templateText: f.templateText,
        resolvedText,
        x: fx,
        y: fy,
        heightMm: effH,
        align: f.align ?? "left",
        bold: f.bold,
        italic: f.italic,
        fontFamily: f.fontFamily,
        box,
      };
    });
  } else {
    // Backward-compatible default layout when custom lines/rects are absent
    titleBlockLines = [
      { p0: { x: tbX, y: tbY + tbH * 0.62 }, p1: { x: tbX + tbW, y: tbY + tbH * 0.62 }, lineweightMm: 0.35 },
      { p0: { x: tbX, y: tbY + tbH * 0.31 }, p1: { x: tbX + tbW, y: tbY + tbH * 0.31 }, lineweightMm: 0.25 },
      { p0: { x: tbX + tbW * 0.62, y: tbY }, p1: { x: tbX + tbW * 0.62, y: tbY + tbH * 0.31 }, lineweightMm: 0.25 },
    ];
    titleBlockTexts = visibleFields.map((f, idx) => {
      const resolved = resolveTitleBlockTokens(f.templateText, tokenCtx);
      const relY = idx === 0 ? tbH * 0.76 : idx === 1 ? tbH * 0.43 : tbH * 0.12;
      return {
        x: tbX + 5,
        y: tbY + relY,
        text: resolved,
        label: f.label,
        heightMm: Math.min(f.fontSizeMm || 4, tbH * 0.2),
        align: f.align ?? "left",
        bold: f.bold ?? idx === 0,
        italic: f.italic,
        fontFamily: f.fontFamily,
        rgba: f.rgba,
      };
    });
    titleBlockFields = indexedVisibleFields.map(({ field: f, index }, idx) => {
      const resolvedText = resolveTitleBlockTokens(f.templateText, tokenCtx);
      const relY = idx === 0 ? tbH * 0.76 : idx === 1 ? tbH * 0.43 : tbH * 0.12;
      const effH = Math.min(f.fontSizeMm || 4, tbH * 0.2);
      const fx = tbX + 5;
      const fy = tbY + relY;
      return {
        index,
        key: f.key,
        label: f.label,
        templateText: f.templateText,
        resolvedText,
        x: fx,
        y: fy,
        heightMm: effH,
        align: f.align ?? "left",
        bold: f.bold ?? idx === 0,
        italic: f.italic,
        fontFamily: f.fontFamily,
        box: {
          x: tbX + 2,
          y: Math.max(tbY, fy - 2),
          width: Math.max(40, tbW - 4),
          height: Math.max(8, tbH * 0.28),
        },
      };
    });
  }

  if (tb.vectorLogoPaths.length > 0) {
    const lb = tb.logoBox ?? { xMm: 2, yMm: Math.max(2, rawTbH - 17), widthMm: 34, heightMm: 14 };
    titleBlockLogo = {
      box: {
        x: tbX + lb.xMm * scaleX,
        y: tbY + lb.yMm * scaleY,
        width: lb.widthMm * scaleX,
        height: lb.heightMm * scaleY,
      },
      viewBox: tb.logoViewBox ?? [0, 0, 100, 100],
      paths: tb.vectorLogoPaths,
    };
  }

  let titleBlockLogoImage: SheetImageLogoGeometry | undefined;
  if (tb.logoImage && tb.logoImage.dataUrl) {
    const li = tb.logoImage;
    titleBlockLogoImage = {
      box: {
        x: tbX + li.xMm * scaleX,
        y: tbY + li.yMm * scaleY,
        width: li.widthMm * scaleX,
        height: li.heightMm * scaleY,
      },
      dataUrl: li.dataUrl,
      opacity: Math.max(0.05, Math.min(1, li.opacity ?? 1)),
      preserveAspect: li.preserveAspect !== false,
    };
  }

  let titleBlockLogoImage2: SheetImageLogoGeometry | undefined;
  if (tb.secondaryLogoImage && tb.secondaryLogoImage.dataUrl) {
    const li = tb.secondaryLogoImage;
    titleBlockLogoImage2 = {
      box: {
        x: tbX + li.xMm * scaleX,
        y: tbY + li.yMm * scaleY,
        width: li.widthMm * scaleX,
        height: li.heightMm * scaleY,
      },
      dataUrl: li.dataUrl,
      opacity: Math.max(0.05, Math.min(1, li.opacity ?? 1)),
      preserveAspect: li.preserveAspect !== false,
    };
  }

  let rightColumnRect: SheetRectMm | undefined;
  let rightColumnSections: SheetColumnSectionGeometry[] | undefined;
  if (tb.rightColumn?.enabled) {
    const visSecs = tb.rightColumn.sections.filter((s) => s.visible !== false);
    if (visSecs.length > 0) {
      const colW = Math.min(borderW * 0.45, Math.max(30, tb.rightColumn.widthMm) * scaleX);
      const colX = borderX + borderW - colW;
      const colBottomY = borderY + Math.max(0, tb.rightColumn.bottomOffsetMm) * scaleY;
      const colTopY = borderY + borderH;
      const colTotalH = Math.max(20, colTopY - colBottomY);
      rightColumnRect = { x: colX, y: colBottomY, width: colW, height: colTotalH };

      const totalWeight = visSecs.reduce((acc, s) => acc + Math.max(0.2, s.heightWeight || 1), 0);
      const minScale = Math.min(scaleX, scaleY);
      const built: SheetColumnSectionGeometry[] = [];
      let curTop = colTopY;
      for (const sec of visSecs) {
        const w = Math.max(0.2, sec.heightWeight || 1);
        const secH = colTotalH * (w / totalWeight);
        const secBottom = curTop - secH;
        const box: SheetRectMm = { x: colX, y: secBottom, width: colW, height: secH };
        const showHdr = sec.showHeader !== false && sec.title.trim().length > 0;
        const hdrH = showHdr
          ? Math.min(secH * 0.4, Math.max(5, sec.headerHeightMm ?? 9) * scaleY)
          : 0;
        const headerRect: SheetRectMm | undefined = showHdr
          ? { x: colX, y: curTop - hdrH, width: colW, height: hdrH }
          : undefined;
        const headerText: SheetTextMm | undefined = showHdr
          ? {
              x: colX + colW * 0.5,
              y: curTop - hdrH * 0.5,
              text: sec.title,
              heightMm: Math.max(2.2, 3.6 * minScale),
              align: "center",
              bold: true,
              fontFamily: tb.defaultFontFamily,
            }
          : undefined;

        const bodyLines: SheetTextMm[] = [];
        const rawBody = resolveTitleBlockTokens(sec.bodyText ?? "", tokenCtx);
        if (rawBody.trim().length > 0) {
          const lineH = Math.max(2.4, 2.4 * minScale);
          const stepY = Math.max(3.0, 4.2 * scaleY);
          const splitLines = rawBody.replace(/\r\n/g, "\n").split("\n");
          let ly = curTop - hdrH - 4.5 * scaleY;
          for (const ln of splitLines) {
            if (ly < secBottom + 2.0 * scaleY) break;
            if (ln.length > 0) {
              bodyLines.push({
                x: colX + 3.0 * scaleX,
                y: ly,
                text: ln,
                heightMm: lineH,
                align: "left",
                fontFamily: tb.defaultFontFamily,
              });
            }
            ly -= stepY;
          }
        }

        built.push({
          id: sec.id,
          title: sec.title,
          box,
          headerRect,
          headerText,
          bodyLines,
        });
        curTop = secBottom;
      }
      rightColumnSections = built;
    }
  }

  // Primary model viewport inside the border, respecting bottom strip & optional right column
  const reserveBottom =
    tb.viewportBottomReserveMm !== undefined
      ? Math.min(borderH * 0.55, Math.max(0, tb.viewportBottomReserveMm * scaleY))
      : tbH;
  const reserveRight = rightColumnRect ? rightColumnRect.width : 0;
  const bottomPad = tb.viewportBottomReserveMm !== undefined ? 18 : 6;
  const viewportRect: SheetRectMm = {
    x: borderX + 6,
    y: borderY + reserveBottom + bottomPad,
    width: Math.max(20, borderW - reserveRight - 12),
    height: Math.max(20, borderH - reserveBottom - bottomPad - 6),
  };

  return {
    outerRect: { x: 0, y: 0, width: W, height: H },
    borderRect: { x: borderX, y: borderY, width: borderW, height: borderH },
    outerBorderLineweightMm,
    viewportRect,
    titleBlockRect: { x: tbX, y: tbY, width: tbW, height: tbH },
    titleBlockAnchorBaseMm: { x: baseTbX, y: baseTbY },
    omitTitleBlockOuterRect: Boolean(tb.omitOuterRect),
    zoneOuterFrameRect,
    zoneLines,
    zoneLabels,
    centerMarkLines,
    cropMarkLines,
    titleBlockRects,
    titleBlockLines,
    titleBlockTexts,
    titleBlockFields,
    titleBlockLogo,
    titleBlockLogoImage,
    titleBlockLogoImage2,
    rightColumnRect,
    rightColumnSections,
    marginLeftMm,
    marginRightMm,
    marginTopMm,
    marginBottomMm,
    marginMm: marginBottomMm,
  };
}

export interface SheetViewportTransformResult {
  originMm: Point2DMm;
  scale: number;
  clipRectMm: [number, number, number, number];
}

export function getViewPivotMm(
  view?: Pick<DrawingView, "kind" | "detailCenterMm">,
  modelBbox2d?: readonly [number, number, number, number]
): Point2DMm {
  if (view?.kind === "detail" && view.detailCenterMm) {
    return { x: view.detailCenterMm.x, y: view.detailCenterMm.y };
  }
  if (modelBbox2d && modelBbox2d[2] > modelBbox2d[0] && modelBbox2d[3] > modelBbox2d[1]) {
    return {
      x: 0.5 * (modelBbox2d[0] + modelBbox2d[2]),
      y: 0.5 * (modelBbox2d[1] + modelBbox2d[3]),
    };
  }
  return { x: 0, y: 0 };
}

export function rotatePointAround(
  pt: Point2DMm,
  pivot: Point2DMm,
  rotationDeg: number
): Point2DMm {
  if (Math.abs(rotationDeg) < 1e-6) return { x: pt.x, y: pt.y };
  const rad = (rotationDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const dx = pt.x - pivot.x;
  const dy = pt.y - pivot.y;
  return {
    x: pivot.x + dx * c - dy * s,
    y: pivot.y + dx * s + dy * c,
  };
}

export function modelToSheetPoint(
  pt: Point2DMm,
  vt: { originMm: Point2DMm; scale: number },
  pivotMm: Point2DMm,
  rotationDeg = 0
): Point2DMm {
  const rot = rotatePointAround(pt, pivotMm, rotationDeg);
  return {
    x: vt.originMm.x + rot.x * vt.scale,
    y: vt.originMm.y + rot.y * vt.scale,
  };
}

export function sheetToModelPoint(
  sheetPt: Point2DMm,
  vt: { originMm: Point2DMm; scale: number },
  pivotMm: Point2DMm,
  rotationDeg = 0
): Point2DMm {
  const s = Math.max(vt.scale, 1e-6);
  const unscaled: Point2DMm = {
    x: (sheetPt.x - vt.originMm.x) / s,
    y: (sheetPt.y - vt.originMm.y) / s,
  };
  return rotatePointAround(unscaled, pivotMm, -rotationDeg);
}

export function computeSheetViewportTransform(
  layout: SheetLayoutGeometry,
  activeView?: Pick<DrawingView, "scale" | "viewportRectMm"> &
    Partial<Pick<DrawingView, "kind" | "detailCenterMm" | "detailRadiusMm">>,
  modelBbox2d?: readonly [number, number, number, number],
  rectOverride?: SheetRectMm
): SheetViewportTransformResult {
  const vr = rectOverride ?? activeView?.viewportRectMm ?? layout.viewportRect;
  let originX = vr.x + vr.width * 0.5;
  let originY = vr.y + vr.height * 0.5;
  let scale = activeView?.scale && activeView.scale > 0 ? activeView.scale : 0.01;

  const isDetailWithCenter = activeView?.kind === "detail" && Boolean(activeView.detailCenterMm);
  if (isDetailWithCenter && activeView?.detailCenterMm) {
    const cx = activeView.detailCenterMm.x;
    const cy = activeView.detailCenterMm.y;
    originX = vr.x + vr.width * 0.5 - cx * scale;
    originY = vr.y + vr.height * 0.5 - cy * scale;
  } else if (modelBbox2d && modelBbox2d[2] > modelBbox2d[0] && modelBbox2d[3] > modelBbox2d[1]) {
    const spanX = Math.max(modelBbox2d[2] - modelBbox2d[0], 1e-3);
    const spanY = Math.max(modelBbox2d[3] - modelBbox2d[1], 1e-3);
    const fitScale = Math.min((vr.width * 0.92) / spanX, (vr.height * 0.92) / spanY);
    scale = activeView && activeView.scale > 0 ? activeView.scale : fitScale;
    const cx = 0.5 * (modelBbox2d[0] + modelBbox2d[2]);
    const cy = 0.5 * (modelBbox2d[1] + modelBbox2d[3]);
    originX = vr.x + vr.width * 0.5 - cx * scale;
    originY = vr.y + vr.height * 0.5 - cy * scale;
  }

  return {
    originMm: { x: originX, y: originY },
    scale,
    clipRectMm: [vr.x, vr.y, vr.x + vr.width, vr.y + vr.height],
  };
}

export function computeDetailFrameSizeForScale(
  detailRadiusMm: number,
  scale: number,
  minMm = 20
): { width: number; height: number } {
  const s = Math.max(1e-4, scale);
  const d = Math.max(minMm, Number((Math.max(1, detailRadiusMm) * 2 * s).toFixed(2)));
  return { width: d, height: d };
}

export function computeViewFrameSizeForScale(
  modelBbox2d: readonly [number, number, number, number],
  scale: number,
  minMm = 28,
  rotationDeg = 0
): { width: number; height: number } {
  const rawX = Math.max(modelBbox2d[2] - modelBbox2d[0], 1e-3);
  const rawY = Math.max(modelBbox2d[3] - modelBbox2d[1], 1e-3);
  const rad = (rotationDeg * Math.PI) / 180;
  const ac = Math.abs(Math.cos(rad));
  const as = Math.abs(Math.sin(rad));
  const spanX = rawX * ac + rawY * as;
  const spanY = rawX * as + rawY * ac;
  const s = Math.max(1e-4, scale);
  return {
    width: Math.max(minMm, Number((spanX * s * 1.12 + 8).toFixed(2))),
    height: Math.max(minMm, Number((spanY * s * 1.12 + 12).toFixed(2))),
  };
}

export function resizeViewRectKeepingCenter(
  rect: SheetRectMm,
  modelBbox2d: readonly [number, number, number, number],
  nextScale: number,
  minMm = 28,
  rotationDeg = 0
): SheetRectMm {
  const cx = rect.x + rect.width * 0.5;
  const cy = rect.y + rect.height * 0.5;
  const sz = computeViewFrameSizeForScale(modelBbox2d, nextScale, minMm, rotationDeg);
  return {
    x: Number((cx - sz.width * 0.5).toFixed(2)),
    y: Number((cy - sz.height * 0.5).toFixed(2)),
    width: sz.width,
    height: sz.height,
  };
}

export function computeViewSheetRects(
  layout: SheetLayoutGeometry,
  views: readonly Pick<DrawingView, "id" | "viewportRectMm">[]
): Map<number, SheetRectMm> {
  const map = new Map<number, SheetRectMm>();
  if (views.length === 0) return map;
  if (views.length === 1) {
    map.set(views[0].id, views[0].viewportRectMm ?? layout.viewportRect);
    return map;
  }
  const vr = layout.viewportRect;
  const cols = Math.ceil(Math.sqrt(views.length));
  const rows = Math.ceil(views.length / cols);
  const gap = 8;
  const cellW = Math.max(20, (vr.width - gap * (cols - 1)) / cols);
  const cellH = Math.max(20, (vr.height - gap * (rows - 1)) / rows);

  views.forEach((v, idx) => {
    if (v.viewportRectMm) {
      map.set(v.id, v.viewportRectMm);
      return;
    }
    const c = idx % cols;
    const r = Math.floor(idx / cols);
    map.set(v.id, {
      x: vr.x + c * (cellW + gap),
      y: vr.y + vr.height - (r + 1) * cellH - r * gap,
      width: cellW,
      height: cellH,
    });
  });
  return map;
}

/**
 * Computes an Inventor/ASME sheet zone cross-reference (e.g., ".E5", ".G10", ".B8") for a sheet point.
 */
export function getSheetZoneRef(
  layout: SheetLayoutGeometry,
  ptMm: Point2DMm,
  zoneCols = 8,
  zoneRows = 6,
  reverseCols = false,
  bottomToTopRows = false
): string {
  if (zoneCols <= 0 || zoneRows <= 0) return "";
  const b = layout.borderRect;
  const rx = Math.max(0, Math.min(0.9999, (ptMm.x - b.x) / Math.max(b.width, 1e-3)));
  const ry = Math.max(0, Math.min(0.9999, (ptMm.y - b.y) / Math.max(b.height, 1e-3)));
  const colIdx = Math.floor(rx * zoneCols);
  const colNum = reverseCols ? zoneCols - colIdx : colIdx + 1;
  const rowIdxFromBottom = Math.floor(ry * zoneRows);
  const rowIdx = bottomToTopRows ? rowIdxFromBottom : zoneRows - 1 - rowIdxFromBottom;
  const rowLetter = String.fromCharCode(65 + (rowIdx % 26));
  return `.${rowLetter}${colNum}`;
}

