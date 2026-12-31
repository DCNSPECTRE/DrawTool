import type {
  DatumTag,
  GdtCharacteristic,
  GdtFeatureControlFrame,
  HoleTable,
  Point2DMm,
  RevisionTable,
  SurfaceFinishSymbol,
  WeldSymbol,
} from "@/types/cad";

export interface SymbolLinePrimitive {
  p0: Point2DMm;
  p1: Point2DMm;
  lineweightMm?: number;
}

export interface SymbolCirclePrimitive {
  center: Point2DMm;
  radiusMm: number;
  filled?: boolean;
}

export interface SymbolPolygonPrimitive {
  points: Point2DMm[];
  filled?: boolean;
}

export interface SymbolTextPrimitive {
  x: number;
  y: number;
  text: string;
  heightMm: number;
  align: "left" | "center" | "right";
  bold?: boolean;
}

export interface SymbolPrimitives {
  lines: SymbolLinePrimitive[];
  circles: SymbolCirclePrimitive[];
  polygons: SymbolPolygonPrimitive[];
  texts: SymbolTextPrimitive[];
}

export function gdtCharacteristicGlyph(c: GdtCharacteristic): string {
  switch (c) {
    case "position":
      return "⌖";
    case "flatness":
      return "⏥";
    case "straightness":
      return "⏤";
    case "circularity":
      return "○";
    case "cylindricity":
      return "⌭";
    case "perpendicularity":
      return "⊥";
    case "parallelism":
      return "∥";
    case "angularity":
      return "∠";
    case "concentricity":
      return "◎";
    case "runout":
      return "↗";
  }
}

export function buildGdtFramePrimitives(
  frame: GdtFeatureControlFrame,
  boxHeightMm = 7
): SymbolPrimitives {
  const h = Math.max(3.5, boxHeightMm);
  const lines: SymbolLinePrimitive[] = [];
  const circles: SymbolCirclePrimitive[] = [];
  const polygons: SymbolPolygonPrimitive[] = [];
  const texts: SymbolTextPrimitive[] = [];

  const x0 = frame.positionMm.x;
  const y0 = frame.positionMm.y;
  const glyphW = h * 1.15;
  const tolW = h * 2.1;
  const datumW = h * 1.0;

  const cells: Array<{ w: number; text: string; bold?: boolean }> = [
    { w: glyphW, text: gdtCharacteristicGlyph(frame.characteristic), bold: true },
    {
      w: tolW,
      text: `${frame.toleranceMm.toFixed(2)}${frame.materialModifier ? `(${frame.materialModifier})` : ""}`,
    },
  ];
  for (const d of frame.datums) {
    if (d.trim()) cells.push({ w: datumW, text: d.trim().toUpperCase(), bold: true });
  }

  let curX = x0;
  for (const cell of cells) {
    lines.push({ p0: { x: curX, y: y0 }, p1: { x: curX, y: y0 + h } });
    texts.push({
      x: curX + cell.w * 0.5,
      y: y0 + h * 0.3,
      text: cell.text,
      heightMm: h * 0.45,
      align: "center",
      bold: cell.bold,
    });
    curX += cell.w;
  }
  lines.push(
    { p0: { x: curX, y: y0 }, p1: { x: curX, y: y0 + h } },
    { p0: { x: x0, y: y0 }, p1: { x: curX, y: y0 } },
    { p0: { x: x0, y: y0 + h }, p1: { x: curX, y: y0 + h } }
  );

  return { lines, circles, polygons, texts };
}

export function buildDatumTagPrimitives(tag: DatumTag, sizeMm = 7): SymbolPrimitives {
  const s = Math.max(4, sizeMm);
  const { x, y } = tag.positionMm;
  const triH = s * 0.65;
  const triW = s * 0.7;
  return {
    lines: [
      { p0: { x, y: y + triH }, p1: { x, y: y + triH + s * 0.55 } },
      { p0: { x: x - s * 0.5, y: y + triH + s * 0.55 }, p1: { x: x + s * 0.5, y: y + triH + s * 0.55 } },
      { p0: { x: x + s * 0.5, y: y + triH + s * 0.55 }, p1: { x: x + s * 0.5, y: y + triH + s * 1.55 } },
      { p0: { x: x + s * 0.5, y: y + triH + s * 1.55 }, p1: { x: x - s * 0.5, y: y + triH + s * 1.55 } },
      { p0: { x: x - s * 0.5, y: y + triH + s * 1.55 }, p1: { x: x - s * 0.5, y: y + triH + s * 0.55 } },
    ],
    circles: [],
    polygons: [
      {
        points: [
          { x: x - triW * 0.5, y },
          { x: x + triW * 0.5, y },
          { x, y: y + triH },
        ],
        filled: true,
      },
    ],
    texts: [
      {
        x,
        y: y + triH + s * 0.85,
        text: (tag.label || "A").toUpperCase(),
        heightMm: s * 0.55,
        align: "center",
        bold: true,
      },
    ],
  };
}

export function buildSurfaceFinishPrimitives(
  sym: SurfaceFinishSymbol,
  sizeMm = 7
): SymbolPrimitives {
  const s = Math.max(4, sizeMm);
  const { x, y } = sym.positionMm;
  const lines: SymbolLinePrimitive[] = [
    { p0: { x, y }, p1: { x: x - s * 0.4, y: y + s * 0.65 } },
    { p0: { x, y }, p1: { x: x + s * 0.78, y: y + s * 1.35 } },
    { p0: { x: x + s * 0.78, y: y + s * 1.35 }, p1: { x: x + s * 1.9, y: y + s * 1.35 } },
  ];
  const circles: SymbolCirclePrimitive[] = [];
  if (sym.machiningRequired) {
    lines.push({
      p0: { x: x - s * 0.4, y: y + s * 0.65 },
      p1: { x: x + s * 0.4, y: y + s * 0.65 },
    });
  } else {
    circles.push({
      center: { x, y: y + s * 0.42 },
      radiusMm: s * 0.24,
      filled: false,
    });
  }
  return {
    lines,
    circles,
    polygons: [],
    texts: [
      {
        x: x + s * 0.85,
        y: y + s * 1.5,
        text: `Ra ${sym.raMicrons.toFixed(1)}`,
        heightMm: s * 0.45,
        align: "left",
      },
    ],
  };
}

export function buildWeldSymbolPrimitives(sym: WeldSymbol, sizeMm = 8): SymbolPrimitives {
  const s = Math.max(4, sizeMm);
  const { x, y } = sym.positionMm;
  const lx = x + s * 1.1;
  const ly = y + s * 1.1;
  const lines: SymbolLinePrimitive[] = [
    { p0: { x, y }, p1: { x: lx, y: ly } },
    { p0: { x: lx, y: ly }, p1: { x: lx + s * 2.4, y: ly } },
  ];
  const circles: SymbolCirclePrimitive[] = [];
  const polygons: SymbolPolygonPrimitive[] = [];

  if (sym.allAround) {
    circles.push({ center: { x: lx, y: ly }, radiusMm: s * 0.24 });
  }
  if (sym.fieldWeld) {
    lines.push({ p0: { x: lx, y: ly }, p1: { x: lx, y: ly + s * 0.9 } });
    polygons.push({
      points: [
        { x: lx, y: ly + s * 0.9 },
        { x: lx + s * 0.55, y: ly + s * 0.68 },
        { x: lx, y: ly + s * 0.46 },
      ],
      filled: true,
    });
  }

  const sx = lx + s * 0.85;
  if (sym.weldType === "fillet") {
    lines.push(
      { p0: { x: sx, y: ly }, p1: { x: sx, y: ly - s * 0.7 } },
      { p0: { x: sx, y: ly - s * 0.7 }, p1: { x: sx + s * 0.7, y: ly } }
    );
  } else if (sym.weldType === "groove_v") {
    lines.push(
      { p0: { x: sx + s * 0.35, y: ly }, p1: { x: sx, y: ly - s * 0.65 } },
      { p0: { x: sx + s * 0.35, y: ly }, p1: { x: sx + s * 0.7, y: ly - s * 0.65 } }
    );
  } else if (sym.weldType === "plug") {
    lines.push(
      { p0: { x: sx, y: ly }, p1: { x: sx, y: ly - s * 0.55 } },
      { p0: { x: sx, y: ly - s * 0.55 }, p1: { x: sx + s * 0.75, y: ly - s * 0.55 } },
      { p0: { x: sx + s * 0.75, y: ly - s * 0.55 }, p1: { x: sx + s * 0.75, y: ly } }
    );
  } else {
    circles.push({ center: { x: sx + s * 0.35, y: ly - s * 0.3 }, radiusMm: s * 0.3 });
  }

  return {
    lines,
    circles,
    polygons,
    texts: [
      {
        x: sx - s * 0.15,
        y: ly - s * 0.65,
        text: `${sym.legSizeMm.toFixed(1)}`,
        heightMm: s * 0.42,
        align: "right",
      },
    ],
  };
}

export interface TableGridGeometry {
  x0: number;
  yBottom: number;
  width: number;
  height: number;
  rowHeight: number;
  colWidths: number[];
  headers: string[];
  rows: string[][];
}

export const DEFAULT_BOM_COL_WIDTHS: readonly number[] = [14, 34, 48, 30, 14, 18];
export const DEFAULT_REVISION_COL_WIDTHS: readonly number[] = [14, 24, 26, 78];
export const DEFAULT_HOLE_COL_WIDTHS: readonly number[] = [16, 22, 22, 24, 22, 30];

export function buildBomTableGrid(table: import("@/types/cad").BomTable): TableGridGeometry {
  const cols =
    table.columns && table.columns.length > 0
      ? table.columns
      : [
          { key: "itemNumber", header: "ITEM", widthMm: table.columnWidthsMm?.[0] ?? DEFAULT_BOM_COL_WIDTHS[0] },
          { key: "partNumber", header: "PART NO.", widthMm: table.columnWidthsMm?.[1] ?? DEFAULT_BOM_COL_WIDTHS[1] },
          { key: "description", header: "DESCRIPTION", widthMm: table.columnWidthsMm?.[2] ?? DEFAULT_BOM_COL_WIDTHS[2] },
          { key: "material", header: "MATERIAL", widthMm: table.columnWidthsMm?.[3] ?? DEFAULT_BOM_COL_WIDTHS[3] },
          { key: "quantity", header: "QTY", widthMm: table.columnWidthsMm?.[4] ?? DEFAULT_BOM_COL_WIDTHS[4] },
          { key: "massKg", header: "MASS", widthMm: table.columnWidthsMm?.[5] ?? DEFAULT_BOM_COL_WIDTHS[5] },
        ];
  const colWidths = cols.map((c) => Math.max(8, c.widthMm || 20));
  const rowHeight = Math.max(4, table.rowHeightMm ?? 6.5);
  const width = colWidths.reduce((a, b) => a + b, 0);
  const height = (table.rows.length + 1) * rowHeight;
  return {
    x0: table.originMm.x,
    yBottom: table.originMm.y,
    width,
    height,
    rowHeight,
    colWidths,
    headers: cols.map((c) => c.header),
    rows: table.rows.map((row) =>
      cols.map((col) => {
        if (col.key === "itemNumber") return String(row.itemNumber);
        if (col.key === "partNumber") return row.partNumber;
        if (col.key === "description") return row.description;
        if (col.key === "material") return row.material;
        if (col.key === "quantity") return String(row.quantity);
        if (col.key === "massKg") return row.massKg.toFixed(1);
        return row.customProperties?.[col.key] ?? "";
      })
    ),
  };
}

export function buildRevisionTableGrid(table: RevisionTable): TableGridGeometry {
  const colWidths =
    table.colWidthsMm && table.colWidthsMm.length === 4
      ? table.colWidthsMm.map((w) => Math.max(8, w))
      : [...DEFAULT_REVISION_COL_WIDTHS];
  const rowHeight = Math.max(4, table.rowHeightMm ?? 6.5);
  const headers = ["REV", "DATE", "AUTHOR", "DESCRIPTION"];
  const rows = table.rows.map((r) => [r.rev, r.date, r.author, r.description]);
  const width = colWidths.reduce((a, b) => a + b, 0);
  const height = (rows.length + 1) * rowHeight;
  return {
    x0: table.originMm.x,
    yBottom: table.originMm.y,
    width,
    height,
    rowHeight,
    colWidths,
    headers,
    rows,
  };
}

export function buildHoleTableGrid(table: HoleTable): TableGridGeometry {
  const colWidths =
    table.colWidthsMm && table.colWidthsMm.length === 6
      ? table.colWidthsMm.map((w) => Math.max(8, w))
      : [...DEFAULT_HOLE_COL_WIDTHS];
  const rowHeight = Math.max(4, table.rowHeightMm ?? 6.5);
  const headers = ["TAG", "X (mm)", "Y (mm)", "DIA (mm)", "DEPTH", "SPEC"];
  const rows = table.rows.map((r) => [
    r.tag,
    r.xMm.toFixed(1),
    r.yMm.toFixed(1),
    `Ø${r.diameterMm.toFixed(1)}`,
    r.depthMm !== null ? r.depthMm.toFixed(1) : "THRU",
    r.threadSpec ?? "",
  ]);
  const width = colWidths.reduce((a, b) => a + b, 0);
  const height = (rows.length + 1) * rowHeight;
  return {
    x0: table.originMm.x,
    yBottom: table.originMm.y,
    width,
    height,
    rowHeight,
    colWidths,
    headers,
    rows,
  };
}

/**
 * ISO 128-30 Projection Angle Symbol (truncated cone + concentric end circles + centerlines).
 * Third Angle: concentric circles on the LEFT, cone small-end pointing LEFT toward circles.
 * First Angle: cone on the LEFT (small-end pointing RIGHT), concentric circles on the RIGHT.
 */
export function buildProjectionAngleSymbolPrimitives(
  sym: import("@/types/cad").ProjectionAngleSymbol
): SymbolPrimitives {
  const s = Math.max(8, sym.sizeMm);
  const cx = sym.positionMm.x;
  const cy = sym.positionMm.y;
  const hOuter = s * 0.52;
  const hInner = s * 0.28;
  const coneW = s * 0.7;
  const gap = s * 0.22;
  const rOuter = hOuter * 0.5;
  const rInner = hInner * 0.5;

  const lines: SymbolLinePrimitive[] = [];
  const circles: SymbolCirclePrimitive[] = [];
  const polygons: SymbolPolygonPrimitive[] = [];
  const texts: SymbolTextPrimitive[] = [];

  if (sym.standard === "third_angle") {
    const circleX = cx - coneW * 0.5 - gap * 0.5;
    const coneLeft = cx + gap * 0.5;
    const coneRight = coneLeft + coneW;
    circles.push(
      { center: { x: circleX, y: cy }, radiusMm: rOuter },
      { center: { x: circleX, y: cy }, radiusMm: rInner }
    );
    polygons.push({
      points: [
        { x: coneLeft, y: cy - rInner },
        { x: coneLeft, y: cy + rInner },
        { x: coneRight, y: cy + rOuter },
        { x: coneRight, y: cy - rOuter },
      ],
    });
    // Centerlines across both
    lines.push(
      { p0: { x: circleX - rOuter * 1.45, y: cy }, p1: { x: coneRight + rOuter * 0.45, y: cy }, lineweightMm: 0.18 },
      { p0: { x: circleX, y: cy - rOuter * 1.45 }, p1: { x: circleX, y: cy + rOuter * 1.45 }, lineweightMm: 0.18 }
    );
  } else {
    const coneRight = cx - gap * 0.5;
    const coneLeft = coneRight - coneW;
    const circleX = cx + gap * 0.5 + rOuter;
    polygons.push({
      points: [
        { x: coneLeft, y: cy - rOuter },
        { x: coneLeft, y: cy + rOuter },
        { x: coneRight, y: cy + rInner },
        { x: coneRight, y: cy - rInner },
      ],
    });
    circles.push(
      { center: { x: circleX, y: cy }, radiusMm: rOuter },
      { center: { x: circleX, y: cy }, radiusMm: rInner }
    );
    lines.push(
      { p0: { x: coneLeft - rOuter * 0.45, y: cy }, p1: { x: circleX + rOuter * 1.45, y: cy }, lineweightMm: 0.18 },
      { p0: { x: circleX, y: cy - rOuter * 1.45 }, p1: { x: circleX, y: cy + rOuter * 1.45 }, lineweightMm: 0.18 }
    );
  }

  if (sym.showLabel) {
    texts.push({
      x: cx + (sym.standard === "third_angle" ? coneW * 0.05 : -coneW * 0.05),
      y: cy - rOuter * 1.9 - 1.5,
      text: sym.standard === "third_angle" ? "THIRD ANGLE PROJECTION" : "FIRST ANGLE PROJECTION",
      heightMm: Math.max(2.0, s * 0.16),
      align: "center",
      bold: true,
    });
  }

  return { lines, circles, polygons, texts };
}

export function buildCenterMarkPrimitives(
  cm: import("@/types/cad").CenterMarkEntity
): SymbolPrimitives {
  const { x, y } = cm.centerMm;
  const r = Math.max(2, cm.radiusMm) + (cm.extensionMm ?? Math.max(2.5, cm.radiusMm * 0.35));
  const gap = Math.max(0.8, Math.min(2.5, r * 0.15));
  return {
    lines: [
      { p0: { x: x - r, y }, p1: { x: x - gap, y }, lineweightMm: 0.18 },
      { p0: { x: x + gap, y }, p1: { x: x + r, y }, lineweightMm: 0.18 },
      { p0: { x: x - gap * 0.65, y }, p1: { x: x + gap * 0.65, y }, lineweightMm: 0.18 },
      { p0: { x, y: y - r }, p1: { x, y: y - gap }, lineweightMm: 0.18 },
      { p0: { x, y: y + gap }, p1: { x, y: y + r }, lineweightMm: 0.18 },
      { p0: { x, y: y - gap * 0.65 }, p1: { x, y: y + gap * 0.65 }, lineweightMm: 0.18 },
    ],
    circles: [],
    polygons: [],
    texts: [],
  };
}

export function buildCenterlinePrimitives(
  cl: import("@/types/cad").CenterlineEntity
): SymbolPrimitives {
  return {
    lines: [{ p0: cl.p0, p1: cl.p1, lineweightMm: 0.18 }],
    circles: [],
    polygons: [],
    texts: [],
  };
}

export function buildRevisionCloudPoints(
  cloud: import("@/types/cad").RevisionCloudEntity
): Point2DMm[] {
  const x0 = Math.min(cloud.p0.x, cloud.p1.x);
  const y0 = Math.min(cloud.p0.y, cloud.p1.y);
  const x1 = Math.max(cloud.p0.x, cloud.p1.x);
  const y1 = Math.max(cloud.p0.y, cloud.p1.y);
  const arcR = Math.max(2.5, cloud.arcRadiusMm ?? 6);
  const pts: Point2DMm[] = [];

  const addEdge = (ax: number, ay: number, bx: number, by: number, nx: number, ny: number) => {
    const len = Math.hypot(bx - ax, by - ay);
    if (len < 1e-3) return;
    const count = Math.max(2, Math.round(len / (arcR * 1.8)));
    const stepsPerArc = 5;
    for (let i = 0; i < count; i++) {
      const t0 = i / count;
      const t1 = (i + 1) / count;
      const sx = ax + (bx - ax) * t0;
      const sy = ay + (by - ay) * t0;
      const ex = ax + (bx - ax) * t1;
      const ey = ay + (by - ay) * t1;
      const mx = (sx + ex) * 0.5;
      const my = (sy + ey) * 0.5;
      const bulge = Math.hypot(ex - sx, ey - sy) * 0.42;
      for (let s = 0; s < stepsPerArc; s++) {
        const u = s / stepsPerArc;
        const angle = Math.PI * (1 - u);
        const along = Math.cos(angle) * 0.5;
        const out = Math.sin(angle) * bulge;
        pts.push({
          x: mx + (ex - sx) * along + nx * out,
          y: my + (ey - sy) * along + ny * out,
        });
      }
    }
  };

  addEdge(x0, y0, x1, y0, 0, -1); // bottom outward -Y
  addEdge(x1, y0, x1, y1, 1, 0);  // right outward +X
  addEdge(x1, y1, x0, y1, 0, 1);  // top outward +Y
  addEdge(x0, y1, x0, y0, -1, 0); // left outward -X
  return pts;
}

export function buildGeneralTableGrid(
  table: import("@/types/cad").GeneralTableEntity
): TableGridGeometry {
  const colCount = Math.max(1, table.headers.length);
  const colWidths =
    table.colWidthsMm && table.colWidthsMm.length === colCount
      ? table.colWidthsMm.map((w) => Math.max(8, w))
      : Array.from({ length: colCount }, (_, i) => (i === colCount - 1 ? 58 : 34));
  const rowHeight = Math.max(4, table.rowHeightMm ?? 6.5);
  const width = colWidths.reduce((a, b) => a + b, 0);
  const height = (table.rows.length + 1) * rowHeight;
  return {
    x0: table.originMm.x,
    yBottom: table.originMm.y,
    width,
    height,
    rowHeight,
    colWidths,
    headers: table.headers,
    rows: table.rows,
  };
}
