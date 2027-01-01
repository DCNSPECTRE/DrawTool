import { beforeEach, describe, expect, it } from "vitest";
import {
  buildBomTableGrid,
  buildGeneralTableGrid,
  buildHoleTableGrid,
  buildRevisionTableGrid,
} from "@/engine/annotationSymbols";
import { resolveEffectiveProjectionParams } from "@/engine/derivedViewGeometry";
import { resolveDimensionTextAngleDeg } from "@/engine/dimensionGeometry";
import { buildExportOverlayPayload } from "@/engine/exportPayloadBuilder";
import { geometryStore } from "@/engine/geometryStore";
import {
  modelToSheetPoint,
  rotatePointAround,
  sheetToModelPoint,
} from "@/engine/sheetLayout";
import { getSpatialIndexForView, spatialIndex } from "@/engine/spatialIndex";
import {
  computeAutoFitColumnWidths,
  computeColumnDividerResize,
  computeTableFrameResize,
  scaleColumnWidthsToTotal,
} from "@/engine/tableResize";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import { DetailViewTool } from "@/tools/derivedViewTools";
import type { DrawingView } from "@/types/cad";
import type { ToolContext } from "@/types/tools";

describe("Phase 9: Dimension text orientation & flip", () => {
  it("normalizes dimension text upright on rotated views and supports Flip 180°, horizontal/vertical, and offset", () => {
    expect(resolveDimensionTextAngleDeg(0, 180)).toBe(0);
    expect(resolveDimensionTextAngleDeg(0, 90)).toBe(90);
    expect(resolveDimensionTextAngleDeg(0, 270)).toBe(90);
    expect(resolveDimensionTextAngleDeg(45, 180)).toBe(45);
    expect(resolveDimensionTextAngleDeg(0, 0, { textFlipped: true })).toBe(180);
    expect(resolveDimensionTextAngleDeg(0, 180, { textFlipped: true })).toBe(180);
    expect(resolveDimensionTextAngleDeg(0, 90, { textFlipped: true })).toBe(-90);
    expect(resolveDimensionTextAngleDeg(35, 40, { textOrientation: "horizontal" })).toBe(0);
    expect(
      resolveDimensionTextAngleDeg(35, 40, { textOrientation: "horizontal", textFlipped: true })
    ).toBe(180);
    expect(resolveDimensionTextAngleDeg(35, 40, { textOrientation: "vertical" })).toBe(90);
    expect(
      resolveDimensionTextAngleDeg(35, 40, { textOrientation: "vertical", textFlipped: true })
    ).toBe(-90);
    expect(resolveDimensionTextAngleDeg(0, 180, { textRotationOffsetDeg: 30 })).toBe(30);
    expect(
      resolveDimensionTextAngleDeg(0, 180, { textFlipped: true, textRotationOffsetDeg: 90 })
    ).toBe(-90);
  });

  it("exports auto-upright and flipped dimension text angles on a 180° rotated view", () => {
    useDocumentStore.getState().resetForTests();
    const ds = useDocumentStore.getState();
    const viewId = ds.doc.activeViewId;
    ds.updateView(viewId, { rotationDeg: 180 });
    ds.addDimension({
      id: "dim-upright",
      viewId,
      layerId: 0,
      kind: "linear",
      anchorsMm: [{ x: 0, y: 0 }, { x: 1000, y: 0 }],
      textPositionMm: { x: 500, y: 200 },
      measuredValueMm: 1000,
    });
    ds.addDimension({
      id: "dim-flipped",
      viewId,
      layerId: 0,
      kind: "linear",
      anchorsMm: [{ x: 0, y: 0 }, { x: 1000, y: 0 }],
      textPositionMm: { x: 500, y: 400 },
      measuredValueMm: 1000,
      textFlipped: true,
    });

    const payload = buildExportOverlayPayload(useDocumentStore.getState().doc, {
      mode: "sheet",
      activeViewId: viewId,
      activeSheetId: ds.doc.activeSheetId,
    });
    const uprightText = payload.texts.find((t) => Math.abs(t.rotationDeg) < 1e-6 && t.text.includes("1000"));
    const flippedText = payload.texts.find((t) => Math.abs(Math.abs(t.rotationDeg) - 180) < 1e-6 && t.text.includes("1000"));
    expect(uprightText).toBeDefined();
    expect(flippedText).toBeDefined();
  });
});

describe("Phase 9: OSNAP isolation & rotated coordinate round-trips", () => {
  beforeEach(() => {
    useViewportStore.getState().resetForTests();
    geometryStore.clearForTests();
  });

  it("returns an empty spatial index for missing/unprojected views instead of global spatialIndex", () => {
    spatialIndex.rebuild({
      viewId: 1,
      segmentCount: 1,
      originXMm: 0,
      originYMm: 0,
      bbox2d: [0, 0, 100, 0],
      coordsMm: new Float64Array([0, 0, 100, 0]),
      rgba: new Uint32Array([0xffffffff]),
      layerIds: new Uint32Array([0]),
      entityIds: new Uint32Array([1]),
      styleFlags: new Uint32Array([0]),
      revision: 1,
    });
    expect(spatialIndex.findSnap({ x: 0, y: 0 }, 10)).not.toBeNull();
    const emptyIdx = getSpatialIndexForView(999, undefined);
    expect(emptyIdx.size).toBe(0);
    expect(emptyIdx.findSnap({ x: 0, y: 0 }, 10)).toBeNull();
  });

  it("round-trips modelToSheetPoint/sheetToModelPoint and Model-mode rotatePointAround across angles", () => {
    const vt = { originMm: { x: 185.5, y: 120.25 }, scale: 0.04 };
    const pivot = { x: 12000, y: 6000 };
    const sample = { x: 14567.8, y: 4231.9 };
    for (const deg of [0, 90, 180, 270, 37]) {
      const sheetPt = modelToSheetPoint(sample, vt, pivot, deg);
      const back = sheetToModelPoint(sheetPt, vt, pivot, deg);
      expect(Math.hypot(back.x - sample.x, back.y - sample.y)).toBeLessThan(1e-6);

      const fwd = rotatePointAround(sample, pivot, deg);
      const inv = rotatePointAround(fwd, pivot, -deg);
      expect(Math.hypot(inv.x - sample.x, inv.y - sample.y)).toBeLessThan(1e-6);
    }
  });

  it("tracks activeSnapViewId and clears it on tool switch and snap toggle off", () => {
    const vp = useViewportStore.getState();
    vp.setCursorMm(
      { x: 10, y: 20 },
      { kind: "endpoint", pointMm: { x: 10, y: 20 }, segmentIndex: 0, entityId: 1, distanceMm: 0 },
      42
    );
    expect(useViewportStore.getState().activeSnapViewId).toBe(42);
    vp.setActiveTool("sketch_line");
    expect(useViewportStore.getState().activeSnap).toBeNull();
    expect(useViewportStore.getState().activeSnapViewId).toBeNull();

    vp.setCursorMm(
      { x: 10, y: 20 },
      { kind: "endpoint", pointMm: { x: 10, y: 20 }, segmentIndex: 0, entityId: 1, distanceMm: 0 },
      7
    );
    expect(useViewportStore.getState().activeSnapViewId).toBe(7);
    vp.toggleSnap(); // off
    expect(useViewportStore.getState().snapEnabled).toBe(false);
    expect(useViewportStore.getState().activeSnapViewId).toBeNull();
  });
});

describe("Phase 9: Detail view inheritance & combined projection", () => {
  beforeEach(() => {
    useDocumentStore.getState().resetForTests();
    useViewportStore.getState().resetForTests();
    geometryStore.clearForTests();
  });

  it("DetailViewTool captures parent on Click 1 and inherits rotationDeg and break intervals", () => {
    const ds = useDocumentStore.getState();
    const parentId = ds.doc.activeViewId;
    ds.updateView(parentId, {
      rotationDeg: 180,
      breakAxis: "x",
      breakIntervals: [{ startMm: 1000, endMm: 2000 }],
      breakGapMm: 10,
    });
    const created: Array<Omit<DrawingView, "id">> = [];
    const ctx: ToolContext = {
      setMeasuredDistanceMm: () => {},
      selectEntity: () => {},
      hitTestEntity: () => null,
      getActiveViewId: () => parentId,
      getActiveSheetId: () => ds.doc.activeSheetId,
      getWorkspaceMode: () => "model",
      createDerivedView: (v) => {
        created.push(v);
        return 99;
      },
    };
    const tool = new DetailViewTool();
    tool.onActivate(ctx);
    tool.onPointerDown(
      { worldMm: { x: 500, y: 500 }, screenX: 0, screenY: 0, button: 0, shiftKey: false, ctrlKey: false, metaKey: false },
      ctx
    );
    // Simulate active view changing before click 2 — DetailViewTool must still bind Click 1 parent
    const otherCtx: ToolContext = { ...ctx, getActiveViewId: () => 999 };
    tool.onPointerDown(
      { worldMm: { x: 800, y: 500 }, screenX: 10, screenY: 0, button: 0, shiftKey: false, ctrlKey: false, metaKey: false },
      otherCtx
    );
    expect(created).toHaveLength(1);
    expect(created[0].parentViewId).toBe(parentId);
    expect(created[0].rotationDeg).toBe(180);
    expect(created[0].breakAxis).toBe("x");
    expect(created[0].breakIntervals).toEqual([{ startMm: 1000, endMm: 2000 }]);
    expect(created[0].breakGapMm).toBe(10);
  });

  it("resolveEffectiveProjectionParams inherits section cutting plane + grandparent viewMatrix for Detail-of-Section", () => {
    const baseMat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const secMat = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1];
    const base: DrawingView = {
      id: 1,
      sheetId: "sheet-1",
      name: "Top",
      kind: "orthographic",
      projectionTier: "FastPreview",
      scale: 0.01,
      originMm: { x: 0, y: 0 },
      viewMatrix: baseMat,
      zCut: { enabled: false, zMinMm: 0, zMaxMm: 1000, cutFillHatchPattern: "ANSI31", cutFillRgba: 0xff94a3b8 },
    };
    const sec: DrawingView = {
      id: 2,
      sheetId: "sheet-1",
      name: "Section A-A",
      kind: "section_full",
      parentViewId: 1,
      projectionTier: "FastPreview",
      scale: 0.01,
      originMm: { x: 0, y: 0 },
      viewMatrix: secMat,
      cuttingPlanePolyline: [{ x: 0, y: 12000 }, { x: 48000, y: 12000 }],
      sectionFlip: true,
      sectionDepthMm: 5000,
      zCut: { ...base.zCut },
    };
    const det: DrawingView = {
      id: 3,
      sheetId: "sheet-1",
      name: "Detail B",
      kind: "detail",
      parentViewId: 2,
      projectionTier: "FastPreview",
      scale: 0.02,
      originMm: { x: 0, y: 0 },
      viewMatrix: secMat,
      detailCenterMm: { x: 24000, y: 2000 },
      detailRadiusMm: 5000,
      zCut: { ...base.zCut },
    };

    const secSnap = geometryStore.loadDemoProjectionForView(sec, base, [base, sec]);
    expect(secSnap.segmentCount).toBeGreaterThan(0);
    const detCenter = {
      x: 0.5 * (secSnap.bbox2d[0] + secSnap.bbox2d[2]),
      y: 0.5 * (secSnap.bbox2d[1] + secSnap.bbox2d[3]),
    };
    const detWithCenter: DrawingView = { ...det, detailCenterMm: detCenter };

    const eff = resolveEffectiveProjectionParams(detWithCenter, [base, sec, detWithCenter]);
    expect(eff.sectionKind).toBe("section_full");
    expect(eff.cuttingPlanePolyline).toEqual(sec.cuttingPlanePolyline);
    expect(eff.sectionParentMatrix).toEqual(baseMat);
    expect(eff.sectionFlip).toBe(true);
    expect(eff.sectionDepthMm).toBe(5000);

    const detSnap = geometryStore.loadDemoProjectionForView(detWithCenter, sec, [base, sec, detWithCenter]);
    expect(detSnap.segmentCount).toBeGreaterThan(0);
    for (let i = 0; i < detSnap.segmentCount; i++) {
      const c = i * 4;
      expect(
        Math.hypot(detSnap.coordsMm[c] - detCenter.x, detSnap.coordsMm[c + 1] - detCenter.y)
      ).toBeLessThanOrEqual(detWithCenter.detailRadiusMm! + 1);
      expect(
        Math.hypot(detSnap.coordsMm[c + 2] - detCenter.x, detSnap.coordsMm[c + 3] - detCenter.y)
      ).toBeLessThanOrEqual(detWithCenter.detailRadiusMm! + 1);
    }

    // Detail-of-Break in demo mode clips in compressed coordinates
    const brk: DrawingView = {
      ...base,
      id: 4,
      breakAxis: "x",
      breakIntervals: [{ startMm: 10000, endMm: 30000 }],
      breakGapMm: 1000,
    };
    const brkSnap = geometryStore.loadDemoProjectionForView(brk, undefined, [brk]);
    expect(brkSnap.segmentCount).toBeGreaterThan(0);
    const detBrk: DrawingView = {
      ...det,
      id: 5,
      parentViewId: 4,
      viewMatrix: baseMat,
      detailCenterMm: { x: brkSnap.bbox2d[2] - 2000, y: 8000 },
      detailRadiusMm: 5000,
    };
    const detBrkSnap = geometryStore.loadDemoProjectionForView(detBrk, brk, [brk, detBrk]);
    expect(detBrkSnap.segmentCount).toBeGreaterThan(0);
    for (let i = 0; i < detBrkSnap.segmentCount; i++) {
      const c = i * 4;
      expect(
        Math.hypot(detBrkSnap.coordsMm[c] - detBrk.detailCenterMm!.x, detBrkSnap.coordsMm[c + 1] - detBrk.detailCenterMm!.y)
      ).toBeLessThanOrEqual(detBrk.detailRadiusMm! + 1);
    }
  });
});

describe("Phase 9: Adjustable table resizing, exports, and undo/redo", () => {
  beforeEach(() => {
    useDocumentStore.getState().resetForTests();
  });

  it("scales columns/rows accurately for corner and edge handles while anchoring opposite edge", () => {
    const base = {
      baseOriginMm: { x: 20, y: 30 },
      baseColWidthsMm: [20, 40],
      baseTotalHeightMm: 26,
      baseRowHeightMm: 6.5,
      effectiveRowSlots: 4,
      fixedHeightMm: 0,
    };

    const se = computeTableFrameResize({ ...base, handle: "se", dxSheetMm: 30, dySheetMm: -6 });
    expect(se.colWidthsMm.reduce((a, b) => a + b, 0)).toBeCloseTo(90, 1);
    expect(se.originMm.x).toBe(20);
    expect(se.rowHeightMm).toBeCloseTo(8, 2);
    expect(se.originMm.y).toBeCloseTo(24, 1);

    const nw = computeTableFrameResize({ ...base, handle: "nw", dxSheetMm: -15, dySheetMm: 8 });
    expect(nw.colWidthsMm.reduce((a, b) => a + b, 0)).toBeCloseTo(75, 1);
    expect(nw.originMm.x).toBeCloseTo(5, 1);
    expect(nw.originMm.y).toBe(30);
    expect(nw.rowHeightMm).toBeCloseTo(8.5, 2);

    const eClamped = computeTableFrameResize({ ...base, handle: "e", dxSheetMm: -500, dySheetMm: 0 });
    expect(eClamped.colWidthsMm).toEqual([8, 8]);
    const sClamped = computeTableFrameResize({ ...base, handle: "s", dxSheetMm: 0, dySheetMm: 500 });
    expect(sClamped.rowHeightMm).toBe(4);
  });

  it("resizes individual columns, supports Shift keepTotalWidth, scales total width, and auto-fits", () => {
    expect(
      computeColumnDividerResize({ colIndex: 0, baseColWidthsMm: [20, 40], dxSheetMm: 10, keepTotalWidth: false })
    ).toEqual([30, 40]);

    const keep = computeColumnDividerResize({
      colIndex: 0,
      baseColWidthsMm: [20, 40],
      dxSheetMm: 10,
      keepTotalWidth: true,
    });
    expect(keep).toEqual([30, 30]);
    expect(keep[0] + keep[1]).toBe(60);

    expect(scaleColumnWidthsToTotal([20, 40], 120)).toEqual([40, 80]);

    const fitted = computeAutoFitColumnWidths(["ID", "LONG DESCRIPTION"], [["1", "Super detailed pipe assembly spec"]]);
    expect(fitted[1]).toBeGreaterThan(fitted[0]);
    expect(fitted[0]).toBeGreaterThanOrEqual(10);
  });

  it("honors custom colWidthsMm and rowHeightMm in grid builders, exports, and undo/redo", () => {
    const ds = useDocumentStore.getState();
    const sheetId = ds.doc.activeSheetId;
    ds.upsertCustomTable({
      id: "ct-9",
      sheetId,
      title: "Routes",
      originMm: { x: 10, y: 10 },
      columns: [
        { id: "c1", header: "A", widthMm: 20 },
        { id: "c2", header: "B", widthMm: 30 },
      ],
      rows: [["r1", "r2"]],
      rowHeightMm: 6,
    });
    ds.upsertBomTable({
      id: "bom-9",
      sheetId,
      originMm: { x: 10, y: 60 },
      columnWidthsMm: [18, 40, 60, 32, 16, 22],
      rowHeightMm: 9,
      rows: [
        { itemNumber: 1, xcafNodeId: 1, partNumber: "P1", description: "Pipe", material: "SS316", quantity: 2, massKg: 4.5, customProperties: {} },
      ],
    });
    ds.upsertGeneralTable({
      id: "gt-9",
      sheetId,
      title: "Notes",
      originMm: { x: 10, y: 100 },
      headers: ["K", "V"],
      rows: [["1", "2"]],
      colWidthsMm: [25, 55],
      rowHeightMm: 8,
    });
    ds.upsertRevisionTable({
      id: "rt-9",
      sheetId,
      originMm: { x: 10, y: 140 },
      rows: [{ rev: "A", date: "2026-12-31", author: "QA", description: "Init" }],
      colWidthsMm: [18, 30, 30, 90],
      rowHeightMm: 8.5,
    });
    ds.upsertHoleTable({
      id: "ht-9",
      viewId: ds.doc.activeViewId,
      originMm: { x: 10, y: 180 },
      rows: [{ tag: "H1", xMm: 10, yMm: 20, diameterMm: 8, depthMm: null }],
      colWidthsMm: [20, 24, 24, 28, 24, 34],
      rowHeightMm: 7.5,
    });

    const curDoc = useDocumentStore.getState().doc;
    expect(buildBomTableGrid(curDoc.bomTables[0]).rowHeight).toBe(9);
    expect(buildBomTableGrid(curDoc.bomTables[0]).width).toBe(188);
    expect(buildGeneralTableGrid(curDoc.generalTables![0]).width).toBe(80);
    expect(buildRevisionTableGrid(curDoc.revisionTables![0]).width).toBe(168);
    expect(buildRevisionTableGrid(curDoc.revisionTables![0]).rowHeight).toBe(8.5);
    expect(buildHoleTableGrid(curDoc.holeTables![0]).width).toBe(154);
    expect(buildHoleTableGrid(curDoc.holeTables![0]).rowHeight).toBe(7.5);

    const payload = buildExportOverlayPayload(curDoc, { mode: "sheet", activeSheetId: sheetId });
    expect(payload.polylines.length).toBeGreaterThan(5);

    // Undo / redo custom table resize
    ds.updateCustomTable("ct-9", {
      columns: [
        { id: "c1", header: "A", widthMm: 45 },
        { id: "c2", header: "B", widthMm: 65 },
      ],
      rowHeightMm: 10,
    });
    expect(useDocumentStore.getState().doc.customTables[0].rowHeightMm).toBe(10);
    ds.undo();
    expect(useDocumentStore.getState().doc.customTables[0].rowHeightMm).toBe(6);
    expect(useDocumentStore.getState().doc.customTables[0].columns[0].widthMm).toBe(20);
    ds.redo();
    expect(useDocumentStore.getState().doc.customTables[0].rowHeightMm).toBe(10);
    expect(useDocumentStore.getState().doc.customTables[0].columns[0].widthMm).toBe(45);
  });
});
