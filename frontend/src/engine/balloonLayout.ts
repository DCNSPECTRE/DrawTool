import type { BalloonCallout, Point2DMm } from "@/types/cad";

export interface MagneticSnapResult {
  pointMm: Point2DMm;
  magneticLineId?: string;
  snappedAxis?: "x" | "y";
}

export function nextBalloonItemNumber(balloons: readonly BalloonCallout[]): number {
  let max = 0;
  for (const b of balloons) {
    if (b.itemNumber > max) max = b.itemNumber;
  }
  return max + 1;
}

export function snapBalloonToMagneticLine(
  candidateCenter: Point2DMm,
  existingBalloons: readonly BalloonCallout[],
  toleranceMm: number
): MagneticSnapResult {
  if (existingBalloons.length === 0 || toleranceMm <= 0) {
    return { pointMm: { x: candidateCenter.x, y: candidateCenter.y } };
  }

  let bestAxis: "x" | "y" | undefined;
  let bestDist = toleranceMm;
  let bestCoord = 0;
  let bestLineId: string | undefined;

  for (const b of existingBalloons) {
    const dy = Math.abs(candidateCenter.y - b.bubbleCenterMm.y);
    if (dy <= bestDist) {
      bestDist = dy;
      bestAxis = "y";
      bestCoord = b.bubbleCenterMm.y;
      bestLineId = b.magneticLineId ?? `mag-y-${Math.round(b.bubbleCenterMm.y)}`;
    }
    const dx = Math.abs(candidateCenter.x - b.bubbleCenterMm.x);
    if (dx <= bestDist) {
      bestDist = dx;
      bestAxis = "x";
      bestCoord = b.bubbleCenterMm.x;
      bestLineId = b.magneticLineId ?? `mag-x-${Math.round(b.bubbleCenterMm.x)}`;
    }
  }

  if (!bestAxis) {
    return { pointMm: { x: candidateCenter.x, y: candidateCenter.y } };
  }
  return bestAxis === "y"
    ? {
        pointMm: { x: candidateCenter.x, y: bestCoord },
        magneticLineId: bestLineId,
        snappedAxis: "y",
      }
    : {
        pointMm: { x: bestCoord, y: candidateCenter.y },
        magneticLineId: bestLineId,
        snappedAxis: "x",
      };
}

export interface BalloonAlignmentUpdate {
  id: string;
  bubbleCenterMm: Point2DMm;
  magneticLineId: string;
}

export function alignBalloonsMagnetically(
  balloons: readonly BalloonCallout[],
  orientation: "horizontal" | "vertical",
  anchorCoordMm?: number,
  minSpacingMm = 14,
  magneticLineId?: string
): BalloonAlignmentUpdate[] {
  if (balloons.length === 0) return [];
  const lineId = magneticLineId ?? `mag-${orientation[0]}-1`;

  if (orientation === "horizontal") {
    const y =
      anchorCoordMm ??
      balloons.reduce((acc, b) => acc + b.bubbleCenterMm.y, 0) / balloons.length;
    const sorted = [...balloons].sort((a, b) => a.bubbleCenterMm.x - b.bubbleCenterMm.x);
    let prevX = -Infinity;
    return sorted.map((b) => {
      const nextX =
        prevX === -Infinity
          ? b.bubbleCenterMm.x
          : Math.max(b.bubbleCenterMm.x, prevX + minSpacingMm);
      prevX = nextX;
      return {
        id: b.id,
        bubbleCenterMm: { x: nextX, y },
        magneticLineId: lineId,
      };
    });
  }

  const x =
    anchorCoordMm ??
    balloons.reduce((acc, b) => acc + b.bubbleCenterMm.x, 0) / balloons.length;
  const sorted = [...balloons].sort((a, b) => b.bubbleCenterMm.y - a.bubbleCenterMm.y);
  let prevY = Infinity;
  return sorted.map((b) => {
    const nextY =
      prevY === Infinity
        ? b.bubbleCenterMm.y
        : Math.min(b.bubbleCenterMm.y, prevY - minSpacingMm);
    prevY = nextY;
    return {
      id: b.id,
      bubbleCenterMm: { x, y: nextY },
      magneticLineId: lineId,
    };
  });
}

export function distributeBalloons(
  balloons: readonly BalloonCallout[],
  orientation: "horizontal" | "vertical"
): Array<{ id: string; bubbleCenterMm: Point2DMm }> {
  if (balloons.length < 3) return [];
  const sorted = [...balloons].sort((a, b) =>
    orientation === "horizontal"
      ? a.bubbleCenterMm.x - b.bubbleCenterMm.x
      : a.bubbleCenterMm.y - b.bubbleCenterMm.y
  );
  const first = sorted[0].bubbleCenterMm;
  const last = sorted[sorted.length - 1].bubbleCenterMm;
  const count = sorted.length - 1;
  return sorted.map((b, idx) => {
    const t = idx / count;
    return {
      id: b.id,
      bubbleCenterMm:
        orientation === "horizontal"
          ? { x: first.x + (last.x - first.x) * t, y: b.bubbleCenterMm.y }
          : { x: b.bubbleCenterMm.x, y: first.y + (last.y - first.y) * t },
    };
  });
}

export function generateAutoBalloons(
  bomRows: readonly import("@/types/cad").BomRow[],
  viewId: number,
  bbox2d: readonly [number, number, number, number],
  existing: readonly BalloonCallout[] = []
): BalloonCallout[] {
  if (bomRows.length === 0) return [];
  const existingNodes = new Set(existing.map((b) => b.xcafNodeId).filter((id) => id !== undefined));
  const missing = bomRows.filter((r) => !existingNodes.has(r.xcafNodeId));
  if (missing.length === 0) return [];

  const minX = bbox2d[0];
  const maxX = bbox2d[2];
  const minY = bbox2d[1];
  const maxY = bbox2d[3];
  const spanX = Math.max(maxX - minX, 100);
  const spanY = Math.max(maxY - minY, 100);
  const bubbleX = maxX + spanX * 0.16;
  const topY = maxY;
  const stepY = spanY / Math.max(1, missing.length);

  return missing.map((row, idx) => {
    const ty = topY - (idx + 0.5) * stepY;
    const tx = minX + spanX * (0.4 + 0.45 * ((idx % 3) / 2));
    return {
      id: `auto-bal-${Date.now().toString(36)}-${row.itemNumber}`,
      viewId,
      itemNumber: row.itemNumber,
      shape: "circle",
      leaderTargetMm: { x: tx, y: ty },
      bubbleCenterMm: { x: bubbleX, y: ty },
      xcafNodeId: row.xcafNodeId,
      magneticLineId: `mag-x-auto-${viewId}`,
      quantity: row.quantity,
    };
  });
}
