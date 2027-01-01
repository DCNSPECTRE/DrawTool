import { useEffect, useRef, useState } from "react";
import {
  isTauriRuntime,
  listProjectFolderTemplates,
  openFolderDialog,
  openSvgLogoDialog,
  openTitleBlockImportDialog,
  readTextFile,
  saveTemplateToProjectFolder,
  saveTitleBlockTemplateDialog,
  writeTextFile,
  type ProjectTemplateEntry,
} from "@/bridge/tauriBridge";
import {
  ALL_BUILTIN_TITLE_BLOCK_PRESETS,
  BUILTIN_TITLE_BLOCK_PRESETS,
  createGridTitleBlockTemplate,
  deleteCustomTitleBlockFromLibrary,
  deriveTemplateFileName,
  downloadTemplateFile,
  DRAWING_COLUMN_SECTION_PRESETS,
  extractSvgLogoPaths,
  importTitleBlockFromDxf,
  importTitleBlockFromSvg,
  loadCustomTitleBlockLibrary,
  parseTitleBlockTemplate,
  saveCustomTitleBlockToLibrary,
  serializeTitleBlockTemplate,
  type DrawingColumnSectionPresetId,
} from "@/engine/titleBlockEngine";
import { formatScaleRatio } from "@/engine/viewPresets";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import {
  CAD_FONT_FAMILIES,
  PAPER_DIMENSIONS_MM,
  resolveTitleBlockTokens,
  type DisplayUnits,
  type PaperStandard,
  type ProjectionAngleStandard,
  type TitleBlockColumnSection,
  type TitleBlockField,
  type TitleBlockLine,
  type TitleBlockRect,
  type TitleBlockTemplate,
} from "@/types/cad";

export interface TitleBlockDesignerModalProps {
  open: boolean;
  initialTab?: "design" | "tables" | "columns" | "import" | "page";
  onClose: () => void;
}

const ZOOM_STEPS = [75, 100, 125, 150, 200, 300, 400, 600, 800];
const REV_SIG_KEYS = ["drn", "chk", "sup", "des", "dap", "pap", "fmg"] as const;

type ElementFilter = "all" | "ref" | "rev" | "title" | "shapes";
type DesignerTab = "design" | "tables" | "columns" | "import" | "page";

type StudioSelection =
  | { kind: "field"; index: number }
  | { kind: "line"; index: number }
  | { kind: "rect"; index: number }
  | { kind: "imageLogo" }
  | { kind: "imageLogo2" }
  | { kind: "vectorLogo" }
  | null;

type DragTarget = (
  | { kind: "field"; index: number; offsetX: number; offsetY: number }
  | { kind: "imageLogo"; offsetX: number; offsetY: number }
  | { kind: "imageLogo2"; offsetX: number; offsetY: number }
  | { kind: "vectorLogo"; offsetX: number; offsetY: number }
  | { kind: "rect"; index: number; offsetX: number; offsetY: number }
) & {
  startClientX: number;
  startClientY: number;
  moved: boolean;
};

const PAPER_OPTIONS: PaperStandard[] = [
  "ISO_A0", "ISO_A1", "ISO_A2", "ISO_A3", "ISO_A4",
  "ANSI_A", "ANSI_B", "ANSI_C", "ANSI_D", "ANSI_E",
  "ARCH_A", "ARCH_B", "ARCH_C", "ARCH_D", "ARCH_E",
  "CUSTOM_ROLL",
];

const TOKEN_CHIPS = [
  "{{project.name}}",
  "{{project.number}}",
  "{{sheet.number}}",
  "{{sheet.name}}",
  "{{sheet.total}}",
  "{{drawing.number}}",
  "{{paper.size}}",
  "{{paper.short}}",
  "{{scale}}",
  "{{date}}",
  "{{author}}",
  "{{revision}}",
  "{{company}}",
  "{{checkedBy}}",
  "{{approvedBy}}",
];

function cloneTb(tb: TitleBlockTemplate): TitleBlockTemplate {
  return {
    ...tb,
    vectorLogoPaths: [...tb.vectorLogoPaths],
    fields: tb.fields.map((f) => ({ ...f })),
    lines: tb.lines ? tb.lines.map((l) => ({ ...l })) : [],
    rects: tb.rects ? tb.rects.map((r) => ({ ...r })) : [],
    logoBox: tb.logoBox ? { ...tb.logoBox } : undefined,
    logoViewBox: tb.logoViewBox
      ? ([...tb.logoViewBox] as [number, number, number, number])
      : undefined,
    logoImage: tb.logoImage ? { ...tb.logoImage } : undefined,
    secondaryLogoBox: tb.secondaryLogoBox ? { ...tb.secondaryLogoBox } : undefined,
    secondaryLogoImage: tb.secondaryLogoImage ? { ...tb.secondaryLogoImage } : undefined,
    rightColumn: tb.rightColumn
      ? {
          ...tb.rightColumn,
          sections: tb.rightColumn.sections.map((s) => ({ ...s })),
        }
      : undefined,
  };
}

function rgbaToHex(rgba: number | undefined, fallback = "#0f172a"): string {
  if (rgba === undefined) return fallback;
  const r = (rgba >>> 24) & 0xff;
  const g = (rgba >>> 16) & 0xff;
  const b = (rgba >>> 8) & 0xff;
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
}

function hexToRgba(hex: string, alpha = 255): number {
  const clean = hex.replace("#", "").trim();
  if (clean.length !== 6) return 0x0f172aff;
  const r = Number.parseInt(clean.slice(0, 2), 16) & 0xff;
  const g = Number.parseInt(clean.slice(2, 4), 16) & 0xff;
  const b = Number.parseInt(clean.slice(4, 6), 16) & 0xff;
  return ((r << 24) | (g << 16) | (b << 8) | (alpha & 0xff)) >>> 0;
}

function snapValue(val: number, stepMm: number): number {
  if (stepMm <= 0) return Number(val.toFixed(1));
  return Number((Math.round(val / stepMm) * stepMm).toFixed(1));
}

export function TitleBlockDesignerModal({
  open,
  initialTab = "design",
  onClose,
}: TitleBlockDesignerModalProps) {
  const doc = useDocumentStore((s) => s.doc);
  const updateDocumentMetadata = useDocumentStore((s) => s.updateDocumentMetadata);
  const updateSheet = useDocumentStore((s) => s.updateSheet);
  const applyTitleBlockTemplate = useDocumentStore((s) => s.applyTitleBlockTemplate);
  const setProjectionStandardDoc = useDocumentStore((s) => s.setProjectionStandard);
  const setDisplayUnitsDoc = useDocumentStore((s) => s.setDisplayUnits);
  const setStatus = useViewportStore((s) => s.setStatusMessage);

  const activeSheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const activeView = doc.views.find((v) => v.id === doc.activeViewId) ?? doc.views[0];

  const [tab, setTab] = useState<DesignerTab>(initialTab);
  const [draft, setDraft] = useState<TitleBlockTemplate>(() =>
    activeSheet ? cloneTb(activeSheet.titleBlock) : cloneTb(BUILTIN_TITLE_BLOCK_PRESETS[0])
  );
  const [undoStack, setUndoStack] = useState<TitleBlockTemplate[]>([]);
  const [redoStack, setRedoStack] = useState<TitleBlockTemplate[]>([]);
  const [library, setLibrary] = useState<TitleBlockTemplate[]>([]);
  const [projectFolderPath, setProjectFolderPath] = useState<string>("");
  const [projectTemplates, setProjectTemplates] = useState<
    Array<{ entry: ProjectTemplateEntry; template: TitleBlockTemplate }>
  >([]);
  const [selection, setSelection] = useState<StudioSelection>({ kind: "field", index: 0 });
  const [showRawTokens, setShowRawTokens] = useState(false);
  const [snapMm, setSnapMm] = useState<number>(1);
  const [zoomPct, setZoomPct] = useState<number>(100);
  const [elementSearch, setElementSearch] = useState<string>("");
  const [elementFilter, setElementFilter] = useState<ElementFilter>("all");
  const [notice, setNotice] = useState<string>("");

  // Document & sheet metadata draft
  const [projectName, setProjectName] = useState(doc.projectName);
  const [author, setAuthor] = useState(doc.author);
  const [revision, setRevision] = useState(doc.revision);
  const [dateIso, setDateIso] = useState(doc.documentDateIso);
  const [sheetNumber, setSheetNumber] = useState(activeSheet?.number ?? "S-101");
  const [sheetName, setSheetName] = useState(activeSheet?.name ?? "Sheet 1");
  const [paperStandard, setPaperStandard] = useState<PaperStandard>(activeSheet?.paperStandard ?? "ISO_A1");
  const [projectionStandard, setProjectionStandard] = useState<ProjectionAngleStandard>(
    doc.projectionStandard ?? "third_angle"
  );
  const [displayUnits, setDisplayUnits] = useState<DisplayUnits>(doc.displayUnits ?? "mm");
  const [sheetW, setSheetW] = useState(activeSheet?.widthMm ?? 841);
  const [sheetH, setSheetH] = useState(activeSheet?.heightMm ?? 594);

  // Grid builder
  const [gridCols, setGridCols] = useState(4);
  const [gridRows, setGridRows] = useState(3);

  const svgPreviewRef = useRef<SVGSVGElement | null>(null);
  const canvasScrollRef = useRef<HTMLDivElement | null>(null);
  const fieldTextInputRef = useRef<HTMLTextAreaElement | null>(null);
  const panRef = useRef<{ startX: number; startY: number; scrollLeft: number; scrollTop: number } | null>(null);
  const dragRef = useRef<DragTarget | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const logoInputRef = useRef<HTMLInputElement | null>(null);
  const imgLogoInputRef = useRef<HTMLInputElement | null>(null);
  const imgLogo2InputRef = useRef<HTMLInputElement | null>(null);

  const refreshProjectTemplates = (pathOrDir: string) => {
    if (!isTauriRuntime() || !pathOrDir.trim()) {
      setProjectTemplates([]);
      return;
    }
    void listProjectFolderTemplates(pathOrDir)
      .then((entries) => {
        const parsedList: Array<{ entry: ProjectTemplateEntry; template: TitleBlockTemplate }> = [];
        for (const entry of entries) {
          try {
            parsedList.push({ entry, template: parseTitleBlockTemplate(entry.content) });
          } catch {
            // Skip malformed JSON files
          }
        }
        setProjectTemplates(parsedList);
      })
      .catch(() => setProjectTemplates([]));
  };

  useEffect(() => {
    if (!open || !activeSheet) return;
    setTab(initialTab);
    setDraft(cloneTb(activeSheet.titleBlock));
    setUndoStack([]);
    setRedoStack([]);
    setLibrary(loadCustomTitleBlockLibrary());
    const projPath = doc.edrawProjectPath ?? "";
    setProjectFolderPath(projPath);
    refreshProjectTemplates(projPath);
    setProjectName(doc.projectName);
    setAuthor(doc.author);
    setRevision(doc.revision);
    setDateIso(doc.documentDateIso);
    setSheetNumber(activeSheet.number);
    setSheetName(activeSheet.name);
    setPaperStandard(activeSheet.paperStandard);
    setProjectionStandard(activeSheet.titleBlock.projectionStandard ?? doc.projectionStandard ?? "third_angle");
    setDisplayUnits(activeSheet.titleBlock.displayUnits ?? doc.displayUnits ?? "mm");
    setSheetW(activeSheet.widthMm);
    setSheetH(activeSheet.heightMm);
    setSelection(activeSheet.titleBlock.fields.length > 0 ? { kind: "field", index: 0 } : null);
    setNotice("");
  }, [open, initialTab, activeSheet, doc]);

  useEffect(() => {
    if (!open) return;
    const scroller = canvasScrollRef.current;
    if (!scroller) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const rect = scroller.getBoundingClientRect();
      const fx =
        scroller.scrollWidth > 0 ? (scroller.scrollLeft + (e.clientX - rect.left)) / scroller.scrollWidth : 0.5;
      const fy =
        scroller.scrollHeight > 0 ? (scroller.scrollTop + (e.clientY - rect.top)) / scroller.scrollHeight : 0.5;
      const factor = e.deltaY < 0 ? 1.25 : 1 / 1.25;
      setZoomPct((prev) => {
        const next = Math.max(50, Math.min(800, Math.round(prev * factor)));
        requestAnimationFrame(() => {
          const el = canvasScrollRef.current;
          if (!el) return;
          el.scrollLeft = Math.max(0, fx * el.scrollWidth - (e.clientX - rect.left));
          el.scrollTop = Math.max(0, fy * el.scrollHeight - (e.clientY - rect.top));
        });
        return next;
      });
    };
    scroller.addEventListener("wheel", onWheel, { passive: false });
    return () => scroller.removeEventListener("wheel", onWheel);
  }, [open]);

  if (!open || !activeSheet) return null;

  const tbW = draft.widthMm ?? 180;
  const tbH = draft.heightMm ?? 52;
  const selectedFieldIdx = selection?.kind === "field" ? selection.index : -1;
  const selectedLineIdx = selection?.kind === "line" ? selection.index : -1;
  const selectedRectIdx = selection?.kind === "rect" ? selection.index : -1;
  const selectedField: TitleBlockField | undefined =
    selectedFieldIdx >= 0 ? draft.fields[selectedFieldIdx] : undefined;
  const selectedLine: TitleBlockLine | undefined =
    selectedLineIdx >= 0 ? draft.lines?.[selectedLineIdx] : undefined;
  const selectedRect: TitleBlockRect | undefined =
    selectedRectIdx >= 0 ? draft.rects?.[selectedRectIdx] : undefined;

  const commitDraft = (updater: (prev: TitleBlockTemplate) => TitleBlockTemplate, recordUndo = true) => {
    setDraft((prev) => {
      const next = updater(prev);
      if (recordUndo) {
        setUndoStack((u) => [...u.slice(-29), cloneTb(prev)]);
        setRedoStack([]);
      }
      return next;
    });
  };

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((u) => u.slice(0, -1));
    setRedoStack((r) => [...r.slice(-29), cloneTb(draft)]);
    setDraft(cloneTb(prev));
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((u) => [...u.slice(-29), cloneTb(draft)]);
    setDraft(cloneTb(next));
  };

  const tokenCtx = {
    projectName,
    sheetNumber,
    sheetName,
    sheetTotal: doc.sheets.length,
    paperSize: paperStandard,
    drawingNumber: sheetNumber,
    scaleLabel: formatScaleRatio(activeView?.scale ?? 0.01),
    dateIso,
    author,
    revision,
  };

  const ingestTitleBlockText = (filename: string, text: string) => {
    const lower = filename.toLowerCase();
    const stem = filename.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "");
    let imported: TitleBlockTemplate;
    if (lower.endsWith(".dxf")) {
      imported = importTitleBlockFromDxf(text, stem);
    } else if (lower.endsWith(".svg")) {
      imported = importTitleBlockFromSvg(text, stem);
    } else {
      imported = parseTitleBlockTemplate(text);
    }
    commitDraft(() => cloneTb(imported));
    setSelection(imported.fields.length > 0 ? { kind: "field", index: 0 } : null);
    setTab("design");
    setNotice(
      `Imported "${imported.name}" (${imported.lines?.length ?? 0} lines, ${imported.fields.length} fields)`
    );
  };

  const handleImportTemplate = async () => {
    try {
      if (isTauriRuntime()) {
        const path = await openTitleBlockImportDialog();
        if (!path) return;
        const text = await readTextFile(path);
        ingestTitleBlockText(path, text);
      } else {
        fileInputRef.current?.click();
      }
    } catch (err) {
      setNotice(`Import error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleImportSvgLogo = async () => {
    try {
      if (isTauriRuntime()) {
        const path = await openSvgLogoDialog();
        if (!path) return;
        const svgText = await readTextFile(path);
        const { paths, viewBox } = extractSvgLogoPaths(svgText);
        if (paths.length === 0) {
          setNotice("No <path>, <polyline>, or <polygon> elements found in SVG logo.");
          return;
        }
        commitDraft((prev) => ({
          ...prev,
          vectorLogoPaths: paths,
          logoViewBox: viewBox,
          logoBox: prev.logoBox ?? {
            xMm: 3,
            yMm: Math.max(2, tbH - 18),
            widthMm: 36,
            heightMm: 15,
          },
        }));
        setSelection({ kind: "vectorLogo" });
        setNotice(`Embedded SVG logo (${paths.length} vector paths)`);
      } else {
        logoInputRef.current?.click();
      }
    } catch (err) {
      setNotice(`Logo import error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleImportImageLogoFile = (file: File) => {
    if (file.size > 4 * 1024 * 1024) {
      setNotice("Image logo is larger than 4 MB — please resize or compress it first.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      if (!dataUrl) {
        setNotice("Could not read image logo file.");
        return;
      }
      commitDraft((prev) => ({
        ...prev,
        logoImage: {
          dataUrl,
          xMm: prev.logoImage?.xMm ?? 3,
          yMm: prev.logoImage?.yMm ?? Math.max(2, tbH - 20),
          widthMm: prev.logoImage?.widthMm ?? 36,
          heightMm: prev.logoImage?.heightMm ?? 16,
          opacity: prev.logoImage?.opacity ?? 1,
          preserveAspect: prev.logoImage?.preserveAspect ?? true,
        },
      }));
      setSelection({ kind: "imageLogo" });
      setNotice(`Embedded image logo "${file.name}" — drag it directly on the canvas to position.`);
    };
    reader.readAsDataURL(file);
  };

  const handleImportImageLogo2File = (file: File) => {
    if (file.size > 4 * 1024 * 1024) {
      setNotice("Image logo 2 is larger than 4 MB — please resize or compress it first.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      if (!dataUrl) {
        setNotice("Could not read secondary image logo file.");
        return;
      }
      commitDraft((prev) => {
        const box = prev.secondaryLogoBox ?? {
          xMm: Math.max(2, tbW - 78),
          yMm: Math.max(2, tbH - 18),
          widthMm: Math.min(72, tbW * 0.4),
          heightMm: 15,
        };
        return {
          ...prev,
          secondaryLogoImage: {
            dataUrl,
            xMm: prev.secondaryLogoImage?.xMm ?? box.xMm,
            yMm: prev.secondaryLogoImage?.yMm ?? box.yMm,
            widthMm: prev.secondaryLogoImage?.widthMm ?? box.widthMm,
            heightMm: prev.secondaryLogoImage?.heightMm ?? box.heightMm,
            opacity: prev.secondaryLogoImage?.opacity ?? 1,
            preserveAspect: prev.secondaryLogoImage?.preserveAspect ?? true,
          },
        };
      });
      setSelection({ kind: "imageLogo2" });
      setNotice(`Embedded secondary logo "${file.name}" — drag it directly on the canvas to position.`);
    };
    reader.readAsDataURL(file);
  };

  const buildShareablePayload = (tpl: TitleBlockTemplate): TitleBlockTemplate => ({
    ...tpl,
    paperStandard,
    sheetWidthMm: Math.max(50, Number(sheetW) || 841),
    sheetHeightMm: Math.max(50, Number(sheetH) || 594),
    projectionStandard,
    displayUnits,
  });

  const handleExportTemplateFor = async (tpl: TitleBlockTemplate) => {
    const payload = buildShareablePayload(tpl);
    const json = serializeTitleBlockTemplate(payload, { author });
    const defaultName = deriveTemplateFileName(payload.name);
    try {
      if (isTauriRuntime()) {
        const out = await saveTitleBlockTemplateDialog(defaultName);
        if (!out) return;
        await writeTextFile(out, json);
        setNotice(`Exported shareable template to ${out}`);
      } else {
        downloadTemplateFile(payload, { author });
        setNotice(`Downloaded shareable template ${defaultName}`);
      }
    } catch (err) {
      setNotice(`Export error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleExportTemplate = async () => handleExportTemplateFor(draft);

  const handleSaveToProjectFolder = async (tpl: TitleBlockTemplate = draft) => {
    const payload = buildShareablePayload(tpl);
    const fileName = deriveTemplateFileName(payload.name);
    const json = serializeTitleBlockTemplate(payload, { author });
    try {
      if (isTauriRuntime()) {
        let target = projectFolderPath.trim() || (doc.edrawProjectPath ?? "");
        if (!target) {
          const picked = await openFolderDialog("Select Project Folder to Save Template");
          if (!picked) return;
          target = picked;
          setProjectFolderPath(picked);
        }
        const savedPath = await saveTemplateToProjectFolder(target, fileName, json);
        refreshProjectTemplates(target);
        setNotice(`Saved template to project folder: ${savedPath}`);
      } else {
        const saved = saveCustomTitleBlockToLibrary({
          ...payload,
          id:
            payload.id.startsWith("iso-") ||
            payload.id.startsWith("ansi-") ||
            payload.id.startsWith("arch-") ||
            payload.id.startsWith("minimal-") ||
            payload.id.startsWith("industrial-") ||
            payload.id.startsWith("inventor-")
              ? `custom-${Date.now().toString(36)}`
              : payload.id,
          sourceFormat: payload.sourceFormat === "builtin" ? "custom" : payload.sourceFormat,
        });
        setLibrary(saved);
        downloadTemplateFile(payload, { author });
        setNotice(
          `Downloaded ${fileName} for your project folder & saved "${payload.name}" to Local Library`
        );
      }
    } catch (err) {
      setNotice(`Project folder save failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSaveToLibrary = (tpl: TitleBlockTemplate = draft) => {
    const payload = buildShareablePayload(tpl);
    const saved = saveCustomTitleBlockToLibrary({
      ...payload,
      id:
        payload.id.startsWith("iso-") ||
        payload.id.startsWith("ansi-") ||
        payload.id.startsWith("arch-") ||
        payload.id.startsWith("minimal-") ||
        payload.id.startsWith("industrial-") ||
        payload.id.startsWith("inventor-")
          ? `custom-${Date.now().toString(36)}`
          : payload.id,
      sourceFormat: payload.sourceFormat === "builtin" ? "custom" : payload.sourceFormat,
    });
    setLibrary(saved);
    setNotice(`Saved "${payload.name}" (${paperStandard}) to Local Template Library`);
  };

  const handleApply = (applyToAll: boolean) => {
    updateDocumentMetadata({ projectName, author, revision, documentDateIso: dateIso });
    setProjectionStandardDoc(projectionStandard);
    setDisplayUnitsDoc(displayUnits);
    updateSheet(activeSheet.id, {
      number: sheetNumber,
      name: sheetName,
      paperStandard,
      widthMm: Math.max(50, Number(sheetW) || 841),
      heightMm: Math.max(50, Number(sheetH) || 594),
    });
    applyTitleBlockTemplate(
      activeSheet.id,
      { ...draft, paperStandard, projectionStandard, displayUnits },
      applyToAll
    );
    setStatus(
      applyToAll
        ? `Applied "${draft.name}" to all sheets`
        : `Applied "${draft.name}" to ${sheetNumber}`
    );
    onClose();
  };

  const updateSelectedField = (patch: Partial<TitleBlockField>) => {
    if (selectedFieldIdx < 0) return;
    commitDraft((prev) => ({
      ...prev,
      fields: prev.fields.map((f, i) => (i === selectedFieldIdx ? { ...f, ...patch } : f)),
    }), false);
  };

  const updateSelectedLine = (patch: Partial<TitleBlockLine>) => {
    if (selectedLineIdx < 0) return;
    commitDraft((prev) => ({
      ...prev,
      lines: (prev.lines ?? []).map((l, i) => (i === selectedLineIdx ? { ...l, ...patch } : l)),
    }), false);
  };

  const updateSelectedRect = (patch: Partial<TitleBlockRect>) => {
    if (selectedRectIdx < 0) return;
    commitDraft((prev) => ({
      ...prev,
      rects: (prev.rects ?? []).map((r, i) => (i === selectedRectIdx ? { ...r, ...patch } : r)),
    }), false);
  };

  const stepZoom = (dir: -1 | 1) => {
    setZoomPct((prev) => {
      if (dir > 0) {
        const higher = ZOOM_STEPS.find((z) => z > prev + 1);
        return higher ?? Math.min(800, prev + 100);
      }
      const lower = [...ZOOM_STEPS].reverse().find((z) => z < prev - 1);
      return lower ?? Math.max(50, prev - 25);
    });
  };

  const jumpToRegion = (nextZoom: number, fracX: number, fracY = 0.5) => {
    const clamped = Math.max(50, Math.min(800, nextZoom));
    setZoomPct(clamped);
    requestAnimationFrame(() => {
      const el = canvasScrollRef.current;
      if (!el) return;
      el.scrollLeft = Math.max(0, Math.min(el.scrollWidth - el.clientWidth, el.scrollWidth * fracX - el.clientWidth * 0.1));
      el.scrollTop = Math.max(0, Math.min(el.scrollHeight - el.clientHeight, el.scrollHeight * fracY - el.clientHeight * 0.5));
    });
  };

  const zoomToSelected = () => {
    let targetX = tbW * 0.5;
    let targetY = tbH * 0.5;
    if (selection?.kind === "field" && selectedField) {
      targetX = selectedField.xMm;
      targetY = selectedField.yMm;
    } else if (selection?.kind === "rect" && selectedRect) {
      targetX = selectedRect.xMm + selectedRect.widthMm * 0.5;
      targetY = selectedRect.yMm + selectedRect.heightMm * 0.5;
    } else if (selection?.kind === "line" && selectedLine) {
      targetX = (selectedLine.x0Mm + selectedLine.x1Mm) * 0.5;
      targetY = (selectedLine.y0Mm + selectedLine.y1Mm) * 0.5;
    } else if (selection?.kind === "imageLogo" && draft.logoImage) {
      targetX = draft.logoImage.xMm + draft.logoImage.widthMm * 0.5;
      targetY = draft.logoImage.yMm + draft.logoImage.heightMm * 0.5;
    } else if (selection?.kind === "imageLogo2" && draft.secondaryLogoImage) {
      targetX = draft.secondaryLogoImage.xMm + draft.secondaryLogoImage.widthMm * 0.5;
      targetY = draft.secondaryLogoImage.yMm + draft.secondaryLogoImage.heightMm * 0.5;
    } else if (selection?.kind === "vectorLogo" && draft.logoBox) {
      targetX = draft.logoBox.xMm + draft.logoBox.widthMm * 0.5;
      targetY = draft.logoBox.yMm + draft.logoBox.heightMm * 0.5;
    } else {
      return;
    }
    const nextZoom = Math.max(zoomPct, tbW >= 300 ? 400 : 200);
    const fx = (targetX + 0.8) / (tbW + 1.6);
    const fy = (tbH - targetY + 0.8) / (tbH + 1.6);
    setZoomPct(nextZoom);
    requestAnimationFrame(() => {
      const el = canvasScrollRef.current;
      if (!el) return;
      el.scrollLeft = Math.max(0, fx * el.scrollWidth - el.clientWidth * 0.5);
      el.scrollTop = Math.max(0, fy * el.scrollHeight - el.clientHeight * 0.5);
    });
  };

  const getPointerMm = (e: React.PointerEvent<SVGElement>): { x: number; y: number } | null => {
    const svg = svgPreviewRef.current;
    if (!svg) return null;
    const ctm = typeof svg.getScreenCTM === "function" ? svg.getScreenCTM() : null;
    if (ctm && typeof DOMPoint !== "undefined") {
      const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
      return { x: pt.x, y: tbH - pt.y };
    }
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const mmX = ((e.clientX - rect.left) / rect.width) * (tbW + 1.6) - 0.8;
    const mmY = tbH + 0.8 - ((e.clientY - rect.top) / rect.height) * (tbH + 1.6);
    return { x: mmX, y: mmY };
  };

  const beginDrag = (
    target:
      | { kind: "field"; index: number; offsetX: number; offsetY: number }
      | { kind: "imageLogo"; offsetX: number; offsetY: number }
      | { kind: "imageLogo2"; offsetX: number; offsetY: number }
      | { kind: "vectorLogo"; offsetX: number; offsetY: number }
      | { kind: "rect"; index: number; offsetX: number; offsetY: number },
    e: React.PointerEvent<SVGElement>
  ) => {
    if (e.button === 1 || e.altKey) return;
    e.stopPropagation();
    dragRef.current = {
      ...target,
      startClientX: e.clientX,
      startClientY: e.clientY,
      moved: false,
    };
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  };

  const handlePreviewPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (!drag.moved) {
      if (Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY) < 3) {
        return;
      }
      drag.moved = true;
      setUndoStack((u) => [...u.slice(-29), cloneTb(draft)]);
      setRedoStack([]);
    }
    const pt = getPointerMm(e);
    if (!pt) return;

    if (drag.kind === "field") {
      const nx = snapValue(Math.max(1, Math.min(tbW - 2, pt.x - drag.offsetX)), snapMm);
      const ny = snapValue(Math.max(1, Math.min(tbH - 2, pt.y - drag.offsetY)), snapMm);
      setDraft((prev) => ({
        ...prev,
        fields: prev.fields.map((f, i) => (i === drag.index ? { ...f, xMm: nx, yMm: ny } : f)),
      }));
    } else if (drag.kind === "imageLogo") {
      setDraft((prev) => {
        if (!prev.logoImage) return prev;
        const nx = snapValue(
          Math.max(0, Math.min(tbW - prev.logoImage.widthMm, pt.x - drag.offsetX)),
          snapMm
        );
        const ny = snapValue(
          Math.max(0, Math.min(tbH - prev.logoImage.heightMm, pt.y - drag.offsetY)),
          snapMm
        );
        return { ...prev, logoImage: { ...prev.logoImage, xMm: nx, yMm: ny } };
      });
    } else if (drag.kind === "imageLogo2") {
      setDraft((prev) => {
        if (!prev.secondaryLogoImage) return prev;
        const nx = snapValue(
          Math.max(0, Math.min(tbW - prev.secondaryLogoImage.widthMm, pt.x - drag.offsetX)),
          snapMm
        );
        const ny = snapValue(
          Math.max(0, Math.min(tbH - prev.secondaryLogoImage.heightMm, pt.y - drag.offsetY)),
          snapMm
        );
        return { ...prev, secondaryLogoImage: { ...prev.secondaryLogoImage, xMm: nx, yMm: ny } };
      });
    } else if (drag.kind === "vectorLogo") {
      setDraft((prev) => {
        if (!prev.logoBox) return prev;
        const nx = snapValue(
          Math.max(0, Math.min(tbW - prev.logoBox.widthMm, pt.x - drag.offsetX)),
          snapMm
        );
        const ny = snapValue(
          Math.max(0, Math.min(tbH - prev.logoBox.heightMm, pt.y - drag.offsetY)),
          snapMm
        );
        return { ...prev, logoBox: { ...prev.logoBox, xMm: nx, yMm: ny } };
      });
    } else if (drag.kind === "rect") {
      setDraft((prev) => ({
        ...prev,
        rects: (prev.rects ?? []).map((r, i) => {
          if (i !== drag.index) return r;
          const nx = snapValue(Math.max(0, Math.min(tbW - r.widthMm, pt.x - drag.offsetX)), snapMm);
          const ny = snapValue(Math.max(0, Math.min(tbH - r.heightMm, pt.y - drag.offsetY)), snapMm);
          return { ...r, xMm: nx, yMm: ny };
        }),
      }));
    }
  };

  const addRevStrip = () => {
    const stripY = tbH - 8;
    commitDraft((p) => ({
      ...p,
      lines: [
        ...(p.lines ?? []),
        { x0Mm: 0, y0Mm: stripY, x1Mm: tbW, y1Mm: stripY, lineweightMm: 0.35 },
      ],
      fields: [
        ...p.fields,
        {
          key: `rev_strip_${p.fields.length + 1}`,
          label: "REV",
          templateText: "{{revision}}",
          xMm: 4,
          yMm: stripY + 2,
          fontSizeMm: 2.6,
          bold: true,
        },
        {
          key: `rev_date_${p.fields.length + 2}`,
          label: "DATE",
          templateText: "{{date}}",
          xMm: 24,
          yMm: stripY + 2,
          fontSizeMm: 2.4,
        },
        {
          key: `rev_by_${p.fields.length + 3}`,
          label: "AUTHOR",
          templateText: "{{author}}",
          xMm: 56,
          yMm: stripY + 2,
          fontSizeMm: 2.4,
        },
      ],
    }));
    setNotice("Added revision strip at top edge of title block.");
  };

  const addProjectionBox = () => {
    const boxW = 28;
    const boxH = 14;
    const x0 = Math.max(2, tbW - boxW - 2);
    const y0 = 2;
    commitDraft((p) => ({
      ...p,
      rects: [
        ...(p.rects ?? []),
        { xMm: x0, yMm: y0, widthMm: boxW, heightMm: boxH, lineweightMm: 0.25 },
      ],
      fields: [
        ...p.fields,
        {
          key: `proj_std_${p.fields.length + 1}`,
          label: "PROJECTION",
          templateText: projectionStandard === "first_angle" ? "1ST ANGLE" : "3RD ANGLE",
          xMm: x0 + boxW / 2,
          yMm: y0 + 5,
          fontSizeMm: 2.4,
          align: "center",
          bold: true,
        },
      ],
    }));
    setNotice("Added projection standard box.");
  };

  // Grid lines for snap overlay
  const gridStep = snapMm >= 1 ? Math.max(2, snapMm) : 0;
  const gridXs: number[] = [];
  const gridYs: number[] = [];
  if (gridStep > 0) {
    for (let x = gridStep; x < tbW; x += gridStep) gridXs.push(x);
    for (let y = gridStep; y < tbH; y += gridStep) gridYs.push(y);
  }

  // Mini full-sheet preview geometry
  const mL = draft.marginLeftMm ?? 15;
  const mR = draft.marginRightMm ?? 10;
  const mT = draft.marginTopMm ?? 10;
  const mB = draft.marginBottomMm ?? 10;
  const previewW = Math.max(50, sheetW);
  const previewH = Math.max(50, sheetH);
  const hasRefOrRevFields = draft.fields.some(
    (f) => /^ref_\d+_/.test(f.key) || /^rev_\d+(?:_|$)/.test(f.key)
  );

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card modal-xl tb-studio-shell"
        role="dialog"
        aria-modal="true"
        aria-label="Title Block Studio — Separate Template Editor"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="tb-studio-title-wrap">
            <button type="button" className="btn-mini" onClick={onClose} title="Return to drawing">
              ← Back to Drawing
            </button>
            <span>Title Block Studio</span>
            <span className="tb-studio-subtitle">Separate Template Editor</span>
          </div>
          <div className="modal-tabs">
            <button className={tab === "design" ? "active" : ""} onClick={() => setTab("design")}>
              Visual Designer
            </button>
            {hasRefOrRevFields && (
              <button className={tab === "tables" ? "active" : ""} onClick={() => setTab("tables")}>
                Ref &amp; Rev Tables
              </button>
            )}
            <button className={tab === "columns" ? "active" : ""} onClick={() => setTab("columns")}>
              Column Sections
            </button>
            <button className={tab === "import" ? "active" : ""} onClick={() => setTab("import")}>
              Presets &amp; Import
            </button>
            <button className={tab === "page" ? "active" : ""} onClick={() => setTab("page")}>
              Page Outline &amp; Margins
            </button>
          </div>
          <button className="btn-icon" onClick={onClose}>×</button>
        </div>

        {/* Hidden browser file inputs */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".dxf,.svg,.json"
          style={{ display: "none" }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            void file.text().then((txt) => ingestTitleBlockText(file.name, txt));
            e.target.value = "";
          }}
        />
        <input
          ref={logoInputRef}
          type="file"
          accept=".svg"
          style={{ display: "none" }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            void file.text().then((svgText) => {
              const { paths, viewBox } = extractSvgLogoPaths(svgText);
              if (paths.length === 0) {
                setNotice("No vector paths found in SVG logo.");
                return;
              }
              commitDraft((prev) => ({
                ...prev,
                vectorLogoPaths: paths,
                logoViewBox: viewBox,
                logoBox: prev.logoBox ?? {
                  xMm: 3,
                  yMm: Math.max(2, tbH - 18),
                  widthMm: 36,
                  heightMm: 15,
                },
              }));
              setSelection({ kind: "vectorLogo" });
              setNotice(`Embedded SVG logo (${paths.length} paths)`);
            });
            e.target.value = "";
          }}
        />
        <input
          ref={imgLogoInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
          style={{ display: "none" }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            handleImportImageLogoFile(file);
            e.target.value = "";
          }}
        />
        <input
          ref={imgLogo2InputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
          style={{ display: "none" }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            handleImportImageLogo2File(file);
            e.target.value = "";
          }}
        />

        <div className="modal-body tb-designer-body">
          {notice && <div className="tb-notice">{notice}</div>}

          {/* Interactive Live Preview Canvas */}
          <div className="tb-preview-wrap">
            <div className="tb-preview-toolbar">
              <span className="tb-preview-title">
                {draft.name}
                {!/×|x\d/i.test(draft.name) ? ` (${Math.round(tbW)} × ${Math.round(tbH)} mm)` : ""}
              </span>
              <div className="tb-tool-group">
                <button
                  className="btn-mini"
                  disabled={undoStack.length === 0}
                  onClick={handleUndo}
                  title="Undo last edit"
                >
                  Undo
                </button>
                <button
                  className="btn-mini"
                  disabled={redoStack.length === 0}
                  onClick={handleRedo}
                  title="Redo edit"
                >
                  Redo
                </button>
                <span className="toolbar-sep" />
                <button
                  className="btn-mini"
                  onClick={() => {
                    const idx = draft.fields.length;
                    commitDraft((p) => ({
                      ...p,
                      fields: [
                        ...p.fields,
                        {
                          key: `custom_${idx + 1}`,
                          label: "FIELD",
                          templateText: "{{project.name}}",
                          xMm: 6,
                          yMm: Math.round(tbH * 0.5),
                          fontSizeMm: 3.0,
                        },
                      ],
                    }));
                    setSelection({ kind: "field", index: idx });
                  }}
                >
                  + Field
                </button>
                <button
                  className="btn-mini"
                  onClick={() => {
                    const idx = draft.lines?.length ?? 0;
                    commitDraft((p) => ({
                      ...p,
                      lines: [
                        ...(p.lines ?? []),
                        { x0Mm: 0, y0Mm: tbH * 0.5, x1Mm: tbW, y1Mm: tbH * 0.5, lineweightMm: 0.25 },
                      ],
                    }));
                    setSelection({ kind: "line", index: idx });
                  }}
                >
                  + H-Line
                </button>
                <button
                  className="btn-mini"
                  onClick={() => {
                    const idx = draft.lines?.length ?? 0;
                    commitDraft((p) => ({
                      ...p,
                      lines: [
                        ...(p.lines ?? []),
                        { x0Mm: tbW * 0.5, y0Mm: 0, x1Mm: tbW * 0.5, y1Mm: tbH, lineweightMm: 0.25 },
                      ],
                    }));
                    setSelection({ kind: "line", index: idx });
                  }}
                >
                  + V-Line
                </button>
                <button
                  className="btn-mini"
                  onClick={() => {
                    const idx = draft.rects?.length ?? 0;
                    commitDraft((p) => ({
                      ...p,
                      rects: [
                        ...(p.rects ?? []),
                        { xMm: 4, yMm: 4, widthMm: Math.min(40, tbW - 8), heightMm: Math.min(18, tbH - 8), lineweightMm: 0.35 },
                      ],
                    }));
                    setSelection({ kind: "rect", index: idx });
                  }}
                >
                  + Box
                </button>
                <button className="btn-mini" onClick={addRevStrip} title="Insert revision strip">
                  + Rev Strip
                </button>
                <button className="btn-mini" onClick={addProjectionBox} title="Insert projection box">
                  + Proj. Box
                </button>
                <button
                  className="btn-mini"
                  onClick={() => imgLogoInputRef.current?.click()}
                  title="Import primary PNG / JPG / WEBP / SVG image logo"
                >
                  + Image Logo
                </button>
                <button
                  className="btn-mini"
                  onClick={() => imgLogo2InputRef.current?.click()}
                  title="Import secondary / vendor PNG / JPG / WEBP / SVG logo"
                >
                  + Logo 2
                </button>
                <button className="btn-mini" onClick={() => void handleImportSvgLogo()}>
                  + SVG Logo
                </button>
                <span className="toolbar-sep" />
                <label className="mini-lbl">
                  Snap
                  <select
                    className="cad-select-mini"
                    value={snapMm}
                    onChange={(e) => setSnapMm(Number(e.target.value))}
                  >
                    <option value={0}>Off</option>
                    <option value={1}>1 mm</option>
                    <option value={2}>2 mm</option>
                    <option value={5}>5 mm</option>
                  </select>
                </label>
                <label className="mini-lbl">
                  Zoom
                  <span className="tb-zoom-group">
                    <button
                      type="button"
                      className="btn-mini"
                      onClick={() => stepZoom(-1)}
                      disabled={zoomPct <= 50}
                      title="Zoom out"
                    >
                      −
                    </button>
                    <select
                      className="cad-select-mini"
                      aria-label="Title block zoom"
                      value={zoomPct}
                      onChange={(e) => setZoomPct(Number(e.target.value))}
                    >
                      {!ZOOM_STEPS.includes(zoomPct) && (
                        <option value={zoomPct}>{zoomPct}%</option>
                      )}
                      {ZOOM_STEPS.map((z) => (
                        <option key={z} value={z}>
                          {z === 100 ? "100% (Fit)" : `${z}%`}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="btn-mini"
                      onClick={() => stepZoom(1)}
                      disabled={zoomPct >= 800}
                      title="Zoom in"
                    >
                      +
                    </button>
                    <button
                      type="button"
                      className="btn-mini"
                      onClick={() => jumpToRegion(100, 0, 0.5)}
                      title="Fit whole title block"
                    >
                      Fit
                    </button>
                  </span>
                </label>
                <label className="checkbox-row compact">
                  <input
                    type="checkbox"
                    checked={showRawTokens}
                    onChange={(e) => setShowRawTokens(e.target.checked)}
                  />
                  Tokens
                </label>
              </div>
            </div>

            {tbW >= 300 && (
              <div className="tb-region-bar">
                <span className="tb-region-lbl">Jump:</span>
                <button type="button" className="btn-mini" onClick={() => jumpToRegion(100, 0, 0.5)}>
                  Fit All
                </button>
                <button type="button" className="btn-mini" onClick={() => jumpToRegion(350, 0, 0.5)}>
                  Ref Table
                </button>
                <button type="button" className="btn-mini" onClick={() => jumpToRegion(350, 180 / tbW, 0.5)}>
                  Rev &amp; Signatures
                </button>
                <button type="button" className="btn-mini" onClick={() => jumpToRegion(400, 475 / tbW, 0.5)}>
                  Logos &amp; Info
                </button>
                <button type="button" className="btn-mini" onClick={() => jumpToRegion(400, 640 / tbW, 0.5)}>
                  Title Block
                </button>
                <button
                  type="button"
                  className="btn-mini"
                  disabled={!selection}
                  onClick={zoomToSelected}
                  title="Center & zoom on the currently selected element"
                >
                  Zoom to Selected
                </button>
              </div>
            )}

            <div className="tb-studio-canvas-row">
              <div
                ref={canvasScrollRef}
                className="tb-canvas-scroll"
                onPointerDown={(e) => {
                  if (e.button === 1 || e.altKey) {
                    e.preventDefault();
                    const el = canvasScrollRef.current;
                    if (!el) return;
                    panRef.current = {
                      startX: e.clientX,
                      startY: e.clientY,
                      scrollLeft: el.scrollLeft,
                      scrollTop: el.scrollTop,
                    };
                    el.setPointerCapture?.(e.pointerId);
                  }
                }}
                onPointerMove={(e) => {
                  const p = panRef.current;
                  const el = canvasScrollRef.current;
                  if (!p || !el) return;
                  el.scrollLeft = p.scrollLeft - (e.clientX - p.startX);
                  el.scrollTop = p.scrollTop - (e.clientY - p.startY);
                }}
                onPointerUp={() => {
                  panRef.current = null;
                }}
                onPointerLeave={() => {
                  panRef.current = null;
                }}
              >
                <svg
                  ref={svgPreviewRef}
                  className="tb-preview-svg"
                  style={{
                    width: `${zoomPct}%`,
                    height: "auto",
                    aspectRatio: `${tbW + 1.6} / ${tbH + 1.6}`,
                    maxWidth: zoomPct <= 100 ? "100%" : "none",
                  }}
                  viewBox={`-0.8 -0.8 ${tbW + 1.6} ${tbH + 1.6}`}
                  onPointerMove={handlePreviewPointerMove}
                  onPointerUp={() => { dragRef.current = null; }}
                  onPointerLeave={() => { dragRef.current = null; }}
                >
                  <rect x={0} y={0} width={tbW} height={tbH} fill="#ffffff" stroke="#0f172a" strokeWidth={0.7} />

                  {/* Optional snap grid overlay */}
                  {gridStep > 0 && (
                    <g stroke="#e2e8f0" strokeWidth={0.12} pointerEvents="none">
                      {gridXs.map((x) => (
                        <line key={`gx-${x}`} x1={x} y1={0} x2={x} y2={tbH} />
                      ))}
                      {gridYs.map((y) => (
                        <line key={`gy-${y}`} x1={0} y1={y} x2={tbW} y2={y} />
                      ))}
                    </g>
                  )}

                  {/* Rectangles */}
                  {(draft.rects ?? []).map((r, i) => {
                    const isSel = selection?.kind === "rect" && selection.index === i;
                    return (
                      <rect
                        key={`pr-${i}`}
                        x={r.xMm}
                        y={tbH - r.yMm - r.heightMm}
                        width={r.widthMm}
                        height={r.heightMm}
                        fill={r.fillRgba !== undefined ? rgbaToHex(r.fillRgba, "#f8fafc") : "transparent"}
                        stroke={isSel ? "#0284c7" : rgbaToHex(r.strokeRgba, "#0f172a")}
                        strokeWidth={Math.max(0.25, (r.lineweightMm ?? 0.35) + (isSel ? 0.25 : 0))}
                        style={{ cursor: "move" }}
                        onPointerDown={(e) => {
                          setSelection({ kind: "rect", index: i });
                          const pt = getPointerMm(e);
                          if (!pt) return;
                          beginDrag({ kind: "rect", index: i, offsetX: pt.x - r.xMm, offsetY: pt.y - r.yMm }, e);
                        }}
                      />
                    );
                  })}

                  {/* Lines */}
                  {(draft.lines ?? []).map((l, i) => {
                    const isSel = selection?.kind === "line" && selection.index === i;
                    return (
                      <g
                        key={`pl-${i}`}
                        style={{ cursor: "pointer" }}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          setSelection({ kind: "line", index: i });
                        }}
                      >
                        <line
                          x1={l.x0Mm}
                          y1={tbH - l.y0Mm}
                          x2={l.x1Mm}
                          y2={tbH - l.y1Mm}
                          stroke="transparent"
                          strokeWidth={2.0}
                        />
                        <line
                          x1={l.x0Mm}
                          y1={tbH - l.y0Mm}
                          x2={l.x1Mm}
                          y2={tbH - l.y1Mm}
                          stroke={isSel ? "#0284c7" : rgbaToHex(l.rgba, "#0f172a")}
                          strokeWidth={Math.max(0.2, (l.lineweightMm ?? 0.25) + (isSel ? 0.3 : 0))}
                          strokeDasharray={l.dashed ? "2 1.2" : undefined}
                        />
                      </g>
                    );
                  })}

                  {/* Raster Image Logo */}
                  {draft.logoImage?.dataUrl && (
                    <g
                      style={{ cursor: "move" }}
                      onPointerDown={(e) => {
                        setSelection({ kind: "imageLogo" });
                        const pt = getPointerMm(e);
                        if (!pt || !draft.logoImage) return;
                        beginDrag(
                          {
                            kind: "imageLogo",
                            offsetX: pt.x - draft.logoImage.xMm,
                            offsetY: pt.y - draft.logoImage.yMm,
                          },
                          e
                        );
                      }}
                    >
                      <image
                        href={draft.logoImage.dataUrl}
                        x={draft.logoImage.xMm}
                        y={tbH - draft.logoImage.yMm - draft.logoImage.heightMm}
                        width={draft.logoImage.widthMm}
                        height={draft.logoImage.heightMm}
                        opacity={draft.logoImage.opacity ?? 1}
                        preserveAspectRatio={
                          draft.logoImage.preserveAspect === false ? "none" : "xMidYMid meet"
                        }
                      />
                      {selection?.kind === "imageLogo" && (
                        <rect
                          x={draft.logoImage.xMm}
                          y={tbH - draft.logoImage.yMm - draft.logoImage.heightMm}
                          width={draft.logoImage.widthMm}
                          height={draft.logoImage.heightMm}
                          fill="none"
                          stroke="#0284c7"
                          strokeWidth={0.4}
                          strokeDasharray="1.5 1"
                        />
                      )}
                    </g>
                  )}

                  {/* Secondary Image Logo */}
                  {draft.secondaryLogoImage?.dataUrl && (
                    <g
                      style={{ cursor: "move" }}
                      onPointerDown={(e) => {
                        setSelection({ kind: "imageLogo2" });
                        const pt = getPointerMm(e);
                        if (!pt || !draft.secondaryLogoImage) return;
                        beginDrag(
                          {
                            kind: "imageLogo2",
                            offsetX: pt.x - draft.secondaryLogoImage.xMm,
                            offsetY: pt.y - draft.secondaryLogoImage.yMm,
                          },
                          e
                        );
                      }}
                    >
                      <image
                        href={draft.secondaryLogoImage.dataUrl}
                        x={draft.secondaryLogoImage.xMm}
                        y={tbH - draft.secondaryLogoImage.yMm - draft.secondaryLogoImage.heightMm}
                        width={draft.secondaryLogoImage.widthMm}
                        height={draft.secondaryLogoImage.heightMm}
                        opacity={draft.secondaryLogoImage.opacity ?? 1}
                        preserveAspectRatio={
                          draft.secondaryLogoImage.preserveAspect === false ? "none" : "xMidYMid meet"
                        }
                      />
                      {selection?.kind === "imageLogo2" && (
                        <rect
                          x={draft.secondaryLogoImage.xMm}
                          y={tbH - draft.secondaryLogoImage.yMm - draft.secondaryLogoImage.heightMm}
                          width={draft.secondaryLogoImage.widthMm}
                          height={draft.secondaryLogoImage.heightMm}
                          fill="none"
                          stroke="#0284c7"
                          strokeWidth={0.4}
                          strokeDasharray="1.5 1"
                        />
                      )}
                    </g>
                  )}

                  {/* Vector SVG Logo */}
                  {draft.vectorLogoPaths.length > 0 && draft.logoBox && (
                    <g
                      style={{ cursor: "move" }}
                      onPointerDown={(e) => {
                        setSelection({ kind: "vectorLogo" });
                        const pt = getPointerMm(e);
                        if (!pt || !draft.logoBox) return;
                        beginDrag(
                          {
                            kind: "vectorLogo",
                            offsetX: pt.x - draft.logoBox.xMm,
                            offsetY: pt.y - draft.logoBox.yMm,
                          },
                          e
                        );
                      }}
                    >
                      <svg
                        x={draft.logoBox.xMm}
                        y={tbH - draft.logoBox.yMm - draft.logoBox.heightMm}
                        width={draft.logoBox.widthMm}
                        height={draft.logoBox.heightMm}
                        viewBox={(draft.logoViewBox ?? [0, 0, 100, 100]).join(" ")}
                        preserveAspectRatio="xMidYMid meet"
                      >
                        {draft.vectorLogoPaths.map((d, i) => (
                          <path key={i} d={d} fill="#0f172a" />
                        ))}
                      </svg>
                      {selection?.kind === "vectorLogo" && (
                        <rect
                          x={draft.logoBox.xMm}
                          y={tbH - draft.logoBox.yMm - draft.logoBox.heightMm}
                          width={draft.logoBox.widthMm}
                          height={draft.logoBox.heightMm}
                          fill="none"
                          stroke="#0284c7"
                          strokeWidth={0.4}
                          strokeDasharray="1.5 1"
                        />
                      )}
                    </g>
                  )}

                  {/* Text Fields */}
                  {draft.fields.map((f, idx) => {
                    const isSel = selection?.kind === "field" && selection.index === idx;
                    const display = showRawTokens
                      ? f.templateText
                      : resolveTitleBlockTokens(f.templateText, tokenCtx);
                    const anchor =
                      f.align === "center" ? "middle" : f.align === "right" ? "end" : "start";
                    const fs = Math.max(1.8, f.fontSizeMm);
                    const hasBox = Boolean(f.widthMm && f.heightMm);
                    const cellX = hasBox
                      ? f.align === "center"
                        ? f.xMm - f.widthMm! * 0.5
                        : f.align === "right"
                        ? f.xMm - f.widthMm!
                        : Math.max(0, f.xMm - 2)
                      : 0;
                    const cellBottomMm = Math.max(0, f.yMm - 1.8);
                    const cellY = hasBox ? tbH - (cellBottomMm + f.heightMm!) : 0;
                    const textStr = hasBox ? display : display || f.label || f.key;
                    const lines = textStr ? textStr.replace(/\r\n/g, "\n").split("\n") : [];
                    const stepMm = fs * 1.55;
                    return (
                      <g
                        key={`${f.key}-${idx}`}
                        data-field-key={f.key}
                        style={{ cursor: hasBox ? "text" : "move" }}
                        onPointerDown={(e) => {
                          setSelection({ kind: "field", index: idx });
                          const pt = getPointerMm(e);
                          if (!pt) return;
                          beginDrag(
                            { kind: "field", index: idx, offsetX: pt.x - f.xMm, offsetY: pt.y - f.yMm },
                            e
                          );
                        }}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          setSelection({ kind: "field", index: idx });
                          setTab("design");
                          requestAnimationFrame(() => {
                            fieldTextInputRef.current?.focus();
                            fieldTextInputRef.current?.select();
                          });
                        }}
                      >
                        <title>
                          {f.key}
                          {display ? `: ${display}` : " — click to edit"}
                        </title>
                        {hasBox && (
                          <rect
                            className={`tb-cell-hit${isSel ? " selected" : ""}${!display ? " empty" : ""}`}
                            x={cellX}
                            y={cellY}
                            width={f.widthMm}
                            height={f.heightMm}
                          />
                        )}
                        {f.label && (
                          <text
                            x={f.xMm}
                            y={tbH - f.yMm - f.fontSizeMm - 0.8}
                            fill="#64748b"
                            fontSize={1.5}
                            textAnchor={anchor}
                            fontWeight={600}
                          >
                            {f.label}
                          </text>
                        )}
                        {lines.map((ln, li) =>
                          !ln ? null : (
                            <text
                              key={`fl-${idx}-${li}`}
                              x={f.xMm}
                              y={tbH - f.yMm + li * stepMm}
                              fill={isSel ? "#0284c7" : "#0f172a"}
                              fontSize={fs}
                              fontFamily={f.fontFamily || draft.defaultFontFamily || undefined}
                              textAnchor={anchor}
                              fontWeight={f.bold ? 700 : 400}
                              fontStyle={f.italic ? "italic" : "normal"}
                            >
                              {ln}
                            </text>
                          )
                        )}
                        {isSel && !hasBox && <circle cx={f.xMm} cy={tbH - f.yMm} r={1.1} fill="#0284c7" />}
                      </g>
                    );
                  })}
                </svg>
              </div>

              {/* Mini Full-Sheet Preview */}
              <div className="tb-mini-sheet-wrap">
                <div className="tb-mini-sheet-lbl">Sheet Preview ({paperStandard})</div>
                <svg
                  className="tb-mini-sheet-svg"
                  viewBox={`0 0 ${previewW} ${previewH}`}
                  preserveAspectRatio="xMidYMid meet"
                >
                  <rect x={0} y={0} width={previewW} height={previewH} fill="#fff" stroke="#64748b" strokeWidth={previewW * 0.005} />
                  <rect
                    x={mL}
                    y={mT}
                    width={Math.max(10, previewW - mL - mR)}
                    height={Math.max(10, previewH - mT - mB)}
                    fill="#f8fafc"
                    stroke="#0f172a"
                    strokeWidth={previewW * 0.005}
                  />
                  {(() => {
                    const bW = Math.max(10, previewW - mL - mR);
                    const bH = Math.max(10, previewH - mT - mB);
                    const isFull = draft.anchorMode === "full_width";
                    const drawTbW = isFull ? bW : Math.min(tbW, bW);
                    const drawTbH = Math.min(tbH, bH);
                    const drawTbX = isFull ? mL : previewW - mR - drawTbW;
                    const drawTbY = previewH - mB - drawTbH;
                    const rc = draft.rightColumn?.enabled ? draft.rightColumn : undefined;
                    const rcW = rc ? Math.min(bW * 0.45, Math.max(20, rc.widthMm)) : 0;
                    const rcBottom = rc ? Math.max(0, rc.bottomOffsetMm) : 0;
                    const rcH = rc ? Math.max(10, bH - rcBottom) : 0;
                    return (
                      <>
                        {rc && (
                          <rect
                            x={previewW - mR - rcW}
                            y={mT}
                            width={rcW}
                            height={rcH}
                            fill="#e0f2fe"
                            stroke="#0284c7"
                            strokeWidth={previewW * 0.003}
                          />
                        )}
                        <rect
                          x={drawTbX}
                          y={drawTbY}
                          width={drawTbW}
                          height={drawTbH}
                          fill="#bae6fd"
                          stroke="#0284c7"
                          strokeWidth={previewW * 0.004}
                        />
                      </>
                    );
                  })()}
                </svg>
                <div className="tb-mini-sheet-meta">
                  <span>{Math.round(previewW)} × {Math.round(previewH)} mm</span>
                  <span>{projectionStandard === "first_angle" ? "1st Angle" : "3rd Angle"}</span>
                </div>
              </div>
            </div>
            <div className="tb-hint">
              Tip: Click any cell or element to inspect it; double-click to edit text directly. Use <strong>Zoom</strong>, <strong>Ctrl/Cmd+Wheel</strong>, or <strong>Alt+drag</strong> / middle-button to pan. Drag elements &gt;3 px to move (snaps to {snapMm > 0 ? `${snapMm} mm grid` : "free placement"}).
            </div>
          </div>

          {/* Tab Panels */}
          {tab === "design" && (
            <div className="tb-split">
              <div className="tb-col">
                <div className="tb-subhdr">
                  Elements ({draft.fields.length}F · {draft.lines?.length ?? 0}L · {draft.rects?.length ?? 0}B)
                </div>
                <div className="tb-filter-row">
                  <input
                    type="search"
                    placeholder="Filter elements (e.g. rev_7, ref_, drn)…"
                    value={elementSearch}
                    onChange={(e) => setElementSearch(e.target.value)}
                  />
                  <div className="tb-filter-chips">
                    {(
                      [
                        { id: "all", label: "All" },
                        { id: "ref", label: "Ref Table" },
                        { id: "rev", label: "Rev Table" },
                        { id: "title", label: "Title Block" },
                        { id: "shapes", label: "Lines & Boxes" },
                      ] as ReadonlyArray<{ id: ElementFilter; label: string }>
                    ).map((chip) => (
                      <button
                        key={chip.id}
                        type="button"
                        className={`tb-filter-chip ${elementFilter === chip.id ? "active" : ""}`}
                        onClick={() => setElementFilter(chip.id)}
                      >
                        {chip.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="tb-field-list">
                  {(() => {
                    const q = elementSearch.trim().toLowerCase();
                    const matchesQ = (text: string) => !q || text.toLowerCase().includes(q);
                    const showShapes = elementFilter === "all" || elementFilter === "shapes";
                    const showLogos = elementFilter === "all" || elementFilter === "title";
                    const matchesFieldCat = (key: string) => {
                      if (elementFilter === "shapes") return false;
                      if (elementFilter === "ref") return key.startsWith("ref_");
                      if (elementFilter === "rev") {
                        return (
                          key.startsWith("rev_") ||
                          key === "date_hdr" ||
                          key === "desc_hdr" ||
                          key === "drn_hdr" ||
                          key === "chk_hdr" ||
                          key === "sup_hdr" ||
                          key === "des_hdr" ||
                          key === "dap_hdr" ||
                          key === "pap_hdr" ||
                          key === "fmg_hdr"
                        );
                      }
                      if (elementFilter === "title") {
                        return (
                          !key.startsWith("ref_") &&
                          !key.startsWith("rev_") &&
                          !["date_hdr", "desc_hdr", "drn_hdr", "chk_hdr", "sup_hdr", "des_hdr", "dap_hdr", "pap_hdr", "fmg_hdr"].includes(key)
                        );
                      }
                      return true;
                    };
                    return (
                      <>
                        {showLogos && draft.logoImage?.dataUrl && matchesQ("image logo") && (
                          <button
                            className={`tb-field-pill ${selection?.kind === "imageLogo" ? "active" : ""}`}
                            onClick={() => setSelection({ kind: "imageLogo" })}
                          >
                            <span>Image Logo</span>
                            <span className="tb-field-xy">
                              ({draft.logoImage.xMm.toFixed(0)}, {draft.logoImage.yMm.toFixed(0)})
                            </span>
                          </button>
                        )}
                        {showLogos && draft.secondaryLogoImage?.dataUrl && matchesQ("logo 2 vendor") && (
                          <button
                            className={`tb-field-pill ${selection?.kind === "imageLogo2" ? "active" : ""}`}
                            onClick={() => setSelection({ kind: "imageLogo2" })}
                          >
                            <span>Logo 2 (Vendor)</span>
                            <span className="tb-field-xy">
                              ({draft.secondaryLogoImage.xMm.toFixed(0)}, {draft.secondaryLogoImage.yMm.toFixed(0)})
                            </span>
                          </button>
                        )}
                        {showLogos && draft.vectorLogoPaths.length > 0 && draft.logoBox && matchesQ("svg logo") && (
                          <button
                            className={`tb-field-pill ${selection?.kind === "vectorLogo" ? "active" : ""}`}
                            onClick={() => setSelection({ kind: "vectorLogo" })}
                          >
                            <span>SVG Logo</span>
                            <span className="tb-field-xy">
                              ({draft.logoBox.xMm.toFixed(0)}, {draft.logoBox.yMm.toFixed(0)})
                            </span>
                          </button>
                        )}
                        {draft.fields.map((f, idx) => {
                          if (!matchesFieldCat(f.key)) return null;
                          const label = f.label || f.key;
                          if (!matchesQ(`${label} ${f.key} ${f.templateText}`)) return null;
                          return (
                            <button
                              key={`${f.key}-${idx}`}
                              className={`tb-field-pill ${selection?.kind === "field" && selection.index === idx ? "active" : ""}`}
                              onClick={() => setSelection({ kind: "field", index: idx })}
                            >
                              <span>{label}</span>
                              <span className="tb-field-xy">({f.xMm.toFixed(0)}, {f.yMm.toFixed(0)})</span>
                            </button>
                          );
                        })}
                        {showShapes &&
                          (draft.rects ?? []).map((r, idx) => {
                            if (!matchesQ(`box #${idx + 1} rect`)) return null;
                            return (
                              <button
                                key={`rect-${idx}`}
                                className={`tb-field-pill ${selection?.kind === "rect" && selection.index === idx ? "active" : ""}`}
                                onClick={() => setSelection({ kind: "rect", index: idx })}
                              >
                                <span>Box #{idx + 1}</span>
                                <span className="tb-field-xy">{r.widthMm.toFixed(0)}×{r.heightMm.toFixed(0)}</span>
                              </button>
                            );
                          })}
                        {showShapes &&
                          (draft.lines ?? []).map((l, idx) => {
                            const name =
                              Math.abs(l.y1Mm - l.y0Mm) < 0.5
                                ? `H-Line #${idx + 1}`
                                : Math.abs(l.x1Mm - l.x0Mm) < 0.5
                                ? `V-Line #${idx + 1}`
                                : `Line #${idx + 1}`;
                            if (!matchesQ(name)) return null;
                            return (
                              <button
                                key={`line-${idx}`}
                                className={`tb-field-pill ${selection?.kind === "line" && selection.index === idx ? "active" : ""}`}
                                onClick={() => setSelection({ kind: "line", index: idx })}
                              >
                                <span>{name}</span>
                                <span className="tb-field-xy">{(l.lineweightMm ?? 0.25).toFixed(2)}mm</span>
                              </button>
                            );
                          })}
                      </>
                    );
                  })()}
                </div>
                <div className="tb-subhdr" style={{ marginTop: 10 }}>Custom Grid Generator</div>
                <div className="rib-inline-row">
                  <label className="mini-lbl">Cols <input type="number" min={1} max={8} className="cad-num" value={gridCols} onChange={(e) => setGridCols(Number(e.target.value))} /></label>
                  <label className="mini-lbl">Rows <input type="number" min={1} max={8} className="cad-num" value={gridRows} onChange={(e) => setGridRows(Number(e.target.value))} /></label>
                  <button
                    className="btn-mini"
                    onClick={() => {
                      const next = createGridTitleBlockTemplate({
                        name: draft.name,
                        widthMm: tbW,
                        heightMm: tbH,
                        cols: gridCols,
                        rows: gridRows,
                      });
                      commitDraft(() => ({ ...next, logoImage: draft.logoImage }));
                      setSelection(next.fields.length > 0 ? { kind: "field", index: 0 } : null);
                      setNotice(`Generated ${gridCols}×${gridRows} grid title block`);
                    }}
                  >
                    Build Grid
                  </button>
                </div>
              </div>

              <div className="tb-col">
                {selection?.kind === "field" && selectedField && (
                  <>
                    <div className="tb-subhdr">Selected Field</div>
                    <div className="form-grid">
                      <label>
                        Header Label
                        <input value={selectedField.label ?? ""} onChange={(e) => updateSelectedField({ label: e.target.value || undefined })} />
                      </label>
                      <label>
                        Font Size (mm)
                        <input type="number" step={0.2} min={1.2} max={18} value={selectedField.fontSizeMm} onChange={(e) => updateSelectedField({ fontSizeMm: Math.max(1.2, Number(e.target.value) || 3) })} />
                      </label>
                      <label className="span-2">
                        Text / Token Template
                        <textarea
                          ref={fieldTextInputRef}
                          className="tb-field-textarea"
                          rows={selectedField.templateText.includes("\n") ? 4 : 2}
                          value={selectedField.templateText}
                          onChange={(e) => updateSelectedField({ templateText: e.target.value })}
                        />
                      </label>
                      <label>
                        X (mm)
                        <input type="number" step={0.5} value={selectedField.xMm} onChange={(e) => updateSelectedField({ xMm: Number(e.target.value) || 0 })} />
                      </label>
                      <label>
                        Y (mm)
                        <input type="number" step={0.5} value={selectedField.yMm} onChange={(e) => updateSelectedField({ yMm: Number(e.target.value) || 0 })} />
                      </label>
                      <label>
                        Font Family
                        <select
                          value={selectedField.fontFamily ?? ""}
                          onChange={(e) => updateSelectedField({ fontFamily: e.target.value || undefined })}
                        >
                          <option value="">Template Default</option>
                          {CAD_FONT_FAMILIES.map((ff) => (
                            <option key={ff.value} value={ff.value}>{ff.label}</option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Align
                        <select value={selectedField.align ?? "left"} onChange={(e) => updateSelectedField({ align: e.target.value as "left" | "center" | "right" })}>
                          <option value="left">Left</option>
                          <option value="center">Center</option>
                          <option value="right">Right</option>
                        </select>
                      </label>
                      <div className="style-toggle-row" style={{ alignSelf: "end", paddingBottom: 4 }}>
                        <label className="checkbox-row">
                          <input type="checkbox" checked={!!selectedField.bold} onChange={(e) => updateSelectedField({ bold: e.target.checked })} />
                          Bold
                        </label>
                        <label className="checkbox-row">
                          <input type="checkbox" checked={!!selectedField.italic} onChange={(e) => updateSelectedField({ italic: e.target.checked })} />
                          Italic
                        </label>
                      </div>
                    </div>
                    <div className="token-chips">
                      {TOKEN_CHIPS.map((tok) => (
                        <button
                          key={tok}
                          type="button"
                          className="token-chip"
                          onClick={() =>
                            updateSelectedField({
                              templateText: `${selectedField.templateText}${selectedField.templateText ? " " : ""}${tok}`,
                            })
                          }
                        >
                          {tok}
                        </button>
                      ))}
                    </div>
                    <div className="tb-inline-actions">
                      <button
                        className="btn danger btn-mini"
                        onClick={() => {
                          commitDraft((p) => ({
                            ...p,
                            fields: p.fields.filter((_, i) => i !== selectedFieldIdx),
                          }));
                          setSelection(null);
                        }}
                      >
                        Delete Field
                      </button>
                    </div>
                  </>
                )}

                {selection?.kind === "line" && selectedLine && (
                  <>
                    <div className="tb-subhdr">Selected Line #{selectedLineIdx + 1}</div>
                    <div className="form-grid">
                      <label>X0 (mm)<input type="number" step={0.5} value={selectedLine.x0Mm} onChange={(e) => updateSelectedLine({ x0Mm: Number(e.target.value) || 0 })} /></label>
                      <label>Y0 (mm)<input type="number" step={0.5} value={selectedLine.y0Mm} onChange={(e) => updateSelectedLine({ y0Mm: Number(e.target.value) || 0 })} /></label>
                      <label>X1 (mm)<input type="number" step={0.5} value={selectedLine.x1Mm} onChange={(e) => updateSelectedLine({ x1Mm: Number(e.target.value) || 0 })} /></label>
                      <label>Y1 (mm)<input type="number" step={0.5} value={selectedLine.y1Mm} onChange={(e) => updateSelectedLine({ y1Mm: Number(e.target.value) || 0 })} /></label>
                      <label>Weight (mm)<input type="number" step={0.05} min={0.1} max={2.0} value={selectedLine.lineweightMm ?? 0.25} onChange={(e) => updateSelectedLine({ lineweightMm: Math.max(0.1, Number(e.target.value) || 0.25) })} /></label>
                      <label>Color<input type="color" value={rgbaToHex(selectedLine.rgba, "#0f172a")} onChange={(e) => updateSelectedLine({ rgba: hexToRgba(e.target.value) })} /></label>
                      <label className="checkbox-row">
                        <input type="checkbox" checked={!!selectedLine.dashed} onChange={(e) => updateSelectedLine({ dashed: e.target.checked })} />
                        Dashed line
                      </label>
                    </div>
                    <div className="tb-inline-actions">
                      <button
                        className="btn btn-mini"
                        onClick={() => {
                          const idx = draft.lines?.length ?? 0;
                          commitDraft((p) => ({
                            ...p,
                            lines: [...(p.lines ?? []), { ...selectedLine, y0Mm: Math.min(tbH, selectedLine.y0Mm + 4), y1Mm: Math.min(tbH, selectedLine.y1Mm + 4) }],
                          }));
                          setSelection({ kind: "line", index: idx });
                        }}
                      >
                        Duplicate Line
                      </button>
                      <button
                        className="btn danger btn-mini"
                        onClick={() => {
                          commitDraft((p) => ({
                            ...p,
                            lines: (p.lines ?? []).filter((_, i) => i !== selectedLineIdx),
                          }));
                          setSelection(null);
                        }}
                      >
                        Delete Line
                      </button>
                    </div>
                  </>
                )}

                {selection?.kind === "rect" && selectedRect && (
                  <>
                    <div className="tb-subhdr">Selected Box #{selectedRectIdx + 1}</div>
                    <div className="form-grid">
                      <label>X (mm)<input type="number" step={0.5} value={selectedRect.xMm} onChange={(e) => updateSelectedRect({ xMm: Number(e.target.value) || 0 })} /></label>
                      <label>Y (mm)<input type="number" step={0.5} value={selectedRect.yMm} onChange={(e) => updateSelectedRect({ yMm: Number(e.target.value) || 0 })} /></label>
                      <label>Width (mm)<input type="number" step={0.5} min={1} value={selectedRect.widthMm} onChange={(e) => updateSelectedRect({ widthMm: Math.max(1, Number(e.target.value) || 1) })} /></label>
                      <label>Height (mm)<input type="number" step={0.5} min={1} value={selectedRect.heightMm} onChange={(e) => updateSelectedRect({ heightMm: Math.max(1, Number(e.target.value) || 1) })} /></label>
                      <label>Weight (mm)<input type="number" step={0.05} min={0.1} max={2.0} value={selectedRect.lineweightMm ?? 0.35} onChange={(e) => updateSelectedRect({ lineweightMm: Math.max(0.1, Number(e.target.value) || 0.35) })} /></label>
                      <label>Stroke<input type="color" value={rgbaToHex(selectedRect.strokeRgba, "#0f172a")} onChange={(e) => updateSelectedRect({ strokeRgba: hexToRgba(e.target.value) })} /></label>
                      <label>Fill<input type="color" value={rgbaToHex(selectedRect.fillRgba, "#f1f5f9")} onChange={(e) => updateSelectedRect({ fillRgba: hexToRgba(e.target.value) })} /></label>
                      <button className="btn-mini" style={{ alignSelf: "end" }} onClick={() => updateSelectedRect({ fillRgba: undefined })}>No Fill</button>
                    </div>
                    <div className="tb-inline-actions">
                      <button
                        className="btn danger btn-mini"
                        onClick={() => {
                          commitDraft((p) => ({
                            ...p,
                            rects: (p.rects ?? []).filter((_, i) => i !== selectedRectIdx),
                          }));
                          setSelection(null);
                        }}
                      >
                        Delete Box
                      </button>
                    </div>
                  </>
                )}

                {selection?.kind === "imageLogo" && draft.logoImage && (
                  <>
                    <div className="tb-subhdr">Image Logo (PNG / JPG / WEBP / SVG)</div>
                    <div className="form-grid">
                      <label>X (mm)<input type="number" step={0.5} value={draft.logoImage.xMm} onChange={(e) => commitDraft((p) => p.logoImage ? { ...p, logoImage: { ...p.logoImage, xMm: Number(e.target.value) || 0 } } : p, false)} /></label>
                      <label>Y (mm)<input type="number" step={0.5} value={draft.logoImage.yMm} onChange={(e) => commitDraft((p) => p.logoImage ? { ...p, logoImage: { ...p.logoImage, yMm: Number(e.target.value) || 0 } } : p, false)} /></label>
                      <label>Width (mm)<input type="number" step={1} min={2} value={draft.logoImage.widthMm} onChange={(e) => commitDraft((p) => p.logoImage ? { ...p, logoImage: { ...p.logoImage, widthMm: Math.max(2, Number(e.target.value) || 10) } } : p, false)} /></label>
                      <label>Height (mm)<input type="number" step={1} min={2} value={draft.logoImage.heightMm} onChange={(e) => commitDraft((p) => p.logoImage ? { ...p, logoImage: { ...p.logoImage, heightMm: Math.max(2, Number(e.target.value) || 10) } } : p, false)} /></label>
                      <label className="span-2">
                        Opacity ({Math.round((draft.logoImage.opacity ?? 1) * 100)}%)
                        <input
                          type="range"
                          min={0.1}
                          max={1}
                          step={0.05}
                          value={draft.logoImage.opacity ?? 1}
                          onChange={(e) => commitDraft((p) => p.logoImage ? { ...p, logoImage: { ...p.logoImage, opacity: Number(e.target.value) } } : p, false)}
                        />
                      </label>
                      <label className="checkbox-row span-2">
                        <input
                          type="checkbox"
                          checked={draft.logoImage.preserveAspect !== false}
                          onChange={(e) => commitDraft((p) => p.logoImage ? { ...p, logoImage: { ...p.logoImage, preserveAspect: e.target.checked } } : p)}
                        />
                        Preserve aspect ratio
                      </label>
                    </div>
                    <div className="tb-inline-actions">
                      <button className="btn btn-mini" onClick={() => imgLogoInputRef.current?.click()}>Replace Image…</button>
                      <button
                        className="btn danger btn-mini"
                        onClick={() => {
                          commitDraft((p) => ({ ...p, logoImage: undefined }));
                          setSelection(null);
                        }}
                      >
                        Remove Image Logo
                      </button>
                    </div>
                  </>
                )}

                {selection?.kind === "imageLogo2" && draft.secondaryLogoImage && (
                  <>
                    <div className="tb-subhdr">Secondary Image Logo (Vendor / Client)</div>
                    <div className="form-grid">
                      <label>X (mm)<input type="number" step={0.5} value={draft.secondaryLogoImage.xMm} onChange={(e) => commitDraft((p) => p.secondaryLogoImage ? { ...p, secondaryLogoImage: { ...p.secondaryLogoImage, xMm: Number(e.target.value) || 0 } } : p, false)} /></label>
                      <label>Y (mm)<input type="number" step={0.5} value={draft.secondaryLogoImage.yMm} onChange={(e) => commitDraft((p) => p.secondaryLogoImage ? { ...p, secondaryLogoImage: { ...p.secondaryLogoImage, yMm: Number(e.target.value) || 0 } } : p, false)} /></label>
                      <label>Width (mm)<input type="number" step={1} min={2} value={draft.secondaryLogoImage.widthMm} onChange={(e) => commitDraft((p) => p.secondaryLogoImage ? { ...p, secondaryLogoImage: { ...p.secondaryLogoImage, widthMm: Math.max(2, Number(e.target.value) || 10) } } : p, false)} /></label>
                      <label>Height (mm)<input type="number" step={1} min={2} value={draft.secondaryLogoImage.heightMm} onChange={(e) => commitDraft((p) => p.secondaryLogoImage ? { ...p, secondaryLogoImage: { ...p.secondaryLogoImage, heightMm: Math.max(2, Number(e.target.value) || 10) } } : p, false)} /></label>
                      <label className="span-2">
                        Opacity ({Math.round((draft.secondaryLogoImage.opacity ?? 1) * 100)}%)
                        <input
                          type="range"
                          min={0.1}
                          max={1}
                          step={0.05}
                          value={draft.secondaryLogoImage.opacity ?? 1}
                          onChange={(e) => commitDraft((p) => p.secondaryLogoImage ? { ...p, secondaryLogoImage: { ...p.secondaryLogoImage, opacity: Number(e.target.value) } } : p, false)}
                        />
                      </label>
                      <label className="checkbox-row span-2">
                        <input
                          type="checkbox"
                          checked={draft.secondaryLogoImage.preserveAspect !== false}
                          onChange={(e) => commitDraft((p) => p.secondaryLogoImage ? { ...p, secondaryLogoImage: { ...p.secondaryLogoImage, preserveAspect: e.target.checked } } : p)}
                        />
                        Preserve aspect ratio
                      </label>
                    </div>
                    <div className="tb-inline-actions">
                      <button className="btn btn-mini" onClick={() => imgLogo2InputRef.current?.click()}>Replace Logo 2…</button>
                      <button
                        className="btn danger btn-mini"
                        onClick={() => {
                          commitDraft((p) => ({ ...p, secondaryLogoImage: undefined }));
                          setSelection(null);
                        }}
                      >
                        Remove Logo 2
                      </button>
                    </div>
                  </>
                )}

                {selection?.kind === "vectorLogo" && draft.logoBox && (
                  <>
                    <div className="tb-subhdr">Vector SVG Logo</div>
                    <div className="form-grid">
                      <label>X (mm)<input type="number" step={0.5} value={draft.logoBox.xMm} onChange={(e) => commitDraft((p) => p.logoBox ? { ...p, logoBox: { ...p.logoBox, xMm: Number(e.target.value) || 0 } } : p, false)} /></label>
                      <label>Y (mm)<input type="number" step={0.5} value={draft.logoBox.yMm} onChange={(e) => commitDraft((p) => p.logoBox ? { ...p, logoBox: { ...p.logoBox, yMm: Number(e.target.value) || 0 } } : p, false)} /></label>
                      <label>Width (mm)<input type="number" step={1} min={2} value={draft.logoBox.widthMm} onChange={(e) => commitDraft((p) => p.logoBox ? { ...p, logoBox: { ...p.logoBox, widthMm: Math.max(2, Number(e.target.value) || 10) } } : p, false)} /></label>
                      <label>Height (mm)<input type="number" step={1} min={2} value={draft.logoBox.heightMm} onChange={(e) => commitDraft((p) => p.logoBox ? { ...p, logoBox: { ...p.logoBox, heightMm: Math.max(2, Number(e.target.value) || 10) } } : p, false)} /></label>
                    </div>
                    <div className="tb-inline-actions">
                      <button className="btn btn-mini" onClick={() => void handleImportSvgLogo()}>Replace SVG…</button>
                      <button
                        className="btn danger btn-mini"
                        onClick={() => {
                          commitDraft((p) => ({ ...p, vectorLogoPaths: [], logoBox: undefined }));
                          setSelection(null);
                        }}
                      >
                        Remove SVG Logo
                      </button>
                    </div>
                  </>
                )}

                {!selection && (
                  <div className="empty-hint">
                    Select any field, line, box, or logo on the canvas or from the list on the left to inspect and edit it.
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === "tables" && (() => {
            const fieldIdxByKey = new Map<string, number>();
            const refRowSet = new Set<number>();
            const revRowSet = new Set<number>();
            draft.fields.forEach((f, idx) => {
              fieldIdxByKey.set(f.key, idx);
              const rm = /^ref_(\d+)_/.exec(f.key);
              if (rm) refRowSet.add(Number(rm[1]));
              const vm = /^rev_(\d+)(?:_|$)/.exec(f.key);
              if (vm) revRowSet.add(Number(vm[1]));
            });
            const refRows = Array.from(refRowSet).sort((a, b) => b - a);
            const revRows = Array.from(revRowSet).sort((a, b) => b - a);

            const renderCellInput = (key: string, placeholder: string, minWidth?: number) => {
              const idx = fieldIdxByKey.get(key);
              if (idx === undefined) return <td key={key} />;
              const f = draft.fields[idx];
              const isAct = selection?.kind === "field" && selection.index === idx;
              return (
                <td key={key} className={isAct ? "is-active-cell" : undefined}>
                  <input
                    type="text"
                    aria-label={key}
                    style={minWidth ? { minWidth } : undefined}
                    value={f.templateText}
                    placeholder={placeholder}
                    onFocus={() => setSelection({ kind: "field", index: idx })}
                    onChange={(e) => {
                      const val = e.target.value;
                      commitDraft(
                        (p) => ({
                          ...p,
                          fields: p.fields.map((it, i) =>
                            i === idx ? { ...it, templateText: val } : it
                          ),
                        }),
                        false
                      );
                    }}
                  />
                </td>
              );
            };

            return (
              <div className="tb-tables-panel">
                {refRows.length > 0 && (
                  <div>
                    <div className="tb-subhdr" style={{ marginBottom: 4 }}>
                      Drawing Reference Table (Top Row {refRows[0]} → Bottom Row {refRows[refRows.length - 1]})
                    </div>
                    <div className="tb-table-scroll">
                      <table className="tb-table-grid">
                        <thead>
                          <tr>
                            <th style={{ width: 34 }}>Row</th>
                            <th style={{ width: "30%" }}>REF. DRG No.</th>
                            <th>TITLE</th>
                          </tr>
                        </thead>
                        <tbody>
                          {refRows.map((r) => (
                            <tr key={`ref-row-${r}`}>
                              <td className="tb-row-num">{r}</td>
                              {renderCellInput(`ref_${r}_drg`, `Ref drg #${r}`, 110)}
                              {renderCellInput(`ref_${r}_title`, `Drawing title #${r}`, 200)}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {revRows.length > 0 && (
                  <div>
                    <div className="tb-subhdr" style={{ marginBottom: 4 }}>
                      Revision History &amp; Signature Columns (Top Row {revRows[0]} → Bottom Row {revRows[revRows.length - 1]})
                    </div>
                    <div className="tb-table-scroll">
                      <table className="tb-table-grid">
                        <thead>
                          <tr>
                            <th style={{ width: 34 }}>Row</th>
                            <th style={{ width: 76 }}>REV</th>
                            <th style={{ width: 88 }}>DATE</th>
                            <th style={{ minWidth: 190 }}>DESCRIPTION</th>
                            {REV_SIG_KEYS.map((sig) => (
                              <th key={sig} style={{ width: 54 }}>
                                {sig.toUpperCase()}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {revRows.map((r) => (
                            <tr key={`rev-row-${r}`}>
                              <td className="tb-row-num">{r}</td>
                              {renderCellInput(`rev_${r}`, "", 64)}
                              {renderCellInput(`rev_${r}_date`, "", 76)}
                              {renderCellInput(`rev_${r}_desc`, "", 180)}
                              {REV_SIG_KEYS.map((sig) =>
                                renderCellInput(`rev_${r}_${sig}`, "", 42)
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          {tab === "columns" && (() => {
            const rc = draft.rightColumn;
            const updateDraftRc = (nextRc: NonNullable<typeof rc>) => {
              commitDraft((p) => ({ ...p, rightColumn: nextRc }));
            };
            const updateDraftSec = (secId: string, patch: Partial<TitleBlockColumnSection>) => {
              if (!rc) return;
              updateDraftRc({
                ...rc,
                sections: rc.sections.map((s) => (s.id === secId ? { ...s, ...patch } : s)),
              });
            };
            const moveDraftSec = (idx: number, dir: -1 | 1) => {
              if (!rc) return;
              const target = idx + dir;
              if (target < 0 || target >= rc.sections.length) return;
              const next = [...rc.sections];
              const [item] = next.splice(idx, 1);
              next.splice(target, 0, item);
              updateDraftRc({ ...rc, sections: next });
            };
            return (
              <div className="tb-import-panel">
                <div className="form-grid">
                  <label className="span-2">
                    Drawing-Type Column Preset
                    <select
                      defaultValue=""
                      onChange={(e) => {
                        const pid = e.target.value as DrawingColumnSectionPresetId | "";
                        if (!pid) return;
                        const preset = DRAWING_COLUMN_SECTION_PRESETS.find((p) => p.id === pid);
                        if (!preset) return;
                        updateDraftRc({
                          enabled: preset.enabled,
                          widthMm: rc?.widthMm ?? 165,
                          bottomOffsetMm: rc?.bottomOffsetMm ?? tbH,
                          sections: preset.sections.map((s) => ({ ...s })),
                        });
                        setNotice(`Applied column preset: ${preset.label}`);
                        e.target.value = "";
                      }}
                    >
                      <option value="">Choose a drawing-type preset…</option>
                      {DRAWING_COLUMN_SECTION_PRESETS.map((p) => (
                        <option key={p.id} value={p.id}>{p.label}</option>
                      ))}
                    </select>
                  </label>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={Boolean(rc?.enabled)}
                      onChange={(e) => {
                        const base = rc ?? {
                          enabled: e.target.checked,
                          widthMm: 165,
                          bottomOffsetMm: tbH,
                          sections: DRAWING_COLUMN_SECTION_PRESETS[0].sections.map((s) => ({ ...s })),
                        };
                        updateDraftRc({ ...base, enabled: e.target.checked });
                      }}
                    />
                    Enable Right-Hand Column
                  </label>
                  <label>
                    Column Width (mm)
                    <input
                      type="number"
                      min={40}
                      max={320}
                      step={5}
                      disabled={!rc}
                      value={rc?.widthMm ?? 165}
                      onChange={(e) =>
                        rc && updateDraftRc({ ...rc, widthMm: Math.max(40, Number(e.target.value) || 165) })
                      }
                    />
                  </label>
                </div>
                <div className="tb-subhdr">Sections ({rc?.sections.length ?? 0})</div>
                {rc && rc.sections.length > 0 ? (
                  <div className="col-sec-list">
                    {rc.sections.map((sec, idx) => (
                      <div key={sec.id} className="col-sec-card">
                        <div className="col-sec-hdr">
                          <input
                            type="text"
                            value={sec.title}
                            aria-label={`Template section ${idx + 1} title`}
                            onChange={(e) => updateDraftSec(sec.id, { title: e.target.value })}
                          />
                          <button type="button" className="btn-mini" disabled={idx === 0} onClick={() => moveDraftSec(idx, -1)}>↑</button>
                          <button type="button" className="btn-mini" disabled={idx === rc.sections.length - 1} onClick={() => moveDraftSec(idx, 1)}>↓</button>
                          <button
                            type="button"
                            className="btn-mini danger"
                            onClick={() =>
                              updateDraftRc({
                                ...rc,
                                sections: rc.sections.filter((s) => s.id !== sec.id),
                              })
                            }
                          >
                            ×
                          </button>
                        </div>
                        <div className="col-sec-meta">
                          <label className="checkbox-row compact">
                            <input
                              type="checkbox"
                              checked={sec.visible !== false}
                              onChange={(e) => updateDraftSec(sec.id, { visible: e.target.checked })}
                            />
                            Visible
                          </label>
                          <label className="col-sec-wt">
                            Wt
                            <input
                              type="number"
                              min={0.3}
                              max={6}
                              step={0.1}
                              value={sec.heightWeight}
                              onChange={(e) =>
                                updateDraftSec(sec.id, {
                                  heightWeight: Math.max(0.2, Math.min(6, Number(e.target.value) || 1)),
                                })
                              }
                            />
                          </label>
                        </div>
                        <textarea
                          rows={2}
                          value={sec.bodyText ?? ""}
                          placeholder="Default section text or notes…"
                          onChange={(e) => updateDraftSec(sec.id, { bodyText: e.target.value })}
                        />
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="empty-hint">
                    No right-hand column sections configured. Pick a drawing-type preset above or add a section below.
                  </div>
                )}
                <div className="tb-inline-actions" style={{ marginTop: 8 }}>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      const base = rc ?? {
                        enabled: true,
                        widthMm: 165,
                        bottomOffsetMm: tbH,
                        sections: [],
                      };
                      updateDraftRc({
                        ...base,
                        enabled: true,
                        sections: [
                          ...base.sections,
                          {
                            id: `sec-${Date.now().toString(36)}`,
                            title: "NEW SECTION",
                            bodyText: "",
                            heightWeight: 1.0,
                            showHeader: true,
                            headerHeightMm: 9,
                            visible: true,
                          },
                        ],
                      });
                    }}
                  >
                    + Add Column Section
                  </button>
                </div>
              </div>
            );
          })()}

          {tab === "import" && (
            <div className="tb-import-panel">
              <div className="tb-import-actions">
                <button className="btn primary" onClick={() => void handleImportTemplate()}>
                  Import Title Block (DXF / SVG / .edtb.json)…
                </button>
                <button className="btn" onClick={() => imgLogoInputRef.current?.click()}>
                  Import Image Logo (PNG/JPG)…
                </button>
                <button className="btn" onClick={() => imgLogo2InputRef.current?.click()}>
                  Import Logo 2 (Vendor)…
                </button>
                <button className="btn" onClick={() => void handleImportSvgLogo()}>
                  Embed Vector SVG Logo…
                </button>
                <button className="btn" onClick={() => handleSaveToLibrary()}>
                  Save to Local Library
                </button>
                <button className="btn" onClick={() => void handleSaveToProjectFolder()}>
                  Save to Project Folder…
                </button>
                <button className="btn" onClick={() => void handleExportTemplate()}>
                  Export Shareable (.edtb.json)…
                </button>
              </div>
              <div className="tb-subhdr">Built-In CAD Title Block Standards</div>
              <div className="tb-preset-grid">
                {ALL_BUILTIN_TITLE_BLOCK_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    className={`tb-preset-card ${draft.id === preset.id ? "active" : ""}`}
                    onClick={() => {
                      commitDraft(() => cloneTb(preset));
                      if (preset.paperStandard) {
                        setPaperStandard(preset.paperStandard);
                        const d = PAPER_DIMENSIONS_MM[preset.paperStandard];
                        setSheetW(d.widthMm);
                        setSheetH(d.heightMm);
                      }
                      if (preset.projectionStandard) setProjectionStandard(preset.projectionStandard);
                      if (preset.displayUnits) setDisplayUnits(preset.displayUnits);
                      setSelection(preset.fields.length > 0 ? { kind: "field", index: 0 } : null);
                      setNotice(`Loaded preset: ${preset.name}`);
                    }}
                  >
                    <strong>{preset.name}</strong>
                    <span>
                      {preset.fields.length} fields · {preset.lines?.length ?? 0} lines
                      {preset.rightColumn?.enabled ? ` · ${preset.rightColumn.sections.length} col secs` : ""}
                    </span>
                  </button>
                ))}
              </div>

              <div className="tb-subhdr" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>Project Folder Templates ({projectTemplates.length})</span>
                <div style={{ display: "flex", gap: 4 }}>
                  {isTauriRuntime() && (
                    <button
                      type="button"
                      className="btn-mini"
                      onClick={async () => {
                        const picked = await openFolderDialog("Browse Project Folder for Templates");
                        if (!picked) return;
                        setProjectFolderPath(picked);
                        refreshProjectTemplates(picked);
                      }}
                    >
                      Choose Folder…
                    </button>
                  )}
                  {isTauriRuntime() && projectFolderPath && (
                    <button
                      type="button"
                      className="btn-mini"
                      onClick={() => refreshProjectTemplates(projectFolderPath)}
                    >
                      Refresh
                    </button>
                  )}
                </div>
              </div>
              {projectTemplates.length === 0 ? (
                <div className="empty-hint">
                  {isTauriRuntime()
                    ? projectFolderPath
                      ? `No .edtb.json templates found in "${projectFolderPath}" or its templates/ subfolder yet. Click "Save to Project Folder…" to share one with your project.`
                      : "Save your .edraw project or click \"Choose Folder…\" to load/store shared .edtb.json templates inside a project's templates/ folder."
                    : "In the desktop app, templates save directly into <project_folder>/templates/*.edtb.json. In browser preview, \"Save to Project Folder…\" downloads a portable .edtb.json file and saves to Local Library."}
                </div>
              ) : (
                <div className="tb-preset-grid">
                  {projectTemplates.map(({ entry, template: item }) => (
                    <div key={entry.path} className="tb-preset-card">
                      <button
                        className="tb-preset-load"
                        onClick={() => {
                          commitDraft(() => cloneTb(item));
                          if (item.paperStandard) {
                            setPaperStandard(item.paperStandard);
                            const d = PAPER_DIMENSIONS_MM[item.paperStandard];
                            setSheetW(item.sheetWidthMm ?? d.widthMm);
                            setSheetH(item.sheetHeightMm ?? d.heightMm);
                          }
                          if (item.projectionStandard) setProjectionStandard(item.projectionStandard);
                          if (item.displayUnits) setDisplayUnits(item.displayUnits);
                          setSelection(item.fields.length > 0 ? { kind: "field", index: 0 } : null);
                          setNotice(`Loaded project template: ${entry.fileName}`);
                        }}
                      >
                        <strong>{item.name}</strong>
                        <span>{entry.fileName} · {item.fields.length} fields</span>
                      </button>
                      <div className="tb-preset-actions">
                        <button
                          type="button"
                          className="btn-mini"
                          title="Copy into Local Library"
                          onClick={() => handleSaveToLibrary(item)}
                        >
                          + Library
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="tb-subhdr">Saved Local Library ({library.length})</div>
              {library.length === 0 ? (
                <div className="empty-hint">
                  No custom templates saved yet. Import a logo or DXF/SVG, customize your title block, and click Save to Local Library. Saved templates also appear on the Start Screen.
                </div>
              ) : (
                <div className="tb-preset-grid">
                  {library.map((item) => (
                    <div key={item.id} className="tb-preset-card">
                      <button
                        className="tb-preset-load"
                        onClick={() => {
                          commitDraft(() => cloneTb(item));
                          if (item.paperStandard) {
                            setPaperStandard(item.paperStandard);
                            const d = PAPER_DIMENSIONS_MM[item.paperStandard];
                            setSheetW(item.sheetWidthMm ?? d.widthMm);
                            setSheetH(item.sheetHeightMm ?? d.heightMm);
                          }
                          if (item.projectionStandard) setProjectionStandard(item.projectionStandard);
                          if (item.displayUnits) setDisplayUnits(item.displayUnits);
                          setSelection(item.fields.length > 0 ? { kind: "field", index: 0 } : null);
                          setNotice(`Loaded custom template: ${item.name}`);
                        }}
                      >
                        <strong>{item.name}</strong>
                        <span>
                          {item.paperStandard ?? item.sourceFormat ?? "custom"} · {item.fields.length} fields
                          {item.logoImage?.dataUrl || item.vectorLogoPaths.length > 0 ? " · Logo" : ""}
                        </span>
                      </button>
                      <div className="tb-preset-actions">
                        <button
                          type="button"
                          className="btn-mini"
                          title="Save this template to project folder"
                          onClick={() => void handleSaveToProjectFolder(item)}
                        >
                          Project
                        </button>
                        <button
                          type="button"
                          className="btn-mini"
                          title="Export shareable .edtb.json file"
                          onClick={() => void handleExportTemplateFor(item)}
                        >
                          Export
                        </button>
                        <button
                          className="btn-icon-sm"
                          title="Delete from library"
                          onClick={() => setLibrary(deleteCustomTitleBlockFromLibrary(item.id))}
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === "page" && (
            <div className="form-grid">
              <label>
                Template Name
                <input value={draft.name} onChange={(e) => setDraft((p) => ({ ...p, name: e.target.value }))} />
              </label>
              <label>
                Paper Standard
                <select
                  value={paperStandard}
                  onChange={(e) => {
                    const std = e.target.value as PaperStandard;
                    const d = PAPER_DIMENSIONS_MM[std];
                    setPaperStandard(std);
                    setSheetW(d.widthMm);
                    setSheetH(d.heightMm);
                  }}
                >
                  {PAPER_OPTIONS.map((p) => <option key={p} value={p}>{p}</option>)}
                </select>
              </label>
              <label>
                Projection Standard
                <select
                  value={projectionStandard}
                  onChange={(e) => setProjectionStandard(e.target.value as ProjectionAngleStandard)}
                >
                  <option value="third_angle">Third Angle (ANSI / AS)</option>
                  <option value="first_angle">First Angle (ISO / DIN)</option>
                </select>
              </label>
              <label>
                Display Units
                <select
                  value={displayUnits}
                  onChange={(e) => setDisplayUnits(e.target.value as DisplayUnits)}
                >
                  <option value="mm">Millimeters (mm)</option>
                  <option value="cm">Centimeters (cm)</option>
                  <option value="m">Meters (m)</option>
                  <option value="in">Inches (in)</option>
                </select>
              </label>
              <label>
                Project Name
                <input value={projectName} onChange={(e) => setProjectName(e.target.value)} />
              </label>
              <label>
                Author
                <input value={author} onChange={(e) => setAuthor(e.target.value)} />
              </label>
              <label>
                Revision
                <input value={revision} onChange={(e) => setRevision(e.target.value)} />
              </label>
              <label>
                Date (ISO)
                <input type="date" value={dateIso} onChange={(e) => setDateIso(e.target.value)} />
              </label>
              <label>
                Sheet Number
                <input value={sheetNumber} onChange={(e) => setSheetNumber(e.target.value)} />
              </label>
              <label>
                Sheet Name
                <input value={sheetName} onChange={(e) => setSheetName(e.target.value)} />
              </label>
              <label>
                Sheet Width (mm)
                <input type="number" value={sheetW} onChange={(e) => setSheetW(Number(e.target.value))} />
              </label>
              <label>
                Sheet Height (mm)
                <input type="number" value={sheetH} onChange={(e) => setSheetH(Number(e.target.value))} />
              </label>
              <label>
                Margin Left (mm)
                <input type="number" value={draft.marginLeftMm ?? 20} onChange={(e) => setDraft((p) => ({ ...p, marginLeftMm: Number(e.target.value) }))} />
              </label>
              <label>
                Margin Right (mm)
                <input type="number" value={draft.marginRightMm ?? 10} onChange={(e) => setDraft((p) => ({ ...p, marginRightMm: Number(e.target.value) }))} />
              </label>
              <label>
                Margin Top (mm)
                <input type="number" value={draft.marginTopMm ?? 10} onChange={(e) => setDraft((p) => ({ ...p, marginTopMm: Number(e.target.value) }))} />
              </label>
              <label>
                Margin Bottom (mm)
                <input type="number" value={draft.marginBottomMm ?? 10} onChange={(e) => setDraft((p) => ({ ...p, marginBottomMm: Number(e.target.value) }))} />
              </label>
              <label>
                Title Block Width (mm)
                <input type="number" value={tbW} onChange={(e) => setDraft((p) => ({ ...p, widthMm: Math.max(40, Number(e.target.value) || 180) }))} />
              </label>
              <label>
                Title Block Height (mm)
                <input type="number" value={tbH} onChange={(e) => setDraft((p) => ({ ...p, heightMm: Math.max(20, Number(e.target.value) || 52) }))} />
              </label>
              <label>
                Title Block Offset X (mm)
                <input
                  type="number"
                  step={1}
                  value={draft.offsetXMm ?? 0}
                  onChange={(e) => setDraft((p) => ({ ...p, offsetXMm: Number(e.target.value) || 0 }))}
                />
              </label>
              <label>
                Title Block Offset Y (mm)
                <input
                  type="number"
                  step={1}
                  value={draft.offsetYMm ?? 0}
                  onChange={(e) => setDraft((p) => ({ ...p, offsetYMm: Number(e.target.value) || 0 }))}
                />
              </label>
              <div style={{ display: "flex", alignItems: "end" }}>
                <button
                  type="button"
                  className="btn-mini"
                  disabled={Math.abs(draft.offsetXMm ?? 0) < 0.01 && Math.abs(draft.offsetYMm ?? 0) < 0.01}
                  onClick={() => setDraft((p) => ({ ...p, offsetXMm: 0, offsetYMm: 0 }))}
                >
                  Reset Position (0, 0)
                </button>
              </div>
              <label>
                Zone Columns
                <input type="number" min={2} max={16} value={draft.zoneColumns} onChange={(e) => setDraft((p) => ({ ...p, zoneColumns: Number(e.target.value) || 8 }))} />
              </label>
              <label>
                Zone Rows
                <input type="number" min={2} max={12} value={draft.zoneRows} onChange={(e) => setDraft((p) => ({ ...p, zoneRows: Number(e.target.value) || 6 }))} />
              </label>
              <label className="checkbox-row">
                <input type="checkbox" checked={draft.borderZoneGrid} onChange={(e) => setDraft((p) => ({ ...p, borderZoneGrid: e.target.checked }))} />
                Show zone grid border
              </label>
              <label className="checkbox-row">
                <input type="checkbox" checked={!!draft.showCenterMarks} onChange={(e) => setDraft((p) => ({ ...p, showCenterMarks: e.target.checked }))} />
                ISO 5457 centering marks
              </label>
              <label className="checkbox-row">
                <input type="checkbox" checked={!!draft.showCropMarks} onChange={(e) => setDraft((p) => ({ ...p, showCropMarks: e.target.checked }))} />
                Corner crop marks
              </label>
              <label>
                Border Lineweight (mm)
                <input type="number" step={0.1} min={0.25} max={2.0} value={draft.outerBorderLineweightMm ?? 0.7} onChange={(e) => setDraft((p) => ({ ...p, outerBorderLineweightMm: Number(e.target.value) || 0.7 }))} />
              </label>
              <label>
                Title Block Font
                <select
                  value={draft.defaultFontFamily ?? ""}
                  onChange={(e) => setDraft((p) => ({ ...p, defaultFontFamily: e.target.value || undefined }))}
                >
                  <option value="">Document Default</option>
                  {CAD_FONT_FAMILIES.map((ff) => (
                    <option key={ff.value} value={ff.value}>{ff.label}</option>
                  ))}
                </select>
              </label>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn" onClick={() => handleSaveToLibrary()}>
            Save to Local Library
          </button>
          <button type="button" className="btn" onClick={() => void handleSaveToProjectFolder()}>
            Save to Project Folder
          </button>
          <button type="button" className="btn" onClick={() => void handleExportTemplate()}>
            Export Shareable (.edtb.json)
          </button>
          <span style={{ flex: 1 }} />
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn" onClick={() => handleApply(true)}>Apply to All Sheets</button>
          <button className="btn primary" onClick={() => handleApply(false)}>Apply to Sheet</button>
        </div>
      </div>
    </div>
  );
}
