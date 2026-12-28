import { beforeEach, describe, expect, it } from "vitest";
import { buildLeaderNoteGeometry, buildRevisionCloudGeometry } from "@/engine/annotationGeometry";
import { buildExportOverlayPayload } from "@/engine/exportPayloadBuilder";
import { buildCompassGeometry, buildScaleBarGeometry } from "@/engine/sheetAnnotationsGeometry";
import { computeAlignedViewPosition } from "@/engine/viewAlignment";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import type { DrawingView } from "@/types/cad";

describe("Phase 3 Features", () => {
  beforeEach(() => {
    useDocumentStore.getState().resetForTests();
    useViewportStore.getState().resetForTests();
  });

  it("computeAlignedViewPosition snaps by default and disables alignment with Shift", () => {
    const parent: DrawingView = {
      ...useDocumentStore.getState().doc.views[0],
      id: 1,
      sheetOffsetMm: { x: 20, y: 10 },
    };
    const child: DrawingView = {
      ...parent,
      id: 2,
      parentViewId: 1,
      sheetOffsetMm: { x: 24, y: 60 },
    };

    const snapped = computeAlignedViewPosition(
      child,
      { x: 24, y: 60 },
      [parent, child],
      { shiftKey: false, snapThresholdMm: 8 }
    );
    expect(snapped.offsetMm.x).toBe(20);
    expect(snapped.alignedAxis).toBe("x");
    expect(snapped.guideLines.length).toBeGreaterThan(0);

    const free = computeAlignedViewPosition(
      child,
      { x: 24, y: 60 },
      [parent, child],
      { shiftKey: true, snapThresholdMm: 8 }
    );
    expect(free.offsetMm).toEqual({ x: 24, y: 60 });
    expect(free.alignedAxis).toBeNull();
    expect(free.guideLines).toHaveLength(0);
  });

  it("buildScaleBarGeometry generates alternating rects and scale caption", () => {
    const geom = buildScaleBarGeometry(
      {
        id: "sb-1",
        sheetId: "sheet-1",
        originMm: { x: 40, y: 20 },
        widthMm: 100,
        heightMm: 5,
        divisions: 4,
        units: "m",
        style: "alternating",
      },
      0.01
    );
    expect(geom.rects).toHaveLength(4);
    expect(geom.rects[0].filled).toBe(true);
    expect(geom.rects[1].filled).toBe(false);
    expect(geom.texts.some((t) => t.text.includes("1:100"))).toBe(true);
  });

  it("buildCompassGeometry supports north_arrow and compass_rose with rotation", () => {
    const arrow = buildCompassGeometry({
      id: "cmp-1",
      sheetId: "sheet-1",
      originMm: { x: 100, y: 100 },
      radiusMm: 16,
      rotationDeg: 90,
      style: "north_arrow",
    });
    expect(arrow.circles).toHaveLength(1);
    expect(arrow.texts.some((t) => t.text === "N")).toBe(true);

    const rose = buildCompassGeometry({
      id: "cmp-2",
      sheetId: "sheet-1",
      originMm: { x: 100, y: 100 },
      radiusMm: 16,
      rotationDeg: 0,
      style: "compass_rose",
    });
    expect(rose.circles).toHaveLength(2);
    expect(rose.texts.map((t) => t.text)).toEqual(expect.arrayContaining(["N", "E", "S", "W"]));
  });

  it("buildRevisionCloudGeometry inverts bulge direction for reverse clouds", () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 60 },
      { x: 0, y: 60 },
    ];
    const normal = buildRevisionCloudGeometry({
      points: pts,
      closed: true,
      arcChordMm: 20,
      inverted: false,
    });
    const reverse = buildRevisionCloudGeometry({
      points: pts,
      closed: true,
      arcChordMm: 20,
      inverted: true,
    });
    expect(normal.arcs.length).toBeGreaterThan(4);
    expect(reverse.arcs.length).toBe(normal.arcs.length);
    expect(normal.arcs[0].bulgeSign).toBe(-reverse.arcs[0].bulgeSign);
  });

  it("buildLeaderNoteGeometry handles leader and plain text notes", () => {
    const leader = buildLeaderNoteGeometry({
      targetMm: { x: 10, y: 10 },
      textPositionMm: { x: 80, y: 40 },
      text: "WELD HERE\nTYP",
      fontSizeMm: 4,
      arrowStyle: "closed_filled",
      hasLeader: true,
    });
    expect(leader.leaderLines).toHaveLength(2);
    expect(leader.arrowPolygon).toHaveLength(3);
    expect(leader.lines).toEqual(["WELD HERE", "TYP"]);

    const plain = buildLeaderNoteGeometry({
      targetMm: { x: 10, y: 10 },
      textPositionMm: { x: 80, y: 40 },
      text: "GENERAL NOTE",
      fontSizeMm: 4,
      arrowStyle: "none",
      hasLeader: false,
    });
    expect(plain.leaderLines).toHaveLength(0);
    expect(plain.arrowPolygon).toBeNull();
  });

  it("keeps Model and Sheet cameras completely isolated", () => {
    const vp = useViewportStore.getState();
    vp.setCamera(1000, 2000, 0.05);
    expect(useViewportStore.getState().modelCamera).toEqual({
      centerXMm: 1000,
      centerYMm: 2000,
      pxPerMm: 0.05,
    });

    vp.setWorkspaceMode("sheet", "sheet-1");
    vp.setCamera(420, 297, 0.8, "sheet-1");
    expect(useViewportStore.getState().sheetCameras["sheet-1"]).toEqual({
      centerXMm: 420,
      centerYMm: 297,
      pxPerMm: 0.8,
    });
    // Model camera MUST NOT change when moving in Sheet mode
    expect(useViewportStore.getState().modelCamera).toEqual({
      centerXMm: 1000,
      centerYMm: 2000,
      pxPerMm: 0.05,
    });

    // Switching back to Model restores Model camera
    vp.setWorkspaceMode("model");
    expect(useViewportStore.getState().cameraCenterXMm).toBe(1000);
    expect(useViewportStore.getState().cameraCenterYMm).toBe(2000);
    expect(useViewportStore.getState().pxPerMm).toBe(0.05);
  });

  it("documentStore supports undoable node color/layer overrides, custom tables, scale bars, compasses, clouds, and notes", () => {
    const ds = useDocumentStore.getState();
    ds.setNodesColorOverride([1, 2], 0xff112233);
    ds.assignNodesToLayer([1], 2);
    expect(useDocumentStore.getState().doc.nodeColorOverrides[1]).toBe(0xff112233);
    expect(useDocumentStore.getState().doc.nodeLayerOverrides[1]).toBe(2);

    ds.undo();
    expect(useDocumentStore.getState().doc.nodeLayerOverrides[1]).toBeUndefined();
    ds.undo();
    expect(useDocumentStore.getState().doc.nodeColorOverrides[1]).toBeUndefined();

    ds.upsertCustomTable({
      id: "tbl-1",
      sheetId: "sheet-1",
      title: "Rev Table",
      originMm: { x: 20, y: 20 },
      columns: [{ id: "c1", header: "REV", widthMm: 20 }],
      rows: [["A"]],
    });
    ds.addScaleBar({
      id: "sb-1",
      sheetId: "sheet-1",
      originMm: { x: 40, y: 20 },
      widthMm: 100,
      heightMm: 4,
      divisions: 4,
      units: "m",
      style: "alternating",
    });
    ds.addCompass({
      id: "cmp-1",
      sheetId: "sheet-1",
      originMm: { x: 700, y: 500 },
      radiusMm: 16,
      rotationDeg: 0,
      style: "north_arrow",
    });
    ds.addRevisionCloud({
      id: "cl-1",
      sheetId: "sheet-1",
      layerId: 0,
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
      ],
      closed: true,
      arcChordMm: 15,
      inverted: true,
    });
    ds.addLeaderNote({
      id: "nt-1",
      sheetId: "sheet-1",
      layerId: 0,
      targetMm: { x: 0, y: 0 },
      textPositionMm: { x: 50, y: 50 },
      text: "CHECK CLEARANCE",
      fontSizeMm: 4,
      arrowStyle: "closed_filled",
      hasLeader: true,
    });

    const payload = buildExportOverlayPayload(useDocumentStore.getState().doc, {
      mode: "sheet",
      activeSheetId: "sheet-1",
      activeViewId: 1,
      modelBbox2d: [0, 0, 1000, 1000],
    });
    // Viewport dashed boundary must NOT be emitted in exported polylines
    const hasDashedVpBox = payload.polylines.some(
      (pl) => pl.linetype === "Hidden" && pl.lineweightMm === 0.18
    );
    expect(hasDashedVpBox).toBe(false);
    // Custom table, scale bar, compass, reverse cloud, leader note all appear in export payload
    expect(payload.texts.some((t) => t.text === "Rev Table")).toBe(true);
    expect(payload.texts.some((t) => t.text === "N")).toBe(true);
    expect(payload.texts.some((t) => t.text === "CHECK CLEARANCE")).toBe(true);
    expect(payload.circles.length).toBeGreaterThanOrEqual(1);
    expect(payload.polylines.length).toBeGreaterThanOrEqual(2);
  });
});
