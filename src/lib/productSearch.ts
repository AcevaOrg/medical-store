import type { Product } from '@/types/pos';

/*
 * Product search for the till. The text of every product is lowercased once when the product list
 * changes (not on every key press), and scanning a barcode or SKU is a lookup by id rather than a
 * pass over every product.
 */

interface SearchEntry {
  product: Product;
  name: string;
  sku: string;
  /** Empty unless barcode scanning is enabled for the product: a disabled barcode is not searched. */
  barcode: string;
}

export interface ProductSearchIndex {
  entries: SearchEntry[];
  /** First product with this barcode, whether or not scanning it is enabled. */
  byBarcodeAny: Map<string, Product>;
  /** First product with this barcode that has scanning enabled. */
  byBarcodeEnabled: Map<string, Product>;
  bySku: Map<string, Product>;
}

export function buildProductSearchIndex(products: Product[]): ProductSearchIndex {
  const entries: SearchEntry[] = [];
  const byBarcodeAny = new Map<string, Product>();
  const byBarcodeEnabled = new Map<string, Product>();
  const bySku = new Map<string, Product>();
  for (const product of products) {
    const sku = product.sku.toLowerCase();
    const barcode = product.barcode ? product.barcode.toLowerCase() : '';
    entries.push({
      product,
      name: product.name.toLowerCase(),
      sku,
      barcode: product.barcodeEnabled ? barcode : '',
    });
    // The first product wins when two share a code, as when the list was searched in order.
    if (barcode && !byBarcodeAny.has(barcode)) byBarcodeAny.set(barcode, product);
    if (barcode && product.barcodeEnabled && !byBarcodeEnabled.has(barcode)) byBarcodeEnabled.set(barcode, product);
    if (!bySku.has(sku)) bySku.set(sku, product);
  }
  return { entries, byBarcodeAny, byBarcodeEnabled, bySku };
}

/** Products whose name, SKU or (scannable) barcode contains the text, in list order. */
export function searchProducts(index: ProductSearchIndex, query: string): Product[] {
  const q = query.toLowerCase();
  if (!q) return index.entries.map((e) => e.product);
  const found: Product[] = [];
  for (const e of index.entries) {
    if ((e.barcode !== '' && e.barcode.includes(q)) || e.sku.includes(q) || e.name.includes(q)) found.push(e.product);
  }
  return found;
}
