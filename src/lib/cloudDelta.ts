/* eslint-disable @typescript-eslint/no-explicit-any -- rows come back untyped from Supabase */
import { supabase } from '@/lib/supabase';
import { sameRow } from '@/lib/mergeRows';
import {
  mapCashMovement,
  mapCashShift,
  mapCategory,
  mapCustomer,
  mapCustomerReminder,
  mapCustomerTransaction,
  mapOrder,
  mapOrderEditLog,
  mapOrderItem,
  mapProduct,
  mapSettings,
  mapStockBatch,
  mapSupplier,
  mapSupplierExchange,
  mapSupplierPaymentSchedule,
  mapSupplierPurchase,
  mapUnit,
  type CloudSnapshot,
} from '@/lib/cloudSnapshot';
import { PAGE_SIZE } from '@/lib/pagedFetch';
import type {
  CashMovement,
  CashShift,
  Category,
  Customer,
  CustomerReminder,
  CustomerTransaction,
  Order,
  OrderEditLog,
  OrderItem,
  Product,
  StockBatch,
  Supplier,
  SupplierExchange,
  SupplierPaymentSchedule,
  SupplierPurchase,
  Unit,
} from '@/types/pos';

/*
 * Changes-only download. Instead of reading every table again, a PC asks each table for the rows
 * changed since it last looked (the database keeps `updated_at` on every row, see
 * MULTI_PC_SETUP.sql section 14) and for the ids deleted since. The cost depends on how much
 * changed, not on how many years of sales exist.
 *
 * Two safety margins: the marker is taken from the DATABASE clock (a PC with a wrong clock can't
 * skip changes), and every request re-reads the last OVERLAP_MS, because a change made by another
 * PC can become visible a moment after the time it carries.
 */

/** Changes this much older than the marker are read again, to catch late-committing changes. */
export const OVERLAP_MS = 30_000;
/** A marker older than this is not trusted (the remembered deletions don't reach back that far). */
export const MAX_MARKER_AGE_MS = 45 * 24 * 60 * 60 * 1000;

export interface CloudChanges {
  categories: Category[];
  units: Unit[];
  products: Product[];
  orders: Order[];
  orderItems: OrderItem[];
  orderEditLogs: OrderEditLog[];
  customers: Customer[];
  customerTransactions: CustomerTransaction[];
  customerReminders: CustomerReminder[];
  suppliers: Supplier[];
  supplierPurchases: SupplierPurchase[];
  supplierPaymentSchedules: SupplierPaymentSchedule[];
  cashShifts: CashShift[];
  cashMovements: CashMovement[];
  stockBatches: StockBatch[];
  supplierExchanges: SupplierExchange[];
}

export type ChangeKey = keyof CloudChanges;

interface TableSpec {
  table: string;
  key: ChangeKey;
  map: (row: any) => { id: string };
  /** A table the database may not have yet: skipped when missing. */
  optional: boolean;
}

export const DELTA_TABLES: TableSpec[] = [
  { table: 'categories', key: 'categories', map: mapCategory, optional: false },
  { table: 'units', key: 'units', map: mapUnit, optional: true },
  { table: 'products', key: 'products', map: mapProduct, optional: false },
  { table: 'orders', key: 'orders', map: mapOrder, optional: false },
  { table: 'order_items', key: 'orderItems', map: mapOrderItem, optional: false },
  { table: 'order_edit_logs', key: 'orderEditLogs', map: mapOrderEditLog, optional: true },
  { table: 'customers', key: 'customers', map: mapCustomer, optional: false },
  { table: 'customer_transactions', key: 'customerTransactions', map: mapCustomerTransaction, optional: false },
  { table: 'customer_reminders', key: 'customerReminders', map: mapCustomerReminder, optional: true },
  { table: 'suppliers', key: 'suppliers', map: mapSupplier, optional: true },
  { table: 'supplier_purchases', key: 'supplierPurchases', map: mapSupplierPurchase, optional: true },
  { table: 'supplier_payment_schedules', key: 'supplierPaymentSchedules', map: mapSupplierPaymentSchedule, optional: true },
  { table: 'cash_shifts', key: 'cashShifts', map: mapCashShift, optional: true },
  { table: 'cash_movements', key: 'cashMovements', map: mapCashMovement, optional: true },
  { table: 'stock_batches', key: 'stockBatches', map: mapStockBatch, optional: true },
  { table: 'supplier_exchanges', key: 'supplierExchanges', map: mapSupplierExchange, optional: true },
];

export interface CloudDelta {
  /** The database's clock when the download started: the marker to save once this is applied. */
  serverTime: string;
  changed: CloudChanges;
  /** Ids deleted since, by changes key. */
  deleted: Record<ChangeKey, string[]>;
  /** Settings are one row: always read again. null when there is none. */
  settings: CloudSnapshot['settings'];
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

export interface DeltaPageRequest {
  /** Rows changed at or after this time. */
  since: string;
  /** Continue after this row (null: from the start). */
  after: { updatedAt: string; id: string } | null;
  limit: number;
}
export type DeltaPageFetcher = (table: string, request: DeltaPageRequest) => Promise<any[]>;

/** The database writes '+00:00'; filters are neater (and unambiguous in a URL) with 'Z'. */
const filterTime = (t: string) => t.replace(/\+00:00$/, 'Z');

const supabasePage: DeltaPageFetcher = async (table, { since, after, limit }) => {
  let query = supabase.from(table).select('*').gte('updated_at', filterTime(since));
  if (after) {
    const at = filterTime(after.updatedAt);
    query = query.or(`updated_at.gt.${at},and(updated_at.eq.${at},id.gt.${after.id})`);
  }
  const { data, error } = await query
    .order('updated_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(limit);
  if (error) throw error;
  return data || [];
};

/** Every row of one table changed since `since`, read page by page in the order they changed. */
export async function fetchChangedRows(
  table: string,
  since: string,
  fetchPage: DeltaPageFetcher = supabasePage,
  pageSize = PAGE_SIZE
): Promise<any[]> {
  const byId = new Map<string, any>();
  let after: DeltaPageRequest['after'] = null;
  for (;;) {
    const rows = await fetchPage(table, { since, after, limit: pageSize });
    if (rows.length === 0) break;
    for (const row of rows) byId.set(row.id, row);
    const last = rows[rows.length - 1];
    // The position must move forward, or this would never end.
    if (after && last.updated_at === after.updatedAt && last.id === after.id) break;
    after = { updatedAt: last.updated_at, id: last.id };
  }
  return [...byId.values()];
}

export type DeletedPageFetcher = (since: string, afterId: number, limit: number) => Promise<Array<{ id: number; table_name: string; row_id: string }>>;

const supabaseDeletedPage: DeletedPageFetcher = async (since, afterId, limit) => {
  const { data, error } = await supabase
    .from('deleted_rows')
    .select('id, table_name, row_id')
    .gte('deleted_at', filterTime(since))
    .gt('id', afterId)
    .order('id', { ascending: true })
    .limit(limit);
  if (error) throw error;
  return (data || []) as Array<{ id: number; table_name: string; row_id: string }>;
};

/** Ids deleted since `since`, by table name. */
export async function fetchDeletedIds(
  since: string,
  fetchPage: DeletedPageFetcher = supabaseDeletedPage,
  pageSize = PAGE_SIZE
): Promise<Map<string, Set<string>>> {
  const result = new Map<string, Set<string>>();
  let afterId = 0;
  for (;;) {
    const rows = await fetchPage(since, afterId, pageSize);
    if (rows.length === 0) break;
    for (const row of rows) {
      let ids = result.get(row.table_name);
      if (!ids) result.set(row.table_name, (ids = new Set()));
      ids.add(row.row_id);
    }
    const lastId = Number(rows[rows.length - 1].id);
    if (!(lastId > afterId)) break;
    afterId = lastId;
  }
  return result;
}

/** The database's own clock (see `pos_server_time` in MULTI_PC_SETUP.sql). null: not available. */
export async function fetchServerTime(): Promise<string | null> {
  try {
    const { data, error } = await supabase.rpc('pos_server_time');
    if (error || typeof data !== 'string') return null;
    return data;
  } catch {
    return null;
  }
}

const isMissingTable = (error: unknown) => {
  const e = error as { code?: string; message?: string } | null;
  return e?.code === 'PGRST205' || e?.code === '42P01' || /could not find the table|does not exist/i.test(e?.message ?? '');
};

/** When to start reading from, given the saved marker. */
export function deltaSince(marker: string): string {
  const t = Date.parse(marker);
  return new Date((Number.isNaN(t) ? 0 : t) - OVERLAP_MS).toISOString();
}

/** Whether a saved marker can be used to ask for changes (rather than downloading everything). */
export function isMarkerUsable(marker: string | null | undefined, now = Date.now()): marker is string {
  if (!marker) return false;
  const t = Date.parse(marker);
  return !Number.isNaN(t) && t <= now + 60_000 && now - t < MAX_MARKER_AGE_MS;
}

export interface DeltaDeps {
  serverTime: () => Promise<string | null>;
  changedRows: (table: string, since: string) => Promise<any[]>;
  deletedIds: (since: string) => Promise<Map<string, Set<string>>>;
  settings: () => Promise<any | null>;
}

const liveDeps: DeltaDeps = {
  serverTime: fetchServerTime,
  changedRows: (table, since) => fetchChangedRows(table, since),
  deletedIds: (since) => fetchDeletedIds(since),
  settings: async () => {
    const { data, error } = await supabase.from('store_settings').select('*').single();
    return error || !data ? null : data;
  },
};

/**
 * What changed in the cloud since `marker`. Throws when anything cannot be read: the caller then
 * downloads everything instead, because saving a marker after a partial read would skip changes.
 */
export async function fetchCloudDelta(marker: string, deps: DeltaDeps = liveDeps): Promise<CloudDelta> {
  // Taken BEFORE reading: anything changed while reading is read again next time.
  const serverTime = await deps.serverTime();
  if (!serverTime) throw new Error('The database does not offer changes-only syncing yet.');
  const since = deltaSince(marker);

  const changed = Object.fromEntries(DELTA_TABLES.map((s) => [s.key, [] as any[]])) as unknown as CloudChanges;
  const deleted = Object.fromEntries(DELTA_TABLES.map((s) => [s.key, [] as string[]])) as Record<ChangeKey, string[]>;

  const [deletedByTable, settingsRow] = await Promise.all([deps.deletedIds(since), deps.settings()]);
  await Promise.all(
    DELTA_TABLES.map(async (spec) => {
      try {
        const rows = await deps.changedRows(spec.table, since);
        (changed[spec.key] as Array<{ id: string }>).push(...rows.map(spec.map));
      } catch (error) {
        if (spec.optional && isMissingTable(error)) return;
        throw error;
      }
      deleted[spec.key] = [...(deletedByTable.get(spec.table) ?? [])];
    })
  );

  return { serverTime, changed, deleted, settings: settingsRow ? mapSettings(settingsRow) : null };
}

// ---------------------------------------------------------------------------------------------
// Applying
// ---------------------------------------------------------------------------------------------

export interface ApplyDeltaOptions<T> {
  /** The list is newest first (new rows go to the front, or by `timeOf`). */
  newestFirst?: boolean;
  /** Time of a row, for lists kept newest first: new rows are placed by it. */
  timeOf?: (row: T) => string;
  /** Which version to keep when a row exists here and in the changes (default: the incoming one). */
  resolve?: (local: T, incoming: T) => T;
}

/**
 * `list` with the changes applied: deleted rows removed, changed rows replaced (this device's own
 * object kept when the data is the same, so nothing redraws or is saved for no reason), new rows
 * added. Returns `list` itself when nothing differs.
 */
export function applyDelta<T extends { id: string }>(
  list: T[],
  changed: readonly T[],
  deletedIds: readonly string[],
  options: ApplyDeltaOptions<T> = {}
): T[] {
  if (changed.length === 0 && deletedIds.length === 0) return list;
  const incoming = new Map<string, T>();
  for (const row of changed) incoming.set(row.id, row);
  // A row deleted and saved again since (same id) is simply changed.
  const removed = new Set(deletedIds.filter((id) => !incoming.has(id)));

  const seen = new Set<string>();
  const out: T[] = [];
  let touched = false;
  for (const row of list) {
    if (removed.has(row.id)) {
      touched = true;
      continue;
    }
    const inc = incoming.get(row.id);
    if (inc === undefined) {
      out.push(row);
      continue;
    }
    seen.add(row.id);
    const wanted = options.resolve ? options.resolve(row, inc) : inc;
    const kept = wanted === row || sameRow(row, wanted) ? row : wanted;
    if (kept !== row) touched = true;
    out.push(kept);
  }

  const added: T[] = [];
  for (const [id, row] of incoming) if (!seen.has(id)) added.push(row);
  if (added.length === 0) return touched ? out : list;

  if (!options.newestFirst) return [...out, ...added];
  const timeOf = options.timeOf;
  if (!timeOf) return [...added.reverse(), ...out];

  // Keep the list newest first: merge the new rows (sorted newest first) into it.
  added.sort((a, b) => (timeOf(a) < timeOf(b) ? 1 : timeOf(a) > timeOf(b) ? -1 : 0));
  const merged: T[] = [];
  let i = 0;
  let j = 0;
  while (i < out.length && j < added.length) merged.push(timeOf(added[j]) > timeOf(out[i]) ? added[j++] : out[i++]);
  while (i < out.length) merged.push(out[i++]);
  while (j < added.length) merged.push(added[j++]);
  return merged;
}
