import { useState } from "react";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import {
  CAD_FONT_FAMILIES,
  type TextStyleCategory,
  type TextStylePreset,
} from "@/types/cad";

export interface TextStyleSettingsModalProps {
  open: boolean;
  onClose: () => void;
}

const CATEGORIES: ReadonlyArray<{ id: TextStyleCategory; label: string; sample: string }> = [
  { id: "general", label: "General Notes", sample: "ALL DIMENSIONS IN MM UNLESS NOTED" },
  { id: "table", label: "Tables & BOM", sample: "PN-4012 · STEEL BRACKET · QTY 4" },
  { id: "leader", label: "Leader Notes", sample: "WELD ALL AROUND — 6mm FILLET" },
  { id: "dimension", label: "Dimensions", sample: "Ø 24.0 ±0.1 THRU" },
  { id: "balloon", label: "Balloons", sample: "12" },
  { id: "titleBlock", label: "Title Block", sample: "FACILITY BAY 01 — SHEET S-101" },
];

function rgbaToHex(rgba: number | undefined): string {
  const c = rgba ?? 0xff2a170f;
  const r = (c & 0xff).toString(16).padStart(2, "0");
  const g = ((c >>> 8) & 0xff).toString(16).padStart(2, "0");
  const b = ((c >>> 16) & 0xff).toString(16).padStart(2, "0");
  return `#${r}${g}${b}`;
}

function hexToRgba(hex: string): number {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  return ((0xff << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

export function TextStyleSettingsModal({ open, onClose }: TextStyleSettingsModalProps) {
  const textSettings = useDocumentStore((s) => s.doc.textSettings);
  const updateTextStyleDefault = useDocumentStore((s) => s.updateTextStyleDefault);
  const upsertTextStylePreset = useDocumentStore((s) => s.upsertTextStylePreset);
  const deleteTextStylePreset = useDocumentStore((s) => s.deleteTextStylePreset);
  const applyTextStylePresetToCategory = useDocumentStore((s) => s.applyTextStylePresetToCategory);
  const setStatus = useViewportStore((s) => s.setStatusMessage);

  const [activeCat, setActiveCat] = useState<TextStyleCategory>("general");
  const [newPresetName, setNewPresetName] = useState("");
  const [customFontDraft, setCustomFontDraft] = useState("");

  if (!open) return null;

  const catInfo = CATEGORIES.find((c) => c.id === activeCat) ?? CATEGORIES[0];
  const curStyle = textSettings.defaults[activeCat];
  const matchedFont = CAD_FONT_FAMILIES.some((f) => f.value === curStyle.fontFamily);

  const handleSaveAsPreset = () => {
    const clean = newPresetName.trim();
    if (!clean) return;
    const preset: TextStylePreset = {
      id: `preset-${Date.now().toString(36)}`,
      name: clean,
      style: { ...curStyle },
    };
    upsertTextStylePreset(preset);
    setNewPresetName("");
    setStatus(`Saved text style preset "${clean}"`);
  };

  const handleApplyCustomFont = () => {
    const clean = customFontDraft.trim();
    if (!clean) return;
    updateTextStyleDefault(activeCat, { fontFamily: clean });
    setCustomFontDraft("");
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card text-style-modal"
        role="dialog"
        aria-label="Text Styles and Presets"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span>Text Styles — Defaults &amp; Presets</span>
          <button type="button" className="btn-icon" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <div className="text-style-layout">
          <aside className="text-style-cats">
            <div className="dialog-section-label">Categories</div>
            {CATEGORIES.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`text-style-cat-btn ${activeCat === c.id ? "active" : ""}`}
                onClick={() => setActiveCat(c.id)}
              >
                <span>{c.label}</span>
                <span className="muted-hint">{textSettings.defaults[c.id].fontSizeMm.toFixed(1)}mm</span>
              </button>
            ))}
          </aside>

          <section className="text-style-editor">
            <div className="dialog-section-label">Default Style: {catInfo.label}</div>

            <div className="dialog-row-2">
              <label className="dialog-field grow">
                <span>Font Family</span>
                <select
                  value={matchedFont ? curStyle.fontFamily : "__custom__"}
                  onChange={(e) => {
                    if (e.target.value !== "__custom__") {
                      updateTextStyleDefault(activeCat, { fontFamily: e.target.value });
                    }
                  }}
                >
                  {CAD_FONT_FAMILIES.map((f) => (
                    <option key={f.value} value={f.value}>
                      {f.label}
                    </option>
                  ))}
                  {!matchedFont && (
                    <option value="__custom__">Custom: {curStyle.fontFamily}</option>
                  )}
                </select>
              </label>

              <label className="dialog-field small">
                <span>Size (mm)</span>
                <input
                  type="number"
                  step={0.1}
                  min={0.8}
                  max={24}
                  value={curStyle.fontSizeMm}
                  onChange={(e) =>
                    updateTextStyleDefault(activeCat, {
                      fontSizeMm: Math.max(0.8, Number(e.target.value) || 2.5),
                    })
                  }
                />
              </label>
            </div>

            <div className="dialog-row-2">
              <div className="dialog-field grow">
                <span>Custom Font Name (Optional)</span>
                <div className="inline-input-row">
                  <input
                    placeholder="e.g. 'Roboto Mono', monospace"
                    value={customFontDraft}
                    onChange={(e) => setCustomFontDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleApplyCustomFont();
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-mini"
                    disabled={!customFontDraft.trim()}
                    onClick={handleApplyCustomFont}
                  >
                    Use
                  </button>
                </div>
              </div>

              <div className="dialog-field small">
                <span>Style &amp; Color</span>
                <div className="style-toggle-row">
                  <button
                    type="button"
                    className={`style-toggle-btn ${curStyle.bold ? "active" : ""}`}
                    title="Bold"
                    onClick={() => updateTextStyleDefault(activeCat, { bold: !curStyle.bold })}
                  >
                    <strong>B</strong>
                  </button>
                  <button
                    type="button"
                    className={`style-toggle-btn ${curStyle.italic ? "active" : ""}`}
                    title="Italic"
                    onClick={() => updateTextStyleDefault(activeCat, { italic: !curStyle.italic })}
                  >
                    <em>I</em>
                  </button>
                  <input
                    type="color"
                    className="ctx-color-input"
                    value={rgbaToHex(curStyle.colorRgba)}
                    onChange={(e) =>
                      updateTextStyleDefault(activeCat, { colorRgba: hexToRgba(e.target.value) })
                    }
                    title="Default text color"
                  />
                </div>
              </div>
            </div>

            <div className="text-style-preview">
              <span className="muted-hint">Live Preview</span>
              <div
                className="text-style-preview-sample"
                style={{
                  fontFamily: curStyle.fontFamily,
                  fontSize: `${Math.max(10, Math.min(28, curStyle.fontSizeMm * 4.2))}px`,
                  fontWeight: curStyle.bold ? 700 : 400,
                  fontStyle: curStyle.italic ? "italic" : "normal",
                  color: rgbaToHex(curStyle.colorRgba),
                }}
              >
                {catInfo.sample}
              </div>
            </div>

            <div className="text-style-presets-section">
              <div className="dialog-section-label">Reusable Presets ({textSettings.presets.length})</div>
              <div className="preset-save-row">
                <input
                  placeholder="New preset name (e.g. Site Callout Large)…"
                  value={newPresetName}
                  onChange={(e) => setNewPresetName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleSaveAsPreset();
                  }}
                />
                <button
                  type="button"
                  className="btn btn-primary btn-mini"
                  disabled={!newPresetName.trim()}
                  onClick={handleSaveAsPreset}
                >
                  Save Current as Preset
                </button>
              </div>
              <div className="preset-list">
                {textSettings.presets.map((p) => (
                  <div key={p.id} className="preset-row">
                    <div className="preset-info">
                      <span
                        className="preset-name"
                        style={{
                          fontFamily: p.style.fontFamily,
                          fontWeight: p.style.bold ? 700 : 500,
                          fontStyle: p.style.italic ? "italic" : "normal",
                          color: rgbaToHex(p.style.colorRgba),
                        }}
                      >
                        {p.name}
                      </span>
                      <span className="muted-hint">
                        {p.style.fontSizeMm.toFixed(1)}mm · {p.style.fontFamily.split(",")[0].replace(/['"]/g, "")}
                      </span>
                    </div>
                    <div className="panel-actions">
                      <button
                        type="button"
                        className="btn-mini"
                        onClick={() => {
                          applyTextStylePresetToCategory(p.id, activeCat);
                          setStatus(`Applied preset "${p.name}" to ${catInfo.label}`);
                        }}
                      >
                        Apply
                      </button>
                      <button
                        type="button"
                        className="btn-mini danger"
                        onClick={() => deleteTextStylePreset(p.id)}
                        title="Delete preset"
                      >
                        ×
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </section>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
