import { useCallback, useEffect, useRef, useState } from "react";
import {
  cancelProjection,
  exportVectorFile,
  importModelFile,
  isTauriRuntime,
  listenForLaunchPayloads,
  listenForProjectionProgress,
  loadEdrawCache,
  openEdrawProject,
  openEdrawProjectDialog,
  openModelDialog,
  pingEngine,
  projectViewAndReadBuffer,
  readEd2dBinary,
  readShadeBinary,
  saveEdrawProject,
  saveEdrawProjectDialog,
  saveVectorExportDialog,
  takePendingLaunchTarget,
  type BreakAxisKind,
  type ExportFormat,
  type LaunchPayload,
  type SectionProjectionKind,
} from "@/bridge/tauriBridge";
import { CadViewport } from "@/components/CadViewport";
import { DerivedViewDialog } from "@/components/DerivedViewDialog";
import {
  ExportDialog,
  PDF_QUALITY_STORAGE_KEY,
  loadSavedPdfOptions,
  loadSavedPdfQuality,
  type ExportDialogRequest,
} from "@/components/ExportDialog";
import { ModelBrowser } from "@/components/ModelBrowser";
import { PropertyInspector } from "@/components/PropertyInspector";
import { RibbonBar } from "@/components/RibbonBar";
import { SheetBar } from "@/components/SheetBar";
import { StartScreenModal, type StartNewProjectOptions } from "@/components/StartScreenModal";
import { TableEditorModal } from "@/components/TableEditorModal";
import { TextStyleSettingsModal } from "@/components/TextStyleSettingsModal";
import { TitleBlockDesignerModal } from "@/components/TitleBlockDesignerModal";
import { ViewPropertiesDialog } from "@/components/ViewPropertiesDialog";
import { ViewportHud } from "@/components/ViewportHud";
import { resolveEffectiveProjectionParams } from "@/engine/derivedViewGeometry";
import { buildExportOverlayPayload } from "@/engine/exportPayloadBuilder";
import { computeDemoSectionCutLoops, geometryStore } from "@/engine/geometryStore";
import {
  buildEdrawSavePayload,
  deriveDefaultProjectFilename,
} from "@/engine/projectSerializer";
import { recordRecentProject, shouldShowSplashOnStartup } from "@/engine/recentProjects";
import { decodeShadeBuffer } from "@/engine/shadeDecoder";
import { computeSheetLayout, computeViewFrameSizeForScale, type SheetLayoutGeometry } from "@/engine/sheetLayout";
import {
  CAD_SCALE_PRESETS,
  computeProjectedViewSpec,
  getViewPresetMatrix,
} from "@/engine/viewPresets";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import {
  PAPER_DIMENSIONS_MM,
  type CutSectionLoop,
  type DrawingView,
  type PdfExportQuality,
  type VectorExportImage,
  type ProjectionTier,
  type StandardViewOrientation,
  type XcafTreeNode,
} from "@/types/cad";
import type { ToolId } from "@/types/tools";

function waitNextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function expandHiddenNodeIds(
  nodes: readonly XcafTreeNode[],
  hiddenIds: readonly number[]
): number[] {
  if (hiddenIds.length === 0) return [];
  const hidden = new Set<number>(hiddenIds);
  const children = new Map<number, number[]>();
  for (const n of nodes) {
    if (n.parentId === null) continue;
    const list = children.get(n.parentId);
    if (list) list.push(n.nodeId);
    else children.set(n.parentId, [n.nodeId]);
  }
  const stack = Array.from(hidden);
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const kids = children.get(cur);
    if (!kids) continue;
    for (const k of kids) {
      if (!hidden.has(k)) {
        hidden.add(k);
        stack.push(k);
      }
    }
  }
  return Array.from(hidden);
}

function mapSectionKind(kind: DrawingView["kind"]): SectionProjectionKind {
  switch (kind) {
    case "section_full":
      return 1;
    case "section_half":
      return 2;
    case "section_offset":
      return 3;
    case "broken_out":
      return 4;
    default:
      return 0;
  }
}

function mapBreakAxis(axis: DrawingView["breakAxis"]): BreakAxisKind {
  if (axis === "x") return 1;
  if (axis === "y") return 2;
  return 0;
}

const SHORTCUT_TO_TOOL: Record<string, ToolId> = {
  v: "select",
  h: "pan",
  m: "measure",
  l: "sketch_line",
  p: "sketch_polyline",
  r: "sketch_rect",
  c: "sketch_circle",
  u: "sketch_arc",
  k: "sketch_hatch",
  d: "dimension_linear",
  o: "dimension_ordinate",
  a: "dimension_angular",
  g: "gdt_fcf",
  f: "surface_finish",
  w: "weld_symbol",
  b: "balloon",
  x: "section_view",
  t: "detail_view",
  j: "break_view",
};

type TitleBlockTab = "design" | "columns" | "import" | "page";

export function App() {
  const uiTheme = useViewportStore((s) => s.uiTheme);
  const leftBrowserOpen = useViewportStore((s) => s.leftBrowserOpen);
  const rightInspectorOpen = useViewportStore((s) => s.rightInspectorOpen);

  const [isBusy, setIsBusy] = useState(false);
  const [titleBlockOpen, setTitleBlockOpen] = useState(false);
  const [tbInitialTab, setTbInitialTab] = useState<TitleBlockTab>("design");
  const [derivedDialogOpen, setDerivedDialogOpen] = useState(false);
  const [viewDialog, setViewDialog] = useState<{ mode: "create_base" | "edit"; viewId?: number } | null>(null);
  const [tableEditor, setTableEditor] = useState<{ open: boolean; tableId: string | null }>({
    open: false,
    tableId: null,
  });
  const [textStylesOpen, setTextStylesOpen] = useState(false);
  const [splashOpen, setSplashOpen] = useState<boolean>(() => shouldShowSplashOnStartup());
  const [pdfQuality, setPdfQuality] = useState<PdfExportQuality>(() => loadSavedPdfQuality());
  const [exportDialog, setExportDialog] = useState<{ open: boolean; format: ExportFormat }>({
    open: false,
    format: "pdf",
  });

  const openTbDesigner = useCallback((initialTab: TitleBlockTab = "design") => {
    setTbInitialTab(initialTab);
    setTitleBlockOpen(true);
  }, []);

  const loadCompanionShade = useCallback(async (ed2dPath: string, viewId: number) => {
    try {
      const shadeBuf = await readShadeBinary(ed2dPath);
      const currentView = useDocumentStore.getState().doc.views.find((v) => v.id === viewId);
      if (currentView && currentView.ed2dPath && currentView.ed2dPath !== ed2dPath) {
        return; // Stale response from an earlier orientation/projection
      }
      if (shadeBuf && shadeBuf.byteLength >= 32) {
        const mesh = decodeShadeBuffer(shadeBuf);
        geometryStore.setViewShadedMesh(viewId, mesh);
      } else {
        geometryStore.setViewShadedMesh(viewId, null);
      }
    } catch {
      const currentView = useDocumentStore.getState().doc.views.find((v) => v.id === viewId);
      if (!currentView || !currentView.ed2dPath || currentView.ed2dPath === ed2dPath) {
        geometryStore.setViewShadedMesh(viewId, null);
      }
    }
  }, []);

  const projGenRef = useRef<Map<number, number>>(new Map());
  const inFlightProjRef = useRef<Set<number>>(new Set());

  const projectViewById = useCallback(
    async (
      viewId: number,
      overrides?: { cachePath?: string; sourcePath?: string | null; autoFitFrame?: boolean }
    ) => {
      const docState = useDocumentStore.getState();
      const doc = docState.doc;
      const view = doc.views.find((v) => v.id === viewId) ?? doc.views[0];
      const cachePath = overrides?.cachePath ?? doc.cachePath;
      if (!view || !cachePath || !isTauriRuntime()) return;

      const gen = (projGenRef.current.get(view.id) ?? 0) + 1;
      projGenRef.current.set(view.id, gen);
      inFlightProjRef.current.add(view.id);

      const vp = useViewportStore.getState();
      vp.setProjectionJob(0, {
        jobId: 0,
        stage: "project",
        percent: 5,
        message: `Projecting ${view.name} (${view.projectionTier})…`,
      });
      vp.setStatusMessage(`Projecting ${view.name} (${view.projectionTier})…`);
      await waitNextFrame();

      try {
        const eff = resolveEffectiveProjectionParams(view, doc.views);
        const hiddenIds = expandHiddenNodeIds(doc.xcafNodes, [
          ...doc.hiddenNodeIds,
          ...(view.hiddenNodeIds ?? []),
        ]);

        const detailClipRadius =
          view.kind === "detail" && view.detailRadiusMm
            ? view.detailBoundaryStyle === "rectangle"
              ? view.detailRadiusMm * Math.SQRT2
              : view.detailRadiusMm
            : undefined;

        const t0 = performance.now();
        const { meta, buffer } = await projectViewAndReadBuffer({
          cachePath,
          viewId: view.id,
          viewMatrix: view.viewMatrix,
          zCut: view.zCut,
          mode: view.projectionTier,
          sourcePath: overrides?.sourcePath ?? doc.sourceModelPath,
          hiddenNodeIds: hiddenIds,
          sectionKind: eff.sectionKind ? mapSectionKind(eff.sectionKind) : 0,
          cuttingPolyline: eff.cuttingPlanePolyline
            ? eff.cuttingPlanePolyline.flatMap((p) => [p.x, p.y])
            : undefined,
          sectionParentMatrix: eff.sectionParentMatrix,
          sectionFlip: eff.sectionFlip,
          sectionDepthMm: eff.sectionDepthMm,
          detailClip:
            view.kind === "detail" && view.detailCenterMm && detailClipRadius
              ? [view.detailCenterMm.x, view.detailCenterMm.y, detailClipRadius]
              : undefined,
          breakAxis: mapBreakAxis(eff.breakAxis),
          breakIntervals: eff.breakIntervals
            ? eff.breakIntervals.flatMap((iv) => [iv.startMm, iv.endMm])
            : undefined,
          breakGapMm: eff.breakGapMm,
        });
        const elapsedMs = performance.now() - t0;

        if (projGenRef.current.get(view.id) !== gen) {
          return; // Superseded by a newer projection request for this view
        }

        if (meta.cancelled || !buffer) {
          vp.setStatusMessage(`Projection cancelled (${view.name})`);
          return;
        }

        let cutLoops: CutSectionLoop[] | undefined;
        if (meta.cutLoopsJson) {
          try {
            const parsed = JSON.parse(meta.cutLoopsJson) as CutSectionLoop[];
            if (Array.isArray(parsed)) cutLoops = parsed;
          } catch {
            cutLoops = undefined;
          }
        }

        useDocumentStore.getState().setViewRuntimeData(view.id, {
          ed2dPath: meta.ed2dPath,
          cutLoops,
        });
        const snap = geometryStore.loadFromEd2dBuffer(buffer, view.id);
        await loadCompanionShade(meta.ed2dPath, view.id);
        const latestSnap = geometryStore.getViewSnapshot(view.id) ?? snap;
        const hasShadedTris = Boolean(latestSnap.shadedMesh && latestSnap.shadedMesh.triangleCount > 0);
        if (overrides?.autoFitFrame && (latestSnap.segmentCount > 0 || hasShadedTris)) {
          useDocumentStore.getState().resizeViewFrameToGeometry(view.id, latestSnap.bbox2d);
        }
        if (latestSnap.segmentCount === 0 && !hasShadedTris) {
          vp.setStatusMessage(
            view.kind === "detail"
              ? `${view.name}: 0 segments projected — verify detail circle overlaps model or click Re-project View`
              : `${view.name}: 0 segments projected — verify cutting plane crosses model or toggle Flip Section`
          );
        } else {
          vp.setStatusMessage(
            `${view.name} [${view.projectionTier}] -> ${latestSnap.segmentCount.toLocaleString()} segs (${(elapsedMs / 1000).toFixed(2)}s)`
          );
        }
      } catch (err) {
        if (projGenRef.current.get(view.id) === gen) {
          vp.setStatusMessage(
            `Projection failed: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      } finally {
        if (projGenRef.current.get(view.id) === gen) {
          inFlightProjRef.current.delete(view.id);
          if (inFlightProjRef.current.size === 0) {
            useViewportStore.getState().setProjectionJob(null);
          }
        }
      }
    },
    [loadCompanionShade]
  );

  const openEdrawFromPath = useCallback(
    async (projectPath: string) => {
      setIsBusy(true);
      try {
        const docJson = await openEdrawProject(projectPath);
        geometryStore.clearAllViews();
        useViewportStore.getState().clearSelection();
        useDocumentStore.getState().hydrateDocument(docJson);
        useDocumentStore.getState().setEdrawProjectPath(projectPath);
        const doc = useDocumentStore.getState().doc;
        if (doc.cachePath && isTauriRuntime()) {
          const summary = await loadEdrawCache(doc.cachePath);
          useDocumentStore.getState().setLoadedModelInfo({
            sourceModelPath: doc.sourceModelPath ?? projectPath,
            cachePath: summary.cachePath,
            sourceSha256: summary.sourceSha256,
            xcafNodes: summary.nodes.length > 0 ? summary.nodes : doc.xcafNodes,
          });
          const sheetViews = doc.views.filter(
            (v) => v.sheetId === doc.activeSheetId && !v.suppressed
          );
          const orderedIds = [
            doc.activeViewId,
            ...sheetViews.map((v) => v.id).filter((id) => id !== doc.activeViewId),
          ];
          for (const vid of orderedIds) {
            await projectViewById(vid, { cachePath: summary.cachePath });
          }
        } else {
          useViewportStore.getState().setStatusMessage(`Opened project ${projectPath}`);
        }
      } catch (err) {
        useViewportStore
          .getState()
          .setStatusMessage(
            `Open .edraw failed: ${err instanceof Error ? err.message : String(err)}`
          );
      } finally {
        setIsBusy(false);
      }
    },
    [projectViewById]
  );

  const importAndOpenModel = useCallback(
    async (filePath: string, metaJsonPath?: string | null) => {
      setIsBusy(true);
      try {
        useViewportStore.getState().setStatusMessage(`Importing ${filePath}…`);
        await waitNextFrame();
        const t0 = performance.now();
        const summary = await importModelFile(filePath, metaJsonPath);
        const importMs = summary.elapsedMs ?? performance.now() - t0;

        geometryStore.clearAllViews();
        useViewportStore.getState().clearSelection();
        const docStore = useDocumentStore.getState();
        docStore.setLoadedModelInfo({
          sourceModelPath: filePath,
          cachePath: summary.cachePath,
          sourceSha256: summary.sourceSha256,
          xcafNodes: summary.nodes,
          resetSessionForNewModel: true,
        });
        const activeViewId = useDocumentStore.getState().doc.activeViewId;
        useViewportStore
          .getState()
          .setStatusMessage(
            `Imported ${summary.instanceCount.toLocaleString()} inst / ${summary.protoCount.toLocaleString()} protos in ${(importMs / 1000).toFixed(2)}s`
          );
        await projectViewById(activeViewId, {
          cachePath: summary.cachePath,
          sourcePath: filePath,
        });
        const nextDoc = useDocumentStore.getState().doc;
        const activeSheet = nextDoc.sheets.find((s) => s.id === nextDoc.activeSheetId) ?? nextDoc.sheets[0];
        const view = nextDoc.views.find((v) => v.id === activeViewId);
        const snap = geometryStore.getViewSnapshot(activeViewId) ?? geometryStore.getSnapshot();
        if (activeSheet && view && snap.segmentCount > 0) {
          useViewportStore.getState().setWorkspaceMode("sheet", activeSheet.id);
          const layout = computeSheetLayout(activeSheet, nextDoc, view);
          const bw = Math.max(1e-3, snap.bbox2d[2] - snap.bbox2d[0]);
          const bh = Math.max(1e-3, snap.bbox2d[3] - snap.bbox2d[1]);
          const targetScale = Math.min(
            (layout.viewportRect.width * 0.7) / bw,
            (layout.viewportRect.height * 0.7) / bh
          );
          const sortedPresets = [...CAD_SCALE_PRESETS].sort((a, b) => a.value - b.value);
          let chosenScale = sortedPresets[0].value;
          for (const p of sortedPresets) {
            if (p.value <= targetScale) chosenScale = p.value;
          }
          const frameSz = computeViewFrameSizeForScale(snap.bbox2d, chosenScale, 28);
          const mL = activeSheet.titleBlock.marginLeftMm ?? 20;
          const mR = activeSheet.titleBlock.marginRightMm ?? 10;
          const mT = activeSheet.titleBlock.marginTopMm ?? 10;
          const mB = activeSheet.titleBlock.marginBottomMm ?? 10;
          const maxW = Math.max(20, activeSheet.widthMm - mL - mR - 8);
          const maxH = Math.max(20, activeSheet.heightMm - mT - mB - 12);
          const clampedW = Math.min(frameSz.width, maxW);
          const clampedH = Math.min(frameSz.height, maxH);
          const cx = layout.viewportRect.x + layout.viewportRect.width * 0.5;
          const cy = layout.viewportRect.y + layout.viewportRect.height * 0.5;
          const minX = mL + 4;
          const minY = mB + 4;
          const viewportRectMm = {
            x: Number(Math.max(minX, Math.min(minX + maxW - clampedW, cx - clampedW * 0.5)).toFixed(2)),
            y: Number(Math.max(minY, Math.min(minY + maxH - clampedH, cy - clampedH * 0.5)).toFixed(2)),
            width: Number(clampedW.toFixed(2)),
            height: Number(clampedH.toFixed(2)),
          };
          useDocumentStore.getState().updateView(activeViewId, {
            displayStyle: "wireframe_no_hidden_bw",
            scale: chosenScale,
            viewportRectMm,
          });
          setViewDialog({ mode: "edit", viewId: activeViewId });
        }
      } catch (err) {
        useViewportStore
          .getState()
          .setStatusMessage(
            `Open error: ${err instanceof Error ? err.message : String(err)}`
          );
      } finally {
        setIsBusy(false);
      }
    },
    [projectViewById]
  );

  const handleLaunchPayload = useCallback(
    async (payload: LaunchPayload) => {
      if (!payload.filePath) return;
      if (payload.filePath.toLowerCase().endsWith(".edraw")) {
        await openEdrawFromPath(payload.filePath);
      } else {
        await importAndOpenModel(payload.filePath, payload.metaJsonPath);
      }
    },
    [importAndOpenModel, openEdrawFromPath]
  );

  const handleSaveEdraw = useCallback(async () => {
    const doc = useDocumentStore.getState().doc;
    if (!isTauriRuntime()) {
      const payload = buildEdrawSavePayload(doc);
      useViewportStore
        .getState()
        .setStatusMessage(`Browser preview: serialized .edraw (${payload.length.toLocaleString()} bytes)`);
      return;
    }
    const target =
      doc.edrawProjectPath ??
      (await saveEdrawProjectDialog(deriveDefaultProjectFilename(doc.projectName, "edraw")));
    if (!target) return;
    setIsBusy(true);
    try {
      const payload = buildEdrawSavePayload(useDocumentStore.getState().doc);
      await saveEdrawProject(target, payload);
      useDocumentStore.getState().setEdrawProjectPath(target);
      const savedDoc = useDocumentStore.getState().doc;
      const savedSheet =
        savedDoc.sheets.find((s) => s.id === savedDoc.activeSheetId) ?? savedDoc.sheets[0];
      recordRecentProject({
        path: target,
        name: savedDoc.projectName,
        paperStandard: savedSheet?.paperStandard,
      });
      useViewportStore.getState().setStatusMessage(`Saved project: ${target}`);
    } catch (err) {
      useViewportStore
        .getState()
        .setStatusMessage(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsBusy(false);
    }
  }, []);

  const rasterizeLogoImagesForPdf = useCallback(
    async (layout: SheetLayoutGeometry): Promise<VectorExportImage[]> => {
      const logos = [layout.titleBlockLogoImage, layout.titleBlockLogoImage2].filter(
        (x): x is NonNullable<typeof x> => Boolean(x?.dataUrl)
      );
      if (logos.length === 0 || typeof document === "undefined") return [];
      const toBase64 = (bytes: Uint8Array): string => {
        let bin = "";
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
          bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
        }
        return btoa(bin);
      };
      const out: VectorExportImage[] = [];
      for (const logo of logos) {
        try {
          if (/^data:image\/jpe?g;base64,/i.test(logo.dataUrl)) {
            const b64 = logo.dataUrl.slice(logo.dataUrl.indexOf(",") + 1);
            const img = await new Promise<HTMLImageElement>((resolve, reject) => {
              const el = new Image();
              el.onload = () => resolve(el);
              el.onerror = reject;
              el.src = logo.dataUrl;
            });
            const pw = Math.max(1, img.naturalWidth || 1);
            const ph = Math.max(1, img.naturalHeight || 1);
            let x = logo.box.x;
            let y = logo.box.y;
            let w = logo.box.width;
            let h = logo.box.height;
            if (logo.preserveAspect) {
              const sc = Math.min(w / pw, h / ph);
              const nw = pw * sc;
              const nh = ph * sc;
              x += (w - nw) * 0.5;
              y += (h - nh) * 0.5;
              w = nw;
              h = nh;
            }
            out.push({ x, y, width: w, height: h, format: "jpeg", pixelWidth: pw, pixelHeight: ph, dataBase64: b64 });
            continue;
          }
          const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const el = new Image();
            el.crossOrigin = "anonymous";
            el.onload = () => resolve(el);
            el.onerror = reject;
            el.src = logo.dataUrl;
          });
          const natW = Math.max(1, img.naturalWidth || 256);
          const natH = Math.max(1, img.naturalHeight || 256);
          const maxDim = 512;
          const down = Math.min(1, maxDim / Math.max(natW, natH));
          const pw = Math.max(1, Math.round(natW * down));
          const ph = Math.max(1, Math.round(natH * down));
          const canvas = document.createElement("canvas");
          canvas.width = pw;
          canvas.height = ph;
          const ctx = canvas.getContext("2d");
          if (!ctx) continue;
          ctx.clearRect(0, 0, pw, ph);
          ctx.drawImage(img, 0, 0, pw, ph);
          const rgba = ctx.getImageData(0, 0, pw, ph).data;
          const rgb = new Uint8Array(pw * ph * 3);
          const alpha = new Uint8Array(pw * ph);
          let hasAlpha = false;
          const op = logo.opacity ?? 1;
          for (let i = 0, p = 0, r = 0; i < rgba.length; i += 4, p += 1, r += 3) {
            rgb[r] = rgba[i];
            rgb[r + 1] = rgba[i + 1];
            rgb[r + 2] = rgba[i + 2];
            const a = Math.round(rgba[i + 3] * op);
            alpha[p] = a;
            if (a < 250) hasAlpha = true;
          }
          let x = logo.box.x;
          let y = logo.box.y;
          let w = logo.box.width;
          let h = logo.box.height;
          if (logo.preserveAspect) {
            const sc = Math.min(w / natW, h / natH);
            const nw = natW * sc;
            const nh = natH * sc;
            x += (w - nw) * 0.5;
            y += (h - nh) * 0.5;
            w = nw;
            h = nh;
          }
          out.push({
            x,
            y,
            width: w,
            height: h,
            format: "rgb_flate",
            pixelWidth: pw,
            pixelHeight: ph,
            dataBase64: toBase64(rgb),
            ...(hasAlpha ? { alphaBase64: toBase64(alpha) } : {}),
          });
        } catch {
          // Skip unloadable logo image without failing PDF export
        }
      }
      return out;
    },
    []
  );

  const handleExportVector = useCallback(
    async (format: ExportFormat, req?: ExportDialogRequest) => {
      const doc = useDocumentStore.getState().doc;
      const mode = useViewportStore.getState().workspaceMode;
      const activeSheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
      const sheetViews =
        mode === "sheet" && activeSheet
          ? doc.views.filter((v) => v.sheetId === activeSheet.id && !v.suppressed)
          : [];
      const activeView =
        mode === "sheet" && activeSheet
          ? sheetViews.find((v) => v.id === doc.activeViewId) ?? sheetViews[0]
          : doc.views.find((v) => v.id === doc.activeViewId) ?? doc.views[0];
      const snap =
        (activeView ? geometryStore.getViewSnapshot(activeView.id) : undefined) ??
        geometryStore.getSnapshot();
      const allSnaps = geometryStore.getAllViewSnapshots();
      const viewBboxes = new Map<number, [number, number, number, number]>();
      for (const [vid, vs] of allSnaps.entries()) {
        if (vs.segmentCount > 0 || (vs.shadedMesh?.triangleCount ?? 0) > 0) {
          viewBboxes.set(vid, vs.bbox2d);
        }
      }
      const savedPdf = loadSavedPdfOptions();
      const pdfOptions =
        format === "pdf"
          ? (req?.pdfOptions ?? savedPdf)
          : undefined;
      const dxfOptions =
        format === "dxf" || format === "dwg"
          ? (req?.dxfOptions ??
              (format === "dwg" ? { version: "R2010", profile: "autocad" } : undefined))
          : undefined;
      let images: VectorExportImage[] | undefined;
      if (format === "pdf" && mode === "sheet" && activeSheet) {
        const layout = computeSheetLayout(activeSheet, doc, activeView);
        const rasterized = await rasterizeLogoImagesForPdf(layout);
        if (rasterized.length > 0) images = rasterized;
      }
      const overlay = buildExportOverlayPayload(doc, {
        mode,
        activeSheetId: doc.activeSheetId,
        activeViewId: activeView?.id,
        modelBbox2d: snap.bbox2d,
        viewBboxes,
        pdfOptions,
        dxfOptions,
        images,
      });

      const details =
        format === "pdf" && pdfOptions
          ? `${pdfOptions.quality}${pdfOptions.compress ? ", FlateDecode" : ", raw"}${pdfOptions.includeShading ? "" : ", no shading"}`
          : (format === "dxf" || format === "dwg") && dxfOptions
          ? `${format === "dwg" ? (req?.dwgVersion ?? "ACAD2018") : dxfOptions.version}, ${dxfOptions.profile}`
          : mode;

      if (!isTauriRuntime()) {
        const entityCount =
          overlay.lines.length +
          overlay.polylines.length +
          overlay.circles.length +
          overlay.arcs.length +
          overlay.polygons.length +
          overlay.texts.length;
        useViewportStore
          .getState()
          .setStatusMessage(
            `${format.toUpperCase()} export (${details}, ${entityCount} overlay entities) requires desktop sidecar to write file`
          );
        return;
      }

      const defaultName = deriveDefaultProjectFilename(doc.projectName, format);
      const outPath = await saveVectorExportDialog(format, defaultName);
      if (!outPath) return;

      setIsBusy(true);
      try {
        const info = await exportVectorFile(
          activeView?.ed2dPath ?? "",
          format,
          outPath,
          JSON.stringify(overlay),
          format === "dwg"
            ? { dwgVersion: req?.dwgVersion, converterPath: req?.converterPath }
            : undefined,
          activeView?.id
        );
        const bytes = info?.bytesWritten ?? 0;
        const sizeText =
          bytes >= 1024 * 1024
            ? `${(bytes / (1024 * 1024)).toFixed(2)} MB`
            : bytes > 0
            ? `${Math.max(1, Math.round(bytes / 1024))} KB`
            : "";
        const actualPath = info?.outputPath || outPath;
        const summary = [details, sizeText].filter(Boolean).join(" · ");
        useViewportStore
          .getState()
          .setStatusMessage(`Exported ${format.toUpperCase()} (${summary}): ${actualPath}`);
        setExportDialog((prev) => ({ ...prev, open: false }));
      } catch (err) {
        useViewportStore
          .getState()
          .setStatusMessage(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setIsBusy(false);
      }
    },
    [rasterizeLogoImagesForPdf]
  );

  const handleOpenModel = useCallback(async () => {
    if (isBusy) return;
    if (!isTauriRuntime()) {
      const doc = useDocumentStore.getState().doc;
      const activeView = doc.views.find((v) => v.id === doc.activeViewId) ?? doc.views[0];
      if (activeView) {
        geometryStore.loadDemoProjectionForOrientation(
          activeView.id,
          activeView.orientation ?? "top",
          activeView.viewMatrix
        );
      }
      useViewportStore
        .getState()
        .setStatusMessage("Loaded built-in 48m × 24m × 9m 3D Facility Demo (WebGL2 preview)");
      return;
    }
    const selected = await openModelDialog();
    if (!selected) return;
    if (selected.toLowerCase().endsWith(".edraw")) {
      await openEdrawFromPath(selected);
    } else {
      await importAndOpenModel(selected);
    }
  }, [importAndOpenModel, isBusy, openEdrawFromPath]);

  const handleOpenEdrawDialog = useCallback(async () => {
    if (isBusy || !isTauriRuntime()) {
      useViewportStore
        .getState()
        .setStatusMessage("Open .edraw requires the desktop app runtime");
      return;
    }
    const selected = await openEdrawProjectDialog();
    if (!selected) return;
    await openEdrawFromPath(selected);
  }, [isBusy, openEdrawFromPath]);

  const handleChangeOrientation = useCallback(
    async (orientation: StandardViewOrientation, targetViewId?: number) => {
      const docStore = useDocumentStore.getState();
      const viewId = targetViewId ?? docStore.doc.activeViewId;
      const matrix = getViewPresetMatrix(orientation);
      docStore.setViewOrientation(viewId, orientation, matrix);
      if (isTauriRuntime() && docStore.doc.cachePath) {
        setIsBusy(true);
        try {
          await projectViewById(viewId);
        } finally {
          setIsBusy(false);
        }
      } else {
        geometryStore.loadDemoProjectionForOrientation(viewId, orientation, matrix);
      }
    },
    [projectViewById]
  );

  const handleChangeTier = useCallback(
    async (tier: ProjectionTier, targetViewId?: number) => {
      const docStore = useDocumentStore.getState();
      const viewId = targetViewId ?? docStore.doc.activeViewId;
      docStore.setViewProjectionTier(viewId, tier);
      if (isTauriRuntime() && docStore.doc.cachePath) {
        setIsBusy(true);
        try {
          await projectViewById(viewId);
        } finally {
          setIsBusy(false);
        }
      }
    },
    [projectViewById]
  );

  const handleApplyZCut = useCallback(
    async (enabled: boolean, zMinMm: number, zMaxMm: number) => {
      const docStore = useDocumentStore.getState();
      const viewId = docStore.doc.activeViewId;
      docStore.updateZCutPlane(viewId, { enabled, zMinMm, zMaxMm });
      if (isTauriRuntime() && docStore.doc.cachePath) {
        setIsBusy(true);
        try {
          await projectViewById(viewId);
        } finally {
          setIsBusy(false);
        }
      }
    },
    [projectViewById]
  );

  const handleCancelProjection = useCallback(async () => {
    const jobId = useViewportStore.getState().activeProjectionJobId ?? 0;
    await cancelProjection(jobId);
  }, []);

  const handleSelectView = useCallback(
    async (viewId: number) => {
      const docStore = useDocumentStore.getState();
      docStore.setActiveView(viewId);
      useViewportStore.getState().setSelection({ kind: "view", id: viewId });
      if (!isTauriRuntime()) return;
      const view = docStore.doc.views.find((v) => v.id === viewId);
      if (view?.ed2dPath) {
        try {
          const buf = await readEd2dBinary(view.ed2dPath);
          const snap = geometryStore.loadFromEd2dBuffer(buf, viewId);
          await loadCompanionShade(view.ed2dPath, viewId);
          useViewportStore
            .getState()
            .setStatusMessage(
              `${view.name} [${view.projectionTier}] -> ${snap.segmentCount.toLocaleString()} segs (cached)`
            );
          return;
        } catch {
          // Fall through to re-project if cached ED2D is missing or unreadable
        }
      }
      if (inFlightProjRef.current.has(viewId)) {
        return;
      }
      if (docStore.doc.cachePath) {
        setIsBusy(true);
        try {
          await projectViewById(viewId);
        } finally {
          setIsBusy(false);
        }
      }
    },
    [loadCompanionShade, projectViewById]
  );

  const handleCreateDerivedView = useCallback(
    (view: Omit<DrawingView, "id">) => {
      const id = useDocumentStore.getState().addView(view);
      if (isTauriRuntime() && useDocumentStore.getState().doc.cachePath) {
        void projectViewById(id, { autoFitFrame: true });
      } else {
        const doc = useDocumentStore.getState().doc;
        const created = doc.views.find((v) => v.id === id);
        if (created) {
          const parent =
            created.parentViewId !== undefined
              ? doc.views.find((v) => v.id === created.parentViewId)
              : undefined;
          const snap = geometryStore.loadDemoProjectionForView(created, parent, doc.views);
          if (created.kind.startsWith("section")) {
            const cutLoops = computeDemoSectionCutLoops(created, parent);
            useDocumentStore.getState().setViewRuntimeData(id, { cutLoops });
          }
          if (snap.segmentCount > 0) {
            useDocumentStore.getState().resizeViewFrameToGeometry(id, snap.bbox2d);
          }
        }
        useViewportStore.getState().setStatusMessage(`Created view: ${view.name}`);
      }
    },
    [projectViewById]
  );

  const handleReprojectView = useCallback(
    async (viewId: number) => {
      const doc = useDocumentStore.getState().doc;
      const v = doc.views.find((vw) => vw.id === viewId);
      if (!v) return;
      if (isTauriRuntime() && doc.cachePath) {
        setIsBusy(true);
        try {
          await projectViewById(viewId, { autoFitFrame: true });
        } finally {
          setIsBusy(false);
        }
      } else {
        const parent =
          v.parentViewId !== undefined
            ? doc.views.find((pv) => pv.id === v.parentViewId)
            : undefined;
        const snap = geometryStore.loadDemoProjectionForView(v, parent, doc.views);
        if (v.kind.startsWith("section")) {
          const cutLoops = computeDemoSectionCutLoops(v, parent);
          useDocumentStore.getState().setViewRuntimeData(viewId, { cutLoops });
        }
        if (snap.segmentCount > 0) {
          useDocumentStore.getState().resizeViewFrameToGeometry(viewId, snap.bbox2d);
        }
      }
    },
    [projectViewById]
  );

  const handleCreateThreeViewLayout = useCallback(async () => {
    const docStore = useDocumentStore.getState();
    const doc = docStore.doc;
    const sheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
    if (!sheet) return;
    const standard = doc.projectionStandard ?? "third_angle";

    const mL = sheet.titleBlock.marginLeftMm ?? 20;
    const mR = sheet.titleBlock.marginRightMm ?? 10;
    const mT = sheet.titleBlock.marginTopMm ?? 10;
    const mB = sheet.titleBlock.marginBottomMm ?? 10;
    const tbH = sheet.titleBlock.heightMm ?? 52;
    const areaX = mL + 10;
    const areaY = mB + tbH + 24;
    const areaW = Math.max(120, sheet.widthMm - mL - mR - 20);
    const areaH = Math.max(100, sheet.heightMm - mT - mB - tbH - 34);

    const gap = 14;
    const colW = (areaW - gap) * 0.56;
    const sideW = areaW - gap - colW;
    const rowH = (areaH - gap) * 0.52;
    const botH = areaH - gap - rowH;

    // Initial scale before inspecting actual projected model bboxes
    const initialScale = sheet.widthMm >= 700 ? 1 / 200 : sheet.widthMm >= 400 ? 1 / 250 : 1 / 500;
    const frontMatrix = getViewPresetMatrix("front");
    const zCutBase = {
      enabled: false,
      zMinMm: 1000,
      zMaxMm: 2500,
      cutFillHatchPattern: "ANSI31" as const,
      cutFillRgba: 0xffb8a394,
    };

    const isThird = standard === "third_angle";
    const frontRectInit = isThird
      ? { x: areaX, y: areaY, width: colW, height: botH }
      : { x: areaX + sideW + gap, y: areaY + botH + gap, width: colW, height: rowH };
    const topRectInit = isThird
      ? { x: areaX, y: areaY + botH + gap, width: colW, height: rowH }
      : { x: areaX + sideW + gap, y: areaY, width: colW, height: botH };
    const sideRectInit = isThird
      ? { x: areaX + colW + gap, y: areaY, width: sideW, height: botH }
      : { x: areaX, y: areaY + botH + gap, width: sideW, height: rowH };
    const isoRectInit = isThird
      ? { x: areaX + colW + gap, y: areaY + botH + gap, width: sideW, height: rowH }
      : { x: areaX, y: areaY, width: sideW, height: botH };

    const frontId = docStore.addView({
      sheetId: sheet.id,
      name: "Front (Base)",
      kind: "orthographic",
      orientation: "front",
      projectionTier: "FastPreview",
      displayStyle: "wireframe_no_hidden_bw",
      alignmentLocked: false,
      showLabel: true,
      showBorder: false,
      scale: initialScale,
      originMm: { x: 0, y: 0 },
      viewportRectMm: frontRectInit,
      viewMatrix: frontMatrix,
      zCut: zCutBase,
    });

    const topDir = isThird ? "above" : "below";
    const sideDir = isThird ? "right" : "left";
    const topSpec = computeProjectedViewSpec(frontMatrix, topDir, standard);
    const sideSpec = computeProjectedViewSpec(frontMatrix, sideDir, standard);
    const isoSpec = computeProjectedViewSpec(frontMatrix, "iso_ne", standard);

    const topId = docStore.addView({
      sheetId: sheet.id,
      parentViewId: frontId,
      name: isThird ? "Top (Projected)" : "Top (1st Angle)",
      kind: "orthographic",
      orientation: topSpec.orientation,
      projectionTier: "FastPreview",
      displayStyle: "wireframe_no_hidden_bw",
      projectionDirection: topDir,
      alignmentLocked: true,
      showLabel: true,
      showBorder: false,
      scale: initialScale,
      originMm: { x: 0, y: 0 },
      viewportRectMm: topRectInit,
      viewMatrix: topSpec.matrix,
      zCut: zCutBase,
    });

    const sideId = docStore.addView({
      sheetId: sheet.id,
      parentViewId: frontId,
      name: isThird ? "Right (Projected)" : "Left (1st Angle)",
      kind: "orthographic",
      orientation: sideSpec.orientation,
      projectionTier: "FastPreview",
      displayStyle: "wireframe_bw",
      projectionDirection: sideDir,
      alignmentLocked: true,
      showLabel: true,
      showBorder: false,
      scale: initialScale,
      originMm: { x: 0, y: 0 },
      viewportRectMm: sideRectInit,
      viewMatrix: sideSpec.matrix,
      zCut: zCutBase,
    });

    const isoId = docStore.addView({
      sheetId: sheet.id,
      parentViewId: frontId,
      name: "Isometric (Shaded)",
      kind: "isometric",
      orientation: isoSpec.orientation,
      projectionTier: "FastPreview",
      displayStyle: "shaded_color",
      projectionDirection: "iso_ne",
      alignmentLocked: false,
      showLabel: true,
      showBorder: false,
      scale: initialScale,
      originMm: { x: 0, y: 0 },
      viewportRectMm: isoRectInit,
      viewMatrix: isoSpec.matrix,
      zCut: zCutBase,
    });

    // Replace initial lone unplaced view on same sheet so layout stays clean
    const created = new Set([frontId, topId, sideId, isoId]);
    for (const v of useDocumentStore.getState().doc.views) {
      if (v.sheetId === sheet.id && !created.has(v.id) && v.id === 1 && !v.viewportRectMm) {
        docStore.deleteView(v.id);
      }
    }

    docStore.setActiveView(frontId);
    useViewportStore.getState().setWorkspaceMode("sheet", sheet.id);
    const canvas = document.querySelector<HTMLCanvasElement>(".cad-canvas");
    if (canvas) {
      useViewportStore.getState().fitBounds([0, 0, sheet.widthMm, sheet.heightMm], canvas.clientWidth, canvas.clientHeight);
    }

    const targets = [
      { id: frontId },
      { id: topId },
      { id: sideId },
      { id: isoId },
    ];
    if (isTauriRuntime() && useDocumentStore.getState().doc.cachePath) {
      setIsBusy(true);
      try {
        for (const t of targets) {
          await projectViewById(t.id);
        }
      } finally {
        setIsBusy(false);
      }
    } else {
      const latestDoc = useDocumentStore.getState().doc;
      for (const t of targets) {
        const vw = latestDoc.views.find((v) => v.id === t.id);
        if (vw) geometryStore.loadDemoProjectionForView(vw);
      }
    }

    // Fit scale and exact aligned centers from projected bboxes
    const fBb = geometryStore.getViewSnapshot(frontId)?.bbox2d;
    const tBb = geometryStore.getViewSnapshot(topId)?.bbox2d;
    const sBb = geometryStore.getViewSnapshot(sideId)?.bbox2d;
    const iBb = geometryStore.getViewSnapshot(isoId)?.bbox2d;
    const span = (bb: readonly [number, number, number, number] | undefined) =>
      bb && bb[2] > bb[0] && bb[3] > bb[1]
        ? { w: bb[2] - bb[0], h: bb[3] - bb[1] }
        : { w: 48000, h: 24000 };
    const fSp = span(fBb);
    const tSp = span(tBb);
    const sSp = span(sBb);
    const iSp = span(iBb);

    const reqW = Math.max(fSp.w, tSp.w) + Math.max(sSp.w, iSp.w);
    const reqH = Math.max(fSp.h, sSp.h) + Math.max(tSp.h, iSp.h);
    const padW = 16 * 2;
    const padH = 24 * 2;
    const rawFit = Math.min(
      (areaW - gap - padW) / Math.max(1e-3, reqW * 1.12),
      (areaH - gap - padH) / Math.max(1e-3, reqH * 1.12)
    );
    const sortedPresets = [...CAD_SCALE_PRESETS].sort((a, b) => b.value - a.value);
    const chosenScale =
      sortedPresets.find((p) => p.value <= rawFit)?.value ?? Math.max(0.0001, rawFit);

    const fallbackBb = (sp: { w: number; h: number }): [number, number, number, number] => [0, 0, sp.w, sp.h];
    const fSz = computeViewFrameSizeForScale(fBb ?? fallbackBb(fSp), chosenScale, 28);
    const tSz = computeViewFrameSizeForScale(tBb ?? fallbackBb(tSp), chosenScale, 28);
    const sSz = computeViewFrameSizeForScale(sBb ?? fallbackBb(sSp), chosenScale, 28);
    const iSz = computeViewFrameSizeForScale(iBb ?? fallbackBb(iSp), chosenScale, 28);

    const mainColW = Math.max(fSz.width, tSz.width);
    const secColW = Math.max(sSz.width, iSz.width);
    const mainRowH = Math.max(fSz.height, sSz.height);
    const secRowH = Math.max(tSz.height, iSz.height);
    const totalW = mainColW + gap + secColW;
    const totalH = mainRowH + gap + secRowH;
    const originX = areaX + (areaW - totalW) * 0.5;
    const originY = areaY + (areaH - totalH) * 0.5;

    const mainColCx = isThird
      ? originX + mainColW * 0.5
      : originX + secColW + gap + mainColW * 0.5;
    const secColCx = isThird
      ? originX + mainColW + gap + secColW * 0.5
      : originX + secColW * 0.5;
    const mainRowCy = isThird
      ? originY + mainRowH * 0.5
      : originY + secRowH + gap + mainRowH * 0.5;
    const secRowCy = isThird
      ? originY + mainRowH + gap + secRowH * 0.5
      : originY + secRowH * 0.5;

    const centered = (cx: number, cy: number, sz: { width: number; height: number }) => ({
      x: Number((cx - sz.width * 0.5).toFixed(2)),
      y: Number((cy - sz.height * 0.5).toFixed(2)),
      width: sz.width,
      height: sz.height,
    });

    const updater = useDocumentStore.getState();
    updater.updateView(frontId, {
      scale: chosenScale,
      viewportRectMm: centered(mainColCx, mainRowCy, fSz),
    });
    updater.updateView(topId, {
      scale: chosenScale,
      viewportRectMm: centered(mainColCx, secRowCy, tSz),
    });
    updater.updateView(sideId, {
      scale: chosenScale,
      viewportRectMm: centered(secColCx, mainRowCy, sSz),
    });
    updater.updateView(isoId, {
      scale: chosenScale,
      viewportRectMm: centered(secColCx, secRowCy, iSz),
    });

    useViewportStore
      .getState()
      .setStatusMessage(
        `Generated 3-View + Shaded Iso (${isThird ? "3rd Angle" : "1st Angle"}) — drag views freely or unlock alignment`
      );
  }, [projectViewById]);

  useEffect(() => {
    let unlistenLaunch: (() => void) | undefined;
    let unlistenProgress: (() => void) | undefined;

    // Launch into outlined Sheet workspace while keeping viewportStore initial state "model" for unit tests
    useViewportStore
      .getState()
      .setWorkspaceMode("sheet", useDocumentStore.getState().doc.activeSheetId);

    void pingEngine().then((pong) => {
      useViewportStore
        .getState()
        .setStatusMessage(
          `Engine ${pong.engineVersion} (${pong.occtVersion}, ${pong.threadCount} threads)`
        );
    });

    void takePendingLaunchTarget().then((pending) => {
      if (pending?.filePath) {
        void handleLaunchPayload(pending);
      }
    });

    void listenForLaunchPayloads((payload) => {
      void handleLaunchPayload(payload);
    }).then((fn) => {
      unlistenLaunch = fn;
    });

    void listenForProjectionProgress((ev) => {
      useViewportStore.getState().setProjectionProgress(ev);
    }).then((fn) => {
      unlistenProgress = fn;
    });

    return () => {
      unlistenLaunch?.();
      unlistenProgress?.();
    };
  }, [handleLaunchPayload]);

  useEffect(() => {
    const deleteCurrentSelection = () => {
      const vp = useViewportStore.getState();
      const sel = vp.selection;
      if (!sel) return;
      const ds = useDocumentStore.getState();
      switch (sel.kind) {
        case "dimension":
          ds.deleteDimension(String(sel.id));
          break;
        case "sketch":
          ds.deleteSketchEntity(String(sel.id));
          break;
        case "hatch":
          ds.deleteHatchRegion(String(sel.id));
          break;
        case "balloon":
          ds.deleteBalloon(String(sel.id));
          break;
        case "bom":
          ds.deleteBomTable(String(sel.id));
          break;
        case "custom_table":
          ds.deleteCustomTable(String(sel.id));
          break;
        case "scale_bar":
          ds.deleteScaleBar(String(sel.id));
          break;
        case "compass":
          ds.deleteCompass(String(sel.id));
          break;
        case "gdt":
          ds.deleteGdtFrame(String(sel.id));
          break;
        case "datum":
          ds.deleteDatumTag(String(sel.id));
          break;
        case "surface_finish":
          ds.deleteSurfaceFinish(String(sel.id));
          break;
        case "weld":
          ds.deleteWeldSymbol(String(sel.id));
          break;
        case "revision_table":
          ds.deleteRevisionTable(String(sel.id));
          break;
        case "hole_table":
          ds.deleteHoleTable(String(sel.id));
          break;
        case "general_table":
          ds.deleteGeneralTable(String(sel.id));
          break;
        case "projection_symbol":
          ds.deleteProjectionSymbol(String(sel.id));
          break;
        case "text_note":
          ds.deleteTextNote(String(sel.id));
          break;
        case "leader_note":
          ds.deleteLeaderNote(String(sel.id));
          break;
        case "revision_cloud":
          ds.deleteRevisionCloud(String(sel.id));
          break;
        case "center_mark":
          ds.deleteCenterMark(String(sel.id));
          break;
        case "centerline":
          ds.deleteCenterline(String(sel.id));
          break;
        case "view":
          if (ds.doc.views.length > 1) ds.deleteView(Number(sel.id));
          else return;
          break;
        default:
          return;
      }
      vp.setSelection(null);
    };

    const onGlobalKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.key === "Escape") {
        const anyModalOpen =
          splashOpen ||
          titleBlockOpen ||
          Boolean(viewDialog) ||
          tableEditor.open ||
          textStylesOpen ||
          derivedDialogOpen ||
          exportDialog.open;
        if (!e.defaultPrevented && !anyModalOpen) {
          if (target && (target.tagName === "INPUT" || target.tagName === "SELECT")) {
            target.blur();
          }
          if (target?.tagName !== "TEXTAREA" && !target?.isContentEditable) {
            const vp = useViewportStore.getState();
            if (vp.titleBlockEditMode) {
              if (vp.editingTitleBlockFieldIndex !== null) {
                vp.setEditingTitleBlockFieldIndex(null);
              } else {
                vp.exitTitleBlockEditMode();
              }
              return;
            }
            vp.setActiveTool("select");
            vp.clearSelection();
          }
        }
        return;
      }

      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === "F8") {
        e.preventDefault();
        useViewportStore.getState().toggleOrtho();
        return;
      }
      if (e.key === "F9") {
        e.preventDefault();
        useViewportStore.getState().toggleGridSnap();
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        deleteCurrentSelection();
        return;
      }

      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSaveEdraw();
        return;
      }
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) useDocumentStore.getState().redo();
        else useDocumentStore.getState().undo();
        return;
      }
      if (mod && e.key.toLowerCase() === "y") {
        e.preventDefault();
        useDocumentStore.getState().redo();
        return;
      }
      if (mod || e.altKey) return;

      const lower = e.key.toLowerCase();
      if (e.shiftKey) {
        if (lower === "d") useViewportStore.getState().setActiveTool("dimension_baseline");
        else if (lower === "r") useViewportStore.getState().setActiveTool("dimension_radial");
        else if (lower === "o") useViewportStore.getState().setActiveTool("dimension_diameter");
        else if (lower === "a") useViewportStore.getState().setActiveTool("datum_tag");
        else if (lower === "m") useViewportStore.getState().setActiveTool("modify_move");
        else if (lower === "f") useViewportStore.getState().setActiveTool("modify_offset");
        else if (lower === "i") useViewportStore.getState().setActiveTool("modify_mirror");
        else if (lower === "p") useViewportStore.getState().setActiveTool("projected_view");
        else if (lower === "t") useViewportStore.getState().setActiveTool("text_note");
        else if (lower === "e") useViewportStore.getState().setActiveTool("modify_rotate");
        else if (lower === "u") useViewportStore.getState().setActiveTool("rev_cloud_reverse");
        return;
      }

      const tool = SHORTCUT_TO_TOOL[lower];
      if (tool) {
        useViewportStore.getState().setActiveTool(tool);
      }
    };

    window.addEventListener("keydown", onGlobalKeyDown);
    return () => window.removeEventListener("keydown", onGlobalKeyDown);
  }, [
    handleSaveEdraw,
    titleBlockOpen,
    viewDialog,
    tableEditor.open,
    textStylesOpen,
    derivedDialogOpen,
    exportDialog.open,
  ]);

  return (
    <div className="app-shell" data-theme={uiTheme}>
      <RibbonBar
        isBusy={isBusy}
        onOpenModel={() => void handleOpenModel()}
        onOpenEdraw={() => void handleOpenEdrawDialog()}
        onSaveEdraw={() => void handleSaveEdraw()}
        onExportVector={(fmt) => void handleExportVector(fmt)}
        onOpenExportDialog={(fmt) => setExportDialog({ open: true, format: fmt ?? "pdf" })}
        pdfQuality={pdfQuality}
        onChangePdfQuality={(q) => {
          setPdfQuality(q);
          if (typeof localStorage !== "undefined") {
            try {
              localStorage.setItem(PDF_QUALITY_STORAGE_KEY, q);
            } catch {
              // ignore storage errors
            }
          }
        }}
        onChangeOrientation={(o) => void handleChangeOrientation(o)}
        onChangeTier={(t) => void handleChangeTier(t)}
        onApplyZCut={(en, zMin, zMax) => void handleApplyZCut(en, zMin, zMax)}
        onCancelProjection={() => void handleCancelProjection()}
        onOpenDerivedViewDialog={() => setDerivedDialogOpen(true)}
        onCreateThreeViewLayout={() => void handleCreateThreeViewLayout()}
        onOpenTitleBlockDesigner={openTbDesigner}
        onSelectView={(id) => void handleSelectView(id)}
        onOpenBaseViewDialog={() => setViewDialog({ mode: "create_base" })}
        onEditView={(id) => setViewDialog({ mode: "edit", viewId: id })}
        onPasteExcelTable={() => setTableEditor({ open: true, tableId: null })}
        onOpenTextStyles={() => setTextStylesOpen(true)}
        onOpenStartScreen={() => setSplashOpen(true)}
      />
      <main className="workspace">
        {leftBrowserOpen && (
          <ModelBrowser
            onSelectView={(id) => void handleSelectView(id)}
            onOpenTitleBlockDesigner={openTbDesigner}
            onOpenDerivedViewDialog={() => setDerivedDialogOpen(true)}
            onEditView={(id) => setViewDialog({ mode: "edit", viewId: id })}
            onEditTable={(id) => setTableEditor({ open: true, tableId: id })}
            onNewExcelTable={() => setTableEditor({ open: true, tableId: null })}
          />
        )}
        <div className="viewport-host">
          <CadViewport
            onCreateDerivedView={handleCreateDerivedView}
            onCancelProjection={() => void handleCancelProjection()}
            onOpenTitleBlockModal={() => openTbDesigner("design")}
            onOpenBaseViewDialog={() => setViewDialog({ mode: "create_base" })}
            onEditView={(id) => setViewDialog({ mode: "edit", viewId: id })}
            onEditTable={(id) => setTableEditor({ open: true, tableId: id })}
            onPasteExcelTable={() => setTableEditor({ open: true, tableId: null })}
            hud={
              <ViewportHud
                onChangeOrientation={(o) => void handleChangeOrientation(o)}
                onOpenTitleBlockDesigner={() => openTbDesigner("design")}
              />
            }
          />
        </div>
        {rightInspectorOpen && (
          <PropertyInspector
            onChangeOrientation={(o, vid) => void handleChangeOrientation(o, vid)}
            onChangeTier={(t, vid) => void handleChangeTier(t, vid)}
            onReprojectView={(id) => void handleReprojectView(id)}
          />
        )}
      </main>
      <SheetBar onOpenTitleBlockModal={() => openTbDesigner("design")} />
      <StartScreenModal
        open={splashOpen}
        onClose={() => setSplashOpen(false)}
        onStartNewProject={(opts: StartNewProjectOptions) => {
          const ds = useDocumentStore.getState();
          const vp = useViewportStore.getState();
          geometryStore.clearAllViews();
          vp.clearSelection();
          ds.resetForTests();
          const sheet = ds.doc.sheets[0];
          const dims = PAPER_DIMENSIONS_MM[opts.paperStandard];
          ds.updateDocumentMetadata({
            projectName: opts.projectName,
            documentDateIso: new Date().toISOString().slice(0, 10),
          });
          ds.setProjectionStandard(opts.projectionStandard);
          ds.setDisplayUnits(opts.displayUnits);
          if (sheet) {
            ds.updateSheet(sheet.id, {
              paperStandard: opts.paperStandard,
              widthMm: dims.widthMm,
              heightMm: dims.heightMm,
            });
            ds.applyTitleBlockTemplate(sheet.id, opts.template, true);
            vp.setWorkspaceMode("sheet", sheet.id);
            const canvas = document.querySelector<HTMLCanvasElement>(".cad-canvas");
            if (canvas) {
              vp.fitBounds([0, 0, dims.widthMm, dims.heightMm], canvas.clientWidth, canvas.clientHeight);
            }
          }
          vp.setStatusMessage(
            `New drawing "${opts.projectName}" (${opts.paperStandard}, ${opts.template.name})`
          );
          setSplashOpen(false);
        }}
        onOpenModel={() => {
          setSplashOpen(false);
          void handleOpenModel();
        }}
        onOpenEdraw={() => {
          setSplashOpen(false);
          void handleOpenEdrawDialog();
        }}
        onOpenRecentProject={(path) => {
          setSplashOpen(false);
          void openEdrawFromPath(path);
        }}
        onOpenTemplateEditor={() => {
          setSplashOpen(false);
          openTbDesigner("design");
        }}
        onExploreDemo={() => {
          setSplashOpen(false);
          const vp = useViewportStore.getState();
          const ds = useDocumentStore.getState();
          const activeView = ds.doc.views.find((v) => v.id === ds.doc.activeViewId) ?? ds.doc.views[0];
          if (activeView) {
            geometryStore.loadDemoProjectionForOrientation(
              activeView.id,
              activeView.orientation ?? "top",
              activeView.viewMatrix
            );
          }
          vp.setStatusMessage("Loaded built-in demo model — switch between Model & Sheet anytime");
        }}
      />
      <TitleBlockDesignerModal
        open={titleBlockOpen}
        initialTab={tbInitialTab}
        onClose={() => setTitleBlockOpen(false)}
      />
      <DerivedViewDialog
        open={derivedDialogOpen}
        onClose={() => setDerivedDialogOpen(false)}
        onCreateView={handleCreateDerivedView}
      />
      {viewDialog && (
        <ViewPropertiesDialog
          mode={viewDialog.mode}
          viewId={viewDialog.viewId}
          onClose={() => setViewDialog(null)}
          onReprojectView={(id) => void handleReprojectView(id)}
          onCreateBaseView={handleCreateDerivedView}
        />
      )}
      {tableEditor.open && (
        <TableEditorModal
          tableId={tableEditor.tableId}
          onClose={() => setTableEditor({ open: false, tableId: null })}
        />
      )}
      <TextStyleSettingsModal
        open={textStylesOpen}
        onClose={() => setTextStylesOpen(false)}
      />
      <ExportDialog
        open={exportDialog.open}
        initialFormat={exportDialog.format}
        isBusy={isBusy}
        onClose={() => setExportDialog((prev) => ({ ...prev, open: false }))}
        onRunExport={(req) => {
          if (req.pdfOptions?.quality) setPdfQuality(req.pdfOptions.quality);
          void handleExportVector(req.format, req);
        }}
      />
    </div>
  );
}

export default App;
