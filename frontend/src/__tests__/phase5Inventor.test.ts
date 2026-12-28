import { describe, expect, it, beforeEach } from "vitest";
import { buildExportOverlayPayload } from "@/engine/exportPayloadBuilder";
import {
  decodeShadeBuffer,
  SHADE_HEADER_BYTES,
  SHADE_TRI_RECORD_BYTES,
  SHADE_TRI_RECORD_V2_BYTES,
  SHADE_VERSION,
  SHADE_VERSION_V2,
} from "@/engine/shadeDecoder";
import { computeSheetLayout, getSheetZoneRef } from "@/engine/sheetLayout";
import {
  computeWrappedCustomTableLayout,
  parseDelimitedTable,
  parseExcelClipboardToCustomTable,
  wrapTableCellText,
} from "@/engine/tableClipboard";
import {
  BUILTIN_TITLE_BLOCK_PRESETS,
  createInventorIsoTitleBlock,
} from "@/engine/titleBlockEngine";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import { BalloonTool } from "@/tools/balloonTool";
import type { ToolContext } from "@/types/tools";

function makeSyntheticShadeV1(viewId: number): ArrayBuffer {
  const buf = new ArrayBuffer(SHADE_HEADER_BYTES + SHADE_TRI_RECORD_BYTES);
  const dv = new DataView(buf);
  dv.setUint8(0, "E".charCodeAt(0));
  dv.setUint8(1, "D".charCodeAt(0));
  dv.setUint8(2, "S".charCodeAt(0));
  dv.setUint8(3, "H".charCodeAt(0));
  dv.setUint32(4, SHADE_VERSION, true);
  dv.setUint32(8, viewId, true);
  dv.setUint32(12, 1, true);
  dv.setFloat64(16, 100, true);
  dv.setFloat64(24, 200, true);

  const b = SHADE_HEADER_BYTES;
  dv.setFloat32(b + 0, 0, true);
  dv.setFloat32(b + 4, 0, true);
  dv.setFloat32(b + 8, 10, true);
  dv.setFloat32(b + 12, 0, true);
  dv.setFloat32(b + 16, 0, true);
  dv.setFloat32(b + 20, 10, true);
  dv.setUint32(b + 24, 0xff4aa316, true);
  dv.setUint32(b + 28, 42, true);
  dv.setUint32(b + 32, 3, true);
  return buf;
}

function makeSyntheticShadeV2(viewId: number): ArrayBuffer {
  const buf = new ArrayBuffer(SHADE_HEADER_BYTES + SHADE_TRI_RECORD_V2_BYTES);
  const dv = new DataView(buf);
  dv.setUint8(0, "E".charCodeAt(0));
  dv.setUint8(1, "D".charCodeAt(0));
  dv.setUint8(2, "S".charCodeAt(0));
  dv.setUint8(3, "H".charCodeAt(0));
  dv.setUint32(4, SHADE_VERSION_V2, true);
  dv.setUint32(8, viewId, true);
  dv.setUint32(12, 1, true);
  dv.setFloat64(16, 50, true);
  dv.setFloat64(24, 75, true);

  const b = SHADE_HEADER_BYTES;
  dv.setFloat32(b + 0, 1, true);
  dv.setFloat32(b + 4, 2, true);
  dv.setFloat32(b + 8, 0.15, true);
  dv.setFloat32(b + 12, 11, true);
  dv.setFloat32(b + 16, 2, true);
  dv.setFloat32(b + 20, 0.55, true);
  dv.setFloat32(b + 24, 1, true);
  dv.setFloat32(b + 28, 12, true);
  dv.setFloat32(b + 32, 0.9, true);
  dv.setUint32(b + 36, 0xff2626dc, true);
  dv.setUint32(b + 40, 77, true);
  dv.setUint32(b + 44, 5, true);
  return buf;
}

function makeMockToolContext(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    setMeasuredDistanceMm: () => {},
    selectEntity: () => {},
    hitTestEntity: () => null,
    getActiveLayerId: () => 0,
    getActiveViewId: () => 1,
    getActiveSheetId: () => "sheet-1",
    getPxPerMm: () => 1,
    requestRender: () => {},
    ...overrides,
  };
}

const INITIAL_DOC_JSON = useDocumentStore.getState().serializeDocument();

describe("Phase 5: Inventor rendering & drawing workflows", () => {
  beforeEach(() => {
    useDocumentStore.getState().hydrateDocument(INITIAL_DOC_JSON);
    useViewportStore.setState({
      balloonDraft: {
        mode: "custom",
        nextLabel: "1",
        autoIncrement: true,
        shape: "circle",
        leaderStyle: "arrow",
      },
    });
  });

  it("parses RFC-4180 Excel TSV/CSV, merged title banners, quoted multiline cells, and wraps dynamically", () => {
    const tsv = [
      "EQUIPMENT DESIGNATION\t\t",
      "ITEM\tPART NO\tDESCRIPTION",
      '1\tCON-1001\t"Main Overhead\nConduit Run Alpha"',
      "2\tPN-LONGUNSPACEDPART1234567890\tSupport Bracket",
    ].join("\n");

    const parsed = parseDelimitedTable(tsv);
    expect(parsed.length).toBe(4);
    expect(parsed[0][0]).toBe("EQUIPMENT DESIGNATION");
    expect(parsed[2][2]).toBe("Main Overhead\nConduit Run Alpha");

    const csv = 'A,B\n"One, ""quoted""","Line1\nLine2"';
    const csvRows = parseDelimitedTable(csv);
    expect(csvRows).toEqual([
      ["A", "B"],
      ['One, "quoted"', "Line1\nLine2"],
    ]);

    const table = parseExcelClipboardToCustomTable(tsv, "sheet-1", { x: 40, y: 30 });
    expect(table).not.toBeNull();
    expect(table!.title).toBe("EQUIPMENT DESIGNATION");
    expect(table!.columns.map((c) => c.header)).toEqual(["ITEM", "PART NO", "DESCRIPTION"]);
    expect(table!.rows.length).toBe(2);

    const wrapped = wrapTableCellText("Main Overhead\nConduit Run Alpha Beta Gamma", 24, 2.2);
    expect(wrapped.length).toBeGreaterThanOrEqual(3);

    const narrowed = {
      ...table!,
      columns: table!.columns.map((c, idx) => (idx === 2 ? { ...c, widthMm: 22 } : c)),
    };
    const lay = computeWrappedCustomTableLayout(narrowed);
    expect(lay.showTitle).toBe(true);
    expect(lay.rowHeightsMm[0]).toBeGreaterThan(narrowed.rowHeightMm ?? 5.5);
    expect(lay.totalHeightMm).toBeGreaterThan(
      lay.titleHeightMm + lay.headerHeightMm + (narrowed.rowHeightMm ?? 5.5) * 2
    );
  });

  it("decodes both EDSH v1 (36B) and EDSH v2 (48B with zRelF32)", () => {
    const m1 = decodeShadeBuffer(makeSyntheticShadeV1(7));
    expect(m1).not.toBeNull();
    expect(m1!.viewId).toBe(7);
    expect(m1!.zRelF32).toBeUndefined();
    expect(m1!.entityIds[0]).toBe(42);
    expect(m1!.rgba[0]).toBe(0xff4aa316);

    const m2 = decodeShadeBuffer(makeSyntheticShadeV2(19));
    expect(m2).not.toBeNull();
    expect(m2!.viewId).toBe(19);
    expect(m2!.zRelF32).toBeDefined();
    expect(m2!.zRelF32![0]).toBeCloseTo(0.15, 5);
    expect(m2!.zRelF32![1]).toBeCloseTo(0.55, 5);
    expect(m2!.zRelF32![2]).toBeCloseTo(0.9, 5);
    expect(m2!.entityIds[0]).toBe(77);
    expect(m2!.layerIds[0]).toBe(5);
  });

  it("preserves BUILTIN_TITLE_BLOCK_PRESETS length 4 and computes Inventor 12x8 zone references", () => {
    expect(BUILTIN_TITLE_BLOCK_PRESETS.length).toBe(4);
    const inv = createInventorIsoTitleBlock();
    expect(inv.id).toBe("inventor-a1-12x8");
    expect(inv.zoneColumns).toBe(12);
    expect(inv.zoneRows).toBe(8);
    expect(inv.reverseZoneColumns).toBe(true);
    expect(inv.bottomToTopZoneRows).toBe(true);

    const docStore = useDocumentStore.getState();
    const sheetId = docStore.doc.activeSheetId;
    docStore.updateSheet(sheetId, { paperStandard: "ISO_A1", widthMm: 841, heightMm: 594 });
    docStore.updateTitleBlock(sheetId, inv);

    const updated = useDocumentStore.getState().doc;
    const sheet = updated.sheets.find((s) => s.id === sheetId)!;
    const layout = computeSheetLayout(sheet, updated, updated.views[0]);

    const colLabels = layout.zoneLabels
      .filter((z) => /^\d+$/.test(z.text) && z.y < 20)
      .map((z) => z.text);
    const rowLabels = layout.zoneLabels
      .filter((z) => /^[A-H]$/.test(z.text) && z.x < 20)
      .map((z) => z.text);
    expect(colLabels.length).toBe(12);
    expect(rowLabels.length).toBe(8);
    expect(colLabels[0]).toBe("12");
    expect(colLabels[11]).toBe("1");
    expect(rowLabels[0]).toBe("A");
    expect(rowLabels[7]).toBe("H");

    // Bottom-left inside border -> .A12, top-right -> .H1
    expect(
      getSheetZoneRef(layout, {
        x: layout.borderRect.x + 5,
        y: layout.borderRect.y + 5,
      }, 12, 8, true, true)
    ).toBe(".A12");
    expect(
      getSheetZoneRef(layout, {
        x: layout.borderRect.x + layout.borderRect.width - 5,
        y: layout.borderRect.y + layout.borderRect.height - 5,
      }, 12, 8, true, true)
    ).toBe(".H1");
  });

  it("tracks global & per-view appearance overrides, resetNodesOverrides, undo/redo, and hydrateDocument", () => {
    const ds = useDocumentStore.getState();
    const viewId = ds.doc.activeViewId;

    ds.setNodesColorOverride([10, 11], 0xff4aa316); // global green
    ds.setNodesOpacityOverride([10], 0.35);
    ds.setNodesLineweightOverride([10], 0.7);
    ds.setNodesLinetypeOverride([10], "Hidden");

    // Per-view overrides
    ds.setNodesColorOverride([10], 0xff2626dc, viewId);
    ds.setNodesOpacityOverride([10], 0.2, viewId);
    ds.setNodesLineweightOverride([10], 0.5, viewId);
    ds.setNodesLinetypeOverride([10], "Phantom", viewId);
    ds.assignNodesToLayer([10], 2, viewId);
    ds.toggleNodesVisibility([11], true, viewId);

    let d = useDocumentStore.getState().doc;
    expect(d.nodeColorOverrides[10]).toBe(0xff4aa316);
    expect(d.nodeOpacityOverrides[10]).toBeCloseTo(0.35, 5);
    expect(d.nodeLineweightOverrides[10]).toBe(0.7);
    expect(d.nodeLinetypeOverrides[10]).toBe("Hidden");

    let v = d.views.find((vw) => vw.id === viewId)!;
    expect(v.nodeColorOverrides?.[10]).toBe(0xff2626dc);
    expect(v.nodeOpacityOverrides?.[10]).toBeCloseTo(0.2, 5);
    expect(v.nodeLineweightOverrides?.[10]).toBe(0.5);
    expect(v.nodeLinetypeOverrides?.[10]).toBe("Phantom");
    expect(v.nodeLayerOverrides?.[10]).toBe(2);
    expect(v.hiddenNodeIds).toEqual([11]);

    // Reset per-view overrides + verify Undo/Redo
    ds.resetNodesOverrides([10], viewId);
    v = useDocumentStore.getState().doc.views.find((vw) => vw.id === viewId)!;
    expect(v.nodeColorOverrides?.[10]).toBeUndefined();
    expect(v.nodeOpacityOverrides?.[10]).toBeUndefined();

    useDocumentStore.getState().undo();
    v = useDocumentStore.getState().doc.views.find((vw) => vw.id === viewId)!;
    expect(v.nodeColorOverrides?.[10]).toBe(0xff2626dc);
    expect(v.nodeOpacityOverrides?.[10]).toBeCloseTo(0.2, 5);

    useDocumentStore.getState().redo();
    v = useDocumentStore.getState().doc.views.find((vw) => vw.id === viewId)!;
    expect(v.nodeColorOverrides?.[10]).toBeUndefined();

    // Hydrate round-trip preserves global + per-view maps
    const serialized = JSON.stringify(useDocumentStore.getState().doc);
    useDocumentStore.getState().hydrateDocument(INITIAL_DOC_JSON);
    useDocumentStore.getState().hydrateDocument(serialized);
    d = useDocumentStore.getState().doc;
    expect(d.nodeColorOverrides[10]).toBe(0xff4aa316);
    expect(d.nodeOpacityOverrides[10]).toBeCloseTo(0.35, 5);
    expect(d.nodeLineweightOverrides[10]).toBe(0.7);
    expect(d.nodeLinetypeOverrides[10]).toBe("Hidden");
    v = d.views.find((vw) => vw.id === viewId)!;
    expect(v.hiddenNodeIds).toEqual([11]);
  });

  it("auto-increments custom BalloonTool labels (1->2, A1->A2) and attaches leaderStyle", () => {
    const added: Array<{ customLabel?: string; leaderStyle?: string; itemNumber: number }> = [];
    const ctx = makeMockToolContext({
      addBalloon: (b) => added.push(b),
    });
    const tool = new BalloonTool();

    // Numeric: "1" -> "2"
    useViewportStore.getState().setBalloonDraft({
      mode: "custom",
      nextLabel: "1",
      autoIncrement: true,
      leaderStyle: "dot",
    });
    tool.onPointerDown({ worldMm: { x: 0, y: 0 }, screenX: 0, screenY: 0, button: 0, shiftKey: false, ctrlKey: false, metaKey: false }, ctx);
    tool.onPointerDown({ worldMm: { x: 20, y: 20 }, screenX: 20, screenY: 20, button: 0, shiftKey: false, ctrlKey: false, metaKey: false }, ctx);
    expect(added[0].customLabel).toBe("1");
    expect(added[0].itemNumber).toBe(1);
    expect(added[0].leaderStyle).toBe("dot");
    expect(useViewportStore.getState().balloonDraft.nextLabel).toBe("2");

    // Alphanumeric: "A1" -> "A2"
    useViewportStore.getState().setBalloonDraft({
      nextLabel: "A1",
      leaderStyle: "arrow",
    });
    tool.onPointerDown({ worldMm: { x: 10, y: 0 }, screenX: 10, screenY: 0, button: 0, shiftKey: false, ctrlKey: false, metaKey: false }, ctx);
    tool.onPointerDown({ worldMm: { x: 30, y: 20 }, screenX: 30, screenY: 20, button: 0, shiftKey: false, ctrlKey: false, metaKey: false }, ctx);
    expect(added[1].customLabel).toBe("A1");
    expect(added[1].leaderStyle).toBe("arrow");
    expect(useViewportStore.getState().balloonDraft.nextLabel).toBe("A2");
  });

  it("serializes layer opacity, per-view overrides, clipCircleMm, 2-line zone captions, and wrapped tables in export payload", () => {
    const ds = useDocumentStore.getState();
    const sheetId = ds.doc.activeSheetId;
    ds.updateSheet(sheetId, { paperStandard: "ISO_A1", widthMm: 841, heightMm: 594 });
    ds.updateTitleBlock(sheetId, createInventorIsoTitleBlock());
    ds.updateLayer(0, { opacity: 0.65 });
    ds.setNodesOpacityOverride([5], 0.35);
    ds.setNodesColorOverride([5], 0xff4aa316);

    const detailId = ds.addView({
      sheetId,
      parentViewId: 1,
      detailCenterMm: { x: 20000, y: 10000 },
      detailRadiusMm: 2500,
      name: "Detail B",
      label: "B",
      kind: "detail",
      orientation: "top",
      projectionTier: "HlrPoly",
      displayStyle: "shaded_color",
      detailBoundaryStyle: "circle",
      showLabel: true,
      showZoneRef: true,
      scale: 0.02,
      originMm: { x: 0, y: 0 },
      viewMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      viewportRectMm: { x: 500, y: 300, width: 140, height: 140 },
      zCut: { enabled: false, zMinMm: 0, zMaxMm: 1000, cutFillHatchPattern: "ANSI31", cutFillRgba: 0xff94a3b8 },
      nodeOpacityOverrides: { 5: 0.25 },
      nodeColorOverrides: { 5: 0xff2626dc },
    });

    const tbl = parseExcelClipboardToCustomTable(
      "CONDUIT SCHEDULE\t\nTAG\tNOTE\nC-01\tWrapped line one and two and three",
      sheetId,
      { x: 40, y: 40 }
    )!;
    ds.upsertCustomTable(tbl);

    const doc = useDocumentStore.getState().doc;
    const viewBboxes = new Map<number, [number, number, number, number]>([
      [1, [0, 0, 40000, 20000]],
      [detailId, [0, 0, 5000, 5000]],
    ]);
    const payload = buildExportOverlayPayload(doc, {
      mode: "sheet",
      activeSheetId: sheetId,
      activeViewId: detailId,
      modelBbox2d: [0, 0, 40000, 20000],
      viewBboxes,
    });

    const layer0 = payload.layers.find((l) => l.id === 0);
    expect(layer0?.opacity).toBeCloseTo(0.65, 5);
    expect(payload.nodeOpacityOverrides?.[5]).toBeCloseTo(0.35, 5);
    expect(payload.nodeColorOverrides?.[5]).toBe(0xff4aa316);

    const detailExport = payload.viewTransform;
    expect(detailExport?.clipCircleMm).toEqual([570, 370, 70]);
    expect(detailExport?.nodeOpacityOverrides?.[5]).toBeCloseTo(0.25, 5);
    expect(detailExport?.nodeColorOverrides?.[5]).toBe(0xff2626dc);

    expect(payload.texts.some((t) => t.text.includes("DETAIL B"))).toBe(true);
    expect(payload.texts.some((t) => t.text.includes("SCALE") && t.text.includes("."))).toBe(true);
    expect(payload.texts.some((t) => t.text === "CONDUIT SCHEDULE")).toBe(true);
    expect(payload.texts.some((t) => t.text.includes("Wrapped line"))).toBe(true);
  });
});
