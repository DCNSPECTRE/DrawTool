import { beforeEach, describe, expect, it } from "vitest";
import { buildExportOverlayPayload } from "@/engine/exportPayloadBuilder";
import { computeSheetLayout } from "@/engine/sheetLayout";
import {
  ALL_BUILTIN_TITLE_BLOCK_PRESETS,
  BUILTIN_TITLE_BLOCK_PRESETS,
  createIndustrialA1DrawingTemplate,
  deriveTemplateFileName,
  parseTitleBlockTemplate,
  serializeTitleBlockTemplate,
} from "@/engine/titleBlockEngine";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import { PAPER_DIMENSIONS_MM, resolveTitleBlockTokens, type DrawingSheet } from "@/types/cad";

function makeA1Sheet(template = createIndustrialA1DrawingTemplate()): DrawingSheet {
  const dims = PAPER_DIMENSIONS_MM.ISO_A1;
  return {
    id: "sheet-a1-test",
    name: "LAYOUT PLAN",
    number: "1",
    paperStandard: "ISO_A1",
    widthMm: dims.widthMm,
    heightMm: dims.heightMm,
    titleBlock: template,
  };
}

describe("Phase 10: Industrial A1 modular template & export options", () => {
  beforeEach(() => {
    useDocumentStore.getState().resetForTests();
  });

  it("keeps BUILTIN_TITLE_BLOCK_PRESETS at length 4 while exposing Industrial A1 in ALL_BUILTIN_TITLE_BLOCK_PRESETS", () => {
    expect(BUILTIN_TITLE_BLOCK_PRESETS).toHaveLength(4);
    expect(ALL_BUILTIN_TITLE_BLOCK_PRESETS.some((p) => p.id === "industrial-a1-modular")).toBe(true);
    expect(
      resolveTitleBlockTokens("{{paper.short}} {{project.number}}", {
        projectName: "Test",
        projectNumber: "P-42",
        sheetNumber: "1",
        sheetName: "Plan",
        scaleLabel: "1:100",
        dateIso: "2026-12-31",
        paperSize: "ISO_A1",
      })
    ).toBe("A1 P-42");
    expect(
      resolveTitleBlockTokens("{{paper.short}}", {
        projectName: "Test",
        sheetNumber: "1",
        sheetName: "Plan",
        scaleLabel: "1:100",
        dateIso: "2026-12-31",
        paperSize: "ANSI_D",
      })
    ).toBe("D");
  });

  it("defines the Industrial A1 template with 12x8 outer zone grid, modular right column, and bottom-strip fields", () => {
    const tpl = createIndustrialA1DrawingTemplate();
    expect(tpl.id).toBe("industrial-a1-modular");
    expect(tpl.paperStandard).toBe("ISO_A1");
    expect(tpl.borderZoneGrid).toBe(true);
    expect(tpl.zoneGridOuterFrame).toBe(true);
    expect(tpl.zoneColumns).toBe(12);
    expect(tpl.zoneRows).toBe(8);
    expect(tpl.anchorMode).toBe("full_width");
    expect(tpl.omitOuterRect).toBe(true);
    expect(tpl.rightColumn?.enabled).toBe(true);
    expect(tpl.rightColumn?.sections.map((s) => s.title)).toEqual([
      "EQUIPMENT DESIGNATION",
      "NOTES",
      "HOLD NOTES",
    ]);

    const fieldTexts = tpl.fields.map((f) => f.templateText);
    for (const token of [
      "REF. DRG No.",
      "TITLE",
      "REV",
      "DATE",
      "DESCRIPTION",
      "DRN",
      "CHK",
      "SUP",
      "DES",
      "DAP",
      "PAP",
      "FMG",
      "NORTH",
      "PROJECT NUMBER",
      "VENDOR DRG No",
      "SCALE",
      "DRG No",
      "{{paper.short}}",
      "{{scale}}",
      "{{drawing.number}}",
    ]) {
      expect(fieldTexts).toContain(token);
    }
  });

  it("computes outer frame, right column sections, and token resolution cleanly on A1", () => {
    const sheet = makeA1Sheet();
    const layout = computeSheetLayout(
      sheet,
      {
        projectName: "PUMP STATION ALPHA",
        author: "A. Engineer",
        revision: "B",
        documentDateIso: "2026-12-31",
        sheets: [sheet],
      },
      { scale: 0.01 }
    );

    expect(layout.zoneOuterFrameRect).toBeDefined();
    expect(layout.omitTitleBlockOuterRect).toBe(true);
    expect(layout.rightColumnRect).toBeDefined();
    expect(layout.rightColumnSections).toHaveLength(3);

    const col = layout.rightColumnRect!;
    const sections = layout.rightColumnSections!;
    const totalSectionH = sections.reduce((sum, s) => sum + s.box.height, 0);
    expect(totalSectionH).toBeCloseTo(col.height, 3);
    expect(sections[0].headerText?.text).toBe("EQUIPMENT DESIGNATION");
    expect(sections[1].headerText?.text).toBe("NOTES");
    expect(sections[2].headerText?.text).toBe("HOLD NOTES");

    const allTexts = layout.titleBlockTexts.map((t) => t.text);
    expect(allTexts).toContain("A1");
    expect(allTexts.some((t) => t.length > 0 && t.includes("PUMP STATION ALPHA"))).toBe(true);
    expect(allTexts).not.toContain("{{paper.short}}");
    expect(allTexts).not.toContain("{{project.number}}");
  });

  it("reflows remaining column sections when edited, hidden, or removed, and expands viewport when empty or disabled", () => {
    const tpl = createIndustrialA1DrawingTemplate();
    tpl.rightColumn!.sections[0].title = "LEGEND & EQUIPMENT";
    tpl.rightColumn!.sections[1].visible = false; // Hide NOTES
    const docMeta = {
      projectName: "TEST PLANT",
      author: "QA",
      revision: "0",
      documentDateIso: "2026-12-31",
    };

    const hiddenLayout = computeSheetLayout(makeA1Sheet(tpl), { ...docMeta, sheets: [makeA1Sheet(tpl)] });
    expect(hiddenLayout.rightColumnSections).toHaveLength(2);
    expect(hiddenLayout.rightColumnSections![0].headerText?.text).toBe("LEGEND & EQUIPMENT");
    expect(hiddenLayout.rightColumnSections![1].headerText?.text).toBe("HOLD NOTES");
    const colH = hiddenLayout.rightColumnRect!.height;
    const sumHiddenH = hiddenLayout.rightColumnSections!.reduce((acc, s) => acc + s.box.height, 0);
    expect(sumHiddenH).toBeCloseTo(colH, 3);
    // No gap between top section bottom and bottom section top
    expect(hiddenLayout.rightColumnSections![0].box.y).toBeCloseTo(
      hiddenLayout.rightColumnSections![1].box.y + hiddenLayout.rightColumnSections![1].box.height,
      3
    );

    // Removing all sections collapses the column and widens viewportRect to borderW - 12
    const emptyTpl = createIndustrialA1DrawingTemplate();
    emptyTpl.rightColumn!.sections = [];
    const emptyLayout = computeSheetLayout(makeA1Sheet(emptyTpl), {
      ...docMeta,
      sheets: [makeA1Sheet(emptyTpl)],
    });
    expect(emptyLayout.rightColumnRect).toBeUndefined();
    expect(emptyLayout.viewportRect.width).toBeCloseTo(emptyLayout.borderRect.width - 12, 3);

    // Disabling rightColumn does the same
    const disabledTpl = createIndustrialA1DrawingTemplate();
    disabledTpl.rightColumn!.enabled = false;
    const disabledLayout = computeSheetLayout(makeA1Sheet(disabledTpl), {
      ...docMeta,
      sheets: [makeA1Sheet(disabledTpl)],
    });
    expect(disabledLayout.rightColumnRect).toBeUndefined();
    expect(disabledLayout.viewportRect.width).toBeCloseTo(disabledLayout.borderRect.width - 12, 3);
  });

  it("round-trips Industrial A1 modular fields through serializeTitleBlockTemplate / parseTitleBlockTemplate", () => {
    const original = createIndustrialA1DrawingTemplate();
    original.rightColumn!.widthMm = 180;
    original.rightColumn!.sections[0].title = "SCHEDULE";
    original.rightColumn!.sections[2].visible = false;

    const parsed = parseTitleBlockTemplate(serializeTitleBlockTemplate(original));
    expect(parsed.paperStandard).toBe("ISO_A1");
    expect(parsed.zoneGridOuterFrame).toBe(true);
    expect(parsed.anchorMode).toBe("full_width");
    expect(parsed.omitOuterRect).toBe(true);
    expect(parsed.viewportBottomReserveMm).toBe(52);
    expect(parsed.secondaryLogoBox).toEqual(original.secondaryLogoBox);
    expect(parsed.rightColumn?.enabled).toBe(true);
    expect(parsed.rightColumn?.widthMm).toBe(180);
    expect(parsed.rightColumn?.sections).toHaveLength(3);
    expect(parsed.rightColumn?.sections[0].title).toBe("SCHEDULE");
    expect(parsed.rightColumn?.sections[2].visible).toBe(false);
  });

  it("emits pdfOptions, dxfOptions, right-column sections, and split multi-line title-block texts in export overlay payload", () => {
    const ds = useDocumentStore.getState();
    const sheet = ds.doc.sheets[0];
    const tpl = createIndustrialA1DrawingTemplate();
    tpl.rightColumn!.sections[1].bodyText = "1. ALL DIMENSIONS IN MM\n2. DO NOT SCALE DRAWING";
    ds.updateSheet(sheet.id, {
      paperStandard: "ISO_A1",
      widthMm: PAPER_DIMENSIONS_MM.ISO_A1.widthMm,
      heightMm: PAPER_DIMENSIONS_MM.ISO_A1.heightMm,
    });
    ds.applyTitleBlockTemplate(sheet.id, tpl, true);

    const payload = buildExportOverlayPayload(useDocumentStore.getState().doc, {
      mode: "sheet",
      activeSheetId: sheet.id,
      activeViewId: 1,
      pdfOptions: { quality: "high", compress: true, includeShading: false },
      dxfOptions: { version: "R12", profile: "microstation" },
    });

    expect(payload.pdfOptions).toEqual({ quality: "high", compress: true, includeShading: false });
    expect(payload.dxfOptions).toEqual({ version: "R12", profile: "microstation" });

    const textStrings = payload.texts.map((t) => t.text);
    // Right-column headers & multi-line body notes emitted as separate text records
    expect(textStrings).toContain("EQUIPMENT DESIGNATION");
    expect(textStrings).toContain("NOTES");
    expect(textStrings).toContain("HOLD NOTES");
    expect(textStrings).toContain("1. ALL DIMENSIONS IN MM");
    expect(textStrings).toContain("2. DO NOT SCALE DRAWING");
    // Multi-line disclaimer & 4-line drawing title split cleanly (no raw embedded newline)
    expect(textStrings).toContain("EQUIPMENT GENERAL ARRANGEMENT");
    expect(textStrings).toContain("PLAN & ELEVATION");
    expect(textStrings.some((s) => s.includes("This drawing must not"))).toBe(true);
    expect(textStrings.some((s) => s.includes("\n"))).toBe(false);
    // Section header / body rects emitted as polygons or lines
    expect(payload.lines.length).toBeGreaterThan(20);
    expect(payload.polygons.length).toBeGreaterThan(0);
  });

  it("provides editable bounded fields for all 7 rows of Drawing Reference and Revision/Signature tables plus vendor_drg_no", () => {
    const tpl = createIndustrialA1DrawingTemplate();
    const byKey = new Map(tpl.fields.map((f) => [f.key, f]));
    const sigCols = ["drn", "chk", "sup", "des", "dap", "pap", "fmg"];

    let prevRefY = -1;
    let prevRevY = -1;
    let totalTableCells = 0;

    for (let r = 1; r <= 7; r++) {
      const refDrg = byKey.get(`ref_${r}_drg`);
      const refTitle = byKey.get(`ref_${r}_title`);
      expect(refDrg).toBeDefined();
      expect(refTitle).toBeDefined();
      expect(refDrg!.widthMm).toBeGreaterThan(0);
      expect(refDrg!.heightMm).toBeGreaterThan(0);
      expect(refTitle!.widthMm).toBeGreaterThan(0);
      expect(refTitle!.heightMm).toBeGreaterThan(0);
      expect(refDrg!.yMm).toBeGreaterThan(prevRefY);
      prevRefY = refDrg!.yMm;
      totalTableCells += 2;

      const rev = byKey.get(`rev_${r}`);
      const revDate = byKey.get(`rev_${r}_date`);
      const revDesc = byKey.get(`rev_${r}_desc`);
      expect(rev).toBeDefined();
      expect(revDate).toBeDefined();
      expect(revDesc).toBeDefined();
      expect(rev!.widthMm).toBeGreaterThan(0);
      expect(rev!.heightMm).toBeGreaterThan(0);
      expect(revDate!.widthMm).toBeGreaterThan(0);
      expect(revDesc!.widthMm).toBeGreaterThan(0);
      expect(rev!.yMm).toBeGreaterThan(prevRevY);
      prevRevY = rev!.yMm;
      totalTableCells += 3;

      for (const sig of sigCols) {
        const cell = byKey.get(`rev_${r}_${sig}`);
        expect(cell).toBeDefined();
        expect(cell!.widthMm).toBeGreaterThan(0);
        expect(cell!.heightMm).toBeGreaterThan(0);
        totalTableCells += 1;
      }
    }

    expect(totalTableCells).toBe(84);
    expect(byKey.get("ref_7_drg")!.yMm).toBeCloseTo(47.2, 2);
    expect(byKey.get("rev_7_fmg")!.yMm).toBeCloseTo(47.2, 2);
    expect(byKey.get("vendor_drg_no")?.widthMm).toBeGreaterThan(0);
    expect(byKey.get("vendor_drg_no")?.heightMm).toBeGreaterThan(0);
  });

  it("propagates edited row-7 cells to layout, export, and JSON round-trip while omitting empty cells from export", () => {
    const ds = useDocumentStore.getState();
    const sheet = ds.doc.sheets[0];
    const tpl = createIndustrialA1DrawingTemplate();
    const setField = (key: string, value: string) => {
      const f = tpl.fields.find((it) => it.key === key);
      if (f) f.templateText = value;
    };
    setField("ref_7_drg", "DWG-REF-007");
    setField("ref_7_title", "UPPER REF TITLE");
    setField("rev_7", "G");
    setField("rev_7_desc", "TOP ROW ISSUED FOR CONSTRUCTION");
    setField("rev_7_drn", "JD");
    setField("rev_7_fmg", "MK");

    const parsed = parseTitleBlockTemplate(serializeTitleBlockTemplate(tpl));
    expect(parsed.fields.find((f) => f.key === "ref_7_drg")?.templateText).toBe("DWG-REF-007");
    expect(parsed.fields.find((f) => f.key === "ref_7_drg")?.widthMm).toBe(58);
    expect(parsed.fields.find((f) => f.key === "rev_7_fmg")?.templateText).toBe("MK");
    expect(parsed.fields.find((f) => f.key === "rev_7_fmg")?.heightMm).toBeCloseTo(6.6, 2);

    ds.updateSheet(sheet.id, {
      paperStandard: "ISO_A1",
      widthMm: PAPER_DIMENSIONS_MM.ISO_A1.widthMm,
      heightMm: PAPER_DIMENSIONS_MM.ISO_A1.heightMm,
    });
    ds.applyTitleBlockTemplate(sheet.id, parsed, true);

    const updatedSheet = useDocumentStore.getState().doc.sheets[0];
    const layout = computeSheetLayout(updatedSheet, {
      projectName: "PUMP STATION",
      author: "QA",
      revision: "A",
      documentDateIso: "2026-12-31",
      sheets: [updatedSheet],
    });
    const layoutTexts = layout.titleBlockTexts.map((t) => t.text);
    for (const val of ["DWG-REF-007", "UPPER REF TITLE", "G", "TOP ROW ISSUED FOR CONSTRUCTION", "JD", "MK"]) {
      expect(layoutTexts).toContain(val);
    }

    const payload = buildExportOverlayPayload(useDocumentStore.getState().doc, {
      mode: "sheet",
      activeSheetId: sheet.id,
      activeViewId: 1,
    });
    const exportTexts = payload.texts.map((t) => t.text);
    for (const val of ["DWG-REF-007", "UPPER REF TITLE", "G", "TOP ROW ISSUED FOR CONSTRUCTION", "JD", "MK"]) {
      expect(exportTexts).toContain(val);
    }
    expect(exportTexts.some((t) => t.trim() === "")).toBe(false);
  });

  it("shifts title block geometry, fields, and export coordinates by offsetXMm/offsetYMm and preserves offsets in round-trip", () => {
    const baseTpl = createIndustrialA1DrawingTemplate();
    const movedTpl = createIndustrialA1DrawingTemplate();
    movedTpl.offsetXMm = 25;
    movedTpl.offsetYMm = 40;
    movedTpl.sheetWidthMm = 841;
    movedTpl.sheetHeightMm = 594;

    const docMeta = {
      projectName: "OFFSET CHECK",
      author: "QA",
      revision: "A",
      documentDateIso: "2026-12-31",
    };
    const baseSheet = makeA1Sheet(baseTpl);
    const movedSheet = makeA1Sheet(movedTpl);
    const baseLayout = computeSheetLayout(baseSheet, { ...docMeta, sheets: [baseSheet] });
    const movedLayout = computeSheetLayout(movedSheet, { ...docMeta, sheets: [movedSheet] });

    expect(movedLayout.titleBlockAnchorBaseMm).toEqual(baseLayout.titleBlockAnchorBaseMm);
    expect(movedLayout.titleBlockRect.x).toBeCloseTo(baseLayout.titleBlockRect.x + 25, 3);
    expect(movedLayout.titleBlockRect.y).toBeCloseTo(baseLayout.titleBlockRect.y + 40, 3);
    expect(movedLayout.titleBlockLines[0].p0.x).toBeCloseTo(baseLayout.titleBlockLines[0].p0.x + 25, 3);
    expect(movedLayout.titleBlockLines[0].p0.y).toBeCloseTo(baseLayout.titleBlockLines[0].p0.y + 40, 3);
    expect(movedLayout.titleBlockTexts[0].x).toBeCloseTo(baseLayout.titleBlockTexts[0].x + 25, 3);
    expect(movedLayout.titleBlockTexts[0].y).toBeCloseTo(baseLayout.titleBlockTexts[0].y + 40, 3);

    const ds = useDocumentStore.getState();
    const sh = ds.doc.sheets[0];
    ds.updateSheet(sh.id, { paperStandard: "ISO_A1", widthMm: 841, heightMm: 594 });
    ds.applyTitleBlockTemplate(sh.id, baseTpl, true);
    const baseExport = buildExportOverlayPayload(useDocumentStore.getState().doc, {
      mode: "sheet",
      activeSheetId: sh.id,
      activeViewId: 1,
    });
    ds.applyTitleBlockTemplate(sh.id, movedTpl, true);
    const movedExport = buildExportOverlayPayload(useDocumentStore.getState().doc, {
      mode: "sheet",
      activeSheetId: sh.id,
      activeViewId: 1,
    });
    const baseHdr = baseExport.texts.find((t) => t.text === "REF. DRG No.");
    const movedHdr = movedExport.texts.find((t) => t.text === "REF. DRG No.");
    expect(baseHdr && movedHdr).toBeTruthy();
    expect(movedHdr!.x).toBeCloseTo(baseHdr!.x + 25, 3);
    expect(movedHdr!.y).toBeCloseTo(baseHdr!.y + 40, 3);

    expect(deriveTemplateFileName("Company A1 — Custom!")).toBe("company-a1-custom.edtb.json");
    expect(deriveTemplateFileName("   ")).toBe("custom-title-block.edtb.json");

    const parsed = parseTitleBlockTemplate(
      serializeTitleBlockTemplate(movedTpl, { author: "QA Lead" })
    );
    expect(parsed.offsetXMm).toBe(25);
    expect(parsed.offsetYMm).toBe(40);
    expect(parsed.sheetWidthMm).toBe(841);
    expect(parsed.sheetHeightMm).toBe(594);
    expect(parsed.paperStandard).toBe("ISO_A1");
    expect(parsed.projectionStandard).toBe("third_angle");
    expect(parsed.displayUnits).toBe("mm");
    expect(parsed.rightColumn?.sections).toHaveLength(3);
  });

  it("maps computeSheetLayout().titleBlockFields to exact original field indices with positive clickable boxes", () => {
    const tpl = createIndustrialA1DrawingTemplate();
    const sheet = makeA1Sheet(tpl);
    const layout = computeSheetLayout(sheet, {
      projectName: "INDEX TEST",
      author: "QA",
      revision: "B",
      documentDateIso: "2026-12-31",
      sheets: [sheet],
    });
    const ref7Idx = tpl.fields.findIndex((f) => f.key === "ref_7_drg");
    const rev7FmgIdx = tpl.fields.findIndex((f) => f.key === "rev_7_fmg");
    const ref7Field = layout.titleBlockFields.find((f) => f.key === "ref_7_drg");
    const rev7FmgField = layout.titleBlockFields.find((f) => f.key === "rev_7_fmg");
    expect(ref7Field?.index).toBe(ref7Idx);
    expect(rev7FmgField?.index).toBe(rev7FmgIdx);
    for (const f of layout.titleBlockFields) {
      expect(f.box.width).toBeGreaterThan(0);
      expect(f.box.height).toBeGreaterThan(0);
      expect(tpl.fields[f.index]?.key).toBe(f.key);
    }
  });

  it("manages viewportStore titleBlockEditMode transitions and auto-exits when switching to model mode", () => {
    const vp = useViewportStore.getState();
    vp.resetForTests();
    expect(useViewportStore.getState().workspaceMode).toBe("model");
    expect(useViewportStore.getState().uiTheme).toBe("light");
    expect(useViewportStore.getState().titleBlockEditMode).toBe(false);
    expect(useViewportStore.getState().editingTitleBlockFieldIndex).toBeNull();

    useViewportStore.getState().setWorkspaceMode("sheet", "sheet-1");
    useViewportStore.getState().enterTitleBlockEditMode();
    expect(useViewportStore.getState().titleBlockEditMode).toBe(true);
    expect(useViewportStore.getState().selection?.kind).toBe("title_block");

    useViewportStore.getState().setEditingTitleBlockFieldIndex(12);
    expect(useViewportStore.getState().editingTitleBlockFieldIndex).toBe(12);

    // Switching to model space auto-exits title block edit mode
    useViewportStore.getState().setWorkspaceMode("model");
    expect(useViewportStore.getState().titleBlockEditMode).toBe(false);
    expect(useViewportStore.getState().editingTitleBlockFieldIndex).toBeNull();

    // Explicit exit clears state as well
    useViewportStore.getState().setWorkspaceMode("sheet", "sheet-1");
    useViewportStore.getState().enterTitleBlockEditMode();
    useViewportStore.getState().setEditingTitleBlockFieldIndex(3);
    useViewportStore.getState().exitTitleBlockEditMode();
    expect(useViewportStore.getState().titleBlockEditMode).toBe(false);
    expect(useViewportStore.getState().editingTitleBlockFieldIndex).toBeNull();
  });
});
