import type { XcafTreeNode, ZCutPlaneConfig } from "@/types/cad";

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

export async function projectViewBinary(params: {
  cachePath: string;
  viewId: number;
  viewMatrix: number[];
  zCut: ZCutPlaneConfig;
}): Promise<ArrayBuffer> {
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
  format: "dxf" | "svg" | "pdf",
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
