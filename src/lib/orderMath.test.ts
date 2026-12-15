import { describe, expect, it } from 'vitest';
import {
  computeEditedOrderTotals,
  computeSaleTotals,
  formatRounding,
  getOrderBreakdown,
  roundToRupee,
} from './orderMath';
import { computeExchange } from './exchange';
import type { Order, OrderItem } from '@/types/pos';

const line = (unitPrice: number, quantity: number, discountAmount = 0, discountType: 'fixed' | 'percentage' = 'fixed') => ({
  unitPrice,
  quantity,
  discountAmount,
  discountType,
});

/** subtotal - bill discount + tax + card fee + rounding must be the total, to the paisa. */
const adds = (t: ReturnType<typeof computeSaleTotals>) =>
  Math.round((t.subtotal - t.globalDiscount + t.taxAmount + t.cardFeeAmount + t.roundingAmount) * 100) / 100;

describe('roundToRupee', () => {
  it('rounds halves away from zero, both ways', () => {
    expect(roundToRupee(100.5)).toBe(101);
    expect(roundToRupee(-100.5)).toBe(-101);
    expect(roundToRupee(100.49)).toBe(100);
    expect(roundToRupee(-100.49)).toBe(-100);
  });

  it('never returns negative zero', () => {
    expect(Object.is(roundToRupee(-0.4), 0)).toBe(true);
    expect(Object.is(roundToRupee(0), 0)).toBe(true);
  });
});

describe('formatRounding', () => {
  it('always shows the sign and paisa', () => {
    expect(formatRounding(0.4)).toBe('+0.40');
    expect(formatRounding(-0.25)).toBe('-0.25');
  });
});

describe('computeSaleTotals', () => {
  it('prices fractional quantities line by line, to the paisa', () => {
    // 0.75 kg at 333.33 = 249.9975 -> 250.00 ; 1.5 kg at 10.01 = 15.015 -> 15.02
    const t = computeSaleTotals({ lines: [line(333.33, 0.75), line(10.01, 1.5)], globalDiscount: 0, globalDiscountType: 'fixed', taxRate: 0 });
    expect(t.subtotal).toBe(265.02);
    expect(t.totalAmount).toBe(265);
    expect(adds(t)).toBe(t.totalAmount);
  });

  it('rounds the total to a whole rupee and keeps the difference', () => {
    const t = computeSaleTotals({ lines: [line(99.6, 1)], globalDiscount: 0, globalDiscountType: 'fixed', taxRate: 0 });
    expect(t.totalAmount).toBe(100);
    expect(t.roundingAmount).toBe(0.4);
    expect(adds(t)).toBe(t.totalAmount);
  });

  it('rounds down too', () => {
    const t = computeSaleTotals({ lines: [line(100.3, 1)], globalDiscount: 0, globalDiscountType: 'fixed', taxRate: 0 });
    expect(t.totalAmount).toBe(100);
    expect(t.roundingAmount).toBe(-0.3);
  });

  it('leaves a whole-rupee bill untouched', () => {
    const t = computeSaleTotals({ lines: [line(250, 2)], globalDiscount: 0, globalDiscountType: 'fixed', taxRate: 0 });
    expect(t.totalAmount).toBe(500);
    expect(t.roundingAmount).toBe(0);
  });

  it('adds up with item discount, bill percentage, tax and card fee', () => {
    const t = computeSaleTotals({
      lines: [line(123.45, 3, 10, 'fixed'), line(77.77, 2, 5, 'percentage')],
      globalDiscount: 7.5,
      globalDiscountType: 'percentage',
      taxRate: 17,
      cardFeeRate: 2,
    });
    expect(Number.isInteger(t.totalAmount)).toBe(true);
    expect(adds(t)).toBe(t.totalAmount);
    expect(Math.abs(t.roundingAmount)).toBeLessThanOrEqual(0.5);
    expect(t.cardFeeAmount).toBeGreaterThan(0);
  });

  it('charges no card fee unless a rate is given', () => {
    const t = computeSaleTotals({ lines: [line(100, 1)], globalDiscount: 0, globalDiscountType: 'fixed', taxRate: 10 });
    expect(t.cardFeeAmount).toBe(0);
    expect(t.totalAmount).toBe(110);
  });

  it('returns per-line discounts in order', () => {
    const t = computeSaleTotals({
      lines: [line(100, 2, 10, 'fixed'), line(50, 1, 20, 'percentage')],
      globalDiscount: 0,
      globalDiscountType: 'fixed',
      taxRate: 0,
    });
    expect(t.itemDiscounts).toEqual([20, 10]);
    expect(t.itemDiscountTotal).toBe(30);
  });

  it('a bill discount cannot take the total below zero', () => {
    const t = computeSaleTotals({ lines: [line(50, 1)], globalDiscount: 500, globalDiscountType: 'fixed', taxRate: 17 });
    expect(t.totalAmount).toBe(0);
  });

  it('an empty cart is zero', () => {
    const t = computeSaleTotals({ lines: [], globalDiscount: 0, globalDiscountType: 'fixed', taxRate: 17 });
    expect(t.totalAmount).toBe(0);
    expect(t.roundingAmount).toBe(0);
  });
});

/** An order saved the way createOrder saves it. */
function makeOrder(lines: ReturnType<typeof line>[], extra: Partial<Order> = {}, taxRate = 0) {
  const t = computeSaleTotals({
    lines,
    globalDiscount: extra.billDiscountValue ?? 0,
    globalDiscountType: extra.billDiscountType ?? 'fixed',
    taxRate,
  });
  const order: Order = {
    id: 'o1',
    createdAt: '2026-06-01T10:00:00.000Z',
    cashierId: 'u1',
    cashierName: 'Ali',
    subtotal: t.subtotal,
    taxAmount: t.taxAmount,
    discountAmount: Math.round((t.globalDiscount + t.itemDiscountTotal) * 100) / 100,
    totalAmount: t.totalAmount,
    roundingAmount: t.roundingAmount || undefined,
    paymentMethod: 'cash',
    status: 'completed',
    ...extra,
  };
  const items: OrderItem[] = lines.map((l, i) => ({
    id: `i${i}`,
    orderId: 'o1',
    productId: `p${i}`,
    productName: `Item ${i}`,
    productSku: `SKU${i}`,
    quantity: l.quantity,
    unitPriceAtSale: l.unitPrice,
    discountAmount: t.itemDiscounts[i],
  }));
  return { order, items, totals: t };
}

describe('getOrderBreakdown with rounding', () => {
  it('lines add up to the total on a rounded bill', () => {
    const { order, items } = makeOrder([line(99.6, 1), line(10.1, 3)], {}, 17);
    const b = getOrderBreakdown(order, items);
    const sum = Math.round((b.subtotal - b.discount + order.taxAmount + b.cardFee + b.rounding) * 100) / 100;
    expect(sum).toBe(order.totalAmount);
    expect(b.taxRate).toBe(17);
  });

  it('an old bill with no rounding reads as before', () => {
    const { order, items } = makeOrder([line(100, 1)]);
    const b = getOrderBreakdown({ ...order, roundingAmount: undefined }, items);
    expect(b.rounding).toBe(0);
    expect(b.taxable).toBe(100);
  });
});

describe('computeEditedOrderTotals', () => {
  const edited = (order: Order, oldItems: OrderItem[], qty: number, price: number) =>
    computeEditedOrderTotals({
      existingOrder: order,
      oldItems,
      newItems: [{ unitPrice: price, quantity: qty, discountAmount: 0 }],
      paymentMethod: 'cash',
      fallbackTaxRate: 0,
      fallbackCardFeePercent: 0,
    });

  it('keeps a percentage bill discount when the quantity changes', () => {
    const { order, items } = makeOrder([line(100, 1)], { billDiscountType: 'percentage', billDiscountValue: 10 });
    expect(order.totalAmount).toBe(90);
    const t = edited(order, items, 3, 100);
    expect(t.globalDiscount).toBe(30);
    expect(t.totalAmount).toBe(270);
  });

  it('keeps a rupee bill discount as an amount', () => {
    const { order, items } = makeOrder([line(100, 1)], { billDiscountType: 'fixed', billDiscountValue: 10 });
    const t = edited(order, items, 3, 100);
    expect(t.globalDiscount).toBe(10);
    expect(t.totalAmount).toBe(290);
  });

  it('rounds the edited total to a whole rupee', () => {
    const { order, items } = makeOrder([line(100, 1)]);
    const t = edited(order, items, 1, 99.6);
    expect(t.totalAmount).toBe(100);
    expect(t.roundingAmount).toBe(0.4);
  });

  it('an old percentage discount without a saved type keeps its rupee amount', () => {
    const { order, items } = makeOrder([line(100, 1)], { billDiscountValue: undefined });
    const withDiscount: Order = { ...order, discountAmount: 10, totalAmount: 90, subtotal: 100 };
    const t = edited(withDiscount, items, 2, 100);
    expect(t.globalDiscount).toBe(10);
  });
});

describe('computeExchange rounding', () => {
  it('returning a whole rounded bill refunds exactly what was paid', () => {
    const { order, items } = makeOrder([line(99.6, 1)], {}, 0);
    expect(order.totalAmount).toBe(100);
    const { totals } = computeExchange({
      original: order,
      originalItems: items,
      returns: [{ item: items[0], alreadyReturned: 0, quantity: 1 }],
      newItems: [],
      paymentMethod: 'cash',
      taxRate: 0,
      cardFeePercent: 0,
    });
    expect(totals.totalAmount).toBe(-100);
  });

  it('the difference of an exchange is a whole number of rupees', () => {
    const { order, items } = makeOrder([line(50.5, 2)], {}, 0);
    const { totals } = computeExchange({
      original: order,
      originalItems: items,
      returns: [{ item: items[0], alreadyReturned: 0, quantity: 1 }],
      newItems: [{ productId: 'n', productName: 'New', productSku: 'N', quantity: 1, unitPrice: 77.77, discountAmount: 0 }],
      paymentMethod: 'cash',
      taxRate: 0,
      cardFeePercent: 0,
    });
    expect(Number.isInteger(totals.totalAmount)).toBe(true);
    expect(totals.totalAmount).toBe(27);
    expect(Math.abs(totals.roundingAmount)).toBeLessThanOrEqual(0.5);
  });
});
