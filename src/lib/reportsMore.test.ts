import { describe, expect, it } from 'vitest';
import { buildBatchExpiryReport, buildCashMovementReport, buildDaySummary, buildPurchasesByItem } from '@/lib/reportsMore';
import type { CashMovement, Order, Product, StockBatch, Supplier } from '@/types/pos';

const products = [{ id: 'p1', name: 'Panadol' }, { id: 'p2', name: 'Brufen' }] as Product[];
const suppliers = [{ id: 's1', name: 'Acme' }] as Supplier[];
const batch = (over: Partial<StockBatch>): StockBatch => ({
  id: 'b', productId: 'p1', unitCost: 10, quantityReceived: 10, quantityRemaining: 10, receivedAt: '2026-05-10T10:00:00.000Z', ...over,
});

describe('expiry by batch', () => {
  it('lists batches with stock and a date, soonest first, with the value at risk', () => {
    const r = buildBatchExpiryReport({
      batches: [
        batch({ id: 'a', expiryDate: '2026-06-30', quantityRemaining: 5 }),
        batch({ id: 'b', expiryDate: '2026-05-01', quantityRemaining: 2, unitCost: 20, supplierId: 's1' }),
        batch({ id: 'c', expiryDate: '2026-05-20', quantityRemaining: 0 }),
        batch({ id: 'd', quantityRemaining: 4 }),
        batch({ id: 'e', productId: 'p2', expiryDate: '2026-05-25', quantityRemaining: 3 }),
      ],
      products, suppliers, today: '2026-05-15', soonDays: 30,
    });
    expect(r.rows.map((x) => x.batchId)).toEqual(['b', 'e', 'a']);
    expect(r.rows[0]).toMatchObject({ status: 'expired', daysLeft: -14, costValue: 40, supplier: 'Acme' });
    expect(r.rows[1].status).toBe('soon');
    expect(r.rows[2].status).toBe('ok');
    expect(r.expiredValue).toBe(40);
    expect(r.soonValue).toBe(30);
  });
});

describe('cash in and out', () => {
  it('totals the entries of the days, newest first', () => {
    const mv = (id: string, type: 'in' | 'out', amount: number, at: string): CashMovement => ({
      id, shiftId: 'sh', type, kind: 'manual', amount, reason: 'x', createdBy: 'Ali', createdAt: at,
    });
    const r = buildCashMovementReport({
      movements: [mv('1', 'in', 500, '2026-05-10T09:00:00.000Z'), mv('2', 'out', 200, '2026-05-10T12:00:00.000Z'), mv('3', 'out', 99, '2026-04-01T12:00:00.000Z')],
      shifts: [],
      range: { from: '2026-05-01', to: '2026-05-31' },
    });
    expect(r.rows.map((x) => x.id)).toEqual(['2', '1']);
    expect(r.totalIn).toBe(500);
    expect(r.totalOut).toBe(200);
  });
});

describe('purchases by item', () => {
  it('groups deliveries by product and skips exchange stock', () => {
    const r = buildPurchasesByItem({
      batches: [
        batch({ id: 'a', quantityReceived: 10, unitCost: 10, supplierId: 's1' }),
        batch({ id: 'b', quantityReceived: 10, unitCost: 20 }),
        batch({ id: 'c', quantityReceived: 5, unitCost: 10, exchangeId: 'x1' }),
        batch({ id: 'd', productId: 'p2', quantityReceived: 1, unitCost: 5, receivedAt: '2026-01-01T00:00:00.000Z' }),
      ],
      products, suppliers, range: { from: '2026-05-01', to: '2026-05-31' },
    });
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ product: 'Panadol', deliveries: 2, quantity: 20, totalCost: 300, averageCost: 15, suppliers: 'Acme, No supplier' });
    expect(r.totalCost).toBe(300);
  });
});

describe('day summary', () => {
  const order = (over: Partial<Order>): Order =>
    ({ id: 'o', createdAt: '2026-05-10T10:00:00.000Z', cashierId: 'u1', cashierName: 'Ali', totalAmount: 100, paymentMethod: 'cash', status: 'completed', ...over }) as Order;

  it('adds up each cashier per day by way of paying, leaving out cancelled bills', () => {
    const r = buildDaySummary({
      orders: [
        order({ id: '1', totalAmount: 100 }),
        order({ id: '2', totalAmount: 50, paymentMethod: 'card' }),
        order({ id: '3', totalAmount: 70, cashierId: 'u2', cashierName: 'Sara', paymentMethod: 'credit' }),
        order({ id: '4', totalAmount: 999, status: 'refunded' }),
        order({ id: '5', totalAmount: -30, originalOrderId: '1' }),
      ],
      range: { from: '2026-05-10', to: '2026-05-10' },
    });
    const ali = r.rows.find((x) => x.cashier === 'Ali')!;
    expect(ali).toMatchObject({ bills: 2, cash: 70, card: 50, total: 120 });
    expect(r.rows.find((x) => x.cashier === 'Sara')).toMatchObject({ bills: 1, credit: 70 });
    expect(r.totals).toMatchObject({ bills: 3, total: 190 });
  });
});
