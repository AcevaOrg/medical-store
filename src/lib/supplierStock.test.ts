import { describe, expect, it } from 'vitest';
import type { Order, OrderItem, Product, StockBatch, Supplier } from '@/types/pos';
import { buildSalesProfitReport, buildStockReport } from '@/lib/reports';
import { buildSupplierProductStats } from '@/lib/supplierStock';

const products = [
  { id: 'p', name: 'Panadol', sku: 'P', categoryId: 'c', stockQuantity: 25, costPrice: 12, sellingPrice: 15, lowStockThreshold: 5 },
] as Product[];

const suppliers = [
  { id: 'a', name: 'Getz' },
  { id: 'b', name: 'Ali Traders' },
] as Supplier[];

const batch = (id: string, supplierId: string, unitCost: number, received: number, remaining: number): StockBatch => ({
  id,
  productId: 'p',
  supplierId,
  unitCost,
  quantityReceived: received,
  quantityRemaining: remaining,
  receivedAt: '2026-01-01T00:00:00Z',
});

// 25 sold at 15: all 20 of Ali Traders (cost 12), then 5 of Getz (cost 10).
const stockBatches = [batch('ba', 'a', 10, 30, 25), batch('bb', 'b', 12, 20, 0)];

const orders = [
  { id: 'o', createdAt: '2026-02-01T10:00:00Z', status: 'completed', paymentMethod: 'cash', totalAmount: 375, taxAmount: 0, discountAmount: 0 },
] as Order[];

const orderItems = [
  {
    id: 'i',
    orderId: 'o',
    productId: 'p',
    productName: 'Panadol',
    quantity: 25,
    unitPriceAtSale: 15,
    discountAmount: 0,
    unitCostAtSale: 11.6,
    batchAllocations: [
      { batchId: 'bb', supplierId: 'b', quantity: 20, unitCost: 12 },
      { batchId: 'ba', supplierId: 'a', quantity: 5, unitCost: 10 },
    ],
  },
] as OrderItem[];

const base = { products, categories: [], suppliers, stockBatches, orders, orderItems };
const range = { from: '2026-01-01', to: '2026-12-31' };

describe('profit by supplier', () => {
  it('splits a line between the suppliers its units came from', () => {
    const report = buildSalesProfitReport({ ...base, range, customerTransactions: [] });
    expect(report.bySupplier.map((r) => [r.label, r.quantity, r.sales, r.cost, r.profit])).toEqual([
      ['Ali Traders', 20, 300, 240, 60],
      ['Getz', 5, 75, 50, 25],
    ]);
    expect(report.profit).toBe(85);
  });

  it('keeps lines sold before supplier tracking apart', () => {
    const old = orderItems.map((i) => ({ ...i, batchAllocations: undefined }));
    const report = buildSalesProfitReport({ ...base, orderItems: old, range, customerTransactions: [] });
    expect(report.bySupplier.map((r) => r.label)).toEqual(['Before supplier tracking']);
  });

  it('gives received, in stock and sold per supplier', () => {
    const stats = buildSupplierProductStats(base);
    expect(stats.map((s) => [s.supplier, s.received, s.inStock, s.sold, s.profit])).toEqual([
      ['Ali Traders', 20, 0, 20, 60],
      ['Getz', 30, 25, 5, 25],
    ]);
  });

  it('values stock at what each delivery cost', () => {
    const report = buildStockReport({ ...base, slowDays: 30, expiryDays: 30, today: '2026-02-02' });
    expect(report.costValue).toBe(250);
    expect(report.bySupplier).toEqual([{ supplierKey: 'a', supplier: 'Getz', units: 25, costValue: 250 }]);
  });
});
