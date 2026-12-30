import { describe, expect, it } from 'vitest';
import { amountPaidBy, balanceFor, cardFeeInside, paymentParts, paymentSummary, splitProblem, splitReceiptRows } from './payments';
import { computeSaleTotals } from './orderMath';
import { cashOfOrder, summarizeShift } from './shifts';
import type { CashShift, Order } from '@/types/pos';

const split = (payments: Order['payments'], total: number) => ({ paymentMethod: 'split' as const, payments, totalAmount: total });

describe('payment parts', () => {
  it('an ordinary bill is one part for the whole total', () => {
    expect(paymentParts({ paymentMethod: 'card', totalAmount: 500 })).toEqual([
      { method: 'card', amount: 500, transferType: undefined, transactionId: undefined },
    ]);
    expect(amountPaidBy({ paymentMethod: 'cash', totalAmount: 500 }, 'cash')).toBe(500);
    expect(amountPaidBy({ paymentMethod: 'cash', totalAmount: 500 }, 'credit')).toBe(0);
  });

  it('a split bill counts each part under its own way of paying', () => {
    const o = split([{ method: 'cash', amount: 700 }, { method: 'credit', amount: 300 }], 1000);
    expect(amountPaidBy(o, 'cash')).toBe(700);
    expect(amountPaidBy(o, 'credit')).toBe(300);
    expect(amountPaidBy(o, 'card')).toBe(0);
    expect(paymentSummary(o, (n) => `Rs ${n}`)).toBe('Cash Rs 700 + Credit Rs 300');
  });

  it('prints one receipt row per part, with cash given and change', () => {
    const o = { ...split([{ method: 'cash', amount: 700 }, { method: 'transfer', amount: 300, transferType: 'bank' as const, transactionId: 'T9' }], 1000), amountTendered: 1000, changeGiven: 300 };
    expect(splitReceiptRows(o, (n) => `Rs ${n}`)).toEqual([
      ['Cash', 'Rs 700'],
      ['Transfer (bank)', 'Rs 300'],
      ['TID', 'T9'],
      ['Cash given', 'Rs 1000'],
      ['Change', 'Rs 300'],
    ]);
    expect(splitReceiptRows({ paymentMethod: 'cash', totalAmount: 5 }, String)).toEqual([]);
  });
});

describe('splitProblem', () => {
  const cash = { method: 'cash' as const, amount: 600 };
  const card = { method: 'card' as const, amount: 400 };
  it('accepts parts that add up', () => expect(splitProblem([cash, card], 1000, false)).toBeNull());
  it('needs two different ways', () => {
    expect(splitProblem([cash], 600, false)).toMatch(/at least two/);
    expect(splitProblem([cash, { ...cash }], 1200, false)).toMatch(/once/);
  });
  it('refuses wrong sums, fractions and zero', () => {
    expect(splitProblem([cash, { ...card, amount: 300 }], 1000, false)).toMatch(/add up to Rs 900/);
    expect(splitProblem([cash, { ...card, amount: 399.5 }], 999.5, false)).toMatch(/whole-rupee/);
    expect(splitProblem([cash, { ...card, amount: 0 }], 600, false)).toMatch(/above 0/);
  });
  it('credit needs a customer, transfer needs its id', () => {
    const credit = { method: 'credit' as const, amount: 400 };
    expect(splitProblem([cash, credit], 1000, false)).toMatch(/needs a customer/);
    expect(splitProblem([cash, credit], 1000, true)).toBeNull();
    expect(splitProblem([cash, { method: 'transfer', amount: 400 }], 1000, true)).toMatch(/transaction id/);
  });
});

describe('card fee on a split bill', () => {
  const lines = [{ unitPrice: 1000, quantity: 1, discountAmount: 0, discountType: 'fixed' as const }];
  const totalFor = (card: number) =>
    computeSaleTotals({ lines, globalDiscount: 0, globalDiscountType: 'fixed', taxRate: 0, cardFeeRate: 3, cardFeeAmount: cardFeeInside(card, 3) }).totalAmount;

  it('takes the fee out of the card part only', () => {
    expect(cardFeeInside(412, 3)).toBe(12);
    expect(cardFeeInside(500, 0)).toBe(0);
    expect(totalFor(0)).toBe(1000);
    expect(totalFor(412)).toBe(1012);
  });

  it('fills a way of paying so the parts add up exactly', () => {
    // cash 600 typed, card takes the rest: fee is 3% of the 400 of goods it pays for
    const card = balanceFor('card', { cash: 600 }, totalFor);
    expect(card + 600).toBe(totalFor(card));
    expect(card).toBe(412);
    // card 412 typed, cash takes the rest
    expect(balanceFor('cash', { card: 412 }, totalFor)).toBe(600);
    expect(balanceFor('cash', { card: 5000 }, totalFor)).toBe(0);
  });
});

describe('cash and shifts with a split bill', () => {
  it('only the cash part goes in the drawer, and a cancelled bill puts none', () => {
    const o = split([{ method: 'cash', amount: 700 }, { method: 'card', amount: 300 }], 1000);
    expect(cashOfOrder({ ...o, status: 'completed' })).toBe(700);
    expect(cashOfOrder({ ...o, status: 'refunded' })).toBe(0);
  });

  it('a shift counts each part under its own way of paying', () => {
    const shift: CashShift = { id: 's1', userId: 'u1', userName: 'A', openedAt: '2025-01-01T08:00:00Z', openingCash: 0 };
    const order = {
      id: 'o1',
      createdAt: '2025-01-01T09:00:00Z',
      cashierId: 'u1',
      cashierName: 'A',
      subtotal: 1000,
      taxAmount: 0,
      discountAmount: 0,
      totalAmount: 1000,
      paymentMethod: 'split',
      payments: [
        { method: 'cash', amount: 500 },
        { method: 'card', amount: 200 },
        { method: 'credit', amount: 300 },
      ],
      status: 'credit',
    } as Order;
    const s = summarizeShift(shift, { orders: [order], movements: [], transactions: [] } as never);
    expect(s.cashSales).toBe(500);
    expect(s.cardSales).toBe(200);
    expect(s.creditSales).toBe(300);
    expect(s.billCount).toBe(1);
  });
});
