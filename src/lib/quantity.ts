/*
 * Quantities. Most products are counted in whole units; a product marked "sold by weight or
 * volume" (Product.allowDecimal) may be sold, received and counted in fractions, to 3 decimals
 * (a gram of a kilo, a millilitre of a litre). Every sum of quantities is rounded to 3 decimals so
 * 0.1 + 0.2 stays 0.3 and stock never drifts by a speck.
 */

export const QTY_DECIMALS = 3;
const FACTOR = 10 ** QTY_DECIMALS;

/** A quantity rounded to 3 decimals (and never -0). */
export const roundQty = (n: number): number => Math.round(n * FACTOR) / FACTOR + 0;

/** Sum of quantities, rounded. */
export const sumQty = (values: Iterable<number>): number => {
  let total = 0;
  for (const v of values) total += v;
  return roundQty(total);
};

/** Whether a number has at most 3 decimals. */
export const hasValidPrecision = (n: number): boolean => Math.abs(Math.round(n * FACTOR) - n * FACTOR) < 1e-6;

/**
 * Why `quantity` can't be sold or received, or null. `allowDecimal`: the product may be fractional.
 * Always above zero, finite and at most 3 decimals.
 */
export function quantityProblem(quantity: number, allowDecimal: boolean): string | null {
  if (!Number.isFinite(quantity) || quantity <= 0) return 'Enter a quantity above 0.';
  if (allowDecimal) return hasValidPrecision(quantity) ? null : 'Use at most 3 decimals.';
  return Number.isInteger(quantity) ? null : 'This product is sold in whole units only.';
}

/** Reads a quantity typed in a box; null when it is empty or not a valid quantity for the product. */
export function parseQuantity(text: string, allowDecimal: boolean): number | null {
  const t = text.trim();
  if (!t || !/^\d*\.?\d+$/.test(t)) return null;
  const n = Number(t);
  return quantityProblem(n, allowDecimal) === null ? n : null;
}

/**
 * How much one click of "add" / "+" may add. Whole-unit products add the full step (the stock check
 * refuses it when there isn't enough). A product sold by weight adds what is left when less than a
 * full step remains, so the last 0.5 kg can still be sold; 0 means nothing is left to add.
 */
export function stepWithinStock(step: number, unitsInCart: number, stock: number, allowDecimal: boolean): number {
  if (!allowDecimal) return step;
  const room = roundQty(stock - unitsInCart);
  return room >= step ? step : Math.max(0, room);
}

/**
 * The number shown as "Cart (n items)". Whole-unit lines count their quantity (3 strips = 3);
 * a line sold by weight counts as one item however much of it there is (0.75 kg = 1), so the
 * count is never a fraction.
 */
export function cartItemCount(
  cart: Array<{ quantity: number; pack?: unknown; product: { allowDecimal?: boolean } }>
): number {
  let total = 0;
  for (const line of cart) total += line.product.allowDecimal && !line.pack ? 1 : line.quantity;
  return roundQty(total);
}
