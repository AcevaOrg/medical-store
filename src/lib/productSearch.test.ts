import { describe, expect, it } from 'vitest';
import type { Product } from '@/types/pos';
import { buildProductSearchIndex, searchProducts } from '@/lib/productSearch';

const product = (id: string, name: string, sku: string, barcode?: string, barcodeEnabled = true): Product =>
  ({ id, name, sku, barcode, barcodeEnabled, stockQuantity: 5, sellingPrice: 10, costPrice: 5, lowStockThreshold: 1 }) as Product;

const products = [
  product('1', 'Panadol 500mg', 'PAN-500', '8901'),
  product('2', 'Brufen 400', 'BRU-400', '8902', false),
  product('3', 'Augmentin', 'AUG-1', undefined),
  product('4', 'Panadol Extra', 'PAN-EX', '8901'), // same barcode as product 1
];

/** The filter the till used before the index existed: the rules the index must keep. */
const originalFilter = (list: Product[], query: string) =>
  list.filter(
    (p) =>
      (p.barcodeEnabled && !!p.barcode && p.barcode.toLowerCase().includes(query.toLowerCase())) ||
      p.sku.toLowerCase().includes(query.toLowerCase()) ||
      p.name.toLowerCase().includes(query.toLowerCase())
  );

describe('searchProducts', () => {
  const index = buildProductSearchIndex(products);

  it('matches name, SKU and barcode, ignoring case', () => {
    expect(searchProducts(index, 'panadol').map((p) => p.id)).toEqual(['1', '4']);
    expect(searchProducts(index, 'bru-4').map((p) => p.id)).toEqual(['2']);
    expect(searchProducts(index, '8901').map((p) => p.id)).toEqual(['1', '4']);
  });

  it('does not search the barcode of a product with scanning disabled', () => {
    expect(searchProducts(index, '8902')).toEqual([]);
  });

  it('lists every product, in order, for an empty search', () => {
    expect(searchProducts(index, '').map((p) => p.id)).toEqual(['1', '2', '3', '4']);
  });

  it('finds a medicine by its formula / generic name (kept in the description)', () => {
    const withFormula = buildProductSearchIndex([{ ...products[0], description: 'Paracetamol' }, products[1]]);
    expect(searchProducts(withFormula, 'PARACET').map((p) => p.id)).toEqual(['1']);
  });

  it('gives the same answer as the filter it replaces', () => {
    for (const q of ['', 'a', 'PAN', 'pan-', '89', '8902', 'xyz', ' ', 'mg', 'augmentin']) {
      expect(searchProducts(index, q)).toEqual(originalFilter(products, q));
    }
  });
});

describe('lookups by code', () => {
  const index = buildProductSearchIndex(products);

  it('finds a product by SKU or by a scannable barcode', () => {
    expect(index.bySku.get('pan-500')?.id).toBe('1');
    expect(index.byBarcodeEnabled.get('8901')?.id).toBe('1');
  });

  it('keeps the first product when two share a code', () => {
    expect(index.byBarcodeAny.get('8901')?.id).toBe('1');
  });

  it('still knows a barcode whose scanning is disabled, so the till can say so', () => {
    expect(index.byBarcodeAny.get('8902')?.id).toBe('2');
    expect(index.byBarcodeEnabled.has('8902')).toBe(false);
  });
});

import { refreshProductSearchIndex } from '@/lib/productSearch';

describe('refreshProductSearchIndex', () => {
  const make = (id: string, name: string, stock: number) =>
    ({ id, name, sku: `sku-${id}`, barcode: '', barcodeEnabled: false, stockQuantity: stock }) as Product;

  it('is kept when only stock changes, and shows the new stock', () => {
    const first = [make('1', 'Panadol', 10), make('2', 'Brufen', 5)];
    const a = refreshProductSearchIndex(null, first);
    const afterSale = [make('1', 'Panadol', 9), make('2', 'Brufen', 5)];
    const b = refreshProductSearchIndex(a, afterSale);
    expect(b.entries).toBe(a.entries);
    expect(searchProducts(b, 'panadol')[0].stockQuantity).toBe(9);
  });

  it('is rebuilt when a name changes or a product is added', () => {
    const a = refreshProductSearchIndex(null, [make('1', 'Panadol', 10)]);
    const renamed = refreshProductSearchIndex(a, [make('1', 'Panadol Extra', 10)]);
    expect(renamed.entries).not.toBe(a.entries);
    expect(searchProducts(renamed, 'extra')).toHaveLength(1);
    const added = refreshProductSearchIndex(renamed, [make('1', 'Panadol Extra', 10), make('2', 'Brufen', 1)]);
    expect(searchProducts(added, 'brufen')).toHaveLength(1);
  });

  it('is rebuilt when the formula changes', () => {
    const a = refreshProductSearchIndex(null, [{ ...make('1', 'Panadol', 10), description: 'Paracetamol' }]);
    const changed = refreshProductSearchIndex(a, [{ ...make('1', 'Panadol', 10), description: 'Acetaminophen' }]);
    expect(changed.entries).not.toBe(a.entries);
    expect(searchProducts(changed, 'acetamin')).toHaveLength(1);
    expect(searchProducts(changed, 'paracet')).toHaveLength(0);
  });
});
