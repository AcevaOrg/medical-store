import { describe, expect, it } from 'vitest';
import type { OrderItem, Product, StockBatch, Supplier, SupplierExchange } from '@/types/pos';
import { addMonths } from '@/lib/dates';
import {
  buildExchange,
  countNearExpiry,
  exchangeInvoiceNumber,
  nearExpiryBatches,
  undoBlockReason,
  validateExchangeLines,
} from '@/lib/expiryExchange';
import { applyMoves } from '@/lib/batches';
import { buildSupplierProductStats } from '@/lib/supplierStock';

const TODAY = '2026-12-15';
const batch = (id: string, over: Partial<StockBatch> = {}): StockBatch => ({
  id,
  productId: 'p',
  supplierId: 's1',
  unitCost: 10,
  quantityReceived: 30,
  quantityRemaining: 30,
  expiryDate: '2027-04-01',
  receivedAt: '2026-01-01T00:00:00Z',
  ...over,
});

describe('addMonths', () => {
  it('clamps to the end of a shorter month', () => {
    expect(addMonths('2026-08-31', 6)).toBe('2027-02-28');
    expect(addMonths('2026-12-15', 6)).toBe('2027-06-15');
    expect(addMonths('2026-11-30', 3)).toBe('2027-02-28');
  });
});

describe('nearExpiryBatches', () => {
  const all = [
    batch('soon'),
    batch('expired', { expiryDate: '2026-10-01' }),
    batch('far', { expiryDate: '2028-01-01' }),
    batch('empty', { quantityRemaining: 0 }),
    batch('other', { supplierId: 's2' }),
    batch('nosup', { supplierId: undefined, expiryDate: '2027-05-01' }),
    batch('nodate', { expiryDate: undefined }),
  ];
  it('lists batches within the window, expired included, soonest first', () => {
    expect(nearExpiryBatches(all, 's1', 6, TODAY).map((b) => b.id)).toEqual(['expired', 'soon', 'nosup']);
  });
  it('skips batches with no stock or another supplier', () => {
    const ids = nearExpiryBatches(all, 's1', 6, TODAY).map((b) => b.id);
    expect(ids).not.toContain('empty');
    expect(ids).not.toContain('other');
  });
  it('lists everything, undated stock last, when no window is chosen', () => {
    const ids = nearExpiryBatches(all, 's1', null, TODAY).map((b) => b.id);
    expect(ids).toContain('far');
    expect(ids[ids.length - 1]).toBe('nodate');
  });
  it('counts near-expiry batches of every supplier', () => {
    expect(countNearExpiry(all, 6, TODAY)).toBe(4);
  });
});

describe('validateExchangeLines', () => {
  const batches = [batch('a')];
  const line = (over = {}) => ({ batchId: 'a', quantity: 10, newExpiry: '2028-06-01', ...over });
  it('accepts a valid split', () => {
    expect(validateExchangeLines([line({ quantity: 20 }), line({ quantity: 10, newExpiry: '2028-09-01' })], batches, TODAY)).toBeNull();
  });
  it('rejects more than the stock left across splits', () => {
    expect(validateExchangeLines([line({ quantity: 20 }), line({ quantity: 11 })], batches, TODAY)).toMatch(/Only 30 left/);
  });
  it('rejects fractions, zero and unknown batches', () => {
    expect(validateExchangeLines([line({ quantity: 1.5 })], batches, TODAY)).toMatch(/whole units/);
    expect(validateExchangeLines([line({ quantity: 1.5 })], batches, TODAY, () => true)).toBeNull();
    expect(validateExchangeLines([line({ quantity: 0 })], batches, TODAY)).toMatch(/above 0/);
    expect(validateExchangeLines([line({ batchId: 'zz' })], batches, TODAY)).toMatch(/no longer exists/);
    expect(validateExchangeLines([], batches, TODAY)).toMatch(/at least one/);
  });
  it('rejects a new expiry that is invalid, past or not later than the old one', () => {
    expect(validateExchangeLines([line({ newExpiry: '' })], batches, TODAY)).toMatch(/valid/);
    expect(validateExchangeLines([line({ newExpiry: '2026-12-15' })], batches, TODAY)).toMatch(/future/);
    expect(validateExchangeLines([line({ newExpiry: '2027-04-01' })], batches, TODAY)).toMatch(/later/);
  });
});

describe('exchangeInvoiceNumber', () => {
  it('formats the date and pads the number', () => {
    expect(exchangeInvoiceNumber('2026-12-15', 42)).toBe('EXC-20261215-000042');
  });
});

describe('buildExchange', () => {
  let n = 0;
  const run = (batches: StockBatch[], lines: { batchId: string; quantity: number; newExpiry: string }[]) =>
    buildExchange({
      lines,
      batches,
      productNames: new Map([['p', 'Panadol']]),
      supplierId: 's2',
      exchangeId: 'x1',
      invoiceNumber: 'EXC-1',
      now: '2026-12-15T10:00:00Z',
      newId: () => `new${++n}`,
    });

  it('keeps the total stock and cost, and records both sides', () => {
    const start = [batch('a')];
    const { newBatches, items, moves } = run(start, [
      { batchId: 'a', quantity: 20, newExpiry: '2028-06-01' },
      { batchId: 'a', quantity: 10, newExpiry: '2028-09-01' },
    ]);
    expect(newBatches.map((b) => [b.quantityReceived, b.expiryDate, b.unitCost, b.supplierId, b.replacesBatchId])).toEqual([
      [20, '2028-06-01', 10, 's2', 'a'],
      [10, '2028-09-01', 10, 's2', 'a'],
    ]);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ fromBatchId: 'a', oldExpiry: '2027-04-01', quantity: 20 });

    let shelf = [...start, ...newBatches];
    shelf = applyMoves(shelf, 'p', moves.get('p')!, '2026-12-15T10:00:00Z').batches;
    expect(shelf.reduce((s, b) => s + b.quantityRemaining, 0)).toBe(30);
    expect(shelf.find((b) => b.id === 'a')!.quantityRemaining).toBe(0);
  });
});

describe('undoBlockReason', () => {
  const exchange = {
    id: 'x1',
    items: [{ productId: 'p', fromBatchId: 'a', toBatchId: 'b', quantity: 10 }],
  } as unknown as SupplierExchange;
  it('allows undo while the fresh stock is untouched', () => {
    expect(undoBlockReason(exchange, [batch('a', { quantityRemaining: 0 }), batch('b', { quantityRemaining: 10 })], [])).toBeNull();
  });
  it('blocks it once some fresh stock was sold', () => {
    expect(undoBlockReason(exchange, [batch('a'), batch('b', { quantityRemaining: 9 })], [])).toMatch(/sold/);
  });
  it('blocks it when a bill line took units from the fresh batch', () => {
    const lines = [{ batchAllocations: [{ batchId: 'b', quantity: 1, unitCost: 10 }] }] as unknown as OrderItem[];
    expect(undoBlockReason(exchange, [batch('a'), batch('b', { quantityRemaining: 10 })], lines)).toMatch(/sold/);
  });
  it('blocks it when a batch is gone', () => {
    expect(undoBlockReason(exchange, [batch('a')], [])).toMatch(/no longer exists/);
  });
});

describe('supplier stats after an exchange', () => {
  const products = [{ id: 'p', name: 'Panadol', sku: 'P', categoryId: 'c', stockQuantity: 30, costPrice: 10, sellingPrice: 15, lowStockThreshold: 5 }] as Product[];
  const suppliers = [{ id: 's1', name: 'Getz' }, { id: 's2', name: 'Ali' }] as Supplier[];
  const stats = (batches: StockBatch[]) =>
    buildSupplierProductStats({ products, suppliers, stockBatches: batches, categories: [], orders: [], orderItems: [] } as never);

  it('keeps received = in stock when the same supplier exchanges', () => {
    const rows = stats([
      batch('a', { quantityRemaining: 0 }),
      batch('b', { quantityReceived: 30, quantityRemaining: 30, expiryDate: '2028-01-01', replacesBatchId: 'a', exchangeId: 'x' }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ supplier: 'Getz', received: 30, inStock: 30, avgCost: 10 });
  });
  it('moves the units to the supplier that took stock with no supplier', () => {
    const rows = stats([
      batch('a', { supplierId: undefined, quantityRemaining: 0 }),
      batch('b', { supplierId: 's2', quantityReceived: 30, quantityRemaining: 30, replacesBatchId: 'a', exchangeId: 'x' }),
    ]);
    const ali = rows.find((r) => r.supplier === 'Ali')!;
    const none = rows.find((r) => r.supplier !== 'Ali')!;
    expect([ali.received, ali.inStock]).toEqual([30, 30]);
    expect([none.received, none.inStock]).toEqual([0, 0]);
  });
});
