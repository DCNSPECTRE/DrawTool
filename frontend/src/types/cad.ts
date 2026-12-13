// Day-1 TypeScript domain schemas covering all 6 professional 2D CAD drafting domains.
// All model and sheet coordinates use double-precision (number / f64) millimeters.

export type IsoLineweightMm =
  | 0.13
  | 0.18
  | 0.25
  | 0.35
  | 0.5
  | 0.7
  | 1.0
  | 1.4
  | 2.0;

export type LinetypeId =
  | "Continuous"
  | "Hidden"
  | "Center"
  | "Phantom"
  | "Section";

// 1. Multi-Layer & Floorplan Architecture
export interface LayerEntry {
  id: number;
  name: string;
  visible: boolean;
  frozen: boolean;
  locked: boolean;
  /** Packed RGBA (R | G<<8 | B<<16 | A<<24) override, or null to keep 3D appearance RGB */
  colorOverrideRgba: number | null;
  lineweightMm: IsoLineweightMm;
  linetype: LinetypeId;
  plottable: boolean;
  sourceRgbMatch: number | null;
}

export type LayerTable = Record<number, LayerEntry>;

export interface ZCutPlaneConfig {
  enabled: boolean;
  zMinMm: number;
  zMaxMm: number;
  cutFillHatchPattern: "ANSI31" | "SOLID" | "CROSS";
  cutFillRgba: number;
}

// 2. Advanced Views & Sectioning
export type ViewKind =
  | "orthographic"
  | "isometric"
  | "dimetric"
  | "trimetric"
  | "auxiliary"
  | "section_full"
  | "section_half"
  | "section_offset"
  | "broken_out"
  | "detail"
  | "break";

export type ProjectionTier = "FastPreview" | "HlrPoly" | "HlrExact";

export interface Point2DMm {
  x: number;
  y: number;
}

export interface DrawingView {
  id: number;
  sheetId: string;
  name: string;
  kind: ViewKind;
  projectionTier: ProjectionTier;
  scale: number;
  originMm: Point2DMm;
  /** Row-major 4x4 transformation matrix (world mm -> view mm) */
  viewMatrix: number[];
  zCut: ZCutPlaneConfig;
  cuttingPlanePolyline?: Point2DMm[];
  parentViewId?: number;
  detailRadiusMm?: number;
  breakGapMm?: number;
}

// 3. Precision Dimensioning & GD&T
export type DimensionKind =
  | "linear"
  | "baseline"
  | "chain"
  | "ordinate"
  | "angular"
  | "radial"
  | "diameter"
  | "arc_length"
  | "hole_callout";

export interface DimensionEntity {
  id: string;
  viewId: number;
  layerId: number;
  kind: DimensionKind;
  anchorsMm: Point2DMm[];
  textPositionMm: Point2DMm;
  measuredValueMm: number;
  toleranceUpperMm?: number;
  toleranceLowerMm?: number;
  overrideText?: string;
}

export type GdtCharacteristic =
  | "position"
  | "flatness"
  | "straightness"
  | "circularity"
  | "cylindricity"
  | "perpendicularity"
  | "parallelism"
  | "angularity"
  | "concentricity"
  | "runout";

export interface GdtFeatureControlFrame {
  id: string;
  viewId: number;
  layerId: number;
  positionMm: Point2DMm;
  characteristic: GdtCharacteristic;
  toleranceMm: number;
  materialModifier?: "M" | "L" | "S";
  datums: string[];
}

export interface DatumTag {
  id: string;
  viewId: number;
  label: string;
  positionMm: Point2DMm;
}

export interface SurfaceFinishSymbol {
  id: string;
  viewId: number;
  positionMm: Point2DMm;
  raMicrons: number;
  machiningRequired: boolean;
}

export interface WeldSymbol {
  id: string;
  viewId: number;
  positionMm: Point2DMm;
  weldType: "fillet" | "groove_v" | "plug" | "seam";
  legSizeMm: number;
  allAround: boolean;
  fieldWeld: boolean;
}

// 4. Associative BOM, Ballooning & Tables
export interface XcafTreeNode {
  nodeId: number;
  parentId: number | null;
  name: string;
  layer: string;
  rgba: number;
  isAssembly: boolean;
  suppressed: boolean;
  instanceCount: number;
}

export interface BomRow {
  itemNumber: number;
  xcafNodeId: number;
  partNumber: string;
  description: string;
  material: string;
  quantity: number;
  massKg: number;
  customProperties: Record<string, string>;
}

export interface BomTable {
  id: string;
  sheetId: string;
  originMm: Point2DMm;
  rows: BomRow[];
}

export type BalloonShape = "circle" | "split_circle" | "triangle" | "hexagon";

export interface BalloonCallout {
  id: string;
  viewId: number;
  itemNumber: number;
  shape: BalloonShape;
  leaderTargetMm: Point2DMm;
  bubbleCenterMm: Point2DMm;
}

export interface RevisionRow {
  rev: string;
  date: string;
  author: string;
  description: string;
}

export interface RevisionTable {
  id: string;
  sheetId: string;
  originMm: Point2DMm;
  rows: RevisionRow[];
}

export interface HoleTableRow {
  tag: string;
  xMm: number;
  yMm: number;
  diameterMm: number;
  depthMm: number | null;
  threadSpec?: string;
}

export interface HoleTable {
  id: string;
  viewId: number;
  originMm: Point2DMm;
  rows: HoleTableRow[];
}

// 5. 2D Drafting, Hatching & Symbols
export type SketchEntity =
  | { kind: "line"; id: string; layerId: number; p0: Point2DMm; p1: Point2DMm }
  | { kind: "polyline"; id: string; layerId: number; points: Point2DMm[]; closed: boolean }
  | { kind: "circle"; id: string; layerId: number; center: Point2DMm; radiusMm: number }
  | {
      kind: "arc";
      id: string;
      layerId: number;
      center: Point2DMm;
      radiusMm: number;
      startAngleRad: number;
      endAngleRad: number;
    }
  | { kind: "spline"; id: string; layerId: number; controlPoints: Point2DMm[]; degree: number };

export interface HatchRegion {
  id: string;
  sheetId: string;
  layerId: number;
  boundary: Point2DMm[];
  pattern: "SOLID" | "ANSI31" | "ANSI32" | "ISO_STEEL" | "CONCRETE";
  scale: number;
  angleDeg: number;
  rgba: number;
}

export interface SymbolBlockDefinition {
  id: string;
  name: string;
  entities: SketchEntity[];
}

export interface SymbolBlockInstance {
  id: string;
  blockId: string;
  layerId: number;
  insertMm: Point2DMm;
  rotationRad: number;
  scaleX: number;
  scaleY: number;
}

// 6. Custom Title Blocks & Multi-Sheet Management
export type PaperStandard =
  | "ISO_A0"
  | "ISO_A1"
  | "ISO_A2"
  | "ISO_A3"
  | "ISO_A4"
  | "ANSI_A"
  | "ANSI_B"
  | "ANSI_C"
  | "ANSI_D"
  | "ANSI_E"
  | "ARCH_D"
  | "ARCH_E"
  | "CUSTOM_ROLL";

export const PAPER_DIMENSIONS_MM: Record<PaperStandard, { widthMm: number; heightMm: number }> = {
  ISO_A0: { widthMm: 1189, heightMm: 841 },
  ISO_A1: { widthMm: 841, heightMm: 594 },
  ISO_A2: { widthMm: 594, heightMm: 420 },
  ISO_A3: { widthMm: 420, heightMm: 297 },
  ISO_A4: { widthMm: 297, heightMm: 210 },
  ANSI_A: { widthMm: 279.4, heightMm: 215.9 },
  ANSI_B: { widthMm: 431.8, heightMm: 279.4 },
  ANSI_C: { widthMm: 558.8, heightMm: 431.8 },
  ANSI_D: { widthMm: 863.6, heightMm: 558.8 },
  ANSI_E: { widthMm: 1117.6, heightMm: 863.6 },
  ARCH_D: { widthMm: 914.4, heightMm: 609.6 },
  ARCH_E: { widthMm: 1219.2, heightMm: 914.4 },
  CUSTOM_ROLL: { widthMm: 2400, heightMm: 914.4 },
};

export interface TitleBlockField {
  key: string;
  templateText: string;
  xMm: number;
  yMm: number;
  fontSizeMm: number;
}

export interface TitleBlockTemplate {
  id: string;
  name: string;
  borderZoneGrid: boolean;
  zoneColumns: number;
  zoneRows: number;
  vectorLogoPaths: string[];
  fields: TitleBlockField[];
}

export interface DrawingSheet {
  id: string;
  number: string;
  name: string;
  paperStandard: PaperStandard;
  widthMm: number;
  heightMm: number;
  titleBlock: TitleBlockTemplate;
}

export interface TitleBlockTokenContext {
  projectName: string;
  sheetNumber: string;
  sheetName: string;
  scaleLabel: string;
  dateIso: string;
  author?: string;
}

export function resolveTitleBlockTokens(
  template: string,
  ctx: TitleBlockTokenContext
): string {
  const map: Record<string, string> = {
    "{{sheet.number}}": ctx.sheetNumber,
    "{{sheet.name}}": ctx.sheetName,
    "{{project.name}}": ctx.projectName,
    "{{scale}}": ctx.scaleLabel,
    "{{date}}": ctx.dateIso,
    "{{author}}": ctx.author ?? "DrawTool",
  };
  return template.replace(/\{\{[a-zA-Z0-9_.]+\}\}/g, (token) => map[token] ?? token);
}
