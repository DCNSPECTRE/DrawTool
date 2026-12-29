import { describe, expect, it, beforeEach } from "vitest";
import { generateSmartAutoLayers } from "@/engine/autoLayering";
import { computeWrappedCustomTableLayout } from "@/engine/tableClipboard";
import {
  clearRecentProjects,
  loadRecentProjects,
  recordRecentProject,
  removeRecentProject,
  setShowSplashOnStartup,
  shouldShowSplashOnStartup,
} from "@/engine/recentProjects";
import { computeSheetLayout } from "@/engine/sheetLayout";
import { BUILTIN_TITLE_BLOCK_PRESETS } from "@/engine/titleBlockEngine";
import type { CustomTable, DrawingSheet, XcafTreeNode } from "@/types/cad";
import { useDocumentStore } from "@/store/documentStore";

const SAMPLE_NODES: XcafTreeNode[] = [
  { nodeId: 1, parentId: null, name: "Plant Assembly", layer: "0", rgba: 0xccccccff, isAssembly: true, suppressed: false, instanceCount: 1 },
  { nodeId: 2, parentId: 1, name: "Overhead Crane Girder", layer: "0", rgba: 0x808080ff, isAssembly: false, suppressed: false, instanceCount: 1 },
  { nodeId: 3, parentId: 1, name: "Main Steel Column", layer: "0", rgba: 0x777777ff, isAssembly: false, suppressed: false, instanceCount: 1 },
  { nodeId: 4, parentId: 1, name: "Chilled Water Pipe", layer: "0", rgba: 0x2266aaff, isAssembly: false, suppressed: false, instanceCount: 1 },
  { nodeId: 5, parentId: 1, name: "Electrical Cable Tray", layer: "0", rgba: 0xd97706ff, isAssembly: false, suppressed: false, instanceCount: 1 },
  { nodeId: 6, parentId: 1, name: "Safety Handrail", layer: "0", rgba: 0xeab308ff, isAssembly: false, suppressed: false, instanceCount: 1 },
];

describe("Phase 7: Smart Auto-Color & Layering", () => {
  it("groups nodes into semantic categories with distinct layer colors and ISO lineweights", () => {
    const res = generateSmartAutoLayers(SAMPLE_NODES, {}, "smart_category");
    const layerList = Object.values(res.layers);
    expect(layerList.length).toBeGreaterThanOrEqual(4);
    const craneLayer = layerList.find((l) => l.name.toLowerCase().includes("crane"));
    const pipeLayer = layerList.find((l) => l.name.toLowerCase().includes("pip"));
    const elecLayer = layerList.find((l) => l.name.toLowerCase().includes("electr"));
    expect(craneLayer?.colorOverrideRgba).toBeDefined();
    expect(pipeLayer?.colorOverrideRgba).toBeDefined();
    expect(elecLayer?.colorOverrideRgba).toBeDefined();
    expect(craneLayer?.colorOverrideRgba).not.toBe(pipeLayer?.colorOverrideRgba);
    expect(res.nodeLayerMap.get(2)).toBe(craneLayer?.id);
    expect(res.nodeLayerMap.get(4)).toBe(pipeLayer?.id);
    expect(res.nodeLayerMap.get(5)).toBe(elecLayer?.id);
    expect(res.nodeColorMap.size).toBe(0);
  });

  it("supports by_assembly, by_material, and preserve_3d strategies", () => {
    const byAsm = generateSmartAutoLayers(SAMPLE_NODES, {}, "by_assembly");
    const byMat = generateSmartAutoLayers(SAMPLE_NODES, {}, "by_material");
    const byRgb = generateSmartAutoLayers(SAMPLE_NODES, {}, "preserve_3d");
    expect(Object.values(byAsm.layers).length).toBeGreaterThanOrEqual(1);
    expect(Object.values(byMat.layers).length).toBeGreaterThanOrEqual(1);
    // Two near-identical grays (0x808080ff & 0x777777ff) cluster together instead of creating noisy layers
    expect(byRgb.nodeLayerMap.get(2)).toBe(byRgb.nodeLayerMap.get(3));
  });
});

describe("Phase 7: Custom Table Cell Merging & Multi-Row Headers", () => {
  it("computes merged header and body cells while skipping covered slots", () => {
    const table: CustomTable = {
      id: "t-merge",
      sheetId: "sheet-1",
      title: "Load Schedule",
      originMm: { x: 20, y: 200 },
      columns: [
        { id: "c0", header: "ITEM", widthMm: 20 },
        { id: "c1", header: "DEAD", widthMm: 25 },
        { id: "c2", header: "LIVE", widthMm: 25 },
        { id: "c3", header: "TOTAL", widthMm: 30 },
      ],
      extraHeaderRows: [["ID", "LOADS (kN)", "", "SUMMARY"]],
      rows: [
        ["B1", "12.5", "8.0", "20.5"],
        ["B2", "14.0", "9.0", "23.0"],
      ],
      mergedCells: [
        { section: "header", row: 0, col: 1, rowSpan: 1, colSpan: 2 },
        { section: "body", row: 0, col: 0, rowSpan: 2, colSpan: 1 },
      ],
    };
    const lay = computeWrappedCustomTableLayout(table);
    expect(lay.hasMergesOrMultiHeader).toBe(true);
    expect(lay.headerRowHeightsMm.length).toBe(2);
    // Header row 0 has 4 cols with (0,1) spanning 2 cols -> 3 visible cells
    const h0 = lay.headerCells.filter((c) => c.row === 0);
    expect(h0.length).toBe(3);
    const groupCell = h0.find((c) => c.col === 1);
    expect(groupCell?.colSpan).toBe(2);
    expect(groupCell?.widthMm).toBeCloseTo(50, 3);
    // Body has 2x4 = 8 slots minus 1 covered slot = 7 visible cells
    expect(lay.bodyCells.length).toBe(7);
    const mergedBody = lay.bodyCells.find((c) => c.row === 0 && c.col === 0);
    expect(mergedBody?.rowSpan).toBe(2);
  });
});

describe("Phase 7: Recent Projects & Startup Splash Preference", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
        removeItem: (k: string) => { store.delete(k); },
        clear: () => { store.clear(); },
      },
    });
  });

  it("records, deduplicates, removes, and clears recent projects", () => {
    recordRecentProject({ path: "/tmp/a.edraw", name: "Project A", paperStandard: "ISO_A1" });
    recordRecentProject({ path: "/tmp/b.edraw", name: "Project B", paperStandard: "ANSI_D" });
    recordRecentProject({ path: "/tmp/a.edraw", name: "Project A Renamed", paperStandard: "ISO_A2" });
    let list = loadRecentProjects();
    expect(list.length).toBe(2);
    expect(list[0].path).toBe("/tmp/a.edraw");
    expect(list[0].name).toBe("Project A Renamed");
    removeRecentProject("/tmp/a.edraw");
    list = loadRecentProjects();
    expect(list.length).toBe(1);
    clearRecentProjects();
    expect(loadRecentProjects()).toEqual([]);
  });

  it("persists showSplashOnStartup preference", () => {
    expect(shouldShowSplashOnStartup()).toBe(true);
    setShowSplashOnStartup(false);
    expect(shouldShowSplashOnStartup()).toBe(false);
    setShowSplashOnStartup(true);
    expect(shouldShowSplashOnStartup()).toBe(true);
  });
});

describe("Phase 7: Title Block Raster Image Logo", () => {
  it("computes sheet layout image logo geometry when logoImage is defined", () => {
    useDocumentStore.getState().resetForTests();
    const doc = useDocumentStore.getState().doc;
    const baseTpl = BUILTIN_TITLE_BLOCK_PRESETS[0];
    const sheet: DrawingSheet = {
      id: "sheet-logo",
      number: "S-101",
      name: "Logo Sheet",
      paperStandard: "ISO_A1",
      widthMm: 841,
      heightMm: 594,
      titleBlock: {
        ...baseTpl,
        paperStandard: "ISO_A1",
        projectionStandard: "first_angle",
        displayUnits: "mm",
        logoImage: {
          dataUrl: "data:image/png;base64,iVBORw0KGgo=",
          xMm: 4,
          yMm: 10,
          widthMm: 32,
          heightMm: 14,
          opacity: 0.9,
          preserveAspect: true,
        },
      },
    };
    const layout = computeSheetLayout(sheet, doc, doc.views[0]);
    expect(layout.titleBlockLogoImage).toBeDefined();
    expect(layout.titleBlockLogoImage?.dataUrl).toContain("data:image/png;base64,");
    expect(layout.titleBlockLogoImage?.box.width).toBeCloseTo(32, 3);
    expect(layout.titleBlockLogoImage?.box.height).toBeCloseTo(14, 3);
    expect(layout.titleBlockLogoImage?.opacity).toBeCloseTo(0.9, 3);
  });
});
