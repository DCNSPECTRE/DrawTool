import { beforeEach, describe, expect, it } from "vitest";
import {
  buildCenterlinePrimitives,
  buildCenterMarkPrimitives,
  buildGeneralTableGrid,
  buildProjectionAngleSymbolPrimitives,
  buildRevisionCloudPoints,
} from "@/engine/annotationSymbols";
import { generateAutoBalloons } from "@/engine/balloonLayout";
import { formatDimensionValue } from "@/engine/dimensionGeometry";
import { buildExportOverlayPayload } from "@/engine/exportPayloadBuilder";
import { geometryStore } from "@/engine/geometryStore";
import { decodeShadeBuffer, encodeShadeBuffer, type ShadedMesh2D } from "@/engine/shadeDecoder";
import {
  computeSheetLayout,
  computeSheetViewportTransform,
  resizeViewRectKeepingCenter,
} from "@/engine/sheetLayout";
import {
  CAD_SCALE_PRESETS,
  computeProjectedViewSpec,
  getViewPresetMatrix,
  parseScaleInput,
  VIEW_DISPLAY_STYLES,
} from "@/engine/viewPresets";
import { useDocumentStore } from "@/store/documentStore";
import {
  arraySketchEntity,
  filletTwoLines,
  rotateSketchEntity,
  trimSketchEntity,
} from "@/tools/modifyTools";
import type { BomRow, SketchEntity } from "@/types/cad";

beforeEach(() => {
  useDocumentStore.getState().resetForTests();
  geometryStore.clearForTests();
});

describe("Phase 4 — Scale Presets, Unclamped Viewport & Frame Resize", () => {
  it("parses CAD scale ratios, fractions, decimals, and rejects invalid inputs", () => {
    expect(CAD_SCALE_PRESETS.length).toBeGreaterThanOrEqual(12);
    expect(VIEW_DISPLAY_STYLES.map((s) => s.id)).toEqual([
      "wireframe_color",
      "wireframe_bw",
      "wireframe_no_hidden_bw",
      "shaded_color",
      "shaded_bw",
    ]);
    expect(parseScaleInput("1:50")).toBeCloseTo(0.02, 6);
    expect(parseScaleInput("2:1")).toBeCloseTo(2, 6);
    expect(parseScaleInput("1 / 200")).toBeCloseTo(0.005, 6);
    expect(parseScaleInput("0.025")).toBeCloseTo(0.025, 6);
    expect(parseScaleInput("bad")).toBeNull();
    expect(parseScaleInput("1:0")).toBeNull();
    expect(parseScaleInput("")).toBeNull();
  });

  it("honors explicit activeView.scale without clamping to fitScale", () => {
    const doc = useDocumentStore.getState().doc;
    const sheet = doc.sheets[0];
    const layout = computeSheetLayout(sheet, doc, doc.views[0]);
    const vt = computeSheetViewportTransform(
      layout,
      { scale: 0.05, viewportRectMm: { x: 40, y: 80, width: 100, height: 80 } },
      [0, 0, 48000, 24000]
    );
    // Explicit 1:20 (0.05) must NOT be shrunk to fitScale (~0.0019)
    expect(vt.scale).toBeCloseTo(0.05, 6);
  });

  it("resizes view frame around its center when scaling", () => {
    const base = { x: 100, y: 120, width: 200, height: 100 };
    const resized = resizeViewRectKeepingCenter(base, [0, 0, 48000, 24000], 1 / 200);
    const oldCx = base.x + base.width * 0.5;
    const oldCy = base.y + base.height * 0.5;
    const newCx = resized.x + resized.width * 0.5;
    const newCy = resized.y + resized.height * 0.5;
    expect(newCx).toBeCloseTo(oldCx, 1);
    expect(newCy).toBeCloseTo(oldCy, 1);
    expect(resized.width).toBeGreaterThan(240);
  });
});

describe("Phase 4 — 3rd & 1st Angle Projections & Alignment Locks", () => {
  it("computes exact 3rd Angle & 1st Angle orientations and unlocks iso_ne", () => {
    const front = getViewPresetMatrix("front");
    const thirdAbove = computeProjectedViewSpec(front, "above", "third_angle");
    const thirdRight = computeProjectedViewSpec(front, "right", "third_angle");
    const thirdLeft = computeProjectedViewSpec(front, "left", "third_angle");
    const firstAbove = computeProjectedViewSpec(front, "above", "first_angle");
    const firstRight = computeProjectedViewSpec(front, "right", "first_angle");
    const isoNe = computeProjectedViewSpec(front, "iso_ne", "third_angle");

    expect(thirdAbove.orientation).toBe("top");
    expect(thirdAbove.alignmentLocked).toBe(true);
    expect(thirdRight.orientation).toBe("right");
    expect(thirdLeft.orientation).toBe("left");
    expect(firstAbove.orientation).toBe("bottom");
    expect(firstRight.orientation).toBe("left");
    expect(isoNe.kind).toBe("isometric");
    expect(isoNe.alignmentLocked).toBe(false);
  });

  it("enforces locked axis drag, propagates parent moves, and allows free drag once unlocked", () => {
    const ds = useDocumentStore.getState();
    const baseId = ds.addView({
      sheetId: "sheet-1",
      name: "Front Base",
      kind: "orthographic",
      orientation: "front",
      projectionTier: "FastPreview",
      scale: 0.005,
      originMm: { x: 0, y: 0 },
      viewportRectMm: { x: 100, y: 120, width: 160, height: 80 },
      viewMatrix: getViewPresetMatrix("front"),
      zCut: { enabled: false, zMinMm: 0, zMaxMm: 1000, cutFillHatchPattern: "ANSI31", cutFillRgba: 0xff94a3b8 },
    });
    const topId = ds.addView({
      sheetId: "sheet-1",
      parentViewId: baseId,
      name: "Top Projected",
      kind: "orthographic",
      orientation: "top",
      projectionTier: "FastPreview",
      projectionDirection: "above",
      alignmentLocked: true,
      scale: 0.005,
      originMm: { x: 0, y: 0 },
      viewportRectMm: { x: 100, y: 230, width: 160, height: 80 },
      viewMatrix: getViewPresetMatrix("top"),
      zCut: { enabled: false, zMinMm: 0, zMaxMm: 1000, cutFillHatchPattern: "ANSI31", cutFillRgba: 0xff94a3b8 },
    });

    // Locked "above" child ignores X drag, moves along Y
    ds.moveViewWithAlignment(topId, { x: 45, y: 25 });
    let top = useDocumentStore.getState().doc.views.find((v) => v.id === topId)!;
    expect(top.viewportRectMm!.x).toBeCloseTo(100, 1);
    expect(top.viewportRectMm!.y).toBeCloseTo(255, 1);

    // Moving parent propagates X to locked "above" child (not Y)
    ds.moveViewWithAlignment(baseId, { x: 30, y: -15 });
    const base = useDocumentStore.getState().doc.views.find((v) => v.id === baseId)!;
    top = useDocumentStore.getState().doc.views.find((v) => v.id === topId)!;
    expect(base.viewportRectMm!.x).toBeCloseTo(130, 1);
    expect(base.viewportRectMm!.y).toBeCloseTo(105, 1);
    expect(top.viewportRectMm!.x).toBeCloseTo(130, 1);
    expect(top.viewportRectMm!.y).toBeCloseTo(255, 1);

    // Unlocking allows free 2D positioning
    ds.setViewAlignmentLocked(topId, false);
    ds.moveViewWithAlignment(topId, { x: 70, y: -40 });
    top = useDocumentStore.getState().doc.views.find((v) => v.id === topId)!;
    expect(top.viewportRectMm!.x).toBeCloseTo(200, 1);
    expect(top.viewportRectMm!.y).toBeCloseTo(215, 1);

    // Re-locking snaps child center back into alignment with parent center
    ds.setViewAlignmentLocked(topId, true);
    top = useDocumentStore.getState().doc.views.find((v) => v.id === topId)!;
    expect(top.viewportRectMm!.x).toBeCloseTo(130, 1);
  });
});

describe("Phase 4 — EDSH Shaded Mesh, Demo 3D Projections & Symbols", () => {
  it("round-trips EDSH binary shaded mesh buffers", () => {
    const mesh: ShadedMesh2D = {
      viewId: 7,
      triangleCount: 2,
      originXMm: 1000,
      originYMm: 2000,
      coordsRelF32: new Float32Array([0, 0, 10, 0, 0, 10, 10, 0, 10, 10, 0, 10]),
      rgba: new Uint32Array([0xff112233, 0xff445566]),
      entityIds: new Uint32Array([101, 102]),
      layerIds: new Uint32Array([1, 2]),
    };
    const encoded = encodeShadeBuffer(mesh);
    const decoded = decodeShadeBuffer(encoded)!;
    expect(decoded.viewId).toBe(7);
    expect(decoded.triangleCount).toBe(2);
    expect(decoded.originXMm).toBeCloseTo(1000, 4);
    expect(decoded.rgba[0]).toBe(0xff112233);
    expect(decoded.entityIds[1]).toBe(102);
    expect(decoded.layerIds[1]).toBe(2);
  });

  it("projects distinct 3D demo bboxes for top vs front with shaded triangles", () => {
    const topSnap = geometryStore.loadDemoProjectionForOrientation(1, "top");
    const frontSnap = geometryStore.loadDemoProjectionForOrientation(2, "front");
    expect(topSnap.shadedMesh?.triangleCount).toBeGreaterThan(20);
    expect(frontSnap.shadedMesh?.triangleCount).toBeGreaterThan(20);
    const topSpanY = topSnap.bbox2d[3] - topSnap.bbox2d[1];
    const frontSpanY = frontSnap.bbox2d[3] - frontSnap.bbox2d[1];
    // Top spanY is 24m depth; Front spanY is ~9m building height
    expect(topSpanY).toBeGreaterThan(20000);
    expect(frontSpanY).toBeLessThan(12000);
  });

  it("builds ISO 128-30 3rd Angle (circle left) vs 1st Angle (cone left) symbols", () => {
    const third = buildProjectionAngleSymbolPrimitives({
      id: "p3",
      sheetId: "sheet-1",
      standard: "third_angle",
      positionMm: { x: 100, y: 50 },
      sizeMm: 12,
      showLabel: true,
    });
    const first = buildProjectionAngleSymbolPrimitives({
      id: "p1",
      sheetId: "sheet-1",
      standard: "first_angle",
      positionMm: { x: 100, y: 50 },
      sizeMm: 12,
      showLabel: true,
    });
    const thirdCircleX = third.circles[0].center.x;
    const thirdConeAvgX = third.polygons[0].points.reduce((a, p) => a + p.x, 0) / third.polygons[0].points.length;
    const firstCircleX = first.circles[0].center.x;
    const firstConeAvgX = first.polygons[0].points.reduce((a, p) => a + p.x, 0) / first.polygons[0].points.length;
    expect(thirdCircleX).toBeLessThan(thirdConeAvgX);
    expect(firstConeAvgX).toBeLessThan(firstCircleX);
    expect(third.texts[0].text).toContain("THIRD ANGLE");
    expect(first.texts[0].text).toContain("FIRST ANGLE");
  });

  it("builds center marks, centerlines, revision clouds, general tables & formatted units", () => {
    expect(buildCenterMarkPrimitives({ id: "cm1", viewId: 1, layerId: 0, centerMm: { x: 10, y: 20 }, radiusMm: 5 }).lines.length).toBe(6);
    expect(buildCenterlinePrimitives({ id: "cl1", viewId: 1, layerId: 0, p0: { x: 0, y: 0 }, p1: { x: 10, y: 0 } }).lines.length).toBe(1);
    expect(buildRevisionCloudPoints({ id: "rc1", sheetId: "sheet-1", layerId: 0, p0: { x: 0, y: 0 }, p1: { x: 40, y: 20 } }).length).toBeGreaterThan(20);
    expect(buildGeneralTableGrid({ id: "gt1", sheetId: "sheet-1", title: "Notes", originMm: { x: 0, y: 0 }, headers: ["A", "B"], rows: [["1", "2"]] }).height).toBeCloseTo(13, 3);

    expect(formatDimensionValue(1000, "mm", 1)).toBe("1000.0");
    expect(formatDimensionValue(1000, "cm", 1)).toBe("100.0 cm");
    expect(formatDimensionValue(1000, "m", 2)).toBe("1.00 m");
    expect(formatDimensionValue(25.4, "in", 2)).toBe("1.00 in");
  });
});

describe("Phase 4 — Auto-Balloons, Modify Tools & Multi-View Export Payload", () => {
  it("auto-generates BOM balloons skipping items that already have balloons", () => {
    const rows: BomRow[] = [
      { itemNumber: 1, xcafNodeId: 10, partNumber: "P1", description: "Col", material: "S355", quantity: 4, massKg: 100, customProperties: {} },
      { itemNumber: 2, xcafNodeId: 20, partNumber: "P2", description: "Beam", material: "S355", quantity: 2, massKg: 200, customProperties: {} },
    ];
    const generated = generateAutoBalloons(rows, 1, [0, 0, 48000, 24000], [
      { id: "b1", viewId: 1, itemNumber: 1, shape: "circle", leaderTargetMm: { x: 0, y: 0 }, bubbleCenterMm: { x: 1, y: 1 }, xcafNodeId: 10 },
    ]);
    expect(generated).toHaveLength(1);
    expect(generated[0].itemNumber).toBe(2);
    expect(generated[0].xcafNodeId).toBe(20);
  });

  it("supports rotate, trim, fillet, and linear array sketch modify helpers", () => {
    const lineA: Extract<SketchEntity, { kind: "line" }> = {
      kind: "line",
      id: "la",
      layerId: 0,
      p0: { x: 0, y: 0 },
      p1: { x: 100, y: 0 },
    };
    const lineB: Extract<SketchEntity, { kind: "line" }> = {
      kind: "line",
      id: "lb",
      layerId: 0,
      p0: { x: 100, y: 0 },
      p1: { x: 100, y: 100 },
    };
    const rotated = rotateSketchEntity(lineA, { x: 0, y: 0 }, Math.PI * 0.5) as Extract<SketchEntity, { kind: "line" }>;
    expect(rotated.p1.x).toBeCloseTo(0, 4);
    expect(rotated.p1.y).toBeCloseTo(100, 4);

    const trimmed = trimSketchEntity(lineA, { x: 25, y: 0 }) as Extract<SketchEntity, { kind: "line" }>;
    expect(trimmed.p0.x).toBeCloseTo(25, 3);
    expect(trimmed.p1.x).toBeCloseTo(100, 3);

    const filleted = filletTwoLines(lineA, lineB, 10);
    expect(filleted).not.toBeNull();
    expect(filleted!.arc.radiusMm).toBeCloseTo(10, 2);

    const arrayed = arraySketchEntity(lineA, 3, 0, 20);
    expect(arrayed).toHaveLength(3);
    expect((arrayed[2] as Extract<SketchEntity, { kind: "line" }>).p0.y).toBeCloseTo(60, 4);
  });

  it("emits displayStyle, rotationDeg, extraViews, and Phase 4 entities in vector export payload", () => {
    const ds = useDocumentStore.getState();
    ds.updateView(1, { displayStyle: "shaded_bw", rotationDeg: 90 });
    const v2 = ds.addView({
      sheetId: "sheet-1",
      name: "Side",
      kind: "orthographic",
      orientation: "right",
      projectionTier: "FastPreview",
      displayStyle: "wireframe_no_hidden_bw",
      scale: 0.005,
      originMm: { x: 0, y: 0 },
      viewportRectMm: { x: 420, y: 120, width: 140, height: 100 },
      viewMatrix: getViewPresetMatrix("right"),
      zCut: { enabled: false, zMinMm: 0, zMaxMm: 1000, cutFillHatchPattern: "ANSI31", cutFillRgba: 0xff94a3b8 },
    });
    ds.setViewRuntimeData(v2, { ed2dPath: "/tmp/side.ed2d" });
    ds.addProjectionSymbol({ id: "ps-1", sheetId: "sheet-1", standard: "third_angle", positionMm: { x: 500, y: 90 }, sizeMm: 12, showLabel: true });
    ds.addTextNote({ id: "tn-1", sheetId: "sheet-1", layerId: 0, positionMm: { x: 80, y: 80 }, text: "SITE NOTE", fontSizeMm: 4 });
    ds.addLeaderNote({ id: "ln-1", sheetId: "sheet-1", layerId: 0, arrowTipMm: { x: 100, y: 100 }, elbowMm: { x: 130, y: 120 }, text: "WELD", fontSizeMm: 3.5 });
    ds.addRevisionCloud({ id: "rc-1", sheetId: "sheet-1", layerId: 0, p0: { x: 40, y: 40 }, p1: { x: 90, y: 70 }, label: "REV B" });
    ds.upsertGeneralTable({ id: "gt-1", sheetId: "sheet-1", title: "Specs", originMm: { x: 30, y: 200 }, headers: ["K", "V"], rows: [["A", "B"]] });
    ds.addCenterMark({ id: "cm-1", viewId: 1, layerId: 0, centerMm: { x: 100, y: 100 }, radiusMm: 10 });
    ds.addCenterline({ id: "cl-1", viewId: 1, layerId: 0, p0: { x: 0, y: 0 }, p1: { x: 200, y: 0 } });

    const payload = buildExportOverlayPayload(useDocumentStore.getState().doc, {
      mode: "sheet",
      activeSheetId: "sheet-1",
      activeViewId: 1,
      modelBbox2d: [0, 0, 48000, 24000],
      viewBboxes: new Map([[v2, [0, 0, 24000, 9000]]]),
    });

    expect(payload.viewTransform?.displayStyle).toBe("shaded_bw");
    expect(payload.viewTransform?.rotationDeg).toBe(90);
    expect(payload.extraViews).toHaveLength(1);
    expect(payload.extraViews?.[0].viewTransform.displayStyle).toBe("wireframe_no_hidden_bw");
    expect(payload.texts.some((t) => t.text === "SITE NOTE")).toBe(true);
    expect(payload.texts.some((t) => t.text === "WELD")).toBe(true);
    expect(payload.texts.some((t) => t.text.includes("THIRD ANGLE"))).toBe(true);
    expect(payload.polylines.length).toBeGreaterThan(2);
    expect(payload.circles.length).toBeGreaterThanOrEqual(2);
  });
});
