import { describe, expect, it } from 'vitest';
import { applyMovesMany, pickBatches, type StockMove } from './batches';
import { buildProductSearchIndex, refreshProductSearchIndex, searchProducts } from './productSearch';
import { buildSalesProfitReport } from './reports';
import { summarizeShift } from './shifts';
import { itemsOfOrder } from './indexes';
import type { CashShift, Order, OrderItem, Product, StockBatch } from '@/types/pos';

/*
 * Speed checks on a big shop: 50,000 products, 100,000 batches, 100,000 bills with 300,000 lines.
 * The limits are generous (a slow test PC must still pass) but a mistake that makes something
 * depend on the whole history again shows up here as a failure, not as a slow till months later.
 */
const PRODUCTS = 50_000;
const BATCHES = 100_000;
const ORDERS = 100_000;

const products: Product[] = Array.from({ length: PRODUCTS }, (_, i) => ({
  id: `p${i}`,
  sku: `SKU-${i}`,
  name: `Medicine ${i} ${i % 7 === 0 ? 'Panadol' : 'Syrup'}`,
  description: '',
  categoryId: `c${i % 40}`,
  unitId: 'unit-pcs',
  costPrice: 10,
  sellingPrice: 15,
  stockQuantity: 100,
  lowStockThreshold: 5,
  barcode: `89${String(i).padStart(10, '0')}`,
  barcodeEnabled: true,
}));

const batches: StockBatch[] = Array.from({ length: BATCHES }, (_, i) => ({
  id: `b${i}`,
  productId: `p${i % PRODUCTS}`,
  unitCost: 10,
  quantityReceived: 50,
  quantityRemaining: 50,
  expiryDate: `2027-${String((i % 12) + 1).padStart(2, '0')}-15`,
  receivedAt: '2026-01-01T00:00:00.000Z',
}));

const orders: Order[] = Array.from({ length: ORDERS }, (_, i) => ({
  id: `o${i}`,
  createdAt: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
  cashierId: i % 10 === 0 ? 'u1' : 'u2',
  cashierName: 'x',
  subtotal: 100,
  taxAmount: 0,
  discountAmount: 0,
  totalAmount: 100,
  paymentMethod: 'cash',
  status: 'completed',
})) as Order[];

const orderItems: OrderItem[] = Array.from({ length: ORDERS * 3 }, (_, i) => ({
  id: `i${i}`,
  orderId: `o${Math.floor(i / 3)}`,
  productId: `p${i % PRODUCTS}`,
  productName: 'x',
  productSku: 'x',
  quantity: 1,
  unitPriceAtSale: 15,
  unitCostAtSale: 10,
  discountAmount: 0,
})) as OrderItem[];

const time = <T,>(fn: () => T): [T, number] => {
  const start = performance.now();
  const out = fn();
  return [out, performance.now() - start];
};

describe('a big shop stays quick', () => {
  it('finds the batches for a 10-line sale', () => {
    const [, ms] = time(() => {
      for (let i = 0; i < 10; i++) pickBatches(batches, `p${i * 997}`, 3, 10, '2026-06-01', false);
    });
    expect(ms).toBeLessThan(300);
  });

  it('moves stock for a 10-line sale in one pass', () => {
    const work = Array.from({ length: 10 }, (_, i) => ({
      productId: `p${i * 997}`,
      move: { batchId: `b${i * 997}`, unitCost: 10, delta: -2 } satisfies StockMove,
    }));
    const [out, ms] = time(() => applyMovesMany(batches, work, 'now'));
    expect(out.batches[0].quantityRemaining).toBe(48);
    expect(batches[0].quantityRemaining).toBe(50); // the list that was passed in is untouched
    expect(ms).toBeLessThan(300);
  });

  it('searches 50,000 products per key press, and scans a barcode instantly', () => {
    const [index, build] = time(() => buildProductSearchIndex(products));
    expect(build).toBeLessThan(2000);
    const [found, search] = time(() => searchProducts(index, 'medicine 14 pan'));
    expect(found.length).toBeGreaterThan(0);
    expect(search).toBeLessThan(200);
    const [hit, scan] = time(() => index.byBarcodeEnabled.get('890000012345'));
    expect(hit?.id).toBe('p12345');
    expect(scan).toBeLessThan(50);
  });

  it('keeps the search index when only stock changes (every sale does that)', () => {
    const index = buildProductSearchIndex(products);
    const afterSale = products.map((p, i) => (i === 5 ? { ...p, stockQuantity: 99 } : p));
    const [next, ms] = time(() => refreshProductSearchIndex(index, afterSale));
    expect(next.entries).toBe(index.entries);
    expect(ms).toBeLessThan(300);
  });

  it('finds a bill\'s lines among 300,000 by lookup', () => {
    itemsOfOrder(orderItems, 'o0'); // first call builds the index for this list
    const [lines, ms] = time(() => itemsOfOrder(orderItems, 'o54321'));
    expect(lines).toHaveLength(3);
    expect(ms).toBeLessThan(20);
  });

  it('works out a shift over 100,000 bills', () => {
    const shift: CashShift = { id: 's', userId: 'u1', userName: 'x', openedAt: '2026-01-01T00:00:00.000Z', openingCash: 0 };
    const [s, ms] = time(() => summarizeShift(shift, { orders, movements: [] }));
    expect(s.billCount).toBe(ORDERS / 10);
    expect(ms).toBeLessThan(1500);
  });

  it('builds the sales report for a year of bills', () => {
    const [report, ms] = time(() =>
      buildSalesProfitReport({
        range: { from: '2026-01-01', to: '2026-12-31' },
        orders,
        orderItems,
        products: products.slice(0, 1000),
        categories: [],
        customerTransactions: [],
      })
    );
    expect(report.averageBill).toBeGreaterThan(0);
    expect(ms).toBeLessThan(8000);
  });
});
