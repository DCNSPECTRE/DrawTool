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

export function buildRevisionTableGrid(table: RevisionTable): TableGridGeometry {
  const colWidths = [14, 24, 26, 78];
  const rowHeight = 6.5;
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
  const colWidths = [16, 22, 22, 24, 22, 30];
  const rowHeight = 6.5;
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
