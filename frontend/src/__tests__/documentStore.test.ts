import { beforeEach, describe, expect, it } from "vitest";
import { useDocumentStore } from "@/store/documentStore";
import { resolveTitleBlockTokens } from "@/types/cad";

describe("Zustand documentStore & TitleBlock tokens", () => {
  beforeEach(() => {
    useDocumentStore.getState().resetForTests();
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

  it("expands parametric TitleBlock tokens cleanly", () => {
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
  });
});
