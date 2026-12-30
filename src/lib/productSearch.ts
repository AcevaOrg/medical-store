import type { Product, ProductPack } from '@/types/pos';
import { productById } from '@/lib/indexes';
import { packByBarcode } from '@/lib/packs';

/*
 * Product search for the till. The text of every product is lowercased once, and again only when a
 * product is added, deleted or has its name, formula, SKU or barcode changed: a sale changes stock, which
 * changes the product list, but must not rebuild the search. Scanning a barcode or SKU is a lookup
 * by id rather than a pass over every product.
 */

interface SearchEntry {
  id: string;
  name: string;
  sku: string;
  /** The formula / generic name (kept in the description), e.g. "paracetamol" finds Panadol. */
  formula: string;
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
  /** The product and pack a pack's barcode belongs to (a pack barcode scans in the pack, not a single unit). */
  byPackBarcode: (code: string) => { product: Product; pack: ProductPack } | undefined;
  /** The list this index was last made current for. */
  products: Product[];
  /** Ids to look at again to decide if the index still fits a new list. */
  source: Product[];
  resolve: (id: string) => Product | undefined;
  ids: { any: Map<string, string>; enabled: Map<string, string>; sku: Map<string, string>; pack: Map<string, string> };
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
    byPackBarcode: (code) => {
      const id = ids.pack.get(code);
      const product = id === undefined ? undefined : resolve(id);
      const pack = product ? packByBarcode(product, code) : undefined;
      return product && pack ? { product, pack } : undefined;
    },
  };
}

export function buildProductSearchIndex(products: Product[]): ProductSearchIndex {
  const entries: SearchEntry[] = [];
  const ids: ProductSearchIndex['ids'] = { any: new Map(), enabled: new Map(), sku: new Map(), pack: new Map() };
  for (const product of products) {
    const sku = product.sku.toLowerCase();
    const barcode = product.barcode ? product.barcode.toLowerCase() : '';
    entries.push({
      id: product.id,
      name: product.name.toLowerCase(),
      sku,
      formula: (product.description || '').toLowerCase(),
      barcode: product.barcodeEnabled ? barcode : '',
    });
    // The first product wins when two share a code, as when the list was searched in order.
    if (barcode && !ids.any.has(barcode)) ids.any.set(barcode, product.id);
    if (barcode && product.barcodeEnabled && !ids.enabled.has(barcode)) ids.enabled.set(barcode, product.id);
    if (!ids.sku.has(sku)) ids.sku.set(sku, product.id);
    for (const pack of product.packs ?? []) {
      const code = pack.barcode?.trim().toLowerCase();
      if (code && !ids.pack.has(code)) ids.pack.set(code, product.id);
    }
  }
  return withProducts(entries, ids, products, products);
}

const packCodes = (p: Product) => (p.packs ?? []).map((x) => x.barcode ?? '').join('|');

const sameSearchFields = (a: Product, b: Product) =>
  a === b ||
  (a.id === b.id && packCodes(a) === packCodes(b) && a.name === b.name && a.description === b.description && a.sku === b.sku && a.barcode === b.barcode && a.barcodeEnabled === b.barcodeEnabled);

/**
 * The index for a new product list: the old one carried over (pointing at the new products) when
 * no product was added, removed or renamed and no formula, SKU or barcode changed, otherwise rebuilt.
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

/** Products whose name, formula, SKU or (scannable) barcode contains the text, in list order. */
export function searchProducts(index: ProductSearchIndex, query: string): Product[] {
  const q = query.toLowerCase();
  if (!q) return index.products;
  const found: Product[] = [];
  for (let i = 0; i < index.entries.length; i++) {
    const e = index.entries[i];
    if ((e.barcode !== '' && e.barcode.includes(q)) || e.sku.includes(q) || e.name.includes(q) || e.formula.includes(q)) {
      const product = index.resolve(e.id);
      if (product) found.push(product);
    }
  }
  return found;
}
