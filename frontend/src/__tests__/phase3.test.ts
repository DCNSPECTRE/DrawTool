import { describe, expect, it } from "vitest";
import {
  buildDatumTagPrimitives,
  buildGdtFramePrimitives,
  buildHoleTableGrid,
  buildRevisionTableGrid,
  buildSurfaceFinishPrimitives,
  buildWeldSymbolPrimitives,
  gdtCharacteristicGlyph,
} from "@/engine/annotationSymbols";
import { buildExportOverlayPayload } from "@/engine/exportPayloadBuilder";
import { computeSheetLayout, computeViewSheetRects } from "@/engine/sheetLayout";
import {
  BUILTIN_TITLE_BLOCK_PRESETS,
  createGridTitleBlockTemplate,
  extractSvgLogoPaths,
  importTitleBlockFromDxf,
  importTitleBlockFromSvg,
  parseTitleBlockTemplate,
  serializeTitleBlockTemplate,
  svgPathToPolylines,
} from "@/engine/titleBlockEngine";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import {
  mirrorSketchEntity,
  offsetSketchEntity,
  translateSketchEntity,
} from "@/tools/modifyTools";
import { resolveTitleBlockTokens, type DrawingView, type SketchEntity } from "@/types/cad";

describe("Phase 3 — Title Block Engine & Importers", () => {
  it("provides 4 valid built-in CAD title block presets", () => {
    expect(BUILTIN_TITLE_BLOCK_PRESETS).toHaveLength(4);
    for (const preset of BUILTIN_TITLE_BLOCK_PRESETS) {
      expect(preset.widthMm).toBeGreaterThan(100);
      expect(preset.heightMm).toBeGreaterThan(25);
      expect(preset.fields.length).toBeGreaterThanOrEqual(4);
      expect((preset.lines?.length ?? 0) + (preset.rects?.length ?? 0)).toBeGreaterThan(0);
    }
  });

  it("generates custom M×N grid title block templates", () => {
    const grid = createGridTitleBlockTemplate({
      name: "Custom 4x3",
      widthMm: 160,
      heightMm: 45,
      cols: 4,
      rows: 3,
    });
    expect(grid.widthMm).toBe(160);
    expect(grid.heightMm).toBe(45);
    expect(grid.lines).toHaveLength(3 + 2); // 3 vertical + 2 horizontal dividers
    expect(grid.fields).toHaveLength(12);
    expect(grid.rects).toHaveLength(1);
  });

  it("imports ASCII DXF title blocks with unit scaling ($INSUNITS=1 inches), lines, polylines, TEXT & MTEXT", () => {
    const dxf = [
      "0", "SECTION", "2", "HEADER",
      "9", "$INSUNITS", "70", "1", // Inches -> x25.4
      "0", "ENDSEC",
      "0", "SECTION", "2", "ENTITIES",
      "0", "LINE", "10", "0", "20", "0", "11", "7", "21", "0",
      "0", "LWPOLYLINE", "70", "1",
      "10", "0", "20", "0",
      "10", "7", "20", "0",
      "10", "7", "20", "2",
      "10", "0", "20", "2",
      "0", "TEXT", "10", "0.2", "20", "1.4", "40", "0.18", "1", "TITLE: {{project.name}}",
      "0", "MTEXT", "10", "0.2", "20", "0.5", "40", "0.12", "1", "{\\fArial;REV A}\\PCHECKED",
      "0", "ENDSEC", "0", "EOF",
    ].join("\n");

    const tb = importTitleBlockFromDxf(dxf, "Imported Inches Block");
    expect(tb.sourceFormat).toBe("dxf");
    expect(tb.widthMm).toBeCloseTo(7 * 25.4, 1);
    expect(tb.heightMm).toBeCloseTo(2 * 25.4, 1);
    expect((tb.lines?.length ?? 0)).toBeGreaterThanOrEqual(5);
    expect(tb.fields.length).toBeGreaterThanOrEqual(2);
    const texts = tb.fields.map((f) => f.templateText);
    expect(texts.some((t) => t.includes("{{project.name}}"))).toBe(true);
    expect(texts.some((t) => t.includes("REV A") && !t.includes("\\fArial"))).toBe(true);
  });

  it("imports SVG title blocks with Y-flip to CAD Y-up coordinates", () => {
    const svg = `<svg viewBox="0 0 200 60" xmlns="http://www.w3.org/2000/svg">
      <rect x="0" y="0" width="200" height="60" />
      <line x1="0" y1="20" x2="200" y2="20" />
      <path d="M 100 0 L 100 60" />
      <text x="10" y="12" font-size="4">PROJECT ALPHA</text>
    </svg>`;
    const tb = importTitleBlockFromSvg(svg, "SVG Block");
    expect(tb.sourceFormat).toBe("svg");
    expect(tb.widthMm).toBeCloseTo(200, 1);
    expect(tb.heightMm).toBeCloseTo(60, 1);
    expect(tb.rects?.length).toBeGreaterThanOrEqual(1);
    expect(tb.lines?.length).toBeGreaterThanOrEqual(2);
    expect(tb.fields).toHaveLength(1);
    // SVG y=12 from top in 60mm tall box -> CAD y=48 from bottom
    expect(tb.fields[0].yMm).toBeCloseTo(48, 1);
  });

  it("extracts SVG logo paths and tessellates M/L/H/V/C/Q/Z paths into polylines", () => {
    const logoSvg = `<svg viewBox="0 0 100 50">
      <path d="M 0 0 L 50 0 H 80 V 30 C 80 45 60 50 40 50 Q 10 50 0 25 Z" />
      <polygon points="10,10 20,10 15,20" />
    </svg>`;
    const extracted = extractSvgLogoPaths(logoSvg);
    expect(extracted.paths).toHaveLength(2);
    expect(extracted.viewBox).toEqual([0, 0, 100, 50]);

    const polys = svgPathToPolylines(
      extracted.paths[0],
      { x: 0, y: 0, width: 100, height: 50 },
      extracted.viewBox
    );
    expect(polys.length).toBe(1);
    expect(polys[0].length).toBeGreaterThan(10);
    const first = polys[0][0];
    const last = polys[0][polys[0].length - 1];
    expect(Math.hypot(first[0] - last[0], first[1] - last[1])).toBeLessThan(1e-6);
  });

  it("round-trips TitleBlockTemplate JSON via serialize/parse", () => {
    const orig = BUILTIN_TITLE_BLOCK_PRESETS[0];
    const json = serializeTitleBlockTemplate(orig);
    const parsed = parseTitleBlockTemplate(json);
    expect(parsed.id).toBe(orig.id);
    expect(parsed.name).toBe(orig.name);
    expect(parsed.fields).toHaveLength(orig.fields.length);
    expect(parsed.lines).toHaveLength(orig.lines?.length ?? 0);
    expect(parsed.rects).toHaveLength(orig.rects?.length ?? 0);
  });

  it("resolves extended Phase 3 tokens", () => {
    const out = resolveTitleBlockTokens("{{sheet.number}}/{{sheet.total}} {{paper.size}} {{company}}", {
      projectName: "Site X",
      sheetNumber: "S-101",
      sheetName: "Plan",
      sheetTotal: 3,
      paperSize: "ISO_A1",
      drawingNumber: "DWG-42",
      scaleLabel: "1:100",
      dateIso: "2026-12-27",
      author: "Ada",
      revision: "B",
      company: "ACME Eng",
    });
    expect(out).toBe("S-101/3 ISO_A1 ACME Eng");
  });
});

describe("Phase 3 — Outlined Sheet Layout & Multi-View Tiling", () => {
  it("computes custom margins, ISO 5457 centering marks, corner crop marks, and multi-view rects", () => {
    const doc = useDocumentStore.getState().doc;
    const sheet = {
      ...doc.sheets[0],
      titleBlock: {
        ...BUILTIN_TITLE_BLOCK_PRESETS[0],
        marginLeftMm: 25,
        marginRightMm: 15,
        marginTopMm: 12,
        marginBottomMm: 12,
        showCenterMarks: true,
        showCropMarks: true,
        outerBorderLineweightMm: 0.9,
        vectorLogoPaths: ["M 0 0 L 10 0 L 10 10 Z"],
        logoViewBox: [0, 0, 10, 10] as [number, number, number, number],
      },
    };
    const layout = computeSheetLayout(sheet, doc, doc.views[0]);
    expect(layout.marginLeftMm).toBe(25);
    expect(layout.marginRightMm).toBe(15);
    expect(layout.outerBorderLineweightMm).toBe(0.9);
    expect(layout.centerMarkLines).toHaveLength(4);
    expect(layout.cropMarkLines).toHaveLength(8);
    expect(layout.titleBlockLogo?.paths).toHaveLength(1);

    const v1: DrawingView = { ...doc.views[0], id: 1, sheetId: sheet.id };
    const v2: DrawingView = { ...doc.views[0], id: 2, sheetId: sheet.id, name: "Front" };
    const v3: DrawingView = { ...doc.views[0], id: 3, sheetId: sheet.id, name: "Side" };
    const rects = computeViewSheetRects(layout, [v1, v2, v3]);
    expect(rects.size).toBe(3);
    const r1 = rects.get(1)!;
    const r2 = rects.get(2)!;
    expect(r1.width).toBeGreaterThan(0);
    expect(r2.x).toBeGreaterThanOrEqual(r1.x + r1.width);
  });
});

describe("Phase 3 — GD&T, Symbols, Engineering Tables & Modify Tools", () => {
  it("builds geometry primitives for GD&T, Datum, Surface Finish, Weld, Revision & Hole tables", () => {
    expect(gdtCharacteristicGlyph("position")).toBe("⌖");
    const gdt = buildGdtFramePrimitives({
      id: "g1",
      viewId: 1,
      layerId: 0,
      characteristic: "flatness",
      toleranceMm: 0.05,
      materialModifier: "M",
      datums: ["A", "B"],
      positionMm: { x: 10, y: 20 },
    });
    expect(gdt.lines.length).toBeGreaterThanOrEqual(6);
    expect(gdt.texts.some((t) => t.text.includes("0.05(M)"))).toBe(true);

    const datum = buildDatumTagPrimitives({
      id: "d1",
      viewId: 1,
      label: "A",
      positionMm: { x: 0, y: 12 },
    });
    expect(datum.polygons.length).toBe(1);
    expect(datum.texts[0].text).toBe("A");

    const surf = buildSurfaceFinishPrimitives({
      id: "s1",
      viewId: 1,
      positionMm: { x: 5, y: 5 },
      raMicrons: 3.2,
      machiningRequired: true,
    });
    expect(surf.lines.length).toBeGreaterThanOrEqual(3);
    expect(surf.texts.some((t) => t.text.includes("3.2"))).toBe(true);

    const weld = buildWeldSymbolPrimitives({
      id: "w1",
      viewId: 1,
      weldType: "fillet",
      legSizeMm: 6,
      allAround: true,
      fieldWeld: true,
      positionMm: { x: 10, y: 10 },
    });
    expect(weld.circles.some((c) => !c.filled)).toBe(true);
    expect(weld.texts.some((t) => t.text.includes("6.0"))).toBe(true);

    const revGrid = buildRevisionTableGrid({
      id: "r1",
      sheetId: "sheet-1",
      originMm: { x: 20, y: 200 },
      rows: [{ rev: "A", date: "2026-12-27", author: "Eng", description: "Init" }],
    });
    expect(revGrid.headers).toHaveLength(4);
    expect(revGrid.rows).toHaveLength(1);

    const holeGrid = buildHoleTableGrid({
      id: "h1",
      viewId: 1,
      originMm: { x: 20, y: 100 },
      rows: [{ tag: "H1", xMm: 10, yMm: 20, diameterMm: 12, depthMm: null, threadSpec: "M12" }],
    });
    expect(holeGrid.headers).toHaveLength(6);
    expect(holeGrid.rows).toHaveLength(1);
  });

  it("translates, mirrors, and offsets 2D sketch entities accurately", () => {
    const line: SketchEntity = {
      id: "l1",
      viewId: 1,
      layerId: 0,
      kind: "line",
      p0: { x: 0, y: 0 },
      p1: { x: 10, y: 0 },
    };
    const moved = translateSketchEntity(line, 5, -3);
    expect(moved.kind === "line" && moved.p0).toEqual({ x: 5, y: -3 });
    expect(moved.kind === "line" && moved.p1).toEqual({ x: 15, y: -3 });

    const mirrored = mirrorSketchEntity(line, { x: 0, y: 5 }, { x: 10, y: 5 });
    expect(mirrored.kind === "line" && mirrored.p0.y).toBeCloseTo(10, 6);
    expect(mirrored.kind === "line" && mirrored.p1.y).toBeCloseTo(10, 6);

    const offset = offsetSketchEntity(line, 4, { x: 5, y: 2 });
    expect(offset && offset.kind === "line" && offset.p0.y).toBeCloseTo(4, 6);
    expect(offset && offset.kind === "line" && offset.p1.y).toBeCloseTo(4, 6);

    const circle: SketchEntity = {
      id: "c1",
      viewId: 1,
      layerId: 0,
      kind: "circle",
      center: { x: 0, y: 0 },
      radiusMm: 10,
    };
    const outer = offsetSketchEntity(circle, 3, { x: 20, y: 0 });
    expect(outer && outer.kind === "circle" && outer.radiusMm).toBeCloseTo(13, 6);
  });

  it("emits custom title blocks, logos, symbols, and tables into vector export payload", () => {
    const store = useDocumentStore.getState();
    store.resetForTests();
    const sheetId = useDocumentStore.getState().doc.activeSheetId;
    const viewId = useDocumentStore.getState().doc.activeViewId;

    store.applyTitleBlockTemplate(
      sheetId,
      {
        ...BUILTIN_TITLE_BLOCK_PRESETS[0],
        vectorLogoPaths: ["M 0 0 L 10 0 L 10 5 L 0 5 Z"],
        logoViewBox: [0, 0, 10, 5],
      },
      false
    );
    store.addGdtFrame({
      id: "gdt-exp-1",
      viewId,
      layerId: 0,
      characteristic: "perpendicularity",
      toleranceMm: 0.1,
      datums: ["A"],
      positionMm: { x: 50, y: 50 },
    });
    store.upsertRevisionTable({
      id: "rev-exp-1",
      sheetId,
      originMm: { x: 25, y: 500 },
      rows: [{ rev: "A", date: "2026-12-27", author: "QA", description: "Release" }],
    });

    const payload = buildExportOverlayPayload(useDocumentStore.getState().doc, {
      mode: "sheet",
      activeSheetId: sheetId,
      activeViewId: viewId,
      modelBbox2d: [0, 0, 1000, 500],
    });
    expect(payload.sheet).toBeDefined();
    expect(payload.polylines.length).toBeGreaterThan(0);
    expect(payload.texts.some((t) => t.text.includes("0.10"))).toBe(true);
    expect(payload.texts.some((t) => t.text === "Release")).toBe(true);

    // Confirm viewportStore default theme and initial workspaceMode invariant
    expect(useViewportStore.getState().uiTheme).toBe("light");
  });
});
