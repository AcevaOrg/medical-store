import { describe, expect, it } from 'vitest';
import { parseCsv, parseSheetDate, parseSheetNumber, planCustomerImport, planProductImport } from './csvImport';

const ctx = {
  existingSkus: ['OLD-1'],
  existingBarcodes: ['111'],
  categories: [{ id: 'c1', name: 'Tablets' }],
  units: [{ id: 'u1', name: 'Strip' }],
  defaultCategoryId: 'c0',
  defaultUnitId: 'u0',
};

describe('parseCsv', () => {
  it('handles quotes, commas inside cells, CRLF, BOM and blank lines', () => {
    const rows = parseCsv('\uFEFFName,Note\r\n"Panadol, 500mg","He said ""hi"""\r\n\r\nB,\r\n');
    expect(rows).toEqual([
      ['Name', 'Note'],
      ['Panadol, 500mg', 'He said "hi"'],
      ['B', ''],
    ]);
  });
  it('detects semicolon and tab files', () => {
    expect(parseCsv('a;b\n1;2')).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseCsv('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']]);
  });
});

describe('sheet values', () => {
  it('reads numbers and dates the way a shop types them', () => {
    expect(parseSheetNumber('1,200.50')).toBe(1200.5);
    expect(parseSheetNumber('Rs. 50')).toBe(50);
    expect(parseSheetNumber('abc')).toBeNull();
    expect(parseSheetNumber('')).toBeNull();
    expect(parseSheetDate('2027-06-30')).toBe('2027-06-30');
    expect(parseSheetDate('30/06/2027')).toBe('2027-06-30');
    expect(parseSheetDate('31/02/2027')).toBeNull();
    expect(parseSheetDate('2027/06/30')).toBeNull();
  });
});

describe('planProductImport', () => {
  const sheet = (...lines: string[]) => parseCsv(['Name,SKU,Price,Cost,Stock,Category,Unit,Barcode,Expiry', ...lines].join('\n'));

  it('accepts good rows and maps category and unit by name', () => {
    const plan = planProductImport(sheet('Panadol,P1,25,18,100,tablets,STRIP,222,30/06/2027'), ctx);
    expect(plan.problems).toEqual([]);
    expect(plan.rows).toHaveLength(1);
    expect(plan.rows[0]).toMatchObject({ sku: 'P1', sellingPrice: 25, costPrice: 18, stock: 100, categoryId: 'c1', unitId: 'u1', barcode: '222', expiryDate: '2027-06-30' });
  });

  it('rejects bad rows with the line number and keeps the good ones', () => {
    const plan = planProductImport(
      sheet('Good,G1,10,5,3,,,,', 'NoPrice,G2,abc,5,3,,,,', ',G3,10,5,3,,,,', 'DupOld,old-1,10,5,3,,,,', 'DupFile,G1,10,5,3,,,,', 'Frac,G4,10,5,2.5,,,,', 'BadDate,G5,10,5,1,,,,31/02/2027'),
      ctx
    );
    expect(plan.rows.map((r) => r.sku)).toEqual(['G1']);
    expect(plan.problems.map((p) => p.line)).toEqual([3, 4, 5, 6, 7, 8]);
  });

  it('uses defaults and warns for unknown categories, repeated barcodes and missing SKUs', () => {
    const plan = planProductImport(sheet('X,,10,5,0,Mystery,,111,'), ctx);
    expect(plan.problems).toEqual([]);
    expect(plan.rows[0]).toMatchObject({ sku: 'IMP-00001', categoryId: 'c0', unitId: 'u0', barcode: undefined });
    expect(plan.warnings.length).toBe(3);
  });

  it('stops with a clear message when a needed column is missing', () => {
    expect(planProductImport(parseCsv('Foo,Bar\n1,2'), ctx).fatal).toMatch(/Name/);
    expect(planProductImport(parseCsv('Name,Foo\n1,2'), ctx).fatal).toMatch(/Price/);
    expect(planProductImport([], ctx).fatal).toMatch(/empty/);
  });
});

describe('planCustomerImport', () => {
  it('reads limits and opening balances and refuses repeated phones', () => {
    const table = parseCsv('Name,Phone,Balance,Credit Limit\nAli,0300-1,2500,10000\nSara,0300 1,0,\nBilal,,abc,\nZed,0311-2,100.555,');
    const plan = planCustomerImport(table, ['0322-9']);
    expect(plan.rows).toHaveLength(1);
    expect(plan.rows[0]).toMatchObject({ name: 'Ali', openingBalance: 2500, creditLimit: 10000 });
    expect(plan.problems.map((p) => p.line)).toEqual([3, 4, 5]);
  });
  it('flags a phone already in the shop', () => {
    const plan = planCustomerImport(parseCsv('Name,Phone\nAli,0322-9'), ['03229']);
    expect(plan.rows).toHaveLength(0);
    expect(plan.problems).toHaveLength(1);
  });
});
