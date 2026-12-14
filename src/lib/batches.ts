import type { BatchAllocation, StockBatch } from '@/types/pos';

/*
 * Rules of batch stock. A "move" is a change to one batch: a negative delta takes units out (a
 * sale), a positive one puts units in (a delivery, a return). A bill line keeps the units it took
 * as BatchAllocations, so cancelling or returning it puts them back where they came from.
 */

export interface StockMove {
  batchId: string;
  supplierId?: string;
  unitCost: number;
  delta: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** The batch that takes stock no delivery accounts for (stock counts, selling below zero). */
export const openingBatchId = (productId: string) => `open-${productId}`;

const expiryKey = (batch: StockBatch) => batch.expiryDate || '9999-12-31';

/**
 * Order in which batches are used: earliest expiry first, then earliest delivery. With `today`,
 * batches already expired go last, so a sale is never counted against them while good stock is left.
 */
export function sortForUse(batches: StockBatch[], today?: string): StockBatch[] {
  const expired = (b: StockBatch) => (today && b.expiryDate && b.expiryDate < today ? 1 : 0);
  return [...batches].sort(
    (a, b) =>
      expired(a) - expired(b) ||
      expiryKey(a).localeCompare(expiryKey(b)) ||
      a.receivedAt.localeCompare(b.receivedAt) ||
      a.id.localeCompare(b.id)
  );
}

/**
 * Which batches `quantity` units of a product come from. What the batches can't cover is put on the
 * product's opening batch at `fallbackCost`, so the allocations always add up to `quantity`.
 */
export function pickBatches(
  batches: StockBatch[],
  productId: string,
  quantity: number,
  fallbackCost: number,
  today?: string
): BatchAllocation[] {
  const picked: BatchAllocation[] = [];
  let left = quantity;
  const available = batches.filter((b) => b.productId === productId && b.quantityRemaining > 0);
  for (const batch of sortForUse(available, today)) {
    if (left <= 0) break;
    const take = Math.min(left, batch.quantityRemaining);
    picked.push({ batchId: batch.id, supplierId: batch.supplierId, quantity: take, unitCost: batch.unitCost });
    left -= take;
  }
  if (left > 0) {
    const id = openingBatchId(productId);
    const existing = picked.find((a) => a.batchId === id);
    const opening = batches.find((b) => b.id === id);
    if (existing) existing.quantity += left;
    else picked.push({ batchId: id, supplierId: opening?.supplierId, quantity: left, unitCost: opening?.unitCost ?? fallbackCost });
  }
  return picked;
}

/** Takes `quantity` units back off a line, last taken first. `released` holds what was given back. */
export function releaseAllocations(allocations: BatchAllocation[], quantity: number) {
  const kept = allocations.map((a) => ({ ...a }));
  const released: BatchAllocation[] = [];
  let left = quantity;
  for (let i = kept.length - 1; i >= 0 && left > 0; i--) {
    const give = Math.min(left, kept[i].quantity);
    if (give <= 0) continue;
    released.push({ ...kept[i], quantity: give });
    kept[i].quantity -= give;
    left -= give;
  }
  return { released, kept: kept.filter((a) => a.quantity !== 0) };
}

/** A line's allocations less what has already come back (`returned` quantities are negative). */
export function remainingAllocations(sold: BatchAllocation[], returned: BatchAllocation[]): BatchAllocation[] {
  const back = new Map<string, number>();
  for (const r of returned) back.set(r.batchId, (back.get(r.batchId) || 0) - r.quantity);
  return sold
    .map((a) => {
      const used = Math.min(a.quantity, Math.max(0, back.get(a.batchId) || 0));
      back.set(a.batchId, (back.get(a.batchId) || 0) - used);
      return { ...a, quantity: a.quantity - used };
    })
    .filter((a) => a.quantity > 0);
}

/** Allocations as moves: `sign` -1 takes them out of stock, +1 puts them back. */
export const allocationMoves = (allocations: BatchAllocation[], sign: 1 | -1): StockMove[] =>
  allocations.map((a) => ({
    batchId: a.batchId,
    supplierId: a.supplierId,
    unitCost: a.unitCost,
    delta: sign * a.quantity,
  }));

/** Cost per unit of a line, weighted over its batches. */
export function averageCost(allocations: BatchAllocation[]): number | undefined {
  const units = allocations.reduce((sum, a) => sum + a.quantity, 0);
  if (units === 0) return undefined;
  return allocations.reduce((sum, a) => sum + a.quantity * a.unitCost, 0) / units;
}

/** The batches after the moves. A batch that doesn't exist yet is created empty first. */
export function applyMoves(batches: StockBatch[], productId: string, moves: StockMove[], now: string) {
  const next = [...batches];
  const created: StockBatch[] = [];
  for (const move of moves) {
    let index = next.findIndex((b) => b.id === move.batchId);
    if (index === -1) {
      const batch: StockBatch = {
        id: move.batchId,
        productId,
        supplierId: move.supplierId,
        unitCost: move.unitCost,
        quantityReceived: 0,
        quantityRemaining: 0,
        receivedAt: now,
      };
      created.push(batch);
      index = next.push(batch) - 1;
    }
    next[index] = { ...next[index], quantityRemaining: round2(next[index].quantityRemaining + move.delta) };
  }
  return { batches: next, created };
}

/** Earliest expiry among batches that still have stock. */
export function nearestExpiry(batches: StockBatch[]): string | undefined {
  return batches
    .filter((b) => b.quantityRemaining > 0 && b.expiryDate)
    .map((b) => b.expiryDate as string)
    .sort()[0];
}

export interface SupplierStock {
  /** Undefined: stock with no supplier. */
  supplierId?: string;
  quantity: number;
}

/**
 * Units in stock per supplier. Whatever the supplier batches don't account for is listed with no
 * supplier, so the parts always add up to the product's stock.
 */
export function stockBySupplier(stockQuantity: number, batches: StockBatch[]): SupplierStock[] {
  const totals = new Map<string, number>();
  for (const b of batches) {
    if (b.supplierId && b.quantityRemaining > 0) {
      totals.set(b.supplierId, (totals.get(b.supplierId) || 0) + b.quantityRemaining);
    }
  }
  const rows: SupplierStock[] = [...totals].map(([supplierId, quantity]) => ({ supplierId, quantity }));
  const rest = round2(stockQuantity - rows.reduce((sum, r) => sum + r.quantity, 0));
  if (rest !== 0) rows.push({ quantity: rest });
  return rows;
}
