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

export interface WrappedCustomTableLayout {
  x0Mm: number;
  yBottomMm: number;
  yTopMm: number;
  totalWidthMm: number;
  totalHeightMm: number;
  showTitle: boolean;
  titleHeightMm: number;
  headerHeightMm: number;
  fontSizeMm: number;
  lineHeightMm: number;
  colXsMm: number[];
  colWidthsMm: number[];
  wrappedHeaders: string[][];
  wrappedRows: string[][][];
  rowHeightsMm: number[];
  rowYTopsMm: number[];
  headerYTopMm: number;
}

/**
 * Shared 1:1 layout solver for CustomTable rendering in BOTH VectorOverlayLayer SVG and C++ PDF/SVG/DXF export.
 */
export function computeWrappedCustomTableLayout(table: CustomTable): WrappedCustomTableLayout {
  const fontSizeMm = Math.max(1.4, Math.min(6, table.fontSizeMm ?? 2.2));
  const lineHeightMm = fontSizeMm * 1.32;
  const minRowH = Math.max(table.rowHeightMm ?? 5.5, fontSizeMm + 2.4);
  const padV = Math.max(1.1, fontSizeMm * 0.55);

  const colWidthsMm = table.columns.map((c) => Math.max(8, c.widthMm || 24));
  const colXsMm: number[] = [];
  let cx = table.originMm.x;
  for (const w of colWidthsMm) {
    colXsMm.push(cx);
    cx += w;
  }
  const totalWidthMm = colWidthsMm.reduce((a, b) => a + b, 0);

  const wrappedHeaders = table.columns.map((c, ci) =>
    wrapTableCellText(c.header, colWidthsMm[ci], fontSizeMm)
  );
  const maxHeaderLines = Math.max(1, ...wrappedHeaders.map((l) => l.length));
  const headerHeightMm = Math.max(minRowH, maxHeaderLines * lineHeightMm + padV * 2);

  const wrappedRows: string[][][] = table.rows.map((r) =>
    table.columns.map((_, ci) => wrapTableCellText(r[ci] ?? "", colWidthsMm[ci], fontSizeMm))
  );
  const rowHeightsMm = wrappedRows.map((cells) => {
    const maxLines = Math.max(1, ...cells.map((l) => l.length));
    return Math.max(minRowH, maxLines * lineHeightMm + padV * 2);
  });

  const showTitle = table.showTitle !== false && Boolean(table.title?.trim());
  const titleHeightMm = showTitle ? Math.max(6.2, fontSizeMm * 1.2 + 3.4) : 0;
  const totalHeightMm = titleHeightMm + headerHeightMm + rowHeightsMm.reduce((a, b) => a + b, 0);

  const yBottomMm = table.originMm.y;
  const yTopMm = yBottomMm + totalHeightMm;
  const headerYTopMm = yTopMm - titleHeightMm;

  const rowYTopsMm: number[] = [];
  let ry = headerYTopMm - headerHeightMm;
  for (const rh of rowHeightsMm) {
    rowYTopsMm.push(ry);
    ry -= rh;
  }

  return {
    x0Mm: table.originMm.x,
    yBottomMm,
    yTopMm,
    totalWidthMm,
    totalHeightMm,
    showTitle,
    titleHeightMm,
    headerHeightMm,
    fontSizeMm,
    lineHeightMm,
    colXsMm,
    colWidthsMm,
    wrappedHeaders,
    wrappedRows,
    rowHeightsMm,
    rowYTopsMm,
    headerYTopMm,
  };
}
