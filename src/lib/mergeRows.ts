/*
 * Bringing a copy from the cloud into the lists the app holds. Replacing a list outright makes
 * every row a new object, so every screen redraws and every row is written to the local database
 * again even when nothing changed. Merging keeps this device's object for every row whose data is
 * the same, so only rows that really differ cause any work.
 */

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b || (a !== a && b !== b)) return true; // equal, or both NaN
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
    // Nested data (bill-line batches, a shift's summary, ...): compared by content.
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

/** Whether two rows hold the same data. A field that is missing counts the same as one set to undefined. */
export function sameRow(a: object, b: object): boolean {
  if (a === b) return true;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  for (const key in x) if (!sameValue(x[key], y[key])) return false;
  for (const key in y) if (!(key in x) && y[key] !== undefined) return false;
  return true;
}

/**
 * `incoming` (e.g. the cloud copy) as the new list, in its order, but with this device's own object
 * for every row that has the same data. Returns `current` itself when nothing at all differs, so
 * the caller can tell by identity that there is nothing to do.
 */
export function mergeRows<T extends { id: string }>(current: T[], incoming: T[]): T[] {
  if (current === incoming) return current;
  let byId: Map<string, T> | null = null;
  let identical = current.length === incoming.length;
  const merged: T[] = new Array(incoming.length);
  for (let i = 0; i < incoming.length; i++) {
    const row = incoming[i];
    // Usually the row is where it was; only look it up by id when it is not.
    let existing: T | undefined = current[i] !== undefined && current[i].id === row.id ? current[i] : undefined;
    if (existing === undefined) {
      if (byId === null) byId = new Map(current.map((r) => [r.id, r]));
      existing = byId.get(row.id);
    }
    const kept = existing !== undefined && sameRow(existing, row) ? existing : row;
    merged[i] = kept;
    if (identical && kept !== current[i]) identical = false;
  }
  return identical ? current : merged;
}
