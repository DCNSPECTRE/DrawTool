import { useEffect, useState } from "react";
import {
  checkExportConverters,
  isTauriRuntime,
  openConverterExecutableDialog,
  type ExportConverterStatus,
  type ExportFormat,
} from "@/bridge/tauriBridge";
import type {
  DxfExportProfile,
  DxfExportVersion,
  PdfExportQuality,
  VectorExportDxfOptions,
  VectorExportPdfOptions,
} from "@/types/cad";

export const PDF_QUALITY_STORAGE_KEY = "drawtool.pdfExportQuality.v1";
export const DXF_PREFS_STORAGE_KEY = "drawtool.dxfExportPrefs.v1";
export const DWG_CONVERTER_PATH_STORAGE_KEY = "drawtool.dwgConverterPath.v1";

export interface ExportDialogRequest {
  format: ExportFormat;
  pdfOptions?: VectorExportPdfOptions;
  dxfOptions?: VectorExportDxfOptions;
  dwgVersion?: string;
  converterPath?: string;
}

export interface ExportDialogProps {
  open: boolean;
  initialFormat: ExportFormat;
  isBusy: boolean;
  onClose: () => void;
  onRunExport: (req: ExportDialogRequest) => void;
}

const PDF_QUALITY_PRESETS: ReadonlyArray<{
  id: PdfExportQuality;
  label: string;
  badge: string;
  description: string;
  defaultShading: boolean;
}> = [
  {
    id: "draft",
    label: "Draft",
    badge: "Smallest File",
    description: "0.1 pt precision, skips edges < 0.25 mm, caps shading at 8k tris + FlateDecode compression.",
    defaultShading: true,
  },
  {
    id: "standard",
    label: "Standard",
    badge: "Balanced (Recommended)",
    description: "0.1 pt precision, skips edges < 0.10 mm, caps shading at 25k tris + FlateDecode compression.",
    defaultShading: true,
  },
  {
    id: "high",
    label: "High",
    badge: "Print Ready",
    description: "0.01 pt precision, skips edges < 0.03 mm, caps shading at 60k tris + FlateDecode compression.",
    defaultShading: true,
  },
  {
    id: "maximum",
    label: "Maximum",
    badge: "Full Precision",
    description: "0.001 pt precision, keeps all edges, up to 120k shaded tris + lossless FlateDecode.",
    defaultShading: true,
  },
];

const DWG_VERSIONS = ["ACAD2018", "ACAD2013", "ACAD2010", "ACAD2007", "ACAD2004", "ACAD2000"];

export function loadSavedPdfQuality(): PdfExportQuality {
  if (typeof localStorage === "undefined") return "standard";
  const raw = localStorage.getItem(PDF_QUALITY_STORAGE_KEY);
  if (raw === "draft" || raw === "standard" || raw === "high" || raw === "maximum") return raw;
  return "standard";
}

export function loadSavedDxfPrefs(): { version: DxfExportVersion; profile: DxfExportProfile } {
  if (typeof localStorage === "undefined") return { version: "R2010", profile: "autocad" };
  try {
    const parsed = JSON.parse(localStorage.getItem(DXF_PREFS_STORAGE_KEY) || "{}");
    return {
      version: parsed.version === "R12" ? "R12" : "R2010",
      profile: parsed.profile === "microstation" ? "microstation" : "autocad",
    };
  } catch {
    return { version: "R2010", profile: "autocad" };
  }
}

export function loadSavedDwgConverterPath(): string {
  if (typeof localStorage === "undefined") return "";
  return localStorage.getItem(DWG_CONVERTER_PATH_STORAGE_KEY) ?? "";
}

export function loadSavedPdfOptions(): { quality: PdfExportQuality; compress: boolean; includeShading: boolean } {
  const quality = loadSavedPdfQuality();
  if (typeof localStorage === "undefined") return { quality, compress: true, includeShading: true };
  try {
    const raw = localStorage.getItem(`${PDF_QUALITY_STORAGE_KEY}_opts`);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<{ compress: boolean; includeShading: boolean }>;
      return {
        quality,
        compress: typeof parsed.compress === "boolean" ? parsed.compress : true,
        includeShading: typeof parsed.includeShading === "boolean" ? parsed.includeShading : true,
      };
    }
  } catch {
    // ignore
  }
  return { quality, compress: true, includeShading: true };
}

export function ExportDialog({
  open,
  initialFormat,
  isBusy,
  onClose,
  onRunExport,
}: ExportDialogProps) {
  const [format, setFormat] = useState<ExportFormat>(initialFormat);
  const [pdfQuality, setPdfQuality] = useState<PdfExportQuality>(() => loadSavedPdfOptions().quality);
  const [pdfCompress, setPdfCompress] = useState<boolean>(() => loadSavedPdfOptions().compress);
  const [pdfIncludeShading, setPdfIncludeShading] = useState<boolean>(() => loadSavedPdfOptions().includeShading);
  const [dxfVersion, setDxfVersion] = useState<DxfExportVersion>(() => loadSavedDxfPrefs().version);
  const [dxfProfile, setDxfProfile] = useState<DxfExportProfile>(() => loadSavedDxfPrefs().profile);
  const [dwgVersion, setDwgVersion] = useState("ACAD2018");
  const [converterPath, setConverterPath] = useState<string>(() => loadSavedDwgConverterPath());
  const [converterStatus, setConverterStatus] = useState<ExportConverterStatus | null>(null);
  const [checkingConverter, setCheckingConverter] = useState(false);

  useEffect(() => {
    if (!open) return;
    setFormat(initialFormat);
    const saved = loadSavedPdfOptions();
    setPdfQuality(saved.quality);
    setPdfCompress(saved.compress);
    setPdfIncludeShading(saved.includeShading);
  }, [open, initialFormat]);

  const refreshConverters = (pathOverride?: string) => {
    setCheckingConverter(true);
    void checkExportConverters(pathOverride ?? converterPath)
      .then((res) => setConverterStatus(res))
      .catch(() =>
        setConverterStatus({
          dwgAvailable: false,
          converterName: null,
          converterPath: null,
          supportedDwgVersions: DWG_VERSIONS,
        })
      )
      .finally(() => setCheckingConverter(false));
  };

  useEffect(() => {
    if (!open || format !== "dwg") return;
    refreshConverters();
  }, [open, format]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const persistPrefs = () => {
    if (typeof localStorage === "undefined") return;
    try {
      localStorage.setItem(PDF_QUALITY_STORAGE_KEY, pdfQuality);
      localStorage.setItem(
        `${PDF_QUALITY_STORAGE_KEY}_opts`,
        JSON.stringify({ compress: pdfCompress, includeShading: pdfIncludeShading })
      );
      localStorage.setItem(
        DXF_PREFS_STORAGE_KEY,
        JSON.stringify({ version: dxfVersion, profile: dxfProfile })
      );
      localStorage.setItem(DWG_CONVERTER_PATH_STORAGE_KEY, converterPath.trim());
    } catch {
      // Ignore storage quota issues
    }
  };

  const handleSubmit = (overrideFormat?: ExportFormat) => {
    const targetFmt = overrideFormat ?? format;
    persistPrefs();
    const req: ExportDialogRequest = {
      format: targetFmt,
      ...(targetFmt === "pdf"
        ? {
            pdfOptions: {
              quality: pdfQuality,
              compress: pdfCompress,
              includeShading: pdfIncludeShading,
            },
          }
        : {}),
      ...(targetFmt === "dxf" || targetFmt === "dwg"
        ? {
            dxfOptions: {
              version: targetFmt === "dwg" ? "R2010" : dxfVersion,
              profile: dxfProfile,
            },
          }
        : {}),
      ...(targetFmt === "dwg"
        ? {
            dwgVersion,
            converterPath: converterPath.trim() || undefined,
          }
        : {}),
    };
    onRunExport(req);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card export-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Export Drawing"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span>Export Drawing</span>
          <button type="button" className="btn-icon" onClick={onClose} aria-label="Close export dialog">
            ×
          </button>
        </div>

        <div className="modal-body export-modal-body">
          <div className="export-format-tabs" role="tablist" aria-label="Export Format">
            {(["pdf", "dxf", "dwg", "svg"] as ExportFormat[]).map((fmt) => (
              <button
                key={fmt}
                type="button"
                role="tab"
                aria-selected={format === fmt}
                className={`export-fmt-tab ${format === fmt ? "active" : ""}`}
                onClick={() => setFormat(fmt)}
              >
                {fmt.toUpperCase()}
              </button>
            ))}
          </div>

          {format === "pdf" && (
            <div className="export-section">
              <div className="tb-subhdr">PDF Quality &amp; File Size</div>
              <div className="export-quality-grid">
                {PDF_QUALITY_PRESETS.map((q) => (
                  <label
                    key={q.id}
                    className={`export-quality-card ${pdfQuality === q.id ? "active" : ""}`}
                  >
                    <input
                      type="radio"
                      name="pdf-quality"
                      value={q.id}
                      checked={pdfQuality === q.id}
                      onChange={() => setPdfQuality(q.id)}
                    />
                    <div className="export-q-content">
                      <div className="export-q-head">
                        <strong>{q.label}</strong>
                        <span className="export-q-badge">{q.badge}</span>
                      </div>
                      <span className="export-q-desc">{q.description}</span>
                    </div>
                  </label>
                ))}
              </div>
              <div className="export-checks">
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={pdfCompress}
                    onChange={(e) => setPdfCompress(e.target.checked)}
                  />
                  FlateDecode stream compression (typically cuts PDF size 75–92%)
                </label>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={pdfIncludeShading}
                    onChange={(e) => setPdfIncludeShading(e.target.checked)}
                  />
                  Include shaded fills (uncheck for ultra-compact pure linework PDFs)
                </label>
              </div>
            </div>
          )}

          {format === "dxf" && (
            <div className="export-section">
              <div className="tb-subhdr">DXF Compatibility Options</div>
              <div className="form-grid">
                <label>
                  DXF Format Version
                  <select
                    value={dxfVersion}
                    onChange={(e) => setDxfVersion(e.target.value as DxfExportVersion)}
                  >
                    <option value="R2010">DXF R2010 (AC1024) — Recommended</option>
                    <option value="R12">DXF R12 (AC1009) — Legacy / Broadest Import</option>
                  </select>
                </label>
                <label>
                  Target CAD Profile
                  <select
                    value={dxfProfile}
                    onChange={(e) => setDxfProfile(e.target.value as DxfExportProfile)}
                  >
                    <option value="autocad">AutoCAD / Inventor / Fusion</option>
                    <option value="microstation">MicroStation Compatible (V8i / CONNECT)</option>
                  </select>
                </label>
              </div>
              <div className="export-info-box">
                <strong>Zero-dependency output:</strong> Includes valid layer definitions, ACI + 24-bit TrueColor, linetypes, handles, and metric units (<code>$MEASUREMENT = 1</code>).
              </div>
            </div>
          )}

          {format === "dwg" && (
            <div className="export-section">
              <div className="tb-subhdr">AutoCAD DWG Export</div>
              <div className={`export-status-pill ${converterStatus?.dwgAvailable ? "ok" : "warn"}`}>
                {checkingConverter
                  ? "Checking installed DWG converters…"
                  : converterStatus?.dwgAvailable
                  ? `Ready: ${converterStatus.converterName} (${converterStatus.converterPath})`
                  : isTauriRuntime()
                  ? "No DWG converter found. Install the free ODA File Converter (opendesign.com) or LibreDWG dxf2dwg, or set a custom path below."
                  : "DWG conversion runs inside the desktop app using ODA File Converter or LibreDWG dxf2dwg."}
              </div>
              <div className="form-grid">
                <label>
                  DWG Version
                  <select value={dwgVersion} onChange={(e) => setDwgVersion(e.target.value)}>
                    {DWG_VERSIONS.map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Intermediate Profile
                  <select
                    value={dxfProfile}
                    onChange={(e) => setDxfProfile(e.target.value as DxfExportProfile)}
                  >
                    <option value="autocad">AutoCAD / Inventor / Fusion</option>
                    <option value="microstation">MicroStation Compatible (V8i / CONNECT)</option>
                  </select>
                </label>
                <label className="span-2">
                  Custom Converter Executable (Optional)
                  <div className="export-path-row">
                    <input
                      type="text"
                      value={converterPath}
                      placeholder="/Applications/ODAFileConverter.app/Contents/MacOS/ODAFileConverter"
                      onChange={(e) => setConverterPath(e.target.value)}
                    />
                    {isTauriRuntime() && (
                      <button
                        type="button"
                        className="btn-mini"
                        onClick={() => {
                          void openConverterExecutableDialog().then((p) => {
                            if (p) {
                              setConverterPath(p);
                              refreshConverters(p);
                            }
                          });
                        }}
                      >
                        Browse…
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-mini"
                      onClick={() => refreshConverters()}
                    >
                      Re-check
                    </button>
                  </div>
                </label>
              </div>
              {!converterStatus?.dwgAvailable && (
                <div className="export-fallback-row">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => handleSubmit("dxf")}
                  >
                    Export as DXF Instead
                  </button>
                </div>
              )}
            </div>
          )}

          {format === "svg" && (
            <div className="export-section">
              <div className="tb-subhdr">Scalable Vector Graphics (SVG)</div>
              <div className="export-info-box">
                Exports crisp 1:1 millimeter SVG vector output with sheet borders, clip paths, linetypes, shaded polygons, and editable text elements.
              </div>
            </div>
          )}

          {(format === "dxf" || format === "dwg") && (
            <div className="export-info-box subtle">
              <strong>MicroStation (.dgn) Note:</strong> Native binary <code>.dgn</code> v8 is proprietary to Bentley Systems. Bentley MicroStation V8i, CONNECT, and 2024 open <strong>DXF (MicroStation profile)</strong> and <strong>DWG</strong> directly with full Levels, colors, linetypes, and text fidelity.
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <span style={{ flex: 1 }} />
          <button
            type="button"
            className="btn primary"
            disabled={isBusy}
            onClick={() => handleSubmit()}
          >
            Export {format.toUpperCase()}…
          </button>
        </div>
      </div>
    </div>
  );
}
