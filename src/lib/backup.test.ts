import { describe, expect, it } from 'vitest';
import { headerLine, parseBackup, rowLine } from './backup';

const tables = ['products', 'orders'];

describe('backup file format', () => {
  it('round-trips rows by table', () => {
    const lines = [
      headerLine(tables).trim(),
      rowLine('products', { id: 'p1', name: 'Panadol' }).trim(),
      rowLine('orders', { id: 'o1' }).trim(),
      rowLine('products', { id: 'p2', name: 'Brufen' }).trim(),
    ];
    const { header, rows } = parseBackup(lines, tables);
    expect(header.tables).toEqual(tables);
    expect(rows.get('products')).toEqual([{ id: 'p1', name: 'Panadol' }, { id: 'p2', name: 'Brufen' }]);
    expect(rows.get('orders')).toEqual([{ id: 'o1' }]);
  });

  it('keeps tables the backup has and skips ones this version does not know', () => {
    const lines = [headerLine(['products', 'oldTable']).trim(), rowLine('oldTable', { id: 'x' }).trim()];
    const { rows } = parseBackup(lines, tables);
    expect(rows.has('oldTable')).toBe(false);
    expect(rows.get('products')).toEqual([]);
  });

  it('refuses files that are not backups', () => {
    expect(() => parseBackup([], tables)).toThrow(/empty/);
    expect(() => parseBackup(['hello'], tables)).toThrow(/not a backup/);
    expect(() => parseBackup(['{"format":"other","version":1,"tables":[]}'], tables)).toThrow(/not a backup/);
  });

  it('refuses a damaged file before anything is changed', () => {
    const lines = [headerLine(tables).trim(), rowLine('products', { id: 'p1' }).trim(), '{"t":"products","r":{'];
    expect(() => parseBackup(lines, tables)).toThrow(/damaged/);
  });

  it('keeps awkward text intact (quotes, newlines, Urdu)', () => {
    const row = { id: 'p', name: 'He said "hi"\nدوا' };
    const { rows } = parseBackup([headerLine(tables).trim(), rowLine('products', row).trim()], tables);
    expect(rows.get('products')).toEqual([row]);
  });
});
