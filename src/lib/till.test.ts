import { describe, expect, it } from 'vitest';
import { billSeqOf, catchUpBillSeq, cleanTillCode, defaultCode, getTill, nextBillNo, saveTill, type TillStorage } from '@/lib/till';
import { billNumber, rememberBillNumbers } from '@/lib/exchange';

const memory = (): TillStorage & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
};

describe('till', () => {
  it('creates an id once and keeps it', () => {
    const storage = memory();
    const first = getTill(storage);
    expect(first.id).toMatch(/^till-/);
    expect(first.name).toBe('Till 1');
    expect(first.code).toMatch(/^T[0-9A-F]{3}$/);
    expect(first.code).toBe(defaultCode(first.id));
    expect(getTill(storage).id).toBe(first.id);
  });

  it('gives two fresh installs different bill codes', () => {
    const codes = new Set(Array.from({ length: 20 }, () => getTill(memory()).code));
    expect(codes.size).toBeGreaterThan(15);
  });

  it('renames without changing the id, and cleans the code', () => {
    const storage = memory();
    const id = getTill(storage).id;
    const next = saveTill({ name: '  Front counter ', code: 'f-c 2!' }, storage);
    expect(next).toEqual({ id, name: 'Front counter', code: 'FC2' });
    expect(getTill(storage)).toEqual(next);
  });

  it('falls back to defaults for empty input and survives broken saved data', () => {
    const storage = memory();
    storage.setItem('pos:till', '{not json');
    expect(getTill(storage).id).toMatch(/^till-/);
    expect(saveTill({ name: '', code: '###' }, storage)).toMatchObject({ name: 'Till 1', code: 'T1' });
    expect(cleanTillCode('abcdefghij')).toBe('ABCDEF');
  });
});

describe('running bill numbers', () => {
  it('counts up per till with its code', () => {
    const storage = memory();
    saveTill({ name: 'Front', code: 'T1' }, storage);
    expect(nextBillNo(storage)).toBe('T1-000001');
    expect(nextBillNo(storage)).toBe('T1-000002');
    saveTill({ name: 'Back', code: 'b2' }, storage);
    expect(nextBillNo(storage)).toBe('B2-000003');
  });

  it('never repeats a number already used, even if the counter was lost', () => {
    const storage = memory();
    saveTill({ name: 'Front', code: 'T1' }, storage);
    catchUpBillSeq(['T1-000041', undefined, 'T2-000900', 'abc'], storage);
    expect(nextBillNo(storage)).toBe('T1-000042');
    // A lower number does not move the counter back.
    catchUpBillSeq(['T1-000005'], storage);
    expect(nextBillNo(storage)).toBe('T1-000043');
  });

  it('reads the counter only from this till\'s own numbers', () => {
    expect(billSeqOf('T1-000007', 'T1')).toBe(7);
    expect(billSeqOf('T2-000007', 'T1')).toBeNull();
    expect(billSeqOf(undefined, 'T1')).toBeNull();
  });

  it('shows the running number, or the end of the id for older bills', () => {
    rememberBillNumbers([{ id: 'abc-12345678', billNo: 'T1-000009' }, { id: 'old-87654321' }]);
    expect(billNumber('abc-12345678')).toBe('T1-000009');
    expect(billNumber('old-87654321')).toBe('87654321');
  });
});
