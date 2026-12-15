import type { Table } from 'dexie';
import { db } from '@/db/db';

/**
 * Backup and restore of the local database (desktop app only).
 * A backup is a gzip file of JSON lines: one header line, then one line per row. Rows are read
 * and sent in chunks, with a pause between chunks, so a big shop never freezes the till.
 */
export const BACKUP_FORMAT = 'medstore-backup';
export const CHUNK_ROWS = 5000;
const LINES_PER_FLUSH = 1000;

export interface BackupHeader {
  format: typeof BACKUP_FORMAT;
  version: 1;
  createdAt: string;
  tables: string[];
}

export interface BackupRowLine {
  t: string;
  r: unknown;
}

export const headerLine = (tables: string[], now = new Date()): string =>
  JSON.stringify({ format: BACKUP_FORMAT, version: 1, createdAt: now.toISOString(), tables } satisfies BackupHeader) + '\n';

export const rowLine = (table: string, row: unknown): string => JSON.stringify({ t: table, r: row }) + '\n';

/** Parses a backup's lines into rows grouped by table. Throws if it is not a backup of this app. */
export function parseBackup(
  lines: string[],
  knownTables: string[]
): { header: BackupHeader; rows: Map<string, unknown[]> } {
  if (lines.length === 0) throw new Error('The backup file is empty.');
  let header: BackupHeader;
  try {
    header = JSON.parse(lines[0]);
  } catch {
    throw new Error('This is not a backup file.');
  }
  if (header.format !== BACKUP_FORMAT || header.version !== 1 || !Array.isArray(header.tables)) {
    throw new Error('This is not a backup file from this app.');
  }
  const known = new Set(knownTables);
  const rows = new Map<string, unknown[]>();
  for (const t of header.tables) if (known.has(t)) rows.set(t, []);
  for (let i = 1; i < lines.length; i++) {
    let parsed: BackupRowLine;
    try {
      parsed = JSON.parse(lines[i]);
    } catch {
      throw new Error(`The backup is damaged (line ${i + 1}). Nothing was changed.`);
    }
    const list = rows.get(parsed.t);
    if (list) list.push(parsed.r);
  }
  return { header, rows };
}

/** Tables that hold the shop's data (not the notes about syncing). */
const dataTables = () => (db.tables as Table<unknown, unknown>[]).filter((t) => t.name !== 'syncMeta');

const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export const backupsAvailable = () => typeof window !== 'undefined' && !!window.posBackup;

let running: Promise<{ name: string; bytes: number; rows: number }> | null = null;

/** Writes a backup file now. Only one runs at a time; a second call waits for the first. */
export function runBackup(kind: 'daily' | 'manual' | 'before-restore' | 'before-cloud'): Promise<{ name: string; bytes: number; rows: number }> {
  if (!window.posBackup) return Promise.reject(new Error('Backups work in the desktop app only.'));
  if (running) return running;
  const api = window.posBackup;
  running = (async () => {
    const id = await api.begin(kind);
    try {
      const tables = dataTables();
      await api.chunk(id, headerLine(tables.map((t) => t.name)));
      let total = 0;
      for (const table of tables) {
        const key = table.schema.primKey.keyPath as string;
        let last: unknown = undefined;
        for (;;) {
          const batch: unknown[] =
            last === undefined
              ? await table.orderBy(key).limit(CHUNK_ROWS).toArray()
              : await table.where(key).above(last).limit(CHUNK_ROWS).toArray();
          if (batch.length === 0) break;
          let text = '';
          for (let i = 0; i < batch.length; i++) {
            text += rowLine(table.name, batch[i]);
            if ((i + 1) % LINES_PER_FLUSH === 0) {
              await api.chunk(id, text);
              text = '';
            }
          }
          if (text) await api.chunk(id, text);
          total += batch.length;
          last = (batch[batch.length - 1] as Record<string, unknown>)[key];
          if (batch.length < CHUNK_ROWS) break;
          await pause();
        }
      }
      const done = await api.end(id);
      localStorage.setItem('pos:lastBackupAt', new Date().toISOString());
      return { ...done, rows: total };
    } catch (e) {
      await api.abort(id).catch(() => undefined);
      throw e;
    }
  })().finally(() => {
    running = null;
  });
  return running;
}

/** Replaces everything on this PC with a backup file. Call runBackup('before-restore') first. */
export async function restoreBackup(name: string): Promise<{ rows: number; createdAt: string }> {
  if (!window.posBackup) throw new Error('Backups work in the desktop app only.');
  const api = window.posBackup;
  const id = await api.readOpen(name);
  const lines: string[] = [];
  try {
    for (;;) {
      const part = await api.readLines(id, 2000);
      for (const l of part.lines) lines.push(l);
      if (part.done) break;
    }
  } finally {
    await api.readClose(id).catch(() => undefined);
  }

  const tables = dataTables();
  const { header, rows } = parseBackup(lines, tables.map((t) => t.name)); // all checked before anything changes
  let count = 0;
  await db.transaction('rw', [...tables, db.syncMeta], async () => {
    // The data is now as old as the backup: forget when the cloud was last read, so the next sync
    // downloads everything again instead of only what changed since.
    await db.syncMeta.clear();
    for (const table of tables) {
      const data = rows.get(table.name);
      if (!data) continue; // a table the backup does not have is left alone
      await table.clear();
      for (let i = 0; i < data.length; i += CHUNK_ROWS) await table.bulkPut(data.slice(i, i + CHUNK_ROWS));
      count += data.length;
    }
  });
  return { rows: count, createdAt: header.createdAt };
}

const DAY_MS = 20 * 60 * 60 * 1000;

/** True when the last backup is more than about a day old (or none was ever made). */
export function isBackupDue(now = Date.now()): boolean {
  const last = localStorage.getItem('pos:lastBackupAt');
  const at = last ? Date.parse(last) : NaN;
  return !Number.isFinite(at) || now - at > DAY_MS;
}
