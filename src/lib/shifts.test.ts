import { describe, expect, it } from 'vitest';
import { findOpenShift, isOrderInShift, summarizeShift } from './shifts';
import type { CashMovement, CashShift, Order } from '@/types/pos';

const shift: CashShift = {
  id: 's1',
  userId: 'u1',
  userName: 'Ali',
  openedAt: '2026-05-01T09:00:00.000Z',
  openingCash: 1000,
};

const order = (o: Partial<Order>): Order =>
  ({
    id: 'o' + Math.random(),
    cashierId: 'u1',
    createdAt: '2026-05-01T10:00:00.000Z',
    paymentMethod: 'cash',
    status: 'completed',
    totalAmount: 100,
    ...o,
  }) as Order;

const move = (m: Partial<CashMovement>): CashMovement => ({
  id: 'm' + Math.random(),
  shiftId: 's1',
  type: 'in',
  kind: 'manual',
  amount: 10,
  reason: '',
  createdBy: 'u1',
  createdAt: '2026-05-01T11:00:00.000Z',
  ...m,
});

describe('summarizeShift', () => {
  it('adds cash sales to the opening cash', () => {
    const s = summarizeShift(shift, { orders: [order({ totalAmount: 250 }), order({ totalAmount: 150 })], movements: [] });
    expect(s.billCount).toBe(2);
    expect(s.cashSales).toBe(400);
    expect(s.expectedCash).toBe(1400);
  });

  it('keeps cash taken for udhaar after its ledger entry is gone', () => {
    // The ledger entry was deleted, but the cash movement made at the time stays.
    const s = summarizeShift(shift, {
      orders: [],
      movements: [move({ kind: 'customer_payment', type: 'in', amount: 500, customerTransactionId: 'gone' })],
    });
    expect(s.customerPayments).toBe(500);
    expect(s.expectedCash).toBe(1500);
  });

  it('a payment switched from cash to card cancels out of the drawer', () => {
    const s = summarizeShift(shift, {
      orders: [],
      movements: [
        move({ kind: 'customer_payment', type: 'in', amount: 500 }),
        move({ kind: 'customer_payment', type: 'out', amount: 500 }),
      ],
    });
    expect(s.customerPayments).toBe(0);
    expect(s.expectedCash).toBe(1000);
  });

  it('counts cancelled bills apart and leaves them out of sales', () => {
    const s = summarizeShift(shift, {
      orders: [
        order({ totalAmount: 300 }),
        order({ totalAmount: 120.5, status: 'refunded' }),
        order({ totalAmount: 80, status: 'refunded' }),
      ],
      movements: [],
    });
    expect(s.billCount).toBe(1);
    expect(s.cashSales).toBe(300);
    expect(s.cancelledCount).toBe(2);
    expect(s.cancelledAmount).toBe(200.5);
    expect(s.expectedCash).toBe(1300);
  });

  it('does not count a cancelled exchange as a cancelled bill', () => {
    const s = summarizeShift(shift, {
      orders: [order({ status: 'refunded', originalOrderId: 'x', totalAmount: -50 })],
      movements: [],
    });
    expect(s.cancelledCount).toBe(0);
  });

  it('ignores bills of other cashiers, other movements and bills outside the shift', () => {
    const s = summarizeShift(shift, {
      orders: [
        order({ cashierId: 'u2' }),
        order({ createdAt: '2026-04-30T10:00:00.000Z' }),
        order({ cashierId: 'u2', status: 'refunded' }),
      ],
      movements: [move({ shiftId: 'other', amount: 999 })],
    });
    expect(s.billCount).toBe(0);
    expect(s.cancelledCount).toBe(0);
    expect(s.expectedCash).toBe(1000);
  });

  it('handles card, credit, refunds and manual cash in/out', () => {
    const s = summarizeShift(shift, {
      orders: [
        order({ paymentMethod: 'card', totalAmount: 200 }),
        order({ paymentMethod: 'credit', totalAmount: 300 }),
        order({ originalOrderId: 'x', totalAmount: -75 }),
      ],
      movements: [move({ type: 'in', amount: 100 }), move({ type: 'out', amount: 40 })],
    });
    expect(s.cardSales).toBe(200);
    expect(s.creditSales).toBe(300);
    expect(s.cashRefunds).toBe(75);
    expect(s.exchangeCount).toBe(1);
    expect(s.cashIn).toBe(100);
    expect(s.cashOut).toBe(40);
    expect(s.expectedCash).toBe(1000 - 75 + 100 - 40);
  });
});

describe('tills', () => {
  const shift = (over: Partial<CashShift>): CashShift => ({
    id: 's1',
    userId: 'u1',
    userName: 'A',
    openedAt: '2026-05-01T08:00:00.000Z',
    openingCash: 0,
    ...over,
  });

  it('finds the open shift of this till only', () => {
    const shifts = [shift({ id: 'a', tillId: 'till-A' }), shift({ id: 'b', tillId: 'till-B' })];
    expect(findOpenShift(shifts, 'u1', 'till-A')?.id).toBe('a');
    expect(findOpenShift(shifts, 'u1', 'till-C')).toBeUndefined();
  });

  it('lets a shift or bill from before tills match any till', () => {
    expect(findOpenShift([shift({ id: 'old' })], 'u1', 'till-A')?.id).toBe('old');
    const order = { cashierId: 'u1', createdAt: '2026-05-01T09:00:00.000Z' };
    expect(isOrderInShift(order, shift({ tillId: 'till-A' }))).toBe(true);
  });

  it('keeps a bill out of another till\'s shift of the same cashier', () => {
    const order = { cashierId: 'u1', createdAt: '2026-05-01T09:00:00.000Z', tillId: 'till-B' };
    expect(isOrderInShift(order, shift({ tillId: 'till-A' }))).toBe(false);
    expect(isOrderInShift(order, shift({ tillId: 'till-B' }))).toBe(true);
  });
});
