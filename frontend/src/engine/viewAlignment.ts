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
  /** Sheet center of the viewport rect (for vertical/horizontal guide spans) */
  anchorCenterMm?: Point2DMm;
}

export interface ViewAlignmentResult {
  offsetMm: Point2DMm;
  alignedAxis: "x" | "y" | "both" | null;
  guideLines: AlignmentGuideLine[];
}

/**
 * Autodesk Fusion-style view alignment snapping.
 * Holding Shift temporarily disables alignment snapping so views can be freely placed.
 */
export function computeAlignedViewPosition(
  draggedView: Pick<DrawingView, "id" | "parentViewId" | "sheetId">,
  proposedOffsetMm: Point2DMm,
  allViewsOnSheet: readonly DrawingView[],
  options: ViewAlignmentOptions
): ViewAlignmentResult {
  if (options.shiftKey) {
    return {
      offsetMm: { x: proposedOffsetMm.x, y: proposedOffsetMm.y },
      alignedAxis: null,
      guideLines: [],
    };
  }

  const threshold = options.snapThresholdMm ?? 8;
  const cx = options.anchorCenterMm?.x ?? 0;
  const cy = options.anchorCenterMm?.y ?? 0;
  const guideSpanX = options.sheetWidthMm ?? 841;
  const guideSpanY = options.sheetHeightMm ?? 594;

  // Priority: parent view first, then sibling views on the same sheet, then viewport origin (0,0).
  const refs: Point2DMm[] = [];
  if (draggedView.parentViewId !== undefined) {
    const parent = allViewsOnSheet.find((v) => v.id === draggedView.parentViewId);
    if (parent) refs.push(parent.sheetOffsetMm ?? { x: 0, y: 0 });
  }
  for (const v of allViewsOnSheet) {
    if (v.id === draggedView.id || v.id === draggedView.parentViewId) continue;
    refs.push(v.sheetOffsetMm ?? { x: 0, y: 0 });
  }
  refs.push({ x: 0, y: 0 });

  let snappedX = proposedOffsetMm.x;
  let snappedY = proposedOffsetMm.y;
  let bestDx = threshold + 1;
  let bestDy = threshold + 1;
  let matchedX = false;
  let matchedY = false;

  for (const r of refs) {
    const dx = Math.abs(proposedOffsetMm.x - r.x);
    if (dx <= threshold && dx < bestDx) {
      bestDx = dx;
      snappedX = r.x;
      matchedX = true;
    }
    const dy = Math.abs(proposedOffsetMm.y - r.y);
    if (dy <= threshold && dy < bestDy) {
      bestDy = dy;
      snappedY = r.y;
      matchedY = true;
    }
  }

  const guideLines: AlignmentGuideLine[] = [];
  if (matchedX) {
    guideLines.push({
      p0: { x: cx + snappedX, y: cy - guideSpanY },
      p1: { x: cx + snappedX, y: cy + guideSpanY },
    });
  }
  if (matchedY) {
    guideLines.push({
      p0: { x: cx - guideSpanX, y: cy + snappedY },
      p1: { x: cx + guideSpanX, y: cy + snappedY },
    });
  }

  return {
    offsetMm: { x: snappedX, y: snappedY },
    alignedAxis:
      matchedX && matchedY ? "both" : matchedX ? "x" : matchedY ? "y" : null,
    guideLines,
  };
}
