import { beforeEach, describe, expect, it } from "vitest";
import {
  alignBalloonsMagnetically,
  distributeBalloons,
  snapBalloonToMagneticLine,
} from "@/engine/balloonLayout";
import {
  bomTableToCsv,
  buildBomTable,
  buildBomWithNodeIndex,
  syncBalloonsWithBom,
} from "@/engine/bomGenerator";
import {
  buildBreakLinesGeometry,
  buildDetailCalloutGeometry,
  buildSectionCalloutGeometry,
} from "@/engine/derivedViewGeometry";
import { buildExportOverlayPayload } from "@/engine/exportPayloadBuilder";
import { useDocumentStore } from "@/store/documentStore";
import { BalloonTool } from "@/tools/balloonTool";
import { BreakViewTool, DetailViewTool, SectionViewTool } from "@/tools/derivedViewTools";
import type { BalloonCallout, DrawingView, XcafTreeNode } from "@/types/cad";
import type { ToolContext } from "@/types/tools";

function makeNodes(): XcafTreeNode[] {
  return [
    {
      nodeId: 0,
      parentId: null,
      name: "RootAsm",
      layer: "0",
      rgba: 0xff888888,
      isAssembly: true,
      suppressed: false,
      instanceCount: 1,
    },
    {
      nodeId: 1,
      parentId: 0,
      name: "Column_A",
      fullPath: "RootAsm/Column_A",
      partNumber: "COL-400",
      description: "Steel Column",
      material: "S355",
      massKg: 120,
      layer: "1",
      rgba: 0xffef9a38,
      isAssembly: false,
      suppressed: false,
      instanceCount: 2,
    },
    {
      nodeId: 2,
      parentId: 0,
      name: "Column_B",
      fullPath: "RootAsm/Column_B",
      partNumber: "COL-400",
      description: "Steel Column",
      material: "S355",
      massKg: 120,
      layer: "1",
      rgba: 0xffef9a38,
      isAssembly: false,
      suppressed: false,
      instanceCount: 3,
    },
    {
      nodeId: 3,
      parentId: 0,
      name: "Guard_Rail",
      fullPath: "RootAsm/Guard_Rail",
      partNumber: "GRD-01",
      material: "Al 6061",
      massKg: 12,
      layer: "2",
      rgba: 0xff24b4f5,
      isAssembly: false,
      suppressed: false,
      instanceCount: 1,
    },
    {
      nodeId: 4,
      parentId: 0,
      name: "SuppressedPart",
      layer: "2",
      rgba: 0xff24b4f5,
      isAssembly: false,
      suppressed: true,
      instanceCount: 1,
    },
  ];
}

describe("Phase 2C: BOM, Magnetic Balloons, Derived Views & Export Overlay", () => {
  beforeEach(() => {
    useDocumentStore.getState().resetForTests();
  });

  it("groups duplicate parts, honors overrides, skips suppressed, and exports CSV", () => {
    const nodes = makeNodes();
    const bom = buildBomWithNodeIndex(nodes, {
      "RootAsm/Guard_Rail": {
        xcafNodePath: "RootAsm/Guard_Rail",
        description: "Safety Rail, Yellow",
      },
    });
    expect(bom.rows).toHaveLength(2);
    expect(bom.rows[0].partNumber).toBe("COL-400");
    expect(bom.rows[0].quantity).toBe(5);
    expect(bom.rows[0].massKg).toBe(600);
    expect(bom.rows[1].partNumber).toBe("GRD-01");
    expect(bom.nodeIdToItemNumber.get(1)).toBe(1);
    expect(bom.nodeIdToItemNumber.get(2)).toBe(1);
    expect(bom.nodeIdToItemNumber.get(3)).toBe(2);

    const hiddenFiltered = buildBomWithNodeIndex(nodes, {}, {
      respectHiddenNodes: true,
      hiddenNodeIds: [0],
    });
    expect(hiddenFiltered.rows).toHaveLength(0);

    const csv = bomTableToCsv(bom.rows);
    expect(csv).toContain("COL-400");
    expect(csv).toContain('"Safety Rail, Yellow"');
  });

  it("snaps, aligns without overlap, distributes, and syncs balloons with BOM", () => {
    const existing: BalloonCallout[] = [
      {
        id: "b1",
        viewId: 1,
        itemNumber: 1,
        shape: "split_circle",
        leaderTargetMm: { x: 0, y: 0 },
        bubbleCenterMm: { x: 100, y: 200 },
        xcafNodeId: 2,
      },
      {
        id: "b2",
        viewId: 1,
        itemNumber: 99,
        shape: "circle",
        leaderTargetMm: { x: 50, y: 0 },
        bubbleCenterMm: { x: 105, y: 202 },
        xcafNodeId: 3,
      },
    ];
    const snapped = snapBalloonToMagneticLine({ x: 300, y: 204 }, existing, 10);
    expect(snapped.snappedAxis).toBe("y");
    expect(snapped.pointMm.y).toBe(202);

    const aligned = alignBalloonsMagnetically(existing, "horizontal", 250, 20);
    expect(aligned[0].bubbleCenterMm.y).toBe(250);
    expect(aligned[1].bubbleCenterMm.x - aligned[0].bubbleCenterMm.x).toBeGreaterThanOrEqual(20);

    const dist = distributeBalloons(
      [
        ...existing,
        {
          id: "b3",
          viewId: 1,
          itemNumber: 3,
          shape: "circle",
          leaderTargetMm: { x: 200, y: 0 },
          bubbleCenterMm: { x: 300, y: 200 },
        },
      ],
      "horizontal"
    );
    expect(dist[1].bubbleCenterMm.x).toBeCloseTo(200, 3);

    const bom = buildBomWithNodeIndex(makeNodes());
    const updates = syncBalloonsWithBom(existing, bom);
    expect(updates).toEqual([
      { id: "b1", itemNumber: 1, quantity: 5 },
      { id: "b2", itemNumber: 2 },
    ]);
  });

  it("places balloons via BalloonTool and creates section/detail/break views", () => {
    const store = useDocumentStore.getState();
    store.setLoadedModelInfo({
      sourceModelPath: "/tmp/test.step",
      cachePath: "/tmp/test.edrawcache",
      sourceSha256: "abc",
      xcafNodes: makeNodes(),
    });

    const addedBalloons: BalloonCallout[] = [];
    const createdViews: Array<Omit<DrawingView, "id">> = [];
    const ctx: ToolContext = {
      setMeasuredDistanceMm: () => {},
      selectEntity: () => {},
      hitTestEntity: () => 2,
      getActiveViewId: () => 1,
      getActiveSheetId: () => "sheet-1",
      addBalloon: (b) => addedBalloons.push(b),
      createDerivedView: (v) => {
        createdViews.push(v);
        return 10 + createdViews.length;
      },
    };

    const bal = new BalloonTool();
    bal.onActivate(ctx);
    bal.onPointerDown({ worldMm: { x: 10, y: 20 }, screenX: 0, screenY: 0, button: 0, shiftKey: false, ctrlKey: false, metaKey: false }, ctx);
    bal.onPointerDown({ worldMm: { x: 60, y: 80 }, screenX: 0, screenY: 0, button: 0, shiftKey: false, ctrlKey: false, metaKey: false }, ctx);
    expect(addedBalloons).toHaveLength(1);
    expect(addedBalloons[0].xcafNodeId).toBe(2);
    expect(addedBalloons[0].itemNumber).toBe(1);

    const sec = new SectionViewTool();
    sec.onActivate(ctx);
    sec.onPointerDown({ worldMm: { x: 0, y: 0 }, screenX: 0, screenY: 0, button: 0, shiftKey: false, ctrlKey: false, metaKey: false }, ctx);
    sec.onPointerDown({ worldMm: { x: 500, y: 0 }, screenX: 0, screenY: 0, button: 0, shiftKey: false, ctrlKey: false, metaKey: false }, ctx);
    sec.onKeyDown({ key: "Enter", shiftKey: false, ctrlKey: false, metaKey: false, altKey: false }, ctx);

    const det = new DetailViewTool();
    det.onActivate(ctx);
    det.onPointerDown({ worldMm: { x: 100, y: 100 }, screenX: 0, screenY: 0, button: 0, shiftKey: false, ctrlKey: false, metaKey: false }, ctx);
    det.onPointerDown({ worldMm: { x: 250, y: 100 }, screenX: 0, screenY: 0, button: 0, shiftKey: false, ctrlKey: false, metaKey: false }, ctx);

    const brk = new BreakViewTool();
    brk.onActivate(ctx);
    brk.onPointerDown({ worldMm: { x: 1000, y: 0 }, screenX: 0, screenY: 0, button: 0, shiftKey: false, ctrlKey: false, metaKey: false }, ctx);
    brk.onPointerDown({ worldMm: { x: 4000, y: 100 }, screenX: 0, screenY: 0, button: 0, shiftKey: false, ctrlKey: false, metaKey: false }, ctx);

    expect(createdViews.map((v) => v.kind)).toEqual(["section_full", "detail", "break"]);
    expect(buildSectionCalloutGeometry(createdViews[0].cuttingPlanePolyline!, "A").labels).toHaveLength(2);
    expect(buildDetailCalloutGeometry({ x: 100, y: 100 }, 150, "B").label.text).toBe("DETAIL B");
    expect(buildBreakLinesGeometry([0, 0, 6000, 500], "x", [{ startMm: 1000, endMm: 4000 }], 50).polylines).toHaveLength(2);
  });

  it("builds composite sheet export overlay payload with sheet, viewTransform, BOM, dims, and balloons", () => {
    const store = useDocumentStore.getState();
    store.setLoadedModelInfo({
      sourceModelPath: "/tmp/test.step",
      cachePath: "/tmp/test.edrawcache",
      sourceSha256: "abc",
      xcafNodes: makeNodes(),
    });
    store.toggleNodesVisibility([0], true); // parent hidden should expand transitively
    const bom = buildBomWithNodeIndex(makeNodes());
    store.upsertBomTable(buildBomTable("sheet-1", { x: 500, y: 400 }, bom.rows));
    store.addSketchEntity({
      kind: "circle",
      id: "c1",
      layerId: 0,
      center: { x: 500, y: 500 },
      radiusMm: 200,
    });
    store.addDimension({
      id: "d1",
      viewId: 1,
      layerId: 0,
      kind: "linear",
      anchorsMm: [{ x: 0, y: 0 }, { x: 1000, y: 0 }],
      textPositionMm: { x: 500, y: -200 },
      measuredValueMm: 1000,
    });
    store.addBalloon({
      id: "bal1",
      viewId: 1,
      itemNumber: 1,
      shape: "split_circle",
      leaderTargetMm: { x: 200, y: 200 },
      bubbleCenterMm: { x: 400, y: 400 },
      quantity: 5,
    });

    const payload = buildExportOverlayPayload(useDocumentStore.getState().doc, {
      mode: "sheet",
      modelBbox2d: [0, 0, 10000, 5000],
    });
    expect(payload.schemaVersion).toBe(1);
    expect(payload.mode).toBe("sheet");
    expect(payload.sheet?.paperStandard).toBe("ISO_A1");
    expect(payload.viewTransform?.clipRectMm).toHaveLength(4);
    expect(payload.hiddenNodeIds).toEqual([0, 1, 2, 3, 4]);
    expect(payload.circles.length).toBeGreaterThanOrEqual(2);
    expect(payload.texts.some((t) => t.text === "COL-400")).toBe(true);
    expect(payload.texts.some((t) => t.text.includes("1000.0"))).toBe(true);
    expect(payload.polygons.length).toBeGreaterThanOrEqual(2);
  });
});
