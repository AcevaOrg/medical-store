import type { BatchAllocation, Product, StockBatch } from '@/types/pos';
import { hasValidPrecision, roundQty } from '@/lib/quantity';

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
  today?: string,
  /** false (with `today`): batches already expired are not used at all. */
  allowExpired = true
): BatchAllocation[] {
  const picked: BatchAllocation[] = [];
  let left = quantity;
  const available = batches.filter(
    (b) =>
      b.productId === productId &&
      b.quantityRemaining > 0 &&
      (allowExpired || !today || !b.expiryDate || b.expiryDate >= today)
  );
  for (const batch of sortForUse(available, today)) {
    if (left <= 0) break;
    const take = Math.min(left, batch.quantityRemaining);
    picked.push({ batchId: batch.id, supplierId: batch.supplierId, quantity: take, unitCost: batch.unitCost });
    left = roundQty(left - take);
  }
  if (left > 0) {
    const id = openingBatchId(productId);
    const existing = picked.find((a) => a.batchId === id);
    const opening = batches.find((b) => b.id === id);
    if (existing) existing.quantity = roundQty(existing.quantity + left);
    else picked.push({ batchId: id, supplierId: opening?.supplierId, quantity: left, unitCost: opening?.unitCost ?? fallbackCost });
  }
  return picked;
}

/*
 * Expired stock. A batch is expired the day after its expiry date. Selling it is refused at the till
 * (an admin can override for one bill); the figures below say how many units are affected.
 */

/**
 * Units of a product that are expired. `batchesOfProduct` are the product's batches. A product
 * with no batch that holds stock falls back to its own expiry date (stock entered before batches),
 * when that has passed.
 */
export function expiredUnitsFor(
  batchesOfProduct: StockBatch[],
  stockQuantity: number,
  productExpiry: string | undefined,
  today: string
): number {
  let expired = 0;
  let held = 0;
  for (const b of batchesOfProduct) {
    if (b.quantityRemaining <= 0) continue;
    held += b.quantityRemaining;
    if (b.expiryDate && b.expiryDate < today) expired += b.quantityRemaining;
  }
  const inStock = Math.max(0, stockQuantity);
  if (held === 0) return productExpiry && productExpiry < today ? inStock : 0;
  return Math.min(expired, inStock);
}

/** Expired units for every product that has some, in one pass over the batches. */
export function expiredUnitsByProduct(
  batches: StockBatch[],
  products: Array<Pick<Product, 'id' | 'stockQuantity' | 'expiryDate'>>,
  today: string
): Map<string, number> {
  const byProduct = new Map<string, StockBatch[]>();
  for (const b of batches) {
    const list = byProduct.get(b.productId);
    if (list) list.push(b);
    else byProduct.set(b.productId, [b]);
  }
  const result = new Map<string, number>();
  for (const p of products) {
    const units = expiredUnitsFor(byProduct.get(p.id) ?? [], p.stockQuantity, p.expiryDate, today);
    if (units > 0) result.set(p.id, units);
  }
  return result;
}

/** Units that can be sold without touching expired stock. */
export const sellableStock = (stockQuantity: number, expiredUnits: number): number =>
  Math.max(0, stockQuantity - expiredUnits);

export interface ExpiredStockIssue {
  expiredUnits: number;
  /** Units that are in date. */
  sellableUnits: number;
}

/** Set when selling `quantity` units would use expired stock; null when it would not. */
export function expiredStockIssue(
  stockQuantity: number,
  expiredUnits: number,
  quantity: number
): ExpiredStockIssue | null {
  if (expiredUnits <= 0) return null;
  const sellableUnits = sellableStock(stockQuantity, expiredUnits);
  return quantity > sellableUnits ? { expiredUnits, sellableUnits } : null;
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
    kept[i].quantity = roundQty(kept[i].quantity - give);
    left = roundQty(left - give);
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
      return { ...a, quantity: roundQty(a.quantity - used) };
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
    next[index] = { ...next[index], quantityRemaining: roundQty(next[index].quantityRemaining + move.delta) };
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
  const rest = roundQty(stockQuantity - rows.reduce((sum, r) => sum + r.quantity, 0));
  if (rest !== 0) rows.push({ quantity: rest });
  return rows;
}

/**
 * An expiry date typed in a form: a real calendar day in a sensible year. A typo such as
 * 0026-05-01 (year 26) would otherwise make the stock look expired for ever.
 */
export function isSensibleExpiry(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 2000 || y > 2100) return false;
  const date = new Date(y, mo - 1, d);
  return date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d;
}

/** Whether this supplier already has a purchase entry with this invoice number (case ignored). */
export function isRepeatedInvoice(
  purchases: Array<{ supplierId: string; invoiceNumber?: string }>,
  supplierId: string,
  invoiceNumber: string
): boolean {
  const wanted = invoiceNumber.trim().toLowerCase();
  if (!wanted) return false;
  return purchases.some((p) => p.supplierId === supplierId && p.invoiceNumber?.trim().toLowerCase() === wanted);
}

/**
 * Many stock moves, possibly for many products, applied in one pass: the list is copied once and
 * each batch is found through one scan, instead of copying and scanning the whole list per move
 * (which made a 10-line sale cost ten times a one-line sale). A batch that doesn't exist yet is
 * created empty first.
 */
export function applyMovesMany(
  batches: StockBatch[],
  work: Array<{ productId: string; move: StockMove }>,
  now: string
): { batches: StockBatch[]; created: StockBatch[] } {
  const wanted = new Set(work.map((w) => w.move.batchId));
  const next = [...batches];
  const at = new Map<string, number>();
  for (let i = 0; i < next.length && at.size < wanted.size; i++) {
    if (wanted.has(next[i].id)) at.set(next[i].id, i);
  }
  const created: StockBatch[] = [];
  for (const { productId, move } of work) {
    let index = at.get(move.batchId);
    if (index === undefined) {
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
      at.set(move.batchId, index);
    }
    next[index] = { ...next[index], quantityRemaining: roundQty(next[index].quantityRemaining + move.delta) };
  }
  return { batches: next, created };
}

export type RemovalKind = 'writeoff' | 'supplier_return';

export const WRITE_OFF_REASONS = ['Expired', 'Damaged', 'Lost or stolen', 'Other'] as const;
export type WriteOffReason = (typeof WRITE_OFF_REASONS)[number];

/**
 * Takes units out of ONE batch (written off, or sent back to its supplier). Returns the stock move,
 * or the reason it can't be done. Whole units only (fractions for a product sold by weight), and never more than the batch still holds.
 */
export function planBatchRemoval(
  batch: Pick<StockBatch, 'id' | 'supplierId' | 'unitCost' | 'quantityRemaining'> | undefined,
  quantity: number,
  /** The product may be sold in fractions (weight/volume). */
  allowDecimal = false
): { ok: boolean; error?: string; moves: StockMove[] } {
  if (!batch) return { ok: false, error: 'That batch no longer exists.', moves: [] };
  if (!Number.isFinite(quantity) || quantity <= 0 || (allowDecimal ? !hasValidPrecision(quantity) : !Number.isInteger(quantity))) {
    return {
      ok: false,
      error: allowDecimal ? 'Enter a quantity above 0 with at most 3 decimals.' : 'Enter a whole number of units, 1 or more.',
      moves: [],
    };
  }
  if (quantity > batch.quantityRemaining) {
    return { ok: false, error: `This batch has only ${batch.quantityRemaining} left.`, moves: [] };
  }
  return { ok: true, moves: [{ batchId: batch.id, supplierId: batch.supplierId, unitCost: batch.unitCost, delta: -quantity }] };
}
