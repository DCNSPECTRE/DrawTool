import type { CadDocumentData } from "@/store/documentStore";

export function buildEdrawSavePayload(doc: CadDocumentData): string {
  return JSON.stringify(doc, null, 2);
}

export function deriveDefaultProjectFilename(projectName: string, ext: string): string {
  const cleanExt = ext.replace(/^\.+/, "").toLowerCase();
  const safeStem = (projectName || "drawing")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return `${safeStem || "drawing"}.${cleanExt}`;
}
