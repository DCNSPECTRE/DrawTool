import type { DrawingView, Point2DMm } from "@/types/cad";

export interface AlignmentGuideLine {
  p0: Point2DMm;
  p1: Point2DMm;
}

export interface ViewAlignmentOptions {
  shiftKey: boolean;
  snapThresholdMm?: number;
  sheetWidthMm?: number;
  sheetHeightMm?: number;
}

export interface ViewAlignmentResult {
  centerMm: Point2DMm;
  alignedAxis: "x" | "y" | "both" | null;
  guideLines: AlignmentGuideLine[];
}

/**
 * Autodesk Fusion-style view center alignment snapping.
 * Holding Shift temporarily disables alignment snapping so views can be freely placed anywhere.
 */
export function computeAlignedViewPosition(
  draggedView: Pick<DrawingView, "id" | "parentViewId" | "sheetId">,
  proposedCenterMm: Point2DMm,
  viewCenters: ReadonlyArray<{ id: number; centerMm: Point2DMm }>,
  options: ViewAlignmentOptions
): ViewAlignmentResult {
  if (options.shiftKey) {
    return {
      centerMm: { x: proposedCenterMm.x, y: proposedCenterMm.y },
      alignedAxis: null,
      guideLines: [],
    };
  }

  const threshold = options.snapThresholdMm ?? 6;
  const refs: Point2DMm[] = [];
  if (draggedView.parentViewId !== undefined) {
    const parent = viewCenters.find((v) => v.id === draggedView.parentViewId);
    if (parent) refs.push(parent.centerMm);
  }
  for (const v of viewCenters) {
    if (v.id === draggedView.id || v.id === draggedView.parentViewId) continue;
    refs.push(v.centerMm);
  }

  let snappedX = proposedCenterMm.x;
  let snappedY = proposedCenterMm.y;
  let refForX: Point2DMm | null = null;
  let refForY: Point2DMm | null = null;
  let bestDx = threshold + 1e-6;
  let bestDy = threshold + 1e-6;

  for (const r of refs) {
    const dx = Math.abs(proposedCenterMm.x - r.x);
    if (dx <= threshold && dx < bestDx) {
      bestDx = dx;
      snappedX = r.x;
      refForX = r;
    }
    const dy = Math.abs(proposedCenterMm.y - r.y);
    if (dy <= threshold && dy < bestDy) {
      bestDy = dy;
      snappedY = r.y;
      refForY = r;
    }
  }

  const guideLines: AlignmentGuideLine[] = [];
  if (refForX) {
    guideLines.push({
      p0: { x: snappedX, y: Math.min(refForX.y, snappedY) - 20 },
      p1: { x: snappedX, y: Math.max(refForX.y, snappedY) + 20 },
    });
  }
  if (refForY) {
    guideLines.push({
      p0: { x: Math.min(refForY.x, snappedX) - 20, y: snappedY },
      p1: { x: Math.max(refForY.x, snappedX) + 20, y: snappedY },
    });
  }

  return {
    centerMm: { x: snappedX, y: snappedY },
    alignedAxis:
      refForX && refForY ? "both" : refForX ? "x" : refForY ? "y" : null,
    guideLines,
  };
}
