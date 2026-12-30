import { isValidLocalDate } from '@/lib/dates';

/**
 * Bulk import from a spreadsheet saved as CSV: reading the file, matching its columns and checking
 * every row. Pure functions, so a whole file is checked in one pass before anything is saved and
 * a bad row never leaves a half-imported shop.
 */

/** Splits CSV text into rows of cells. Handles quotes, doubled quotes, CRLF and a leading byte-order mark. */
export function parseCsv(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, '');
  // Excel in many regions saves with ";" or tabs instead of ",": pick whichever the header line uses most.
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const count = (ch: string) => firstLine.split(ch).length - 1;
  const delimiter = count('\t') > count(',') && count('\t') >= count(';') ? '\t' : count(';') > count(',') ? ';' : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  // Blank lines (a spreadsheet's empty rows) carry nothing.
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

const normaliseHeader = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The names a column may go by in the sheet (compared without case, spaces or punctuation). */
export const PRODUCT_COLUMNS = {
  name: ['name', 'productname', 'product', 'item', 'itemname', 'medicine', 'medicinename'],
  sku: ['sku', 'code', 'itemcode', 'productcode'],
  sellingPrice: ['sellingprice', 'saleprice', 'price', 'retailprice', 'mrp', 'rate'],
  costPrice: ['costprice', 'cost', 'purchaseprice', 'buyprice', 'tradeprice'],
  stock: ['stock', 'stockquantity', 'quantity', 'qty', 'openingstock', 'onhand'],
  lowStock: ['lowstock', 'lowstockthreshold', 'reorderlevel', 'minstock', 'minimumstock'],
  category: ['category', 'categoryname', 'group'],
  unit: ['unit', 'unitname', 'uom'],
  barcode: ['barcode', 'ean', 'upc'],
  expiry: ['expiry', 'expirydate', 'expdate', 'exp', 'expireson'],
  description: ['description', 'details', 'notes', 'note'],
} as const;

export const CUSTOMER_COLUMNS = {
  name: ['name', 'customername', 'customer', 'fullname'],
  phone: ['phone', 'mobile', 'phonenumber', 'contact', 'cell'],
  address: ['address', 'location'],
  nic: ['nic', 'cnic', 'idcard'],
  creditLimit: ['creditlimit', 'limit'],
  openingBalance: ['openingbalance', 'balance', 'due', 'outstanding', 'udhaar', 'khata', 'amountdue'],
} as const;

type ColumnMap<K extends string> = Record<K, number>;

/** Which sheet column (index) holds each field, or -1 when the sheet has no such column. */
export function matchColumns<K extends string>(headers: string[], spec: Record<K, readonly string[]>): ColumnMap<K> {
  const normal = headers.map(normaliseHeader);
  const out = {} as ColumnMap<K>;
  for (const key of Object.keys(spec) as K[]) {
    out[key] = normal.findIndex((h) => spec[key].includes(h));
  }
  return out;
}

const cellOf = (row: string[], index: number) => (index >= 0 ? (row[index] ?? '').trim() : '');

/** A money or count typed in a sheet: allows "1,200", "Rs 50", "50.00". Null when not a number. */
export function parseSheetNumber(text: string): number | null {
  const cleaned = text.replace(/rs\.?|pkr/gi, '').replace(/[,\s]/g, '');
  if (cleaned === '') return null;
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

/** Reads YYYY-MM-DD, DD/MM/YYYY or DD-MM-YYYY into YYYY-MM-DD; null when it is not a real date. */
export function parseSheetDate(text: string): string | null {
  const t = text.trim();
  if (!t) return null;
  let y: number, m: number, d: number;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (match) {
    [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  } else if ((match = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(t))) {
    [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
  } else return null;
  const iso = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return isValidLocalDate(iso) && y >= 2000 ? iso : null;
}

export interface ImportProblem {
  /** The line in the file (the header is line 1). */
  line: number;
  message: string;
}

export interface ImportProductRow {
  line: number;
  name: string;
  sku: string;
  sellingPrice: number;
  costPrice: number;
  stock: number;
  lowStock: number;
  categoryId: string;
  unitId: string;
  barcode?: string;
  expiryDate?: string;
  description: string;
}

export interface ProductImportContext {
  existingSkus: Iterable<string>;
  existingBarcodes: Iterable<string>;
  categories: Array<{ id: string; name: string }>;
  units: Array<{ id: string; name: string }>;
  defaultCategoryId: string;
  defaultUnitId: string;
}

export interface ProductImportPlan {
  rows: ImportProductRow[];
  /** Rows that cannot be imported, with the reason. */
  problems: ImportProblem[];
  /** Rows that import, but something in them was replaced or ignored. */
  warnings: ImportProblem[];
  /** The sheet is missing a column the import cannot do without. */
  fatal?: string;
}

const lower = (s: string) => s.trim().toLowerCase();

export function planProductImport(table: string[][], ctx: ProductImportContext): ProductImportPlan {
  const plan: ProductImportPlan = { rows: [], problems: [], warnings: [] };
  if (table.length === 0) return { ...plan, fatal: 'The file is empty.' };
  const cols = matchColumns(table[0], PRODUCT_COLUMNS);
  if (cols.name < 0) return { ...plan, fatal: 'No "Name" column found. The first row must have column titles such as Name, SKU, Price, Cost, Stock.' };
  if (cols.sellingPrice < 0) return { ...plan, fatal: 'No "Price" (selling price) column found.' };

  const skus = new Set([...ctx.existingSkus].map(lower));
  const barcodes = new Set([...ctx.existingBarcodes].map(lower).filter(Boolean));
  const categoryByName = new Map(ctx.categories.map((c) => [lower(c.name), c.id]));
  const unitByName = new Map(ctx.units.map((u) => [lower(u.name), u.id]));
  let generated = 0;

  for (let i = 1; i < table.length; i++) {
    const row = table[i];
    const line = i + 1;
    const fail = (message: string) => plan.problems.push({ line, message });
    const warn = (message: string) => plan.warnings.push({ line, message });

    const name = cellOf(row, cols.name);
    if (!name) {
      fail('Name is empty');
      continue;
    }
    const price = parseSheetNumber(cellOf(row, cols.sellingPrice));
    if (price === null || price < 0) {
      fail(`${name}: selling price "${cellOf(row, cols.sellingPrice)}" is not a number`);
      continue;
    }
    const costText = cellOf(row, cols.costPrice);
    const cost = costText === '' ? 0 : parseSheetNumber(costText);
    if (cost === null || cost < 0) {
      fail(`${name}: cost "${costText}" is not a number`);
      continue;
    }
    const stockText = cellOf(row, cols.stock);
    const stock = stockText === '' ? 0 : parseSheetNumber(stockText);
    if (stock === null || stock < 0 || !Number.isInteger(stock)) {
      fail(`${name}: stock "${stockText}" must be a whole number, 0 or more`);
      continue;
    }
    const lowText = cellOf(row, cols.lowStock);
    const low = lowText === '' ? 10 : parseSheetNumber(lowText);
    if (low === null || low < 0 || !Number.isInteger(low)) {
      fail(`${name}: low stock level "${lowText}" must be a whole number, 0 or more`);
      continue;
    }
    const expiryText = cellOf(row, cols.expiry);
    let expiryDate: string | undefined;
    if (expiryText) {
      const parsed = parseSheetDate(expiryText);
      if (!parsed) {
        fail(`${name}: expiry "${expiryText}" is not a date (use YYYY-MM-DD or DD/MM/YYYY)`);
        continue;
      }
      expiryDate = parsed;
    }

    let sku = cellOf(row, cols.sku);
    if (!sku) {
      do {
        generated++;
        sku = `IMP-${String(generated).padStart(5, '0')}`;
      } while (skus.has(lower(sku)));
      warn(`${name}: no SKU, using ${sku}`);
    }
    if (skus.has(lower(sku))) {
      fail(`${name}: SKU ${sku} is already used (in the shop or earlier in this file)`);
      continue;
    }

    const barcodeText = cellOf(row, cols.barcode);
    let barcode: string | undefined;
    if (barcodeText) {
      if (barcodes.has(lower(barcodeText))) warn(`${name}: barcode ${barcodeText} already used, left blank`);
      else barcode = barcodeText;
    }

    const categoryText = cellOf(row, cols.category);
    let categoryId = ctx.defaultCategoryId;
    if (categoryText) {
      const found = categoryByName.get(lower(categoryText));
      if (found) categoryId = found;
      else warn(`${name}: category "${categoryText}" does not exist, using the default`);
    }
    const unitText = cellOf(row, cols.unit);
    let unitId = ctx.defaultUnitId;
    if (unitText) {
      const found = unitByName.get(lower(unitText));
      if (found) unitId = found;
      else warn(`${name}: unit "${unitText}" does not exist, using the default`);
    }

    if (cost > price && price > 0) warn(`${name}: cost is higher than the selling price`);

    skus.add(lower(sku));
    if (barcode) barcodes.add(lower(barcode));
    plan.rows.push({
      line,
      name,
      sku,
      sellingPrice: price,
      costPrice: cost,
      stock,
      lowStock: low,
      categoryId,
      unitId,
      barcode,
      expiryDate,
      description: cellOf(row, cols.description),
    });
  }
  return plan;
}

export interface ImportCustomerRow {
  line: number;
  name: string;
  phone: string;
  address: string;
  nic?: string;
  creditLimit?: number;
  openingBalance?: number;
}

export interface CustomerImportPlan {
  rows: ImportCustomerRow[];
  problems: ImportProblem[];
  warnings: ImportProblem[];
  fatal?: string;
}

const digitsOnly = (s: string) => s.replace(/\D/g, '');

export function planCustomerImport(table: string[][], existingPhones: Iterable<string>): CustomerImportPlan {
  const plan: CustomerImportPlan = { rows: [], problems: [], warnings: [] };
  if (table.length === 0) return { ...plan, fatal: 'The file is empty.' };
  const cols = matchColumns(table[0], CUSTOMER_COLUMNS);
  if (cols.name < 0) return { ...plan, fatal: 'No "Name" column found. The first row must have column titles such as Name, Phone, Address, Balance.' };

  const phones = new Set([...existingPhones].map(digitsOnly).filter(Boolean));
  for (let i = 1; i < table.length; i++) {
    const row = table[i];
    const line = i + 1;
    const fail = (message: string) => plan.problems.push({ line, message });
    const name = cellOf(row, cols.name);
    if (!name) {
      fail('Name is empty');
      continue;
    }
    const phone = cellOf(row, cols.phone);
    const phoneKey = digitsOnly(phone);
    if (phoneKey && phones.has(phoneKey)) {
      fail(`${name}: phone ${phone} is already used by another customer`);
      continue;
    }
    const limitText = cellOf(row, cols.creditLimit);
    let creditLimit: number | undefined;
    if (limitText) {
      const n = parseSheetNumber(limitText);
      if (n === null || n < 0) {
        fail(`${name}: credit limit "${limitText}" is not a number`);
        continue;
      }
      creditLimit = n > 0 ? n : undefined;
    }
    const balanceText = cellOf(row, cols.openingBalance);
    let openingBalance: number | undefined;
    if (balanceText) {
      const n = parseSheetNumber(balanceText);
      if (n === null || n < 0 || Math.abs(Math.round(n * 100) - n * 100) > 1e-6) {
        fail(`${name}: balance "${balanceText}" must be an amount of 0 or more with at most 2 decimals`);
        continue;
      }
      openingBalance = n > 0 ? n : undefined;
    }
    if (phoneKey) phones.add(phoneKey);
    plan.rows.push({
      line,
      name,
      phone,
      address: cellOf(row, cols.address),
      nic: cellOf(row, cols.nic) || undefined,
      creditLimit,
      openingBalance,
    });
  }
  return plan;
}

/** A downloadable template, so the shop knows which columns to fill in. */
export const PRODUCT_TEMPLATE = 'Name,SKU,Price,Cost,Stock,Low Stock,Category,Unit,Barcode,Expiry,Description\nParacetamol 500mg,PARA-500,25,18,200,20,Tablets,Strip,8961001234567,2027-06-30,\n';
export const CUSTOMER_TEMPLATE = 'Name,Phone,Address,CNIC,Credit Limit,Opening Balance\nAli Khan,0300-1234567,Main Bazaar,,10000,2500\n';
