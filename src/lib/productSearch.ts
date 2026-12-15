import type { Product } from '@/types/pos';
import { productById } from '@/lib/indexes';

/*
 * Product search for the till. The text of every product is lowercased once, and again only when a
 * product is added, deleted or has its name, SKU or barcode changed: a sale changes stock, which
 * changes the product list, but must not rebuild the search. Scanning a barcode or SKU is a lookup
 * by id rather than a pass over every product.
 */

interface SearchEntry {
  id: string;
  name: string;
  sku: string;
  /** Empty unless barcode scanning is enabled for the product: a disabled barcode is not searched. */
  barcode: string;
}

/** Maps a typed code to the product that has it, resolved against the newest product list. */
export interface CodeLookup {
  get(code: string): Product | undefined;
  has(code: string): boolean;
}

export interface ProductSearchIndex {
  entries: SearchEntry[];
  /** First product with this barcode, whether or not scanning it is enabled. */
  byBarcodeAny: CodeLookup;
  /** First product with this barcode that has scanning enabled. */
  byBarcodeEnabled: CodeLookup;
  bySku: CodeLookup;
  /** The list this index was last made current for. */
  products: Product[];
  /** Ids to look at again to decide if the index still fits a new list. */
  source: Product[];
  resolve: (id: string) => Product | undefined;
  ids: { any: Map<string, string>; enabled: Map<string, string>; sku: Map<string, string> };
}

function lookup(ids: Map<string, string>, resolve: (id: string) => Product | undefined): CodeLookup {
  return {
    get: (code) => {
      const id = ids.get(code);
      return id === undefined ? undefined : resolve(id);
    },
    has: (code) => ids.has(code),
  };
}

function withProducts(
  entries: SearchEntry[],
  ids: ProductSearchIndex['ids'],
  source: Product[],
  products: Product[]
): ProductSearchIndex {
  const resolve = (id: string) => productById(products, id);
  return {
    entries,
    ids,
    source,
    products,
    resolve,
    byBarcodeAny: lookup(ids.any, resolve),
    byBarcodeEnabled: lookup(ids.enabled, resolve),
    bySku: lookup(ids.sku, resolve),
  };
}

export function buildProductSearchIndex(products: Product[]): ProductSearchIndex {
  const entries: SearchEntry[] = [];
  const ids: ProductSearchIndex['ids'] = { any: new Map(), enabled: new Map(), sku: new Map() };
  for (const product of products) {
    const sku = product.sku.toLowerCase();
    const barcode = product.barcode ? product.barcode.toLowerCase() : '';
    entries.push({
      id: product.id,
      name: product.name.toLowerCase(),
      sku,
      barcode: product.barcodeEnabled ? barcode : '',
    });
    // The first product wins when two share a code, as when the list was searched in order.
    if (barcode && !ids.any.has(barcode)) ids.any.set(barcode, product.id);
    if (barcode && product.barcodeEnabled && !ids.enabled.has(barcode)) ids.enabled.set(barcode, product.id);
    if (!ids.sku.has(sku)) ids.sku.set(sku, product.id);
  }
  return withProducts(entries, ids, products, products);
}

const sameSearchFields = (a: Product, b: Product) =>
  a === b ||
  (a.id === b.id && a.name === b.name && a.sku === b.sku && a.barcode === b.barcode && a.barcodeEnabled === b.barcodeEnabled);

/**
 * The index for a new product list: the old one carried over (pointing at the new products) when
 * no product was added, removed or renamed and no SKU or barcode changed, otherwise rebuilt.
 */
export function refreshProductSearchIndex(prev: ProductSearchIndex | null, products: Product[]): ProductSearchIndex {
  if (prev && prev.source.length === products.length) {
    let same = true;
    for (let i = 0; i < products.length; i++) {
      if (!sameSearchFields(prev.source[i], products[i])) {
        same = false;
        break;
      }
    }
    if (same) return withProducts(prev.entries, prev.ids, prev.source, products);
  }
  return buildProductSearchIndex(products);
}

/** Products whose name, SKU or (scannable) barcode contains the text, in list order. */
export function searchProducts(index: ProductSearchIndex, query: string): Product[] {
  const q = query.toLowerCase();
  if (!q) return index.products;
  const found: Product[] = [];
  for (let i = 0; i < index.entries.length; i++) {
    const e = index.entries[i];
    if ((e.barcode !== '' && e.barcode.includes(q)) || e.sku.includes(q) || e.name.includes(q)) {
      const product = index.resolve(e.id);
      if (product) found.push(product);
    }
  }
  return found;
}
