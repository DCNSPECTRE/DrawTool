import type {
  BalloonCallout,
  BomOverride,
  BomRow,
  BomTable,
  Point2DMm,
  XcafTreeNode,
} from "@/types/cad";

export interface BuildBomOptions {
  includeAssemblies?: boolean;
  hiddenNodeIds?: readonly number[];
  respectHiddenNodes?: boolean;
}

export interface BomBuildResult {
  rows: BomRow[];
  nodeIdToItemNumber: Map<number, number>;
  itemNumberToRow: Map<number, BomRow>;
}

export function getBomOverrideKey(node: XcafTreeNode): string {
  return node.fullPath && node.fullPath.trim().length > 0 ? node.fullPath : node.name;
}

export function lookupBomOverride(
  node: XcafTreeNode,
  overrides?: Record<string, BomOverride>
): BomOverride | undefined {
  if (!overrides) return undefined;
  const fullKey = node.fullPath && node.fullPath.trim().length > 0 ? node.fullPath : null;
  if (fullKey && Object.prototype.hasOwnProperty.call(overrides, fullKey)) {
    return overrides[fullKey];
  }
  if (Object.prototype.hasOwnProperty.call(overrides, node.name)) {
    return overrides[node.name];
  }
  const idKey = String(node.nodeId);
  if (Object.prototype.hasOwnProperty.call(overrides, idKey)) {
    return overrides[idKey];
  }
  return undefined;
}

function collectTransitivelyHidden(
  nodes: readonly XcafTreeNode[],
  hiddenNodeIds?: readonly number[]
): Set<number> {
  const hidden = new Set<number>(hiddenNodeIds ?? []);
  if (hidden.size === 0) return hidden;
  const children = new Map<number, number[]>();
  for (const n of nodes) {
    if (n.parentId === null) continue;
    const list = children.get(n.parentId);
    if (list) list.push(n.nodeId);
    else children.set(n.parentId, [n.nodeId]);
  }
  const stack = Array.from(hidden);
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const kids = children.get(cur);
    if (!kids) continue;
    for (const k of kids) {
      if (!hidden.has(k)) {
        hidden.add(k);
        stack.push(k);
      }
    }
  }
  return hidden;
}

export function buildBomWithNodeIndex(
  nodes: readonly XcafTreeNode[],
  overrides?: Record<string, BomOverride>,
  options?: BuildBomOptions
): BomBuildResult {
  const includeAssemblies = options?.includeAssemblies ?? false;
  const hiddenSet = options?.respectHiddenNodes
    ? collectTransitivelyHidden(nodes, options.hiddenNodeIds)
    : new Set<number>();

  interface Bucket {
    row: BomRow;
    nodeIds: number[];
    sortKey: string;
  }

  const buckets = new Map<string, Bucket>();

  for (const node of nodes) {
    if (node.suppressed) continue;
    if (!includeAssemblies && node.isAssembly) continue;
    if (hiddenSet.has(node.nodeId)) continue;

    const ov = lookupBomOverride(node, overrides);
    if (ov?.excluded) continue;

    const partNumber = (ov?.partNumber ?? node.partNumber ?? node.name).trim() || node.name;
    const description = ov?.description ?? node.description ?? "";
    const material = ov?.material ?? node.material ?? "";
    const qty = Math.max(1, node.instanceCount || 1);
    const unitMass = ov?.massKg !== undefined ? ov.massKg : (node.massKg ?? 0);
    const totalMass = unitMass * qty;
    const customProps: Record<string, string> = {
      ...(node.customProperties ?? {}),
      ...(ov?.customProperties ?? {}),
    };

    const groupKey = `${partNumber.toLowerCase()}\0${material.toLowerCase()}\0${description.toLowerCase()}`;
    const existing = buckets.get(groupKey);
    if (existing) {
      existing.row.quantity += qty;
      existing.row.massKg += totalMass;
      existing.nodeIds.push(node.nodeId);
      for (const [k, v] of Object.entries(customProps)) {
        if (!(k in existing.row.customProperties)) {
          existing.row.customProperties[k] = v;
        }
      }
    } else {
      buckets.set(groupKey, {
        sortKey: partNumber.toLowerCase(),
        nodeIds: [node.nodeId],
        row: {
          itemNumber: 0,
          xcafNodeId: node.nodeId,
          partNumber,
          description,
          material,
          quantity: qty,
          massKg: totalMass,
          customProperties: customProps,
        },
      });
    }
  }

  const sorted = Array.from(buckets.values()).sort((a, b) =>
    a.sortKey.localeCompare(b.sortKey, undefined, { numeric: true })
  );

  const rows: BomRow[] = [];
  const nodeIdToItemNumber = new Map<number, number>();
  const itemNumberToRow = new Map<number, BomRow>();

  sorted.forEach((bucket, idx) => {
    const itemNumber = idx + 1;
    bucket.row.itemNumber = itemNumber;
    bucket.row.massKg = Number(bucket.row.massKg.toFixed(4));
    rows.push(bucket.row);
    itemNumberToRow.set(itemNumber, bucket.row);
    for (const id of bucket.nodeIds) {
      nodeIdToItemNumber.set(id, itemNumber);
    }
  });

  return { rows, nodeIdToItemNumber, itemNumberToRow };
}

export function buildBomRows(
  nodes: readonly XcafTreeNode[],
  overrides?: Record<string, BomOverride>,
  options?: BuildBomOptions
): BomRow[] {
  return buildBomWithNodeIndex(nodes, overrides, options).rows;
}

export function buildBomTable(
  sheetId: string,
  originMm: Point2DMm,
  rows: readonly BomRow[],
  id = "bom-main",
  title = "Bill of Materials"
): BomTable {
  return {
    id,
    sheetId,
    title,
    columnWidthsMm: [14, 34, 48, 30, 14, 18],
    originMm: { x: originMm.x, y: originMm.y },
    rows: rows.map((r) => ({ ...r, customProperties: { ...r.customProperties } })),
  };
}

export function syncBalloonsWithBom(
  balloons: readonly BalloonCallout[],
  bom: BomBuildResult
): Array<{ id: string; itemNumber: number; quantity?: number }> {
  const updates: Array<{ id: string; itemNumber: number; quantity?: number }> = [];
  for (const b of balloons) {
    if (b.xcafNodeId === undefined) continue;
    const itemNumber = bom.nodeIdToItemNumber.get(b.xcafNodeId);
    if (itemNumber === undefined) continue;
    const row = bom.itemNumberToRow.get(itemNumber);
    const nextQty = b.shape === "split_circle" && row ? row.quantity : b.quantity;
    if (itemNumber !== b.itemNumber || nextQty !== b.quantity) {
      updates.push({
        id: b.id,
        itemNumber,
        ...(nextQty !== undefined ? { quantity: nextQty } : {}),
      });
    }
  }
  return updates;
}

function escapeCsvCell(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function bomTableToCsv(rows: readonly BomRow[]): string {
  const header = ["Item", "Part Number", "Description", "Material", "Quantity", "Mass (kg)"];
  const lines = [header.join(",")];
  for (const r of rows) {
    lines.push(
      [
        String(r.itemNumber),
        escapeCsvCell(r.partNumber),
        escapeCsvCell(r.description),
        escapeCsvCell(r.material),
        String(r.quantity),
        r.massKg.toFixed(2),
      ].join(",")
    );
  }
  return lines.join("\n");
}
