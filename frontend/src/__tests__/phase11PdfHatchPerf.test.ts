import { describe, expect, it } from "vitest";
import { buildExportOverlayPayload } from "@/engine/exportPayloadBuilder";
import { generateHatchLines } from "@/engine/hatchGeometry";
import { geometryStore } from "@/engine/geometryStore";
import { buildEdrawSavePayload } from "@/engine/projectSerializer";
import { decodeShadeBuffer, encodeShadeBuffer, type ShadedMesh2D } from "@/engine/shadeDecoder";
import {
  parseTitleBlockTemplate,
  serializeTitleBlockTemplate,
} from "@/engine/titleBlockEngine";
import {
  clearSpatialIndexCache,
  deleteSpatialIndexForView,
  getSpatialIndexForView,
} from "@/engine/spatialIndex";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import { SketchHatchTool } from "@/tools/sketchTools";
import type { HatchRegion, Point2DMm, XcafTreeNode } from "@/types/cad";
import type { ToolContext } from "@/types/tools";

function rectBoundary(x: number, y: number, w: number, h: number): Point2DMm[] {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

describe("Phase 11 — PDF export, Hatch geometry/routing & 250MB Perf Sweep", () => {
  it("handles finite guards, tiny region fallback, ANSI32/CONCRETE budgets, and ISO_STEEL pair spacing", () => {
    const sq = rectBoundary(0, 0, 20, 20);
    // NaN/Infinity inputs fall back cleanly without throwing or returning empty
    const nanLines = generateHatchLines(sq, "ANSI31", Number.NaN, Number.POSITIVE_INFINITY);
    expect(nanLines.length).toBeGreaterThan(0);
    for (const s of nanLines) {
      expect(Number.isFinite(s.p0.x)).toBe(true);
      expect(Number.isFinite(s.p1.y)).toBe(true);
    }

    // Tiny region smaller than spacing produces centered fallback scanline
    const tiny = rectBoundary(0, 0, 0.5, 0.5);
    const tinyLines = generateHatchLines(tiny, "ANSI31", 10, 0);
    expect(tinyLines.length).toBeGreaterThanOrEqual(1);

    // ANSI32 splits budget so both perpendicular passes appear even on huge regions
    const huge = rectBoundary(0, 0, 5000, 5000);
    const ansi32 = generateHatchLines(huge, "ANSI32", 0.2, 0);
    const hasHoriz = ansi32.some((s) => Math.abs(s.p0.y - s.p1.y) < 1e-3);
    const hasVert = ansi32.some((s) => Math.abs(s.p0.x - s.p1.x) < 1e-3);
    expect(hasHoriz).toBe(true);
    expect(hasVert).toBe(true);

    // CONCRETE emits segments within budget on huge regions
    const concrete = generateHatchLines(huge, "CONCRETE", 0.2, 45);
    expect(concrete.length).toBeGreaterThan(0);

    // ISO_STEEL scales pair offset with clamped spacing on large regions
    const largeSteel = generateHatchLines(rectBoundary(0, 0, 4000, 4000), "ISO_STEEL", 1, 0);
    expect(largeSteel.length).toBeGreaterThanOrEqual(2);
    const distinctYs = Array.from(new Set(largeSteel.map((s) => Number(s.p0.y.toFixed(3))))).sort(
      (a, b) => a - b
    );
    expect(distinctYs.length).toBeGreaterThanOrEqual(2);
    expect(distinctYs[1] - distinctYs[0]).toBeGreaterThan(0.5);
  });

  it("commits sheet-space SketchHatchTool regions with ABGR default fill color 0xffb8a394", () => {
    const committed: HatchRegion[] = [];
    const ctx: ToolContext = {
      setMeasuredDistanceMm: () => {},
      selectEntity: () => {},
      hitTestEntity: () => null,
      getWorkspaceMode: () => "sheet",
      getActiveSheetId: () => "sheet-1",
      getActiveLayerId: () => 0,
      getPxPerMm: () => 1,
      addHatchRegion: (h) => committed.push(h),
    };
    const tool = new SketchHatchTool();
    tool.onActivate?.(ctx);
    const click = (x: number, y: number) => {
      tool.onPointerDown?.(
        {
          worldMm: { x, y },
          sheetMm: { x, y },
          inSheetSpace: true,
          screenX: x,
          screenY: y,
          button: 0,
          shiftKey: false,
          ctrlKey: false,
          metaKey: false,
        },
        ctx
      );
    };
    click(10, 10);
    click(40, 10);
    click(40, 30);
    tool.onKeyDown?.(
      {
        key: "Enter",
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
      },
      ctx
    );

    expect(committed.length).toBe(1);
    expect(committed[0].space).toBe("sheet");
    expect(committed[0].viewId).toBeUndefined();
    expect(committed[0].rgba).toBe(0xffb8a394);
  });

  it("syncs activeViewId on setActiveSheet/addSheet and prunes/restores orphaned hatches on deleteView/deleteSheet", () => {
    const store = useDocumentStore.getState();
    store.resetForTests();
    const sheet1Id = useDocumentStore.getState().doc.activeSheetId;
    const view1Id = useDocumentStore.getState().doc.activeViewId;

    const sheet2Id = useDocumentStore.getState().addSheet("Sheet 2");
    expect(useDocumentStore.getState().doc.activeSheetId).toBe(sheet2Id);

    // Add a hatch on sheet 1 attached to view1
    useDocumentStore.getState().setActiveSheet(sheet1Id);
    expect(useDocumentStore.getState().doc.activeViewId).toBe(view1Id);
    const h1: HatchRegion = {
      id: "h-v1",
      boundary: rectBoundary(0, 0, 20, 20),
      pattern: "ANSI31",
      scale: 1,
      angleDeg: 45,
      rgba: 0xffb8a394,
      layerId: 0,
      sheetId: sheet1Id,
      viewId: view1Id,
      space: "sheet",
    };
    useDocumentStore.getState().addHatchRegion(h1);
    expect(useDocumentStore.getState().doc.hatches.some((h) => h.id === "h-v1")).toBe(true);

    // Add view2 on sheet2 and attach hatch h2 to view2/sheet2
    useDocumentStore.getState().setActiveSheet(sheet2Id);
    const view2Id = useDocumentStore.getState().addView({
      sheetId: sheet2Id,
      name: "Front S2",
      kind: "orthographic",
      orientation: "front",
      projectionTier: "HlrPoly",
      viewMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      scale: 1,
      zCut: {
        enabled: false,
        zMinMm: -100,
        zMaxMm: 100,
        cutFillHatchPattern: "ANSI31",
        cutFillRgba: 0xffb8a394,
      },
      originMm: { x: 100, y: 100 },
    });
    const h2: HatchRegion = {
      id: "h-s2",
      boundary: rectBoundary(5, 5, 15, 15),
      pattern: "ANSI31",
      scale: 1,
      angleDeg: 45,
      rgba: 0xffb8a394,
      layerId: 0,
      sheetId: sheet2Id,
      viewId: view2Id,
      space: "sheet",
    };
    useDocumentStore.getState().addHatchRegion(h2);

    // Switching back to sheet1 syncs activeViewId back to view1
    useDocumentStore.getState().setActiveSheet(sheet1Id);
    expect(useDocumentStore.getState().doc.activeViewId).toBe(view1Id);

    // Deleting view2 prunes h2 and undo restores both view2 and h2
    useDocumentStore.getState().deleteView(view2Id);
    expect(useDocumentStore.getState().doc.hatches.some((h) => h.id === "h-s2")).toBe(false);
    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().doc.hatches.some((h) => h.id === "h-s2")).toBe(true);

    // Deleting sheet2 prunes h2 and undo restores both sheet2 and h2
    useDocumentStore.getState().deleteSheet(sheet2Id);
    expect(useDocumentStore.getState().doc.hatches.some((h) => h.id === "h-s2")).toBe(false);
    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().doc.hatches.some((h) => h.id === "h-s2")).toBe(true);
  });

  it("builds PDF export payload with displayUnits formatting, vAlign, font metadata, model-mode & multi-sheet support", () => {
    useDocumentStore.getState().resetForTests();
    const initialDoc = useDocumentStore.getState().doc;
    const modelPayload = buildExportOverlayPayload(initialDoc, { mode: "model" });
    expect(modelPayload.mode).toBe("model");

    // Add a 25.4 mm linear dimension and switch displayUnits to inches
    useDocumentStore.getState().addDimension({
      id: "dim-in-1",
      viewId: initialDoc.activeViewId,
      sheetId: initialDoc.activeSheetId,
      layerId: 0,
      kind: "linear",
      anchorsMm: [
        { x: 0, y: 0 },
        { x: 25.4, y: 0 },
      ],
      textPositionMm: { x: 12.7, y: 10 },
      measuredValueMm: 25.4,
    });
    useDocumentStore.getState().setDisplayUnits("in");

    const sheetPayload = buildExportOverlayPayload(useDocumentStore.getState().doc, {
      mode: "sheet",
    });
    expect(sheetPayload.sheet?.widthMm).toBeGreaterThan(0);
    expect(sheetPayload.texts.some((t) => t.text.includes("1.00") || t.text.includes("in") || t.text.includes("\""))).toBe(true);
    expect(
      sheetPayload.texts.every((t) => t.fontFamily === undefined || typeof t.fontFamily === "string")
    ).toBe(true);
    expect(
      sheetPayload.texts.every(
        (t) => t.vAlign === undefined || ["top", "middle", "bottom"].includes(t.vAlign)
      )
    ).toBe(true);
    expect(sheetPayload.layers.length).toBeGreaterThan(0);
  });

  it("splits geometryStore linesRevision vs shadeRevision and caches SpatialIndex with coarse grid", () => {
    geometryStore.clearForTests();
    clearSpatialIndexCache();

    const snap1 = geometryStore.setViewSnapshot(42, {
      segmentCount: 2,
      originXMm: 0,
      originYMm: 0,
      bbox2d: [0, 0, 1000, 1000],
      // One tiny segment + one huge spanning segment (coarse/overflow path)
      coordsMm: new Float64Array([10, 10, 12, 10, 0, 0, 1000, 1000]),
      rgba: new Uint32Array([0xffffffff, 0xffffffff]),
      layerIds: new Uint32Array([0, 0]),
      entityIds: new Uint32Array([1, 2]),
      styleFlags: new Uint32Array([0, 0]),
      shadedMesh: null,
    });
    const idxA = getSpatialIndexForView(42, snap1);
    expect(idxA.findSnap({ x: 10.1, y: 10 }, 1)?.entityId).toBe(1);
    expect(idxA.findSnap({ x: 500, y: 500 }, 2)?.entityId).toBe(2);

    const linesRevBefore = snap1.linesRevision;
    const mesh: ShadedMesh2D = {
      viewId: 42,
      triangleCount: 1,
      originXMm: 0,
      originYMm: 0,
      coordsRelF32: new Float32Array([0, 0, 10, 0, 0, 10]),
      zRelF32: new Float32Array([0.1, 0.2, 0.3]),
      rgba: new Uint32Array([0xff336699]),
      entityIds: new Uint32Array([1]),
      layerIds: new Uint32Array([0]),
    };
    geometryStore.setViewShadedMesh(42, mesh);
    const snap2 = geometryStore.getViewSnapshot(42)!;
    expect(snap2.linesRevision).toBe(linesRevBefore);
    expect((snap2.shadeRevision ?? 0) > (snap1.shadeRevision ?? 0)).toBe(true);
    expect(snap2.revision).toBeGreaterThan(snap1.revision);

    // Same SpatialIndex instance reused when only shadeRevision changed
    const idxB = getSpatialIndexForView(42, snap2);
    expect(idxB).toBe(idxA);

    // Deleting snapshot clears cached SpatialIndex
    deleteSpatialIndexForView(42);
    geometryStore.deleteViewSnapshot(42);
    expect(getSpatialIndexForView(42, geometryStore.getViewSnapshot(42)).size).toBe(0);

    // Shade decoder fast path matches V2 encode/decode roundtrip
    const encoded = encodeShadeBuffer(mesh);
    const decoded = decodeShadeBuffer(encoded);
    expect(decoded).not.toBeNull();
    expect(decoded!.triangleCount).toBe(1);
    expect(decoded!.rgba[0]).toBe(0xff336699);
    expect(decoded!.zRelF32![0]).toBeCloseTo(0.1, 5);
  });

  it("scopes isolateNodes/showAllNodes to viewId, freezes xcafNodes, caps undoStack at 60, and writes compact JSON", () => {
    const store = useDocumentStore.getState();
    store.resetForTests();
    const nodes: XcafTreeNode[] = [
      {
        nodeId: 1,
        parentId: null,
        name: "Root",
        layer: "0",
        rgba: 0xffffffff,
        isAssembly: true,
        suppressed: false,
        instanceCount: 1,
      },
      {
        nodeId: 2,
        parentId: 1,
        name: "PartA",
        layer: "0",
        rgba: 0xffffffff,
        isAssembly: false,
        suppressed: false,
        instanceCount: 1,
      },
      {
        nodeId: 3,
        parentId: 1,
        name: "PartB",
        layer: "0",
        rgba: 0xffffffff,
        isAssembly: false,
        suppressed: false,
        instanceCount: 1,
      },
    ];
    store.setLoadedModelInfo({
      sourceModelPath: "/tmp/m.step",
      cachePath: "/tmp/m.edrawcache",
      sourceSha256: "deadbeef",
      xcafNodes: nodes,
      resetSessionForNewModel: true,
    });
    const loadedNodes = useDocumentStore.getState().doc.xcafNodes;
    expect(Object.isFrozen(loadedNodes)).toBe(true);
    expect(Object.isFrozen(loadedNodes[0])).toBe(true);

    const viewId = useDocumentStore.getState().doc.activeViewId;
    useDocumentStore.getState().isolateNodes([2], viewId);
    expect(useDocumentStore.getState().doc.hiddenNodeIds).toEqual([]);
    const vAfterIso = useDocumentStore.getState().doc.views.find((v) => v.id === viewId)!;
    expect(vAfterIso.hiddenNodeIds).toEqual([1, 3]);

    useDocumentStore.getState().showAllNodes(viewId);
    const vAfterShow = useDocumentStore.getState().doc.views.find((v) => v.id === viewId)!;
    expect(vAfterShow.hiddenNodeIds).toEqual([]);

    // Undo stack cap at 60
    for (let i = 0; i < 80; i++) {
      useDocumentStore.getState().setDisplayUnits(i % 2 === 0 ? "mm" : "in");
    }
    expect(useDocumentStore.getState().undoStack.length).toBeLessThanOrEqual(60);

    // Compact JSON serializer omits pretty-print indentation
    const serialized = buildEdrawSavePayload(useDocumentStore.getState().doc);
    expect(serialized.includes("\n  ")).toBe(false);

    // viewportStore syncs activeProjectionJobId on positive progress event jobId
    useViewportStore.getState().setProjectionJob(0, null);
    useViewportStore.getState().setProjectionProgress({
      jobId: 77,
      stage: "project",
      percent: 42,
      message: "Meshing…",
    });
    expect(useViewportStore.getState().activeProjectionJobId).toBe(77);
  });

  it("emits clipRectMm, propagates titleBlock bold default & generalFont, unclamps custom table title, and scales model-mode dimensions", () => {
    const store = useDocumentStore.getState();
    store.resetForTests();
    const generalFont = "'Times New Roman', Georgia, serif";
    store.updateTextStyleDefault("general", { fontFamily: generalFont });
    store.updateTextStyleDefault("titleBlock", { bold: true });

    const baseDoc = useDocumentStore.getState().doc;
    const sheet = baseDoc.sheets[0];
    const baseView = baseDoc.views[0];

    // Round-trip title block template with field omitting bold so default bold:true propagates
    const sanitizedTb = parseTitleBlockTemplate(
      serializeTitleBlockTemplate({
        ...sheet.titleBlock,
        fields: [
          {
            key: "tb_inherit_bold",
            templateText: "INHERIT BOLD TEST",
            xMm: 10,
            yMm: 10,
            fontSizeMm: 4,
            align: "left",
          },
        ],
        rightColumn: {
          enabled: true,
          widthMm: 80,
          bottomOffsetMm: 60,
          sections: [
            {
              id: "rcol-sec-1",
              title: "NOTES HEADER",
              bodyText: "BODY LINE ONE",
              heightWeight: 1,
              visible: true,
              showHeader: true,
            },
          ],
        },
      })
    );
    expect(sanitizedTb.fields[0].bold).toBeUndefined();

    const docWithAll = {
      ...baseDoc,
      sheets: [{ ...sheet, titleBlock: sanitizedTb }],
      bomTables: [
        {
          id: "bom-p11",
          sheetId: sheet.id,
          originMm: { x: 20, y: 20 },
          rows: [
            {
              itemNumber: 1,
              xcafNodeId: 1,
              partNumber: "PN-100",
              description: "Bracket",
              material: "Steel",
              quantity: 2,
              massKg: 1.5,
              customProperties: {},
            },
          ],
        },
      ],
      customTables: [
        {
          id: "ct-p11",
          sheetId: sheet.id,
          title: "CUSTOM TITLE BANNER",
          originMm: { x: 120, y: 20 },
          fontSizeMm: 4.0,
          columns: [
            { id: "c1", header: "COL A", widthMm: 30 },
            { id: "c2", header: "COL B", widthMm: 30 },
          ],
          rows: [["Val A", "Val B"]],
        },
      ],
      scaleBars: [
        {
          id: "sb-p11",
          sheetId: sheet.id,
          originMm: { x: 20, y: 120 },
          widthMm: 60,
          heightMm: 5,
          divisions: 4,
          units: "mm" as const,
          style: "alternating" as const,
        },
      ],
      compasses: [
        {
          id: "cmp-p11",
          sheetId: sheet.id,
          originMm: { x: 90, y: 120 },
          radiusMm: 10,
          rotationDeg: 0,
          style: "north_arrow" as const,
          label: "N",
        },
      ],
      projectionSymbols: [
        {
          id: "ps-p11",
          sheetId: sheet.id,
          standard: "third_angle" as const,
          positionMm: { x: 140, y: 120 },
          sizeMm: 12,
          showLabel: true,
        },
      ],
      revisionClouds: [
        {
          id: "rc-p11",
          sheetId: sheet.id,
          layerId: 0,
          p0: { x: 20, y: 160 },
          p1: { x: 60, y: 190 },
          label: "REV A",
        },
      ],
      views: [
        ...baseDoc.views,
        {
          ...baseView,
          id: 901,
          parentViewId: baseView.id,
          kind: "section_full" as const,
          label: "A",
          name: "Section A-A",
          cuttingPlanePolyline: [
            { x: 0, y: 0 },
            { x: 1000, y: 0 },
          ],
        },
        {
          ...baseView,
          id: 902,
          parentViewId: baseView.id,
          kind: "detail" as const,
          label: "B",
          name: "Detail B",
          detailCenterMm: { x: 500, y: 500 },
          detailRadiusMm: 200,
        },
      ],
      dimensions: [
        {
          id: "dim-model-p11",
          viewId: baseView.id,
          sheetId: sheet.id,
          layerId: 0,
          kind: "linear" as const,
          anchorsMm: [
            { x: 0, y: 0 },
            { x: 1000, y: 0 },
          ],
          textPositionMm: { x: 500, y: 100 },
          measuredValueMm: 1000,
        },
      ],
    };

    const sheetPayload = buildExportOverlayPayload(docWithAll, {
      mode: "sheet",
      activeSheetId: sheet.id,
      activeViewId: baseView.id,
      modelBbox2d: [0, 0, 5000, 3000],
    });

    const tbText = sheetPayload.texts.find((t) => t.text === "INHERIT BOLD TEST");
    expect(tbText?.bold).toBe(true);

    const rcolHdr = sheetPayload.texts.find((t) => t.text === "NOTES HEADER");
    const rcolBody = sheetPayload.texts.find((t) => t.text === "BODY LINE ONE");
    expect(rcolHdr?.vAlign).toBe("middle");
    expect(rcolHdr?.clipRectMm).toBeDefined();
    expect(rcolBody?.clipRectMm).toBeDefined();

    const bomCell = sheetPayload.texts.find((t) => t.text === "PN-100");
    expect(bomCell?.clipRectMm).toBeDefined();

    const ctTitle = sheetPayload.texts.find((t) => t.text === "CUSTOM TITLE BANNER");
    const ctCell = sheetPayload.texts.find((t) => t.text === "Val A");
    expect(ctTitle?.vAlign).toBe("middle");
    expect(ctTitle?.heightMm).toBeCloseTo(4.0 * 1.18, 4);
    expect(ctTitle?.clipRectMm).toBeDefined();
    expect(ctCell?.clipRectMm).toBeDefined();

    // Scale bar, compass, projection symbol, revision cloud, and callouts inherit generalFont
    expect(sheetPayload.texts.find((t) => t.text === "N")?.fontFamily).toBe(generalFont);
    expect(sheetPayload.texts.find((t) => t.text === "REV A")?.fontFamily).toBe(generalFont);
    expect(sheetPayload.texts.some((t) => t.text.includes("A") && t.fontFamily === generalFont)).toBe(true);
    expect(sheetPayload.texts.some((t) => t.text.includes("B") && t.fontFamily === generalFont)).toBe(true);
    expect(
      sheetPayload.texts.some(
        (t) => (t.text.includes("ANGLE") || t.text.includes("3RD")) && t.fontFamily === generalFont
      )
    ).toBe(true);
    expect(
      sheetPayload.texts.some((t) => t.text === "0" && t.fontFamily === generalFont)
    ).toBe(true);

    // Model-mode dimensions use proportional model height instead of raw sheet 2.5 mm
    const modelPayload = buildExportOverlayPayload(docWithAll, {
      mode: "model",
      activeViewId: baseView.id,
      modelBbox2d: [0, 0, 5000, 3000],
    });
    const modelDimText = modelPayload.texts.find((t) => t.text.includes("1000"));
    expect(modelDimText).toBeDefined();
    expect((modelDimText?.heightMm ?? 0) > 10).toBe(true);
  });
});
