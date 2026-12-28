import { beforeEach, describe, expect, it } from "vitest";
import { encodeProjection2DBuffer } from "@shared/cache-format/edrawcache_format";
import { buildExportOverlayPayload } from "@/engine/exportPayloadBuilder";
import { geometryStore } from "@/engine/geometryStore";
import { applyRgbaOpacity, resolveEntityTextStyle } from "@/engine/textStyleResolver";
import { bodyDisplayStyleToCode } from "@/engine/webgl2Renderer";
import { createDefaultTextSettings, useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import { ALL_LINETYPES } from "@/types/cad";

function makeMinimalEd2dBuffer(viewId: number): ArrayBuffer {
  return encodeProjection2DBuffer({
    viewId,
    segmentCount: 1,
    originXMm: 0,
    originYMm: 0,
    bbox2d: [0, 0, 100, 50],
    coordsMm: new Float64Array([0, 0, 100, 50]),
    rgba: new Uint32Array([0xff4aa316]),
    layerIds: new Uint32Array([0]),
    entityIds: new Uint32Array([7]),
    styleFlags: new Uint32Array([0]),
  });
}

describe("Phase 6 Additions", () => {
  beforeEach(() => {
    useDocumentStore.getState().hydrateDocument(
      JSON.stringify({
        schemaVersion: 1,
        projectName: "Phase6 Test",
        author: "QA",
        revision: "A",
        documentDateIso: "2026-12-28",
        sheets: [
          {
            id: "sheet-1",
            number: "S-101",
            name: "Sheet 1",
            paperStandard: "ISO_A1",
            widthMm: 841,
            heightMm: 594,
            titleBlock: {
              id: "tb-1",
              name: "Default",
              widthMm: 180,
              heightMm: 52,
              borderZoneGrid: true,
              zoneColumns: 8,
              zoneRows: 6,
              vectorLogoPaths: [],
              defaultFontFamily: "'Courier New', Courier, monospace",
              fields: [
                {
                  key: "title",
                  label: "TITLE",
                  templateText: "{{project.name}}",
                  xMm: 6,
                  yMm: 30,
                  fontSizeMm: 4,
                  fontFamily: "'Times New Roman', Georgia, serif",
                  italic: true,
                  bold: true,
                },
              ],
            },
          },
        ],
        activeSheetId: "sheet-1",
        views: [
          {
            id: 1,
            sheetId: "sheet-1",
            name: "Front",
            kind: "orthographic",
            orientation: "front",
            projectionTier: "FastPreview",
            displayStyle: "wireframe_no_hidden_bw",
            scale: 1,
            originMm: { x: 0, y: 0 },
            viewportRectMm: { x: 80, y: 120, width: 120, height: 80 },
            viewMatrix: [
              1, 0, 0, 0,
              0, 1, 0, 0,
              0, 0, 1, 0,
              0, 0, 0, 1,
            ],
            zCut: {
              enabled: false,
              zMinMm: 0,
              zMaxMm: 1000,
              cutFillHatchPattern: "ANSI31",
              cutFillRgba: 0xff94a3b8,
            },
          },
        ],
        activeViewId: 1,
        xcafNodes: [
          {
            nodeId: 1,
            parentId: null,
            name: "Bracket",
            layer: "0",
            rgba: 0xff808080,
            isAssembly: false,
            suppressed: false,
            instanceCount: 1,
          },
          {
            nodeId: 2,
            parentId: null,
            name: "Housing",
            layer: "0",
            rgba: 0xffeb6325,
            isAssembly: false,
            suppressed: false,
            instanceCount: 1,
          },
        ],
      })
    );
    useViewportStore.getState().clearSelection();
    geometryStore.clearForTests();
  });

  it("1) exports balloons extending outside a view bounding box without clipping", () => {
    const ds = useDocumentStore.getState();
    ds.addBalloon({
      id: "bal-out",
      viewId: 1,
      itemNumber: 12,
      shape: "circle",
      leaderTargetMm: { x: 20, y: 20 },
      bubbleCenterMm: { x: 260, y: 190 }, // Well outside 120x80 view rect
      layerId: 0,
      fontFamily: "Arial, Helvetica, sans-serif",
      bold: true,
    });

    const payload = buildExportOverlayPayload(useDocumentStore.getState().doc, {
      mode: "sheet",
      activeSheetId: "sheet-1",
      activeViewId: 1,
      modelBbox2d: [0, 0, 100, 50],
      viewBboxes: new Map([[1, [0, 0, 100, 50]]]),
    });

    const balText = payload.texts.find((t) => t.text === "12");
    expect(balText).toBeDefined();
    expect(balText?.fontFamily).toBe("Arial, Helvetica, sans-serif");
    expect(balText?.bold).toBe(true);
    // Should preserve leader extending past view box right edge (80+120=200mm)
    const maxLineX = Math.max(
      ...payload.lines.map((l) => Math.max(l.x0, l.x1)),
      ...payload.polylines.flatMap((pl) => pl.points.map((p) => p[0]))
    );
    expect(maxLineX).toBeGreaterThan(200);
    expect(balText!.x).toBeGreaterThan(200);
  });

  it("2) resolves text style precedence, persists presets across .edraw round-trip, and exports custom fonts", () => {
    const defaults = createDefaultTextSettings();
    expect(defaults.presets.length).toBeGreaterThanOrEqual(4);

    const ds = useDocumentStore.getState();
    ds.updateTextStyleDefault("table", {
      fontFamily: "Consolas, 'SFMono-Regular', Menlo, monospace",
      fontSizeMm: 2.8,
      italic: true,
    });
    ds.upsertTextStylePreset({
      id: "preset-callout-lg",
      name: "Large Callout",
      style: {
        fontFamily: "'Times New Roman', Georgia, serif",
        fontSizeMm: 5.5,
        bold: true,
        italic: true,
        colorRgba: 0xff2626dc,
      },
    });
    ds.applyTextStylePresetToCategory("preset-callout-lg", "leader");

    const resolvedDefault = resolveEntityTextStyle(useDocumentStore.getState().doc.textSettings, "table");
    expect(resolvedDefault.fontFamily).toBe("Consolas, 'SFMono-Regular', Menlo, monospace");
    expect(resolvedDefault.fontSizeMm).toBe(2.8);
    expect(resolvedDefault.italic).toBe(true);

    const resolvedOverride = resolveEntityTextStyle(
      useDocumentStore.getState().doc.textSettings,
      "table",
      { textStylePresetId: "preset-callout-lg", fontSizeMm: 7.0 }
    );
    expect(resolvedOverride.fontFamily).toBe("'Times New Roman', Georgia, serif");
    expect(resolvedOverride.fontSizeMm).toBe(7.0);
    expect(resolvedOverride.bold).toBe(true);

    // Annotate entities with custom text styles
    ds.addTextNote({
      id: "tn-1",
      sheetId: "sheet-1",
      layerId: 0,
      positionMm: { x: 100, y: 100 },
      text: "CUSTOM NOTE",
      fontSizeMm: 4.5,
      fontFamily: "'Times New Roman', Georgia, serif",
      bold: true,
      italic: true,
      textColorRgba: 0xff2626dc,
    });
    ds.addLeaderNote({
      id: "ln-1",
      sheetId: "sheet-1",
      arrowTipMm: { x: 90, y: 90 },
      elbowMm: { x: 110, y: 110 },
      text: "LEADER LINE",
      fontSizeMm: 3.5,
      layerId: 0,
      linetype: "DashDot",
      opacity: 0.5,
    });
    ds.upsertCustomTable({
      id: "ct-1",
      sheetId: "sheet-1",
      title: "SCHED",
      originMm: { x: 30, y: 40 },
      columns: [{ id: "c1", header: "COL", widthMm: 30 }],
      rows: [["VAL"]],
      rowHeightMm: 6,
      showTitle: true,
    });

    const json = useDocumentStore.getState().serializeDocument();
    useDocumentStore.getState().deleteTextStylePreset("preset-callout-lg");
    expect(
      useDocumentStore.getState().doc.textSettings.presets.some((p) => p.id === "preset-callout-lg")
    ).toBe(false);

    useDocumentStore.getState().hydrateDocument(json);
    const hydrated = useDocumentStore.getState().doc;
    expect(
      hydrated.textSettings.presets.some((p) => p.id === "preset-callout-lg")
    ).toBe(true);
    expect(hydrated.textSettings.defaults.table.fontFamily).toContain("Consolas");

    const payload = buildExportOverlayPayload(hydrated, {
      mode: "sheet",
      activeSheetId: "sheet-1",
      activeViewId: 1,
      modelBbox2d: [0, 0, 100, 50],
      viewBboxes: new Map([[1, [0, 0, 100, 50]]]),
    });

    const noteText = payload.texts.find((t) => t.text === "CUSTOM NOTE");
    expect(noteText?.fontFamily).toBe("'Times New Roman', Georgia, serif");
    expect(noteText?.bold).toBe(true);
    expect(noteText?.italic).toBe(true);
    expect(noteText?.rgba).toBe(0xff2626dc);

    const tbTitle = payload.texts.find((t) => t.text === "Phase6 Test");
    expect(tbTitle?.fontFamily).toBe("'Times New Roman', Georgia, serif");
    expect(tbTitle?.italic).toBe(true);

    const tblCell = payload.texts.find((t) => t.text === "VAL");
    expect(tblCell?.fontFamily).toBe("Consolas, 'SFMono-Regular', Menlo, monospace");
    expect(tblCell?.italic).toBe(true);

    const leaderLine = payload.lines.find((l) => l.linetype === "DashDot");
    expect(leaderLine).toBeDefined();
    expect(((leaderLine!.rgba >>> 24) & 0xff)).toBeLessThan(200);
  });

  it("3) clears stale demo shade mesh, clears all views, and resets session on new model import", () => {
    geometryStore.loadDemoProjectionForOrientation(1, "top");
    expect(geometryStore.getViewSnapshot(1)?.shadedMesh).toBeTruthy();

    geometryStore.loadFromEd2dBuffer(makeMinimalEd2dBuffer(1), 1);
    expect(geometryStore.getViewSnapshot(1)?.shadedMesh).toBeNull();

    geometryStore.loadDemoProjectionForOrientation(2, "front");
    geometryStore.clearAllViews();
    expect(geometryStore.getAllViewSnapshots().size).toBe(0);

    // Put demo-like overrides & extra view before loading real model
    const ds = useDocumentStore.getState();
    ds.setNodesColorOverride([1], 0xff4aa316);
    ds.setNodesFillOpacityOverride([2], 0.4);
    ds.setNodesDisplayStyleOverride([2], "shaded_color");
    ds.setLoadedModelInfo({
      sourceModelPath: "/models/PumpAssembly_v3.STEP",
      cachePath: "/cache/pump.edrawcache",
      sourceSha256: "abc123",
      xcafNodes: [],
      resetSessionForNewModel: true,
    });

    const next = useDocumentStore.getState().doc;
    expect(next.projectName).toBe("PumpAssembly_v3");
    expect(Object.keys(next.layers)).toEqual(["0"]);
    expect(next.nodeColorOverrides).toEqual({});
    expect(next.nodeFillOpacityOverrides).toEqual({});
    expect(next.nodeDisplayStyleOverrides).toEqual({});
    expect(useDocumentStore.getState().undoStack.length).toBe(0);
  });

  it("4) clears highlightedNodeIds on clearSelection, setSelectedEntityId(null), and setSelection(null)", () => {
    const vp = useViewportStore.getState();
    vp.setSelectedEntityId(1);
    vp.setHighlightedNodeIds([1, 2]);
    expect(useViewportStore.getState().highlightedNodeIds).toEqual([1, 2]);

    vp.clearSelection();
    expect(useViewportStore.getState().selection).toBeNull();
    expect(useViewportStore.getState().selectedEntityId).toBeNull();
    expect(useViewportStore.getState().highlightedNodeIds).toEqual([]);

    vp.setSelectedEntityId(2);
    vp.setHighlightedNodeIds([2]);
    vp.setSelectedEntityId(null);
    expect(useViewportStore.getState().highlightedNodeIds).toEqual([]);

    vp.setSelectedEntityId(1);
    vp.setHighlightedNodeIds([1]);
    vp.setSelection(null);
    expect(useViewportStore.getState().highlightedNodeIds).toEqual([]);
  });

  it("5) supports all 9 linetypes and stroke opacity packing/export", () => {
    expect(ALL_LINETYPES.map((l) => l.id)).toEqual([
      "Continuous",
      "Dashed",
      "Dotted",
      "DashDot",
      "LongDash",
      "Hidden",
      "Center",
      "Phantom",
      "Section",
    ]);

    const dimmed = applyRgbaOpacity(0xff2626dc, 0.5);
    expect(dimmed & 0x00ffffff).toBe(0x2626dc);
    const alpha = (dimmed >>> 24) & 0xff;
    expect(alpha).toBeGreaterThanOrEqual(126);
    expect(alpha).toBeLessThanOrEqual(129);

    const ds = useDocumentStore.getState();
    ds.addSketchEntity({
      id: "sk-longdash",
      kind: "line",
      layerId: 0,
      viewId: 1,
      p0: { x: 0, y: 0 },
      p1: { x: 80, y: 0 },
      linetype: "LongDash",
      opacity: 0.4,
    });
    ds.addRevisionCloud({
      id: "rc-dotted",
      sheetId: "sheet-1",
      p0: { x: 20, y: 20 },
      p1: { x: 60, y: 50 },
      layerId: 0,
      linetype: "Dotted",
      opacity: 0.35,
    });

    const payload = buildExportOverlayPayload(useDocumentStore.getState().doc, {
      mode: "sheet",
      activeSheetId: "sheet-1",
      activeViewId: 1,
      modelBbox2d: [0, 0, 100, 50],
      viewBboxes: new Map([[1, [0, 0, 100, 50]]]),
    });

    const skLine = payload.lines.find((l) => l.linetype === "LongDash");
    expect(skLine).toBeDefined();
    expect((skLine!.rgba >>> 24) & 0xff).toBeLessThan(120);

    const rcArc = payload.arcs.find((a) => a.linetype === "Dotted");
    const rcPl = payload.polylines.find((p) => p.linetype === "Dotted");
    expect(rcArc || rcPl).toBeDefined();
  });

  it("6) handles mixed per-body display styles and separate fill opacity with undo/redo, scoping, and export", () => {
    expect(bodyDisplayStyleToCode("auto")).toBe(0);
    expect(bodyDisplayStyleToCode("wireframe_color")).toBe(1);
    expect(bodyDisplayStyleToCode("wireframe_bw")).toBe(2);
    expect(bodyDisplayStyleToCode("wireframe_no_hidden_bw")).toBe(3);
    expect(bodyDisplayStyleToCode("shaded_color")).toBe(4);
    expect(bodyDisplayStyleToCode("shaded_bw")).toBe(5);

    const ds = useDocumentStore.getState();
    ds.setNodesDisplayStyleOverride([1], "wireframe_bw");
    ds.setNodesDisplayStyleOverride([2], "shaded_color", 1);
    ds.setNodesFillOpacityOverride([2], 0.35, 1);
    ds.setNodesOpacityOverride([2], 0.85, 1);

    let doc = useDocumentStore.getState().doc;
    expect(doc.nodeDisplayStyleOverrides[1]).toBe("wireframe_bw");
    expect(doc.views[0].nodeDisplayStyleOverrides?.[2]).toBe("shaded_color");
    expect(doc.views[0].nodeFillOpacityOverrides?.[2]).toBeCloseTo(0.35, 5);
    expect(doc.views[0].nodeOpacityOverrides?.[2]).toBeCloseTo(0.85, 5);

    // Undo / Redo
    ds.undo();
    expect(useDocumentStore.getState().doc.views[0].nodeOpacityOverrides?.[2]).toBeUndefined();
    ds.redo();
    expect(useDocumentStore.getState().doc.views[0].nodeOpacityOverrides?.[2]).toBeCloseTo(0.85, 5);

    // Round-trip .edraw
    const saved = useDocumentStore.getState().serializeDocument();
    useDocumentStore.getState().resetNodesOverrides([1, 2]);
    useDocumentStore.getState().resetNodesOverrides([1, 2], 1);
    expect(useDocumentStore.getState().doc.nodeDisplayStyleOverrides).toEqual({});
    useDocumentStore.getState().hydrateDocument(saved);
    doc = useDocumentStore.getState().doc;
    expect(doc.nodeDisplayStyleOverrides[1]).toBe("wireframe_bw");
    expect(doc.views[0].nodeDisplayStyleOverrides?.[2]).toBe("shaded_color");
    expect(doc.views[0].nodeFillOpacityOverrides?.[2]).toBeCloseTo(0.35, 5);

    const payload = buildExportOverlayPayload(doc, {
      mode: "sheet",
      activeSheetId: "sheet-1",
      activeViewId: 1,
      modelBbox2d: [0, 0, 100, 50],
      viewBboxes: new Map([[1, [0, 0, 100, 50]]]),
    });

    expect(payload.nodeDisplayStyleOverrides?.["1"]).toBe("wireframe_bw");
    expect(payload.viewTransform?.nodeDisplayStyleOverrides?.["2"]).toBe("shaded_color");
    expect(payload.viewTransform?.nodeFillOpacityOverrides?.["2"]).toBeCloseTo(0.35, 5);
    expect(payload.viewTransform?.nodeOpacityOverrides?.["2"]).toBeCloseTo(0.85, 5);
  });
});
