/*
 * A last check before the cloud copy replaces what is on this PC. If this PC holds a shop's worth
 * of products or bills and the cloud answers with none, or far fewer, the cloud is the one that is
 * wrong (a wrong project, an emptied table, a rule that hides rows), not the till. Applying it
 * would wipe the till, so it is refused and the sidebar says why.
 */

/** Tables that can never legitimately shrink to nothing. */
export const GUARDED_TABLES = ['products', 'orders', 'orderItems', 'customers', 'customerTransactions'] as const;
export type GuardedTable = (typeof GUARDED_TABLES)[number];

/** A table is only checked once this PC holds at least this many rows. */
export const MIN_LOCAL_ROWS = 20;

export interface SuspiciousTable {
  table: GuardedTable;
  local: number;
  cloud: number;
}

const LABELS: Record<GuardedTable, string> = {
  products: 'products',
  orders: 'bills',
  orderItems: 'bill lines',
  customers: 'customers',
  customerTransactions: 'customer ledger entries',
};

/** Tables where the cloud has none, or fewer than half, of the rows held on this PC. */
export function findSuspiciousTables(
  localCounts: Record<GuardedTable, number>,
  cloudCounts: Record<GuardedTable, number>
): SuspiciousTable[] {
  const found: SuspiciousTable[] = [];
  for (const table of GUARDED_TABLES) {
    const local = localCounts[table];
    const cloud = cloudCounts[table];
    if (local >= MIN_LOCAL_ROWS && cloud < local / 2) found.push({ table, local, cloud });
  }
  return found;
}

/** A sentence for the sidebar, or null when the cloud copy looks fine. */
export function describeRefusal(suspicious: SuspiciousTable[]): string | null {
  if (suspicious.length === 0) return null;
  const parts = suspicious.map(
    (s) => `${s.cloud === 0 ? 'no' : s.cloud} ${LABELS[s.table]} in the cloud (${s.local} on this PC)`
  );
  return `The cloud copy was not applied because it has ${parts.join(', ')}.`;
}
