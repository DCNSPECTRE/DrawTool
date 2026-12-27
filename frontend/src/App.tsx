import { useCallback, useEffect, useState } from "react";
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
import { ModelBrowser } from "@/components/ModelBrowser";
import { PropertyInspector } from "@/components/PropertyInspector";
import { RibbonBar } from "@/components/RibbonBar";
import { SheetBar } from "@/components/SheetBar";
import { TitleBlockDesignerModal } from "@/components/TitleBlockDesignerModal";
import { ViewportHud } from "@/components/ViewportHud";
import { generateAutoLayersFromXcaf } from "@/engine/autoLayering";
import { buildExportOverlayPayload } from "@/engine/exportPayloadBuilder";
import { geometryStore } from "@/engine/geometryStore";
import {
  buildEdrawSavePayload,
  deriveDefaultProjectFilename,
} from "@/engine/projectSerializer";
import { getViewPresetMatrix } from "@/engine/viewPresets";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import type {
  CutSectionLoop,
  DrawingView,
  ProjectionTier,
  StandardViewOrientation,
  XcafTreeNode,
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

type TitleBlockTab = "design" | "import" | "page";

export function App() {
  const uiTheme = useViewportStore((s) => s.uiTheme);
  const leftBrowserOpen = useViewportStore((s) => s.leftBrowserOpen);
  const rightInspectorOpen = useViewportStore((s) => s.rightInspectorOpen);

  const [isBusy, setIsBusy] = useState(false);
  const [titleBlockOpen, setTitleBlockOpen] = useState(false);
  const [tbInitialTab, setTbInitialTab] = useState<TitleBlockTab>("design");
  const [derivedDialogOpen, setDerivedDialogOpen] = useState(false);

  const openTbDesigner = useCallback((initialTab: TitleBlockTab = "design") => {
    setTbInitialTab(initialTab);
    setTitleBlockOpen(true);
  }, []);

  const projectViewById = useCallback(
    async (viewId: number, overrides?: { cachePath?: string; sourcePath?: string | null }) => {
      const docState = useDocumentStore.getState();
      const doc = docState.doc;
      const view = doc.views.find((v) => v.id === viewId) ?? doc.views[0];
      const cachePath = overrides?.cachePath ?? doc.cachePath;
      if (!view || !cachePath || !isTauriRuntime()) return;

      const vp = useViewportStore.getState();
      const jobId = Math.max(1, Date.now() % 1_000_000);
      vp.setProjectionJob(jobId, {
        jobId,
        stage: "project",
        percent: 5,
        message: `Projecting ${view.name} (${view.projectionTier})…`,
      });
      vp.setStatusMessage(`Projecting ${view.name} (${view.projectionTier})…`);
      await waitNextFrame();

      try {
        const parent =
          view.parentViewId !== undefined
            ? doc.views.find((v) => v.id === view.parentViewId)
            : undefined;
        const hiddenIds = expandHiddenNodeIds(doc.xcafNodes, doc.hiddenNodeIds);

        const t0 = performance.now();
        const { meta, buffer } = await projectViewAndReadBuffer({
          cachePath,
          viewId: view.id,
          viewMatrix: view.viewMatrix,
          zCut: view.zCut,
          mode: view.projectionTier,
          sourcePath: overrides?.sourcePath ?? doc.sourceModelPath,
          hiddenNodeIds: hiddenIds,
          sectionKind: mapSectionKind(view.kind),
          cuttingPolyline: view.cuttingPlanePolyline
            ? view.cuttingPlanePolyline.flatMap((p) => [p.x, p.y])
            : undefined,
          sectionParentMatrix: parent?.viewMatrix,
          sectionFlip: view.sectionFlip,
          sectionDepthMm: view.sectionDepthMm,
          detailClip:
            view.kind === "detail" && view.detailCenterMm && view.detailRadiusMm
              ? [view.detailCenterMm.x, view.detailCenterMm.y, view.detailRadiusMm]
              : undefined,
          breakAxis: mapBreakAxis(view.breakAxis),
          breakIntervals: view.breakIntervals
            ? view.breakIntervals.flatMap((iv) => [iv.startMm, iv.endMm])
            : undefined,
          breakGapMm: view.breakGapMm,
        });
        const elapsedMs = performance.now() - t0;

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
        const snap = geometryStore.loadFromEd2dBuffer(buffer);
        vp.setStatusMessage(
          `${view.name} [${view.projectionTier}] -> ${snap.segmentCount.toLocaleString()} segs (${(elapsedMs / 1000).toFixed(2)}s)`
        );
      } catch (err) {
        vp.setStatusMessage(
          `Projection failed: ${err instanceof Error ? err.message : String(err)}`
        );
      } finally {
        useViewportStore.getState().setProjectionJob(null);
      }
    },
    []
  );

  const openEdrawFromPath = useCallback(
    async (projectPath: string) => {
      setIsBusy(true);
      try {
        const docJson = await openEdrawProject(projectPath);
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
          await projectViewById(doc.activeViewId, { cachePath: summary.cachePath });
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

        const docStore = useDocumentStore.getState();
        docStore.setLoadedModelInfo({
          sourceModelPath: filePath,
          cachePath: summary.cachePath,
          sourceSha256: summary.sourceSha256,
          xcafNodes: summary.nodes,
        });
        if (summary.nodes.length > 0) {
          const { layers: autoLayers } = generateAutoLayersFromXcaf(
            summary.nodes,
            docStore.doc.layers
          );
          if (Object.keys(autoLayers).length > 1) {
            docStore.applyAutoLayers(autoLayers);
          }
        }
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
      useViewportStore.getState().setStatusMessage(`Saved project: ${target}`);
    } catch (err) {
      useViewportStore
        .getState()
        .setStatusMessage(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsBusy(false);
    }
  }, []);

  const handleExportVector = useCallback(async (format: ExportFormat) => {
    const doc = useDocumentStore.getState().doc;
    const activeView = doc.views.find((v) => v.id === doc.activeViewId) ?? doc.views[0];
    if (!isTauriRuntime()) {
      useViewportStore
        .getState()
        .setStatusMessage(`Vector export (${format.toUpperCase()}) requires desktop sidecar`);
      return;
    }
    if (!activeView?.ed2dPath) {
      useViewportStore.getState().setStatusMessage("No projected view available to export");
      return;
    }
    const defaultName = deriveDefaultProjectFilename(doc.projectName, format);
    const outPath = await saveVectorExportDialog(format, defaultName);
    if (!outPath) return;

    setIsBusy(true);
    try {
      const mode = useViewportStore.getState().workspaceMode;
      const snap = geometryStore.getSnapshot();
      const overlay = buildExportOverlayPayload(doc, {
        mode,
        activeSheetId: doc.activeSheetId,
        activeViewId: activeView.id,
        modelBbox2d: snap.bbox2d,
      });
      await exportVectorFile(activeView.ed2dPath, format, outPath, JSON.stringify(overlay));
      useViewportStore
        .getState()
        .setStatusMessage(`Exported ${format.toUpperCase()} (${mode} mode): ${outPath}`);
    } catch (err) {
      useViewportStore
        .getState()
        .setStatusMessage(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsBusy(false);
    }
  }, []);

  const handleOpenModel = useCallback(async () => {
    if (isBusy) return;
    if (!isTauriRuntime()) {
      geometryStore.loadDemoFacilityFloorplan();
      useViewportStore
        .getState()
        .setStatusMessage("Loaded built-in 48m x 24m Facility Demo (WebGL2 preview)");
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
    async (orientation: StandardViewOrientation) => {
      const docStore = useDocumentStore.getState();
      const viewId = docStore.doc.activeViewId;
      const matrix = getViewPresetMatrix(orientation);
      docStore.setViewOrientation(viewId, orientation, matrix);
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

  const handleChangeTier = useCallback(
    async (tier: ProjectionTier) => {
      const docStore = useDocumentStore.getState();
      const viewId = docStore.doc.activeViewId;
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
      if (!isTauriRuntime()) return;
      const view = docStore.doc.views.find((v) => v.id === viewId);
      if (view?.ed2dPath) {
        try {
          const buf = await readEd2dBinary(view.ed2dPath);
          const snap = geometryStore.loadFromEd2dBuffer(buf);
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
      if (docStore.doc.cachePath) {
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

  const handleCreateDerivedView = useCallback(
    (view: Omit<DrawingView, "id">) => {
      const id = useDocumentStore.getState().addView(view);
      if (isTauriRuntime() && useDocumentStore.getState().doc.cachePath) {
        void projectViewById(id);
      } else {
        useViewportStore.getState().setStatusMessage(`Created derived view: ${view.name}`);
      }
    },
    [projectViewById]
  );

  useEffect(() => {
    let unlistenLaunch: (() => void) | undefined;
    let unlistenProgress: (() => void) | undefined;

    // Launch into outlined Sheet workspace while keeping viewportStore initial state "model" for unit tests
    useViewportStore.getState().setWorkspaceMode("sheet");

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
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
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

      if (e.key === "Escape") {
        if (!e.defaultPrevented) {
          useViewportStore.getState().setActiveTool("select");
        }
        return;
      }

      const lower = e.key.toLowerCase();
      if (e.shiftKey) {
        if (lower === "d") useViewportStore.getState().setActiveTool("dimension_baseline");
        else if (lower === "r") useViewportStore.getState().setActiveTool("dimension_radial");
        else if (lower === "o") useViewportStore.getState().setActiveTool("dimension_diameter");
        else if (lower === "a") useViewportStore.getState().setActiveTool("datum_tag");
        else if (lower === "m") useViewportStore.getState().setActiveTool("modify_move");
        else if (lower === "f") useViewportStore.getState().setActiveTool("modify_offset");
        else if (lower === "i") useViewportStore.getState().setActiveTool("modify_mirror");
        return;
      }

      const tool = SHORTCUT_TO_TOOL[lower];
      if (tool) {
        useViewportStore.getState().setActiveTool(tool);
      }
    };

    window.addEventListener("keydown", onGlobalKeyDown);
    return () => window.removeEventListener("keydown", onGlobalKeyDown);
  }, [handleSaveEdraw]);

  return (
    <div className="app-shell" data-theme={uiTheme}>
      <RibbonBar
        isBusy={isBusy}
        onOpenModel={() => void handleOpenModel()}
        onOpenEdraw={() => void handleOpenEdrawDialog()}
        onSaveEdraw={() => void handleSaveEdraw()}
        onExportVector={(fmt) => void handleExportVector(fmt)}
        onChangeOrientation={(o) => void handleChangeOrientation(o)}
        onChangeTier={(t) => void handleChangeTier(t)}
        onApplyZCut={(en, zMin, zMax) => void handleApplyZCut(en, zMin, zMax)}
        onCancelProjection={() => void handleCancelProjection()}
        onOpenDerivedViewDialog={() => setDerivedDialogOpen(true)}
        onOpenTitleBlockDesigner={openTbDesigner}
        onSelectView={(id) => void handleSelectView(id)}
      />
      <main className="workspace">
        {leftBrowserOpen && (
          <ModelBrowser
            onSelectView={(id) => void handleSelectView(id)}
            onOpenTitleBlockDesigner={openTbDesigner}
            onOpenDerivedViewDialog={() => setDerivedDialogOpen(true)}
          />
        )}
        <div className="viewport-host">
          <CadViewport
            onCreateDerivedView={handleCreateDerivedView}
            onCancelProjection={() => void handleCancelProjection()}
            onOpenTitleBlockModal={() => openTbDesigner("design")}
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
            onChangeOrientation={(o) => void handleChangeOrientation(o)}
            onChangeTier={(t) => void handleChangeTier(t)}
          />
        )}
      </main>
      <SheetBar onOpenTitleBlockModal={() => openTbDesigner("design")} />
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
    </div>
  );
}

export default App;
