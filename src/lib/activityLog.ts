import type { ActivityAction, ActivityEntry } from '@/types/pos';

/** Plain-words names of the actions, for the Activity report. */
export const ACTIVITY_LABELS: Record<ActivityAction, string> = {
  bill_cancelled: 'Bill cancelled',
  bill_edited: 'Bill edited',
  exchange_created: 'Exchange / return',
  expired_stock_sold: 'Expired stock sold',
  customer_deleted: 'Customer deleted',
  ledger_edited: 'Customer ledger edited',
  ledger_credit_added: 'Customer credit entry added',
  ledger_deleted: 'Customer ledger entry deleted',
  supplier_deleted: 'Supplier deleted',
  purchase_edited: 'Supplier entry edited',
  purchase_deleted: 'Supplier entry deleted',
  products_deleted: 'Products deleted',
  products_imported: 'Products imported from a file',
  customers_imported: 'Customers imported from a file',
  price_changed: 'Price / cost changed',
  stock_adjusted: 'Stock changed by hand',
  batch_edited: 'Batch edited',
  stock_written_off: 'Stock written off',
  stock_returned: 'Stock returned to supplier',
  settings_changed: 'Settings changed',
  sync_change_discarded: 'Unsent change discarded',
};

export const ACTIVITY_ACTIONS = Object.keys(ACTIVITY_LABELS) as ActivityAction[];

/** The database row for an entry (table activity_log). */
export const activityRow = (e: ActivityEntry) => ({
  id: e.id,
  at: e.at,
  user_id: e.userId,
  user_name: e.userName,
  role: e.role,
  action: e.action,
  entity: e.entity,
  entity_id: e.entityId ?? null,
  summary: e.summary,
  details: e.details ?? null,
  till_id: e.tillId ?? null,
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows come back untyped from Supabase
export const mapActivityRow = (r: any): ActivityEntry => ({
  id: r.id,
  at: r.at,
  userId: r.user_id ?? '',
  userName: r.user_name ?? '',
  role: r.role ?? '',
  action: r.action,
  entity: r.entity ?? '',
  entityId: r.entity_id ?? undefined,
  summary: r.summary ?? '',
  details: r.details ?? undefined,
  tillId: r.till_id ?? undefined,
});

export interface ActivityFilter {
  userId?: string;
  action?: ActivityAction;
}

/** Entries from this PC and the cloud as one list: each once, newest first, filtered. */
export function mergeActivity(
  local: ActivityEntry[],
  cloud: ActivityEntry[],
  filter: ActivityFilter = {}
): ActivityEntry[] {
  const byId = new Map<string, ActivityEntry>();
  for (const e of [...local, ...cloud]) byId.set(e.id, e);
  return [...byId.values()]
    .filter((e) => (!filter.userId || e.userId === filter.userId) && (!filter.action || e.action === filter.action))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || (a.id < b.id ? 1 : -1));
}

/** Rupees for a log line: "Rs 1,250" (paisa only when there are some). */
export function rs(amount: number): string {
  const fixed = Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
  return `Rs ${Number(fixed).toLocaleString('en-PK', { maximumFractionDigits: 2 })}`;
}
