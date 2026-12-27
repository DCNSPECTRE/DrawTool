import { beforeEach, describe, expect, it } from "vitest";
import { encodeProjection2DBuffer } from "@shared/cache-format/edrawcache_format";
import { geometryStore } from "@/engine/geometryStore";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore, type TypedSelection } from "@/store/viewportStore";
import {
  PAPER_DIMENSIONS_MM,
  resolveTitleBlockTokens,
  type LayerEntry,
} from "@/types/cad";
import {
  ToolRegistry,
  type ICadTool,
  type KeyEventInfo,
  type ToolContext,
  type ToolPreviewAnnotation,
} from "@/types/tools";

function makeTestEd2dBuffer(viewId: number, x0: number, y0: number, x1: number, y1: number): ArrayBuffer {
  return encodeProjection2DBuffer({
    viewId,
    segmentCount: 1,
    originXMm: (x0 + x1) * 0.5,
    originYMm: (y0 + y1) * 0.5,
    bbox2d: [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)],
    coordsMm: new Float64Array([x0, y0, x1, y1]),
    rgba: new Uint32Array([0xff22d3ee]),
    layerIds: new Uint32Array([0]),
    entityIds: new Uint32Array([1]),
    styleFlags: new Uint32Array([0]),
  });
}

describe("Zustand documentStore & TitleBlock tokens", () => {
  beforeEach(() => {
    useDocumentStore.getState().resetForTests();
    useViewportStore.getState().resetForTests();
    geometryStore.clearForTests();
  });

  it("supports command-pattern Undo/Redo across layer visibility and Z-cut changes", () => {
    const store = useDocumentStore.getState();
    expect(store.doc.layers[1].visible).toBe(true);

    store.toggleLayerVisibility(1);
    expect(useDocumentStore.getState().doc.layers[1].visible).toBe(false);
    expect(useDocumentStore.getState().undoStack.length).toBe(1);

    useDocumentStore.getState().updateZCutPlane(1, { enabled: true, zMinMm: 1200 });
    expect(useDocumentStore.getState().doc.views[0].zCut.enabled).toBe(true);
    expect(useDocumentStore.getState().doc.views[0].zCut.zMinMm).toBe(1200);

    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().doc.views[0].zCut.enabled).toBe(false);

    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().doc.layers[1].visible).toBe(true);

    useDocumentStore.getState().redo();
    expect(useDocumentStore.getState().doc.layers[1].visible).toBe(false);
  });

  it("expands parametric TitleBlock tokens cleanly including author and revision", () => {
    const out = resolveTitleBlockTokens(
      "{{project.name}} — {{sheet.number}} @ {{scale}} ({{date}})",
      {
        projectName: "North Conveyor Expansion",
        sheetNumber: "S-204",
        sheetName: "Mezzanine Plan",
        scaleLabel: "1:50",
        dateIso: "2026-12-13",
      }
    );
    expect(out).toBe("North Conveyor Expansion — S-204 @ 1:50 (2026-12-13)");

    const extended = resolveTitleBlockTokens("REV {{revision}} BY {{author}}", {
      projectName: "Plant",
      sheetNumber: "S-101",
      sheetName: "Plan",
      scaleLabel: "1:100",
      dateIso: "2026-12-25",
      author: "A. Engineer",
      revision: "C",
    });
    expect(extended).toBe("REV C BY A. Engineer");
  });

  it("defines exact ARCH_A, ARCH_B, and ARCH_C paper dimensions in mm", () => {
    expect(PAPER_DIMENSIONS_MM.ARCH_A).toEqual({ widthMm: 304.8, heightMm: 228.6 });
    expect(PAPER_DIMENSIONS_MM.ARCH_B).toEqual({ widthMm: 457.2, heightMm: 304.8 });
    expect(PAPER_DIMENSIONS_MM.ARCH_C).toEqual({ widthMm: 609.6, heightMm: 457.2 });
  });

  it("deep-clones titleBlock in addSheet with full isolation and Undo/Redo support", () => {
    const sheet2Id = useDocumentStore.getState().addSheet("Arch Detail", "ARCH_B");
    expect(sheet2Id).toBe("sheet-2");

    const afterAdd = useDocumentStore.getState().doc;
    expect(afterAdd.sheets).toHaveLength(2);
    expect(afterAdd.activeSheetId).toBe("sheet-2");
    expect(afterAdd.sheets[1].paperStandard).toBe("ARCH_B");
    expect(afterAdd.sheets[1].widthMm).toBe(457.2);
    expect(afterAdd.sheets[1].heightMm).toBe(304.8);
    expect(afterAdd.sheets[1].titleBlock).not.toBe(afterAdd.sheets[0].titleBlock);
    expect(afterAdd.sheets[1].titleBlock.fields).not.toBe(afterAdd.sheets[0].titleBlock.fields);

    const origSheet1Name = afterAdd.sheets[0].titleBlock.name;
    const origSheet1Field0 = afterAdd.sheets[0].titleBlock.fields[0].templateText;

    useDocumentStore.getState().updateTitleBlock(sheet2Id, {
      name: "Custom ARCH Title Block",
      fields: [
        { key: "project", templateText: "CUSTOM {{project.name}}", xMm: 300, yMm: 20, fontSizeMm: 5 },
      ],
    });

    const afterMutate = useDocumentStore.getState().doc;
    expect(afterMutate.sheets[1].titleBlock.name).toBe("Custom ARCH Title Block");
    expect(afterMutate.sheets[1].titleBlock.fields[0].templateText).toBe("CUSTOM {{project.name}}");
    // Sheet 1 MUST remain completely unaffected
    expect(afterMutate.sheets[0].titleBlock.name).toBe(origSheet1Name);
    expect(afterMutate.sheets[0].titleBlock.fields[0].templateText).toBe(origSheet1Field0);

    // Update paper standard and verify auto-dimensions
    useDocumentStore.getState().updateSheet(sheet2Id, { paperStandard: "ARCH_C" });
    expect(useDocumentStore.getState().doc.sheets[1].widthMm).toBe(609.6);
    expect(useDocumentStore.getState().doc.sheets[1].heightMm).toBe(457.2);

    // Undo updateSheet -> updateTitleBlock -> addSheet
    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().doc.sheets[1].paperStandard).toBe("ARCH_B");
    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().doc.sheets[1].titleBlock.name).toBe(origSheet1Name);
    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().doc.sheets).toHaveLength(1);
    expect(useDocumentStore.getState().doc.activeSheetId).toBe("sheet-1");

    // Guard: cannot delete the last remaining sheet
    useDocumentStore.getState().deleteSheet("sheet-1");
    expect(useDocumentStore.getState().doc.sheets).toHaveLength(1);

    // Redo addSheet and updateTitleBlock cleanly (verifies zero revoked Immer proxies)
    useDocumentStore.getState().redo();
    useDocumentStore.getState().redo();
    expect(useDocumentStore.getState().doc.sheets).toHaveLength(2);
    expect(useDocumentStore.getState().doc.sheets[1].titleBlock.name).toBe("Custom ARCH Title Block");
    expect(useDocumentStore.getState().doc.sheets[0].titleBlock.name).toBe(origSheet1Name);

    // Delete sheet 2 and undo
    useDocumentStore.getState().deleteSheet(sheet2Id);
    expect(useDocumentStore.getState().doc.sheets).toHaveLength(1);
    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().doc.sheets).toHaveLength(2);
  });

  it("supports multi-view geometryStore isolation, monotonic revisions, and 1-arg vs 2-arg loadFromEd2dBuffer", () => {
    let notifyCount = 0;
    const unsub = geometryStore.subscribe(() => {
      notifyCount++;
    });

    const buf1 = makeTestEd2dBuffer(1, 0, 0, 1000, 500);
    const buf2 = makeTestEd2dBuffer(2, 100, 200, 400, 600);

    // 1-arg load updates activeViewId and active snapshot
    const snap1 = geometryStore.loadFromEd2dBuffer(buf1);
    expect(snap1.viewId).toBe(1);
    expect(geometryStore.getActiveViewId()).toBe(1);
    expect(geometryStore.getSnapshot().segmentCount).toBe(1);
    expect(geometryStore.getSnapshot().coordsMm[2]).toBe(1000);

    // 2-arg load stores view 2 WITHOUT hijacking activeViewId
    const snap2 = geometryStore.loadFromEd2dBuffer(buf2, 2);
    expect(snap2.viewId).toBe(2);
    expect(snap2.revision).toBeGreaterThan(snap1.revision);
    expect(geometryStore.getActiveViewId()).toBe(1);
    expect(geometryStore.getSnapshot().coordsMm[2]).toBe(1000);
    expect(geometryStore.getViewSnapshot(2)?.coordsMm[2]).toBe(400);
    expect(geometryStore.getAllViewSnapshots().size).toBe(2);

    // Switching activeViewId notifies subscribers and returns view 2 snapshot
    const prevNotify = notifyCount;
    geometryStore.setActiveViewId(2);
    expect(notifyCount).toBe(prevNotify + 1);
    expect(geometryStore.getSnapshot().viewId).toBe(2);
    expect(geometryStore.getSnapshot().revision).toBe(snap2.revision);
    expect(geometryStore.getSnapshot().coordsMm[2]).toBe(400);

    // Explicit setViewSnapshot assigns strictly higher monotonic revision
    const snap3 = geometryStore.setViewSnapshot(3, {
      segmentCount: 0,
      originXMm: 0,
      originYMm: 0,
      bbox2d: [0, 0, 0, 0],
      coordsMm: new Float64Array(0),
      rgba: new Uint32Array(0),
      layerIds: new Uint32Array(0),
      entityIds: new Uint32Array(0),
      styleFlags: new Uint32Array(0),
    });
    expect(snap3.revision).toBeGreaterThan(snap2.revision);
    expect(geometryStore.getViewSnapshot(3)?.viewId).toBe(3);

    geometryStore.deleteViewSnapshot(3);
    expect(geometryStore.getViewSnapshot(3)).toBeUndefined();

    unsub();
  });

  it("supports undoable Phase 2A/2B/2C commands across layers, visibility, views, drafting, BOM, and balloons", () => {
    const s = () => useDocumentStore.getState();

    // Document metadata
    s().updateDocumentMetadata({ projectName: "Plant Rev B", author: "Jane", revision: "B" });
    expect(s().doc.projectName).toBe("Plant Rev B");
    s().undo();
    expect(s().doc.revision).toBe("A");
    s().redo();
    expect(s().doc.revision).toBe("B");

    // Layers CRUD + layer 0 protection + applyAutoLayers
    const newLayerId = s().addLayer({
      name: "Dimensions",
      visible: true,
      frozen: false,
      locked: false,
      colorOverrideRgba: 0xff22c55e,
      lineweightMm: 0.18,
      linetype: "Continuous",
      plottable: true,
      sourceRgbMatch: null,
      autoGenerated: false,
    });
    expect(s().doc.layers[newLayerId].name).toBe("Dimensions");
    s().updateLayer(newLayerId, { frozen: true, linetype: "Center" });
    expect(s().doc.layers[newLayerId].frozen).toBe(true);
    s().deleteLayer(0);
    expect(s().doc.layers[0]).toBeDefined();
    s().deleteLayer(newLayerId);
    expect(s().doc.layers[newLayerId]).toBeUndefined();
    s().undo();
    expect(s().doc.layers[newLayerId].linetype).toBe("Center");

    s().applyAutoLayers({
      0: { ...s().doc.layers[0] },
      10: {
        id: 10,
        name: "Auto #389AEF",
        visible: true,
        frozen: false,
        locked: false,
        colorOverrideRgba: null,
        lineweightMm: 0.35,
        linetype: "Continuous",
        plottable: true,
        sourceRgbMatch: 0xffef9a38,
        autoGenerated: true,
      },
    });
    expect(s().doc.layers[10]?.autoGenerated).toBe(true);
    s().undo();
    expect(s().doc.layers[10]).toBeUndefined();

    // Assembly node visibility
    s().toggleNodesVisibility([1, 2]);
    expect(s().doc.hiddenNodeIds).toEqual([1, 2]);
    s().toggleNodesVisibility([1, 2]);
    expect(s().doc.hiddenNodeIds).toEqual([]);
    s().isolateNodes([2]);
    expect(s().doc.hiddenNodeIds).toEqual([0, 1]);
    s().showAllNodes();
    expect(s().doc.hiddenNodeIds).toEqual([]);
    s().undo();
    expect(s().doc.hiddenNodeIds).toEqual([0, 1]);

    // Views (orientation, tier, section view, runtime data, delete guard)
    const frontMatrix = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1];
    s().setViewOrientation(1, "front", frontMatrix);
    expect(s().doc.views[0].orientation).toBe("front");
    s().setViewProjectionTier(1, "HlrPoly");
    expect(s().doc.views[0].projectionTier).toBe("HlrPoly");

    const sectionViewId = s().addView({
      sheetId: "sheet-1",
      name: "Section A-A",
      label: "A",
      kind: "section_full",
      orientation: "custom",
      projectionTier: "HlrPoly",
      scale: 0.02,
      originMm: { x: 420, y: 200 },
      viewMatrix: frontMatrix,
      zCut: {
        enabled: false,
        zMinMm: -1e9,
        zMaxMm: 1e9,
        cutFillHatchPattern: "ANSI31",
        cutFillRgba: 0xff94a3b8,
      },
      parentViewId: 1,
      cuttingPlanePolyline: [
        { x: 0, y: 12000 },
        { x: 48000, y: 12000 },
      ],
      sectionFlip: false,
    });
    expect(sectionViewId).toBe(2);
    expect(s().doc.views).toHaveLength(2);
    s().setViewRuntimeData(sectionViewId, {
      ed2dPath: "/tmp/view_2.ed2d",
      cutLoops: [{ nodeId: 1, rgba: 0xffef9a38, points: [[0, 0], [100, 0], [100, 100]] }],
    });
    expect(s().doc.views[1].ed2dPath).toBe("/tmp/view_2.ed2d");
    expect(s().doc.views[1].cutLoops).toHaveLength(1);
    s().updateView(sectionViewId, { scale: 0.05 });
    expect(s().doc.views[1].scale).toBe(0.05);
    s().deleteView(sectionViewId);
    expect(s().doc.views).toHaveLength(1);
    // Guard: cannot delete last view
    s().deleteView(1);
    expect(s().doc.views).toHaveLength(1);
    s().undo();
    expect(s().doc.views).toHaveLength(2);

    // Sketches (including rectangle), hatches, dimensions
    s().addSketchEntity({
      kind: "rectangle",
      id: "sk-rect-1",
      layerId: 0,
      viewId: 1,
      p0: { x: 0, y: 0 },
      p1: { x: 500, y: 250 },
    });
    expect(s().doc.sketchEntities).toHaveLength(1);
    s().updateSketchEntity("sk-rect-1", { layerId: 1 });
    expect(s().doc.sketchEntities[0].layerId).toBe(1);
    s().deleteSketchEntity("sk-rect-1");
    expect(s().doc.sketchEntities).toHaveLength(0);
    s().undo();
    expect(s().doc.sketchEntities).toHaveLength(1);

    s().addHatchRegion({
      id: "hatch-1",
      sheetId: "sheet-1",
      viewId: 1,
      layerId: 0,
      boundary: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
      ],
      pattern: "ANSI31",
      scale: 1,
      angleDeg: 45,
      rgba: 0xff94a3b8,
    });
    expect(s().doc.hatches).toHaveLength(1);
    s().updateHatchRegion("hatch-1", { pattern: "SOLID" });
    expect(s().doc.hatches[0].pattern).toBe("SOLID");
    s().deleteHatchRegion("hatch-1");
    expect(s().doc.hatches).toHaveLength(0);
    s().undo();
    expect(s().doc.hatches).toHaveLength(1);

    s().addDimension({
      id: "dim-1",
      viewId: 1,
      layerId: 0,
      kind: "linear",
      anchorsMm: [
        { x: 0, y: 0 },
        { x: 1250, y: 0 },
      ],
      textPositionMm: { x: 625, y: 120 },
      measuredValueMm: 1250,
      precision: 1,
    });
    s().updateDimension("dim-1", { overrideText: "1250 REF" });
    expect(s().doc.dimensions[0].overrideText).toBe("1250 REF");
    s().deleteDimension("dim-1");
    expect(s().doc.dimensions).toHaveLength(0);
    s().undo();
    expect(s().doc.dimensions).toHaveLength(1);

    // BOM tables, overrides, balloons & batch renumber
    s().upsertBomTable({
      id: "bom-1",
      sheetId: "sheet-1",
      originMm: { x: 50, y: 500 },
      rows: [
        {
          itemNumber: 1,
          xcafNodeId: 1,
          partNumber: "COL-W400",
          description: "Steel Column",
          material: "A992 Steel",
          quantity: 28,
          massKg: 420.5,
          customProperties: { Vendor: "Acme" },
        },
      ],
    });
    expect(s().doc.bomTables).toHaveLength(1);

    s().setBomOverride("Root/SteelColumn_W400", {
      xcafNodePath: "Root/SteelColumn_W400",
      material: "S355J2",
    });
    expect(s().doc.bomOverrides["Root/SteelColumn_W400"].material).toBe("S355J2");
    s().undo();
    expect(s().doc.bomOverrides["Root/SteelColumn_W400"]).toBeUndefined();
    s().redo();
    expect(s().doc.bomOverrides["Root/SteelColumn_W400"].material).toBe("S355J2");

    s().addBalloon({
      id: "bal-1",
      viewId: 1,
      itemNumber: 1,
      shape: "circle",
      leaderTargetMm: { x: 8000, y: 8000 },
      bubbleCenterMm: { x: 8600, y: 8800 },
      xcafNodeId: 1,
      bomTableId: "bom-1",
      quantity: 28,
    });
    s().renumberBalloons([{ id: "bal-1", itemNumber: 3, quantity: 30 }]);
    expect(s().doc.balloons[0].itemNumber).toBe(3);
    expect(s().doc.balloons[0].quantity).toBe(30);
    s().undo();
    expect(s().doc.balloons[0].itemNumber).toBe(1);
    s().redo();
    expect(s().doc.balloons[0].itemNumber).toBe(3);
  });

  it("round-trips serializeDocument and hydrateDocument for both map and array layers", () => {
    const store = useDocumentStore.getState();
    store.updateDocumentMetadata({ projectName: "RoundTrip Site", author: "Tester", revision: "D" });
    store.setHiddenNodeIds([2]);
    store.addHatchRegion({
      id: "h-rt",
      sheetId: "sheet-1",
      layerId: 0,
      boundary: [
        { x: 0, y: 0 },
        { x: 50, y: 0 },
        { x: 50, y: 50 },
      ],
      pattern: "ISO_STEEL",
      scale: 2,
      angleDeg: 45,
      rgba: 0xff64748b,
    });

    const json = useDocumentStore.getState().serializeDocument();
    const parsed = JSON.parse(json) as Record<string, unknown>;
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.units).toBe("mm");
    expect(parsed.author).toBe("Tester");
    expect(parsed.revision).toBe("D");

    // Reset and hydrate from serialized JSON (object-map layers)
    useDocumentStore.getState().resetForTests();
    useDocumentStore.getState().hydrateDocument(json);
    const rehydrated = useDocumentStore.getState();
    expect(rehydrated.doc.projectName).toBe("RoundTrip Site");
    expect(rehydrated.doc.hiddenNodeIds).toEqual([2]);
    expect(rehydrated.doc.hatches).toHaveLength(1);
    expect(rehydrated.undoStack).toHaveLength(0);
    expect(rehydrated.redoStack).toHaveLength(0);

    // Also hydrate when layers is supplied as an array (schema compatibility)
    const arrayLayers: LayerEntry[] = [
      {
        id: 0,
        name: "Layer 0 Array",
        visible: true,
        frozen: false,
        locked: false,
        colorOverrideRgba: null,
        lineweightMm: 0.25,
        linetype: "Continuous",
        plottable: true,
        sourceRgbMatch: null,
      },
      {
        id: 7,
        name: "Piping",
        visible: false,
        frozen: false,
        locked: false,
        colorOverrideRgba: 0xff22c55e,
        lineweightMm: 0.5,
        linetype: "Center",
        plottable: true,
        sourceRgbMatch: null,
      },
    ];
    useDocumentStore.getState().hydrateDocument({
      projectName: "Array Layers Doc",
      layers: arrayLayers,
    });
    expect(useDocumentStore.getState().doc.layers[0].name).toBe("Layer 0 Array");
    expect(useDocumentStore.getState().doc.layers[7].visible).toBe(false);
  });

  it("syncs viewportStore Phase 2 state and supports extended ToolRegistry hooks", () => {
    const vp = () => useViewportStore.getState();
    expect(vp().workspaceMode).toBe("model");
    expect(vp().activeLayerId).toBe(0);
    expect(vp().osnapModes.center).toBe(true);

    vp().setWorkspaceMode("sheet");
    vp().setActiveLayerId(2);
    vp().toggleOsnapMode("intersection");
    vp().setHighlightedNodeIds([1, 2, 1]);
    vp().setProjectionJob(42, { jobId: 42, stage: "hlr_poly", percent: 50, message: "Meshing" });

    expect(vp().workspaceMode).toBe("sheet");
    expect(vp().activeLayerId).toBe(2);
    expect(vp().osnapModes.intersection).toBe(true);
    expect(vp().highlightedNodeIds).toEqual([1, 2]);
    expect(vp().activeProjectionJobId).toBe(42);
    expect(vp().projectionProgress?.percent).toBe(50);

    // Bidirectional selection <-> selectedEntityId sync
    vp().setSelectedEntityId(99);
    expect(vp().selection).toEqual({ kind: "xcaf", id: 99 });
    vp().setSelection({ kind: "dimension", id: "dim-1" });
    expect(vp().selectedEntityId).toBeNull();
    vp().setSelection({ kind: "xcaf", id: 7 });
    expect(vp().selectedEntityId).toBe(7);

    // Clear projection job clears progress
    vp().setProjectionJob(null);
    expect(vp().projectionProgress).toBeNull();

    // ToolRegistry extended ICadTool hooks (onKeyDown & getPreviewAnnotations)
    const registry = new ToolRegistry();
    expect(registry.has("select")).toBe(true);
    expect(registry.has("sketch_rect")).toBe(false);

    let keyHandled = false;
    const customTool: ICadTool = {
      id: "sketch_circle",
      label: "Circle",
      shortcut: "C",
      onKeyDown(ev: KeyEventInfo, _ctx: ToolContext) {
        if (ev.key === "Escape") {
          keyHandled = true;
          return true;
        }
        return false;
      },
      getPreviewAnnotations(): ToolPreviewAnnotation[] {
        return [{ kind: "circle", center: { x: 10, y: 20 }, radiusMm: 50, rgba: 0xff22d3ee }];
      },
    };
    registry.register(customTool);
    expect(registry.has("sketch_circle")).toBe(true);

    const minimalCtx: ToolContext = {
      setMeasuredDistanceMm: () => {},
      selectEntity: () => {},
      hitTestEntity: () => null,
    };
    const tool = registry.get("sketch_circle");
    expect(
      tool.onKeyDown?.(
        { key: "Escape", shiftKey: false, ctrlKey: false, metaKey: false, altKey: false },
        minimalCtx
      )
    ).toBe(true);
    expect(keyHandled).toBe(true);
    expect(tool.getPreviewAnnotations?.()).toHaveLength(1);
  });

  it("upserts colliding IDs in-place without duplicates and restores originals on undo/redo", () => {
    const s = () => useDocumentStore.getState();

    // 1. Single-view colliding-ID addView + undo must NEVER leave doc.views empty
    const collidingSingleView = {
      id: 1,
      sheetId: "sheet-1",
      name: "Replaced Primary View",
      kind: "orthographic" as const,
      orientation: "front" as const,
      projectionTier: "HlrPoly" as const,
      scale: 0.05,
      originMm: { x: 100, y: 200 },
      viewMatrix: [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1],
      zCut: {
        enabled: true,
        zMinMm: 10,
        zMaxMm: 500,
        cutFillHatchPattern: "SOLID" as const,
        cutFillRgba: 0xff112233,
      },
    };
    const returnedSingleId = s().addView(collidingSingleView);
    collidingSingleView.name = "Mutated Caller View";
    collidingSingleView.originMm.x = 9999;

    expect(returnedSingleId).toBe(1);
    expect(s().doc.views).toHaveLength(1);
    expect(s().doc.views.filter((v) => v.id === 1)).toHaveLength(1);
    expect(s().doc.views[0].name).toBe("Replaced Primary View");
    expect(s().doc.views[0].originMm.x).toBe(100);

    s().undo();
    expect(s().doc.views).toHaveLength(1);
    expect(s().doc.views[0].id).toBe(1);
    expect(s().doc.views[0].name).toBe("Top Floorplan");
    expect(s().doc.activeViewId).toBe(1);

    s().redo();
    expect(s().doc.views).toHaveLength(1);
    expect(s().doc.views[0].name).toBe("Replaced Primary View");
    s().undo();

    // Multi-view colliding-ID addView preserves array order and previous activeViewId on undo
    const view2Id = s().addView({
      sheetId: "sheet-1",
      name: "Side View",
      kind: "orthographic",
      orientation: "right",
      projectionTier: "FastPreview",
      scale: 0.02,
      originMm: { x: 300, y: 100 },
      viewMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      zCut: {
        enabled: false,
        zMinMm: 0,
        zMaxMm: 1000,
        cutFillHatchPattern: "ANSI31",
        cutFillRgba: 0xff94a3b8,
      },
    });
    expect(view2Id).toBe(2);
    expect(s().doc.activeViewId).toBe(2);

    s().addView({
      id: 1,
      sheetId: "sheet-1",
      name: "In-Place View 1",
      kind: "isometric",
      orientation: "isometric",
      projectionTier: "HlrExact",
      scale: 0.03,
      originMm: { x: 50, y: 60 },
      viewMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      zCut: {
        enabled: false,
        zMinMm: 0,
        zMaxMm: 1000,
        cutFillHatchPattern: "ANSI31",
        cutFillRgba: 0xff94a3b8,
      },
    });
    expect(s().doc.views.map((v) => v.id)).toEqual([1, 2]);
    expect(s().doc.views[0].name).toBe("In-Place View 1");
    expect(s().doc.activeViewId).toBe(1);

    s().undo();
    expect(s().doc.views.map((v) => v.id)).toEqual([1, 2]);
    expect(s().doc.views[0].name).toBe("Top Floorplan");
    expect(s().doc.activeViewId).toBe(2);

    // 2. Colliding-ID addSketchEntity
    s().addSketchEntity({
      kind: "line",
      id: "sk-dup",
      layerId: 0,
      p0: { x: 0, y: 0 },
      p1: { x: 100, y: 0 },
    });
    s().addSketchEntity({
      kind: "circle",
      id: "sk-other",
      layerId: 0,
      center: { x: 50, y: 50 },
      radiusMm: 25,
    });
    s().addSketchEntity({
      kind: "rectangle",
      id: "sk-dup",
      layerId: 1,
      p0: { x: 10, y: 10 },
      p1: { x: 90, y: 80 },
    });
    expect(s().doc.sketchEntities.map((e) => e.id)).toEqual(["sk-dup", "sk-other"]);
    expect(s().doc.sketchEntities[0].kind).toBe("rectangle");
    s().undo();
    expect(s().doc.sketchEntities.map((e) => e.id)).toEqual(["sk-dup", "sk-other"]);
    expect(s().doc.sketchEntities[0].kind).toBe("line");
    s().redo();
    expect(s().doc.sketchEntities[0].kind).toBe("rectangle");

    // 3. Colliding-ID addHatchRegion
    s().addHatchRegion({
      id: "h-dup",
      sheetId: "sheet-1",
      layerId: 0,
      boundary: [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 10 },
      ],
      pattern: "ANSI31",
      scale: 1,
      angleDeg: 45,
      rgba: 0xff94a3b8,
    });
    s().addHatchRegion({
      id: "h-other",
      sheetId: "sheet-1",
      layerId: 0,
      boundary: [
        { x: 20, y: 0 },
        { x: 30, y: 0 },
        { x: 30, y: 10 },
      ],
      pattern: "SOLID",
      scale: 1,
      angleDeg: 0,
      rgba: 0xff64748b,
    });
    s().addHatchRegion({
      id: "h-dup",
      sheetId: "sheet-1",
      layerId: 1,
      boundary: [
        { x: 0, y: 0 },
        { x: 20, y: 0 },
        { x: 20, y: 20 },
      ],
      pattern: "CONCRETE",
      scale: 2,
      angleDeg: 30,
      rgba: 0xff112233,
    });
    expect(s().doc.hatches.map((h) => h.id)).toEqual(["h-dup", "h-other"]);
    expect(s().doc.hatches[0].pattern).toBe("CONCRETE");
    s().undo();
    expect(s().doc.hatches.map((h) => h.id)).toEqual(["h-dup", "h-other"]);
    expect(s().doc.hatches[0].pattern).toBe("ANSI31");
    s().redo();
    expect(s().doc.hatches[0].pattern).toBe("CONCRETE");

    // 4. Colliding-ID addDimension
    s().addDimension({
      id: "dim-dup",
      viewId: 1,
      layerId: 0,
      kind: "linear",
      anchorsMm: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      textPositionMm: { x: 50, y: 10 },
      measuredValueMm: 100,
    });
    s().addDimension({
      id: "dim-other",
      viewId: 1,
      layerId: 0,
      kind: "linear",
      anchorsMm: [
        { x: 0, y: 20 },
        { x: 200, y: 20 },
      ],
      textPositionMm: { x: 100, y: 30 },
      measuredValueMm: 200,
    });
    s().addDimension({
      id: "dim-dup",
      viewId: 1,
      layerId: 1,
      kind: "linear",
      anchorsMm: [
        { x: 0, y: 0 },
        { x: 250, y: 0 },
      ],
      textPositionMm: { x: 125, y: 15 },
      measuredValueMm: 250,
    });
    expect(s().doc.dimensions.map((d) => d.id)).toEqual(["dim-dup", "dim-other"]);
    expect(s().doc.dimensions[0].measuredValueMm).toBe(250);
    s().undo();
    expect(s().doc.dimensions.map((d) => d.id)).toEqual(["dim-dup", "dim-other"]);
    expect(s().doc.dimensions[0].measuredValueMm).toBe(100);
    s().redo();
    expect(s().doc.dimensions[0].measuredValueMm).toBe(250);

    // 5. Colliding-ID addBalloon
    s().addBalloon({
      id: "bal-dup",
      viewId: 1,
      itemNumber: 1,
      shape: "circle",
      leaderTargetMm: { x: 0, y: 0 },
      bubbleCenterMm: { x: 10, y: 10 },
    });
    s().addBalloon({
      id: "bal-other",
      viewId: 1,
      itemNumber: 2,
      shape: "triangle",
      leaderTargetMm: { x: 20, y: 20 },
      bubbleCenterMm: { x: 30, y: 30 },
    });
    s().addBalloon({
      id: "bal-dup",
      viewId: 1,
      itemNumber: 7,
      shape: "hexagon",
      leaderTargetMm: { x: 5, y: 5 },
      bubbleCenterMm: { x: 15, y: 15 },
    });
    expect(s().doc.balloons.map((b) => b.id)).toEqual(["bal-dup", "bal-other"]);
    expect(s().doc.balloons[0].itemNumber).toBe(7);
    expect(s().doc.balloons[0].shape).toBe("hexagon");
    s().undo();
    expect(s().doc.balloons.map((b) => b.id)).toEqual(["bal-dup", "bal-other"]);
    expect(s().doc.balloons[0].itemNumber).toBe(1);
    expect(s().doc.balloons[0].shape).toBe("circle");
    s().redo();
    expect(s().doc.balloons[0].itemNumber).toBe(7);
  });

  it("prevents phantom no-op undo entries and preserves redoStack across no-op mutations", () => {
    const s = () => useDocumentStore.getState();

    s().addBalloon({
      id: "bal-real",
      viewId: 1,
      itemNumber: 1,
      quantity: 4,
      shape: "circle",
      leaderTargetMm: { x: 0, y: 0 },
      bubbleCenterMm: { x: 10, y: 10 },
    });
    s().setBomOverride("Root/SteelColumn", {
      xcafNodePath: "Root/SteelColumn",
      material: "A992 Steel",
    });
    s().toggleLayerVisibility(1);
    s().undo(); // Create a non-empty redoStack (length === 1)

    const undoBefore = s().undoStack.length;
    const redoBefore = s().redoStack.length;
    expect(undoBefore).toBe(2);
    expect(redoBefore).toBe(1);

    // No-op renumberBalloons (unknown ID, unchanged itemNumber, unchanged itemNumber+quantity)
    s().renumberBalloons([{ id: "bal-unknown", itemNumber: 99 }]);
    expect(s().undoStack).toHaveLength(undoBefore);
    expect(s().redoStack).toHaveLength(redoBefore);

    s().renumberBalloons([{ id: "bal-real", itemNumber: 1 }]);
    expect(s().undoStack).toHaveLength(undoBefore);
    expect(s().redoStack).toHaveLength(redoBefore);

    s().renumberBalloons([{ id: "bal-real", itemNumber: 1, quantity: 4 }]);
    expect(s().undoStack).toHaveLength(undoBefore);
    expect(s().redoStack).toHaveLength(redoBefore);

    // No-op setBomOverride (missing key -> null, identical override with different key order)
    s().setBomOverride("missing", null);
    expect(s().undoStack).toHaveLength(undoBefore);
    expect(s().redoStack).toHaveLength(redoBefore);

    s().setBomOverride("Root/SteelColumn", {
      material: "A992 Steel",
      xcafNodePath: "Root/SteelColumn",
    });
    expect(s().undoStack).toHaveLength(undoBefore);
    expect(s().redoStack).toHaveLength(redoBefore);

    // No-op hidden node mutations when hiddenNodeIds is empty
    s().setHiddenNodeIds([]);
    expect(s().undoStack).toHaveLength(undoBefore);
    expect(s().redoStack).toHaveLength(redoBefore);

    s().toggleNodesVisibility([1], false);
    expect(s().undoStack).toHaveLength(undoBefore);
    expect(s().redoStack).toHaveLength(redoBefore);

    s().isolateNodes([0, 1, 2]);
    expect(s().undoStack).toHaveLength(undoBefore);
    expect(s().redoStack).toHaveLength(redoBefore);

    // Seed non-empty hiddenNodeIds, establish redoStack again, and check unchanged no-ops
    s().setHiddenNodeIds([1]);
    s().toggleLayerVisibility(2);
    s().undo();
    const undoAfterHide = s().undoStack.length;
    const redoAfterHide = s().redoStack.length;
    expect(redoAfterHide).toBe(1);

    s().setHiddenNodeIds([1, 1]);
    s().toggleNodesVisibility([1], true);
    s().isolateNodes([0, 2]);
    expect(s().undoStack).toHaveLength(undoAfterHide);
    expect(s().redoStack).toHaveLength(redoAfterHide);

    // Real renumber mutation DOES push undo and clear redo
    s().renumberBalloons([{ id: "bal-real", itemNumber: 5, quantity: 6 }]);
    expect(s().doc.balloons[0].itemNumber).toBe(5);
    expect(s().doc.balloons[0].quantity).toBe(6);
    expect(s().undoStack).toHaveLength(undoAfterHide + 1);
    expect(s().redoStack).toHaveLength(0);
  });

  it("guards setActiveSheet membership and normalizes array bomOverrides in hydrateDocument", () => {
    const s = () => useDocumentStore.getState();

    // Nonexistent sheet ID must leave activeSheetId unchanged
    expect(s().doc.activeSheetId).toBe("sheet-1");
    s().setActiveSheet("sheet-ghost");
    expect(s().doc.activeSheetId).toBe("sheet-1");

    const sheet2Id = s().addSheet("Sheet 2");
    expect(s().doc.activeSheetId).toBe(sheet2Id);
    s().setActiveSheet("sheet-1");
    expect(s().doc.activeSheetId).toBe("sheet-1");
    s().setActiveSheet("sheet-ghost");
    expect(s().doc.activeSheetId).toBe("sheet-1");

    // Malformed array bomOverrides in JSON must normalize to plain object {}
    s().hydrateDocument('{"projectName":"ArrBom","bomOverrides":[]}');
    expect(s().doc.projectName).toBe("ArrBom");
    expect(Array.isArray(s().doc.bomOverrides)).toBe(false);
    expect(s().doc.bomOverrides).toEqual({});
  });

  it("clones caller objects in viewportStore so external mutation cannot desync state", () => {
    const vp = () => useViewportStore.getState();

    const sel: TypedSelection = { kind: "sketch", id: "sk-1" };
    vp().setSelection(sel);
    sel.kind = "xcaf";
    sel.id = 99;
    expect(vp().selection).toEqual({ kind: "sketch", id: "sk-1" });
    expect(vp().selectedEntityId).toBeNull();

    const xcafSel: TypedSelection = { kind: "xcaf", id: 42 };
    vp().setSelection(xcafSel);
    xcafSel.kind = "balloon";
    xcafSel.id = "bal-9";
    expect(vp().selection).toEqual({ kind: "xcaf", id: 42 });
    expect(vp().selectedEntityId).toBe(42);

    const progress = { jobId: 7, stage: "hlr_exact", percent: 25, message: "Running" };
    vp().setProjectionJob(7, progress);
    progress.percent = 99;
    progress.message = "Corrupted";
    expect(vp().projectionProgress).toEqual({
      jobId: 7,
      stage: "hlr_exact",
      percent: 25,
      message: "Running",
    });

    const nextProgress = { jobId: 7, stage: "hlr_exact", percent: 60, message: "Halfway" };
    vp().setProjectionProgress(nextProgress);
    nextProgress.percent = 0;
    expect(vp().projectionProgress?.percent).toBe(60);

    const modes = { intersection: true, quadrant: true };
    vp().setOsnapModes(modes);
    modes.intersection = false;
    expect(vp().osnapModes.intersection).toBe(true);
    expect(vp().osnapModes.quadrant).toBe(true);

    const pt = { x: 123, y: 456 };
    const snap = {
      kind: "endpoint" as const,
      pointMm: { x: 120, y: 450 },
      segmentIndex: 3,
      entityId: 8,
      distanceMm: 5,
    };
    vp().setCursorMm(pt, snap);
    pt.x = -1;
    snap.pointMm.x = -999;
    expect(vp().cursorMm).toEqual({ x: 123, y: 456 });
    expect(vp().activeSnap?.pointMm).toEqual({ x: 120, y: 450 });
  });
});
