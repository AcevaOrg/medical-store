import { describe, expect, it } from 'vitest';
import {
  cartKey,
  cartUnitPrice,
  cartUnits,
  cleanPacks,
  orderItemUnits,
  packByBarcode,
  packLineName,
  packsProblem,
  unitsByProduct,
} from './packs';
import { buildProductSearchIndex, refreshProductSearchIndex } from './productSearch';
import { computeSaleTotals } from './orderMath';
import { editBlockReason, getReturnableLines } from './exchange';
import type { CartItem, Order, OrderItem, Product, ProductPack } from '@/types/pos';

const strip: ProductPack = { id: 'pk1', name: 'Strip of 10', unitsPerPack: 10, price: 90, barcode: 'PACK-1' };
const box: ProductPack = { id: 'pk2', name: 'Box of 100', unitsPerPack: 100, price: 800 };
const product = (over: Partial<Product> = {}): Product => ({
  id: 'p1',
  sku: 'PARA',
  name: 'Panadol',
  description: '',
  categoryId: 'c',
  unitId: 'u',
  costPrice: 6,
  sellingPrice: 10,
  stockQuantity: 500,
  lowStockThreshold: 10,
  barcode: 'UNIT-1',
  barcodeEnabled: true,
  packs: [strip, box],
  ...over,
});
const line = (over: Partial<CartItem> = {}): CartItem => ({ product: product(), quantity: 1, discountAmount: 0, discountType: 'fixed', ...over });

describe('cart lines with packs', () => {
  it('tells a product apart from each of its packs', () => {
    expect(cartKey(line())).toBe('p1');
    expect(cartKey(line({ pack: strip }))).toBe('p1#pk1');
    expect(cartKey(line({ pack: box }))).toBe('p1#pk2');
  });

  it('prices and counts a pack line in packs and units', () => {
    const l = line({ pack: strip, quantity: 3 });
    expect(cartUnitPrice(l)).toBe(90);
    expect(cartUnits(l)).toBe(30);
    expect(cartUnitPrice(line())).toBe(10);
    expect(cartUnits(line({ quantity: 4 }))).toBe(4);
  });

  it('adds up single units per product across lines', () => {
    const totals = unitsByProduct([line({ quantity: 5 }), line({ pack: strip, quantity: 2 }), line({ product: product({ id: 'p2' }), quantity: 1 })]);
    expect(totals.get('p1')).toBe(25);
    expect(totals.get('p2')).toBe(1);
  });

  it('bill totals use the pack price', () => {
    const lines = [line({ pack: strip, quantity: 2 }), line({ quantity: 3 })].map((i) => ({
      unitPrice: cartUnitPrice(i),
      quantity: i.quantity,
      discountAmount: 0,
      discountType: 'fixed' as const,
    }));
    const sale = computeSaleTotals({ lines, globalDiscount: 0, globalDiscountType: 'fixed', taxRate: 0 });
    expect(sale.totalAmount).toBe(2 * 90 + 3 * 10);
  });

  it('names the bill line after the pack', () => {
    expect(packLineName({ name: 'Panadol' }, strip)).toBe('Panadol (Strip of 10)');
    expect(orderItemUnits({ quantity: 3, unitsPerPack: 10 })).toBe(30);
    expect(orderItemUnits({ quantity: -2 })).toBe(-2);
  });
});

describe('pack rules', () => {
  it('accepts good packs', () => expect(packsProblem([strip, box])).toBeNull());
  it('refuses missing names, tiny sizes, duplicates and used barcodes', () => {
    expect(packsProblem([{ ...strip, name: ' ' }])).toMatch(/needs a name/);
    expect(packsProblem([{ ...strip, unitsPerPack: 1 }])).toMatch(/2 or more/);
    expect(packsProblem([{ ...strip, unitsPerPack: 2.5 }])).toMatch(/whole number/);
    expect(packsProblem([{ ...strip, price: -1 }])).toMatch(/price/);
    expect(packsProblem([strip, { ...box, name: 'strip of 10' }])).toMatch(/Two packs/);
    expect(packsProblem([strip], new Set(['pack-1']))).toMatch(/already used/);
    expect(packsProblem([strip, { ...box, barcode: 'pack-1' }])).toMatch(/already used/);
  });
  it('cleans names and blank barcodes', () => {
    expect(cleanPacks([{ ...strip, name: ' Strip ', barcode: '  ' }])[0]).toMatchObject({ name: 'Strip', barcode: undefined });
  });
  it('finds a pack by barcode, ignoring case', () => {
    expect(packByBarcode(product(), 'pack-1')?.id).toBe('pk1');
    expect(packByBarcode(product(), 'nope')).toBeUndefined();
    expect(packByBarcode(product({ packs: undefined }), 'pack-1')).toBeUndefined();
  });
});

describe('scanning a pack barcode', () => {
  it('finds the product and the pack, and follows pack barcode edits', () => {
    const list = [product()];
    const index = buildProductSearchIndex(list);
    expect(index.byPackBarcode('pack-1')?.pack.id).toBe('pk1');
    expect(index.byPackBarcode('unit-1')).toBeUndefined();
    const edited = [product({ packs: [{ ...strip, barcode: 'NEW-9' }] })];
    const next = refreshProductSearchIndex(index, edited);
    expect(next.byPackBarcode('pack-1')).toBeUndefined();
    expect(next.byPackBarcode('new-9')?.pack.id).toBe('pk1');
  });
});

describe('returns and edits of pack bills', () => {
  const order = { id: 'o1', status: 'completed', paymentMethod: 'cash', totalAmount: 0 } as Order;
  const item = (over: Partial<OrderItem>): OrderItem => ({
    id: 'i1',
    orderId: 'o1',
    productId: 'p1',
    productName: 'Panadol',
    productSku: 'PARA',
    quantity: 5,
    unitPriceAtSale: 10,
    discountAmount: 0,
    ...over,
  });

  it('matches returned packs only with the pack line of the same size', () => {
    const items = [item({ id: 'unit', quantity: 5 }), item({ id: 'pack', quantity: 2, unitsPerPack: 10, packName: 'Strip of 10', unitPriceAtSale: 90 })];
    const exchange = { id: 'x1', originalOrderId: 'o1', status: 'completed', paymentMethod: 'cash', totalAmount: -90 } as Order;
    const back = item({ id: 'b1', orderId: 'x1', quantity: -1, unitsPerPack: 10, unitPriceAtSale: 90 });
    const lines = getReturnableLines(order, [order, exchange], [...items, back]);
    expect(lines.find((l) => l.item.id === 'pack')?.returnable).toBe(1);
    expect(lines.find((l) => l.item.id === 'unit')?.returnable).toBe(5);
  });

  it('a bill with pack lines cannot be edited, one without can', () => {
    expect(editBlockReason(order, [order], [{ unitsPerPack: 10 }])).toMatch(/pack lines/);
    expect(editBlockReason(order, [order], [{}])).toBeNull();
  });
});

describe('decimal units', () => {
  it('adds fractional cart lines of one product without drift', () => {
    const product = { id: 'p1' } as never;
    const lines = [
      { product, quantity: 0.1 },
      { product, quantity: 0.2 },
    ] as never[];
    expect(unitsByProduct(lines).get('p1')).toBe(0.3);
  });
});
