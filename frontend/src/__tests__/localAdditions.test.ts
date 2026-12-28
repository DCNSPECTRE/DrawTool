import { beforeEach, describe, expect, it } from "vitest";
import { buildLeaderNoteGeometry, buildRevisionCloudGeometry } from "@/engine/annotationGeometry";
import { buildExportOverlayPayload } from "@/engine/exportPayloadBuilder";
import { buildCompassGeometry, buildScaleBarGeometry } from "@/engine/sheetAnnotationsGeometry";
import { computeAlignedViewPosition } from "@/engine/viewAlignment";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";

describe("local-additions port", () => {
  beforeEach(() => {
    useDocumentStore.getState().resetForTests();
    useViewportStore.getState().resetForTests();
  });

  it("builds scale bar geometry in alternating and tick styles across units", () => {
    const alt = buildScaleBarGeometry(
      {
        id: "sb-1",
        sheetId: "sheet-1",
        originMm: { x: 20, y: 20 },
        widthMm: 100,
        heightMm: 5,
        divisions: 4,
        units: "mm",
        style: "alternating",
      },
      0.01
    );
    expect(alt.rects).toHaveLength(4);
    expect(alt.rects[0].filled).toBe(true);
    expect(alt.rects[1].filled).toBe(false);
    expect(alt.texts.some((t) => t.text.includes("SCALE 1:100"))).toBe(true);

    const ticks = buildScaleBarGeometry(
      {
        id: "sb-2",
        sheetId: "sheet-1",
        originMm: { x: 10, y: 10 },
        widthMm: 80,
        heightMm: 4,
        divisions: 4,
        units: "m",
        style: "ticks",
        label: "SITE BAR",
      },
      0.005
    );
    expect(ticks.rects).toHaveLength(0);
    expect(ticks.lines.length).toBeGreaterThanOrEqual(5);
    expect(ticks.texts.some((t) => t.text === "SITE BAR")).toBe(true);
    expect(ticks.texts.some((t) => t.text.endsWith("m"))).toBe(true);

    const ft = buildScaleBarGeometry(
      {
        id: "sb-3",
        sheetId: "sheet-1",
        originMm: { x: 0, y: 0 },
        widthMm: 60,
        heightMm: 4,
        divisions: 2,
        units: "ft",
        style: "ticks",
      },
      0.02
    );
    expect(ft.texts.some((t) => t.text.endsWith("ft"))).toBe(true);
  });

  it("builds north_arrow and compass_rose geometry with rotation", () => {
    const arrow0 = buildCompassGeometry({
      id: "c1",
      sheetId: "sheet-1",
      originMm: { x: 100, y: 100 },
      radiusMm: 16,
      rotationDeg: 0,
      style: "north_arrow",
      label: "N",
    });
    const arrow90 = buildCompassGeometry({
      id: "c2",
      sheetId: "sheet-1",
      originMm: { x: 100, y: 100 },
      radiusMm: 16,
      rotationDeg: 90,
      style: "north_arrow",
      label: "N",
    });
    expect(arrow0.circles).toHaveLength(1);
    expect(arrow0.polygons).toHaveLength(2);
    expect(arrow0.texts[0].text).toBe("N");
    expect(arrow90.texts[0].x).toBeLessThan(arrow0.texts[0].x - 10);

    const rose = buildCompassGeometry({
      id: "c3",
      sheetId: "sheet-1",
      originMm: { x: 100, y: 100 },
      radiusMm: 20,
      rotationDeg: 0,
      style: "compass_rose",
    });
    expect(rose.circles).toHaveLength(2);
    expect(rose.texts.map((t) => t.text).sort()).toEqual(["E", "N", "S", "W"]);
  });

  it("builds outward and inward revision cloud geometry for polygons and p0/p1 boxes", () => {
    const boxOut = buildRevisionCloudGeometry({
      p0: { x: 0, y: 0 },
      p1: { x: 40, y: 30 },
      arcChordMm: 10,
      inverted: false,
    });
    const boxIn = buildRevisionCloudGeometry({
      p0: { x: 0, y: 0 },
      p1: { x: 40, y: 30 },
      arcChordMm: 10,
      inverted: true,
    });
    expect(boxOut.arcs.length).toBeGreaterThan(8);
    expect(boxIn.arcs.length).toBe(boxOut.arcs.length);
    expect(boxOut.arcs[0].bulgeSign).toBe(-boxIn.arcs[0].bulgeSign);

    const poly = buildRevisionCloudGeometry({
      points: [
        { x: 0, y: 0 },
        { x: 50, y: 0 },
        { x: 25, y: 40 },
      ],
      closed: true,
      arcChordMm: 12,
      inverted: true,
    });
    expect(poly.sampledPolyline.length).toBeGreaterThan(20);
  });

  it("builds leader note geometry for all arrow styles and multi-line text", () => {
    const base = {
      arrowTipMm: { x: 10, y: 10 },
      elbowMm: { x: 30, y: 25 },
      text: "LINE 1\nLINE 2\nLINE 3",
      fontSizeMm: 4,
    };
    const filled = buildLeaderNoteGeometry({ ...base, arrowStyle: "closed_filled" });
    expect(filled.arrowPolygon).toHaveLength(3);
    expect(filled.lines).toEqual(["LINE 1", "LINE 2", "LINE 3"]);
    expect(filled.textAlign).toBe("left");

    const open = buildLeaderNoteGeometry({ ...base, arrowStyle: "open" });
    expect(open.arrowLines).toHaveLength(2);
    expect(open.arrowPolygon).toBeNull();

    const dot = buildLeaderNoteGeometry({ ...base, arrowStyle: "dot" });
    expect(dot.arrowDot).not.toBeNull();

    const none = buildLeaderNoteGeometry({ ...base, arrowStyle: "none" });
    expect(none.arrowPolygon).toBeNull();
    expect(none.arrowLines).toHaveLength(0);
    expect(none.arrowDot).toBeNull();
  });

  it("snaps view centers with computeAlignedViewPosition and bypasses with Shift", () => {
    const resSnap = computeAlignedViewPosition(
      { id: 2, parentViewId: 1, sheetId: "sheet-1" },
      { x: 103, y: 204 },
      [{ id: 1, centerMm: { x: 100, y: 200 } }],
      { shiftKey: false, snapThresholdMm: 6 }
    );
    expect(resSnap.centerMm).toEqual({ x: 100, y: 200 });
    expect(resSnap.alignedAxis).toBe("both");
    expect(resSnap.guideLines).toHaveLength(2);

    const resBypass = computeAlignedViewPosition(
      { id: 2, parentViewId: 1, sheetId: "sheet-1" },
      { x: 103, y: 204 },
      [{ id: 1, centerMm: { x: 100, y: 200 } }],
      { shiftKey: true, snapThresholdMm: 6 }
    );
    expect(resBypass.centerMm).toEqual({ x: 103, y: 204 });
    expect(resBypass.alignedAxis).toBeNull();
    expect(resBypass.guideLines).toHaveLength(0);
  });

  it("isolates cameras per workspace mode and per sheet", () => {
    const vp = useViewportStore.getState();
    expect(vp.workspaceMode).toBe("model");
    vp.setCamera(1000, 2000, 0.05);

    vp.setWorkspaceMode("sheet", "sheet-1");
    useViewportStore.getState().setCamera(420, 297, 1.2, "sheet-1");

    useViewportStore.getState().switchActiveSheetCamera("sheet-2");
    useViewportStore.getState().setCamera(200, 150, 2.5, "sheet-2");

    useViewportStore.getState().switchActiveSheetCamera("sheet-1");
    expect(useViewportStore.getState().cameraCenterXMm).toBeCloseTo(420);
    expect(useViewportStore.getState().pxPerMm).toBeCloseTo(1.2);

    useViewportStore.getState().setWorkspaceMode("model");
    expect(useViewportStore.getState().cameraCenterXMm).toBeCloseTo(1000);
    expect(useViewportStore.getState().cameraCenterYMm).toBeCloseTo(2000);
    expect(useViewportStore.getState().pxPerMm).toBeCloseTo(0.05);
  });

  it("supports undo/redo and hydrateDocument round-trip for overrides, tables, scale bars, and compasses", () => {
    const ds = useDocumentStore.getState();
    const nextLayers = {
      ...ds.doc.layers,
      2: {
        id: 2,
        name: "Steel",
        visible: true,
        frozen: false,
        locked: false,
        colorOverrideRgba: 0xff00ff00,
        lineweightMm: 0.35 as const,
        linetype: "Continuous" as const,
        plottable: true,
        sourceRgbMatch: 0xff00ff00,
      },
    };
    ds.applyAutoColorAndLayers(
      nextLayers,
      new Map([[1, 2]]),
      new Map([[1, 0xff112233]])
    );
    expect(useDocumentStore.getState().doc.nodeLayerOverrides[1]).toBe(2);
    expect(useDocumentStore.getState().doc.nodeColorOverrides[1]).toBe(0xff112233);

    ds.assignNodesToLayer([2], 2);
    ds.setNodesColorOverride([2], 0xff445566);
    ds.undo();
    expect(useDocumentStore.getState().doc.nodeColorOverrides[2]).toBeUndefined();
    ds.redo();
    expect(useDocumentStore.getState().doc.nodeColorOverrides[2]).toBe(0xff445566);

    ds.upsertCustomTable({
      id: "ct-1",
      sheetId: "sheet-1",
      title: "Equip",
      originMm: { x: 40, y: 80 },
      columns: [
        { id: "a", header: "TAG", widthMm: 20 },
        { id: "b", header: "DESC", widthMm: 40 },
      ],
      rows: [["E1", "Pump"]],
      rowHeightMm: 6.5,
    });
    ds.updateCustomTable("ct-1", { title: "Equipment" });
    ds.addScaleBar({
      id: "sb-1",
      sheetId: "sheet-1",
      originMm: { x: 30, y: 20 },
      widthMm: 80,
      heightMm: 4,
      divisions: 4,
      units: "mm",
      style: "alternating",
    });
    ds.updateScaleBar("sb-1", { divisions: 5 });
    ds.addCompass({
      id: "cmp-1",
      sheetId: "sheet-1",
      originMm: { x: 750, y: 520 },
      radiusMm: 16,
      rotationDeg: 15,
      style: "compass_rose",
      label: "TN",
    });
    ds.updateCompass("cmp-1", { rotationDeg: 30 });

    const serialized = useDocumentStore.getState().serializeDocument();
    useDocumentStore.getState().resetForTests();
    useDocumentStore.getState().hydrateDocument(serialized);

    const hydrated = useDocumentStore.getState().doc;
    expect(hydrated.nodeLayerOverrides[1]).toBe(2);
    expect(hydrated.nodeColorOverrides[2]).toBe(0xff445566);
    expect(hydrated.customTables[0].title).toBe("Equipment");
    expect(hydrated.scaleBars[0].divisions).toBe(5);
    expect(hydrated.compasses[0].rotationDeg).toBe(30);

    ds.deleteCustomTable("ct-1");
    ds.deleteScaleBar("sb-1");
    ds.deleteCompass("cmp-1");
    expect(useDocumentStore.getState().doc.customTables).toHaveLength(0);
    expect(useDocumentStore.getState().doc.scaleBars).toHaveLength(0);
    expect(useDocumentStore.getState().doc.compasses).toHaveLength(0);
  });

  it("exports sheet overlay without permanent dashed viewport box and includes all new entities", () => {
    const ds = useDocumentStore.getState();
    ds.assignNodesToLayer([1], 0);
    ds.setNodesColorOverride([1], 0xff22aaee);
    ds.upsertBomTable({
      id: "bom-1",
      sheetId: "sheet-1",
      originMm: { x: 500, y: 400 },
      columns: [
        { key: "itemNumber", header: "NO", widthMm: 14 },
        { key: "partNumber", header: "CODE", widthMm: 30 },
        { key: "vendor", header: "VENDOR", widthMm: 28 },
      ],
      rows: [
        {
          itemNumber: 1,
          xcafNodeId: 1,
          partNumber: "PN-001",
          description: "Col",
          material: "Steel",
          quantity: 4,
          massKg: 120,
          customProperties: { vendor: "ACME" },
        },
      ],
    });
    ds.upsertCustomTable({
      id: "ct-1",
      sheetId: "sheet-1",
      title: "SCHEDULE",
      originMm: { x: 40, y: 120 },
      columns: [{ id: "c1", header: "TAG", widthMm: 25 }],
      rows: [["V-01"]],
      rowHeightMm: 6.5,
    });
    ds.addScaleBar({
      id: "sb-1",
      sheetId: "sheet-1",
      originMm: { x: 40, y: 30 },
      widthMm: 80,
      heightMm: 4,
      divisions: 4,
      units: "mm",
      style: "alternating",
    });
    ds.addCompass({
      id: "cmp-1",
      sheetId: "sheet-1",
      originMm: { x: 760, y: 520 },
      radiusMm: 16,
      rotationDeg: 0,
      style: "north_arrow",
      label: "NORTH",
    });
    ds.addRevisionCloud({
      id: "rc-1",
      sheetId: "sheet-1",
      layerId: 0,
      p0: { x: 100, y: 100 },
      p1: { x: 160, y: 140 },
      inverted: true,
      arcChordMm: 12,
      label: "REV IN",
    });
    ds.addLeaderNote({
      id: "ln-1",
      sheetId: "sheet-1",
      layerId: 0,
      arrowTipMm: { x: 200, y: 200 },
      elbowMm: { x: 230, y: 220 },
      text: "NOTE A\nNOTE B",
      fontSizeMm: 3.5,
      arrowStyle: "closed_filled",
    });

    const payload = buildExportOverlayPayload(useDocumentStore.getState().doc, {
      mode: "sheet",
      activeSheetId: "sheet-1",
      activeViewId: 1,
      modelBbox2d: [0, 0, 10000, 5000],
    });

    expect(payload.viewTransform?.clipRectMm).toBeDefined();
    expect(
      payload.polylines.some((pl) => pl.linetype === "Hidden" && pl.lineweightMm === 0.18)
    ).toBe(false);
    expect(payload.nodeLayerOverrides?.["1"]).toBe(0);
    expect(payload.nodeColorOverrides?.["1"]).toBe(0xff22aaee);
    const textValues = payload.texts.map((t) => t.text);
    expect(textValues).toContain("VENDOR");
    expect(textValues).toContain("ACME");
    expect(textValues).toContain("SCHEDULE");
    expect(textValues).toContain("NORTH");
    expect(textValues).toContain("REV IN");
    expect(textValues).toContain("NOTE A");
    expect(textValues).toContain("NOTE B");
  });
});
