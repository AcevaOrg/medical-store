import { describe, expect, it } from 'vitest';
import { fetchAllById, sortNewestFirst, type PageRequest } from './pagedFetch';

type Row = { id: string; created_at?: string };

/** A fake table. `onRequest` runs before each answer, to simulate other PCs saving rows meanwhile. */
function fakeTable(initial: Row[], options: { maxRows?: number; onRequest?: (n: number, rows: Row[]) => void } = {}) {
  const rows = [...initial];
  let requests = 0;
  const fetchPage = async ({ afterId, limit }: PageRequest) => {
    options.onRequest?.(requests, rows);
    requests += 1;
    const sorted = [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const after = afterId === null ? sorted : sorted.filter((r) => r.id > afterId);
    const page = after.slice(0, Math.min(limit, options.maxRows ?? limit));
    return { rows: page };
  };
  return { fetchPage, rows, requests: () => requests };
}

const ids = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => ({ id: `r${String(from + i).padStart(6, '0')}` }));

describe('fetchAllById', () => {
  it('reads every row of a table that spans several pages', async () => {
    const table = fakeTable(ids(2500));
    const result = await fetchAllById(table.fetchPage, 1000);
    expect(result).toHaveLength(2500);
    expect(new Set(result.map((r) => r.id)).size).toBe(2500);
  });

  it('does not skip the last row when a row is saved ahead of the cursor mid-download', async () => {
    // The table held 2000 rows when the download began. A row saved meanwhile must not make the
    // download stop one row early (that used to drop the final row).
    const table = fakeTable(ids(2000), {
      onRequest: (n, rows) => {
        if (n === 1) rows.push({ id: 'r001500a' });
      },
    });
    const result = await fetchAllById(table.fetchPage, 1000);
    const seen = new Set(result.map((r) => r.id));
    for (const { id } of ids(2000)) expect(seen.has(id)).toBe(true);
  });

  it('keeps going when the server orders ids differently from JavaScript', async () => {
    // A database collation that ignores hyphens sorts "ab" before "a-z"; JavaScript sorts "a-z" first.
    const order = ['aa', 'ab', 'a-z', 'ac'];
    const fetchPage = async ({ afterId, limit }: PageRequest) => {
      const start = afterId === null ? 0 : order.indexOf(afterId) + 1;
      return { rows: order.slice(start, start + limit).map((id) => ({ id })) };
    };
    const result = await fetchAllById(fetchPage, 2);
    expect(result.map((r) => r.id)).toEqual(order);
  });

  it('returns an empty list for an empty table with one request', async () => {
    const table = fakeTable([]);
    expect(await fetchAllById(table.fetchPage, 1000)).toEqual([]);
    expect(table.requests()).toBe(1);
  });

  it('does not duplicate or drop a row when another PC saves a row mid-download', async () => {
    // A new row that sorts BEFORE the cursor is added after the first page was read. With offset
    // paging that shifts everything by one: the last row of page 1 is read again on page 2 and
    // another row is skipped. By id, the new row is simply not part of this download.
    const table = fakeTable(ids(3000, 100), {
      onRequest: (n, rows) => {
        if (n === 1) rows.push({ id: 'r000000' });
      },
    });
    const result = await fetchAllById(table.fetchPage, 1000);
    const seen = result.map((r) => r.id);
    expect(new Set(seen).size).toBe(seen.length);
    for (const { id } of ids(3000, 100)) expect(seen).toContain(id);
  });

  it('picks up a row saved mid-download that sorts after the cursor', async () => {
    const table = fakeTable(ids(2000), {
      onRequest: (n, rows) => {
        if (n === 1) rows.push({ id: 'r999999' });
      },
    });
    const result = await fetchAllById(table.fetchPage, 1000);
    expect(result.map((r) => r.id)).toContain('r999999');
    expect(result).toHaveLength(2001);
  });

  it('keeps going when the server returns fewer rows per request than asked', async () => {
    const table = fakeTable(ids(2500), { maxRows: 400 });
    const result = await fetchAllById(table.fetchPage, 1000);
    expect(result).toHaveLength(2500);
  });

  it('stops when ids stop moving forward instead of looping for ever', async () => {
    let calls = 0;
    const result = await fetchAllById<Row>(async () => {
      calls += 1;
      return { rows: [{ id: 'same' }] };
    }, 1000);
    expect(result).toEqual([{ id: 'same' }]);
    expect(calls).toBeLessThanOrEqual(3);
  });

  it('propagates a failed request', async () => {
    await expect(
      fetchAllById<Row>(async () => {
        throw new Error('network down');
      })
    ).rejects.toThrow('network down');
  });
});

describe('sortNewestFirst', () => {
  it('orders by time, newest first, whatever the timestamp format', () => {
    const rows: Row[] = [
      { id: 'a', created_at: '2026-01-01T10:00:00.12+00:00' },
      { id: 'b', created_at: '2026-01-01T10:00:00.123+00:00' },
      { id: 'c', created_at: '2026-01-02T00:00:00+00:00' },
      { id: 'd' },
    ];
    expect(sortNewestFirst(rows).map((r) => r.id)).toEqual(['c', 'b', 'a', 'd']);
  });

  it('breaks ties by id', () => {
    const rows: Row[] = [
      { id: 'b', created_at: '2026-01-01T00:00:00Z' },
      { id: 'a', created_at: '2026-01-01T00:00:00Z' },
    ];
    expect(sortNewestFirst(rows).map((r) => r.id)).toEqual(['a', 'b']);
  });
});
