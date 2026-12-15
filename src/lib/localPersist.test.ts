import { describe, expect, it, vi } from 'vitest';
import { createTableWriter, dexiePutOnlyStore, diffRows, type RowStore } from '@/lib/localPersist';

interface Row {
  id: string;
  v: number;
}
const row = (id: string, v = 0): Row => ({ id, v });
const ids = (rows: Row[]) => rows.map((r) => r.id);

describe('diffRows', () => {
  const a = row('a');
  const b = row('b');
  const c = row('c');

  it('finds nothing when the list is the same', () => {
    expect(diffRows([a, b, c], [a, b, c])).toEqual({ changed: [], removed: [] });
    const list = [a, b];
    expect(diffRows(list, list)).toEqual({ changed: [], removed: [] });
  });

  it('finds a row added at the end or at the start', () => {
    const d = row('d');
    expect(diffRows([a, b], [a, b, d])).toEqual({ changed: [d], removed: [] });
    expect(diffRows([a, b], [d, a, b])).toEqual({ changed: [d], removed: [] });
  });

  it('finds a row replaced by a new object', () => {
    const b2 = { ...b, v: 1 };
    expect(diffRows([a, b, c], [a, b2, c])).toEqual({ changed: [b2], removed: [] });
  });

  it('finds removed rows, from anywhere in the list', () => {
    expect(diffRows([a, b, c], [a, c])).toEqual({ changed: [], removed: ['b'] });
    expect(diffRows([a, b, c], [b, c])).toEqual({ changed: [], removed: ['a'] });
    expect(diffRows([a, b, c], [])).toEqual({ changed: [], removed: ['a', 'b', 'c'] });
  });

  it('finds an add, a change and a removal made together', () => {
    const a2 = { ...a, v: 1 };
    const d = row('d');
    const result = diffRows([a, b, c], [d, a2, c]);
    expect(ids(result.changed).sort()).toEqual(['a', 'd']);
    expect(result.removed).toEqual(['b']);
  });

  it('does not write rows that only moved', () => {
    expect(diffRows([a, b, c], [c, b, a])).toEqual({ changed: [], removed: [] });
  });

  it('treats every row as changed when all of them are new objects (e.g. a cloud copy)', () => {
    const fresh = [row('a'), row('b')];
    expect(ids(diffRows([a, b], fresh).changed)).toEqual(['a', 'b']);
  });

  it('works from an empty list', () => {
    expect(diffRows([], [a, b])).toEqual({ changed: [a, b], removed: [] });
  });
});

/** A table in memory that records every write it is asked for. */
function fakeStore() {
  const table = new Map<string, Row>();
  const writes: Array<{ replaced?: string[]; changed?: string[]; removed?: string[] }> = [];
  const state = { fail: false, gate: null as Promise<void> | null };
  const store: RowStore<Row> = {
    async replaceAll(rows) {
      await state.gate;
      if (state.fail) throw new Error('disk full');
      table.clear();
      rows.forEach((r) => table.set(r.id, r));
      writes.push({ replaced: ids([...rows]) });
    },
    async apply(changed, removed) {
      await state.gate;
      if (state.fail) throw new Error('disk full');
      removed.forEach((id) => table.delete(id));
      changed.forEach((r) => table.set(r.id, r));
      writes.push({ changed: ids([...changed]), removed: [...removed] });
    },
  };
  return { store, table, writes, state };
}

describe('createTableWriter', () => {
  it('replaces the whole table on the first save when it was not primed', async () => {
    const { store, table, writes } = fakeStore();
    table.set('stale', row('stale'));
    const writer = createTableWriter(store);
    writer.save([row('a'), row('b')]);
    await writer.idle();
    expect(writes).toEqual([{ replaced: ['a', 'b'] }]);
    expect([...table.keys()]).toEqual(['a', 'b']);
  });

  it('writes only the rows that changed once primed', async () => {
    const { store, table, writes } = fakeStore();
    const rows = Array.from({ length: 1000 }, (_, i) => row(`r${i}`));
    rows.forEach((r) => table.set(r.id, r));
    const writer = createTableWriter(store);
    writer.prime(rows);

    // Nothing to write right after loading.
    writer.save(rows);
    await writer.idle();
    expect(writes).toEqual([]);

    // One row changed, one added.
    const next = rows.map((r) => (r.id === 'r500' ? { ...r, v: 9 } : r));
    next.push(row('new'));
    writer.save(next);
    await writer.idle();
    expect(writes).toEqual([{ changed: ['r500', 'new'], removed: [] }]);
    expect(table.get('r500')?.v).toBe(9);
    expect(table.size).toBe(1001);
  });

  it('deletes rows that are gone', async () => {
    const { store, table, writes } = fakeStore();
    const rows = [row('a'), row('b'), row('c')];
    rows.forEach((r) => table.set(r.id, r));
    const writer = createTableWriter(store);
    writer.prime(rows);
    writer.save([rows[0], rows[2]]);
    await writer.idle();
    expect(writes).toEqual([{ changed: [], removed: ['b'] }]);
    expect([...table.keys()]).toEqual(['a', 'c']);
  });

  it('folds saves made during a write into one, and loses none', async () => {
    const { store, table, writes, state } = fakeStore();
    const writer = createTableWriter(store);
    writer.prime([]);
    let open!: () => void;
    state.gate = new Promise<void>((resolve) => (open = resolve));

    const a = row('a');
    const b = row('b');
    const c = row('c');
    writer.save([a]); // starts writing, held up by the gate
    writer.save([a, b]); // made meanwhile
    writer.save([a, b, c]); // made meanwhile; supersedes the one before
    open();
    await writer.idle();

    expect(writes).toEqual([{ changed: ['a'], removed: [] }, { changed: ['b', 'c'], removed: [] }]);
    expect([...table.keys()].sort()).toEqual(['a', 'b', 'c']);
  });

  it('keeps a save that arrives just as the writer finishes', async () => {
    const { store, table } = fakeStore();
    const writer = createTableWriter(store);
    writer.prime([]);
    const a = row('a');
    writer.save([a]);
    // Wait for the write to finish by one tick at a time, saving again at the end of each.
    for (let i = 0; i < 20; i++) {
      await Promise.resolve();
      writer.save([a, row(`late${i}`)]);
    }
    await writer.idle();
    expect(table.has('late19')).toBe(true);
  });

  it('retries everything that changed since the last good write after a failure', async () => {
    const { store, table, writes, state } = fakeStore();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const a = row('a');
    const writer = createTableWriter(store, 'orders');
    writer.prime([a]);
    table.set('a', a);

    const b = row('b');
    state.fail = true;
    writer.save([a, b]);
    await writer.idle();
    expect(writes).toEqual([]);
    expect(table.has('b')).toBe(false);
    expect(spy).toHaveBeenCalledOnce();

    // The next save also carries b, which never made it.
    state.fail = false;
    const c = row('c');
    writer.save([a, b, c]);
    await writer.idle();
    expect(writes).toEqual([{ changed: ['b', 'c'], removed: [] }]);
    expect([...table.keys()].sort()).toEqual(['a', 'b', 'c']);
    spy.mockRestore();
  });

  it('says whether everything handed in has been written', async () => {
    const { store, state } = fakeStore();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const writer = createTableWriter(store);
    expect(writer.isSynced()).toBe(false); // never written or primed
    const a = [row('a')];
    writer.prime(a);
    expect(writer.isSynced()).toBe(true);

    const b = [row('a'), row('b')];
    writer.save(b);
    expect(writer.isSynced()).toBe(false); // still writing
    await writer.idle();
    expect(writer.isSynced()).toBe(true);

    state.fail = true;
    writer.save([row('a'), row('b'), row('c')]);
    await writer.idle();
    expect(writer.isSynced()).toBe(false); // the write failed
    spy.mockRestore();
  });

  it('tells the caller when a write fails, and survives the caller failing too', async () => {
    const { store, state } = fakeStore();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const seen: unknown[] = [];
    const writer = createTableWriter(store, 'queue', {
      onError: (e) => {
        seen.push(e);
        throw new Error('the callback failed too');
      },
    });
    writer.prime([]);
    state.fail = true;
    writer.save([row('a')]);
    await writer.idle();
    expect(seen).toHaveLength(1);

    // Still usable afterwards.
    state.fail = false;
    writer.save([row('a')]);
    await writer.idle();
    expect(writer.isSynced()).toBe(true);
    spy.mockRestore();
  });
});

describe('dexiePutOnlyStore', () => {
  it('writes rows but never deletes or clears, so rows trimmed from memory stay on disk', async () => {
    const table = { bulkPut: vi.fn(async () => undefined), bulkDelete: vi.fn(), clear: vi.fn() };
    const store = dexiePutOnlyStore(table as never);
    await store.apply([{ id: 'a' }], ['gone']);
    await store.replaceAll([{ id: 'b' }]);
    expect(table.bulkPut).toHaveBeenCalledTimes(2);
    expect(table.bulkDelete).not.toHaveBeenCalled();
    expect(table.clear).not.toHaveBeenCalled();
  });
});
