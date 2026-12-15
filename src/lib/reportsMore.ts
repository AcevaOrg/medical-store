import { paymentParts } from '@/lib/payments';
import type { CashMovement, CashShift, Order, Product, StockBatch, Supplier } from '@/types/pos';
import { dayOf, daysBetween, inRange, NO_SUPPLIER_KEY, supplierLabel, type DateRange } from '@/lib/reports';
import { isExchangeOrder } from '@/lib/exchange';

const round2 = (n: number) => Math.round(n * 100) / 100;

// ---------------------------------------------------------------------------
// Expiry by batch
// ---------------------------------------------------------------------------

export type BatchExpiryStatus = 'expired' | 'soon' | 'ok';

export interface BatchExpiryRow {
  batchId: string;
  product: string;
  supplier: string;
  invoice: string;
  expiryDate: string;
  /** Negative once expired. */
  daysLeft: number;
  quantity: number;
  /** What the units still on the shelf cost. */
  costValue: number;
  status: BatchExpiryStatus;
}

/** Batches that still hold stock and have an expiry date, soonest first. */
export function buildBatchExpiryReport(args: {
  batches: StockBatch[];
  products: Product[];
  suppliers: Supplier[];
  today: string;
  soonDays: number;
}): { rows: BatchExpiryRow[]; expiredValue: number; soonValue: number } {
  const { batches, products, suppliers, today, soonDays } = args;
  const names = new Map(products.map((p) => [p.id, p.name]));
  const rows: BatchExpiryRow[] = [];
  let expiredValue = 0;
  let soonValue = 0;
  for (const b of batches) {
    if (b.quantityRemaining <= 0 || !b.expiryDate) continue;
    const daysLeft = daysBetween(today, dayOf(b.expiryDate));
    const status: BatchExpiryStatus = daysLeft < 0 ? 'expired' : daysLeft <= soonDays ? 'soon' : 'ok';
    const costValue = round2(b.quantityRemaining * b.unitCost);
    if (status === 'expired') expiredValue += costValue;
    if (status === 'soon') soonValue += costValue;
    rows.push({
      batchId: b.id,
      product: names.get(b.productId) ?? 'Deleted product',
      supplier: supplierLabel(b.supplierId || NO_SUPPLIER_KEY, suppliers),
      invoice: b.invoiceNumber ?? '',
      expiryDate: dayOf(b.expiryDate),
      daysLeft,
      quantity: b.quantityRemaining,
      costValue,
      status,
    });
  }
  rows.sort((a, b) => (a.expiryDate < b.expiryDate ? -1 : a.expiryDate > b.expiryDate ? 1 : a.product.localeCompare(b.product)));
  return { rows, expiredValue: round2(expiredValue), soonValue: round2(soonValue) };
}

// ---------------------------------------------------------------------------
// Cash in and out
// ---------------------------------------------------------------------------

export interface CashMovementRow {
  id: string;
  date: string;
  time: string;
  type: 'in' | 'out';
  kind: string;
  reason: string;
  person: string;
  till: string;
  amountIn: number;
  amountOut: number;
}

const KIND_LABEL: Record<CashMovement['kind'], string> = {
  manual: 'Cash in/out',
  customer_payment: 'Customer payment',
  bill_adjustment: 'Older bill changed',
};

/** Every cash entry made in the days, newest first, with what went in and out. */
export function buildCashMovementReport(args: {
  movements: CashMovement[];
  shifts: CashShift[];
  range: DateRange;
}): { rows: CashMovementRow[]; totalIn: number; totalOut: number } {
  const tills = new Map(args.shifts.map((s) => [s.id, s.tillName ?? '']));
  const rows: CashMovementRow[] = [];
  let totalIn = 0;
  let totalOut = 0;
  for (const m of args.movements) {
    if (!inRange(dayOf(m.createdAt), args.range)) continue;
    const amountIn = m.type === 'in' ? m.amount : 0;
    const amountOut = m.type === 'out' ? m.amount : 0;
    totalIn += amountIn;
    totalOut += amountOut;
    rows.push({
      id: m.id,
      date: dayOf(m.createdAt),
      time: m.createdAt,
      type: m.type,
      kind: KIND_LABEL[m.kind] ?? m.kind,
      reason: m.reason,
      person: m.createdBy,
      till: tills.get(m.shiftId) ?? '',
      amountIn,
      amountOut,
    });
  }
  rows.sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0));
  return { rows, totalIn: round2(totalIn), totalOut: round2(totalOut) };
}

// ---------------------------------------------------------------------------
// Purchases by item
// ---------------------------------------------------------------------------

export interface PurchaseItemRow {
  productId: string;
  product: string;
  deliveries: number;
  quantity: number;
  totalCost: number;
  averageCost: number;
  suppliers: string;
}

/**
 * What was bought, by product, in the days: deliveries received as batches. Stock that came back
 * from a supplier in an expiry exchange replaces stock already paid for, so it is not a purchase.
 */
export function buildPurchasesByItem(args: {
  batches: StockBatch[];
  products: Product[];
  suppliers: Supplier[];
  range: DateRange;
}): { rows: PurchaseItemRow[]; totalCost: number; totalQuantity: number } {
  const names = new Map(args.products.map((p) => [p.id, p.name]));
  const byProduct = new Map<string, { deliveries: number; quantity: number; cost: number; suppliers: Set<string> }>();
  for (const b of args.batches) {
    if (b.exchangeId || b.quantityReceived <= 0 || !inRange(dayOf(b.receivedAt), args.range)) continue;
    let acc = byProduct.get(b.productId);
    if (!acc) byProduct.set(b.productId, (acc = { deliveries: 0, quantity: 0, cost: 0, suppliers: new Set() }));
    acc.deliveries += 1;
    acc.quantity += b.quantityReceived;
    acc.cost += b.quantityReceived * b.unitCost;
    acc.suppliers.add(supplierLabel(b.supplierId || NO_SUPPLIER_KEY, args.suppliers));
  }
  const rows = [...byProduct.entries()]
    .map(([productId, a]): PurchaseItemRow => ({
      productId,
      product: names.get(productId) ?? 'Deleted product',
      deliveries: a.deliveries,
      quantity: a.quantity,
      totalCost: round2(a.cost),
      averageCost: a.quantity > 0 ? round2(a.cost / a.quantity) : 0,
      suppliers: [...a.suppliers].sort().join(', '),
    }))
    .sort((a, b) => b.totalCost - a.totalCost);
  return {
    rows,
    totalCost: round2(rows.reduce((s, r) => s + r.totalCost, 0)),
    totalQuantity: rows.reduce((s, r) => s + r.quantity, 0),
  };
}

// ---------------------------------------------------------------------------
// Day summary across cashiers
// ---------------------------------------------------------------------------

export interface DaySummaryRow {
  key: string;
  date: string;
  cashier: string;
  bills: number;
  cash: number;
  card: number;
  transfer: number;
  credit: number;
  total: number;
}

/** One line per day and cashier: how many bills and what came in by each way of paying. */
export function buildDaySummary(args: { orders: Order[]; range: DateRange }): { rows: DaySummaryRow[]; totals: DaySummaryRow } {
  const map = new Map<string, DaySummaryRow>();
  for (const o of args.orders) {
    if (o.status === 'refunded') continue; // cancelled bills are not sales
    const date = dayOf(o.createdAt);
    if (!inRange(date, args.range)) continue;
    const key = `${date}|${o.cashierId}`;
    let row = map.get(key);
    if (!row) {
      map.set(key, (row = { key, date, cashier: o.cashierName || 'Unknown', bills: 0, cash: 0, card: 0, transfer: 0, credit: 0, total: 0 }));
    }
    if (!isExchangeOrder(o)) row.bills += 1;
    // Exchanges count as the money that changed hands (negative when money went back).
    for (const part of paymentParts(o)) row[part.method] += part.amount;
    row.total += o.totalAmount;
  }
  const rows = [...map.values()].map((r) => ({
    ...r,
    cash: round2(r.cash),
    card: round2(r.card),
    transfer: round2(r.transfer),
    credit: round2(r.credit),
    total: round2(r.total),
  }));
  rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.cashier.localeCompare(b.cashier)));
  const totals: DaySummaryRow = { key: 'total', date: '', cashier: 'Total', bills: 0, cash: 0, card: 0, transfer: 0, credit: 0, total: 0 };
  for (const r of rows) {
    totals.bills += r.bills;
    totals.cash += r.cash;
    totals.card += r.card;
    totals.transfer += r.transfer;
    totals.credit += r.credit;
    totals.total += r.total;
  }
  for (const k of ['cash', 'card', 'transfer', 'credit', 'total'] as const) totals[k] = round2(totals[k]);
  return { rows, totals };
}
