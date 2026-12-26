import { describe, expect, it, vi } from "vitest";
import { generateAutoLayersFromXcaf } from "@/engine/autoLayering";
import {
  buildDimensionGeometry,
  computeTrueDistanceAcrossBreaks,
  fitCircleFrom3Points,
  formatDimensionLabel,
} from "@/engine/dimensionGeometry";
import { generateHatchLines, MAX_HATCH_SEGMENTS } from "@/engine/hatchGeometry";
import { computeSheetLayout } from "@/engine/sheetLayout";
import { SpatialIndex } from "@/engine/spatialIndex";
import { formatScaleRatio, STANDARD_VIEW_PRESETS } from "@/engine/viewPresets";
import {
  AngularDimensionTool,
  BaselineDimensionTool,
  LinearDimensionTool,
  OrdinateDimensionTool,
} from "@/tools/dimensionTools";
import {
  SketchCircleTool,
  SketchHatchTool,
  SketchLineTool,
} from "@/tools/sketchTools";
import { PAPER_DIMENSIONS_MM, type DimensionEntity, type DrawingSheet, type SketchEntity } from "@/types/cad";
import type { ToolContext } from "@/types/tools";

function makeMockCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    setMeasuredDistanceMm: vi.fn(),
    selectEntity: vi.fn(),
    hitTestEntity: vi.fn(() => null),
    getActiveLayerId: () => 2,
    getActiveViewId: () => 1,
    getActiveSheetId: () => "sheet-1",
    getPxPerMm: () => 0.1,
    addSketchEntity: vi.fn(),
    addHatchRegion: vi.fn(),
    addDimension: vi.fn(),
    requestRender: vi.fn(),
    ...overrides,
  };
}

describe("Phase 2A & 2B engines and tools", () => {
  it("STANDARD_VIEW_PRESETS are right-handed orthonormal 4x4 matrices", () => {
    for (const [key, preset] of Object.entries(STANDARD_VIEW_PRESETS)) {
      const m = preset.matrix;
      expect(m, key).toHaveLength(16);
      const u = [m[0], m[1], m[2]];
      const v = [m[4], m[5], m[6]];
      const w = [m[8], m[9], m[10]];
      const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      expect(dot(u, u)).toBeCloseTo(1, 6);
      expect(dot(v, v)).toBeCloseTo(1, 6);
      expect(dot(w, w)).toBeCloseTo(1, 6);
      expect(dot(u, v)).toBeCloseTo(0, 6);
      expect(dot(u, w)).toBeCloseTo(0, 6);
      expect(dot(v, w)).toBeCloseTo(0, 6);
      // det(R) = u . (v x w) === +1
      const det =
        u[0] * (v[1] * w[2] - v[2] * w[1]) -
        u[1] * (v[0] * w[2] - v[2] * w[0]) +
        u[2] * (v[0] * w[1] - v[1] * w[0]);
      expect(det, key).toBeCloseTo(1, 6);
    }
    expect(formatScaleRatio(0.01)).toBe("1:100");
    expect(formatScaleRatio(0.5)).toBe("1:2");
    expect(formatScaleRatio(1)).toBe("1:1");
    expect(formatScaleRatio(2)).toBe("2:1");
  });

  it("generateAutoLayersFromXcaf groups leaf nodes by named layer and RGB", () => {
    const result = generateAutoLayersFromXcaf([
      { nodeId: 1, parentId: null, name: "Root", layer: "0", rgba: 0xffffffff, isAssembly: true, suppressed: false, instanceCount: 0 },
      { nodeId: 2, parentId: 1, name: "Col_1", layer: "0", rgba: 0xff2244dd, isAssembly: false, suppressed: false, instanceCount: 1 },
      { nodeId: 3, parentId: 1, name: "Col_2", layer: "0", rgba: 0xff2244dd, isAssembly: false, suppressed: false, instanceCount: 1 },
      { nodeId: 4, parentId: 1, name: "Pipe", layer: "Utilities", rgba: 0xff22aa22, isAssembly: false, suppressed: false, instanceCount: 1 },
    ]);
    expect(Object.keys(result.layers)).toHaveLength(3); // 0 + 1 RGB + 1 named
    expect(result.nodeLayerMap.get(2)).toBe(result.nodeLayerMap.get(3));
    expect(result.nodeLayerMap.get(2)).not.toBe(result.nodeLayerMap.get(4));
  });

  it("SpatialIndex filters hiddenEntityIds, honors osnapModes, and snaps to circle center", () => {
    const idx = new SpatialIndex();
    idx.rebuild({
      segmentCount: 1,
      originXMm: 50,
      originYMm: 0,
      bbox2d: [0, 0, 100, 10],
      coordsMm: new Float64Array([0, 0, 100, 0]),
      rgba: new Uint32Array([0xffffffff]),
      layerIds: new Uint32Array([0]),
      entityIds: new Uint32Array([42]),
      styleFlags: new Uint32Array([0]),
      revision: 1,
    });

    expect(idx.hitTest({ x: 0, y: 0 }, 5, new Set([0]))).toBe(42);
    expect(idx.hitTest({ x: 0, y: 0 }, 5, new Set([0]), new Set([42]))).toBeNull();

    // Disable endpoint snapping -> should pick midpoint
    const mid = idx.findSnap({ x: 50, y: 1 }, 5, new Set([0]), {
      osnapModes: { endpoint: false, midpoint: true, nearest: true },
    });
    expect(mid?.kind).toBe("midpoint");

    const sketch: SketchEntity[] = [
      { kind: "circle", id: "c1", layerId: 0, center: { x: 250, y: 250 }, radiusMm: 40 },
    ];
    const centerSnap = idx.findSnap({ x: 252, y: 249 }, 10, new Set([0]), {
      sketchEntities: sketch,
      osnapModes: { center: true },
    });
    expect(centerSnap?.kind).toBe("center");
    expect(centerSnap?.pointMm).toEqual({ x: 250, y: 250 });
  });

  it("dimensionGeometry builds all dimension kinds and uncompresses break views", () => {
    const trueDist = computeTrueDistanceAcrossBreaks(
      { x: 0, y: 0 },
      { x: 5200, y: 0 },
      { breakAxis: "x", breakIntervals: [{ startMm: 2500, endMm: 7500 }], breakGapMm: 200 }
    );
    expect(trueDist).toBeCloseTo(10000, 4);

    const circle = fitCircleFrom3Points({ x: 10, y: 0 }, { x: 0, y: 10 }, { x: -10, y: 0 });
    expect(circle?.center.x).toBeCloseTo(0, 6);
    expect(circle?.center.y).toBeCloseTo(0, 6);
    expect(circle?.radiusMm).toBeCloseTo(10, 6);

    const base: DimensionEntity = {
      id: "d1",
      viewId: 1,
      layerId: 0,
      kind: "linear",
      anchorsMm: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
      textPositionMm: { x: 50, y: 20 },
      measuredValueMm: 100,
      toleranceUpperMm: 0.5,
      toleranceLowerMm: 0.5,
      precision: 1,
    };
    expect(formatDimensionLabel(base)).toBe("100.0 ±0.5");
    expect(buildDimensionGeometry(base).lines).toHaveLength(3);
    expect(buildDimensionGeometry({ ...base, kind: "baseline", baselineOriginMm: { x: -10, y: 0 } }).lines).toHaveLength(3);
    expect(buildDimensionGeometry({ ...base, kind: "ordinate", anchorsMm: [{ x: 50, y: 10 }] }).lines).toHaveLength(2);
    expect(
      buildDimensionGeometry({
        ...base,
        kind: "angular",
        anchorsMm: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 0, y: 20 }],
        angleDeg: 90,
      }).arcs
    ).toHaveLength(1);
    expect(buildDimensionGeometry({ ...base, kind: "radial", radiusMm: 15 }).text.value).toContain("R15.0");
    expect(buildDimensionGeometry({ ...base, kind: "diameter", radiusMm: 15 }).text.value).toContain("Ø30.0");
  });

  it("generateHatchLines handles ANSI31/ANSI32 and caps segment count safely", () => {
    const square = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ];
    expect(generateHatchLines(square, "SOLID", 1, 45)).toHaveLength(0);
    const ansi31 = generateHatchLines(square, "ANSI31", 2, 45);
    const ansi32 = generateHatchLines(square, "ANSI32", 2, 45);
    expect(ansi31.length).toBeGreaterThan(5);
    expect(ansi32.length).toBeGreaterThan(ansi31.length);

    const tiny = generateHatchLines(square, "CONCRETE", 0.01, 45);
    expect(tiny.length).toBeLessThanOrEqual(MAX_HATCH_SEGMENTS);
  });

  it("computeSheetLayout supports ISO/ANSI/ARCH dimensions and resolves dynamic tokens", () => {
    const docMeta = {
      projectName: "Refinery North",
      author: "A. Engineer",
      revision: "C",
      documentDateIso: "2026-12-26",
    };
    const makeSheet = (std: DrawingSheet["paperStandard"]): DrawingSheet => ({
      id: "s1",
      number: "A-101",
      name: "Plan",
      paperStandard: std,
      widthMm: PAPER_DIMENSIONS_MM[std].widthMm,
      heightMm: PAPER_DIMENSIONS_MM[std].heightMm,
      titleBlock: {
        id: "tb",
        name: "Std",
        borderZoneGrid: true,
        zoneColumns: 8,
        zoneRows: 6,
        vectorLogoPaths: [],
        fields: [
          { key: "p", templateText: "{{project.name}}", xMm: 0, yMm: 0, fontSizeMm: 5 },
          { key: "s", templateText: "{{sheet.number}} {{scale}} {{date}} {{author}} R{{revision}}", xMm: 0, yMm: 0, fontSizeMm: 3.5 },
        ],
      },
    });
    for (const std of ["ISO_A1", "ANSI_D", "ARCH_D"] as const) {
      const layout = computeSheetLayout(makeSheet(std), docMeta, { scale: 0.02 });
      expect(layout.outerRect.width).toBeCloseTo(PAPER_DIMENSIONS_MM[std].widthMm, 2);
      expect(layout.zoneLabels.length).toBe(28); // (8 + 6) * 2
      expect(layout.titleBlockTexts[0].text).toBe("Refinery North");
      expect(layout.titleBlockTexts[1].text).toBe("A-101 1:50 2026-12-26 A. Engineer RC");
    }
  });

  it("sketch and dimension tools commit entities via ToolContext", () => {
    const ctx = makeMockCtx();
    const click = (x: number, y: number) => ({
      worldMm: { x, y },
      screenX: x,
      screenY: y,
      button: 0,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
    });

    const line = new SketchLineTool();
    line.onPointerDown(click(0, 0), ctx);
    line.onPointerDown(click(100, 0), ctx);
    expect(ctx.addSketchEntity).toHaveBeenCalledTimes(1);

    const circ = new SketchCircleTool();
    circ.onPointerDown(click(10, 10), ctx);
    circ.onPointerDown(click(35, 10), ctx);
    expect(ctx.addSketchEntity).toHaveBeenCalledTimes(2);

    const hatch = new SketchHatchTool();
    hatch.onPointerDown(click(0, 0), ctx);
    hatch.onPointerDown(click(50, 0), ctx);
    hatch.onPointerDown(click(50, 50), ctx);
    hatch.onKeyDown({ key: "Enter", shiftKey: false, ctrlKey: false, metaKey: false, altKey: false }, ctx);
    expect(ctx.addHatchRegion).toHaveBeenCalledTimes(1);

    const linDim = new LinearDimensionTool();
    linDim.onPointerDown(click(0, 0), ctx);
    linDim.onPointerDown(click(200, 0), ctx);
    linDim.onPointerDown(click(100, 20), ctx);
    expect(ctx.addDimension).toHaveBeenCalledTimes(1);

    const baseDim = new BaselineDimensionTool();
    baseDim.onPointerDown(click(0, 0), ctx);
    baseDim.onPointerDown(click(100, 0), ctx);
    baseDim.onPointerDown(click(250, 0), ctx);
    expect(ctx.addDimension).toHaveBeenCalledTimes(3);

    const ordDim = new OrdinateDimensionTool();
    ordDim.onPointerDown(click(0, 0), ctx);
    ordDim.onPointerDown(click(150, 80), ctx);
    ordDim.onPointerDown(click(150, 150), ctx);
    expect(ctx.addDimension).toHaveBeenCalledTimes(4);

    const angDim = new AngularDimensionTool();
    angDim.onPointerDown(click(0, 0), ctx);
    angDim.onPointerDown(click(100, 0), ctx);
    angDim.onPointerDown(click(0, 100), ctx);
    angDim.onPointerDown(click(30, 30), ctx);
    expect(ctx.addDimension).toHaveBeenCalledTimes(5);
  });
});
