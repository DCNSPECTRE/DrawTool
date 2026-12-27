import type { HatchRegion, Point2DMm } from "@/types/cad";

export const MAX_HATCH_SEGMENTS = 10_000;

export interface HatchSegment {
  p0: Point2DMm;
  p1: Point2DMm;
}

function scanlinePass(
  boundary: readonly Point2DMm[],
  spacing: number,
  angleRad: number,
  out: HatchSegment[],
  cap: number,
  dashOnly = false
): void {
  if (boundary.length < 3 || spacing <= 1e-6 || out.length >= cap) return;
  const cos = Math.cos(-angleRad);
  const sin = Math.sin(-angleRad);
  const invCos = Math.cos(angleRad);
  const invSin = Math.sin(angleRad);

  const rot = boundary.map((p) => ({
    x: p.x * cos - p.y * sin,
    y: p.x * sin + p.y * cos,
  }));

  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of rot) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const spanY = maxY - minY;
  if (spanY <= 1e-6) return;

  // Enforce safe minimum spacing so pathological scale never stalls main thread
  const safeSpacing = Math.max(spacing, spanY / 400);
  const startY = Math.ceil(minY / safeSpacing) * safeSpacing;

  const xs: number[] = [];
  for (let y = startY; y < maxY && out.length < cap; y += safeSpacing) {
    xs.length = 0;
    for (let i = 0; i < rot.length; i++) {
      const a = rot[i];
      const b = rot[(i + 1) % rot.length];
      if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) {
        const t = (y - a.y) / (b.y - a.y);
        xs.push(a.x + t * (b.x - a.x));
      }
    }
    xs.sort((a, b) => a - b);

    for (let i = 0; i + 1 < xs.length && out.length < cap; i += 2) {
      const x0 = xs[i];
      const x1 = xs[i + 1];
      if (x1 - x0 <= 1e-6) continue;

      if (dashOnly) {
        const dashLen = safeSpacing * 0.6;
        const step = safeSpacing * 1.4;
        for (let dx = x0; dx < x1 && out.length < cap; dx += step) {
          const ex = Math.min(x1, dx + dashLen);
          out.push({
            p0: { x: dx * invCos - y * invSin, y: dx * invSin + y * invCos },
            p1: { x: ex * invCos - y * invSin, y: ex * invSin + y * invCos },
          });
        }
      } else {
        out.push({
          p0: { x: x0 * invCos - y * invSin, y: x0 * invSin + y * invCos },
          p1: { x: x1 * invCos - y * invSin, y: x1 * invSin + y * invCos },
        });
      }
    }
  }
}

export function generateHatchLines(
  boundary: readonly Point2DMm[],
  pattern: HatchRegion["pattern"],
  scale: number,
  angleDeg: number
): HatchSegment[] {
  if (pattern === "SOLID" || boundary.length < 3) return [];

  const baseSpacing = Math.max(0.25, 3.5 * Math.max(scale, 0.05));
  const baseRad = (angleDeg * Math.PI) / 180;
  const out: HatchSegment[] = [];

  if (pattern === "ANSI31") {
    scanlinePass(boundary, baseSpacing, baseRad, out, MAX_HATCH_SEGMENTS);
  } else if (pattern === "ANSI32") {
    scanlinePass(boundary, baseSpacing, baseRad, out, MAX_HATCH_SEGMENTS);
    scanlinePass(boundary, baseSpacing, baseRad + Math.PI * 0.5, out, MAX_HATCH_SEGMENTS);
  } else if (pattern === "ISO_STEEL") {
    // Double paired 45° lines
    scanlinePass(boundary, baseSpacing * 1.8, baseRad, out, MAX_HATCH_SEGMENTS);
    const shifted = boundary.map((p) => ({
      x: p.x - Math.sin(baseRad) * (baseSpacing * 0.35),
      y: p.y + Math.cos(baseRad) * (baseSpacing * 0.35),
    }));
    const pairSegs: HatchSegment[] = [];
    scanlinePass(shifted, baseSpacing * 1.8, baseRad, pairSegs, MAX_HATCH_SEGMENTS - out.length);
    const ox = Math.sin(baseRad) * (baseSpacing * 0.35);
    const oy = -Math.cos(baseRad) * (baseSpacing * 0.35);
    for (const s of pairSegs) {
      out.push({
        p0: { x: s.p0.x + ox, y: s.p0.y + oy },
        p1: { x: s.p1.x + ox, y: s.p1.y + oy },
      });
    }
  } else if (pattern === "CONCRETE") {
    scanlinePass(boundary, baseSpacing * 1.5, baseRad, out, MAX_HATCH_SEGMENTS, true);
    scanlinePass(
      boundary,
      baseSpacing * 1.5,
      baseRad + Math.PI * 0.5,
      out,
      MAX_HATCH_SEGMENTS,
      true
    );
  }

  return out;
}
