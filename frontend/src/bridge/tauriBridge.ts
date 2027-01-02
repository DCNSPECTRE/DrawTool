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

export type ExportFormat = "dxf" | "svg" | "pdf" | "dwg";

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

export interface ExportConverterStatus {
  dwgAvailable: boolean;
  converterName?: string | null;
  converterPath?: string | null;
  supportedDwgVersions: string[];
}

export interface ExportVectorParams {
  ed2dPath?: string;
  viewId?: number;
  format: ExportFormat;
  outputPath: string;
  overlayJson?: string;
  dwgVersion?: string;
  converterPath?: string;
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

function toArrayBuffer(raw: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (raw instanceof ArrayBuffer) return raw;
  return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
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

export async function loadEdrawCache(cachePath: string): Promise<ImportedModelSummary> {
  return tauriInvoke<ImportedModelSummary>("load_edraw_cache", {
    cachePath,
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
  return toArrayBuffer(raw);
}

export async function projectViewExt(params: ProjectViewParams): Promise<ProjectedViewMeta> {
  return tauriInvoke<ProjectedViewMeta>("project_view_ext", {
    params: {
      cachePath: params.cachePath,
      viewId: params.viewId,
      viewMatrix: params.viewMatrix,
      zCut: {
        enabled: params.zCut.enabled,
        zMinMm: params.zCut.zMinMm,
        zMaxMm: params.zCut.zMaxMm,
      },
      mode: params.mode ?? "FastPreview",
      sourcePath: params.sourcePath ?? null,
      metaJsonPath: params.metaJsonPath ?? null,
      hiddenNodeIds: params.hiddenNodeIds ?? [],
      sectionKind: params.sectionKind ?? 0,
      cuttingPolyline: params.cuttingPolyline ?? [],
      sectionParentMatrix: params.sectionParentMatrix ?? [],
      sectionFlip: params.sectionFlip ?? false,
      sectionDepthMm: params.sectionDepthMm ?? 0,
      detailClip: params.detailClip ? Array.from(params.detailClip) : [],
      breakAxis: params.breakAxis ?? 0,
      breakIntervals: params.breakIntervals ?? [],
      breakGapMm: params.breakGapMm ?? 5,
    },
  });
}

export async function readEd2dBinary(ed2dPath: string): Promise<ArrayBuffer> {
  const raw = await tauriInvoke<ArrayBuffer | Uint8Array>("read_ed2d_binary", {
    ed2dPath,
  });
  return toArrayBuffer(raw);
}

export async function projectViewAndReadBuffer(
  params: ProjectViewParams
): Promise<{ meta: ProjectedViewMeta; buffer: ArrayBuffer | null }> {
  const meta = await projectViewExt(params);
  if (meta.cancelled) {
    return { meta, buffer: null };
  }
  const buffer = await readEd2dBinary(meta.ed2dPath);
  return { meta, buffer };
}

export async function cancelProjection(jobId?: number): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return tauriInvoke<boolean>("cancel_projection", { jobId: jobId ?? 0 });
}

export async function openModelDialog(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    multiple: false,
    filters: [
      { name: "3D CAD Models", extensions: ["step", "stp", "iges", "igs", "gltf", "glb", "ifc"] },
      { name: "DrawTool Project", extensions: ["edraw"] },
    ],
  });
  return typeof selected === "string" ? selected : null;
}

export async function openEdrawProjectDialog(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    multiple: false,
    filters: [{ name: "DrawTool Project", extensions: ["edraw"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function openConverterExecutableDialog(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    multiple: false,
    title: "Locate ODAFileConverter or dxf2dwg executable",
  });
  return typeof selected === "string" ? selected : null;
}

export async function saveEdrawProjectDialog(defaultName?: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const { save } = await import("@tauri-apps/plugin-dialog");
  const selected = await save({
    defaultPath: defaultName ?? "drawing.edraw",
    filters: [{ name: "DrawTool Project", extensions: ["edraw"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function saveVectorExportDialog(
  format: ExportFormat,
  defaultName?: string
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const { save } = await import("@tauri-apps/plugin-dialog");
  const label =
    format === "dxf"
      ? "AutoCAD / MicroStation DXF"
      : format === "dwg"
      ? "AutoCAD Drawing (DWG)"
      : format === "svg"
      ? "SVG Vector"
      : "PDF Document";
  const selected = await save({
    defaultPath: defaultName ?? `drawing.${format}`,
    filters: [{ name: label, extensions: [format] }],
  });
  if (typeof selected !== "string") return null;
  return selected.toLowerCase().endsWith(`.${format}`) ? selected : `${selected}.${format}`;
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

export async function openEdrawProject(projectPath: string): Promise<string> {
  return tauriInvoke<string>("open_edraw_project", {
    projectPath,
  });
}

export async function checkExportConverters(
  customConverterPath?: string
): Promise<ExportConverterStatus> {
  if (!isTauriRuntime()) {
    return {
      dwgAvailable: false,
      converterName: null,
      converterPath: null,
      supportedDwgVersions: ["ACAD2018", "ACAD2013", "ACAD2010", "ACAD2007", "ACAD2004", "ACAD2000"],
    };
  }
  return tauriInvoke<ExportConverterStatus>("check_export_converters", {
    customConverterPath: customConverterPath?.trim() ? customConverterPath.trim() : null,
  });
}

export async function exportVector(params: ExportVectorParams): Promise<EngineExportInfo> {
  return tauriInvoke<EngineExportInfo>("export_vector", {
    ed2dPath: params.ed2dPath ?? null,
    viewId: params.viewId ?? null,
    format: params.format,
    outputPath: params.outputPath,
    overlayJson: params.overlayJson ?? null,
    dwgVersion: params.dwgVersion ?? null,
    converterPath: params.converterPath ?? null,
  });
}

export async function exportVectorFile(
  ed2dPath: string,
  format: ExportFormat,
  outputPath: string,
  overlayJson?: string,
  dwgOptions?: { dwgVersion?: string; converterPath?: string },
  viewId?: number
): Promise<EngineExportInfo | void> {
  if (!isTauriRuntime()) return;
  return exportVector({
    ed2dPath,
    viewId,
    format,
    outputPath,
    overlayJson,
    dwgVersion: dwgOptions?.dwgVersion,
    converterPath: dwgOptions?.converterPath,
  });
}

export async function takePendingLaunchTarget(): Promise<LaunchPayload | null> {
  if (!isTauriRuntime()) return null;
  return tauriInvoke<LaunchPayload | null>("take_pending_launch_target");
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

export async function listenForProjectionProgress(
  onProgress: (ev: ProjectionProgressEvent) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen<ProjectionProgressEvent>(
    "drawtool://projection-progress",
    (event) => {
      if (event.payload) {
        onProgress(event.payload);
      }
    }
  );
  return unlisten;
}

export async function openTitleBlockImportDialog(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    multiple: false,
    filters: [
      { name: "Title Block Templates", extensions: ["dxf", "svg", "json"] },
      { name: "DXF Drawing", extensions: ["dxf"] },
      { name: "SVG Vector", extensions: ["svg"] },
      { name: "DrawTool Template", extensions: ["json"] },
    ],
  });
  return typeof selected === "string" ? selected : null;
}

export async function openSvgLogoDialog(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    multiple: false,
    filters: [{ name: "SVG Vector Logo", extensions: ["svg"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function saveTitleBlockTemplateDialog(defaultName?: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const { save } = await import("@tauri-apps/plugin-dialog");
  const selected = await save({
    defaultPath: defaultName ?? "custom-title-block.edtb.json",
    filters: [{ name: "DrawTool Title Block Template", extensions: ["json"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export interface ProjectTemplateEntry {
  path: string;
  fileName: string;
  content: string;
}

export async function openFolderDialog(title?: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    directory: true,
    multiple: false,
    title: title ?? "Select Project Folder",
  });
  return typeof selected === "string" ? selected : null;
}

export async function saveTemplateToProjectFolder(
  projectPath: string,
  fileName: string,
  content: string
): Promise<string> {
  return tauriInvoke<string>("save_template_to_project_folder", {
    projectPath,
    fileName,
    content,
  });
}

export async function listProjectFolderTemplates(
  projectPath: string
): Promise<ProjectTemplateEntry[]> {
  if (!isTauriRuntime() || !projectPath.trim()) return [];
  return tauriInvoke<ProjectTemplateEntry[]>("list_project_folder_templates", {
    projectPath,
  });
}

export async function readTextFile(path: string): Promise<string> {
  return tauriInvoke<string>("read_text_file", { path });
}

export async function writeTextFile(path: string, content: string): Promise<void> {
  await tauriInvoke<void>("write_text_file", { path, content });
}

export async function readShadeBinary(ed2dPath: string): Promise<ArrayBuffer | null> {
  if (!isTauriRuntime() || !ed2dPath) return null;
  const { invoke } = await import("@tauri-apps/api/core");
  const result = await invoke<ArrayBuffer | Uint8Array | number[]>("read_shade_binary", {
    ed2dPath,
  });
  let buf: ArrayBuffer;
  if (result instanceof ArrayBuffer) {
    buf = result;
  } else if (result instanceof Uint8Array) {
    buf = result.buffer.slice(result.byteOffset, result.byteOffset + result.byteLength) as ArrayBuffer;
  } else if (Array.isArray(result)) {
    buf = new Uint8Array(result).buffer;
  } else {
    return null;
  }
  return buf.byteLength >= 32 ? buf : null;
}
