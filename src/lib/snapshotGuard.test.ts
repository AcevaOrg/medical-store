import { describe, expect, it } from 'vitest';
import { describeRefusal, findSuspiciousTables, type GuardedTable } from './snapshotGuard';

const counts = (overrides: Partial<Record<GuardedTable, number>> = {}): Record<GuardedTable, number> => ({
  products: 0,
  orders: 0,
  orderItems: 0,
  customers: 0,
  customerTransactions: 0,
  ...overrides,
});

describe('findSuspiciousTables', () => {
  it('accepts a cloud copy that matches or grows', () => {
    const local = counts({ products: 100, orders: 500 });
    expect(findSuspiciousTables(local, counts({ products: 100, orders: 900 }))).toEqual([]);
  });

  it('refuses an empty cloud when this PC holds a shop', () => {
    const local = counts({ products: 100, orders: 500 });
    const found = findSuspiciousTables(local, counts());
    expect(found.map((f) => f.table)).toEqual(['products', 'orders']);
  });

  it('refuses a cloud copy under half of what this PC holds', () => {
    const found = findSuspiciousTables(counts({ products: 100 }), counts({ products: 49 }));
    expect(found).toEqual([{ table: 'products', local: 100, cloud: 49 }]);
  });

  it('accepts exactly half', () => {
    expect(findSuspiciousTables(counts({ products: 100 }), counts({ products: 50 }))).toEqual([]);
  });

  it('does not check a new or tiny install', () => {
    // A new PC has nothing yet; a store with 19 products legitimately shrinks.
    expect(findSuspiciousTables(counts(), counts())).toEqual([]);
    expect(findSuspiciousTables(counts({ products: 19 }), counts())).toEqual([]);
    expect(findSuspiciousTables(counts({ products: 20 }), counts())).toHaveLength(1);
  });
});

describe('describeRefusal', () => {
  it('is null when nothing is wrong', () => {
    expect(describeRefusal([])).toBeNull();
  });

  it('names the tables in plain words', () => {
    const text = describeRefusal([
      { table: 'products', local: 120, cloud: 0 },
      { table: 'orders', local: 300, cloud: 40 },
    ]);
    expect(text).toContain('no products in the cloud (120 on this PC)');
    expect(text).toContain('40 bills in the cloud (300 on this PC)');
  });
});
