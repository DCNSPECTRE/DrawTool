import type { ProjectionTier, XcafTreeNode, ZCutPlaneConfig } from "@/types/cad";

export interface EnginePong {
  engineVersion: string;
  occtVersion: string;
  threadCount: number;
}

export interface ImportedModelSummary {
  cachePath: string;
  sourceSha256: string;
  nodeCount: number;
  protoCount: number;
  instanceCount: number;
  edgeCount: number;
  bboxMm: number[];
  nodes: XcafTreeNode[];
  elapsedMs?: number;
}

export interface LaunchPayload {
  filePath: string;
  metaJsonPath?: string | null;
}

export type LaunchTarget = LaunchPayload;

export type ExportFormat = "dxf" | "svg" | "pdf";

export interface EngineExportInfo {
  outputPath: string;
  bytesWritten: number;
}

export type SectionProjectionKind = 0 | 1 | 2 | 3 | 4;
export type BreakAxisKind = 0 | 1 | 2;

export interface ProjectViewParams {
  cachePath: string;
  viewId: number;
  viewMatrix: number[];
  zCut: ZCutPlaneConfig;
  mode?: ProjectionTier;
  sourcePath?: string | null;
  metaJsonPath?: string | null;
  hiddenNodeIds?: number[];
  sectionKind?: SectionProjectionKind;
  cuttingPolyline?: number[];
  sectionParentMatrix?: number[];
  sectionFlip?: boolean;
  sectionDepthMm?: number;
  detailClip?: [number, number, number];
  breakAxis?: BreakAxisKind;
  breakIntervals?: number[];
  breakGapMm?: number;
}

export interface ProjectedViewMeta {
  ed2dPath: string;
  viewId: number;
  segmentCount: number;
  cutLoopsJson?: string | null;
  bbox2d: number[];
  cancelled: boolean;
  elapsedMs: number;
}

export interface ProjectionProgressEvent {
  jobId: number;
  stage: string;
  percent: number;
  message: string;
}

export interface ExportVectorParams {
  ed2dPath?: string;
  viewId?: number;
  format: ExportFormat;
  outputPath: string;
  overlayJson?: string;
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export async function pingEngine(): Promise<EnginePong> {
  if (!isTauriRuntime()) {
    return {
      engineVersion: "demo-webgl2",
      occtVersion: "browser-preview",
      threadCount: navigator.hardwareConcurrency || 4,
    };
  }
  return tauriInvoke<EnginePong>("engine_ping");
}

export async function importModelFile(
  sourcePath: string,
  metaJsonPath?: string | null
): Promise<ImportedModelSummary> {
  return tauriInvoke<ImportedModelSummary>("import_3d_model", {
    sourcePath,
    metaJsonPath: metaJsonPath ?? null,
  });
}

export async function projectViewBinary(params: ProjectViewParams): Promise<ArrayBuffer> {
  const raw = await tauriInvoke<ArrayBuffer | Uint8Array>("project_view_binary", {
    cachePath: params.cachePath,
    viewId: params.viewId,
    viewMatrix: params.viewMatrix,
    zCutEnabled: params.zCut.enabled,
    zMinMm: params.zCut.zMinMm,
    zMaxMm: params.zCut.zMaxMm,
  });
  if (raw instanceof ArrayBuffer) return raw;
  return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
}

export async function openModelDialog(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    multiple: false,
    filters: [
      { name: "3D CAD Models", extensions: ["step", "stp", "iges", "igs", "gltf", "glb"] },
      { name: "DrawTool Project", extensions: ["edraw"] },
    ],
  });
  return typeof selected === "string" ? selected : null;
}

export async function saveEdrawProject(
  projectPath: string,
  documentJson: string
): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriInvoke<void>("save_edraw_project", {
    projectPath,
    documentJson,
  });
}

export async function exportVectorFile(
  ed2dPath: string,
  format: ExportFormat,
  outputPath: string
): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriInvoke<void>("export_vector", {
    ed2dPath,
    format,
    outputPath,
  });
}

export async function listenForLaunchPayloads(
  onLaunch: (payload: LaunchPayload) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen<LaunchPayload>("drawtool://open-model", (event) => {
    if (event.payload?.filePath) {
      onLaunch(event.payload);
    }
  });
  return unlisten;
}
