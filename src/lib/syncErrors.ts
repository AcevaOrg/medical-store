/**
 * A database error in words a shop owner can act on. Anything not recognised is shown as it came.
 */
export function friendlySyncError(message: string | undefined): string | undefined {
  if (!message) return message;
  if (/products_sku_unique|duplicate key.*sku/i.test(message)) {
    return 'This SKU is already used by another product (probably added on another PC). Rename this product, then retry.';
  }
  if (/row-level security|violates row-level/i.test(message)) {
    return 'The database refused this account. Ask the admin to check that you have staff access. (' + message + ')';
  }
  if (/foreign key/i.test(message)) {
    return 'This change refers to something that was deleted on another PC. (' + message + ')';
  }
  return message;
}
