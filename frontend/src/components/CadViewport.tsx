import { useEffect, useRef, useState } from "react";
import { CanvasContextMenu } from "@/components/CanvasContextMenu";
import { VectorOverlayLayer } from "@/components/VectorOverlayLayer";
import { geometryStore } from "@/engine/geometryStore";
import {
  computeSheetLayout,
  computeSheetViewportTransform as computeSharedSheetVt,
  computeViewSheetRects,
  getViewPivotMm,
  modelToSheetPoint,
  rotatePointAround,
  sheetToModelPoint,
} from "@/engine/sheetLayout";
import {
  getSpatialIndexForView,
  type SnapCandidate,
} from "@/engine/spatialIndex";
import { parseExcelClipboardToCustomTable } from "@/engine/tableClipboard";
import { CAD_SCALE_PRESETS, VIEW_DISPLAY_STYLES } from "@/engine/viewPresets";
import {
  WebGL2CadRenderer,
  type RenderViewPass,
  type SheetViewportTransform,
} from "@/engine/webgl2Renderer";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore, type SelectionKind } from "@/store/viewportStore";
import {
  DatumTagTool,
  GdtTool,
  SketchArcTool,
  SurfaceFinishTool,
  WeldSymbolTool,
} from "@/tools/annotationTools";
import { BalloonTool } from "@/tools/balloonTool";
import { BreakViewTool, DetailViewTool, SectionViewTool } from "@/tools/derivedViewTools";
import {
  AngularDimensionTool,
  BaselineDimensionTool,
  DiameterDimensionTool,
  LinearDimensionTool,
  OrdinateDimensionTool,
  RadialDimensionTool,
} from "@/tools/dimensionTools";
import {
  AuxiliaryViewTool,
  CenterlineTool,
  CenterMarkTool,
  ChainDimensionTool,
  HoleCalloutTool,
  LeaderNoteTool,
  ProjectedViewTool,
  ReverseCloudTool,
  RevisionCloudTool,
  SketchSplineTool,
  TextNoteTool,
} from "@/tools/inventorTools";
import {
  FilletSketchTool,
  LinearPatternSketchTool,
  MirrorSketchTool,
  MoveSketchTool,
  OffsetSketchTool,
  RotateSketchTool,
  TrimSketchTool,
} from "@/tools/modifyTools";
import {
  SketchCircleTool,
  SketchHatchTool,
  SketchLineTool,
  SketchPolylineTool,
  SketchRectTool,
} from "@/tools/sketchTools";
import type { BalloonShape, DrawingView, ViewDisplayStyle, XcafTreeNode } from "@/types/cad";
import {
  ToolRegistry,
  type ToolContext,
  type ToolId,
  type ToolOverlaySegment,
  type ToolPreviewAnnotation,
} from "@/types/tools";

const toolRegistry = new ToolRegistry();
toolRegistry.register(new SketchLineTool());
toolRegistry.register(new SketchPolylineTool());
toolRegistry.register(new SketchRectTool());
toolRegistry.register(new SketchCircleTool());
toolRegistry.register(new SketchArcTool());
toolRegistry.register(new SketchSplineTool());
toolRegistry.register(new SketchHatchTool());
toolRegistry.register(new LinearDimensionTool());
toolRegistry.register(new BaselineDimensionTool());
toolRegistry.register(new ChainDimensionTool());
toolRegistry.register(new OrdinateDimensionTool());
toolRegistry.register(new AngularDimensionTool());
toolRegistry.register(new RadialDimensionTool());
toolRegistry.register(new DiameterDimensionTool());
toolRegistry.register(new HoleCalloutTool());
toolRegistry.register(new BalloonTool());
toolRegistry.register(new SectionViewTool());
toolRegistry.register(new DetailViewTool());
toolRegistry.register(new BreakViewTool());
toolRegistry.register(new ProjectedViewTool());
toolRegistry.register(new AuxiliaryViewTool());
toolRegistry.register(new CenterMarkTool());
toolRegistry.register(new CenterlineTool());
toolRegistry.register(new TextNoteTool());
toolRegistry.register(new LeaderNoteTool());
toolRegistry.register(new RevisionCloudTool());
toolRegistry.register(new ReverseCloudTool());
toolRegistry.register(new GdtTool());
toolRegistry.register(new DatumTagTool());
toolRegistry.register(new SurfaceFinishTool());
toolRegistry.register(new WeldSymbolTool());
toolRegistry.register(new MoveSketchTool());
toolRegistry.register(new OffsetSketchTool());
toolRegistry.register(new MirrorSketchTool());
toolRegistry.register(new RotateSketchTool());
toolRegistry.register(new TrimSketchTool());
toolRegistry.register(new FilletSketchTool());
toolRegistry.register(new LinearPatternSketchTool());

const SHEET_SPACE_TOOLS = new Set<ToolId>([
  "projected_view",
  "text_note",
  "leader_note",
  "revision_cloud",
  "rev_cloud_reverse",
]);

const mergedOverrideCache = new WeakMap<
  object,
  WeakMap<object, Record<number, unknown>>
>();

function hasAnyKey(rec: Record<number, unknown> | undefined): boolean {
  if (!rec) return false;
  for (const _ in rec) return true;
  return false;
}

function mergeOverrideRec<T>(
  a: Record<number, T> | undefined,
  b: Record<number, T> | undefined
): Record<number, T> | undefined {
  const bHas = hasAnyKey(b as Record<number, unknown> | undefined);
  if (!bHas) return a;
  const aHas = hasAnyKey(a as Record<number, unknown> | undefined);
  if (!aHas) return b;
  const aObj = a as object;
  const bObj = b as object;
  let inner = mergedOverrideCache.get(aObj);
  if (!inner) {
    inner = new WeakMap<object, Record<number, unknown>>();
    mergedOverrideCache.set(aObj, inner);
  }
  let cached = inner.get(bObj);
  if (!cached) {
    cached = { ...a, ...b };
    inner.set(bObj, cached);
  }
  return cached as Record<number, T>;
}

const hiddenChildrenCache = new WeakMap<readonly XcafTreeNode[], Map<number, number[]>>();
const hiddenExpandResultCache = new WeakMap<
  readonly XcafTreeNode[],
  WeakMap<readonly number[], number[]>
>();

function expandHiddenNodes(
  nodes: readonly XcafTreeNode[],
  hiddenNodeIds: readonly number[]
): number[] {
  if (hiddenNodeIds.length === 0) return [];
  let perNodeResults = hiddenExpandResultCache.get(nodes);
  if (perNodeResults) {
    const cached = perNodeResults.get(hiddenNodeIds);
    if (cached) return cached;
  } else {
    perNodeResults = new WeakMap<readonly number[], number[]>();
    hiddenExpandResultCache.set(nodes, perNodeResults);
  }

  let children = hiddenChildrenCache.get(nodes);
  if (!children) {
    children = new Map<number, number[]>();
    for (const n of nodes) {
      if (n.parentId === null) continue;
      const list = children.get(n.parentId);
      if (list) list.push(n.nodeId);
      else children.set(n.parentId, [n.nodeId]);
    }
    hiddenChildrenCache.set(nodes, children);
  }

  const hidden = new Set<number>(hiddenNodeIds);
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
  const result = Array.from(hidden);
  perNodeResults.set(hiddenNodeIds, result);
  return result;
}

function findViewAtSheetPoint(sheetPt: { x: number; y: number }): DrawingView | null {
  const doc = useDocumentStore.getState().doc;
  const activeSheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  if (!activeSheet) return null;
  const activeView = doc.views.find((v) => v.id === doc.activeViewId) ?? doc.views[0];
  const layout = computeSheetLayout(activeSheet, doc, activeView);
  const sheetViews = doc.views.filter((v) => v.sheetId === activeSheet.id && !v.suppressed);
  const rects = computeViewSheetRects(layout, sheetViews);

  let best: DrawingView | null = null;
  let bestArea = Infinity;
  for (const sv of sheetViews) {
    const r = rects.get(sv.id);
    if (!r) continue;
    const isCircularDetail = sv.kind === "detail" && sv.detailBoundaryStyle !== "rectangle";
    let inside = false;
    if (isCircularDetail) {
      const cx = r.x + r.width * 0.5;
      const cy = r.y + r.height * 0.5;
      const rad = Math.min(r.width, r.height) * 0.5;
      inside = Math.hypot(sheetPt.x - cx, sheetPt.y - cy) <= rad;
    } else {
      inside =
        sheetPt.x >= r.x &&
        sheetPt.x <= r.x + r.width &&
        sheetPt.y >= r.y &&
        sheetPt.y <= r.y + r.height;
    }
    if (inside) {
      const area = r.width * r.height;
      if (area < bestArea) {
        bestArea = area;
        best = sv;
      }
    }
  }
  return best;
}

function getActiveSheetContext(
  bbox: readonly [number, number, number, number],
  viewIdOverride?: number | null
): {
  paperRect: [number, number, number, number];
  vt: SheetViewportTransform;
  viewRect?: { x: number; y: number; width: number; height: number };
} | null {
  const { doc } = useDocumentStore.getState();
  const activeSheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const targetId = viewIdOverride ?? doc.activeViewId;
  const activeView = doc.views.find((v) => v.id === targetId) ?? doc.views[0];
  if (!activeSheet) return null;
  const layout = computeSheetLayout(activeSheet, doc, activeView);
  const sheetViews = doc.views.filter((v) => v.sheetId === activeSheet.id && !v.suppressed);
  const rects = computeViewSheetRects(
    layout,
    sheetViews.length > 0 ? sheetViews : activeView ? [activeView] : []
  );
  const viewRect = activeView ? rects.get(activeView.id) : undefined;
  const viewSnapBbox = activeView ? geometryStore.getViewSnapshot(activeView.id)?.bbox2d ?? bbox : bbox;
  const vt = computeSharedSheetVt(layout, activeView, viewSnapBbox, viewRect);
  const rotCenterMm = getViewPivotMm(activeView, viewSnapBbox);
  const isCircularDetail = activeView?.kind === "detail" && activeView.detailBoundaryStyle !== "rectangle";
  const clipCircleMm: [number, number, number] | undefined =
    isCircularDetail && viewRect
      ? [
          viewRect.x + viewRect.width * 0.5,
          viewRect.y + viewRect.height * 0.5,
          Math.min(viewRect.width, viewRect.height) * 0.5,
        ]
      : undefined;
  return {
    paperRect: [0, 0, activeSheet.widthMm, activeSheet.heightMm],
    vt: {
      ...vt,
      displayStyle: activeView?.displayStyle,
      rotationDeg: activeView?.rotationDeg,
      rotCenterMm,
      ...(clipCircleMm ? { clipCircleMm } : {}),
    },
    viewRect,
  };
}

export interface CanvasContextMenuRequest {
  x: number;
  y: number;
  target:
    | { kind: "part"; nodeId: number; viewId: number }
    | { kind: "view"; viewId: number }
    | { kind: "sheet"; sheetPtMm: { x: number; y: number } };
}

export interface CadViewportProps {
  onCreateDerivedView?: (view: Omit<DrawingView, "id">) => void;
  onCancelProjection?: () => void;
  onOpenTitleBlockModal?: () => void;
  onEditView?: (viewId: number) => void;
  onOpenBaseViewDialog?: () => void;
  onEditTable?: (tableId: string) => void;
  onPasteExcelTable?: () => void;
  hud?: React.ReactNode;
}

export function CadViewport({
  onCreateDerivedView,
  onCancelProjection,
  onOpenTitleBlockModal,
  onEditView,
  onOpenBaseViewDialog,
  onEditTable,
  onPasteExcelTable,
  hud,
}: CadViewportProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<WebGL2CadRenderer | null>(null);
  const scheduleRenderRef = useRef<() => void>(() => {});
  const onCreateDerivedViewRef = useRef(onCreateDerivedView);
  onCreateDerivedViewRef.current = onCreateDerivedView;
  const lockedToolViewIdRef = useRef<number | null>(null);
  const hatchSheetModeRef = useRef(false);
  const hoveredViewIdRef = useRef<number | null>(null);
  const [contextMenu, setContextMenu] = useState<CanvasContextMenuRequest | null>(null);

  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });
  const [previewAnnotations, setPreviewAnnotations] = useState<ToolPreviewAnnotation[]>([]);
  const [toolTargetViewId, setToolTargetViewId] = useState<number | null>(null);
  const [modelBbox2d, setModelBbox2d] = useState<[number, number, number, number] | undefined>(
    undefined
  );

  const activeProjectionJobId = useViewportStore((s) => s.activeProjectionJobId);
  const projectionProgress = useViewportStore((s) => s.projectionProgress);
  const activeTool = useViewportStore((s) => s.activeTool);
  const activeToolHint = useViewportStore((s) => s.activeToolHint);
  const balloonDraft = useViewportStore((s) => s.balloonDraft);
  const pendingViewPlacement = useViewportStore((s) => s.pendingViewPlacement);
  const titleBlockEditMode = useViewportStore((s) => s.titleBlockEditMode);
  const exitTitleBlockEditMode = useViewportStore((s) => s.exitTitleBlockEditMode);
  const setEditingTitleBlockFieldIndex = useViewportStore((s) => s.setEditingTitleBlockFieldIndex);
  const workspaceMode = useViewportStore((s) => s.workspaceMode);
  const activeSheet = useDocumentStore((s) => {
    const sh = s.doc.sheets.find((x) => x.id === s.doc.activeSheetId) ?? s.doc.sheets[0];
    return sh;
  });
  const updateTitleBlock = useDocumentStore((s) => s.updateTitleBlock);
  const [isPanning, setIsPanning] = useState(false);

  const snapRafRef = useRef<number>(0);
  const pendingPointerRef = useRef<{
    clientX: number;
    clientY: number;
    button: number;
    shiftKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
  } | null>(null);
  const panDragRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    camX: number;
    camY: number;
  }>({ active: false, startX: 0, startY: 0, camX: 0, camY: 0 });
  const lastDrawAnchorRef = useRef<{ x: number; y: number } | null>(null);

  const buildToolContext = (): ToolContext => {
    const vp = useViewportStore.getState();
    const docStore = useDocumentStore.getState();
    const layers = docStore.doc.layers;
    const enabled = new Set<number>(
      Object.values(layers)
        .filter((l) => l.visible && !l.frozen)
        .map((l) => l.id)
    );
    const activeViewId = lockedToolViewIdRef.current ?? docStore.doc.activeViewId;
    const activeView = docStore.doc.views.find((v) => v.id === activeViewId);
    const combinedHiddenIds =
      activeView?.hiddenNodeIds && activeView.hiddenNodeIds.length > 0
        ? [...docStore.doc.hiddenNodeIds, ...activeView.hiddenNodeIds]
        : docStore.doc.hiddenNodeIds;
    const hiddenExpanded = new Set<number>(
      expandHiddenNodes(docStore.doc.xcafNodes, combinedHiddenIds)
    );
    const isSheet = vp.workspaceMode === "sheet";
    const sheetCtx = isSheet
      ? getActiveSheetContext(geometryStore.getSnapshot().bbox2d, activeViewId)
      : null;
    const effScale = sheetCtx ? sheetCtx.vt.scale : 1;
    const tolMm = 10 / Math.max(vp.pxPerMm * effScale, 1e-6);

    return {
      setMeasuredDistanceMm: (d: number | null) => vp.setMeasuredDistanceMm(d),
      selectEntity: (id: number | null) => {
        if (id === null) {
          vp.clearSelection();
        } else {
          vp.setSelectedEntityId(id);
          vp.setHighlightedNodeIds([]);
        }
      },
      hitTestEntity: (pt) => {
        const idx = getSpatialIndexForView(
          activeViewId,
          geometryStore.getViewSnapshot(activeViewId)
        );
        return idx.hitTest(pt, tolMm, enabled, hiddenExpanded);
      },
      getActiveLayerId: () => useViewportStore.getState().activeLayerId,
      getActiveViewId: () => lockedToolViewIdRef.current ?? useDocumentStore.getState().doc.activeViewId,
      getActiveSheetId: () => useDocumentStore.getState().doc.activeSheetId,
      getPxPerMm: () => useViewportStore.getState().pxPerMm * effScale,
      getWorkspaceMode: () => useViewportStore.getState().workspaceMode,
      getModelBbox2d: (viewId) => {
        const vid = viewId ?? lockedToolViewIdRef.current ?? useDocumentStore.getState().doc.activeViewId;
        return geometryStore.getViewSnapshot(vid)?.bbox2d ?? geometryStore.getSnapshot().bbox2d ?? null;
      },
      setActiveTool: (tool) => useViewportStore.getState().setActiveTool(tool),
      setStatusMessage: (msg) => useViewportStore.getState().setStatusMessage(msg),
      setActiveToolHint: (hint) => useViewportStore.getState().setActiveToolHint(hint),
      selectTyped: (kind, id) =>
        useViewportStore.getState().setSelection({ kind: kind as SelectionKind, id }),
      addSketchEntity: (entity) => useDocumentStore.getState().addSketchEntity(entity),
      updateSketchEntity: (id, patch) =>
        useDocumentStore.getState().updateSketchEntity(id, patch),
      deleteSketchEntity: (id) => useDocumentStore.getState().deleteSketchEntity(id),
      getSketchEntities: () => useDocumentStore.getState().doc.sketchEntities,
      getSelectedSketchId: () => {
        const sel = useViewportStore.getState().selection;
        return sel?.kind === "sketch" && typeof sel.id === "string" ? sel.id : null;
      },
      addHatchRegion: (hatch) => useDocumentStore.getState().addHatchRegion(hatch),
      addDimension: (dim) => useDocumentStore.getState().addDimension(dim),
      addBalloon: (bal) => useDocumentStore.getState().addBalloon(bal),
      addGdtFrame: (frame) => useDocumentStore.getState().addGdtFrame(frame),
      addDatumTag: (tag) => useDocumentStore.getState().addDatumTag(tag),
      addSurfaceFinish: (sym) => useDocumentStore.getState().addSurfaceFinish(sym),
      addWeldSymbol: (sym) => useDocumentStore.getState().addWeldSymbol(sym),
      addCenterMark: (cm) => useDocumentStore.getState().addCenterMark(cm),
      addCenterline: (cl) => useDocumentStore.getState().addCenterline(cl),
      addTextNote: (note) => useDocumentStore.getState().addTextNote(note),
      addLeaderNote: (note) => useDocumentStore.getState().addLeaderNote(note),
      addRevisionCloud: (cloud) => useDocumentStore.getState().addRevisionCloud(cloud),
      getProjectionStandard: () => useDocumentStore.getState().doc.projectionStandard ?? "third_angle",
      getViews: () => useDocumentStore.getState().doc.views,
      getActiveViewRectMm: () => sheetCtx?.viewRect ?? null,
      createDerivedView: (view) => {
        if (onCreateDerivedViewRef.current) {
          onCreateDerivedViewRef.current(view);
          return useDocumentStore.getState().doc.activeViewId;
        }
        return useDocumentStore.getState().addView(view);
      },
      requestRender: () => scheduleRenderRef.current(),
    };
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const renderer = new WebGL2CadRenderer(canvas);
    rendererRef.current = renderer;

    let renderRafId = 0;
    let lastFitLinesRev = -1;
    let lastMetricsTs = 0;
    let disposed = false;
    let lastToolId = useViewportStore.getState().activeTool;

    const drawFrame = () => {
      renderRafId = 0;
      if (disposed) return;

      const vp = useViewportStore.getState();
      const doc = useDocumentStore.getState().doc;
      geometryStore.setActiveViewId(doc.activeViewId);
      const snapshot = geometryStore.getSnapshot();
      const activeTool = toolRegistry.get(vp.activeTool);
      const rawOverlaySegments = activeTool.getOverlaySegments?.() ?? [];
      const isSheet = vp.workspaceMode === "sheet";
      const isLight = vp.uiTheme === "light";
      const hiddenExpanded = expandHiddenNodes(doc.xcafNodes, doc.hiddenNodeIds);

      const activeSheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
      const activeView = doc.views.find((v) => v.id === doc.activeViewId) ?? doc.views[0];
      const toolIsSheetSpace = SHEET_SPACE_TOOLS.has(vp.activeTool);
      const overlayViewId =
        lockedToolViewIdRef.current ??
        (isSheet &&
        !toolIsSheetSpace &&
        vp.activeTool !== "select" &&
        vp.activeTool !== "pan" &&
        hoveredViewIdRef.current !== null
          ? hoveredViewIdRef.current
          : doc.activeViewId);
      const overlayBbox = geometryStore.getViewSnapshot(overlayViewId)?.bbox2d ?? snapshot.bbox2d;
      const sheetCtx = isSheet ? getActiveSheetContext(overlayBbox, overlayViewId) : null;
      const vt = sheetCtx?.vt ?? null;

      // Multi-view passes on Sheet workspace
      let viewPasses: RenderViewPass[] | undefined;
      if (isSheet && activeSheet) {
        const layout = computeSheetLayout(activeSheet, doc, activeView);
        const sheetViews = doc.views.filter((v) => v.sheetId === activeSheet.id && !v.suppressed);
        const viewRects = computeViewSheetRects(layout, sheetViews);
        viewPasses = [];
        for (const sv of sheetViews) {
          let snap = geometryStore.getViewSnapshot(sv.id);
          if (!snap && !doc.cachePath) {
            // Auto-populate 3D demo projection in browser preview so every view renders immediately
            const parent =
              sv.parentViewId !== undefined
                ? doc.views.find((v) => v.id === sv.parentViewId)
                : undefined;
            snap = geometryStore.loadDemoProjectionForView(sv, parent, doc.views);
          }
          const hasShaded = Boolean(snap?.shadedMesh && snap.shadedMesh.triangleCount > 0);
          if (!snap || (snap.segmentCount === 0 && !hasShaded)) continue;
          const rect = viewRects.get(sv.id) ?? layout.viewportRect;
          const svVt = computeSharedSheetVt(layout, sv, snap.bbox2d, rect);
          const rotCenterMm = getViewPivotMm(sv, snap.bbox2d);
          const isCircularDetail = sv.kind === "detail" && sv.detailBoundaryStyle !== "rectangle";
          const clipCircleMm: [number, number, number] | undefined = isCircularDetail
            ? [
                rect.x + rect.width * 0.5,
                rect.y + rect.height * 0.5,
                Math.min(rect.width, rect.height) * 0.5,
              ]
            : undefined;
          const svHidden =
            sv.hiddenNodeIds && sv.hiddenNodeIds.length > 0
              ? expandHiddenNodes(doc.xcafNodes, sv.hiddenNodeIds)
              : undefined;
          viewPasses.push({
            viewId: sv.id,
            snapshot: snap,
            viewTransform: {
              ...svVt,
              displayStyle: sv.displayStyle,
              rotationDeg: sv.rotationDeg,
              rotCenterMm,
              ...(clipCircleMm ? { clipCircleMm } : {}),
            },
            displayStyle: sv.displayStyle,
            rotationDeg: sv.rotationDeg,
            ...(svHidden ? { hiddenNodeIds: svHidden } : {}),
            nodeLayerOverrides: sv.nodeLayerOverrides,
            nodeColorOverrides: sv.nodeColorOverrides,
            nodeOpacityOverrides: sv.nodeOpacityOverrides,
            nodeFillOpacityOverrides: sv.nodeFillOpacityOverrides,
            nodeLineweightOverrides: sv.nodeLineweightOverrides,
            nodeLinetypeOverrides: sv.nodeLinetypeOverrides,
            nodeDisplayStyleOverrides: sv.nodeDisplayStyleOverrides,
          });
        }
      }

      // Transform model-space rubber-band overlay & snap markers into sheet mm (or rotated model mm)
      let overlaySegments: ToolOverlaySegment[] = rawOverlaySegments;
      let snapCandidate: SnapCandidate | null = vp.snapEnabled ? vp.activeSnap : null;
      if (isSheet && !toolIsSheetSpace) {
        if (vt) {
          const pivot = vt.rotCenterMm ?? { x: 0, y: 0 };
          const rotDeg = vt.rotationDeg ?? 0;
          overlaySegments = rawOverlaySegments.map((seg) => ({
            ...seg,
            p0: modelToSheetPoint(seg.p0, vt, pivot, rotDeg),
            p1: modelToSheetPoint(seg.p1, vt, pivot, rotDeg),
          }));
        }
        if (snapCandidate) {
          const snapVid = vp.activeSnapViewId ?? overlayViewId;
          const snapCtx =
            snapVid === overlayViewId
              ? sheetCtx
              : getActiveSheetContext(
                  geometryStore.getViewSnapshot(snapVid)?.bbox2d ?? snapshot.bbox2d,
                  snapVid
                );
          if (snapCtx?.vt) {
            const sPivot = snapCtx.vt.rotCenterMm ?? { x: 0, y: 0 };
            const sRot = snapCtx.vt.rotationDeg ?? 0;
            snapCandidate = {
              ...snapCandidate,
              pointMm: modelToSheetPoint(snapCandidate.pointMm, snapCtx.vt, sPivot, sRot),
            };
          } else {
            snapCandidate = null;
          }
        }
      } else if (!isSheet && !toolIsSheetSpace) {
        const modelRotDeg = activeView?.rotationDeg ?? 0;
        if (Math.abs(modelRotDeg) > 1e-6) {
          const mPivot = getViewPivotMm(activeView, snapshot.bbox2d);
          overlaySegments = rawOverlaySegments.map((seg) => ({
            ...seg,
            p0: rotatePointAround(seg.p0, mPivot, modelRotDeg),
            p1: rotatePointAround(seg.p1, mPivot, modelRotDeg),
          }));
          if (snapCandidate) {
            snapCandidate = {
              ...snapCandidate,
              pointMm: rotatePointAround(snapCandidate.pointMm, mPivot, modelRotDeg),
            };
          }
        }
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const t0 = performance.now();
      const backgroundColor: [number, number, number, number] = isSheet
        ? isLight
          ? [0.835, 0.863, 0.902, 1.0]
          : [0.09, 0.11, 0.14, 1.0]
        : isLight
        ? [0.95, 0.965, 0.98, 1.0]
        : [0.051, 0.067, 0.09, 1.0];

      const modelHidden =
        !isSheet && activeView?.hiddenNodeIds && activeView.hiddenNodeIds.length > 0
          ? expandHiddenNodes(doc.xcafNodes, [...doc.hiddenNodeIds, ...activeView.hiddenNodeIds])
          : hiddenExpanded;
      const mergeRec = <T,>(a: Record<number, T> | undefined, b: Record<number, T> | undefined) =>
        isSheet ? a : mergeOverrideRec(a, b);

      renderer.render({
        snapshot,
        layers: doc.layers,
        cameraCenterXMm: vp.cameraCenterXMm,
        cameraCenterYMm: vp.cameraCenterYMm,
        pxPerMm: vp.pxPerMm * dpr,
        viewportWidthPx: canvas.width,
        viewportHeightPx: canvas.height,
        snapCandidate,
        overlaySegments,
        hiddenNodeIds: modelHidden,
        highlightedNodeIds: vp.highlightedNodeIds,
        selectedEntityId: vp.selectedEntityId,
        nodeLayerOverrides: mergeRec(doc.nodeLayerOverrides, activeView?.nodeLayerOverrides),
        nodeColorOverrides: mergeRec(doc.nodeColorOverrides, activeView?.nodeColorOverrides),
        nodeOpacityOverrides: mergeRec(doc.nodeOpacityOverrides, activeView?.nodeOpacityOverrides),
        nodeFillOpacityOverrides: mergeRec(doc.nodeFillOpacityOverrides, activeView?.nodeFillOpacityOverrides),
        nodeLineweightOverrides: mergeRec(doc.nodeLineweightOverrides, activeView?.nodeLineweightOverrides),
        nodeLinetypeOverrides: mergeRec(doc.nodeLinetypeOverrides, activeView?.nodeLinetypeOverrides),
        nodeDisplayStyleOverrides: mergeRec(doc.nodeDisplayStyleOverrides, activeView?.nodeDisplayStyleOverrides),
        backgroundColor,
        sheetPaperRectMm: sheetCtx?.paperRect ?? null,
        sheetPaperColor: [1.0, 1.0, 1.0, 1.0],
        onLightPaper: isSheet || isLight,
        viewTransform: vt,
        displayStyle: activeView?.displayStyle,
        rotationDeg: activeView?.rotationDeg,
        views: viewPasses,
      });

      const elapsed = Math.max(performance.now() - t0, 1);
      const now = performance.now();
      const approxFps = Math.min(120, Math.max(1, Math.round(1000 / elapsed)));
      const displayedSegs =
        isSheet && viewPasses !== undefined
          ? viewPasses.reduce((acc, p) => acc + p.snapshot.segmentCount, 0)
          : snapshot.segmentCount;
      if (
        (vp.segmentCount !== displayedSegs || Math.abs(vp.fps - approxFps) >= 5) &&
        now - lastMetricsTs >= 250
      ) {
        lastMetricsTs = now;
        vp.setMetrics(displayedSegs, approxFps);
      }
    };

    const scheduleRender = () => {
      if (disposed || renderRafId !== 0) return;
      renderRafId = requestAnimationFrame(drawFrame);
    };
    scheduleRenderRef.current = scheduleRender;

    const syncGeometry = () => {
      const snap = geometryStore.getSnapshot();
      setModelBbox2d([...snap.bbox2d] as [number, number, number, number]);
      const linesRev = snap.linesRevision ?? snap.revision;
      const vp = useViewportStore.getState();
      if (snap.segmentCount > 0 && vp.workspaceMode === "model" && linesRev !== lastFitLinesRev) {
        lastFitLinesRev = linesRev;
        vp.fitBounds(snap.bbox2d, canvas.clientWidth, canvas.clientHeight);
      }
      const now = performance.now();
      if (vp.segmentCount !== snap.segmentCount && now - lastMetricsTs >= 250) {
        lastMetricsTs = now;
        vp.setMetrics(snap.segmentCount, vp.fps);
      }
      scheduleRender();
    };

    const fitSheetNow = () => {
      const doc = useDocumentStore.getState().doc;
      const sheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
      if (sheet && canvas.clientWidth > 0 && canvas.clientHeight > 0) {
        useViewportStore
          .getState()
          .fitBounds([0, 0, sheet.widthMm, sheet.heightMm], canvas.clientWidth, canvas.clientHeight);
      }
    };

    const unsubGeo = geometryStore.subscribe(syncGeometry);
    const unsubDoc = useDocumentStore.subscribe((state, prev) => {
      if (
        state.doc.layers !== prev.doc.layers ||
        state.doc.hiddenNodeIds !== prev.doc.hiddenNodeIds ||
        state.doc.nodeLayerOverrides !== prev.doc.nodeLayerOverrides ||
        state.doc.nodeColorOverrides !== prev.doc.nodeColorOverrides ||
        state.doc.nodeOpacityOverrides !== prev.doc.nodeOpacityOverrides ||
        state.doc.nodeFillOpacityOverrides !== prev.doc.nodeFillOpacityOverrides ||
        state.doc.nodeLineweightOverrides !== prev.doc.nodeLineweightOverrides ||
        state.doc.nodeLinetypeOverrides !== prev.doc.nodeLinetypeOverrides ||
        state.doc.nodeDisplayStyleOverrides !== prev.doc.nodeDisplayStyleOverrides ||
        state.doc.activeViewId !== prev.doc.activeViewId ||
        state.doc.activeSheetId !== prev.doc.activeSheetId ||
        state.doc.sheets !== prev.doc.sheets ||
        state.doc.views !== prev.doc.views
      ) {
        if (state.doc.activeViewId !== prev.doc.activeViewId) {
          geometryStore.setActiveViewId(state.doc.activeViewId);
        }
        if (
          state.doc.activeSheetId !== prev.doc.activeSheetId &&
          useViewportStore.getState().workspaceMode === "sheet"
        ) {
          const vpNow = useViewportStore.getState();
          const hadSaved =
            vpNow.activeSheetKey === state.doc.activeSheetId
              ? Boolean(
                  vpNow.hasVisitedSheet[state.doc.activeSheetId] &&
                    vpNow.sheetCameras[state.doc.activeSheetId]
                )
              : vpNow.switchActiveSheetCamera(state.doc.activeSheetId);
          if (!hadSaved) fitSheetNow();
        }
        scheduleRender();
      }
    });
    const unsubVp = useViewportStore.subscribe((state, prev) => {
      if (state.activeTool !== lastToolId) {
        lastDrawAnchorRef.current = null;
        lockedToolViewIdRef.current = null;
        hatchSheetModeRef.current = false;
        setToolTargetViewId(null);
        try {
          toolRegistry.get(lastToolId).onDeactivate?.(buildToolContext());
        } catch {
          // ignore
        }
        lastToolId = state.activeTool;
        try {
          const tool = toolRegistry.get(lastToolId);
          tool.onActivate?.(buildToolContext());
          setPreviewAnnotations(tool.getPreviewAnnotations?.() ?? []);
        } catch {
          setPreviewAnnotations([]);
        }
      }

      if (state.pendingViewPlacement !== prev.pendingViewPlacement) {
        const tool = toolRegistry.get(state.activeTool);
        setPreviewAnnotations(tool.getPreviewAnnotations?.() ?? []);
        scheduleRender();
      }

      if (state.workspaceMode !== prev.workspaceMode) {
        lockedToolViewIdRef.current = null;
        hatchSheetModeRef.current = false;
        setToolTargetViewId(null);
        if (state.workspaceMode === "sheet") {
          const activeId = useDocumentStore.getState().doc.activeSheetId;
          if (!state.sheetCameras[activeId] || !state.hasVisitedSheet[activeId]) {
            fitSheetNow();
          }
        } else if (!state.hasVisitedModel) {
          const snap = geometryStore.getSnapshot();
          if (snap.segmentCount > 0) {
            state.fitBounds(snap.bbox2d, canvas.clientWidth, canvas.clientHeight);
          }
        }
      }

      if (
        state.cameraCenterXMm !== prev.cameraCenterXMm ||
        state.cameraCenterYMm !== prev.cameraCenterYMm ||
        state.pxPerMm !== prev.pxPerMm ||
        state.activeSnap !== prev.activeSnap ||
        state.activeSnapViewId !== prev.activeSnapViewId ||
        state.snapEnabled !== prev.snapEnabled ||
        state.activeTool !== prev.activeTool ||
        state.selectedEntityId !== prev.selectedEntityId ||
        state.highlightedNodeIds !== prev.highlightedNodeIds ||
        state.workspaceMode !== prev.workspaceMode ||
        state.uiTheme !== prev.uiTheme ||
        state.measuredDistanceMm !== prev.measuredDistanceMm
      ) {
        scheduleRender();
      }
    });

    const onKeyDown = (e: KeyboardEvent) => {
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
      if (e.key === "Escape") {
        setContextMenu(null);
      }
      const vp = useViewportStore.getState();
      const tool = toolRegistry.get(vp.activeTool);
      const handled = tool.onKeyDown?.(
        {
          key: e.key,
          shiftKey: e.shiftKey,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          altKey: e.altKey,
        },
        buildToolContext()
      );
      if (handled) {
        e.preventDefault();
        lastDrawAnchorRef.current = null;
        const nextPreview = tool.getPreviewAnnotations?.() ?? [];
        const nextOverlay = tool.getOverlaySegments?.() ?? [];
        if (
          e.key === "Escape" ||
          e.key === "Enter" ||
          (e.key === "Backspace" && nextPreview.length === 0 && nextOverlay.length === 0)
        ) {
          lockedToolViewIdRef.current = null;
          hatchSheetModeRef.current = false;
          setToolTargetViewId(null);
        }
        setPreviewAnnotations(nextPreview);
        scheduleRender();
      }
    };
    window.addEventListener("keydown", onKeyDown);

    const onPaste = (e: ClipboardEvent) => {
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
      const raw = e.clipboardData?.getData("text/plain") ?? "";
      if (!raw.trim()) return;
      const hasTabs = raw.includes("\t");
      const lines = raw.replace(/\r\n/g, "\n").split("\n").filter((l) => l.trim().length > 0);
      const isMultiRowCsv = lines.length >= 2 && lines[0].includes(",") && lines[1].includes(",");
      if (!hasTabs && !isMultiRowCsv) return;

      e.preventDefault();
      const docStore = useDocumentStore.getState();
      const activeSheet = docStore.doc.sheets.find((s) => s.id === docStore.doc.activeSheetId) ?? docStore.doc.sheets[0];
      if (!activeSheet) return;
      const vp = useViewportStore.getState();
      const originMm =
        vp.workspaceMode === "sheet"
          ? {
              x: Math.max(24, Math.min(activeSheet.widthMm - 140, vp.cursorMm.x || 35)),
              y: Math.max(24, Math.min(activeSheet.heightMm - 90, vp.cursorMm.y || 35)),
            }
          : { x: 35, y: 35 };
      const tbl = parseExcelClipboardToCustomTable(raw, activeSheet.id, originMm, "Pasted Table");
      if (!tbl) return;
      docStore.upsertCustomTable(tbl);
      if (vp.workspaceMode !== "sheet") vp.setWorkspaceMode("sheet", activeSheet.id);
      vp.setSelection({ kind: "custom_table", id: tbl.id });
      vp.setStatusMessage(`Pasted table "${tbl.title}" (${tbl.rows.length} rows × ${tbl.columns.length} cols)`);
      scheduleRender();
    };
    window.addEventListener("paste", onPaste);

    const onNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      const vp = useViewportStore.getState();
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left - rect.width * 0.5;
      const sy = rect.height * 0.5 - (e.clientY - rect.top);
      const beforeX = vp.cameraCenterXMm + sx / vp.pxPerMm;
      const beforeY = vp.cameraCenterYMm + sy / vp.pxPerMm;
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      const nextPxPerMm = Math.max(1e-5, Math.min(200, vp.pxPerMm * factor));
      vp.setCamera(beforeX - sx / nextPxPerMm, beforeY - sy / nextPxPerMm, nextPxPerMm);
    };
    canvas.addEventListener("wheel", onNativeWheel, { passive: false });

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cw = canvas.clientWidth;
      const ch = canvas.clientHeight;
      setViewportSize({ width: cw, height: ch });
      const w = Math.max(1, Math.floor(cw * dpr));
      const h = Math.max(1, Math.floor(ch * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      scheduleRender();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    if (geometryStore.getSnapshot().segmentCount === 0) {
      geometryStore.loadDemoFacilityFloorplan(useDocumentStore.getState().doc.activeViewId);
    } else {
      syncGeometry();
    }

    if (useViewportStore.getState().workspaceMode === "sheet") {
      fitSheetNow();
    }

    return () => {
      disposed = true;
      scheduleRenderRef.current = () => {};
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("paste", onPaste);
      canvas.removeEventListener("wheel", onNativeWheel);
      if (renderRafId !== 0) cancelAnimationFrame(renderRafId);
      if (snapRafRef.current !== 0) {
        cancelAnimationFrame(snapRafRef.current);
        snapRafRef.current = 0;
      }
      ro.disconnect();
      unsubGeo();
      unsubDoc();
      unsubVp();
      renderer.dispose();
      rendererRef.current = null;
    };
  }, []);

  const screenToCameraMm = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const vp = useViewportStore.getState();
    const sx = clientX - rect.left - rect.width * 0.5;
    const sy = rect.height * 0.5 - (clientY - rect.top);
    return {
      x: vp.cameraCenterXMm + sx / vp.pxPerMm,
      y: vp.cameraCenterYMm + sy / vp.pxPerMm,
      localX: clientX - rect.left,
      localY: clientY - rect.top,
    };
  };

  const applyGridAndOrtho = (
    pt: { x: number; y: number },
    shiftKey: boolean,
    isSheetSpace: boolean,
    viewRotDeg = 0
  ): { x: number; y: number } => {
    const vp = useViewportStore.getState();
    let x = pt.x;
    let y = pt.y;
    if (vp.gridSnapEnabled) {
      const step = isSheetSpace ? vp.gridSpacingMm : vp.gridSpacingMm * 100;
      x = Math.round(x / step) * step;
      y = Math.round(y / step) * step;
    }
    if ((vp.orthoEnabled || shiftKey) && lastDrawAnchorRef.current) {
      const a = lastDrawAnchorRef.current;
      if (!isSheetSpace && Math.abs(viewRotDeg) > 1e-6) {
        const rad = (viewRotDeg * Math.PI) / 180;
        const c = Math.cos(rad);
        const s = Math.sin(rad);
        const dx = x - a.x;
        const dy = y - a.y;
        let rx = dx * c - dy * s;
        let ry = dx * s + dy * c;
        if (Math.abs(rx) >= Math.abs(ry)) ry = 0;
        else rx = 0;
        x = a.x + rx * c + ry * s;
        y = a.y - rx * s + ry * c;
      } else {
        if (Math.abs(x - a.x) >= Math.abs(y - a.y)) y = a.y;
        else x = a.x;
      }
    }
    return { x, y };
  };

  const screenToModelMm = (clientX: number, clientY: number, viewIdOverride?: number | null) => {
    const camPt = screenToCameraMm(clientX, clientY);
    const vp = useViewportStore.getState();
    const doc = useDocumentStore.getState().doc;
    if (vp.workspaceMode !== "sheet") {
      const vid = viewIdOverride ?? doc.activeViewId;
      const activeView = doc.views.find((v) => v.id === vid) ?? doc.views[0];
      const rotDeg = activeView?.rotationDeg ?? 0;
      if (Math.abs(rotDeg) > 1e-6) {
        const snap = geometryStore.getViewSnapshot(activeView?.id ?? vid) ?? geometryStore.getSnapshot();
        const pivot = getViewPivotMm(activeView, snap.bbox2d);
        const modelPt = rotatePointAround({ x: camPt.x, y: camPt.y }, pivot, -rotDeg);
        return { ...camPt, x: modelPt.x, y: modelPt.y, sheetX: camPt.x, sheetY: camPt.y, effScale: 1 };
      }
      return { ...camPt, sheetX: camPt.x, sheetY: camPt.y, effScale: 1 };
    }
    const vid = viewIdOverride ?? lockedToolViewIdRef.current ?? doc.activeViewId;
    const ctx = getActiveSheetContext(geometryStore.getViewSnapshot(vid)?.bbox2d ?? geometryStore.getSnapshot().bbox2d, vid);
    if (!ctx) return { ...camPt, sheetX: camPt.x, sheetY: camPt.y, effScale: 1 };
    const s = Math.max(ctx.vt.scale, 1e-6);
    const modelPt = sheetToModelPoint(
      { x: camPt.x, y: camPt.y },
      ctx.vt,
      ctx.vt.rotCenterMm ?? { x: 0, y: 0 },
      ctx.vt.rotationDeg ?? 0
    );
    return {
      x: modelPt.x,
      y: modelPt.y,
      sheetX: camPt.x,
      sheetY: camPt.y,
      localX: camPt.localX,
      localY: camPt.localY,
      effScale: s,
    };
  };

  const resolvePointerTarget = (
    clientX: number,
    clientY: number,
    shiftKey: boolean,
    explicitViewId?: number | null
  ) => {
    const vp = useViewportStore.getState();
    const doc = useDocumentStore.getState().doc;
    const camPt = screenToCameraMm(clientX, clientY);
    const isSheetSpace =
      SHEET_SPACE_TOOLS.has(vp.activeTool) ||
      (vp.activeTool === "sketch_hatch" && hatchSheetModeRef.current);
    const isDrawingTool = vp.activeTool !== "select" && vp.activeTool !== "pan";

    let hitView: DrawingView | null = null;
    let targetViewId: number | null = explicitViewId !== undefined ? explicitViewId : lockedToolViewIdRef.current;
    let outsideAnyViewOnSheet = false;

    if (vp.workspaceMode === "sheet") {
      hitView = findViewAtSheetPoint({ x: camPt.x, y: camPt.y });
      if (targetViewId === null && isDrawingTool && !isSheetSpace) {
        if (hitView) {
          targetViewId = hitView.id;
        } else {
          outsideAnyViewOnSheet = true;
        }
      }
    }

    const effectiveViewId = targetViewId ?? doc.activeViewId;
    const effView = doc.views.find((v) => v.id === effectiveViewId) ?? doc.views[0];
    const viewRotDeg = effView?.rotationDeg ?? 0;
    const pt = screenToModelMm(clientX, clientY, effectiveViewId);

    const isSelectOrPan = vp.activeTool === "select" || vp.activeTool === "pan";
    const rawTarget = isSheetSpace ? { x: pt.sheetX, y: pt.sheetY } : { x: pt.x, y: pt.y };

    if (isSelectOrPan) {
      return {
        camPt,
        hitView,
        targetViewId,
        effectiveViewId,
        pt,
        snap: null,
        snapViewId: null,
        effectivePt: rawTarget,
        isSheetSpace,
      };
    }

    const enabled = new Set<number>(
      Object.values(doc.layers)
        .filter((l) => l.visible && !l.frozen)
        .map((l) => l.id)
    );
    const combinedHiddenIds =
      effView?.hiddenNodeIds && effView.hiddenNodeIds.length > 0
        ? [...doc.hiddenNodeIds, ...effView.hiddenNodeIds]
        : doc.hiddenNodeIds;
    const hiddenEntityIds = new Set<number>(
      expandHiddenNodes(doc.xcafNodes, combinedHiddenIds)
    );

    let snap: SnapCandidate | null = null;
    let snapViewId: number | null = null;
    if (
      !isSheetSpace &&
      vp.snapEnabled &&
      vp.pendingViewPlacement === null &&
      !outsideAnyViewOnSheet &&
      effView
    ) {
      const tolMm = 12 / Math.max(vp.pxPerMm * pt.effScale, 1e-6);
      const snapIdx = getSpatialIndexForView(
        effView.id,
        geometryStore.getViewSnapshot(effView.id)
      );
      const viewSketches = doc.sketchEntities.filter(
        (sk) => (sk.viewId ?? doc.activeViewId) === effView.id
      );
      snap = snapIdx.findSnap({ x: pt.x, y: pt.y }, tolMm, enabled, {
        hiddenEntityIds,
        osnapModes: vp.osnapModes,
        sketchEntities: viewSketches,
      });
      if (snap) snapViewId = effView.id;
    }

    const effectivePt =
      !isSheetSpace && snap ? snap.pointMm : applyGridAndOrtho(rawTarget, shiftKey, isSheetSpace, viewRotDeg);

    return { camPt, hitView, targetViewId, effectiveViewId, pt, snap, snapViewId, effectivePt, isSheetSpace };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    setContextMenu(null);
    const vp = useViewportStore.getState();

    if (e.button === 2 && (vp.activeTool === "select" || vp.activeTool === "pan")) {
      return;
    }

    if (e.button === 1 || (e.button === 0 && vp.activeTool === "pan")) {
      panDragRef.current = {
        active: true,
        startX: e.clientX,
        startY: e.clientY,
        camX: vp.cameraCenterXMm,
        camY: vp.cameraCenterYMm,
      };
      setIsPanning(true);
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    if (vp.titleBlockEditMode) {
      if (e.button === 0) {
        setEditingTitleBlockFieldIndex(null);
      }
      return;
    }

    const isSheetSpace = SHEET_SPACE_TOOLS.has(vp.activeTool);
    let clickViewId: number | undefined;
    if (e.button === 0 && vp.workspaceMode === "sheet" && !vp.pendingViewPlacement) {
      const camPt = screenToCameraMm(e.clientX, e.clientY);
      const hitView = findViewAtSheetPoint({ x: camPt.x, y: camPt.y });
      const docStore = useDocumentStore.getState();
      if (vp.activeTool === "sketch_hatch" && !lockedToolViewIdRef.current && !hatchSheetModeRef.current) {
        if (hitView) {
          hatchSheetModeRef.current = false;
          if (hitView.id !== docStore.doc.activeViewId) {
            docStore.setActiveView(hitView.id);
            geometryStore.setActiveViewId(hitView.id);
          }
          lockedToolViewIdRef.current = hitView.id;
          setToolTargetViewId(hitView.id);
          clickViewId = hitView.id;
        } else {
          // Clicking outside any view (or on an empty sheet) starts a sheet-space hatch
          hatchSheetModeRef.current = true;
          lockedToolViewIdRef.current = null;
          setToolTargetViewId(null);
        }
      } else if (hitView && (vp.activeTool === "select" || (!lockedToolViewIdRef.current && !isSheetSpace && !hatchSheetModeRef.current))) {
        if (hitView.id !== docStore.doc.activeViewId) {
          docStore.setActiveView(hitView.id);
          geometryStore.setActiveViewId(hitView.id);
        }
        if (vp.activeTool !== "select" && !isSheetSpace) {
          lockedToolViewIdRef.current = hitView.id;
          setToolTargetViewId(hitView.id);
        }
        clickViewId = hitView.id;
      } else if (!hitView && vp.activeTool === "select") {
        vp.clearSelection();
        setPreviewAnnotations((prev) => (prev.length === 0 ? prev : []));
        scheduleRenderRef.current();
        return;
      } else if (vp.activeTool !== "select" && !isSheetSpace && !lockedToolViewIdRef.current && !hatchSheetModeRef.current) {
        lockedToolViewIdRef.current = docStore.doc.activeViewId;
        setToolTargetViewId(docStore.doc.activeViewId);
        clickViewId = docStore.doc.activeViewId;
      }
    }

    const resolved = resolvePointerTarget(e.clientX, e.clientY, e.shiftKey, clickViewId);
    vp.setCursorMm(resolved.effectivePt, resolved.snap, resolved.snapViewId);

    lastDrawAnchorRef.current = { x: resolved.effectivePt.x, y: resolved.effectivePt.y };
    const tool = toolRegistry.get(vp.activeTool);
    tool.onPointerDown?.(
      {
        worldMm: resolved.effectivePt,
        sheetMm: { x: resolved.pt.sheetX, y: resolved.pt.sheetY },
        inSheetSpace: resolved.isSheetSpace,
        screenX: resolved.pt.localX,
        screenY: resolved.pt.localY,
        button: e.button,
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
      },
      buildToolContext()
    );
    const nextOverlay = tool.getOverlaySegments?.() ?? [];
    const nextPreview = tool.getPreviewAnnotations?.() ?? [];
    if (
      nextOverlay.length === 0 &&
      nextPreview.length === 0 &&
      !useViewportStore.getState().pendingViewPlacement
    ) {
      lockedToolViewIdRef.current = null;
      hatchSheetModeRef.current = false;
      setToolTargetViewId(null);
    }
    setPreviewAnnotations((prev) => (prev.length === 0 && nextPreview.length === 0 ? prev : nextPreview));
    scheduleRenderRef.current();
  };

  const flushPointerMove = () => {
    snapRafRef.current = 0;
    const ev = pendingPointerRef.current;
    pendingPointerRef.current = null;
    if (!ev || !canvasRef.current || panDragRef.current.active) return;

    const vp = useViewportStore.getState();
    if (vp.titleBlockEditMode) return;
    const resolved = resolvePointerTarget(ev.clientX, ev.clientY, ev.shiftKey);

    if (vp.workspaceMode === "sheet") {
      const hitId = resolved.hitView?.id ?? null;
      if (hitId !== hoveredViewIdRef.current) {
        hoveredViewIdRef.current = hitId;
        vp.setHoveredViewId(hitId);
      }
      if (vp.activeTool !== "select" && vp.activeTool !== "pan" && !resolved.isSheetSpace) {
        const nextTarget = lockedToolViewIdRef.current ?? hitId;
        setToolTargetViewId((prev) => (prev === nextTarget ? prev : nextTarget));
      }
    } else if (hoveredViewIdRef.current !== null) {
      hoveredViewIdRef.current = null;
      vp.setHoveredViewId(null);
    }

    vp.setCursorMm(resolved.effectivePt, resolved.snap, resolved.snapViewId);

    const tool = toolRegistry.get(vp.activeTool);
    tool.onPointerMove?.(
      {
        worldMm: resolved.effectivePt,
        sheetMm: { x: resolved.pt.sheetX, y: resolved.pt.sheetY },
        inSheetSpace: resolved.isSheetSpace,
        screenX: resolved.pt.localX,
        screenY: resolved.pt.localY,
        button: ev.button,
        shiftKey: ev.shiftKey,
        ctrlKey: ev.ctrlKey,
        metaKey: ev.metaKey,
      },
      buildToolContext()
    );
    if (vp.activeTool !== "select" && vp.activeTool !== "pan") {
      const nextPreview = tool.getPreviewAnnotations?.() ?? [];
      setPreviewAnnotations(nextPreview);
      scheduleRenderRef.current();
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const vp = useViewportStore.getState();
    if (panDragRef.current.active) {
      const dxPx = e.clientX - panDragRef.current.startX;
      const dyPx = e.clientY - panDragRef.current.startY;
      vp.setCamera(
        panDragRef.current.camX - dxPx / vp.pxPerMm,
        panDragRef.current.camY + dyPx / vp.pxPerMm,
        vp.pxPerMm
      );
      return;
    }

    pendingPointerRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      button: e.button,
      shiftKey: e.shiftKey,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
    };
    if (snapRafRef.current === 0) {
      snapRafRef.current = requestAnimationFrame(flushPointerMove);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (panDragRef.current.active) {
      panDragRef.current.active = false;
      setIsPanning(false);
      e.currentTarget.releasePointerCapture(e.pointerId);
      return;
    }
    const vp = useViewportStore.getState();
    const resolved = resolvePointerTarget(e.clientX, e.clientY, e.shiftKey);
    vp.setCursorMm(resolved.effectivePt, resolved.snap, resolved.snapViewId);
    const tool = toolRegistry.get(vp.activeTool);
    tool.onPointerUp?.(
      {
        worldMm: resolved.effectivePt,
        sheetMm: { x: resolved.pt.sheetX, y: resolved.pt.sheetY },
        inSheetSpace: resolved.isSheetSpace,
        screenX: resolved.pt.localX,
        screenY: resolved.pt.localY,
        button: e.button,
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
      },
      buildToolContext()
    );
    setPreviewAnnotations(tool.getPreviewAnnotations?.() ?? []);
    scheduleRenderRef.current();
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const vp = useViewportStore.getState();
    if (vp.titleBlockEditMode) return;
    const resolved = resolvePointerTarget(e.clientX, e.clientY, e.shiftKey);
    if (vp.workspaceMode === "sheet" && vp.activeTool === "select") {
      if (resolved.hitView) {
        onEditView?.(resolved.hitView.id);
        return;
      }
    }
    vp.setCursorMm(resolved.effectivePt, resolved.snap, resolved.snapViewId);
    const tool = toolRegistry.get(vp.activeTool);
    tool.onDoubleClick?.(
      {
        worldMm: resolved.effectivePt,
        sheetMm: { x: resolved.pt.sheetX, y: resolved.pt.sheetY },
        inSheetSpace: resolved.isSheetSpace,
        screenX: resolved.pt.localX,
        screenY: resolved.pt.localY,
        button: e.button,
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
      },
      buildToolContext()
    );
    const nextOverlay = tool.getOverlaySegments?.() ?? [];
    const nextPreview = tool.getPreviewAnnotations?.() ?? [];
    if (
      nextOverlay.length === 0 &&
      nextPreview.length === 0 &&
      !useViewportStore.getState().pendingViewPlacement
    ) {
      lockedToolViewIdRef.current = null;
      hatchSheetModeRef.current = false;
      setToolTargetViewId(null);
    }
    setPreviewAnnotations(nextPreview);
    scheduleRenderRef.current();
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const vp = useViewportStore.getState();
    if (vp.titleBlockEditMode) return;
    const tool = toolRegistry.get(vp.activeTool);
    const midStroke =
      vp.pendingViewPlacement !== null ||
      vp.activeTool === "projected_view" ||
      (vp.activeTool === "section_view" && (tool.getOverlaySegments?.().length ?? 0) > 0) ||
      (vp.activeTool === "sketch_hatch" && (tool.getPreviewAnnotations?.().length ?? 0) > 0);
    if (midStroke) return;

    const docStore = useDocumentStore.getState();
    const camPt = screenToCameraMm(e.clientX, e.clientY);
    const hitView =
      vp.workspaceMode === "sheet"
        ? findViewAtSheetPoint({ x: camPt.x, y: camPt.y })
        : docStore.doc.views.find((v) => v.id === docStore.doc.activeViewId) ?? null;

    if (hitView) {
      if (hitView.id !== docStore.doc.activeViewId) {
        docStore.setActiveView(hitView.id);
        geometryStore.setActiveViewId(hitView.id);
      }
      const pt = screenToModelMm(e.clientX, e.clientY, hitView.id);
      const enabled = new Set<number>(
        Object.values(docStore.doc.layers)
          .filter((l) => l.visible && !l.frozen)
          .map((l) => l.id)
      );
      const combinedHiddenIds =
        hitView.hiddenNodeIds && hitView.hiddenNodeIds.length > 0
          ? [...docStore.doc.hiddenNodeIds, ...hitView.hiddenNodeIds]
          : docStore.doc.hiddenNodeIds;
      const hiddenExpanded = new Set<number>(
        expandHiddenNodes(docStore.doc.xcafNodes, combinedHiddenIds)
      );
      const tolMm = 10 / Math.max(vp.pxPerMm * pt.effScale, 1e-6);
      const hitIdx = getSpatialIndexForView(
        hitView.id,
        geometryStore.getViewSnapshot(hitView.id)
      );
      const hitNode = hitIdx.hitTest({ x: pt.x, y: pt.y }, tolMm, enabled, hiddenExpanded);
      if (hitNode !== null) {
        vp.setSelectedEntityId(hitNode);
        vp.setHighlightedNodeIds([]);
        setContextMenu({
          x: e.clientX,
          y: e.clientY,
          target: { kind: "part", nodeId: hitNode, viewId: hitView.id },
        });
        return;
      }
      if (vp.workspaceMode === "sheet") {
        setContextMenu({
          x: e.clientX,
          y: e.clientY,
          target: { kind: "view", viewId: hitView.id },
        });
        return;
      }
    }

    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      target: { kind: "sheet", sheetPtMm: { x: camPt.x, y: camPt.y } },
    });
  };

  const cursorClass = isPanning
    ? "cursor-grabbing"
    : activeTool === "pan"
    ? "cursor-grab"
    : activeTool === "select"
    ? "cursor-default"
    : "cursor-crosshair";

  return (
    <div className="viewport-stage" onContextMenu={handleContextMenu}>
      <canvas
        ref={canvasRef}
        className={`cad-canvas ${cursorClass}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onDoubleClick={handleDoubleClick}
      />
      <VectorOverlayLayer
        widthPx={viewportSize.width}
        heightPx={viewportSize.height}
        previewAnnotations={previewAnnotations}
        toolTargetViewId={toolTargetViewId}
        modelBbox2d={modelBbox2d}
        onDoubleClickTitleBlock={onOpenTitleBlockModal}
        onEditView={onEditView}
        onEditTable={onEditTable}
      />
      {contextMenu && (
        <CanvasContextMenu
          request={contextMenu}
          onClose={() => setContextMenu(null)}
          onEditView={onEditView}
          onOpenBaseViewDialog={onOpenBaseViewDialog}
          onPasteExcelTable={onPasteExcelTable}
          onFitSheet={() => {
            const doc = useDocumentStore.getState().doc;
            const sheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
            const canvas = canvasRef.current;
            if (sheet && canvas && canvas.clientWidth > 0 && canvas.clientHeight > 0) {
              useViewportStore
                .getState()
                .fitBounds([0, 0, sheet.widthMm, sheet.heightMm], canvas.clientWidth, canvas.clientHeight);
            }
          }}
        />
      )}
      {hud}
      {workspaceMode === "sheet" && titleBlockEditMode && activeSheet && (
        <div className="tb-edit-banner" role="region" aria-label="Editing Title Block">
          <span className="tb-edit-banner-badge">Editing Title Block</span>
          <span className="tb-edit-banner-hint">
            Click any field to edit · Drag handle to move
          </span>
          <button
            type="button"
            className="btn btn-mini"
            disabled={
              Math.abs(activeSheet.titleBlock.offsetXMm ?? 0) < 0.01 &&
              Math.abs(activeSheet.titleBlock.offsetYMm ?? 0) < 0.01
            }
            onClick={() => updateTitleBlock(activeSheet.id, { offsetXMm: 0, offsetYMm: 0 })}
          >
            Reset Position
          </button>
          {onOpenTitleBlockModal && (
            <button
              type="button"
              className="btn btn-mini"
              onClick={() => {
                exitTitleBlockEditMode();
                onOpenTitleBlockModal();
              }}
            >
              Title Block Studio…
            </button>
          )}
          <button
            type="button"
            className="btn primary btn-mini"
            onClick={() => exitTitleBlockEditMode()}
          >
            Finish Title Block
          </button>
        </div>
      )}
      {activeTool === "balloon" && (
        <div className="tool-mini-bar">
          <span className="mini-bar-title">Balloon</span>
          <div className="mini-seg-group">
            <button
              className={`mini-seg-btn ${balloonDraft.mode === "custom" ? "active" : ""}`}
              onClick={() => useViewportStore.getState().setBalloonDraft({ mode: "custom" })}
            >
              Custom
            </button>
            <button
              className={`mini-seg-btn ${balloonDraft.mode === "bom" ? "active" : ""}`}
              onClick={() => useViewportStore.getState().setBalloonDraft({ mode: "bom" })}
            >
              BOM
            </button>
          </div>
          {balloonDraft.mode === "custom" && (
            <>
              <label className="mini-bar-field">
                Next
                <input
                  className="mini-bar-input"
                  value={balloonDraft.nextLabel}
                  onChange={(e) =>
                    useViewportStore.getState().setBalloonDraft({ nextLabel: e.target.value })
                  }
                />
              </label>
              <label className="mini-bar-check">
                <input
                  type="checkbox"
                  checked={balloonDraft.autoIncrement}
                  onChange={(e) =>
                    useViewportStore.getState().setBalloonDraft({ autoIncrement: e.target.checked })
                  }
                />
                Auto +1
              </label>
            </>
          )}
          <select
            className="mini-bar-select"
            value={balloonDraft.shape}
            onChange={(e) =>
              useViewportStore
                .getState()
                .setBalloonDraft({ shape: e.target.value as BalloonShape })
            }
          >
            <option value="circle">Circle</option>
            <option value="split_circle">Split</option>
            <option value="hexagon">Hexagon</option>
            <option value="triangle">Triangle</option>
          </select>
          <select
            className="mini-bar-select"
            value={balloonDraft.leaderStyle}
            onChange={(e) =>
              useViewportStore
                .getState()
                .setBalloonDraft({ leaderStyle: e.target.value as "arrow" | "dot" | "none" })
            }
          >
            <option value="arrow">Arrow</option>
            <option value="dot">Dot</option>
            <option value="none">No Head</option>
          </select>
          <button
            className="btn btn-mini"
            onClick={() => {
              useViewportStore.getState().setActiveTool("select");
              useViewportStore.getState().setStatusMessage("Ready");
            }}
          >
            Done
          </button>
        </div>
      )}
      {pendingViewPlacement && (
        <div className="tool-mini-bar">
          <span className="mini-bar-title">
            Placing {pendingViewPlacement.kind.toUpperCase()} {pendingViewPlacement.label}
          </span>
          <select
            className="mini-bar-select"
            value={
              CAD_SCALE_PRESETS.find((p) => Math.abs(p.value - pendingViewPlacement.scale) < 1e-6)
                ?.value ?? ""
            }
            onChange={(e) => {
              const s = Number(e.target.value);
              if (s > 0) useViewportStore.getState().patchPendingViewPlacement({ scale: s });
            }}
          >
            <option value="">Scale</option>
            {CAD_SCALE_PRESETS.map((p) => (
              <option key={p.label} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
          <select
            className="mini-bar-select"
            value={pendingViewPlacement.displayStyle}
            onChange={(e) =>
              useViewportStore
                .getState()
                .patchPendingViewPlacement({ displayStyle: e.target.value as ViewDisplayStyle })
            }
          >
            {VIEW_DISPLAY_STYLES.map((st) => (
              <option key={st.id} value={st.id}>
                {st.label}
              </option>
            ))}
          </select>
          {pendingViewPlacement.kind === "section" && (
            <button
              className="btn btn-mini"
              onClick={() =>
                useViewportStore
                  .getState()
                  .patchPendingViewPlacement({ sectionFlip: !pendingViewPlacement.sectionFlip })
              }
            >
              Flip Arrows
            </button>
          )}
          {pendingViewPlacement.kind === "detail" && (
            <div className="mini-seg-group">
              <button
                className={`mini-seg-btn ${pendingViewPlacement.detailBoundaryStyle !== "rectangle" ? "active" : ""}`}
                onClick={() =>
                  useViewportStore
                    .getState()
                    .patchPendingViewPlacement({ detailBoundaryStyle: "circle" })
                }
              >
                Circle
              </button>
              <button
                className={`mini-seg-btn ${pendingViewPlacement.detailBoundaryStyle === "rectangle" ? "active" : ""}`}
                onClick={() =>
                  useViewportStore
                    .getState()
                    .patchPendingViewPlacement({ detailBoundaryStyle: "rectangle" })
                }
              >
                Rect
              </button>
            </div>
          )}
          <button
            className="btn btn-mini"
            onClick={() => {
              useViewportStore.getState().setPendingViewPlacement(null);
              useViewportStore.getState().setActiveTool("select");
            }}
          >
            Cancel (Esc)
          </button>
        </div>
      )}
      {activeToolHint && <div className="tool-hud-pill">{activeToolHint}</div>}
      {activeProjectionJobId !== null && (
        <div className="progress-overlay">
          <div className="progress-bar-track">
            <div
              className="progress-bar-fill"
              style={{ width: `${Math.max(4, Math.min(100, projectionProgress?.percent ?? 10))}%` }}
            />
          </div>
          <span className="progress-label">
            {projectionProgress?.message || "Projecting view…"}
          </span>
          {onCancelProjection && (
            <button className="btn danger btn-mini" onClick={onCancelProjection}>
              Cancel
            </button>
          )}
        </div>
      )}
    </div>
  );
}
