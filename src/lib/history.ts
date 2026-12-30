import { db } from '@/db/db';
import { rememberBillNumbers } from '@/lib/exchange';
import type { Order, OrderEditLog, OrderItem } from '@/types/pos';

/*
 * Old bills live in the local database only. Memory holds the last HISTORY_WINDOW_DAYS days of bills
 * (plus bills linked to them by an exchange), so start-up and memory stop growing with the years.
 * Anything older is read from here, by date, customer or id, using the database's indexes.
 *
 * Trimming memory must NEVER delete from the local database: these writers only add or replace.
 */

export const HISTORY_WINDOW_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Bills created before this are not kept in memory. */
export const historyCutoff = (now = Date.now(), days = HISTORY_WINDOW_DAYS): string => new Date(now - days * DAY_MS).toISOString();

export interface HistoryBundle {
  orders: Order[];
  orderItems: OrderItem[];
  orderEditLogs: OrderEditLog[];
}

export const emptyBundle = (): HistoryBundle => ({ orders: [], orderItems: [], orderEditLogs: [] });

/** Remembers these bills' running numbers (so every screen formats them the same) and returns them. */
const noted = (orders: Order[]): Order[] => {
  rememberBillNumbers(orders);
  return orders;
};

const newestFirst = (a: Order, b: Order) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0);

/**
 * Whether a range is entirely inside what memory holds, so screens can use the lists they already
 * have. `from` is a Date (start of the range); null means "from the beginning".
 */
export function isInMemoryWindow(from: Date | null, now = Date.now()): boolean {
  return from !== null && from.getTime() >= Date.parse(historyCutoff(now));
}

async function itemsAndLogs(orderIds: string[]): Promise<Pick<HistoryBundle, 'orderItems' | 'orderEditLogs'>> {
  if (orderIds.length === 0) return { orderItems: [], orderEditLogs: [] };
  const [orderItems, orderEditLogs] = await Promise.all([
    db.orderItems.where('orderId').anyOf(orderIds).toArray(),
    db.orderEditLogs.where('orderId').anyOf(orderIds).toArray(),
  ]);
  return { orderItems, orderEditLogs };
}

/**
 * Bills tied to `orders` by an exchange that are not in `orders` yet: the bills they were exchanged
 * against, and every exchange made against those. (Returnable quantities need the whole family.)
 * `alsoExchangesOf` adds the exchanges made against those bills themselves.
 */
async function linkedBills(orders: Order[], alsoExchangesOf: string[] = []): Promise<Order[]> {
  const have = new Map(orders.map((o) => [o.id, o]));
  const extra: Order[] = [];
  const add = (list: Array<Order | undefined>, into: Order[]) => {
    for (const o of list) {
      if (o && !have.has(o.id)) {
        have.set(o.id, o);
        extra.push(o);
        into.push(o);
      }
    }
  };
  let frontier: Order[] = [];
  if (alsoExchangesOf.length > 0) add(await db.orders.where('originalOrderId').anyOf(alsoExchangesOf).toArray(), frontier);
  frontier = [...orders.filter((o) => o.originalOrderId), ...frontier];
  for (let round = 0; round < 3 && frontier.length > 0; round++) {
    const wanted = [...new Set(frontier.map((o) => o.originalOrderId).filter((id): id is string => !!id && !have.has(id)))];
    const originals: Order[] = [];
    if (wanted.length > 0) add(await db.orders.bulkGet(wanted), originals);
    const next: Order[] = [...originals];
    if (originals.length > 0) {
      add(await db.orders.where('originalOrderId').anyOf(originals.map((o) => o.id)).toArray(), next);
    }
    frontier = next;
  }
  return extra;
}

/** What memory holds at start: recent bills, bills linked to them, and their lines and history. */
export async function loadRecentHistory(cutoff = historyCutoff()): Promise<HistoryBundle> {
  const recent = await db.orders.where('createdAt').aboveOrEqual(cutoff).toArray();
  const orders = noted([...recent, ...(await linkedBills(recent))].sort(newestFirst));
  return { orders, ...(await itemsAndLogs(orders.map((o) => o.id))) };
}

/**
 * Bills with their lines and history, plus the bills tied to them by an exchange. Used to open an
 * old bill (cancel, edit, exchange, reprint) that memory does not hold.
 */
export async function loadBillBundle(ids: string[]): Promise<HistoryBundle> {
  const roots = (await db.orders.bulkGet(ids)).filter((o): o is Order => !!o);
  const orders = noted([...roots, ...(await linkedBills(roots, roots.map((o) => o.id)))].sort(newestFirst));
  return { orders, ...(await itemsAndLogs(orders.map((o) => o.id))) };
}

/**
 * Everything dated inside a range (ISO times, inclusive), for reports: bills created in it, and
 * bills cancelled or edited in it even if created earlier. `to` null means "until now".
 */
export async function loadHistoryRange(from: string | null, to: string | null): Promise<HistoryBundle> {
  let collection = db.orders.toCollection();
  if (from !== null && to !== null) collection = db.orders.where('createdAt').between(from, to, true, true);
  else if (from !== null) collection = db.orders.where('createdAt').aboveOrEqual(from);
  else if (to !== null) collection = db.orders.where('createdAt').belowOrEqual(to);
  const inRange = await collection.toArray();

  const byId = new Map(inRange.map((o) => [o.id, o]));
  if (from !== null || to !== null) {
    // Cancelled/edited inside the range, created before it.
    let logQuery = db.orderEditLogs.toCollection();
    if (from !== null && to !== null) logQuery = db.orderEditLogs.where('editedAt').between(from, to, true, true);
    else if (from !== null) logQuery = db.orderEditLogs.where('editedAt').aboveOrEqual(from);
    else if (to !== null) logQuery = db.orderEditLogs.where('editedAt').belowOrEqual(to);
    const logs = await logQuery.toArray();
    const missing = [...new Set(logs.map((l) => l.orderId))].filter((id) => !byId.has(id));
    if (missing.length > 0) for (const o of await db.orders.bulkGet(missing)) if (o) byId.set(o.id, o);
  }
  const orders = noted([...byId.values()].sort(newestFirst));
  return { orders, ...(await itemsAndLogs(orders.map((o) => o.id))) };
}

/** Lines sold of one product, with the bills they belong to (for per-product screens). */
export async function loadProductSales(productId: string): Promise<Pick<HistoryBundle, 'orders' | 'orderItems'>> {
  const orderItems = await db.orderItems.where('productId').equals(productId).toArray();
  const ids = [...new Set(orderItems.map((i) => i.orderId))];
  const orders = noted((await db.orders.bulkGet(ids)).filter((o): o is Order => !!o).sort(newestFirst));
  return { orders, orderItems };
}

export interface BillSearch {
  text?: string;
  customerId?: string;
  /** ISO times; both optional. */
  from?: string;
  to?: string;
}

/**
 * Older bills matching a search, newest first (at most `limit`). Matches the bill id's last 8
 * characters, the client name or phone, a total, and the saved customers' names given in
 * `customerNames` (id -> lower-case name).
 */
export async function searchOrders(
  search: BillSearch,
  customerNames: ReadonlyMap<string, string>,
  limit = 50
): Promise<Order[]> {
  const q = (search.text ?? '').trim().toLowerCase();
  const amountQuery = q.replace(/,/g, '');
  const isAmount = /^\d+(\.\d+)?$/.test(amountQuery);
  const matches: Order[] = [];
  let collection = search.customerId
    ? db.orders.where('customerId').equals(search.customerId).reverse()
    : db.orders.orderBy('createdAt').reverse();
  if (search.from || search.to) {
    collection = collection.filter((o) => (!search.from || o.createdAt >= search.from) && (!search.to || o.createdAt <= search.to));
  }
  // Walks newest first and stops at `limit`; a search no bill matches reads the whole table once.
  await collection
    .until(() => matches.length >= limit)
    .each((order) => {
      if (!q) {
        matches.push(order);
        return;
      }
      const total = Math.abs(order.totalAmount);
      const hit =
        order.id.slice(-8).toLowerCase().includes(q) ||
        (order.billNo || '').toLowerCase().includes(q) ||
        (order.clientName || '').toLowerCase().includes(q) ||
        (order.clientPhone || '').toLowerCase().includes(q) ||
        (!!order.customerId && (customerNames.get(order.customerId) || '').includes(q)) ||
        (isAmount && (String(Math.round(total)) === amountQuery || total.toFixed(2).startsWith(amountQuery)));
      if (hit) matches.push(order);
    });
  return noted(matches);
}

/** Writes bills' rows straight to the local database (changes from the cloud for any age of bill). */
export async function saveHistoryRows(rows: Partial<HistoryBundle>): Promise<void> {
  await db.transaction('rw', db.orders, db.orderItems, db.orderEditLogs, async () => {
    if (rows.orders?.length) await db.orders.bulkPut(rows.orders);
    if (rows.orderItems?.length) await db.orderItems.bulkPut(rows.orderItems);
    if (rows.orderEditLogs?.length) await db.orderEditLogs.bulkPut(rows.orderEditLogs);
  });
}

/** Removes rows from the local database (explicit deletions only, never because memory trimmed them). */
export async function deleteHistoryRows(ids: { orders?: string[]; orderItems?: string[]; orderEditLogs?: string[] }): Promise<void> {
  await db.transaction('rw', db.orders, db.orderItems, db.orderEditLogs, async () => {
    if (ids.orders?.length) await db.orders.bulkDelete(ids.orders);
    if (ids.orderItems?.length) await db.orderItems.bulkDelete(ids.orderItems);
    if (ids.orderEditLogs?.length) await db.orderEditLogs.bulkDelete(ids.orderEditLogs);
  });
}

const CHUNK = 5000;
const yieldToUi = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export interface ReplaceHistoryOptions {
  /** Rows that must not be removed even though the cloud copy lacks them (saved here meanwhile). */
  isProtected?: (table: 'orders' | 'orderItems', id: string) => boolean;
  /** Whether the cloud copy has bill history (false: the table is missing, leave it alone). */
  logs?: boolean;
  /**
   * Bills made at or after this time (ISO) are never removed: they were saved here while the cloud
   * copy was being fetched or written, so the copy can't know them. Items go with their bill.
   */
  protectNewerThan?: string;
  /** Rows not to overwrite with the cloud's version (changed here since the copy was fetched). */
  skipWrite?: (table: 'orders' | 'orderItems', id: string) => boolean;
}

/**
 * Makes the local bills and lines exactly the cloud copy (first download, or an admin repair):
 * everything is written and rows the cloud no longer has are removed. Bill history entries are only
 * ever added (an entry kept only on this PC is uploaded later, never deleted). In chunks, so the
 * till stays usable meanwhile.
 */
export async function replaceHistory(cloud: HistoryBundle, options: ReplaceHistoryOptions = {}): Promise<void> {
  const { isProtected, logs = true, protectNewerThan, skipWrite } = options;
  const keepOf = (rows: Array<{ id: string }>) => new Set<string>(rows.map((r) => r.id));
  const sweep = async (table: 'orders' | 'orderItems', rows: Array<{ id: string }>) => {
    const dbTable = table === 'orders' ? db.orders : db.orderItems;
    const keep = keepOf(rows);
    let stale = ((await dbTable.toCollection().primaryKeys()) as string[]).filter(
      (id) => !keep.has(id) && !isProtected?.(table, id)
    );
    if (protectNewerThan && stale.length > 0) {
      // Looked up right here, after the slow part: a bill saved a moment ago must survive.
      const recent = new Set((await db.orders.where('createdAt').aboveOrEqual(protectNewerThan).primaryKeys()) as string[]);
      if (table === 'orders') {
        stale = stale.filter((id) => !recent.has(id));
      } else {
        const kept: string[] = [];
        for (let i = 0; i < stale.length; i += CHUNK) {
          const ids = stale.slice(i, i + CHUNK);
          const lines = await db.orderItems.bulkGet(ids);
          ids.forEach((id, n) => {
            const line = lines[n];
            if (!line || !recent.has(line.orderId)) kept.push(id);
          });
        }
        stale = kept;
      }
    }
    for (let i = 0; i < stale.length; i += CHUNK) await dbTable.bulkDelete(stale.slice(i, i + CHUNK));
  };
  const write = async <R extends { id: string }>(
    table: 'orders' | 'orderItems',
    put: (rows: R[]) => Promise<unknown>,
    rows: R[]
  ) => {
    for (let i = 0; i < rows.length; i += CHUNK) {
      await put(rows.slice(i, i + CHUNK).filter((r) => !skipWrite?.(table, r.id)));
      await yieldToUi();
    }
  };
  await sweep('orders', cloud.orders);
  await write('orders', (r) => db.orders.bulkPut(r), cloud.orders);
  await sweep('orderItems', cloud.orderItems);
  await write('orderItems', (r) => db.orderItems.bulkPut(r), cloud.orderItems);
  if (logs) {
    for (let i = 0; i < cloud.orderEditLogs.length; i += CHUNK) {
      await db.orderEditLogs.bulkPut(cloud.orderEditLogs.slice(i, i + CHUNK));
      await yieldToUi();
    }
  }
}

/** Orders newer than the cut-off, or ones memory already holds (so an open bill keeps updating). */
export function splitByWindow(
  orders: readonly Order[],
  cutoff: string,
  inMemory: ReadonlySet<string>
): { keep: Order[]; older: Order[] } {
  const keep: Order[] = [];
  const older: Order[] = [];
  for (const o of orders) (o.createdAt >= cutoff || inMemory.has(o.id) ? keep : older).push(o);
  return { keep, older };
}
