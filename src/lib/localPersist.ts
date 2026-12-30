import type { Table } from 'dexie';

/*
 * Keeps a local (IndexedDB) table in step with a list held in memory by writing only the rows that
 * changed. Saving used to clear a table and write every row again after each change, so a single
 * sale rewrote every bill, bill line, product and batch ever recorded, and got slower every month.
 *
 * Rows are compared by identity: an update replaces a row with a new object and leaves every other
 * row as the same object (`list.map((r) => (r.id === id ? { ...r, ...changes } : r))`), so a row
 * that is the same object as the saved one cannot have changed. Rows must therefore never be
 * edited in place.
 */

export interface RowDiff<T> {
  /** Rows to write: new rows and rows replaced by a new object. */
  changed: T[];
  /** Ids of rows no longer in the list. */
  removed: string[];
}

/**
 * What differs between two versions of a list. Rows still shared at the start and end of both
 * lists (the usual case: one row added, changed or removed) are skipped with a plain pointer
 * comparison; only what is left in the middle is looked up by id. Ids must be unique per list.
 */
export function diffRows<T extends { id: string }>(prev: readonly T[], next: readonly T[]): RowDiff<T> {
  if (prev === next) return { changed: [], removed: [] };

  let start = 0;
  const shortest = Math.min(prev.length, next.length);
  while (start < shortest && prev[start] === next[start]) start++;
  let prevEnd = prev.length;
  let nextEnd = next.length;
  while (prevEnd > start && nextEnd > start && prev[prevEnd - 1] === next[nextEnd - 1]) {
    prevEnd--;
    nextEnd--;
  }
  if (prevEnd === start && nextEnd === start) return { changed: [], removed: [] };

  const prevById = new Map<string, T>();
  for (let i = start; i < prevEnd; i++) prevById.set(prev[i].id, prev[i]);
  const nextIds = new Set<string>();
  const changed: T[] = [];
  for (let i = start; i < nextEnd; i++) {
    nextIds.add(next[i].id);
    if (prevById.get(next[i].id) !== next[i]) changed.push(next[i]);
  }
  const removed: string[] = [];
  for (const id of prevById.keys()) if (!nextIds.has(id)) removed.push(id);
  return { changed, removed };
}

/** Where a writer puts rows. Dexie in the app (dexieRowStore); anything in tests. */
export interface RowStore<T> {
  /** Makes the table hold exactly these rows. */
  replaceAll(rows: readonly T[]): Promise<void>;
  /** Writes `changed` and deletes `removedIds`, all or nothing. */
  apply(changed: readonly T[], removedIds: readonly string[]): Promise<void>;
}

export function dexieRowStore<T extends { id: string }>(table: Table<T, string>): RowStore<T> {
  return {
    replaceAll: (rows) =>
      table.db.transaction('rw', table, async () => {
        await table.clear();
        await table.bulkPut(rows as T[]);
      }),
    apply: (changed, removedIds) =>
      table.db.transaction('rw', table, async () => {
        if (removedIds.length > 0) await table.bulkDelete(removedIds as string[]);
        if (changed.length > 0) await table.bulkPut(changed as T[]);
      }),
  };
}

/**
 * For tables memory only holds PART of (old bills): rows that leave memory must stay in the local
 * database, so this store never deletes and never clears. Removing rows on purpose is done
 * separately (lib/history deleteHistoryRows).
 */
export function dexiePutOnlyStore<T extends { id: string }>(table: Table<T, string>): RowStore<T> {
  const put = async (rows: readonly T[]) => {
    if (rows.length > 0) await table.bulkPut(rows as T[]);
  };
  return { replaceAll: put, apply: (changed) => put(changed) };
}

export interface TableWriter<T> {
  /** Saves the latest list. Returns at once; the write happens in the background. */
  save(rows: readonly T[]): void;
  /** Tells the writer the table already holds exactly these rows (e.g. just loaded from it). */
  prime(rows: readonly T[]): void;
  /** Resolves when everything handed to `save` so far has been written (or has failed). */
  idle(): Promise<void>;
  /** Whether the table now holds exactly the latest list handed to `save` or `prime`. */
  isSynced(): boolean;
}

export interface TableWriterOptions {
  /** Called after a write fails (it is also logged), e.g. to keep a copy somewhere else. */
  onError?: (error: unknown) => void;
}

/**
 * One writer per table. At most one write runs at a time; saves made meanwhile are folded into
 * one, so a burst of changes costs one small write. Until `prime` is called the first save
 * replaces the whole table, so rows left over from an earlier session can't linger.
 *
 * A failed write is logged and not forgotten: the next save sends everything that changed since
 * the last write that worked.
 */
export function createTableWriter<T extends { id: string }>(
  store: RowStore<T>,
  label = 'table',
  options: TableWriterOptions = {}
): TableWriter<T> {
  let saved: readonly T[] | null = null;
  /** The latest list handed in, whether or not it has been written yet. */
  let latest: readonly T[] | null = null;
  let pending: readonly T[] | null = null;
  let running = false;
  let current: Promise<void> = Promise.resolve();

  const drain = async () => {
    running = true;
    try {
      while (pending) {
        const next = pending;
        pending = null;
        try {
          if (saved === null) {
            await store.replaceAll(next);
          } else {
            const { changed, removed } = diffRows(saved, next);
            if (changed.length > 0 || removed.length > 0) await store.apply(changed, removed);
          }
          saved = next;
        } catch (error) {
          console.error(`Failed to save ${label} to the local database:`, error);
          // `saved` is left as it was, so the next save retries these rows.
          try {
            options.onError?.(error);
          } catch (callbackError) {
            console.error(`Handling the ${label} save failure also failed:`, callbackError);
          }
        }
      }
    } finally {
      // No await between the last check of `pending` and here, so a save can't slip in unnoticed.
      running = false;
    }
  };

  return {
    save(rows) {
      latest = rows;
      pending = rows;
      if (!running) current = drain();
    },
    prime(rows) {
      saved = rows;
      latest = rows;
    },
    idle: () => current,
    isSynced: () => !running && pending === null && saved !== null && saved === latest,
  };
}
