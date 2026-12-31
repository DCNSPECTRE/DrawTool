import { beforeEach, describe, expect, it } from "vitest";
import { buildExportOverlayPayload } from "@/engine/exportPayloadBuilder";
import { computeSheetLayout } from "@/engine/sheetLayout";
import {
  ALL_BUILTIN_TITLE_BLOCK_PRESETS,
  BUILTIN_TITLE_BLOCK_PRESETS,
  createIndustrialA1DrawingTemplate,
  parseTitleBlockTemplate,
  serializeTitleBlockTemplate,
} from "@/engine/titleBlockEngine";
import { useDocumentStore } from "@/store/documentStore";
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
});
