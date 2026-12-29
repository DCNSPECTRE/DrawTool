import type {
  DocumentTextSettings,
  TextStyleCategory,
  TextStyleConfig,
} from "@/types/cad";

export interface EntityTextStyleOverrides {
  fontFamily?: string;
  fontSizeMm?: number;
  bold?: boolean;
  italic?: boolean;
  textColorRgba?: number;
  textStylePresetId?: string;
}

export interface ResolvedTextStyle {
  fontFamily: string;
  fontSizeMm: number;
  bold: boolean;
  italic: boolean;
  colorRgba?: number;
}

const FALLBACK_SANS = "Inter, -apple-system, BlinkMacSystemFont, sans-serif";

const FALLBACK_DEFAULTS: Record<TextStyleCategory, TextStyleConfig> = {
  general: { fontFamily: FALLBACK_SANS, fontSizeMm: 3.0, bold: false, italic: false },
  table: { fontFamily: FALLBACK_SANS, fontSizeMm: 2.2, bold: false, italic: false },
  leader: { fontFamily: FALLBACK_SANS, fontSizeMm: 2.5, bold: false, italic: false },
  dimension: {
    fontFamily: "ISOCPEUR, Bahnschrift, 'DIN Alternate', sans-serif",
    fontSizeMm: 2.5,
    bold: false,
    italic: false,
  },
  balloon: { fontFamily: FALLBACK_SANS, fontSizeMm: 3.0, bold: true, italic: false },
  titleBlock: { fontFamily: FALLBACK_SANS, fontSizeMm: 3.2, bold: false, italic: false },
};

/**
 * Resolve effective text styling with precedence:
 * entity explicit field -> entity preset -> document category default -> fallback.
 */
export function resolveEntityTextStyle(
  settings: DocumentTextSettings | undefined,
  category: TextStyleCategory,
  entity?: EntityTextStyleOverrides
): ResolvedTextStyle {
  const catDefault = settings?.defaults?.[category] ?? FALLBACK_DEFAULTS[category];
  const preset =
    entity?.textStylePresetId && settings?.presets
      ? settings.presets.find((p) => p.id === entity.textStylePresetId)?.style
      : undefined;

  const fontFamily =
    entity?.fontFamily || preset?.fontFamily || catDefault.fontFamily || FALLBACK_SANS;
  const rawSize =
    entity?.fontSizeMm ?? preset?.fontSizeMm ?? catDefault.fontSizeMm ?? 2.5;
  const fontSizeMm = Math.max(0.8, Number.isFinite(rawSize) ? rawSize : 2.5);
  const bold = entity?.bold ?? preset?.bold ?? catDefault.bold ?? false;
  const italic = entity?.italic ?? preset?.italic ?? catDefault.italic ?? false;
  const colorRgba = entity?.textColorRgba ?? preset?.colorRgba ?? catDefault.colorRgba;

  return {
    fontFamily,
    fontSizeMm,
    bold,
    italic,
    ...(colorRgba !== undefined ? { colorRgba } : {}),
  };
}

/**
 * Pack an opacity multiplier (0.05..1.0) into a packed ABGR uint32 RGBA value.
 */
export function applyRgbaOpacity(rgba: number, opacity?: number): number {
  if (opacity === undefined || opacity >= 0.999) return rgba >>> 0;
  const clamped = Math.max(0.05, Math.min(1.0, opacity));
  const baseA = (rgba >>> 24) & 0xff;
  const effA = Math.max(1, Math.min(255, Math.round((baseA > 0 ? baseA : 255) * clamped)));
  return (((rgba & 0x00ffffff) | (effA << 24)) >>> 0);
}
