import type { BomTable, BomTableColumn, Point2DMm } from "@/types/cad";
import { DEFAULT_BOM_COL_WIDTHS } from "./annotationSymbols";

export type TableResizeHandle = "nw" | "ne" | "sw" | "se" | "n" | "s" | "e" | "w";

export type ResizableTableKind =
  | "custom_table"
  | "bom"
  | "general_table"
  | "revision_table"
  | "hole_table";

export interface TableFrameResizeInput {
  handle: TableResizeHandle;
  baseOriginMm: Point2DMm;
  baseColWidthsMm: readonly number[];
  baseTotalHeightMm: number;
  baseRowHeightMm: number;
  effectiveRowSlots: number;
  fixedHeightMm?: number;
  dxSheetMm: number;
  dySheetMm: number;
  minColWidthMm?: number;
  minRowHeightMm?: number;
  maxRowHeightMm?: number;
}

export interface TableFrameResizeResult {
  originMm: Point2DMm;
  colWidthsMm: number[];
  rowHeightMm: number;
}

function round2(v: number): number {
  return Number(v.toFixed(2));
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function scaleColumnWidthsToTotal(
  colWidthsMm: readonly number[],
  targetTotalWidthMm: number,
  minColWidthMm = 8
): number[] {
  if (colWidthsMm.length === 0) return [];
  const safeCols = colWidthsMm.map((w) => Math.max(minColWidthMm, Number.isFinite(w) ? w : 20));
  const minTotal = safeCols.length * minColWidthMm;
  const target = Math.max(minTotal, Number.isFinite(targetTotalWidthMm) ? targetTotalWidthMm : minTotal);
  if (target <= minTotal + 1e-6) {
    return safeCols.map(() => minColWidthMm);
  }
  const currentTotal = safeCols.reduce((a, b) => a + b, 0);
  if (currentTotal <= 1e-6) {
    const each = round2(target / safeCols.length);
    return safeCols.map(() => Math.max(minColWidthMm, each));
  }
  const factor = target / currentTotal;
  const scaled = safeCols.map((w) => Math.max(minColWidthMm, round2(w * factor)));
  return scaled;
}

export function computeTableFrameResize(input: TableFrameResizeInput): TableFrameResizeResult {
  const {
    handle,
    baseOriginMm,
    baseColWidthsMm,
    baseTotalHeightMm,
    baseRowHeightMm,
    effectiveRowSlots,
    fixedHeightMm = 0,
    dxSheetMm,
    dySheetMm,
    minColWidthMm = 8,
    minRowHeightMm = 4,
    maxRowHeightMm = 30,
  } = input;

  const baseCols = baseColWidthsMm.map((w) => Math.max(minColWidthMm, w || 20));
  const baseTotalW = baseCols.reduce((a, b) => a + b, 0);
  const slots = Math.max(1, effectiveRowSlots);

  let nextOriginX = baseOriginMm.x;
  let nextOriginY = baseOriginMm.y;
  let nextCols = [...baseCols];
  let nextRowH = clamp(baseRowHeightMm, minRowHeightMm, maxRowHeightMm);

  const affectsEast = handle === "e" || handle === "ne" || handle === "se";
  const affectsWest = handle === "w" || handle === "nw" || handle === "sw";
  const affectsNorth = handle === "n" || handle === "nw" || handle === "ne";
  const affectsSouth = handle === "s" || handle === "sw" || handle === "se";

  if (affectsEast || affectsWest) {
    const signedDx = affectsEast ? dxSheetMm : -dxSheetMm;
    const targetW = Math.max(baseCols.length * minColWidthMm, baseTotalW + signedDx);
    nextCols = scaleColumnWidthsToTotal(baseCols, targetW, minColWidthMm);
    if (affectsWest) {
      const nextTotalW = nextCols.reduce((a, b) => a + b, 0);
      nextOriginX = round2(baseOriginMm.x + (baseTotalW - nextTotalW));
    }
  }

  if (affectsNorth || affectsSouth) {
    const signedDy = affectsNorth ? dySheetMm : -dySheetMm;
    const minTotalH = fixedHeightMm + slots * minRowHeightMm;
    const maxTotalH = fixedHeightMm + slots * maxRowHeightMm;
    const targetH = clamp(baseTotalHeightMm + signedDy, minTotalH, maxTotalH);
    nextRowH = round2(clamp((targetH - fixedHeightMm) / slots, minRowHeightMm, maxRowHeightMm));
    if (affectsSouth) {
      const actualNextH = fixedHeightMm + slots * nextRowH;
      nextOriginY = round2(baseOriginMm.y + (baseTotalHeightMm - actualNextH));
    }
  }

  return {
    originMm: { x: round2(nextOriginX), y: round2(nextOriginY) },
    colWidthsMm: nextCols,
    rowHeightMm: nextRowH,
  };
}

export function computeColumnDividerResize(params: {
  colIndex: number;
  baseColWidthsMm: readonly number[];
  dxSheetMm: number;
  keepTotalWidth: boolean;
  minColWidthMm?: number;
}): number[] {
  const { colIndex, baseColWidthsMm, dxSheetMm, keepTotalWidth, minColWidthMm = 8 } = params;
  const next = baseColWidthsMm.map((w) => Math.max(minColWidthMm, w || 20));
  if (colIndex < 0 || colIndex >= next.length) return next;

  if (keepTotalWidth && colIndex < next.length - 1) {
    const leftBase = next[colIndex];
    const rightBase = next[colIndex + 1];
    const pairTotal = leftBase + rightBase;
    const clampedLeft = clamp(leftBase + dxSheetMm, minColWidthMm, Math.max(minColWidthMm, pairTotal - minColWidthMm));
    next[colIndex] = round2(clampedLeft);
    next[colIndex + 1] = round2(Math.max(minColWidthMm, pairTotal - next[colIndex]));
  } else {
    next[colIndex] = round2(Math.max(minColWidthMm, next[colIndex] + dxSheetMm));
  }
  return next;
}

export function computeAutoFitColumnWidths(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  fontSizeMm = 2.4,
  minColWidthMm = 12,
  maxColWidthMm = 120
): number[] {
  const colCount = Math.max(
    headers.length,
    ...rows.map((r) => r.length),
    0
  );
  const charWidth = Math.max(1.0, fontSizeMm * 0.76);
  const padMm = 6.0;
  const widths: number[] = [];
  for (let c = 0; c < colCount; c++) {
    let maxLen = 0;
    const hdr = headers[c] ?? "";
    for (const line of hdr.split(/\r?\n/)) {
      maxLen = Math.max(maxLen, line.length);
    }
    for (const r of rows) {
      const cell = r[c] ?? "";
      for (const line of cell.split(/\r?\n/)) {
        maxLen = Math.max(maxLen, line.length);
      }
    }
    widths.push(round2(clamp(maxLen * charWidth + padMm, minColWidthMm, maxColWidthMm)));
  }
  return widths;
}

export function getDefaultBomColumns(table: BomTable): BomTableColumn[] {
  if (table.columns && table.columns.length > 0) {
    return table.columns.map((c) => ({ ...c }));
  }
  return [
    { key: "itemNumber", header: "ITEM", widthMm: table.columnWidthsMm?.[0] ?? DEFAULT_BOM_COL_WIDTHS[0] },
    { key: "partNumber", header: "PART NO.", widthMm: table.columnWidthsMm?.[1] ?? DEFAULT_BOM_COL_WIDTHS[1] },
    { key: "description", header: "DESCRIPTION", widthMm: table.columnWidthsMm?.[2] ?? DEFAULT_BOM_COL_WIDTHS[2] },
    { key: "material", header: "MATERIAL", widthMm: table.columnWidthsMm?.[3] ?? DEFAULT_BOM_COL_WIDTHS[3] },
    { key: "quantity", header: "QTY", widthMm: table.columnWidthsMm?.[4] ?? DEFAULT_BOM_COL_WIDTHS[4] },
    { key: "massKg", header: "MASS", widthMm: table.columnWidthsMm?.[5] ?? DEFAULT_BOM_COL_WIDTHS[5] },
  ];
}

export function applyBomColumnWidths(
  table: BomTable,
  nextColWidthsMm: readonly number[]
): Partial<BomTable> {
  const cols = getDefaultBomColumns(table).map((col, idx) => ({
    ...col,
    widthMm: Math.max(8, round2(nextColWidthsMm[idx] ?? col.widthMm)),
  }));
  return {
    columns: cols,
    columnWidthsMm: cols.map((c) => c.widthMm),
  };
}
