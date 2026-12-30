import { describe, expect, it } from 'vitest';
import { friendlySyncError } from './syncErrors';

describe('friendlySyncError', () => {
  it('explains a SKU clash', () => {
    expect(friendlySyncError('duplicate key value violates unique constraint "products_sku_unique"')).toMatch(/SKU is already used/);
  });
  it('explains a refused account and a deleted record', () => {
    expect(friendlySyncError('new row violates row-level security policy for table "orders"')).toMatch(/staff access/);
    expect(friendlySyncError('insert violates foreign key constraint "x"')).toMatch(/deleted on another PC/);
  });
  it('leaves other messages alone', () => {
    expect(friendlySyncError('network down')).toBe('network down');
    expect(friendlySyncError(undefined)).toBeUndefined();
  });
});
