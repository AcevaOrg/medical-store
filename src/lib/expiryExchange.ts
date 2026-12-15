import type { ExpiryExchangeItem, OrderItem, StockBatch, SupplierExchange } from '@/types/pos';
import type { StockMove } from '@/lib/batches';
import { addMonths, isValidLocalDate } from '@/lib/dates';
import { quantityProblem, roundQty } from '@/lib/quantity';

/** Stock with this many months left or fewer is "near expiry". */
export const NEAR_EXPIRY_MONTHS = 6;

/**
 * Batches that can be sent back: stock still on the shelf that expires within `months` (already
 * expired included). `months` null lists everything, also stock with no expiry date. Only the
 * supplier's own batches and batches with no supplier recorded. Soonest expiry first.
 */
export function nearExpiryBatches(
  batches: StockBatch[],
  supplierId: string | null,
  months: number | null,
  today: string
): StockBatch[] {
  const limit = months === null ? null : addMonths(today, months);
  return batches
    .filter((b) => {
      if (b.quantityRemaining <= 0) return false;
      if (supplierId && b.supplierId && b.supplierId !== supplierId) return false;
      if (limit === null) return true;
      return !!b.expiryDate && b.expiryDate <= limit;
    })
    .sort((a, b) => (a.expiryDate || '9999').localeCompare(b.expiryDate || '9999'));
}

/** How many batches are near expiry, for the badge (a single pass, no sorting). */
export function countNearExpiry(batches: StockBatch[], months: number, today: string): number {
  const limit = addMonths(today, months);
  let count = 0;
  for (const b of batches) {
    if (b.quantityRemaining > 0 && b.expiryDate && b.expiryDate <= limit) count++;
  }
  return count;
}

/** `EXC-YYYYMMDD-NNNNNN`. */
export function exchangeInvoiceNumber(date: string, suffix: number): string {
  return `EXC-${date.replace(/-/g, '')}-${String(Math.abs(Math.floor(suffix)) % 1000000).padStart(6, '0')}`;
}

/** Units of one batch that come back with one new expiry. */
export interface ExchangeLine {
  batchId: string;
  quantity: number;
  newExpiry: string;
}

/** What is wrong with the lines, or null when the exchange can be saved. */
export function validateExchangeLines(
  lines: ExchangeLine[],
  batches: StockBatch[],
  today: string,
  allowsDecimal: (productId: string) => boolean = () => false
): string | null {
  if (lines.length === 0) return 'Select at least one batch to exchange';
  const byId = new Map(batches.map((b) => [b.id, b]));
  const sent = new Map<string, number>();
  for (const line of lines) {
    const batch = byId.get(line.batchId);
    if (!batch) return 'A selected batch no longer exists';
    const qtyIssue = quantityProblem(line.quantity, allowsDecimal(batch.productId));
    if (qtyIssue) return qtyIssue;
    if (!isValidLocalDate(line.newExpiry)) return 'Enter a valid new expiry date';
    if (line.newExpiry <= today) return 'The new expiry must be in the future';
    if (batch.expiryDate && line.newExpiry <= batch.expiryDate) return 'The new expiry must be later than the old one';
    sent.set(line.batchId, roundQty((sent.get(line.batchId) ?? 0) + line.quantity));
  }
  for (const [batchId, quantity] of sent) {
    const batch = byId.get(batchId)!;
    if (quantity > batch.quantityRemaining) return `Only ${batch.quantityRemaining} left in a selected batch`;
  }
  return null;
}

/** The new batches, the record's items and the stock moves per product for validated lines. */
export function buildExchange(args: {
  lines: ExchangeLine[];
  batches: StockBatch[];
  productNames: Map<string, string>;
  supplierId: string;
  exchangeId: string;
  invoiceNumber: string;
  now: string;
  newId: () => string;
}) {
  const byId = new Map(args.batches.map((b) => [b.id, b]));
  const newBatches: StockBatch[] = [];
  const items: ExpiryExchangeItem[] = [];
  const moves = new Map<string, StockMove[]>();
  for (const line of args.lines) {
    const from = byId.get(line.batchId)!;
    const to: StockBatch = {
      id: args.newId(),
      productId: from.productId,
      supplierId: args.supplierId,
      invoiceNumber: args.invoiceNumber,
      unitCost: from.unitCost,
      quantityReceived: line.quantity,
      quantityRemaining: 0,
      expiryDate: line.newExpiry,
      receivedAt: args.now,
      exchangeId: args.exchangeId,
      replacesBatchId: from.id,
    };
    newBatches.push(to);
    items.push({
      productId: from.productId,
      productName: args.productNames.get(from.productId) ?? 'Product',
      fromBatchId: from.id,
      toBatchId: to.id,
      quantity: line.quantity,
      unitCost: from.unitCost,
      oldExpiry: from.expiryDate,
      newExpiry: line.newExpiry,
    });
    const list = moves.get(from.productId) ?? [];
    list.push(
      { batchId: from.id, supplierId: from.supplierId, unitCost: from.unitCost, delta: -line.quantity },
      { batchId: to.id, supplierId: to.supplierId, unitCost: to.unitCost, delta: line.quantity }
    );
    moves.set(from.productId, list);
  }
  return { newBatches, items, moves };
}

/** Why an exchange cannot be undone, or null when it can. */
export function undoBlockReason(exchange: SupplierExchange, batches: StockBatch[], orderItems: OrderItem[]): string | null {
  const byId = new Map(batches.map((b) => [b.id, b]));
  const fresh = new Set(exchange.items.map((i) => i.toBatchId));
  for (const item of exchange.items) {
    const to = byId.get(item.toBatchId);
    if (!to) return 'The fresh stock of this exchange no longer exists';
    if (!byId.has(item.fromBatchId)) return 'The original batch of this exchange no longer exists';
    if (to.quantityRemaining < item.quantity) return 'Some of the fresh stock has already been sold';
  }
  for (const line of orderItems) {
    if (line.batchAllocations?.some((a) => fresh.has(a.batchId))) return 'Some of the fresh stock has already been sold';
  }
  return null;
}
