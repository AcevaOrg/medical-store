import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase', () => ({ supabase: {} }));

import {
  applyDelta,
  deltaSince,
  fetchChangedRows,
  fetchCloudDelta,
  fetchDeletedIds,
  isMarkerUsable,
  OVERLAP_MS,
  type DeltaDeps,
  type DeltaPageFetcher,
} from '@/lib/cloudDelta';

interface Row {
  id: string;
  v: number;
  at?: string;
}

describe('applyDelta', () => {
  it('returns the same list when nothing changed', () => {
    const list: Row[] = [{ id: 'a', v: 1 }];
    expect(applyDelta(list, [], [])).toBe(list);
    // A "change" that carries the same data keeps this device's object and the list itself.
    expect(applyDelta(list, [{ id: 'a', v: 1 }], [])).toBe(list);
  });

  it('replaces changed rows, keeps the others, removes deleted ones', () => {
    const a = { id: 'a', v: 1 };
    const b = { id: 'b', v: 2 };
    const c = { id: 'c', v: 3 };
    const next = applyDelta([a, b, c], [{ id: 'b', v: 20 }], ['c']);
    expect(next).toEqual([a, { id: 'b', v: 20 }]);
    expect(next[0]).toBe(a);
  });

  it('adds new rows at the end, or at the front for newest-first lists', () => {
    const list: Row[] = [{ id: 'a', v: 1 }];
    expect(applyDelta(list, [{ id: 'b', v: 2 }], []).map((r) => r.id)).toEqual(['a', 'b']);
    expect(applyDelta(list, [{ id: 'b', v: 2 }, { id: 'c', v: 3 }], [], { newestFirst: true }).map((r) => r.id)).toEqual(['c', 'b', 'a']);
  });

  it('places new rows by time in a newest-first list', () => {
    const list: Row[] = [
      { id: 'n3', v: 0, at: '2026-03-03' },
      { id: 'n1', v: 0, at: '2026-03-01' },
    ];
    const next = applyDelta(
      list,
      [
        { id: 'n2', v: 0, at: '2026-03-02' },
        { id: 'n4', v: 0, at: '2026-03-04' },
        { id: 'n0', v: 0, at: '2026-02-01' },
      ],
      [],
      { newestFirst: true, timeOf: (r) => r.at ?? '' }
    );
    expect(next.map((r) => r.id)).toEqual(['n4', 'n3', 'n2', 'n1', 'n0']);
  });

  it('treats a row deleted and saved again as changed', () => {
    const next = applyDelta([{ id: 'a', v: 1 }], [{ id: 'a', v: 9 }], ['a']);
    expect(next).toEqual([{ id: 'a', v: 9 }]);
  });

  it('lets a resolver keep the local version', () => {
    const local = { id: 'a', v: 5 };
    const next = applyDelta([local], [{ id: 'a', v: 1 }], [], { resolve: (l, i) => (l.v > i.v ? l : i) });
    expect(next[0]).toBe(local);
  });
});

describe('fetchChangedRows', () => {
  const makeRows = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `r${String(i).padStart(4, '0')}`,
      updated_at: `2026-01-01T00:00:${String(Math.floor(i / 3)).padStart(2, '0')}.000Z`,
    }));

  it('reads every changed row across pages, in order, without duplicates', async () => {
    const all = makeRows(25);
    const requests: Array<{ after: unknown; limit: number }> = [];
    const fetchPage: DeltaPageFetcher = async (_table, { since, after, limit }) => {
      requests.push({ after, limit });
      return all
        .filter((r) => r.updated_at >= since)
        .filter((r) => !after || r.updated_at > after.updatedAt || (r.updated_at === after.updatedAt && r.id > after.id))
        .slice(0, limit);
    };
    const rows = await fetchChangedRows('t', '2026-01-01T00:00:00.000Z', fetchPage, 4);
    expect(rows.map((r) => r.id)).toEqual(all.map((r) => r.id));
    expect(requests.length).toBeGreaterThan(5);
  });

  it('stops when a page makes no progress', async () => {
    const row = { id: 'a', updated_at: '2026-01-01T00:00:00.000Z' };
    const fetchPage: DeltaPageFetcher = async () => [row];
    expect(await fetchChangedRows('t', '2026-01-01T00:00:00.000Z', fetchPage, 5)).toEqual([row]);
  });
});

describe('fetchDeletedIds', () => {
  it('groups ids by table across pages', async () => {
    const log = [
      { id: 1, table_name: 'orders', row_id: 'o1' },
      { id: 2, table_name: 'products', row_id: 'p1' },
      { id: 3, table_name: 'orders', row_id: 'o2' },
    ];
    const result = await fetchDeletedIds('x', async (_since, afterId, limit) => log.filter((r) => r.id > afterId).slice(0, limit), 2);
    expect([...(result.get('orders') ?? [])]).toEqual(['o1', 'o2']);
    expect([...(result.get('products') ?? [])]).toEqual(['p1']);
  });
});

describe('fetchCloudDelta', () => {
  const deps = (over: Partial<DeltaDeps> = {}): DeltaDeps => ({
    serverTime: async () => '2026-05-01T10:00:00.000Z',
    changedRows: async (table) =>
      table === 'categories' ? [{ id: 'c1', name: 'Cold', description: null, updated_at: 'x' }] : [],
    deletedIds: async () => new Map([['products', new Set(['p9'])]]),
    settings: async () => null,
    ...over,
  });

  it('returns mapped rows, deleted ids and the time to save', async () => {
    const delta = await fetchCloudDelta('2026-05-01T09:00:00.000Z', deps());
    expect(delta.serverTime).toBe('2026-05-01T10:00:00.000Z');
    // updated_at never reaches the app's rows.
    expect(delta.changed.categories).toEqual([{ id: 'c1', name: 'Cold', description: '' }]);
    expect(delta.deleted.products).toEqual(['p9']);
    expect(delta.settings).toBeNull();
  });

  it('fails when the database has no server clock, so the caller downloads everything', async () => {
    await expect(fetchCloudDelta('2026-05-01T09:00:00.000Z', deps({ serverTime: async () => null }))).rejects.toThrow();
  });

  it('fails when a table cannot be read (a marker after a partial read would skip changes)', async () => {
    await expect(
      fetchCloudDelta(
        '2026-05-01T09:00:00.000Z',
        deps({ changedRows: async (table) => { if (table === 'products') throw new Error('boom'); return []; } })
      )
    ).rejects.toThrow('boom');
  });

  it('skips an optional table the database does not have yet', async () => {
    const delta = await fetchCloudDelta(
      '2026-05-01T09:00:00.000Z',
      deps({
        changedRows: async (table) => {
          if (table === 'stock_batches') throw { code: 'PGRST205', message: 'Could not find the table' };
          return [];
        },
      })
    );
    expect(delta.changed.stockBatches).toEqual([]);
  });
});

describe('markers', () => {
  it('re-reads the last seconds', () => {
    expect(Date.parse('2026-05-01T10:00:00.000Z') - Date.parse(deltaSince('2026-05-01T10:00:00.000Z'))).toBe(OVERLAP_MS);
  });

  it('only trusts a recent marker', () => {
    const now = Date.parse('2026-05-01T10:00:00.000Z');
    expect(isMarkerUsable('2026-04-30T10:00:00.000Z', now)).toBe(true);
    expect(isMarkerUsable('2026-01-01T10:00:00.000Z', now)).toBe(false);
    expect(isMarkerUsable(null, now)).toBe(false);
    expect(isMarkerUsable('garbage', now)).toBe(false);
    // A marker from the future (clock changed) is not trusted either.
    expect(isMarkerUsable('2027-01-01T10:00:00.000Z', now)).toBe(false);
  });
});
