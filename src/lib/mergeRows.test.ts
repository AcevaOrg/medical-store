import { describe, expect, it } from 'vitest';
import { mergeRows, sameRow } from '@/lib/mergeRows';

interface Row {
  id: string;
  v?: number;
  allocations?: Array<{ batchId: string; quantity: number }>;
}
const row = (id: string, v = 0, extra: Partial<Row> = {}): Row => ({ id, v, ...extra });

describe('sameRow', () => {
  it('compares field by field, whatever the order of the fields', () => {
    expect(sameRow({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
    expect(sameRow({ a: 1 }, { a: 2 })).toBe(false);
  });

  it('treats a missing field like one set to undefined', () => {
    expect(sameRow({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(sameRow({ a: 1 }, { a: 1, b: undefined })).toBe(true);
    expect(sameRow({ a: 1 }, { a: 1, b: 0 })).toBe(false);
    expect(sameRow({ a: 1, b: 0 }, { a: 1 })).toBe(false);
  });

  it('compares nested data by content', () => {
    expect(sameRow({ x: [{ q: 1 }] }, { x: [{ q: 1 }] })).toBe(true);
    expect(sameRow({ x: [{ q: 1 }] }, { x: [{ q: 2 }] })).toBe(false);
  });
});

describe('mergeRows', () => {
  it('returns the very same list when the cloud copy holds the same data in new objects', () => {
    const current = [row('a'), row('b'), row('c', 1, { allocations: [{ batchId: 'x', quantity: 2 }] })];
    const incoming = [row('a'), row('b'), row('c', 1, { allocations: [{ batchId: 'x', quantity: 2 }] })];
    expect(mergeRows(current, incoming)).toBe(current);
  });

  it('keeps this device\'s object for unchanged rows and takes the cloud\'s for changed ones', () => {
    const current = [row('a'), row('b'), row('c')];
    const b2 = row('b', 9);
    const merged = mergeRows(current, [row('a'), b2, row('c')]);
    expect(merged).not.toBe(current);
    expect(merged[0]).toBe(current[0]);
    expect(merged[1]).toBe(b2);
    expect(merged[2]).toBe(current[2]);
  });

  it('notices a change inside nested data', () => {
    const current = [row('a', 0, { allocations: [{ batchId: 'x', quantity: 2 }] })];
    const incoming = [row('a', 0, { allocations: [{ batchId: 'x', quantity: 1 }] })];
    expect(mergeRows(current, incoming)[0]).toBe(incoming[0]);
  });

  it('adds rows the cloud has, at the start or the end', () => {
    const current = [row('b'), row('c')];
    const added = mergeRows(current, [row('a'), row('b'), row('c'), row('d')]);
    expect(added.map((r) => r.id)).toEqual(['a', 'b', 'c', 'd']);
    // The rows that were already here are still the same objects, though they moved.
    expect(added[1]).toBe(current[0]);
    expect(added[2]).toBe(current[1]);
  });

  it('drops rows the cloud no longer has', () => {
    const current = [row('a'), row('b'), row('c')];
    const merged = mergeRows(current, [row('a'), row('c')]);
    expect(merged.map((r) => r.id)).toEqual(['a', 'c']);
    expect(merged[0]).toBe(current[0]);
    expect(merged[1]).toBe(current[2]);
  });

  it('follows the cloud\'s order', () => {
    const current = [row('a'), row('b')];
    const merged = mergeRows(current, [row('b'), row('a')]);
    expect(merged.map((r) => r.id)).toEqual(['b', 'a']);
    expect(merged[0]).toBe(current[1]);
    expect(merged).not.toBe(current); // the order changed, so it is a different list
  });

  it('works from and to an empty list', () => {
    const empty: Row[] = [];
    expect(mergeRows(empty, [])).toBe(empty);
    const incoming = [row('a')];
    expect(mergeRows(empty, incoming)).toEqual(incoming);
    expect(mergeRows([row('a')], [])).toEqual([]);
  });

  it('keeps every unchanged object across a big list with one change', () => {
    const current = Array.from({ length: 5000 }, (_, i) => row(`r${i}`, i));
    const incoming = current.map((r) => ({ ...r }));
    incoming[2500] = { ...incoming[2500], v: -1 };
    const merged = mergeRows(current, incoming);
    let reused = 0;
    merged.forEach((r, i) => {
      if (r === current[i]) reused++;
    });
    expect(reused).toBe(4999);
    expect(merged[2500].v).toBe(-1);
  });
});
