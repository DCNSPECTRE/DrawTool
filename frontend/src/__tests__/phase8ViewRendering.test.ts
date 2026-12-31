import { beforeEach, describe, expect, it } from "vitest";
import { buildSectionViewMatrix } from "@/engine/derivedViewGeometry";
import { buildExportOverlayPayload } from "@/engine/exportPayloadBuilder";
import {
  computeDemoSectionCutLoops,
  geometryStore,
} from "@/engine/geometryStore";
import {
  computeSheetLayout,
  computeSheetViewportTransform,
  computeViewFrameSizeForScale,
  modelToSheetPoint,
  sheetToModelPoint,
} from "@/engine/sheetLayout";
import { getViewPresetMatrix } from "@/engine/viewPresets";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import { SectionViewTool } from "@/tools/derivedViewTools";
import { ProjectedViewTool } from "@/tools/inventorTools";
import type { DrawingView } from "@/types/cad";
import type { ToolContext } from "@/types/tools";

function mat3Det(m: readonly number[]): number {
  return (
    m[0] * (m[5] * m[10] - m[6] * m[9]) -
    m[1] * (m[4] * m[10] - m[6] * m[8]) +
    m[2] * (m[4] * m[9] - m[5] * m[8])
  );
}

function isOrthonormal(m: readonly number[], eps = 1e-6): boolean {
  const rows = [
    [m[0], m[1], m[2]],
    [m[4], m[5], m[6]],
    [m[8], m[9], m[10]],
  ];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      const dot = rows[i][0] * rows[j][0] + rows[i][1] * rows[j][1] + rows[i][2] * rows[j][2];
      const expected = i === j ? 1 : 0;
      if (Math.abs(dot - expected) > eps) return false;
    }
  }
  return Math.abs(mat3Det(m) - 1) < eps;
}

describe("Phase 8 — view rendering, alignment, section, detail & break", () => {
  beforeEach(() => {
    geometryStore.clearForTests();
    useDocumentStore.getState().resetForTests();
    useViewportStore.getState().setPendingViewPlacement(null);
  });

  it("round-trips modelToSheetPoint and sheetToModelPoint across rotations with non-zero pivot", () => {
    const vt = { originMm: { x: 140, y: 95 }, scale: 0.025 };
    const pivot = { x: 12000, y: 6500 };
    const pt = { x: 19450, y: 3120 };
    for (const deg of [0, 45, 90, 180, 270]) {
      const sh = modelToSheetPoint(pt, vt, pivot, deg);
      const back = sheetToModelPoint(sh, vt, pivot, deg);
      expect(back.x).toBeCloseTo(pt.x, 6);
      expect(back.y).toBeCloseTo(pt.y, 6);
    }
  });

  it("anchors detailCenterMm at viewportRect center even when modelBbox2d differs", () => {
    const doc = useDocumentStore.getState().doc;
    const sheet = doc.sheets[0];
    const layout = computeSheetLayout(sheet, doc);
    const vr = { x: 200, y: 150, width: 80, height: 80 };
    const detailView = {
      kind: "detail" as const,
      scale: 0.05,
      viewportRectMm: vr,
      detailCenterMm: { x: 1000, y: 2000 },
      detailRadiusMm: 800,
    };
    const vt = computeSheetViewportTransform(layout, detailView, [0, 0, 48000, 24000], vr);
    const mapped = modelToSheetPoint({ x: 1000, y: 2000 }, vt, { x: 1000, y: 2000 }, 0);
    expect(mapped.x).toBeCloseTo(240, 6);
    expect(mapped.y).toBeCloseTo(190, 6);
  });

  it("swaps effective bbox spans on 90-degree rotation in computeViewFrameSizeForScale", () => {
    const bbox: [number, number, number, number] = [0, 0, 40000, 10000];
    const s0 = computeViewFrameSizeForScale(bbox, 0.01, 28, 0);
    const s90 = computeViewFrameSizeForScale(bbox, 0.01, 28, 90);
    expect(s0.width).toBeGreaterThan(s0.height);
    expect(s90.height).toBeGreaterThan(s90.width);
  });

  it("produces right-handed orthonormal dimetric & trimetric presets distinct from top", () => {
    const top = getViewPresetMatrix("top");
    const dim = getViewPresetMatrix("dimetric");
    const tri = getViewPresetMatrix("trimetric");
    expect(isOrthonormal(dim)).toBe(true);
    expect(isOrthonormal(tri)).toBe(true);
    expect(dim).not.toEqual(top);
    expect(tri).not.toEqual(top);
    expect(tri).not.toEqual(dim);
  });

  it("keeps +Z upright and det=+1 in buildSectionViewMatrix for vertical cut on Front view", () => {
    const front = getViewPresetMatrix("front");
    const secMat = buildSectionViewMatrix(
      front,
      [
        { x: 5000, y: 0 },
        { x: 5000, y: 4000 },
      ],
      false
    );
    expect(isOrthonormal(secMat)).toBe(true);
    expect(secMat[4]).toBeCloseTo(0, 6);
    expect(secMat[5]).toBeCloseTo(0, 6);
    expect(secMat[6]).toBeCloseTo(1, 6);
  });

  it("deduplicates double-click endpoint in SectionViewTool and keeps zCut disabled", () => {
    const tool = new SectionViewTool();
    const created: Array<Omit<DrawingView, "id">> = [];
    const ctx: ToolContext = {
      setMeasuredDistanceMm: () => {},
      selectEntity: () => {},
      hitTestEntity: () => null,
      getActiveViewId: () => 1,
      getActiveSheetId: () => useDocumentStore.getState().doc.activeSheetId,
      getWorkspaceMode: () => "sheet",
      getModelBbox2d: () => [0, 0, 48000, 24000],
      createDerivedView: (v) => {
        created.push(v);
        return 99;
      },
    };
    const evBase = { screenX: 0, screenY: 0, shiftKey: false, ctrlKey: false, metaKey: false };
    tool.onActivate(ctx);
    tool.onPointerDown({ ...evBase, button: 0, worldMm: { x: 0, y: 12000 }, sheetMm: { x: 100, y: 200 } }, ctx);
    tool.onPointerDown({ ...evBase, button: 0, worldMm: { x: 48000, y: 12000 }, sheetMm: { x: 300, y: 200 } }, ctx);
    // Simulate double-click duplicate point on finish
    tool.onPointerDown({ ...evBase, button: 0, worldMm: { x: 48000, y: 12000 }, sheetMm: { x: 300, y: 200 } }, ctx);
    tool.onDoubleClick({ ...evBase, button: 0, worldMm: { x: 48000, y: 12000 }, sheetMm: { x: 300, y: 200 } }, ctx);
    tool.onPointerDown({ ...evBase, button: 0, worldMm: { x: 250, y: 320 }, sheetMm: { x: 250, y: 320 } }, ctx);

    expect(created.length).toBe(1);
    expect(created[0].kind).toBe("section_full");
    expect(created[0].cuttingPlanePolyline?.length).toBe(2);
    expect(created[0].zCut.enabled).toBe(false);
  });

  it("snaps ProjectedViewTool orthogonally to parent X/Y center unless Shift is held", () => {
    const tool = new ProjectedViewTool();
    const created: Array<Omit<DrawingView, "id">> = [];
    const parentRect = { x: 100, y: 100, width: 120, height: 80 }; // center (160, 140)
    const ctx: ToolContext = {
      setMeasuredDistanceMm: () => {},
      selectEntity: () => {},
      hitTestEntity: () => null,
      getActiveViewId: () => 1,
      getActiveSheetId: () => useDocumentStore.getState().doc.activeSheetId,
      getActiveViewRectMm: () => parentRect,
      getProjectionStandard: () => "third_angle",
      getModelBbox2d: () => [0, 0, 48000, 9000],
      getViews: () => useDocumentStore.getState().doc.views,
      createDerivedView: (v) => {
        created.push(v);
        return created.length + 10;
      },
    };
    const evBase = { screenX: 0, screenY: 0, button: 0, ctrlKey: false, metaKey: false };
    tool.onActivate(ctx);
    // Above click slightly off-center X=182 -> should snap X center to 160
    tool.onPointerDown({ ...evBase, shiftKey: false, worldMm: { x: 182, y: 260 }, sheetMm: { x: 182, y: 260 } }, ctx);
    // Right click slightly off-center Y=155 -> should snap Y center to 140
    tool.onPointerDown({ ...evBase, shiftKey: false, worldMm: { x: 300, y: 155 }, sheetMm: { x: 300, y: 155 } }, ctx);
    // Shift-held above click -> should NOT snap
    tool.onPointerDown({ ...evBase, shiftKey: true, worldMm: { x: 182, y: 260 }, sheetMm: { x: 182, y: 260 } }, ctx);

    const r0 = created[0].viewportRectMm!;
    const r1 = created[1].viewportRectMm!;
    const r2 = created[2].viewportRectMm!;
    expect(r0.x + r0.width * 0.5).toBeCloseTo(160, 1);
    expect(r1.y + r1.height * 0.5).toBeCloseTo(140, 1);
    expect(r2.x + r2.width * 0.5).toBeCloseTo(182, 1);
    expect(created[2].alignmentLocked).toBe(false);
  });

  it("clips detail, removes break gap from segments & shade, and cuts section loops in demo projector", () => {
    const baseView: DrawingView = {
      id: 1,
      sheetId: "sheet-1",
      name: "Top",
      kind: "orthographic",
      orientation: "top",
      projectionTier: "FastPreview",
      scale: 0.01,
      originMm: { x: 0, y: 0 },
      viewMatrix: getViewPresetMatrix("top"),
      zCut: { enabled: false, zMinMm: 0, zMaxMm: 1000, cutFillHatchPattern: "ANSI31", cutFillRgba: 0xff94a3b8 },
    };

    // Detail circle clip
    const detView: DrawingView = {
      ...baseView,
      id: 2,
      kind: "detail",
      detailCenterMm: { x: 8000, y: 8000 },
      detailRadiusMm: 2000,
      detailBoundaryStyle: "circle",
    };
    const detSnap = geometryStore.loadDemoProjectionForView(detView, baseView);
    expect(detSnap.segmentCount).toBeGreaterThan(0);
    for (let i = 0; i < detSnap.segmentCount; i++) {
      const c = i * 4;
      expect(Math.hypot(detSnap.coordsMm[c] - 8000, detSnap.coordsMm[c + 1] - 8000)).toBeLessThanOrEqual(2001);
      expect(Math.hypot(detSnap.coordsMm[c + 2] - 8000, detSnap.coordsMm[c + 3] - 8000)).toBeLessThanOrEqual(2001);
    }

    // Break view leaves empty gap (16000, 16500) in BOTH segments and shaded triangles
    const brkView: DrawingView = {
      ...baseView,
      id: 3,
      kind: "break",
      breakAxis: "x",
      breakIntervals: [{ startMm: 16000, endMm: 32000 }],
      breakGapMm: 500,
    };
    const brkSnap = geometryStore.loadDemoProjectionForView(brkView, baseView);
    expect(brkSnap.segmentCount).toBeGreaterThan(0);
    for (let i = 0; i < brkSnap.segmentCount; i++) {
      const c = i * 4;
      const x0 = brkSnap.coordsMm[c];
      const x1 = brkSnap.coordsMm[c + 2];
      expect(x0 > 16001 && x0 < 16499).toBe(false);
      expect(x1 > 16001 && x1 < 16499).toBe(false);
      expect(Math.min(x0, x1) < 16001 && Math.max(x0, x1) > 16499).toBe(false);
    }
    const sm = brkSnap.shadedMesh!;
    expect(sm.triangleCount).toBeGreaterThan(0);
    for (let i = 0; i < sm.triangleCount; i++) {
      const wx0 = sm.originXMm + sm.coordsRelF32[i * 6 + 0];
      const wx1 = sm.originXMm + sm.coordsRelF32[i * 6 + 2];
      const wx2 = sm.originXMm + sm.coordsRelF32[i * 6 + 4];
      expect(wx0 > 16001 && wx0 < 16499).toBe(false);
      expect(wx1 > 16001 && wx1 < 16499).toBe(false);
      expect(wx2 > 16001 && wx2 < 16499).toBe(false);
      expect(Math.min(wx0, wx1, wx2) < 16001 && Math.max(wx0, wx1, wx2) > 16499).toBe(false);
    }

    // Section view cuts slab/girders and emits cut loops
    const secView: DrawingView = {
      ...baseView,
      id: 4,
      kind: "section_full",
      parentViewId: 1,
      cuttingPlanePolyline: [
        { x: 0, y: 8000 },
        { x: 48000, y: 8000 },
      ],
    };
    const secSnap = geometryStore.loadDemoProjectionForView(secView, baseView);
    const loops = computeDemoSectionCutLoops(secView, baseView);
    expect(secSnap.segmentCount).toBeGreaterThan(0);
    expect(loops.length).toBeGreaterThan(0);
  });

  it("emits rotCenterMm and exports cutLoops/break zigzags for non-active sheet views", () => {
    const store = useDocumentStore.getState();
    const sheetId = store.doc.activeSheetId;
    const baseId = store.doc.activeViewId;
    store.updateView(baseId, {
      rotationDeg: 90,
      viewportRectMm: { x: 40, y: 120, width: 120, height: 120 },
    });
    const secId = store.addView({
      sheetId,
      parentViewId: baseId,
      name: "Section A-A",
      label: "A",
      kind: "section_full",
      orientation: "custom",
      projectionTier: "FastPreview",
      scale: 0.01,
      originMm: { x: 0, y: 0 },
      viewMatrix: getViewPresetMatrix("front"),
      zCut: { enabled: false, zMinMm: 0, zMaxMm: 1000, cutFillHatchPattern: "ANSI31", cutFillRgba: 0xff0f172a },
      viewportRectMm: { x: 200, y: 120, width: 140, height: 90 },
      ed2dPath: "/tmp/sec_a.ed2d",
      cutLoops: [{ nodeId: 1, rgba: 0xff0f172a, points: [[0, 0], [1000, 0], [1000, 500], [0, 500]] }],
      breakAxis: "x",
      breakIntervals: [{ startMm: 400, endMm: 600 }],
      breakGapMm: 50,
    });
    // Keep base view active so section view is non-active
    store.setActiveView(baseId);

    const viewBboxes = new Map<number, [number, number, number, number]>([
      [baseId, [0, 0, 10000, 5000]],
      [secId, [0, 0, 1000, 500]],
    ]);
    const payload = buildExportOverlayPayload(useDocumentStore.getState().doc, {
      mode: "sheet",
      activeSheetId: sheetId,
      activeViewId: baseId,
      modelBbox2d: [0, 0, 10000, 5000],
      viewBboxes,
    });

    expect(payload.viewTransform?.rotCenterMm).toEqual([5000, 2500]);
    expect(payload.extraViews?.[0]?.viewTransform.rotCenterMm).toEqual([500, 250]);
    // Non-active section view cutLoop polygon + break zigzag polylines emitted in dark ink
    expect(payload.polygons.length).toBeGreaterThan(0);
    expect(payload.polylines.some((pl) => pl.points.length === 6 && pl.rgba === 0xff0f172a)).toBe(true);
  });

  it("persists labelOffsetMm and calloutLabelOffsetMm across undo/redo, serialization, and vector exports", () => {
    const store = useDocumentStore.getState();
    const sheetId = store.doc.activeSheetId;
    const baseId = store.doc.activeViewId;
    store.updateView(baseId, {
      viewportRectMm: { x: 40, y: 120, width: 120, height: 100 },
    });
    const detId = store.addView({
      sheetId,
      parentViewId: baseId,
      name: "Detail B",
      label: "B",
      kind: "detail",
      orientation: "top",
      projectionTier: "FastPreview",
      scale: 0.02,
      originMm: { x: 0, y: 0 },
      viewMatrix: getViewPresetMatrix("top"),
      zCut: { enabled: false, zMinMm: 0, zMaxMm: 1000, cutFillHatchPattern: "ANSI31", cutFillRgba: 0xff0f172a },
      viewportRectMm: { x: 220, y: 130, width: 80, height: 80 },
      detailCenterMm: { x: 5000, y: 2500 },
      detailRadiusMm: 1000,
      showLabel: true,
    });

    const viewBboxes = new Map<number, [number, number, number, number]>([
      [baseId, [0, 0, 10000, 5000]],
      [detId, [4000, 1500, 6000, 3500]],
    ]);
    const before = buildExportOverlayPayload(useDocumentStore.getState().doc, {
      mode: "sheet",
      activeSheetId: sheetId,
      activeViewId: detId,
      modelBbox2d: [4000, 1500, 6000, 3500],
      viewBboxes,
    });
    const findDetailCallout = (texts: typeof before.texts) =>
      texts.find((t) => t.text.startsWith("B / ")) ??
      texts.find((t) => t.text === "B" && t.align === "left");
    const baseDetCaption = before.texts.find((t) => t.text === "DETAIL B")!;
    const baseDetCallout = findDetailCallout(before.texts)!;
    expect(baseDetCaption).toBeDefined();
    expect(baseDetCallout).toBeDefined();

    // Update offsets and verify undo/redo
    store.updateView(detId, {
      labelOffsetMm: { x: 25, y: -12 },
      calloutLabelOffsetMm: { x: 18, y: 14 },
    });
    const updated = useDocumentStore.getState().doc.views.find((v) => v.id === detId)!;
    expect(updated.labelOffsetMm).toEqual({ x: 25, y: -12 });
    expect(updated.calloutLabelOffsetMm).toEqual({ x: 18, y: 14 });

    // Check serialized round-trip
    const json = useDocumentStore.getState().serializeDocument();
    useDocumentStore.getState().resetForTests();
    useDocumentStore.getState().hydrateDocument(json);
    const rehydrated = useDocumentStore.getState().doc.views.find((v) => v.id === detId)!;
    expect(rehydrated.labelOffsetMm).toEqual({ x: 25, y: -12 });
    expect(rehydrated.calloutLabelOffsetMm).toEqual({ x: 18, y: 14 });

    // Check exported coordinates shift by exact mm offset
    const after = buildExportOverlayPayload(useDocumentStore.getState().doc, {
      mode: "sheet",
      activeSheetId: sheetId,
      activeViewId: detId,
      modelBbox2d: [4000, 1500, 6000, 3500],
      viewBboxes,
    });
    const afterDetCaption = after.texts.find((t) => t.text === "DETAIL B")!;
    const afterDetCallout = findDetailCallout(after.texts)!;
    expect(afterDetCaption.x).toBeCloseTo(baseDetCaption.x + 25, 4);
    expect(afterDetCaption.y).toBeCloseTo(baseDetCaption.y - 12, 4);
    expect(afterDetCallout.x).toBeCloseTo(baseDetCallout.x + 18, 4);
    expect(afterDetCallout.y).toBeCloseTo(baseDetCallout.y + 14, 4);

    // Undo/Redo check on fresh update
    useDocumentStore.getState().updateView(detId, { labelOffsetMm: undefined });
    expect(useDocumentStore.getState().doc.views.find((v) => v.id === detId)!.labelOffsetMm).toBeUndefined();
    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().doc.views.find((v) => v.id === detId)!.labelOffsetMm).toEqual({ x: 25, y: -12 });
  });

  it("materializes viewportRectMm when scaling or resizing a view whose viewportRectMm is undefined", () => {
    const store = useDocumentStore.getState();
    const vid = store.doc.activeViewId;
    expect(store.doc.views.find((v) => v.id === vid)!.viewportRectMm).toBeUndefined();

    store.setViewScaleAndResize(vid, 0.01, [0, 0, 20000, 10000]);
    const rect1 = useDocumentStore.getState().doc.views.find((v) => v.id === vid)!.viewportRectMm;
    expect(rect1).toBeDefined();
    expect(rect1!.width).toBeGreaterThan(rect1!.height);

    store.updateView(vid, { viewportRectMm: undefined });
    store.resizeViewFrameToGeometry(vid, [0, 0, 10000, 20000]);
    const rect2 = useDocumentStore.getState().doc.views.find((v) => v.id === vid)!.viewportRectMm;
    expect(rect2).toBeDefined();
    expect(rect2!.height).toBeGreaterThan(rect2!.width);
  });

  it("snaps SectionViewTool using fallback parent rect, ignores <2.5mm drift, and previews arrows", () => {
    const tool = new SectionViewTool();
    const created: Array<Omit<DrawingView, "id">> = [];
    const fallbackRect = { x: 100, y: 120, width: 160, height: 100 }; // center (180, 170)
    const ctx: ToolContext = {
      setMeasuredDistanceMm: () => {},
      selectEntity: () => {},
      hitTestEntity: () => null,
      getActiveViewId: () => 1,
      getActiveSheetId: () => useDocumentStore.getState().doc.activeSheetId,
      getWorkspaceMode: () => "sheet",
      getActiveViewRectMm: () => fallbackRect,
      getModelBbox2d: () => [0, 0, 10000, 6000],
      createDerivedView: (v) => {
        created.push(v);
        return 101;
      },
    };
    const evBase = { screenX: 0, screenY: 0, shiftKey: false, ctrlKey: false, metaKey: false };
    tool.onActivate(ctx);
    tool.onPointerDown({ ...evBase, button: 0, worldMm: { x: 0, y: 3000 }, sheetMm: { x: 110, y: 170 } }, ctx);
    tool.onPointerDown({ ...evBase, button: 0, worldMm: { x: 10000, y: 3000 }, sheetMm: { x: 250, y: 170 } }, ctx);
    // Micro-drift click within 2.5 mm on sheet should NOT add a 3rd offset vertex
    tool.onPointerDown({ ...evBase, button: 0, worldMm: { x: 10050, y: 3050 }, sheetMm: { x: 251.2, y: 171.0 } }, ctx);
    tool.onDoubleClick({ ...evBase, button: 0, worldMm: { x: 10050, y: 3050 }, sheetMm: { x: 251.2, y: 171.0 } }, ctx);
    tool.onPointerMove({ ...evBase, button: 0, worldMm: { x: 195, y: 310 }, sheetMm: { x: 195, y: 310 } });

    const previews = tool.getPreviewAnnotations();
    expect(previews.length).toBeGreaterThanOrEqual(7); // cutting line + 2 arrows (line+head) + align guide + ghost box + label

    tool.onPointerDown({ ...evBase, button: 0, worldMm: { x: 195, y: 310 }, sheetMm: { x: 195, y: 310 } }, ctx);
    expect(created.length).toBe(1);
    expect(created[0].kind).toBe("section_full");
    expect(created[0].cuttingPlanePolyline?.length).toBe(2);
    expect(created[0].alignmentLocked).toBe(true);
    const vr = created[0].viewportRectMm!;
    expect(vr.x + vr.width * 0.5).toBeCloseTo(180, 1);
  });
});
