import type { CustomTable, Point2DMm } from "@/types/cad";

/**
 * RFC-4180 compliant delimited text parser (auto-detects tab-separated Excel TSV vs CSV).
 * Correctly preserves quoted multi-line cells (e.g., descriptions pasted from Excel) and escaped quotes.
 */
export function parseDelimitedTable(rawText: string): string[][] {
  const text = rawText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!text.trim()) return [];

  // Auto-detect delimiter from first non-empty line (favor TSV for Excel/Sheets clipboard)
  const firstLine = text.split("\n").find((l) => l.length > 0) ?? "";
  const delimiter = firstLine.includes("\t") ? "\t" : ",";

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < text.length && text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"' && cell.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  // Trim trailing completely empty rows
  while (rows.length > 0 && rows[rows.length - 1].every((c) => c.trim() === "")) {
    rows.pop();
  }
  if (rows.length === 0) return [];

  // Determine widest row and trim trailing empty columns across all rows
  let maxCols = 0;
  for (const r of rows) {
    let lastNonEmpty = r.length - 1;
    while (lastNonEmpty >= 0 && r[lastNonEmpty].trim() === "") lastNonEmpty--;
    maxCols = Math.max(maxCols, lastNonEmpty + 1);
  }
  if (maxCols <= 0) return [];

  return rows.map((r) => {
    const out: string[] = [];
    for (let c = 0; c < maxCols; c++) {
      out.push((r[c] ?? "").trim());
    }
    return out;
  });
}

let pastedTableSeq = 1;

/**
 * Converts pasted Excel/Google Sheets/CSV clipboard text into a CustomTable with auto-sized column widths.
 * Detects merged title banners (row 0 has 1 non-empty cell, row 1 has >= 2 cells).
 */
export function parseExcelClipboardToCustomTable(
  rawText: string,
  sheetId: string,
  originMm: Point2DMm,
  fallbackTitle = "Custom Table"
): CustomTable | null {
  const matrix = parseDelimitedTable(rawText);
  if (matrix.length === 0) return null;

  let title = fallbackTitle;
  let headerRowIdx = 0;

  if (matrix.length >= 2) {
    const row0NonEmpty = matrix[0].filter((c) => c.length > 0);
    const row1NonEmpty = matrix[1].filter((c) => c.length > 0);
    if (row0NonEmpty.length === 1 && row1NonEmpty.length >= 2) {
      title = row0NonEmpty[0];
      headerRowIdx = 1;
    }
  }

  const rawHeaders = matrix[headerRowIdx];
  const colCount = Math.max(1, rawHeaders.length);
  const dataRows = matrix.slice(headerRowIdx + 1).map((r) => {
    const padded = [...r];
    while (padded.length < colCount) padded.push("");
    return padded.slice(0, colCount);
  });

  const colWidthsMm = rawHeaders.map((hdr, ci) => {
    let maxLen = hdr.length;
    for (const dr of dataRows) {
      const parts = (dr[ci] ?? "").split("\n");
      for (const p of parts) {
        if (p.length > maxLen) maxLen = p.length;
      }
    }
    // Heuristic mm width matching ~2.2mm technical sans-serif font
    const rawW = maxLen * 1.48 + 5.2;
    return Number(Math.max(11, Math.min(72, rawW)).toFixed(1));
  });

  return {
    id: `tbl-${Date.now().toString(36)}-${(pastedTableSeq++).toString(36)}`,
    sheetId,
    title,
    originMm: { x: originMm.x, y: originMm.y },
    columns: rawHeaders.map((hdr, ci) => ({
      id: `c${ci + 1}`,
      header: hdr || `COL ${ci + 1}`,
      widthMm: colWidthsMm[ci],
    })),
    rows: dataRows.length > 0 ? dataRows : [Array.from({ length: colCount }, () => "")],
    rowHeightMm: 5.5,
    fontSizeMm: 2.2,
    showTitle: true,
  };
}

/**
 * Word-wraps text cleanly (respecting explicit newlines and long unspaced part numbers).
 */
export function wrapTableCellText(
  text: string,
  maxWidthMm: number,
  fontSizeMm: number
): string[] {
  if (!text) return [""];
  const usableW = Math.max(fontSizeMm * 1.4, maxWidthMm - 2.4);
  const avgCharW = Math.max(0.4, fontSizeMm * 0.56);
  const maxChars = Math.max(2, Math.floor(usableW / avgCharW));

  const out: string[] = [];
  const paragraphs = text.replace(/\r\n/g, "\n").split("\n");
  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      out.push("");
      continue;
    }
    const words = trimmed.split(/\s+/);
    let current = "";
    for (const word of words) {
      if (word.length > maxChars) {
        if (current) {
          out.push(current);
          current = "";
        }
        // Hard-break ultra-long part numbers cleanly
        for (let pos = 0; pos < word.length; pos += maxChars) {
          const chunk = word.slice(pos, pos + maxChars);
          if (pos + maxChars < word.length) out.push(chunk);
          else current = chunk;
        }
      } else if (!current) {
        current = word;
      } else if (current.length + 1 + word.length <= maxChars) {
        current += ` ${word}`;
      } else {
        out.push(current);
        current = word;
      }
    }
    if (current) out.push(current);
  }
  return out.length > 0 ? out : [""];
}

export interface ComputedTableCell {
  section: "header" | "body";
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
  xMm: number;
  yTopMm: number;
  widthMm: number;
  heightMm: number;
  lines: string[];
  centered: boolean;
}

export interface WrappedCustomTableLayout {
  x0Mm: number;
  yBottomMm: number;
  yTopMm: number;
  totalWidthMm: number;
  totalHeightMm: number;
  showTitle: boolean;
  titleHeightMm: number;
  headerHeightMm: number;
  headerRowHeightsMm: number[];
  headerRowYTopsMm: number[];
  fontSizeMm: number;
  lineHeightMm: number;
  colXsMm: number[];
  colWidthsMm: number[];
  wrappedHeaders: string[][];
  wrappedRows: string[][][];
  rowHeightsMm: number[];
  rowYTopsMm: number[];
  headerYTopMm: number;
  headerCells: ComputedTableCell[];
  bodyCells: ComputedTableCell[];
  hasMergesOrMultiHeader: boolean;
}

function buildSectionCells(
  section: "header" | "body",
  rawMatrix: string[][],
  colCount: number,
  colXsMm: number[],
  colWidthsMm: number[],
  rowYTopsMm: number[],
  rowHeightsMm: number[],
  fontSizeMm: number,
  merges: ReadonlyArray<{ section: "header" | "body"; row: number; col: number; rowSpan: number; colSpan: number }>
): ComputedTableCell[] {
  const rowCount = rawMatrix.length;
  const covered = new Set<string>();
  const mergeMap = new Map<string, { rowSpan: number; colSpan: number }>();

  for (const m of merges) {
    if (m.section !== section) continue;
    if (m.row < 0 || m.col < 0 || m.row >= rowCount || m.col >= colCount) continue;
    const rs = Math.max(1, Math.min(m.rowSpan, rowCount - m.row));
    const cs = Math.max(1, Math.min(m.colSpan, colCount - m.col));
    if (rs === 1 && cs === 1) continue;
    const key = `${m.row}:${m.col}`;
    if (covered.has(key)) continue;
    mergeMap.set(key, { rowSpan: rs, colSpan: cs });
    for (let dr = 0; dr < rs; dr++) {
      for (let dc = 0; dc < cs; dc++) {
        if (dr === 0 && dc === 0) continue;
        covered.add(`${m.row + dr}:${m.col + dc}`);
      }
    }
  }

  const cells: ComputedTableCell[] = [];
  for (let r = 0; r < rowCount; r++) {
    for (let c = 0; c < colCount; c++) {
      const key = `${r}:${c}`;
      if (covered.has(key)) continue;
      const span = mergeMap.get(key) ?? { rowSpan: 1, colSpan: 1 };
      let widthMm = 0;
      for (let dc = 0; dc < span.colSpan; dc++) widthMm += colWidthsMm[c + dc] ?? 0;
      let heightMm = 0;
      for (let dr = 0; dr < span.rowSpan; dr++) heightMm += rowHeightsMm[r + dr] ?? 0;
      const text = rawMatrix[r]?.[c] ?? "";
      cells.push({
        section,
        row: r,
        col: c,
        rowSpan: span.rowSpan,
        colSpan: span.colSpan,
        xMm: colXsMm[c],
        yTopMm: rowYTopsMm[r],
        widthMm,
        heightMm,
        lines: wrapTableCellText(text, widthMm, fontSizeMm),
        centered: section === "header" && (span.colSpan > 1 || r < rowCount - 1),
      });
    }
  }
  return cells;
}

/**
 * Shared 1:1 layout solver for CustomTable rendering in BOTH VectorOverlayLayer SVG and C++ PDF/SVG/DXF export.
 */
export function computeWrappedCustomTableLayout(table: CustomTable): WrappedCustomTableLayout {
  const fontSizeMm = Math.max(1.4, Math.min(6, table.fontSizeMm ?? 2.2));
  const lineHeightMm = fontSizeMm * 1.32;
  const minRowH = Math.max(table.rowHeightMm ?? 5.5, fontSizeMm + 2.4);
  const padV = Math.max(1.1, fontSizeMm * 0.55);

  const colCount = table.columns.length;
  const colWidthsMm = table.columns.map((c) => Math.max(8, c.widthMm || 24));
  const colXsMm: number[] = [];
  let cx = table.originMm.x;
  for (const w of colWidthsMm) {
    colXsMm.push(cx);
    cx += w;
  }
  const totalWidthMm = colWidthsMm.reduce((a, b) => a + b, 0);

  const extraHdrs = table.extraHeaderRows ?? [];
  const allHeaderMatrix: string[][] = [
    ...extraHdrs.map((r) => table.columns.map((_, ci) => r[ci] ?? "")),
    table.columns.map((c) => c.header),
  ];
  const merges = table.mergedCells ?? [];
  const hasMergesOrMultiHeader = extraHdrs.length > 0 || merges.length > 0;

  // Compute header row heights considering merged widths (so wide spanning headers don't artificially inflate row height)
  const headerCovered = new Set<string>();
  const headerMergeMap = new Map<string, { rowSpan: number; colSpan: number }>();
  for (const m of merges) {
    if (m.section !== "header") continue;
    if (m.row < 0 || m.col < 0 || m.row >= allHeaderMatrix.length || m.col >= colCount) continue;
    const rs = Math.max(1, Math.min(m.rowSpan, allHeaderMatrix.length - m.row));
    const cs = Math.max(1, Math.min(m.colSpan, colCount - m.col));
    if (rs === 1 && cs === 1) continue;
    headerMergeMap.set(`${m.row}:${m.col}`, { rowSpan: rs, colSpan: cs });
    for (let dr = 0; dr < rs; dr++) {
      for (let dc = 0; dc < cs; dc++) {
        if (dr === 0 && dc === 0) continue;
        headerCovered.add(`${m.row + dr}:${m.col + dc}`);
      }
    }
  }

  const headerRowHeightsMm = allHeaderMatrix.map((row, r) => {
    let maxLines = 1;
    for (let c = 0; c < colCount; c++) {
      if (headerCovered.has(`${r}:${c}`)) continue;
      const span = headerMergeMap.get(`${r}:${c}`);
      const spanCols = span?.colSpan ?? 1;
      let w = 0;
      for (let dc = 0; dc < spanCols; dc++) w += colWidthsMm[c + dc] ?? 0;
      const lines = wrapTableCellText(row[c] ?? "", w, fontSizeMm);
      if (!span || span.rowSpan === 1) {
        maxLines = Math.max(maxLines, lines.length);
      }
    }
    return Math.max(minRowH, maxLines * lineHeightMm + padV * 2);
  });
  const headerHeightMm = headerRowHeightsMm.reduce((a, b) => a + b, 0);

  const wrappedHeaders = table.columns.map((c, ci) =>
    wrapTableCellText(c.header, colWidthsMm[ci], fontSizeMm)
  );

  // Body row heights considering merged widths
  const bodyCovered = new Set<string>();
  const bodyMergeMap = new Map<string, { rowSpan: number; colSpan: number }>();
  for (const m of merges) {
    if (m.section !== "body") continue;
    if (m.row < 0 || m.col < 0 || m.row >= table.rows.length || m.col >= colCount) continue;
    const rs = Math.max(1, Math.min(m.rowSpan, table.rows.length - m.row));
    const cs = Math.max(1, Math.min(m.colSpan, colCount - m.col));
    if (rs === 1 && cs === 1) continue;
    bodyMergeMap.set(`${m.row}:${m.col}`, { rowSpan: rs, colSpan: cs });
    for (let dr = 0; dr < rs; dr++) {
      for (let dc = 0; dc < cs; dc++) {
        if (dr === 0 && dc === 0) continue;
        bodyCovered.add(`${m.row + dr}:${m.col + dc}`);
      }
    }
  }

  const wrappedRows: string[][][] = table.rows.map((r) =>
    table.columns.map((_, ci) => wrapTableCellText(r[ci] ?? "", colWidthsMm[ci], fontSizeMm))
  );
  const rowHeightsMm = table.rows.map((r, ri) => {
    let maxLines = 1;
    for (let ci = 0; ci < colCount; ci++) {
      if (bodyCovered.has(`${ri}:${ci}`)) continue;
      const span = bodyMergeMap.get(`${ri}:${ci}`);
      const spanCols = span?.colSpan ?? 1;
      let w = 0;
      for (let dc = 0; dc < spanCols; dc++) w += colWidthsMm[ci + dc] ?? 0;
      const lines = wrapTableCellText(r[ci] ?? "", w, fontSizeMm);
      if (!span || span.rowSpan === 1) {
        maxLines = Math.max(maxLines, lines.length);
      }
    }
    return Math.max(minRowH, maxLines * lineHeightMm + padV * 2);
  });

  const showTitle = table.showTitle !== false && Boolean(table.title?.trim());
  const titleHeightMm = showTitle ? Math.max(6.2, fontSizeMm * 1.2 + 3.4) : 0;
  const totalHeightMm = titleHeightMm + headerHeightMm + rowHeightsMm.reduce((a, b) => a + b, 0);

  const yBottomMm = table.originMm.y;
  const yTopMm = yBottomMm + totalHeightMm;
  const headerYTopMm = yTopMm - titleHeightMm;

  const headerRowYTopsMm: number[] = [];
  let hy = headerYTopMm;
  for (const hh of headerRowHeightsMm) {
    headerRowYTopsMm.push(hy);
    hy -= hh;
  }

  const rowYTopsMm: number[] = [];
  let ry = headerYTopMm - headerHeightMm;
  for (const rh of rowHeightsMm) {
    rowYTopsMm.push(ry);
    ry -= rh;
  }

  const headerCells = buildSectionCells(
    "header",
    allHeaderMatrix,
    colCount,
    colXsMm,
    colWidthsMm,
    headerRowYTopsMm,
    headerRowHeightsMm,
    fontSizeMm,
    merges
  );
  const bodyCells = buildSectionCells(
    "body",
    table.rows,
    colCount,
    colXsMm,
    colWidthsMm,
    rowYTopsMm,
    rowHeightsMm,
    fontSizeMm,
    merges
  );

  return {
    x0Mm: table.originMm.x,
    yBottomMm,
    yTopMm,
    totalWidthMm,
    totalHeightMm,
    showTitle,
    titleHeightMm,
    headerHeightMm,
    headerRowHeightsMm,
    headerRowYTopsMm,
    fontSizeMm,
    lineHeightMm,
    colXsMm,
    colWidthsMm,
    wrappedHeaders,
    wrappedRows,
    rowHeightsMm,
    rowYTopsMm,
    headerYTopMm,
    headerCells,
    bodyCells,
    hasMergesOrMultiHeader,
  };
}
