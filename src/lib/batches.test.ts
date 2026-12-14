import { describe, expect, it } from 'vitest';
import type { StockBatch } from '@/types/pos';
import {
  allocationMoves,
  applyMoves,
  averageCost,
  nearestExpiry,
  pickBatches,
  releaseAllocations,
  remainingAllocations,
  stockBySupplier,
} from './batches';

const batch = (id: string, over: Partial<StockBatch> = {}): StockBatch => ({
  id,
  productId: 'p',
  supplierId: id,
  unitCost: 10,
  quantityReceived: 10,
  quantityRemaining: 10,
  receivedAt: '2026-01-01T00:00:00Z',
  ...over,
});

// The same medicine from two suppliers: B was received later but expires sooner.
const A = batch('A', { unitCost: 10, quantityRemaining: 30, expiryDate: '2027-06-30' });
const B = batch('B', { unitCost: 12, quantityRemaining: 20, expiryDate: '2027-01-31', receivedAt: '2026-02-01T00:00:00Z' });

describe('pickBatches', () => {
  it('uses the earliest expiry first and splits across batches', () => {
    const picked = pickBatches([A, B], 'p', 25, 0, '2026-12-14');
    expect(picked.map((a) => [a.batchId, a.quantity, a.unitCost])).toEqual([
      ['B', 20, 12],
      ['A', 5, 10],
    ]);
    expect(averageCost(picked)).toBeCloseTo((20 * 12 + 5 * 10) / 25);
  });

  it('keeps expired stock for last when selling, but not for a write-off', () => {
    const old = batch('OLD', { expiryDate: '2026-01-31', quantityRemaining: 5 });
    expect(pickBatches([old, B], 'p', 1, 0, '2026-12-14')[0].batchId).toBe('B');
    expect(pickBatches([old, B], 'p', 1, 0)[0].batchId).toBe('OLD');
  });

  it('puts what no batch covers on the opening batch', () => {
    const picked = pickBatches([B], 'p', 23, 9);
    expect(picked[1]).toMatchObject({ batchId: 'open-p', quantity: 3, unitCost: 9 });
  });

  it('ignores other products and empty batches', () => {
    const picked = pickBatches([batch('X', { productId: 'q' }), batch('E', { quantityRemaining: 0 }), A], 'p', 1, 0);
    expect(picked.map((a) => a.batchId)).toEqual(['A']);
  });
});

describe('returns', () => {
  const sold = pickBatches([A, B], 'p', 25, 0);

  it('gives back the last units taken first', () => {
    const { released, kept } = releaseAllocations(sold, 8);
    expect(released.map((a) => [a.batchId, a.quantity])).toEqual([['A', 5], ['B', 3]]);
    expect(kept.map((a) => [a.batchId, a.quantity])).toEqual([['B', 17]]);
  });

  it('does not give the same units back twice', () => {
    const first = releaseAllocations(sold, 8).released.map((a) => ({ ...a, quantity: -a.quantity }));
    expect(remainingAllocations(sold, first).map((a) => [a.batchId, a.quantity])).toEqual([['B', 17]]);
  });

  it('restores stock exactly when a sale is cancelled', () => {
    const afterSale = applyMoves([A, B], 'p', allocationMoves(sold, -1), 'now').batches;
    expect(afterSale.map((b) => b.quantityRemaining)).toEqual([25, 0]);
    const afterCancel = applyMoves(afterSale, 'p', allocationMoves(sold, 1), 'now').batches;
    expect(afterCancel.map((b) => b.quantityRemaining)).toEqual([30, 20]);
  });
});

describe('summaries', () => {
  it('lists stock per supplier and what has none', () => {
    expect(stockBySupplier(55, [A, B])).toEqual([
      { supplierId: 'A', quantity: 30 },
      { supplierId: 'B', quantity: 20 },
      { quantity: 5 },
    ]);
  });

  it('finds the nearest expiry that still has stock', () => {
    expect(nearestExpiry([A, B])).toBe('2027-01-31');
    expect(nearestExpiry([A, { ...B, quantityRemaining: 0 }])).toBe('2027-06-30');
  });
});
