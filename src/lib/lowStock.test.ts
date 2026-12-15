import { describe, expect, it } from 'vitest';
import type { Product } from '@/types/pos';
import { buildStockReport } from '@/lib/reports';
import { formatPKR, formatPKRExact } from '@/lib/format';
import { cartItemCount } from '@/lib/quantity';

const product = (id: string, stock: number, threshold: number): Product =>
  ({ id, name: id, sku: id, categoryId: 'c', stockQuantity: stock, costPrice: 1, sellingPrice: 2, lowStockThreshold: threshold }) as Product;

describe('stock report levels', () => {
  const report = buildStockReport({
    products: [product('plenty', 50, 10), product('atLevel', 10, 10), product('under', 3, 10), product('gone', 0, 10), product('negative', -2, 10), product('weight', 0.5, 1)],
    categories: [],
    orders: [],
    orderItems: [],
    slowDays: 30,
    expiryDays: 30,
    today: '2026-06-01',
  });
  const status = (id: string) => report.rows.find((r) => r.id === id)?.status;

  it('calls stock at or under the alert level low, and nothing left out', () => {
    expect(status('plenty')).toBe('ok');
    expect(status('atLevel')).toBe('low');
    expect(status('under')).toBe('low');
    expect(status('weight')).toBe('low');
    expect(status('gone')).toBe('out');
    expect(status('negative')).toBe('out');
  });

  it('counts them and carries the alert level into the row', () => {
    expect(report.lowCount).toBe(3);
    expect(report.outCount).toBe(2);
    expect(report.rows.find((r) => r.id === 'under')?.lowStockThreshold).toBe(10);
  });
});

describe('price and count display', () => {
  it('shows paisa on prices but not on whole amounts', () => {
    expect(formatPKRExact(33.33)).toBe('PKR 33.33');
    expect(formatPKRExact(350)).toBe('PKR 350');
    expect(formatPKRExact(1250.5)).toBe('PKR 1,250.5');
    expect(formatPKR(33.33)).toBe('PKR 33');
  });

  it('counts a weight line as one item and whole lines by quantity', () => {
    const strips = { quantity: 3, product: {} };
    const honey = { quantity: 0.75, product: { allowDecimal: true } };
    const packed = { quantity: 2, pack: {}, product: { allowDecimal: true } };
    expect(cartItemCount([strips, honey])).toBe(4);
    expect(cartItemCount([packed])).toBe(2);
    expect(cartItemCount([])).toBe(0);
  });
});
