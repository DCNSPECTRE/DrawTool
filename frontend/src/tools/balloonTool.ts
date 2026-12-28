import { nextBalloonItemNumber, snapBalloonToMagneticLine } from "@/engine/balloonLayout";
import { buildBomWithNodeIndex } from "@/engine/bomGenerator";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";
import type { BalloonCallout, BalloonShape, Point2DMm } from "@/types/cad";
import type {
  ICadTool,
  KeyEventInfo,
  PointerEventMm,
  ToolContext,
  ToolOverlaySegment,
  ToolPreviewAnnotation,
} from "@/types/tools";

let balloonIdCounter = 1;
function makeBalloonId(): string {
  return `bal-${Date.now().toString(36)}-${(balloonIdCounter++).toString(36)}`;
}

export interface BalloonToolOptions {
  shape?: BalloonShape;
  getExistingBalloons?: () => readonly BalloonCallout[];
  resolveNodeBomInfo?: (nodeId: number) => { itemNumber: number; quantity?: number } | null;
}

export class BalloonTool implements ICadTool {
  readonly id = "balloon" as const;
  readonly label = "Balloon";
  readonly shortcut = "B";

  private targetPt: Point2DMm | null = null;
  private targetNodeId: number | undefined;
  private resolvedItemNumber = 1;
  private resolvedCustomLabel: string | undefined;
  private resolvedQuantity: number | undefined;
  private currentBubble: Point2DMm | null = null;
  private snappedLineId: string | undefined;
  private readonly shape: BalloonShape;
  private readonly opts: BalloonToolOptions;

  constructor(opts: BalloonToolOptions = {}) {
    this.opts = opts;
    this.shape = opts.shape ?? "circle";
  }

  private getExistingBalloons(): readonly BalloonCallout[] {
    if (this.opts.getExistingBalloons) return this.opts.getExistingBalloons();
    return useDocumentStore.getState().doc.balloons;
  }

  private resolveNodeInfo(nodeId: number): { itemNumber: number; quantity?: number } | null {
    if (this.opts.resolveNodeBomInfo) return this.opts.resolveNodeBomInfo(nodeId);
    const { doc } = useDocumentStore.getState();
    const bom = buildBomWithNodeIndex(doc.xcafNodes, doc.bomOverrides);
    const itemNum = bom.nodeIdToItemNumber.get(nodeId);
    if (itemNum === undefined) return null;
    const row = bom.itemNumberToRow.get(itemNum);
    return { itemNumber: itemNum, quantity: row?.quantity };
  }

  onActivate(ctx: ToolContext): void {
    this.targetPt = null;
    this.targetNodeId = undefined;
    this.resolvedCustomLabel = undefined;
    this.currentBubble = null;
    this.snappedLineId = undefined;
    const draft = useViewportStore.getState().balloonDraft;
    ctx.setStatusMessage?.(
      draft.mode === "custom"
        ? `Balloon [${draft.nextLabel}]: click target edge, then bubble position (Esc=Cancel)`
        : "Balloon (BOM): click part edge target, then bubble position (Esc=Cancel)"
    );
  }

  onPointerDown(ev: PointerEventMm, ctx: ToolContext): void {
    if (ev.button !== 0) return;

    const draft = useViewportStore.getState().balloonDraft;
    if (!this.targetPt) {
      this.targetPt = { ...ev.worldMm };
      this.currentBubble = { ...ev.worldMm };
      const hit = ctx.hitTestEntity(ev.worldMm);
      this.targetNodeId = hit !== null ? hit : undefined;
      const existing = this.getExistingBalloons();

      if (draft.mode === "custom") {
        const lbl = draft.nextLabel.trim() || String(nextBalloonItemNumber(existing));
        this.resolvedCustomLabel = lbl;
        this.resolvedItemNumber = /^\d+$/.test(lbl)
          ? Number.parseInt(lbl, 10)
          : nextBalloonItemNumber(existing);
        this.resolvedQuantity = undefined;
        ctx.setStatusMessage?.(`Balloon "${lbl}": click bubble center`);
      } else {
        this.resolvedCustomLabel = undefined;
        if (this.targetNodeId !== undefined) {
          const bomInfo = this.resolveNodeInfo(this.targetNodeId);
          if (bomInfo) {
            this.resolvedItemNumber = bomInfo.itemNumber;
            this.resolvedQuantity = bomInfo.quantity;
          } else {
            this.resolvedItemNumber = nextBalloonItemNumber(existing);
            this.resolvedQuantity = undefined;
          }
        } else {
          this.resolvedItemNumber = nextBalloonItemNumber(existing);
          this.resolvedQuantity = undefined;
        }
        ctx.setStatusMessage?.(`Balloon #${this.resolvedItemNumber}: click bubble center`);
      }
      return;
    }

    const tolMm = 14 / Math.max(ctx.getPxPerMm?.() ?? 0.05, 1e-6);
    const snapped = snapBalloonToMagneticLine(ev.worldMm, this.getExistingBalloons(), tolMm);
    const effectiveShape = this.opts.shape ?? draft.shape ?? this.shape;
    const callout: BalloonCallout = {
      id: makeBalloonId(),
      viewId: ctx.getActiveViewId?.() ?? 1,
      sheetId: ctx.getActiveSheetId?.(),
      layerId: ctx.getActiveLayerId?.() ?? 0,
      itemNumber: this.resolvedItemNumber,
      ...(this.resolvedCustomLabel !== undefined ? { customLabel: this.resolvedCustomLabel } : {}),
      shape: effectiveShape,
      leaderStyle: draft.leaderStyle,
      leaderTargetMm: this.targetPt,
      bubbleCenterMm: snapped.pointMm,
      ...(this.targetNodeId !== undefined ? { xcafNodeId: this.targetNodeId } : {}),
      ...(snapped.magneticLineId ? { magneticLineId: snapped.magneticLineId } : {}),
      ...(this.resolvedQuantity !== undefined ? { quantity: this.resolvedQuantity } : {}),
    };
    ctx.addBalloon?.(callout);
    if (draft.mode === "custom" && draft.autoIncrement) {
      useViewportStore.getState().advanceBalloonDraftLabel();
      const next = useViewportStore.getState().balloonDraft.nextLabel;
      ctx.setStatusMessage?.(`Placed balloon "${this.resolvedCustomLabel}" — next label: "${next}"`);
    }
    this.targetPt = null;
    this.targetNodeId = undefined;
    this.resolvedCustomLabel = undefined;
    this.currentBubble = null;
    this.snappedLineId = undefined;
    ctx.requestRender?.();
  }

  onPointerMove(ev: PointerEventMm, ctx: ToolContext): void {
    if (!this.targetPt) return;
    const tolMm = 14 / Math.max(ctx.getPxPerMm?.() ?? 0.05, 1e-6);
    const snapped = snapBalloonToMagneticLine(ev.worldMm, this.getExistingBalloons(), tolMm);
    this.currentBubble = snapped.pointMm;
    this.snappedLineId = snapped.magneticLineId;
  }

  onKeyDown(ev: KeyEventInfo): boolean {
    if (ev.key === "Escape" && this.targetPt) {
      this.targetPt = null;
      this.targetNodeId = undefined;
      this.currentBubble = null;
      this.snappedLineId = undefined;
      return true;
    }
    return false;
  }

  getOverlaySegments(): ToolOverlaySegment[] {
    if (!this.targetPt || !this.currentBubble) return [];
    const segs: ToolOverlaySegment[] = [
      { p0: this.targetPt, p1: this.currentBubble, rgba: 0xff15ccfa, dashed: true },
    ];
    if (this.snappedLineId) {
      // Subtle magnetic guide indicator
      segs.push({
        p0: { x: this.currentBubble.x - 100, y: this.currentBubble.y },
        p1: { x: this.currentBubble.x + 100, y: this.currentBubble.y },
        rgba: 0x8838bdf8,
        dashed: true,
      });
    }
    return segs;
  }

  getPreviewAnnotations(): ToolPreviewAnnotation[] {
    if (!this.targetPt || !this.currentBubble) return [];
    return [
      {
        kind: "text",
        positionMm: this.currentBubble,
        text: `#${this.resolvedItemNumber}`,
        rgba: 0xff15ccfa,
      },
    ];
  }
}
