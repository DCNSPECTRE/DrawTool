import type { IsoLineweightMm, LayerEntry, LayerTable, XcafTreeNode } from "@/types/cad";

export type AutoLayerStrategy =
  | "smart_category"
  | "by_assembly"
  | "by_material"
  | "preserve_3d";

export const AUTO_LAYER_STRATEGIES: ReadonlyArray<{
  id: AutoLayerStrategy;
  label: string;
}> = [
  { id: "smart_category", label: "Smart Category" },
  { id: "by_assembly", label: "By Assembly" },
  { id: "by_material", label: "By Material" },
  { id: "preserve_3d", label: "Cluster 3D RGB" },
];

export interface AutoLayerResult {
  layers: LayerTable;
  nodeLayerMap: Map<number, number>;
  /** Semantic color overrides keyed by nodeId (only populated when requested) */
  nodeColorMap: Map<number, number>;
}

function rgbaToHex(rgba: number): string {
  const r = (rgba & 0xff).toString(16).padStart(2, "0");
  const g = ((rgba >>> 8) & 0xff).toString(16).padStart(2, "0");
  const b = ((rgba >>> 16) & 0xff).toString(16).padStart(2, "0");
  return `#${r}${g}${b}`.toUpperCase();
}

function hexToAbgr(hex: string): number {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  return (r | (g << 8) | (b << 16) | (0xff << 24)) >>> 0;
}

function quantizeRgb(rgba: number): number {
  const r = Math.min(255, Math.round((rgba & 0xff) / 16) * 16);
  const g = Math.min(255, Math.round(((rgba >>> 8) & 0xff) / 16) * 16);
  const b = Math.min(255, Math.round(((rgba >>> 16) & 0xff) / 16) * 16);
  return (r | (g << 8) | (b << 16) | (0xff << 24)) >>> 0;
}

function rgbDist(a: number, b: number): number {
  const dr = (a & 0xff) - (b & 0xff);
  const dg = ((a >>> 8) & 0xff) - ((b >>> 8) & 0xff);
  const db = ((a >>> 16) & 0xff) - ((b >>> 16) & 0xff);
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/**
 * Generates high-contrast, print-friendly CAD colors using golden-angle HSL spacing.
 * Lightness stays in 30%–44% so every color reads crisply on white drawing sheets.
 */
function paletteColorAt(index: number): number {
  const h = (index * 137.508 + 210) % 360;
  const s = 0.68;
  const l = index % 2 === 0 ? 0.36 : 0.43;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r1 = 0, g1 = 0, b1 = 0;
  if (h < 60) [r1, g1, b1] = [c, x, 0];
  else if (h < 120) [r1, g1, b1] = [x, c, 0];
  else if (h < 180) [r1, g1, b1] = [0, c, x];
  else if (h < 240) [r1, g1, b1] = [0, x, c];
  else if (h < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  const r = Math.round((r1 + m) * 255);
  const g = Math.round((g1 + m) * 255);
  const b = Math.round((b1 + m) * 255);
  return (r | (g << 8) | (b << 16) | (0xff << 24)) >>> 0;
}

interface SemanticRule {
  key: string;
  label: string;
  hex: string;
  lineweightMm: IsoLineweightMm;
  pattern: RegExp;
}

const SEMANTIC_RULES: readonly SemanticRule[] = [
  {
    key: "crane",
    label: "Lifting & Cranes",
    hex: "#C2410C",
    lineweightMm: 0.5,
    pattern: /\b(crane|hoist|gantry|davit|winch|sling|shackle|lifting|boom|jib|pulley)\b/i,
  },
  {
    key: "structure",
    label: "Structural Frame",
    hex: "#1E40AF",
    lineweightMm: 0.5,
    pattern: /\b(beam|column|frame|truss|girder|brace|rib|rail|channel|angle|plate|skid|base|slab|concrete|support|stanchion|corner.?casting)\b/i,
  },
  {
    key: "piping",
    label: "Piping & HVAC",
    hex: "#0F766E",
    lineweightMm: 0.35,
    pattern: /\b(pipe|piping|tube|tubing|conduit|duct|hvac|louver|louvre|vent|valve|elbow|manifold|hose|filter|fan|blower|ac\b|chiller)\b/i,
  },
  {
    key: "electrical",
    label: "Electrical & Controls",
    hex: "#6D28D9",
    lineweightMm: 0.25,
    pattern: /\b(elec|electrical|cable|wire|harness|panel|cabinet|switch|breaker|sensor|light|lamp|led|camera|control|box|junction|plc|antenna|battery|solar)\b/i,
  },
  {
    key: "equipment",
    label: "Equipment & Machinery",
    hex: "#B91C1C",
    lineweightMm: 0.35,
    pattern: /\b(pump|motor|gear|compressor|generator|tank|vessel|drum|winch|engine|unit|rack|conveyor|hopper|chute|machine|actuator|cylinder)\b/i,
  },
  {
    key: "doors",
    label: "Doors & Openings",
    hex: "#B45309",
    lineweightMm: 0.25,
    pattern: /\b(door|hatch|gate|window|latch|handle|hinge|seal|gasket|access|lid|cover)\b/i,
  },
  {
    key: "safety",
    label: "Stairs, Rails & Safety",
    hex: "#15803D",
    lineweightMm: 0.25,
    pattern: /\b(stair|ladder|rung|handrail|guardrail|rail|grating|platform|walkway|step|extinguisher|sign|beacon|safety|cage)\b/i,
  },
  {
    key: "enclosure",
    label: "Walls, Roof & Panels",
    hex: "#475569",
    lineweightMm: 0.35,
    pattern: /\b(wall|roof|floor|deck|ceiling|panel|sheet|cladding|skin|side|end|corrug|container|shell|enclosure|body|housing|casing)\b/i,
  },
  {
    key: "hardware",
    label: "Fasteners & Hardware",
    hex: "#64748B",
    lineweightMm: 0.18,
    pattern: /\b(bolt|nut|washer|screw|pin|clip|rivet|bracket|clamp|flange|stud|anchor|bearing|bush|spring|fastener)\b/i,
  },
];

function classifyMaterial(mat: string | undefined): { key: string; label: string; hex: string; lw: IsoLineweightMm } | null {
  if (!mat) return null;
  const s = mat.trim();
  if (!s) return null;
  if (/stainless|inox|304|316/i.test(s)) return { key: "mat:ss", label: "Stainless Steel", hex: "#0369A1", lw: 0.35 };
  if (/alum|6061|5052/i.test(s)) return { key: "mat:al", label: "Aluminum", hex: "#0E7490", lw: 0.35 };
  if (/copper|brass|bronze/i.test(s)) return { key: "mat:cu", label: "Copper / Brass", hex: "#B45309", lw: 0.25 };
  if (/rubber|epdm|neoprene|silicone/i.test(s)) return { key: "mat:rub", label: "Rubber / Seal", hex: "#334155", lw: 0.18 };
  if (/glass|acrylic|polycarb/i.test(s)) return { key: "mat:gls", label: "Glass / Glazing", hex: "#0284C7", lw: 0.18 };
  if (/plastic|nylon|hdpe|pvc|abs|ptfe/i.test(s)) return { key: "mat:pls", label: "Polymer / Plastic", hex: "#7C3AED", lw: 0.25 };
  if (/concrete|cement|masonry/i.test(s)) return { key: "mat:con", label: "Concrete", hex: "#64748B", lw: 0.35 };
  if (/wood|timber|plywood/i.test(s)) return { key: "mat:wd", label: "Timber / Wood", hex: "#92400E", lw: 0.25 };
  if (/steel|iron|carbon|galv|a36/i.test(s)) return { key: "mat:st", label: "Steel / Iron", hex: "#1E3A8A", lw: 0.35 };
  return { key: `mat:${s.toLowerCase()}`, label: s, hex: "", lw: 0.25 };
}

function getBaseLayer0(existingLayers?: LayerTable): LayerEntry {
  return existingLayers?.[0]
    ? { ...existingLayers[0], id: 0 }
    : {
        id: 0,
        name: "0 — Default",
        visible: true,
        frozen: false,
        locked: false,
        colorOverrideRgba: null,
        lineweightMm: 0.25,
        linetype: "Continuous",
        plottable: true,
        sourceRgbMatch: 0xffd0d5dd,
      };
}

function findTopSubAssembly(
  node: XcafTreeNode,
  nodeMap: Map<number, XcafTreeNode>
): string {
  const chain: XcafTreeNode[] = [];
  let cur: XcafTreeNode | undefined = node;
  let guard = 0;
  while (cur && guard++ < 32) {
    chain.push(cur);
    cur = cur.parentId !== null ? nodeMap.get(cur.parentId) : undefined;
  }
  // chain[last] is root assembly; chain[last-1] is top-level subsystem
  if (chain.length >= 2) return chain[chain.length - 2].name.trim() || "Assembly";
  return chain[0]?.name.trim() || "General";
}

/**
 * Generates CAD layers automatically from XCAF named layers or quantized 3D RGB colors.
 * Kept backward compatible when called with 2 args (existing unit tests rely on this grouping).
 */
export function generateAutoLayersFromXcaf(
  nodes: readonly XcafTreeNode[],
  existingLayers?: LayerTable
): AutoLayerResult {
  const layers: LayerTable = { 0: getBaseLayer0(existingLayers) };
  const nodeLayerMap = new Map<number, number>();
  const nodeColorMap = new Map<number, number>();
  const keyToLayerId = new Map<string, number>();
  let nextId = 1;

  for (const node of nodes) {
    if (node.isAssembly || node.suppressed) continue;

    const rawLayer = node.layer?.trim() ?? "";
    const hasNamedLayer = rawLayer.length > 0 && rawLayer !== "0";
    const qRgba = quantizeRgb(node.rgba || 0xffd0d5dd);
    const groupKey = hasNamedLayer ? `layer:${rawLayer}` : `rgb:${qRgba}`;

    let layerId = keyToLayerId.get(groupKey);
    if (layerId === undefined) {
      layerId = nextId++;
      keyToLayerId.set(groupKey, layerId);
      const name = hasNamedLayer ? rawLayer : `3D_${rgbaToHex(qRgba)}`;
      layers[layerId] = {
        id: layerId,
        name,
        visible: true,
        frozen: false,
        locked: false,
        colorOverrideRgba: null,
        lineweightMm: 0.25,
        linetype: "Continuous",
        plottable: true,
        sourceRgbMatch: qRgba,
        autoGenerated: true,
        description: hasNamedLayer
          ? `Auto-imported XCAF layer "${rawLayer}"`
          : `Auto-generated from 3D appearance ${rgbaToHex(qRgba)}`,
      };
    }

    nodeLayerMap.set(node.nodeId, layerId);
  }

  return { layers, nodeLayerMap, nodeColorMap };
}

/**
 * High-contrast smart CAD auto-layering & coloring engine.
 * Assigns distinct, print-friendly palette colors to LAYERS (not raw muddy per-node overrides),
 * so users can tweak any category color in one click or clear layer overrides cleanly.
 */
export function generateSmartAutoLayers(
  nodes: readonly XcafTreeNode[],
  existingLayers?: LayerTable,
  strategy: AutoLayerStrategy = "smart_category"
): AutoLayerResult {
  const layers: LayerTable = { 0: getBaseLayer0(existingLayers) };
  const nodeLayerMap = new Map<number, number>();
  const nodeColorMap = new Map<number, number>();
  const keyToLayerId = new Map<string, number>();
  const clusterCenters: Array<{ rgba: number; layerId: number }> = [];
  const nodeMap = new Map<number, XcafTreeNode>();
  for (const n of nodes) nodeMap.set(n.nodeId, n);

  let nextId = 1;
  let paletteIdx = 0;

  const ensureLayer = (
    key: string,
    name: string,
    colorRgba: number,
    lineweightMm: IsoLineweightMm,
    description: string
  ): number => {
    const existing = keyToLayerId.get(key);
    if (existing !== undefined) return existing;
    const id = nextId++;
    keyToLayerId.set(key, id);
    layers[id] = {
      id,
      name,
      visible: true,
      frozen: false,
      locked: false,
      colorOverrideRgba: colorRgba,
      lineweightMm,
      linetype: "Continuous",
      plottable: true,
      sourceRgbMatch: colorRgba,
      autoGenerated: true,
      description,
    };
    return id;
  };

  for (const node of nodes) {
    if (node.isAssembly || node.suppressed) continue;

    let layerId = 0;

    if (strategy === "preserve_3d") {
      // Perceptual RGB clustering collapses near-identical grays into clean layers
      const rawRgba = (node.rgba || 0xff94a3b8) >>> 0;
      const match = clusterCenters.find((c) => rgbDist(c.rgba, rawRgba) < 48);
      if (match) {
        layerId = match.layerId;
      } else {
        const q = quantizeRgb(rawRgba);
        const col = paletteColorAt(paletteIdx++);
        layerId = ensureLayer(
          `cluster:${clusterCenters.length}`,
          `Cluster_${clusterCenters.length + 1} (${rgbaToHex(q)})`,
          q,
          0.25,
          `Clustered 3D RGB appearance near ${rgbaToHex(q)}`
        );
        // If 3D color was very light/near-white, nudge swatch toward readable palette color
        const lum = 0.299 * (q & 0xff) + 0.587 * ((q >>> 8) & 0xff) + 0.114 * ((q >>> 16) & 0xff);
        if (lum > 215 && layers[layerId]) {
          layers[layerId].colorOverrideRgba = col;
        }
        clusterCenters.push({ rgba: rawRgba, layerId });
      }
    } else if (strategy === "by_assembly") {
      const subName = findTopSubAssembly(node, nodeMap);
      const key = `asm:${subName.toLowerCase()}`;
      const existing = keyToLayerId.get(key);
      layerId =
        existing !== undefined
          ? existing
          : ensureLayer(
              key,
              subName,
              paletteColorAt(paletteIdx++),
              0.25,
              `Grouped by sub-assembly "${subName}"`
            );
    } else if (strategy === "by_material") {
      const mc = classifyMaterial(node.material);
      if (mc) {
        const existing = keyToLayerId.get(mc.key);
        layerId =
          existing !== undefined
            ? existing
            : ensureLayer(
                mc.key,
                mc.label,
                mc.hex ? hexToAbgr(mc.hex) : paletteColorAt(paletteIdx++),
                mc.lw,
                `Grouped by material "${mc.label}"`
              );
      } else {
        const subName = findTopSubAssembly(node, nodeMap);
        const key = `asm:${subName.toLowerCase()}`;
        const existing = keyToLayerId.get(key);
        layerId =
          existing !== undefined
            ? existing
            : ensureLayer(
                key,
                subName,
                paletteColorAt(paletteIdx++),
                0.25,
                `Grouped by sub-assembly "${subName}" (no material)`
              );
      }
    } else {
      // smart_category (default): semantic engineering classification with fallback to sub-assembly
      const haystack = `${node.name} ${node.fullPath ?? ""} ${node.description ?? ""} ${node.material ?? ""}`;
      const matched = SEMANTIC_RULES.find((r) => r.pattern.test(haystack));
      if (matched) {
        layerId = ensureLayer(
          `cat:${matched.key}`,
          matched.label,
          hexToAbgr(matched.hex),
          matched.lineweightMm,
          `Semantic CAD category: ${matched.label}`
        );
      } else {
        const subName = findTopSubAssembly(node, nodeMap);
        const key = `asm:${subName.toLowerCase()}`;
        const existing = keyToLayerId.get(key);
        layerId =
          existing !== undefined
            ? existing
            : ensureLayer(
                key,
                subName,
                paletteColorAt(paletteIdx++),
                0.25,
                `Grouped by sub-assembly "${subName}"`
              );
      }
    }

    nodeLayerMap.set(node.nodeId, layerId);
  }

  return { layers, nodeLayerMap, nodeColorMap };
}
