import type {
  TitleBlockColumnSection,
  TitleBlockField,
  TitleBlockLine,
  TitleBlockRect,
  TitleBlockRightColumnConfig,
  TitleBlockTemplate,
} from "@/types/cad";

export const TITLE_BLOCK_LIBRARY_STORAGE_KEY = "drawtool.titleBlockLibrary.v1";

function cloneTemplate(t: TitleBlockTemplate): TitleBlockTemplate {
  return {
    ...t,
    vectorLogoPaths: [...t.vectorLogoPaths],
    fields: t.fields.map((f) => ({ ...f })),
    lines: t.lines?.map((l) => ({ ...l })),
    rects: t.rects?.map((r) => ({ ...r })),
    logoBox: t.logoBox ? { ...t.logoBox } : undefined,
    logoViewBox: t.logoViewBox ? [...t.logoViewBox] as [number, number, number, number] : undefined,
    logoImage: t.logoImage ? { ...t.logoImage } : undefined,
    secondaryLogoBox: t.secondaryLogoBox ? { ...t.secondaryLogoBox } : undefined,
    secondaryLogoImage: t.secondaryLogoImage ? { ...t.secondaryLogoImage } : undefined,
    rightColumn: t.rightColumn
      ? {
          ...t.rightColumn,
          sections: t.rightColumn.sections.map((s) => ({ ...s })),
        }
      : undefined,
  };
}

export function createIso7200TitleBlock(): TitleBlockTemplate {
  return {
    id: "iso-7200-standard",
    name: "ISO 7200 Standard (180×52)",
    borderZoneGrid: true,
    zoneColumns: 8,
    zoneRows: 6,
    widthMm: 180,
    heightMm: 52,
    marginLeftMm: 20,
    marginRightMm: 10,
    marginTopMm: 10,
    marginBottomMm: 10,
    showCenterMarks: true,
    showCropMarks: true,
    outerBorderLineweightMm: 0.7,
    sourceFormat: "builtin",
    logoBox: { xMm: 2, yMm: 35, widthMm: 36, heightMm: 15 },
    vectorLogoPaths: [],
    rects: [
      { xMm: 0, yMm: 0, widthMm: 180, heightMm: 52, strokeRgba: 0xff2a170f, lineweightMm: 0.5 },
      { xMm: 0, yMm: 33, widthMm: 180, heightMm: 19, fillRgba: 0xfffcfaf8, strokeRgba: 0xff2a170f, lineweightMm: 0.35 },
    ],
    lines: [
      // Horizontal dividers
      { x0Mm: 0, y0Mm: 33, x1Mm: 180, y1Mm: 33, lineweightMm: 0.35 },
      { x0Mm: 0, y0Mm: 16, x1Mm: 180, y1Mm: 16, lineweightMm: 0.25 },
      { x0Mm: 0, y0Mm: 8, x1Mm: 120, y1Mm: 8, lineweightMm: 0.18 },
      // Vertical dividers
      { x0Mm: 40, y0Mm: 33, x1Mm: 40, y1Mm: 52, lineweightMm: 0.25 },
      { x0Mm: 120, y0Mm: 0, x1Mm: 120, y1Mm: 33, lineweightMm: 0.35 },
      { x0Mm: 60, y0Mm: 0, x1Mm: 60, y1Mm: 16, lineweightMm: 0.18 },
      { x0Mm: 150, y0Mm: 0, x1Mm: 150, y1Mm: 16, lineweightMm: 0.25 },
      { x0Mm: 150, y0Mm: 16, x1Mm: 150, y1Mm: 33, lineweightMm: 0.25 },
    ],
    fields: [
      { key: "company", label: "COMPANY", templateText: "{{company}}", xMm: 4, yMm: 37, fontSizeMm: 2.6, bold: true },
      { key: "project", label: "PROJECT / TITLE", templateText: "{{project.name}}", xMm: 43, yMm: 38.5, fontSizeMm: 4.8, bold: true },
      { key: "sheet", label: "SHEET TITLE", templateText: "{{sheet.name}}", xMm: 3, yMm: 21, fontSizeMm: 3.4, bold: true },
      { key: "drawing_no", label: "DRAWING NO.", templateText: "{{drawing.number}}", xMm: 123, yMm: 21, fontSizeMm: 3.5, bold: true },
      { key: "revision", label: "REV", templateText: "{{revision}}", xMm: 153, yMm: 21, fontSizeMm: 3.6, bold: true },
      { key: "author", label: "DRAWN BY", templateText: "{{author}}", xMm: 3, yMm: 9.5, fontSizeMm: 2.6 },
      { key: "date", label: "DATE", templateText: "{{date}}", xMm: 63, yMm: 9.5, fontSizeMm: 2.6 },
      { key: "checked", label: "CHECKED", templateText: "{{checkedBy}}", xMm: 3, yMm: 2, fontSizeMm: 2.4 },
      { key: "approved", label: "APPROVED", templateText: "{{approvedBy}}", xMm: 63, yMm: 2, fontSizeMm: 2.4 },
      { key: "scale", label: "SCALE", templateText: "{{scale}}", xMm: 123, yMm: 4.5, fontSizeMm: 3.4, bold: true },
      { key: "sheet_of", label: "SHEET", templateText: "{{sheet.number}} / {{sheet.total}}", xMm: 153, yMm: 4.5, fontSizeMm: 3.2, bold: true },
    ],
  };
}

export function createAnsiY141TitleBlock(): TitleBlockTemplate {
  return {
    id: "ansi-y14-1-mechanical",
    name: "ASME / ANSI Y14.1 (190×56)",
    borderZoneGrid: true,
    zoneColumns: 8,
    zoneRows: 4,
    widthMm: 190,
    heightMm: 56,
    marginLeftMm: 16,
    marginRightMm: 12,
    marginTopMm: 12,
    marginBottomMm: 12,
    showCenterMarks: true,
    showCropMarks: false,
    outerBorderLineweightMm: 0.7,
    sourceFormat: "builtin",
    logoBox: { xMm: 3, yMm: 38, widthMm: 48, heightMm: 15 },
    vectorLogoPaths: [],
    rects: [
      { xMm: 0, yMm: 0, widthMm: 190, heightMm: 56, strokeRgba: 0xff2a170f, lineweightMm: 0.7 },
    ],
    lines: [
      { x0Mm: 0, y0Mm: 36, x1Mm: 190, y1Mm: 36, lineweightMm: 0.5 },
      { x0Mm: 0, y0Mm: 18, x1Mm: 190, y1Mm: 18, lineweightMm: 0.35 },
      { x0Mm: 54, y0Mm: 0, x1Mm: 54, y1Mm: 56, lineweightMm: 0.35 },
      { x0Mm: 54, y0Mm: 9, x1Mm: 190, y1Mm: 9, lineweightMm: 0.18 },
      { x0Mm: 132, y0Mm: 0, x1Mm: 132, y1Mm: 36, lineweightMm: 0.35 },
      { x0Mm: 166, y0Mm: 0, x1Mm: 166, y1Mm: 18, lineweightMm: 0.25 },
      { x0Mm: 146, y0Mm: 9, x1Mm: 146, y1Mm: 18, lineweightMm: 0.18 },
    ],
    fields: [
      { key: "company", label: "ORGANIZATION", templateText: "{{company}}", xMm: 4, yMm: 40, fontSizeMm: 2.8, bold: true },
      { key: "author", label: "DRAWN", templateText: "{{author}}", xMm: 4, yMm: 24, fontSizeMm: 2.7 },
      { key: "date", label: "DATE", templateText: "{{date}}", xMm: 4, yMm: 5.5, fontSizeMm: 2.7 },
      { key: "project", label: "TITLE", templateText: "{{project.name}}", xMm: 58, yMm: 42, fontSizeMm: 5.2, bold: true },
      { key: "sheet", label: "SUBTITLE", templateText: "{{sheet.name}}", xMm: 58, yMm: 23, fontSizeMm: 3.4 },
      { key: "drawing_no", label: "DWG. NO.", templateText: "{{drawing.number}}", xMm: 135, yMm: 23, fontSizeMm: 3.8, bold: true },
      { key: "size", label: "SIZE", templateText: "{{paper.size}}", xMm: 135, yMm: 11.2, fontSizeMm: 2.8, bold: true },
      { key: "scale", label: "SCALE", templateText: "{{scale}}", xMm: 149, yMm: 11.2, fontSizeMm: 2.8, bold: true },
      { key: "revision", label: "REV", templateText: "{{revision}}", xMm: 169, yMm: 11.2, fontSizeMm: 3.2, bold: true },
      { key: "sheet_of", label: "SHEET", templateText: "{{sheet.number}} OF {{sheet.total}}", xMm: 135, yMm: 2.5, fontSizeMm: 2.8, bold: true },
      { key: "approved", label: "APPROVAL", templateText: "{{approvedBy}}", xMm: 58, yMm: 11.2, fontSizeMm: 2.5 },
      { key: "checked", label: "CHECK", templateText: "{{checkedBy}}", xMm: 58, yMm: 2.5, fontSizeMm: 2.5 },
    ],
  };
}

export function createArchFacilityBannerTitleBlock(): TitleBlockTemplate {
  return {
    id: "arch-facility-banner",
    name: "Architectural / Site Banner (260×44)",
    borderZoneGrid: true,
    zoneColumns: 10,
    zoneRows: 6,
    widthMm: 260,
    heightMm: 44,
    marginLeftMm: 25,
    marginRightMm: 12,
    marginTopMm: 12,
    marginBottomMm: 12,
    showCenterMarks: false,
    showCropMarks: true,
    outerBorderLineweightMm: 0.7,
    sourceFormat: "builtin",
    logoBox: { xMm: 4, yMm: 4, widthMm: 38, heightMm: 36 },
    vectorLogoPaths: [],
    rects: [
      { xMm: 0, yMm: 0, widthMm: 260, heightMm: 44, strokeRgba: 0xff2a170f, lineweightMm: 0.7 },
      { xMm: 205, yMm: 0, widthMm: 55, heightMm: 44, fillRgba: 0xfff9f5f1, strokeRgba: 0xff2a170f, lineweightMm: 0.5 },
    ],
    lines: [
      { x0Mm: 46, y0Mm: 0, x1Mm: 46, y1Mm: 44, lineweightMm: 0.35 },
      { x0Mm: 145, y0Mm: 0, x1Mm: 145, y1Mm: 44, lineweightMm: 0.35 },
      { x0Mm: 205, y0Mm: 0, x1Mm: 205, y1Mm: 44, lineweightMm: 0.5 },
      { x0Mm: 46, y0Mm: 20, x1Mm: 205, y1Mm: 20, lineweightMm: 0.25 },
      { x0Mm: 145, y0Mm: 10, x1Mm: 205, y1Mm: 10, lineweightMm: 0.18 },
      { x0Mm: 205, y0Mm: 16, x1Mm: 260, y1Mm: 16, lineweightMm: 0.25 },
    ],
    fields: [
      { key: "company", label: "FIRM", templateText: "{{company}}", xMm: 6, yMm: 6, fontSizeMm: 2.6, bold: true },
      { key: "project", label: "FACILITY / SITE", templateText: "{{project.name}}", xMm: 50, yMm: 26, fontSizeMm: 4.8, bold: true },
      { key: "sheet", label: "SHEET NAME", templateText: "{{sheet.name}}", xMm: 50, yMm: 6.5, fontSizeMm: 3.4 },
      { key: "author", label: "AUTHOR", templateText: "{{author}}", xMm: 148, yMm: 27, fontSizeMm: 2.8 },
      { key: "date", label: "ISSUE DATE", templateText: "{{date}}", xMm: 148, yMm: 12.2, fontSizeMm: 2.5 },
      { key: "scale", label: "SCALE", templateText: "{{scale}}", xMm: 148, yMm: 2.8, fontSizeMm: 2.8, bold: true },
      { key: "sheet_number", label: "SHEET NO.", templateText: "{{sheet.number}}", xMm: 209, yMm: 24, fontSizeMm: 6.5, bold: true },
      { key: "revision", label: "REVISION", templateText: "REV {{revision}}", xMm: 209, yMm: 4.5, fontSizeMm: 3.2, bold: true },
    ],
  };
}

export function createMinimalDetailTitleBlock(): TitleBlockTemplate {
  return {
    id: "minimal-detail",
    name: "Minimal Detail Block (140×34)",
    borderZoneGrid: false,
    zoneColumns: 6,
    zoneRows: 4,
    widthMm: 140,
    heightMm: 34,
    marginLeftMm: 12,
    marginRightMm: 10,
    marginTopMm: 10,
    marginBottomMm: 10,
    showCenterMarks: false,
    showCropMarks: true,
    outerBorderLineweightMm: 0.5,
    sourceFormat: "builtin",
    vectorLogoPaths: [],
    rects: [
      { xMm: 0, yMm: 0, widthMm: 140, heightMm: 34, strokeRgba: 0xff2a170f, lineweightMm: 0.5 },
    ],
    lines: [
      { x0Mm: 0, y0Mm: 17, x1Mm: 140, y1Mm: 17, lineweightMm: 0.25 },
      { x0Mm: 95, y0Mm: 0, x1Mm: 95, y1Mm: 34, lineweightMm: 0.25 },
    ],
    fields: [
      { key: "project", label: "PROJECT", templateText: "{{project.name}}", xMm: 4, yMm: 21.5, fontSizeMm: 4.0, bold: true },
      { key: "sheet", label: "VIEW / SHEET", templateText: "{{sheet.name}}", xMm: 4, yMm: 5, fontSizeMm: 3.2 },
      { key: "sheet_number", label: "NO.", templateText: "{{sheet.number}} ({{revision}})", xMm: 98, yMm: 21.5, fontSizeMm: 3.4, bold: true },
      { key: "meta", label: "SCALE / DATE", templateText: "{{scale}} · {{date}}", xMm: 98, yMm: 5, fontSizeMm: 2.6 },
    ],
  };
}

export function createInventorIsoTitleBlock(): TitleBlockTemplate {
  return {
    id: "inventor-a1-12x8",
    name: "Inventor A1 — 12×8 Zones (200×64)",
    borderZoneGrid: true,
    zoneColumns: 12,
    zoneRows: 8,
    reverseZoneColumns: true,
    bottomToTopZoneRows: true,
    widthMm: 200,
    heightMm: 64,
    marginLeftMm: 18,
    marginRightMm: 10,
    marginTopMm: 10,
    marginBottomMm: 10,
    showCenterMarks: true,
    showCropMarks: true,
    outerBorderLineweightMm: 0.7,
    sourceFormat: "builtin",
    logoBox: { xMm: 2, yMm: 42, widthMm: 36, heightMm: 18 },
    vectorLogoPaths: [],
    rects: [
      { xMm: 0, yMm: 0, widthMm: 200, heightMm: 64, strokeRgba: 0xff2a170f, lineweightMm: 0.5 },
    ],
    lines: [
      // Left sign-off stack (DRAWN / CHECKED / QA / MFG / APPROVED)
      { x0Mm: 68, y0Mm: 0, x1Mm: 68, y1Mm: 64, lineweightMm: 0.35 },
      { x0Mm: 46, y0Mm: 0, x1Mm: 46, y1Mm: 64, lineweightMm: 0.18 },
      { x0Mm: 0, y0Mm: 51.2, x1Mm: 68, y1Mm: 51.2, lineweightMm: 0.18 },
      { x0Mm: 0, y0Mm: 38.4, x1Mm: 68, y1Mm: 38.4, lineweightMm: 0.18 },
      { x0Mm: 0, y0Mm: 25.6, x1Mm: 68, y1Mm: 25.6, lineweightMm: 0.18 },
      { x0Mm: 0, y0Mm: 12.8, x1Mm: 68, y1Mm: 12.8, lineweightMm: 0.18 },
      // Right title / metadata grid
      { x0Mm: 68, y0Mm: 42, x1Mm: 200, y1Mm: 42, lineweightMm: 0.35 },
      { x0Mm: 68, y0Mm: 20, x1Mm: 200, y1Mm: 20, lineweightMm: 0.35 },
      { x0Mm: 68, y0Mm: 8, x1Mm: 200, y1Mm: 8, lineweightMm: 0.18 },
      { x0Mm: 100, y0Mm: 8, x1Mm: 100, y1Mm: 20, lineweightMm: 0.18 },
      { x0Mm: 174, y0Mm: 8, x1Mm: 174, y1Mm: 20, lineweightMm: 0.18 },
      { x0Mm: 124, y0Mm: 0, x1Mm: 124, y1Mm: 8, lineweightMm: 0.18 },
    ],
    fields: [
      { key: "drawn", label: "DRAWN", templateText: "{{author}}", xMm: 2.5, yMm: 53.5, fontSizeMm: 2.6 },
      { key: "drawn_date", templateText: "{{date}}", xMm: 48, yMm: 53.5, fontSizeMm: 2.4 },
      { key: "checked", label: "CHECKED", templateText: "{{checkedBy}}", xMm: 2.5, yMm: 40.7, fontSizeMm: 2.5 },
      { key: "qa", label: "QA", templateText: "", xMm: 2.5, yMm: 27.9, fontSizeMm: 2.5 },
      { key: "mfg", label: "MFG", templateText: "", xMm: 2.5, yMm: 15.1, fontSizeMm: 2.5 },
      { key: "approved", label: "APPROVED", templateText: "{{approvedBy}}", xMm: 2.5, yMm: 2.5, fontSizeMm: 2.5 },
      { key: "project", label: "TITLE", templateText: "{{project.name}}", xMm: 71, yMm: 46, fontSizeMm: 4.5, bold: true },
      { key: "sheet_name", templateText: "{{sheet.name}}", xMm: 71, yMm: 27, fontSizeMm: 3.1 },
      { key: "size", label: "SIZE", templateText: "{{paper.size}}", xMm: 71, yMm: 10.5, fontSizeMm: 3.0, bold: true },
      { key: "drawing_no", label: "DWG NO", templateText: "{{drawing.number}}", xMm: 103, yMm: 10.5, fontSizeMm: 3.3, bold: true },
      { key: "revision", label: "REV", templateText: "{{revision}}", xMm: 178, yMm: 10.5, fontSizeMm: 3.3, bold: true },
      { key: "scale", label: "SCALE", templateText: "{{scale}}", xMm: 71, yMm: 2.2, fontSizeMm: 2.8, bold: true },
      { key: "sheet_of", label: "SHEET", templateText: "SHEET {{sheet.number}} OF {{sheet.total}}", xMm: 127, yMm: 2.2, fontSizeMm: 2.7, bold: true },
    ],
  };
}

export const BUILTIN_TITLE_BLOCK_PRESETS: TitleBlockTemplate[] = [
  createIso7200TitleBlock(),
  createAnsiY141TitleBlock(),
  createArchFacilityBannerTitleBlock(),
  createMinimalDetailTitleBlock(),
];

export type DrawingColumnSectionPresetId =
  | "equipment_ga"
  | "mechanical_detail"
  | "pid_process"
  | "structural_civil"
  | "none";

export interface DrawingColumnSectionPreset {
  id: DrawingColumnSectionPresetId;
  label: string;
  enabled: boolean;
  sections: TitleBlockColumnSection[];
}

export const DRAWING_COLUMN_SECTION_PRESETS: DrawingColumnSectionPreset[] = [
  {
    id: "equipment_ga",
    label: "Equipment / General Arrangement",
    enabled: true,
    sections: [
      { id: "sec-equip", title: "EQUIPMENT DESIGNATION", bodyText: "", heightWeight: 3.0, showHeader: true, headerHeightMm: 9, visible: true },
      { id: "sec-notes", title: "NOTES", bodyText: "", heightWeight: 1.0, showHeader: true, headerHeightMm: 9, visible: true },
      { id: "sec-hold", title: "HOLD NOTES", bodyText: "1.\n2.", heightWeight: 1.2, showHeader: true, headerHeightMm: 9, visible: true },
    ],
  },
  {
    id: "mechanical_detail",
    label: "Mechanical / Fabrication Detail",
    enabled: true,
    sections: [
      {
        id: "sec-gen-notes",
        title: "GENERAL NOTES",
        bodyText: "1. ALL DIMENSIONS IN MILLIMETRES UNLESS NOTED.\n2. REMOVE ALL BURRS & SHARP EDGES.",
        heightWeight: 2.2,
        showHeader: true,
        headerHeightMm: 9,
        visible: true,
      },
      { id: "sec-hold", title: "HOLD NOTES", bodyText: "1.", heightWeight: 1.0, showHeader: true, headerHeightMm: 9, visible: true },
    ],
  },
  {
    id: "pid_process",
    label: "P&ID / Process Flow",
    enabled: true,
    sections: [
      { id: "sec-legend", title: "LEGEND", bodyText: "", heightWeight: 1.8, showHeader: true, headerHeightMm: 9, visible: true },
      { id: "sec-equip-list", title: "EQUIPMENT LIST", bodyText: "", heightWeight: 1.8, showHeader: true, headerHeightMm: 9, visible: true },
      { id: "sec-notes", title: "NOTES", bodyText: "", heightWeight: 1.0, showHeader: true, headerHeightMm: 9, visible: true },
      { id: "sec-hold", title: "HOLD NOTES", bodyText: "1.", heightWeight: 1.0, showHeader: true, headerHeightMm: 9, visible: true },
    ],
  },
  {
    id: "structural_civil",
    label: "Structural / Civil",
    enabled: true,
    sections: [
      { id: "sec-criteria", title: "DESIGN CRITERIA", bodyText: "", heightWeight: 1.6, showHeader: true, headerHeightMm: 9, visible: true },
      { id: "sec-gen-notes", title: "GENERAL NOTES", bodyText: "", heightWeight: 2.0, showHeader: true, headerHeightMm: 9, visible: true },
      { id: "sec-hold", title: "HOLD NOTES", bodyText: "1.", heightWeight: 1.0, showHeader: true, headerHeightMm: 9, visible: true },
    ],
  },
  {
    id: "none",
    label: "No Right Column (Full Drawing Area)",
    enabled: false,
    sections: [],
  },
];

export function createIndustrialA1DrawingTemplate(): TitleBlockTemplate {
  const revRowYs = [13.4, 19.8, 26.2, 32.6, 39.0, 45.4];
  const revColsX = [198, 218, 354, 372, 390, 408, 426, 444, 462];

  const lines: TitleBlockLine[] = [
    // Block 1 — Reference Drawings Table (x = 0..186, y = 0..52)
    { x0Mm: 62, y0Mm: 0, x1Mm: 62, y1Mm: 52, lineweightMm: 0.25 },
    { x0Mm: 186, y0Mm: 0, x1Mm: 186, y1Mm: 52, lineweightMm: 0.45 },
    // Shared horizontal header + data-row dividers across Blocks 1 & 2 (x = 0..480)
    { x0Mm: 0, y0Mm: 7, x1Mm: 480, y1Mm: 7, lineweightMm: 0.35 },
    ...revRowYs.map((y) => ({ x0Mm: 0, y0Mm: y, x1Mm: 480, y1Mm: y, lineweightMm: 0.18 })),
    // Block 2 — Revision History Table (x = 186..480, y = 0..52)
    ...revColsX.map((x) => ({ x0Mm: x, y0Mm: 0, x1Mm: x, y1Mm: 52, lineweightMm: 0.22 })),
    { x0Mm: 480, y0Mm: 0, x1Mm: 480, y1Mm: 52, lineweightMm: 0.45 },
    // Block 3 — Logo Box 1 (x = 480..556, y = 0..52)
    { x0Mm: 556, y0Mm: 0, x1Mm: 556, y1Mm: 52, lineweightMm: 0.45 },
    // Block 4 — North Box (x = 556..602, y = 0..52)
    { x0Mm: 602, y0Mm: 0, x1Mm: 602, y1Mm: 52, lineweightMm: 0.45 },
    // Block 5 — Project Number & Disclaimer (x = 602..648, y = 0..52)
    { x0Mm: 602, y0Mm: 44, x1Mm: 648, y1Mm: 44, lineweightMm: 0.25 },
    { x0Mm: 602, y0Mm: 35, x1Mm: 648, y1Mm: 35, lineweightMm: 0.25 },
    // Block 6 — Right Title Block (x = 648..813, y = 0..72)
    { x0Mm: 648, y0Mm: 52, x1Mm: 813, y1Mm: 52, lineweightMm: 0.45 },
    { x0Mm: 648, y0Mm: 43, x1Mm: 813, y1Mm: 43, lineweightMm: 0.3 },
    { x0Mm: 648, y0Mm: 14, x1Mm: 813, y1Mm: 14, lineweightMm: 0.4 },
    { x0Mm: 730, y0Mm: 52, x1Mm: 730, y1Mm: 72, lineweightMm: 0.3 },
    { x0Mm: 664, y0Mm: 0, x1Mm: 664, y1Mm: 14, lineweightMm: 0.3 },
    { x0Mm: 686, y0Mm: 0, x1Mm: 686, y1Mm: 14, lineweightMm: 0.3 },
    { x0Mm: 795, y0Mm: 0, x1Mm: 795, y1Mm: 14, lineweightMm: 0.3 },
  ];

  const revSigCols: Array<{ key: string; xMm: number }> = [
    { key: "drn", xMm: 363 },
    { key: "chk", xMm: 381 },
    { key: "sup", xMm: 399 },
    { key: "des", xMm: 417 },
    { key: "dap", xMm: 435 },
    { key: "pap", xMm: 453 },
    { key: "fmg", xMm: 471 },
  ];

  const refTableFields: TitleBlockField[] = [];
  const revTableFields: TitleBlockField[] = [];
  const totalDataRows = revRowYs.length + 1; // 7 rows from y = 7.0 up to y = 52.0
  for (let row = 1; row <= totalDataRows; row++) {
    const rowBottom = row === 1 ? 7.0 : revRowYs[row - 2];
    const rowTop = row <= revRowYs.length ? revRowYs[row - 1] : 52.0;
    const rowH = Number((rowTop - rowBottom).toFixed(2));
    const textY = Number((rowBottom + 1.8).toFixed(2));

    refTableFields.push(
      {
        key: `ref_${row}_drg`,
        templateText: "",
        xMm: 3,
        yMm: textY,
        fontSizeMm: 2.2,
        align: "left",
        widthMm: 58,
        heightMm: rowH,
      },
      {
        key: `ref_${row}_title`,
        templateText: "",
        xMm: 65,
        yMm: textY,
        fontSizeMm: 2.2,
        align: "left",
        widthMm: 118,
        heightMm: rowH,
      }
    );

    revTableFields.push(
      {
        key: `rev_${row}`,
        templateText: row === 1 ? "{{revision}}" : "",
        xMm: 192,
        yMm: textY,
        fontSizeMm: 2.2,
        align: "center",
        widthMm: 12,
        heightMm: rowH,
      },
      {
        key: `rev_${row}_date`,
        templateText: row === 1 ? "{{date}}" : "",
        xMm: 208,
        yMm: textY,
        fontSizeMm: 2.0,
        align: "center",
        widthMm: 20,
        heightMm: rowH,
      },
      {
        key: `rev_${row}_desc`,
        templateText: row === 1 ? "ISSUED FOR 50% DESIGN REVIEW" : "",
        xMm: 220,
        yMm: textY,
        fontSizeMm: 2.2,
        align: "left",
        widthMm: 132,
        heightMm: rowH,
      },
      ...revSigCols.map(
        (col): TitleBlockField => ({
          key: `rev_${row}_${col.key}`,
          templateText: "",
          xMm: col.xMm,
          yMm: textY,
          fontSizeMm: 2.1,
          align: "center",
          widthMm: 18,
          heightMm: rowH,
        })
      )
    );
  }

  return {
    id: "industrial-a1-modular",
    name: "Industrial A1 — Modular Column Layout (12×8)",
    paperStandard: "ISO_A1",
    projectionStandard: "third_angle",
    displayUnits: "mm",
    borderZoneGrid: true,
    zoneGridOuterFrame: true,
    zoneColumns: 12,
    zoneRows: 8,
    reverseZoneColumns: false,
    bottomToTopZoneRows: false,
    anchorMode: "full_width",
    omitOuterRect: true,
    widthMm: 813,
    heightMm: 72,
    viewportBottomReserveMm: 52,
    marginLeftMm: 14,
    marginRightMm: 14,
    marginTopMm: 12,
    marginBottomMm: 12,
    showCenterMarks: false,
    showCropMarks: false,
    outerBorderLineweightMm: 0.7,
    sourceFormat: "builtin",
    logoBox: { xMm: 484, yMm: 5, widthMm: 68, heightMm: 42 },
    secondaryLogoBox: { xMm: 734, yMm: 54, widthMm: 75, heightMm: 16 },
    vectorLogoPaths: [],
    rightColumn: {
      enabled: true,
      widthMm: 165,
      bottomOffsetMm: 72,
      sections: DRAWING_COLUMN_SECTION_PRESETS[0].sections.map((s) => ({ ...s })),
    },
    rects: [
      { xMm: 0, yMm: 0, widthMm: 648, heightMm: 52, fillRgba: 0xffffffff, strokeRgba: 0xff2a170f, lineweightMm: 0.5 },
      { xMm: 648, yMm: 0, widthMm: 165, heightMm: 72, fillRgba: 0xffffffff, strokeRgba: 0xff2a170f, lineweightMm: 0.5 },
    ],
    lines,
    fields: [
      // Reference Drawings Headers
      { key: "ref_drg_hdr", templateText: "REF. DRG No.", xMm: 31, yMm: 2.2, fontSizeMm: 2.3, align: "center", bold: true },
      { key: "ref_title_hdr", templateText: "TITLE", xMm: 124, yMm: 2.2, fontSizeMm: 2.3, align: "center", bold: true },
      // Reference Drawings Data Rows (Rows 1–7, bottom to top)
      ...refTableFields,
      // Revision Table Headers
      { key: "rev_hdr", templateText: "REV", xMm: 192, yMm: 2.2, fontSizeMm: 2.2, align: "center", bold: true },
      { key: "date_hdr", templateText: "DATE", xMm: 208, yMm: 2.2, fontSizeMm: 2.2, align: "center", bold: true },
      { key: "desc_hdr", templateText: "DESCRIPTION", xMm: 286, yMm: 2.2, fontSizeMm: 2.2, align: "center", bold: true },
      { key: "drn_hdr", templateText: "DRN", xMm: 363, yMm: 2.2, fontSizeMm: 2.2, align: "center", bold: true },
      { key: "chk_hdr", templateText: "CHK", xMm: 381, yMm: 2.2, fontSizeMm: 2.2, align: "center", bold: true },
      { key: "sup_hdr", templateText: "SUP", xMm: 399, yMm: 2.2, fontSizeMm: 2.2, align: "center", bold: true },
      { key: "des_hdr", templateText: "DES", xMm: 417, yMm: 2.2, fontSizeMm: 2.2, align: "center", bold: true },
      { key: "dap_hdr", templateText: "DAP", xMm: 435, yMm: 2.2, fontSizeMm: 2.2, align: "center", bold: true },
      { key: "pap_hdr", templateText: "PAP", xMm: 453, yMm: 2.2, fontSizeMm: 2.2, align: "center", bold: true },
      { key: "fmg_hdr", templateText: "FMG", xMm: 471, yMm: 2.2, fontSizeMm: 2.2, align: "center", bold: true },
      // Revision & Signature Data Rows (Rows 1–7, bottom to top)
      ...revTableFields,
      // Logo Slot 1 Placeholder
      { key: "logo_1_placeholder", templateText: "LOGO HERE", xMm: 518, yMm: 24, fontSizeMm: 4.0, align: "center", bold: true },
      // North Box
      { key: "north_label", templateText: "NORTH", xMm: 579, yMm: 2.5, fontSizeMm: 3.0, align: "center" },
      // Project Number & Disclaimer
      { key: "proj_num_hdr", templateText: "PROJECT NUMBER", xMm: 625, yMm: 46.5, fontSizeMm: 2.3, align: "center", bold: true },
      { key: "project_number", templateText: "{{project.number}}", xMm: 625, yMm: 37.5, fontSizeMm: 2.8, align: "center", bold: true },
      {
        key: "disclaimer",
        templateText:
          "This drawing must not\nbe copied or reproduced\nin any form or used for\nany purpose other than\noriginally intended without\nwritten approval of\n{{company}}",
        xMm: 625,
        yMm: 30.2,
        fontSizeMm: 1.9,
        align: "center",
      },
      // Right Title Block
      { key: "vendor_drg_hdr", templateText: "VENDOR DRG No", xMm: 651, yMm: 67.2, fontSizeMm: 2.2, align: "left" },
      { key: "vendor_drg_no", templateText: "", xMm: 651, yMm: 57.5, fontSizeMm: 2.8, align: "left", widthMm: 76, heightMm: 10 },
      { key: "logo_2_placeholder", templateText: "LOGO HERE", xMm: 771.5, yMm: 60.0, fontSizeMm: 3.4, align: "center", bold: true },
      { key: "site_banner", templateText: "{{project.name}}", xMm: 730.5, yMm: 45.8, fontSizeMm: 3.1, align: "center", bold: true },
      {
        key: "drawing_title",
        templateText:
          "{{sheet.name}}\nEQUIPMENT GENERAL ARRANGEMENT\nPLAN & ELEVATION\nSHEET {{sheet.number}} OF {{sheet.total}}",
        xMm: 730.5,
        yMm: 35.8,
        fontSizeMm: 3.1,
        align: "center",
        bold: true,
      },
      { key: "paper_size", templateText: "{{paper.short}}", xMm: 656, yMm: 4.5, fontSizeMm: 5.0, align: "center", bold: true },
      { key: "scale_hdr", templateText: "SCALE", xMm: 675, yMm: 10.2, fontSizeMm: 2.0, align: "center" },
      { key: "scale", templateText: "{{scale}}", xMm: 675, yMm: 3.4, fontSizeMm: 2.8, align: "center", bold: true },
      { key: "drawing_no_hdr", templateText: "DRG No", xMm: 689, yMm: 10.2, fontSizeMm: 2.0, align: "left" },
      { key: "drawing_no", templateText: "{{drawing.number}}", xMm: 690, yMm: 3.2, fontSizeMm: 3.6, align: "left", bold: true },
      { key: "revision_hdr", templateText: "REV", xMm: 804, yMm: 10.2, fontSizeMm: 2.0, align: "center" },
      { key: "revision", templateText: "{{revision}}", xMm: 804, yMm: 3.2, fontSizeMm: 3.6, align: "center", bold: true },
    ],
  };
}

export const ALL_BUILTIN_TITLE_BLOCK_PRESETS: TitleBlockTemplate[] = [
  ...BUILTIN_TITLE_BLOCK_PRESETS,
  createIndustrialA1DrawingTemplate(),
  createInventorIsoTitleBlock(),
];

export function createGridTitleBlockTemplate(opts: {
  name: string;
  widthMm: number;
  heightMm: number;
  cols: number;
  rows: number;
}): TitleBlockTemplate {
  const w = Math.max(60, opts.widthMm);
  const h = Math.max(20, opts.heightMm);
  const cols = Math.max(1, Math.min(8, Math.round(opts.cols)));
  const rows = Math.max(1, Math.min(8, Math.round(opts.rows)));
  const lines: TitleBlockLine[] = [];
  const fields: TitleBlockField[] = [];
  const colW = w / cols;
  const rowH = h / rows;

  for (let c = 1; c < cols; c++) {
    lines.push({ x0Mm: c * colW, y0Mm: 0, x1Mm: c * colW, y1Mm: h, lineweightMm: 0.25 });
  }
  for (let r = 1; r < rows; r++) {
    lines.push({ x0Mm: 0, y0Mm: r * rowH, x1Mm: w, y1Mm: r * rowH, lineweightMm: 0.25 });
  }

  const defaults = [
    { label: "PROJECT", text: "{{project.name}}" },
    { label: "SHEET NO.", text: "{{sheet.number}}" },
    { label: "SHEET TITLE", text: "{{sheet.name}}" },
    { label: "SCALE", text: "{{scale}}" },
    { label: "DATE", text: "{{date}}" },
    { label: "AUTHOR", text: "{{author}}" },
    { label: "REVISION", text: "{{revision}}" },
    { label: "COMPANY", text: "{{company}}" },
  ];

  let idx = 0;
  for (let r = rows - 1; r >= 0; r--) {
    for (let c = 0; c < cols; c++) {
      const def = defaults[idx % defaults.length];
      fields.push({
        key: `cell_${r}_${c}`,
        label: def.label,
        templateText: def.text,
        xMm: Number((c * colW + 2.5).toFixed(2)),
        yMm: Number((r * rowH + rowH * 0.24).toFixed(2)),
        fontSizeMm: Number(Math.max(2.2, Math.min(4.2, rowH * 0.28)).toFixed(2)),
        bold: r === rows - 1 && c === 0,
      });
      idx++;
    }
  }

  return {
    id: `custom-${Date.now().toString(36)}`,
    name: opts.name.trim() || `Custom Grid (${Math.round(w)}×${Math.round(h)})`,
    borderZoneGrid: true,
    zoneColumns: 8,
    zoneRows: 6,
    widthMm: w,
    heightMm: h,
    marginLeftMm: 20,
    marginRightMm: 10,
    marginTopMm: 10,
    marginBottomMm: 10,
    showCenterMarks: true,
    showCropMarks: true,
    outerBorderLineweightMm: 0.7,
    sourceFormat: "custom",
    vectorLogoPaths: [],
    rects: [{ xMm: 0, yMm: 0, widthMm: w, heightMm: h, strokeRgba: 0xff2a170f, lineweightMm: 0.5 }],
    lines,
    fields,
  };
}

function cleanMtextString(raw: string): string {
  const tokens: string[] = [];
  let out = raw.replace(/\{\{[^{}]+\}\}/g, (match) => {
    const idx = tokens.push(match) - 1;
    return `\x00TOK${idx}\x00`;
  });
  out = out.replace(/\\P/g, " ").replace(/\\~/g, " ");
  out = out.replace(/\\[A-Za-z][^;]*;/g, "");
  out = out.replace(/[{}]/g, "");
  out = out.replace(/%%[cC]/g, "Ø").replace(/%%[dD]/g, "°").replace(/%%[pP]/g, "±");
  out = out.replace(/\x00TOK(\d+)\x00/g, (_, idx) => tokens[Number(idx)] ?? "");
  return out.trim();
}

export function importTitleBlockFromDxf(dxfText: string, name?: string): TitleBlockTemplate {
  const rawLines = dxfText.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const pairs: Array<[number, string]> = [];
  for (let i = 0; i + 1 < rawLines.length; i += 2) {
    const code = Number(rawLines[i].trim());
    if (!Number.isFinite(code)) continue;
    pairs.push([code, rawLines[i + 1].trim()]);
  }

  let unitScale = 1.0; // Default mm ($INSUNITS = 4)
  for (let i = 0; i < pairs.length - 1; i++) {
    if (pairs[i][0] === 9 && pairs[i][1] === "$INSUNITS") {
      for (let j = i + 1; j < Math.min(i + 5, pairs.length); j++) {
        if (pairs[j][0] === 70) {
          const u = Number(pairs[j][1]);
          if (u === 1) unitScale = 25.4;
          else if (u === 2) unitScale = 304.8;
          else if (u === 5) unitScale = 10.0;
          else if (u === 6) unitScale = 1000.0;
          break;
        }
      }
      break;
    }
  }

  interface RawLine { x0: number; y0: number; x1: number; y1: number; lw?: number }
  interface RawText { x: number; y: number; text: string; h: number }

  const lines: RawLine[] = [];
  const texts: RawText[] = [];

  let i = 0;
  let inEntities = false;
  while (i < pairs.length) {
    const [code, val] = pairs[i];
    if (code === 2 && val === "ENTITIES") {
      inEntities = true;
      i++;
      continue;
    }
    if (inEntities && code === 0 && val === "ENDSEC") {
      break;
    }
    if (!inEntities || code !== 0) {
      i++;
      continue;
    }

    const entType = val;
    i++;
    if (entType === "LINE") {
      let x0 = 0, y0 = 0, x1 = 0, y1 = 0;
      let lw: number | undefined;
      while (i < pairs.length && pairs[i][0] !== 0) {
        const [c, v] = pairs[i];
        if (c === 10) x0 = Number(v) * unitScale;
        else if (c === 20) y0 = Number(v) * unitScale;
        else if (c === 11) x1 = Number(v) * unitScale;
        else if (c === 21) y1 = Number(v) * unitScale;
        else if (c === 370) {
          const n = Number(v);
          if (n > 0) lw = n / 100;
        }
        i++;
      }
      if (Math.hypot(x1 - x0, y1 - y0) > 1e-4) lines.push({ x0, y0, x1, y1, lw });
      continue;
    }

    if (entType === "LWPOLYLINE") {
      const pts: Array<[number, number]> = [];
      let closed = false;
      let curX: number | null = null;
      while (i < pairs.length && pairs[i][0] !== 0) {
        const [c, v] = pairs[i];
        if (c === 70) closed = (Number(v) & 1) !== 0;
        else if (c === 10) curX = Number(v) * unitScale;
        else if (c === 20 && curX !== null) {
          pts.push([curX, Number(v) * unitScale]);
          curX = null;
        }
        i++;
      }
      for (let k = 0; k + 1 < pts.length; k++) {
        lines.push({ x0: pts[k][0], y0: pts[k][1], x1: pts[k + 1][0], y1: pts[k + 1][1] });
      }
      if (closed && pts.length >= 3) {
        lines.push({
          x0: pts[pts.length - 1][0],
          y0: pts[pts.length - 1][1],
          x1: pts[0][0],
          y1: pts[0][1],
        });
      }
      continue;
    }

    if (entType === "POLYLINE") {
      let closed = false;
      while (i < pairs.length && pairs[i][0] !== 0) {
        if (pairs[i][0] === 70) closed = (Number(pairs[i][1]) & 1) !== 0;
        i++;
      }
      const pts: Array<[number, number]> = [];
      while (i < pairs.length) {
        if (pairs[i][0] === 0 && pairs[i][1] === "SEQEND") {
          i++;
          break;
        }
        if (pairs[i][0] === 0 && pairs[i][1] === "VERTEX") {
          i++;
          let vx = 0, vy = 0;
          while (i < pairs.length && pairs[i][0] !== 0) {
            if (pairs[i][0] === 10) vx = Number(pairs[i][1]) * unitScale;
            else if (pairs[i][0] === 20) vy = Number(pairs[i][1]) * unitScale;
            i++;
          }
          pts.push([vx, vy]);
        } else {
          i++;
        }
      }
      for (let k = 0; k + 1 < pts.length; k++) {
        lines.push({ x0: pts[k][0], y0: pts[k][1], x1: pts[k + 1][0], y1: pts[k + 1][1] });
      }
      if (closed && pts.length >= 3) {
        lines.push({
          x0: pts[pts.length - 1][0],
          y0: pts[pts.length - 1][1],
          x1: pts[0][0],
          y1: pts[0][1],
        });
      }
      continue;
    }

    if (entType === "TEXT" || entType === "MTEXT" || entType === "ATTRIB") {
      let x = 0, y = 0, h = 3.2;
      let str = "";
      while (i < pairs.length && pairs[i][0] !== 0) {
        const [c, v] = pairs[i];
        if (c === 10) x = Number(v) * unitScale;
        else if (c === 20) y = Number(v) * unitScale;
        else if (c === 40) h = Math.max(1.5, Number(v) * unitScale);
        else if (c === 1 || c === 3) str += v;
        i++;
      }
      const cleaned = cleanMtextString(str);
      if (cleaned.length > 0) texts.push({ x, y, text: cleaned, h });
      continue;
    }

    while (i < pairs.length && pairs[i][0] !== 0) i++;
  }

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const l of lines) {
    minX = Math.min(minX, l.x0, l.x1);
    minY = Math.min(minY, l.y0, l.y1);
    maxX = Math.max(maxX, l.x0, l.x1);
    maxY = Math.max(maxY, l.y0, l.y1);
  }
  for (const t of texts) {
    minX = Math.min(minX, t.x);
    minY = Math.min(minY, t.y);
    maxX = Math.max(maxX, t.x + t.h * Math.max(2, t.text.length * 0.5));
    maxY = Math.max(maxY, t.y + t.h);
  }
  if (!Number.isFinite(minX)) {
    minX = 0; minY = 0; maxX = 180; maxY = 50;
  }

  const widthMm = Number(Math.max(40, maxX - minX).toFixed(2));
  const heightMm = Number(Math.max(15, maxY - minY).toFixed(2));

  const outLines: TitleBlockLine[] = lines.map((l) => ({
    x0Mm: Number((l.x0 - minX).toFixed(3)),
    y0Mm: Number((l.y0 - minY).toFixed(3)),
    x1Mm: Number((l.x1 - minX).toFixed(3)),
    y1Mm: Number((l.y1 - minY).toFixed(3)),
    lineweightMm: l.lw ?? 0.25,
  }));

  const fields: TitleBlockField[] = texts.map((t, idx) => ({
    key: `dxf_field_${idx + 1}`,
    templateText: t.text,
    xMm: Number((t.x - minX).toFixed(3)),
    yMm: Number((t.y - minY).toFixed(3)),
    fontSizeMm: Number(Math.max(1.8, Math.min(12, t.h)).toFixed(2)),
  }));

  if (fields.length === 0) {
    fields.push(
      { key: "project", label: "PROJECT", templateText: "{{project.name}}", xMm: 4, yMm: heightMm * 0.55, fontSizeMm: 4.0, bold: true },
      { key: "sheet", label: "SHEET", templateText: "{{sheet.number}} · {{scale}} · {{date}}", xMm: 4, yMm: heightMm * 0.2, fontSizeMm: 2.8 }
    );
  }

  return {
    id: `dxf-${Date.now().toString(36)}`,
    name: name?.trim() || "Imported DXF Title Block",
    borderZoneGrid: true,
    zoneColumns: 8,
    zoneRows: 6,
    widthMm,
    heightMm,
    marginLeftMm: 20,
    marginRightMm: 10,
    marginTopMm: 10,
    marginBottomMm: 10,
    showCenterMarks: true,
    showCropMarks: true,
    outerBorderLineweightMm: 0.7,
    sourceFormat: "dxf",
    vectorLogoPaths: [],
    rects: [{ xMm: 0, yMm: 0, widthMm, heightMm, strokeRgba: 0xff2a170f, lineweightMm: 0.5 }],
    lines: outLines,
    fields,
  };
}

function parseSvgAttributes(attrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1]] = m[2] ?? m[3] ?? "";
  }
  return attrs;
}

function parseSvgLengthMm(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*([a-z%]*)\s*$/i.exec(raw);
  if (!m) return fallback;
  const val = Number(m[1]);
  const unit = m[2].toLowerCase();
  if (!Number.isFinite(val)) return fallback;
  if (unit === "mm") return val;
  if (unit === "cm") return val * 10;
  if (unit === "in") return val * 25.4;
  if (unit === "pt") return val * (25.4 / 72);
  if (unit === "px" || unit === "") return val;
  return val;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function parseSvgViewBox(svgAttrs: Record<string, string>): [number, number, number, number] {
  if (svgAttrs.viewBox) {
    const nums = svgAttrs.viewBox
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter(Number.isFinite);
    if (nums.length >= 4 && nums[2] > 0 && nums[3] > 0) {
      return [nums[0], nums[1], nums[2], nums[3]];
    }
  }
  const w = parseSvgLengthMm(svgAttrs.width, 180);
  const h = parseSvgLengthMm(svgAttrs.height, 52);
  return [0, 0, Math.max(1, w), Math.max(1, h)];
}

export function extractSvgLogoPaths(svgText: string): {
  paths: string[];
  viewBox: [number, number, number, number];
} {
  const svgOpen = /<svg\b([^>]*)>/i.exec(svgText);
  const svgAttrs = svgOpen ? parseSvgAttributes(svgOpen[1]) : {};
  const viewBox = parseSvgViewBox(svgAttrs);
  const paths: string[] = [];

  const pathRe = /<path\b([^>]*)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = pathRe.exec(svgText)) !== null) {
    const attrs = parseSvgAttributes(m[1]);
    if (attrs.d && attrs.d.trim().length > 0) {
      paths.push(attrs.d.trim());
    }
  }
  const polyRe = /<(polyline|polygon)\b([^>]*)\/?>/gi;
  while ((m = polyRe.exec(svgText)) !== null) {
    const tag = m[1].toLowerCase();
    const attrs = parseSvgAttributes(m[2]);
    const nums = (attrs.points ?? "")
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter(Number.isFinite);
    if (nums.length >= 4) {
      let d = `M ${nums[0]} ${nums[1]}`;
      for (let k = 2; k + 1 < nums.length; k += 2) {
        d += ` L ${nums[k]} ${nums[k + 1]}`;
      }
      if (tag === "polygon") d += " Z";
      paths.push(d);
    }
  }
  return { paths, viewBox };
}

export function importTitleBlockFromSvg(svgText: string, name?: string): TitleBlockTemplate {
  const svgOpen = /<svg\b([^>]*)>/i.exec(svgText);
  const svgAttrs = svgOpen ? parseSvgAttributes(svgOpen[1]) : {};
  const [vbX, vbY, vbW, vbH] = parseSvgViewBox(svgAttrs);

  const hasMmWidth = svgAttrs.width && /mm|cm|in/i.test(svgAttrs.width);
  const targetW = hasMmWidth ? parseSvgLengthMm(svgAttrs.width, vbW) : vbW;
  const targetH = hasMmWidth ? parseSvgLengthMm(svgAttrs.height, vbH) : vbH;
  const sx = targetW / Math.max(1e-6, vbW);
  const sy = targetH / Math.max(1e-6, vbH);
  const mapX = (x: number) => Number(((x - vbX) * sx).toFixed(3));
  const mapY = (y: number) => Number((targetH - (y - vbY) * sy).toFixed(3));

  const lines: TitleBlockLine[] = [];
  const rects: TitleBlockRect[] = [];
  const fields: TitleBlockField[] = [];
  const logoPaths: string[] = [];

  let m: RegExpExecArray | null;
  const lineRe = /<line\b([^>]*)\/?>/gi;
  while ((m = lineRe.exec(svgText)) !== null) {
    const a = parseSvgAttributes(m[1]);
    lines.push({
      x0Mm: mapX(Number(a.x1) || 0),
      y0Mm: mapY(Number(a.y1) || 0),
      x1Mm: mapX(Number(a.x2) || 0),
      y1Mm: mapY(Number(a.y2) || 0),
      lineweightMm: Math.max(0.13, Number(a["stroke-width"]) || 0.25),
    });
  }

  const rectRe = /<rect\b([^>]*)\/?>/gi;
  while ((m = rectRe.exec(svgText)) !== null) {
    const a = parseSvgAttributes(m[1]);
    const rw = (Number(a.width) || 0) * sx;
    const rh = (Number(a.height) || 0) * sy;
    if (rw > 0.1 && rh > 0.1) {
      const rx = mapX(Number(a.x) || 0);
      const ryTop = mapY(Number(a.y) || 0);
      rects.push({
        xMm: rx,
        yMm: Number((ryTop - rh).toFixed(3)),
        widthMm: Number(rw.toFixed(3)),
        heightMm: Number(rh.toFixed(3)),
        lineweightMm: Math.max(0.13, Number(a["stroke-width"]) || 0.35),
      });
    }
  }

  const polyRe = /<(polyline|polygon)\b([^>]*)\/?>/gi;
  while ((m = polyRe.exec(svgText)) !== null) {
    const isClosed = m[1].toLowerCase() === "polygon";
    const a = parseSvgAttributes(m[2]);
    const nums = (a.points ?? "")
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter(Number.isFinite);
    const pts: Array<[number, number]> = [];
    for (let k = 0; k + 1 < nums.length; k += 2) {
      pts.push([mapX(nums[k]), mapY(nums[k + 1])]);
    }
    for (let k = 0; k + 1 < pts.length; k++) {
      lines.push({ x0Mm: pts[k][0], y0Mm: pts[k][1], x1Mm: pts[k + 1][0], y1Mm: pts[k + 1][1], lineweightMm: 0.25 });
    }
    if (isClosed && pts.length >= 3) {
      lines.push({ x0Mm: pts[pts.length - 1][0], y0Mm: pts[pts.length - 1][1], x1Mm: pts[0][0], y1Mm: pts[0][1], lineweightMm: 0.25 });
    }
  }

  const pathRe = /<path\b([^>]*)\/?>/gi;
  while ((m = pathRe.exec(svgText)) !== null) {
    const a = parseSvgAttributes(m[1]);
    const d = a.d?.trim() ?? "";
    if (!d) continue;
    const hasCurves = /[cCqQaAsStT]/.test(d);
    const fillNone = (a.fill ?? "").trim().toLowerCase() === "none";
    const isClosed = /[zZ]\s*$/.test(d);
    if (!hasCurves && (fillNone || !isClosed)) {
      const lw = Math.max(0.13, Number(a["stroke-width"]) || 0.25);
      const polys = svgPathToPolylines(
        d,
        { x: 0, y: 0, width: targetW, height: targetH },
        [vbX, vbY, vbW, vbH]
      );
      for (const poly of polys) {
        for (let k = 0; k + 1 < poly.length; k++) {
          lines.push({
            x0Mm: Number(poly[k][0].toFixed(3)),
            y0Mm: Number(poly[k][1].toFixed(3)),
            x1Mm: Number(poly[k + 1][0].toFixed(3)),
            y1Mm: Number(poly[k + 1][1].toFixed(3)),
            lineweightMm: lw,
          });
        }
      }
    } else {
      logoPaths.push(d);
    }
  }

  const textRe = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
  let tIdx = 0;
  while ((m = textRe.exec(svgText)) !== null) {
    const a = parseSvgAttributes(m[1]);
    const inner = decodeXmlEntities(m[2].replace(/<[^>]+>/g, "")).trim();
    if (!inner) continue;
    const rawFs = parseSvgLengthMm(a["font-size"], 3.5);
    const fs = Number(Math.max(1.8, Math.min(14, rawFs * sy)).toFixed(2));
    const anchor = a["text-anchor"];
    const align: "left" | "center" | "right" =
      anchor === "middle" ? "center" : anchor === "end" ? "right" : "left";
    fields.push({
      key: `svg_field_${++tIdx}`,
      templateText: inner,
      xMm: mapX(Number(a.x) || 0),
      yMm: mapY(Number(a.y) || 0),
      fontSizeMm: fs,
      align,
      bold: a["font-weight"] === "bold" || Number(a["font-weight"]) >= 600,
    });
  }

  if (rects.length === 0 && lines.length === 0) {
    rects.push({ xMm: 0, yMm: 0, widthMm: targetW, heightMm: targetH, lineweightMm: 0.5 });
  }
  if (fields.length === 0) {
    fields.push(
      { key: "project", label: "PROJECT", templateText: "{{project.name}}", xMm: 4, yMm: targetH * 0.55, fontSizeMm: 4.0, bold: true },
      { key: "sheet", label: "SHEET", templateText: "{{sheet.number}} · {{scale}} · {{date}}", xMm: 4, yMm: targetH * 0.2, fontSizeMm: 2.8 }
    );
  }

  return {
    id: `svg-${Date.now().toString(36)}`,
    name: name?.trim() || "Imported SVG Title Block",
    borderZoneGrid: true,
    zoneColumns: 8,
    zoneRows: 6,
    widthMm: Number(targetW.toFixed(2)),
    heightMm: Number(targetH.toFixed(2)),
    marginLeftMm: 20,
    marginRightMm: 10,
    marginTopMm: 10,
    marginBottomMm: 10,
    showCenterMarks: true,
    showCropMarks: true,
    outerBorderLineweightMm: 0.7,
    sourceFormat: "svg",
    vectorLogoPaths: logoPaths,
    logoBox: logoPaths.length > 0 ? { xMm: 0, yMm: 0, widthMm: targetW, heightMm: targetH } : undefined,
    logoViewBox: logoPaths.length > 0 ? [vbX, vbY, vbW, vbH] : undefined,
    rects,
    lines,
    fields,
  };
}

export interface StyledSvgPolyline {
  points: Array<[number, number]>;
  closed: boolean;
}

export function svgPathToStyledPolylines(
  pathD: string,
  box: { x: number; y: number; width: number; height: number },
  viewBox: [number, number, number, number] = [0, 0, 100, 100]
): StyledSvgPolyline[] {
  const [vbX, vbY, vbW, vbH] = viewBox;
  const safeVbW = Math.max(1e-6, vbW);
  const safeVbH = Math.max(1e-6, vbH);
  // xMidYMid meet: preserve uniform aspect ratio centered inside box
  const scale = Math.min(box.width / safeVbW, box.height / safeVbH);
  const padX = (box.width - safeVbW * scale) * 0.5;
  const padY = (box.height - safeVbH * scale) * 0.5;
  const toPt = (x: number, y: number): [number, number] => [
    box.x + padX + (x - vbX) * scale,
    box.y + box.height - padY - (y - vbY) * scale,
  ];

  const tokens = pathD.match(/[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g);
  if (!tokens) return [];

  const polylines: StyledSvgPolyline[] = [];
  let cur: Array<[number, number]> = [];
  let cmd = "";
  let prevCmd = "";
  let idx = 0;
  let cx = 0;
  let cy = 0;
  let startX = 0;
  let startY = 0;
  let lastC2x = 0;
  let lastC2y = 0;
  let lastQx = 0;
  let lastQy = 0;

  const nextNum = (): number => Number(tokens[idx++] ?? 0);
  const isCmd = (tok: string | undefined) => !!tok && /^[a-zA-Z]$/.test(tok);

  while (idx < tokens.length) {
    if (isCmd(tokens[idx])) {
      cmd = tokens[idx++];
    }
    if (cmd === "M" || cmd === "m") {
      if (cur.length >= 2) polylines.push({ points: cur, closed: false });
      const x = nextNum() + (cmd === "m" ? cx : 0);
      const y = nextNum() + (cmd === "m" ? cy : 0);
      cx = x;
      cy = y;
      startX = x;
      startY = y;
      cur = [toPt(cx, cy)];
      prevCmd = cmd;
      cmd = cmd === "m" ? "l" : "L";
    } else if (cmd === "L" || cmd === "l") {
      cx = nextNum() + (cmd === "l" ? cx : 0);
      cy = nextNum() + (cmd === "l" ? cy : 0);
      cur.push(toPt(cx, cy));
      prevCmd = cmd;
    } else if (cmd === "H" || cmd === "h") {
      cx = nextNum() + (cmd === "h" ? cx : 0);
      cur.push(toPt(cx, cy));
      prevCmd = cmd;
    } else if (cmd === "V" || cmd === "v") {
      cy = nextNum() + (cmd === "v" ? cy : 0);
      cur.push(toPt(cx, cy));
      prevCmd = cmd;
    } else if (cmd === "Q" || cmd === "q" || cmd === "T" || cmd === "t") {
      const rel = cmd === "q" || cmd === "t";
      let qx: number;
      let qy: number;
      if (cmd === "T" || cmd === "t") {
        if (prevCmd === "Q" || prevCmd === "q" || prevCmd === "T" || prevCmd === "t") {
          qx = 2 * cx - lastQx;
          qy = 2 * cy - lastQy;
        } else {
          qx = cx;
          qy = cy;
        }
      } else {
        qx = nextNum() + (rel ? cx : 0);
        qy = nextNum() + (rel ? cy : 0);
      }
      const ex = nextNum() + (rel ? cx : 0);
      const ey = nextNum() + (rel ? cy : 0);
      const p0x = cx, p0y = cy;
      for (let s = 1; s <= 6; s++) {
        const t = s / 6;
        const inv = 1 - t;
        const x = inv * inv * p0x + 2 * inv * t * qx + t * t * ex;
        const y = inv * inv * p0y + 2 * inv * t * qy + t * t * ey;
        cur.push(toPt(x, y));
      }
      lastQx = qx;
      lastQy = qy;
      cx = ex;
      cy = ey;
      prevCmd = cmd;
    } else if (cmd === "C" || cmd === "c" || cmd === "S" || cmd === "s") {
      const rel = cmd === "c" || cmd === "s";
      let x1: number;
      let y1: number;
      if (cmd === "S" || cmd === "s") {
        if (prevCmd === "C" || prevCmd === "c" || prevCmd === "S" || prevCmd === "s") {
          x1 = 2 * cx - lastC2x;
          y1 = 2 * cy - lastC2y;
        } else {
          x1 = cx;
          y1 = cy;
        }
      } else {
        x1 = nextNum() + (rel ? cx : 0);
        y1 = nextNum() + (rel ? cy : 0);
      }
      const x2 = nextNum() + (rel ? cx : 0);
      const y2 = nextNum() + (rel ? cy : 0);
      const ex = nextNum() + (rel ? cx : 0);
      const ey = nextNum() + (rel ? cy : 0);
      const p0x = cx, p0y = cy;
      for (let s = 1; s <= 8; s++) {
        const t = s / 8;
        const inv = 1 - t;
        const x = inv ** 3 * p0x + 3 * inv ** 2 * t * x1 + 3 * inv * t ** 2 * x2 + t ** 3 * ex;
        const y = inv ** 3 * p0y + 3 * inv ** 2 * t * y1 + 3 * inv * t ** 2 * y2 + t ** 3 * ey;
        cur.push(toPt(x, y));
      }
      lastC2x = x2;
      lastC2y = y2;
      cx = ex;
      cy = ey;
      prevCmd = cmd;
    } else if (cmd === "A" || cmd === "a") {
      const rel = cmd === "a";
      let rx = Math.abs(nextNum());
      let ry = Math.abs(nextNum());
      const xRotDeg = nextNum();
      const largeArc = nextNum() !== 0;
      const sweepFlag = nextNum() !== 0;
      const ex = nextNum() + (rel ? cx : 0);
      const ey = nextNum() + (rel ? cy : 0);
      if (rx < 1e-6 || ry < 1e-6) {
        cur.push(toPt(ex, ey));
      } else {
        const phi = (xRotDeg * Math.PI) / 180;
        const cosP = Math.cos(phi), sinP = Math.sin(phi);
        const dx = (cx - ex) * 0.5, dy = (cy - ey) * 0.5;
        const x1p = cosP * dx + sinP * dy;
        const y1p = -sinP * dx + cosP * dy;
        const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
        if (lam > 1) {
          const sl = Math.sqrt(lam);
          rx *= sl;
          ry *= sl;
        }
        const rx2 = rx * rx, ry2 = ry * ry;
        const x1p2 = x1p * x1p, y1p2 = y1p * y1p;
        const sign = largeArc === sweepFlag ? -1 : 1;
        const num = Math.max(0, rx2 * ry2 - rx2 * y1p2 - ry2 * x1p2);
        const den = Math.max(1e-12, rx2 * y1p2 + ry2 * x1p2);
        const coef = sign * Math.sqrt(num / den);
        const cxp = coef * ((rx * y1p) / ry);
        const cyp = coef * (-(ry * x1p) / rx);
        const ccx = cosP * cxp - sinP * cyp + (cx + ex) * 0.5;
        const ccy = sinP * cxp + cosP * cyp + (cy + ey) * 0.5;
        const ang = (ux: number, uy: number, vx: number, vy: number) =>
          Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
        const t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
        let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
        if (!sweepFlag && dt > 0) dt -= 2 * Math.PI;
        else if (sweepFlag && dt < 0) dt += 2 * Math.PI;
        const steps = Math.max(6, Math.ceil((Math.abs(dt) / (Math.PI * 2)) * 24));
        for (let s = 1; s <= steps; s++) {
          const a = t1 + (dt * s) / steps;
          const px = rx * Math.cos(a), py = ry * Math.sin(a);
          cur.push(toPt(cosP * px - sinP * py + ccx, sinP * px + cosP * py + ccy));
        }
      }
      cx = ex;
      cy = ey;
      prevCmd = cmd;
    } else if (cmd === "Z" || cmd === "z") {
      if (cur.length >= 2) {
        polylines.push({ points: cur, closed: true });
      }
      cx = startX;
      cy = startY;
      cur = [];
      prevCmd = cmd;
      cmd = "";
    } else {
      idx++;
    }
  }
  if (cur.length >= 2) polylines.push({ points: cur, closed: false });
  return polylines;
}

export function svgPathToPolylines(
  pathD: string,
  box: { x: number; y: number; width: number; height: number },
  viewBox: [number, number, number, number] = [0, 0, 100, 100]
): Array<Array<[number, number]>> {
  return svgPathToStyledPolylines(pathD, box, viewBox).map((p) =>
    p.closed && p.points.length >= 2 ? [...p.points, p.points[0]] : p.points
  );
}

export function deriveTemplateFileName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${slug || "custom-title-block"}.edtb.json`;
}

export function serializeTitleBlockTemplate(
  template: TitleBlockTemplate,
  meta?: { author?: string }
): string {
  return JSON.stringify(
    {
      format: "drawtool-title-block",
      schemaVersion: 1,
      savedAtIso: new Date().toISOString(),
      ...(meta?.author ? { author: meta.author } : {}),
      template: cloneTemplate(template),
    },
    null,
    2
  );
}

export function downloadTemplateFile(
  template: TitleBlockTemplate,
  meta?: { author?: string }
): string {
  const fileName = deriveTemplateFileName(template.name);
  const json = serializeTitleBlockTemplate(template, meta);
  if (typeof document !== "undefined" && typeof URL !== "undefined") {
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  }
  return fileName;
}

export function parseTitleBlockTemplate(jsonText: string): TitleBlockTemplate {
  const parsed = JSON.parse(jsonText) as Record<string, unknown>;
  const raw =
    parsed && typeof parsed.template === "object" && parsed.template !== null
      ? (parsed.template as Partial<TitleBlockTemplate>)
      : (parsed as Partial<TitleBlockTemplate>);

  if (!raw || typeof raw !== "object" || !Array.isArray(raw.fields)) {
    throw new Error("Invalid title block template JSON: missing fields array");
  }

  return {
    id: typeof raw.id === "string" && raw.id.trim() ? raw.id : `edtb-${Date.now().toString(36)}`,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name : "Imported Title Block",
    borderZoneGrid: typeof raw.borderZoneGrid === "boolean" ? raw.borderZoneGrid : true,
    zoneColumns: typeof raw.zoneColumns === "number" ? raw.zoneColumns : 8,
    zoneRows: typeof raw.zoneRows === "number" ? raw.zoneRows : 6,
    reverseZoneColumns:
      typeof raw.reverseZoneColumns === "boolean" ? raw.reverseZoneColumns : undefined,
    bottomToTopZoneRows:
      typeof raw.bottomToTopZoneRows === "boolean" ? raw.bottomToTopZoneRows : undefined,
    zoneGridOuterFrame:
      typeof raw.zoneGridOuterFrame === "boolean" ? raw.zoneGridOuterFrame : undefined,
    anchorMode:
      raw.anchorMode === "full_width" || raw.anchorMode === "bottom_right"
        ? raw.anchorMode
        : undefined,
    omitOuterRect: typeof raw.omitOuterRect === "boolean" ? raw.omitOuterRect : undefined,
    viewportBottomReserveMm:
      typeof raw.viewportBottomReserveMm === "number" ? raw.viewportBottomReserveMm : undefined,
    defaultFontFamily:
      typeof raw.defaultFontFamily === "string" ? raw.defaultFontFamily : undefined,
    vectorLogoPaths: Array.isArray(raw.vectorLogoPaths) ? raw.vectorLogoPaths.map(String) : [],
    fields: raw.fields.map((f, i) => ({
      key: typeof f.key === "string" ? f.key : `field_${i + 1}`,
      label: typeof f.label === "string" ? f.label : undefined,
      templateText: typeof f.templateText === "string" ? f.templateText : "",
      xMm: Number(f.xMm) || 0,
      yMm: Number(f.yMm) || 0,
      fontSizeMm: Math.max(1.2, Number(f.fontSizeMm) || 3.2),
      fontFamily: typeof f.fontFamily === "string" ? f.fontFamily : undefined,
      align: f.align === "center" || f.align === "right" ? f.align : "left",
      bold: typeof f.bold === "boolean" ? f.bold : undefined,
      italic: typeof f.italic === "boolean" ? f.italic : undefined,
      widthMm: typeof f.widthMm === "number" ? f.widthMm : undefined,
      heightMm: typeof f.heightMm === "number" ? f.heightMm : undefined,
      rgba: typeof f.rgba === "number" ? f.rgba : undefined,
      textStylePresetId: typeof f.textStylePresetId === "string" ? f.textStylePresetId : undefined,
    })),
    widthMm: typeof raw.widthMm === "number" ? raw.widthMm : undefined,
    heightMm: typeof raw.heightMm === "number" ? raw.heightMm : undefined,
    offsetXMm: typeof raw.offsetXMm === "number" && Number.isFinite(raw.offsetXMm) ? raw.offsetXMm : undefined,
    offsetYMm: typeof raw.offsetYMm === "number" && Number.isFinite(raw.offsetYMm) ? raw.offsetYMm : undefined,
    marginLeftMm: typeof raw.marginLeftMm === "number" ? raw.marginLeftMm : undefined,
    marginRightMm: typeof raw.marginRightMm === "number" ? raw.marginRightMm : undefined,
    marginTopMm: typeof raw.marginTopMm === "number" ? raw.marginTopMm : undefined,
    marginBottomMm: typeof raw.marginBottomMm === "number" ? raw.marginBottomMm : undefined,
    showCenterMarks: typeof raw.showCenterMarks === "boolean" ? raw.showCenterMarks : undefined,
    showCropMarks: typeof raw.showCropMarks === "boolean" ? raw.showCropMarks : undefined,
    outerBorderLineweightMm:
      typeof raw.outerBorderLineweightMm === "number" ? raw.outerBorderLineweightMm : undefined,
    lines: Array.isArray(raw.lines) ? raw.lines.map((l) => ({ ...l })) : undefined,
    rects: Array.isArray(raw.rects) ? raw.rects.map((r) => ({ ...r })) : undefined,
    logoBox: raw.logoBox ? { ...raw.logoBox } : undefined,
    logoViewBox: Array.isArray(raw.logoViewBox) && raw.logoViewBox.length >= 4
      ? [Number(raw.logoViewBox[0]), Number(raw.logoViewBox[1]), Number(raw.logoViewBox[2]), Number(raw.logoViewBox[3])]
      : undefined,
    logoImage: raw.logoImage && typeof raw.logoImage.dataUrl === "string"
      ? { ...raw.logoImage }
      : undefined,
    secondaryLogoBox: raw.secondaryLogoBox ? { ...raw.secondaryLogoBox } : undefined,
    secondaryLogoImage:
      raw.secondaryLogoImage && typeof raw.secondaryLogoImage.dataUrl === "string"
        ? { ...raw.secondaryLogoImage }
        : undefined,
    rightColumn:
      raw.rightColumn && typeof raw.rightColumn === "object"
        ? ({
            enabled: Boolean(raw.rightColumn.enabled),
            widthMm: Math.max(30, Number(raw.rightColumn.widthMm) || 165),
            bottomOffsetMm: Math.max(0, Number(raw.rightColumn.bottomOffsetMm) || 72),
            sections: Array.isArray(raw.rightColumn.sections)
              ? raw.rightColumn.sections.map((s, idx) => ({
                  id: typeof s.id === "string" && s.id.trim() ? s.id : `sec-${idx + 1}`,
                  title: typeof s.title === "string" ? s.title : "",
                  bodyText: typeof s.bodyText === "string" ? s.bodyText : "",
                  heightWeight: Math.max(0.2, Number(s.heightWeight) || 1),
                  showHeader: s.showHeader !== false,
                  headerHeightMm:
                    typeof s.headerHeightMm === "number" ? s.headerHeightMm : 9,
                  visible: s.visible !== false,
                }))
              : [],
          } satisfies TitleBlockRightColumnConfig)
        : undefined,
    paperStandard: raw.paperStandard,
    sheetWidthMm: typeof raw.sheetWidthMm === "number" && Number.isFinite(raw.sheetWidthMm) ? raw.sheetWidthMm : undefined,
    sheetHeightMm: typeof raw.sheetHeightMm === "number" && Number.isFinite(raw.sheetHeightMm) ? raw.sheetHeightMm : undefined,
    projectionStandard: raw.projectionStandard,
    displayUnits: raw.displayUnits,
    sourceFormat: "edtb",
  };
}

export function loadCustomTitleBlockLibrary(): TitleBlockTemplate[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(TITLE_BLOCK_LIBRARY_STORAGE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.map((item) => cloneTemplate(item as TitleBlockTemplate)) : [];
  } catch {
    return [];
  }
}

export function saveCustomTitleBlockToLibrary(template: TitleBlockTemplate): TitleBlockTemplate[] {
  const existing = loadCustomTitleBlockLibrary();
  const cloned = cloneTemplate(template);
  const idx = existing.findIndex((t) => t.id === cloned.id);
  const next = idx >= 0 ? existing.map((t, i) => (i === idx ? cloned : t)) : [...existing, cloned];
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(TITLE_BLOCK_LIBRARY_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota errors
    }
  }
  return next;
}

export function deleteCustomTitleBlockFromLibrary(id: string): TitleBlockTemplate[] {
  const next = loadCustomTitleBlockLibrary().filter((t) => t.id !== id);
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(TITLE_BLOCK_LIBRARY_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage errors
    }
  }
  return next;
}
