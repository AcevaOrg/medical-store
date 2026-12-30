import { describe, expect, it } from 'vitest';
import type { StockBatch } from '@/types/pos';
import {
  allocationMoves,
  applyMoves,
  averageCost,
  nearestExpiry,
  pickBatches,
  planBatchRemoval,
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

import { isRepeatedInvoice, isSensibleExpiry } from './batches';

describe('isSensibleExpiry', () => {
  it('accepts real dates in a sensible year', () => {
    expect(isSensibleExpiry('2027-12-31')).toBe(true);
    expect(isSensibleExpiry('2000-01-01')).toBe(true);
  });
  it('rejects typos and impossible dates', () => {
    expect(isSensibleExpiry('0026-05-01')).toBe(false);
    expect(isSensibleExpiry('1999-12-31')).toBe(false);
    expect(isSensibleExpiry('2101-01-01')).toBe(false);
    expect(isSensibleExpiry('2026-02-30')).toBe(false);
    expect(isSensibleExpiry('05/01/2026')).toBe(false);
    expect(isSensibleExpiry('')).toBe(false);
  });
});

describe('isRepeatedInvoice', () => {
  const purchases = [
    { supplierId: 's1', invoiceNumber: 'INV-100' },
    { supplierId: 's2', invoiceNumber: 'INV-200' },
    { supplierId: 's1' },
  ];
  it('finds the same number for the same supplier, ignoring case and spaces', () => {
    expect(isRepeatedInvoice(purchases, 's1', ' inv-100 ')).toBe(true);
  });
  it('allows the same number for another supplier, and blanks', () => {
    expect(isRepeatedInvoice(purchases, 's1', 'INV-200')).toBe(false);
    expect(isRepeatedInvoice(purchases, 's1', '')).toBe(false);
  });
});

import { applyMovesMany } from './batches';

describe('applyMovesMany', () => {
  const batch = (id: string, productId: string, quantityRemaining: number) =>
    ({ id, productId, unitCost: 5, quantityReceived: quantityRemaining, quantityRemaining, receivedAt: 'x' }) as StockBatch;
  const move = (batchId: string, delta: number) => ({ batchId, unitCost: 5, delta });

  it('gives the same result as applying product by product', () => {
    const start = [batch('b1', 'p1', 10), batch('b2', 'p2', 20), batch('b3', 'p3', 5)];
    const work = [
      { productId: 'p1', move: move('b1', -3) },
      { productId: 'p2', move: move('b2', -20) },
      { productId: 'p1', move: move('b1', -2) },
    ];
    const many = applyMovesMany(start, work, 'now').batches;
    let step = start;
    for (const w of work) step = applyMoves(step, w.productId, [w.move], 'now').batches;
    expect(many).toEqual(step);
    expect(many.map((b) => b.quantityRemaining)).toEqual([5, 0, 5]);
  });

  it('does not change the list it was given, and creates missing batches', () => {
    const start = [batch('b1', 'p1', 10)];
    const out = applyMovesMany(start, [{ productId: 'p9', move: move('new', 4) }], 'now');
    expect(start[0].quantityRemaining).toBe(10);
    expect(out.created.map((b) => b.id)).toEqual(['new']);
    expect(out.batches.find((b) => b.id === 'new')?.quantityRemaining).toBe(4);
  });
});

describe('planBatchRemoval', () => {
  const batch = { id: 'b1', supplierId: 's1', unitCost: 12, quantityRemaining: 5 };

  it('plans a negative move from that batch', () => {
    expect(planBatchRemoval(batch, 3)).toEqual({
      ok: true,
      moves: [{ batchId: 'b1', supplierId: 's1', unitCost: 12, delta: -3 }],
    });
  });

  it('refuses more than the batch holds, fractions, zero and a missing batch', () => {
    expect(planBatchRemoval(batch, 6).ok).toBe(false);
    expect(planBatchRemoval(batch, 1.5).ok).toBe(false);
    expect(planBatchRemoval(batch, 0).ok).toBe(false);
    expect(planBatchRemoval(undefined, 1).ok).toBe(false);
  });
});

describe('decimal quantities (goods sold by weight)', () => {
  it('sells and gives back fractions without drift', () => {
    const rice = [batch('R', { quantityReceived: 5, quantityRemaining: 5 })];
    // 0.1 + 0.2 must leave exactly 4.7 behind, not 4.699999999.
    let shelf = rice;
    for (const q of [0.1, 0.2]) {
      const picked = pickBatches(shelf, 'p', q, 10);
      shelf = applyMoves(shelf, 'p', allocationMoves(picked, -1), 'now').batches;
    }
    expect(shelf[0].quantityRemaining).toBe(4.7);

    const picked = pickBatches(shelf, 'p', 0.3, 10);
    const { released } = releaseAllocations(picked, 0.1);
    expect(released.reduce((s, a) => s + a.quantity, 0)).toBe(0.1);
  });

  it('writes off a fraction only for a product that allows it', () => {
    const b = { id: 'x', supplierId: 's', unitCost: 5, quantityRemaining: 2.5 };
    expect(planBatchRemoval(b, 0.75).ok).toBe(false);
    const plan = planBatchRemoval(b, 0.75, true);
    expect(plan.ok).toBe(true);
    expect(plan.moves[0].delta).toBe(-0.75);
    expect(planBatchRemoval(b, 0.0005, true).ok).toBe(false);
    expect(planBatchRemoval(b, 3, true).ok).toBe(false);
  });
});
