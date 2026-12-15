import { describe, expect, it } from 'vitest';
import {
  expiredStockIssue,
  expiredUnitsByProduct,
  expiredUnitsFor,
  pickBatches,
  sellableStock,
} from './batches';
import type { StockBatch } from '@/types/pos';

const TODAY = '2026-06-15';

const batch = (id: string, productId: string, remaining: number, expiryDate?: string): StockBatch => ({
  id,
  productId,
  unitCost: 10,
  quantityReceived: remaining,
  quantityRemaining: remaining,
  expiryDate,
  receivedAt: '2026-01-01T00:00:00.000Z',
});

describe('expiredUnitsFor', () => {
  it('counts only batches past their expiry date', () => {
    const batches = [batch('a', 'p', 4, '2026-06-14'), batch('b', 'p', 6, '2026-06-15'), batch('c', 'p', 5)];
    // Expiring today is still sellable: expired from the next day.
    expect(expiredUnitsFor(batches, 15, undefined, TODAY)).toBe(4);
  });

  it('ignores empty batches', () => {
    expect(expiredUnitsFor([batch('a', 'p', 0, '2020-01-01')], 0, undefined, TODAY)).toBe(0);
  });

  it('never reports more than is in stock', () => {
    expect(expiredUnitsFor([batch('a', 'p', 9, '2020-01-01')], 3, undefined, TODAY)).toBe(3);
  });

  it('uses the product expiry when no batch holds stock', () => {
    expect(expiredUnitsFor([], 7, '2026-01-01', TODAY)).toBe(7);
    expect(expiredUnitsFor([], 7, '2026-12-01', TODAY)).toBe(0);
    expect(expiredUnitsFor([], 7, undefined, TODAY)).toBe(0);
    expect(expiredUnitsFor([], 0, '2026-01-01', TODAY)).toBe(0);
  });

  it('trusts the batches over the product expiry when they hold stock', () => {
    expect(expiredUnitsFor([batch('a', 'p', 5, '2027-01-01')], 5, '2020-01-01', TODAY)).toBe(0);
  });
});

describe('expiredUnitsByProduct', () => {
  it('lists only products with expired units', () => {
    const batches = [batch('a', 'p1', 4, '2026-01-01'), batch('b', 'p2', 4, '2027-01-01')];
    const products = [
      { id: 'p1', stockQuantity: 4, expiryDate: undefined },
      { id: 'p2', stockQuantity: 4, expiryDate: undefined },
      { id: 'p3', stockQuantity: 2, expiryDate: '2025-01-01' },
    ];
    const result = expiredUnitsByProduct(batches, products, TODAY);
    expect(result.get('p1')).toBe(4);
    expect(result.has('p2')).toBe(false);
    expect(result.get('p3')).toBe(2);
  });
});

describe('expiredStockIssue', () => {
  it('is null when the units asked for fit in the in-date stock', () => {
    expect(expiredStockIssue(10, 4, 6)).toBeNull();
    expect(expiredStockIssue(10, 0, 50)).toBeNull();
  });

  it('flags a sale that would use expired units', () => {
    expect(expiredStockIssue(10, 4, 7)).toEqual({ expiredUnits: 4, sellableUnits: 6 });
  });

  it('flags everything when all the stock is expired', () => {
    expect(expiredStockIssue(5, 5, 1)).toEqual({ expiredUnits: 5, sellableUnits: 0 });
  });
});

describe('sellableStock', () => {
  it('never goes below zero', () => {
    expect(sellableStock(3, 5)).toBe(0);
    expect(sellableStock(10, 4)).toBe(6);
  });
});

describe('pickBatches with expired stock', () => {
  const batches = [batch('old', 'p', 5, '2026-01-01'), batch('good', 'p', 5, '2027-01-01')];

  it('skips expired batches when they are not allowed', () => {
    const picked = pickBatches(batches, 'p', 3, 10, TODAY, false);
    expect(picked.map((a) => a.batchId)).toEqual(['good']);
  });

  it('uses expired batches last when allowed', () => {
    const picked = pickBatches(batches, 'p', 7, 10, TODAY, true);
    expect(picked.map((a) => [a.batchId, a.quantity])).toEqual([
      ['good', 5],
      ['old', 2],
    ]);
  });

  it('puts what the good batches cannot cover on the opening batch, not on expired ones', () => {
    const picked = pickBatches(batches, 'p', 7, 10, TODAY, false);
    expect(picked.map((a) => [a.batchId, a.quantity])).toEqual([
      ['good', 5],
      ['open-p', 2],
    ]);
  });
});
