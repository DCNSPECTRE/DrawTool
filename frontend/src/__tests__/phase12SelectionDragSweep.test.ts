import { describe, expect, it } from "vitest";
import { SpatialIndex } from "@/engine/spatialIndex";
import { computeSheetLayout, computeViewSheetRects } from "@/engine/sheetLayout";
import { useDocumentStore } from "@/store/documentStore";
import {
  filletTwoLines,
  mirrorSketchEntity,
  RotateSketchTool,
  translateSketchEntity,
} from "@/tools/modifyTools";
import type { SketchEntity } from "@/types/cad";

describe("Phase 12 — Easier Selection, Left-Click Drag & Bug/Perf Sweep", () => {
  it("translates sketches, hatches, and centerlines via store updates with full undo/redo", () => {
    useDocumentStore.getState().resetForTests();
    const doc0 = useDocumentStore.getState().doc;
    const vid = doc0.activeViewId;

    const line: SketchEntity = {
      id: "sk-drag-line",
      kind: "line",
      p0: { x: 10, y: 20 },
      p1: { x: 50, y: 20 },
      layerId: 0,
      viewId: vid,
    };
    useDocumentStore.getState().addSketchEntity(line);
    const movedLine = translateSketchEntity(line, 15, -5);
    useDocumentStore.getState().updateSketchEntity(line.id, movedLine);
    const afterMove = useDocumentStore
      .getState()
      .doc.sketchEntities.find((s) => s.id === line.id);
    expect(afterMove?.kind).toBe("line");
    if (afterMove?.kind === "line") {
      expect(afterMove.p0).toEqual({ x: 25, y: 15 });
      expect(afterMove.p1).toEqual({ x: 65, y: 15 });
    }
    useDocumentStore.getState().undo();
    const afterUndo = useDocumentStore
      .getState()
      .doc.sketchEntities.find((s) => s.id === line.id);
    if (afterUndo?.kind === "line") {
      expect(afterUndo.p0).toEqual({ x: 10, y: 20 });
    }

    // Sheet-space hatch drag + undo
    useDocumentStore.getState().addHatchRegion({
      id: "hatch-drag-1",
      boundary: [
        { x: 0, y: 0 },
        { x: 40, y: 0 },
        { x: 40, y: 30 },
        { x: 0, y: 30 },
      ],
      pattern: "ANSI31",
      scale: 1,
      angleDeg: 45,
      rgba: 0xff0696d7,
      layerId: 0,
      space: "sheet",
      sheetId: doc0.activeSheetId,
    });
    useDocumentStore.getState().updateHatchRegion("hatch-drag-1", {
      boundary: [
        { x: 20, y: 10 },
        { x: 60, y: 10 },
        { x: 60, y: 40 },
        { x: 20, y: 40 },
      ],
    });
    expect(
      useDocumentStore.getState().doc.hatches.find((h) => h.id === "hatch-drag-1")?.boundary[0]
    ).toEqual({ x: 20, y: 10 });
    useDocumentStore.getState().undo();
    expect(
      useDocumentStore.getState().doc.hatches.find((h) => h.id === "hatch-drag-1")?.boundary[0]
    ).toEqual({ x: 0, y: 0 });

    // Centerline drag + undo
    useDocumentStore.getState().addCenterline({
      id: "cl-drag-1",
      viewId: vid,
      layerId: 0,
      p0: { x: 0, y: 0 },
      p1: { x: 100, y: 0 },
    });
    useDocumentStore.getState().updateCenterline("cl-drag-1", {
      p0: { x: 12, y: 8 },
      p1: { x: 112, y: 8 },
    });
    expect(
      (useDocumentStore.getState().doc.centerlines ?? []).find((c) => c.id === "cl-drag-1")?.p0
    ).toEqual({ x: 12, y: 8 });
    useDocumentStore.getState().undo();
    expect(
      (useDocumentStore.getState().doc.centerlines ?? []).find((c) => c.id === "cl-drag-1")?.p0
    ).toEqual({ x: 0, y: 0 });
  });

  it("prevents arc branch-cut reflex flips across +-PI in filletTwoLines and mirrorSketchEntity", () => {
    // Corner pointing toward +X so tangent angles straddle +-PI
    const lineA: Extract<SketchEntity, { kind: "line" }> = {
      id: "la",
      kind: "line",
      p0: { x: 100, y: 0 },
      p1: { x: 0, y: 20 },
      layerId: 0,
    };
    const lineB: Extract<SketchEntity, { kind: "line" }> = {
      id: "lb",
      kind: "line",
      p0: { x: 100, y: 0 },
      p1: { x: 0, y: -20 },
      layerId: 0,
    };
    const fil = filletTwoLines(lineA, lineB, 5);
    expect(fil).not.toBeNull();
    const filletSweep = Math.abs(fil!.arc.endAngleRad - fil!.arc.startAngleRad);
    expect(filletSweep).toBeLessThanOrEqual(Math.PI + 1e-6);

    // Mirror an arc whose mirrored angles cross +-PI
    const origArc: Extract<SketchEntity, { kind: "arc" }> = {
      id: "arc-1",
      kind: "arc",
      center: { x: 0, y: 0 },
      radiusMm: 20,
      startAngleRad: -0.3,
      endAngleRad: 0.3, // 0.6 rad minor arc around +X
      layerId: 0,
    };
    const mirrored = mirrorSketchEntity(origArc, { x: 0, y: 0 }, { x: 0, y: 10 });
    expect(mirrored.kind).toBe("arc");
    if (mirrored.kind === "arc") {
      expect(Math.abs(mirrored.endAngleRad - mirrored.startAngleRad)).toBeCloseTo(0.6, 5);
    }
  });

  it("supports Escape cancellation and live preview segment in RotateSketchTool", () => {
    const tool = new RotateSketchTool();
    const dummyCtx = {
      getSelectedSketchId: () => "sk-1",
      setStatusMessage: () => {},
    } as unknown as Parameters<RotateSketchTool["onPointerDown"]>[1];

    tool.onPointerDown(
      {
        worldMm: { x: 10, y: 10 },
        sheetMm: { x: 10, y: 10 },
        inSheetSpace: false,
        screenX: 0,
        screenY: 0,
        button: 0,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
      },
      dummyCtx
    );
    tool.onPointerMove({
      worldMm: { x: 30, y: 20 },
      sheetMm: { x: 30, y: 20 },
      inSheetSpace: false,
      screenX: 0,
      screenY: 0,
      button: 0,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
    });
    expect(tool.getOverlaySegments().length).toBe(1);
    expect(
      tool.onKeyDown({ key: "Escape", shiftKey: false, ctrlKey: false, metaKey: false, altKey: false })
    ).toBe(true);
    expect(tool.getOverlaySegments().length).toBe(0);
  });

  it("moves auto-laid-out views from their computed sheet rect instead of jumping to single-view fallback", () => {
    useDocumentStore.getState().resetForTests();
    const s0 = useDocumentStore.getState();
    const sheet = s0.doc.sheets[0];
    const v2Id = s0.addView({
      sheetId: sheet.id,
      name: "Right",
      kind: "orthographic",
      orientation: "right",
      projectionTier: "HlrPoly",
      viewMatrix: [0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1],
      scale: 1,
      zCut: {
        enabled: false,
        zMinMm: -100,
        zMaxMm: 100,
        cutFillHatchPattern: "ANSI31",
        cutFillRgba: 0xffb8a394,
      },
      originMm: { x: 0, y: 0 },
    });

    const docBefore = useDocumentStore.getState().doc;
    const v2Before = docBefore.views.find((v) => v.id === v2Id)!;
    expect(v2Before.viewportRectMm).toBeUndefined();
    const layout = computeSheetLayout(sheet, docBefore, v2Before);
    const autoRect = computeViewSheetRects(layout, docBefore.views).get(v2Id)!;

    useDocumentStore.getState().moveViewWithAlignment(v2Id, { x: 12, y: -7 });
    const v2After = useDocumentStore.getState().doc.views.find((v) => v.id === v2Id)!;
    expect(v2After.viewportRectMm).toBeDefined();
    expect(v2After.viewportRectMm!.x).toBeCloseTo(autoRect.x + 12, 1);
    expect(v2After.viewportRectMm!.y).toBeCloseTo(autoRect.y - 7, 1);
    expect(v2After.viewportRectMm!.width).toBeCloseTo(autoRect.width, 1);
    expect(v2After.viewportRectMm!.height).toBeCloseTo(autoRect.height, 1);
  });

  it("skips hidden entities in SpatialIndex.hitTest so visible parts behind them remain pickable", () => {
    const idx = new SpatialIndex();
    idx.rebuild({
      revision: 1,
      segmentCount: 2,
      originXMm: 0,
      originYMm: 0,
      bbox2d: [0, 0, 100, 100],
      // Entity 10 is right at y=0 (hidden), Entity 20 is at y=1 (visible)
      coordsMm: new Float64Array([0, 0, 100, 0, 0, 1, 100, 1]),
      rgba: new Uint32Array([0xffffffff, 0xffffffff]),
      layerIds: new Uint32Array([0, 0]),
      entityIds: new Uint32Array([10, 20]),
      styleFlags: new Uint32Array([0, 0]),
      shadedMesh: null,
    });
    const enabled = new Set([0]);
    expect(idx.hitTest({ x: 50, y: 0 }, 5, enabled)).toBe(10);
    expect(idx.hitTest({ x: 50, y: 0 }, 5, enabled, new Set([10]))).toBe(20);
  });
});
