import { roundQty } from '@/lib/quantity';
import type { CartItem, OrderItem, Product, ProductPack } from '@/types/pos';

/** Identifies a cart line: one product can be in the cart as single units and as each of its packs. */
export const cartKey = (item: Pick<CartItem, 'product' | 'pack'>): string =>
  item.pack ? `${item.product.id}#${item.pack.id}` : item.product.id;

/** Price of one sold unit (or one pack) on a cart line. */
export const cartUnitPrice = (item: Pick<CartItem, 'product' | 'pack'>): number =>
  item.pack ? item.pack.price : item.product.sellingPrice;

/** Single units a cart line takes from stock. */
export const cartUnits = (item: Pick<CartItem, 'quantity' | 'pack'>): number =>
  roundQty(item.quantity * (item.pack?.unitsPerPack ?? 1));

/** Single units a bill line took from stock (negative for returned goods). */
export const orderItemUnits = (item: Pick<OrderItem, 'quantity' | 'unitsPerPack'>): number =>
  roundQty(item.quantity * (item.unitsPerPack ?? 1));

/** Single units per product across the whole cart, so a product in the cart twice is checked once. */
export function unitsByProduct(cart: Array<Pick<CartItem, 'product' | 'quantity' | 'pack'>>): Map<string, number> {
  const out = new Map<string, number>();
  for (const item of cart) out.set(item.product.id, roundQty((out.get(item.product.id) ?? 0) + cartUnits(item)));
  return out;
}

/** The name printed on a bill line for a pack: "Panadol (Strip of 10)". */
export const packLineName = (product: Pick<Product, 'name'>, pack: Pick<ProductPack, 'name'>): string => `${product.name} (${pack.name})`;

/** The pack of a product with this barcode (compared without case), or undefined. */
export function packByBarcode(product: Pick<Product, 'packs'>, barcode: string): ProductPack | undefined {
  const wanted = barcode.trim().toLowerCase();
  if (!wanted) return undefined;
  return (product.packs ?? []).find((p) => p.barcode && p.barcode.trim().toLowerCase() === wanted);
}

/** Why a product's packs cannot be saved, or null. `taken` = barcodes used by other products or packs. */
export function packsProblem(packs: ProductPack[], taken: Set<string> = new Set()): string | null {
  const seenNames = new Set<string>();
  const seenCodes = new Set<string>();
  for (const p of packs) {
    const name = p.name.trim();
    if (!name) return 'Every pack needs a name, e.g. "Strip of 10".';
    if (seenNames.has(name.toLowerCase())) return `Two packs are called "${name}".`;
    seenNames.add(name.toLowerCase());
    if (!Number.isInteger(p.unitsPerPack) || p.unitsPerPack < 2) return `${name}: units per pack must be a whole number, 2 or more.`;
    if (!Number.isFinite(p.price) || p.price < 0) return `${name}: enter the pack price.`;
    const code = p.barcode?.trim().toLowerCase();
    if (code) {
      if (seenCodes.has(code) || taken.has(code)) return `${name}: barcode ${p.barcode} is already used.`;
      seenCodes.add(code);
    }
  }
  return null;
}

/** Packs as saved: trimmed, blank barcodes dropped. */
export const cleanPacks = (packs: ProductPack[]): ProductPack[] =>
  packs.map((p) => ({ ...p, name: p.name.trim(), barcode: p.barcode?.trim() || undefined }));
