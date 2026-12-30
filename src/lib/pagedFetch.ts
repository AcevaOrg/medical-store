/*
 * Reads a whole table page by page, by id.
 *
 * The old way asked for "rows 1000-1999" (an offset). If another PC saved a sale between two
 * requests, every later row shifted by one: one row was read twice and another was never read.
 * Reading "the next 1000 rows after the last id I have" is not affected by rows added meanwhile,
 * and rows are collected by id, so a repeated row can never appear twice.
 */

export interface PageRequest {
  /** Return rows with an id greater than this (null: from the start), ordered by id, at most `limit`. */
  afterId: string | null;
  limit: number;
}

export interface PageResult<T> {
  rows: T[];
}

export type PageFetcher<T> = (request: PageRequest) => Promise<PageResult<T>>;

export const PAGE_SIZE = 1000;

/**
 * Collects every row of a table. It stops only on an empty page: a short page does not mean the
 * end (the server may return fewer rows per request than asked), and a row count taken at the
 * start is not trusted either (rows saved meanwhile would make it stop one row early). The price
 * is one small extra request per table.
 */
export async function fetchAllById<T extends { id: string }>(
  fetchPage: PageFetcher<T>,
  pageSize = PAGE_SIZE
): Promise<T[]> {
  const byId = new Map<string, T>();
  let afterId: string | null = null;
  for (;;) {
    const { rows } = await fetchPage({ afterId, limit: pageSize });
    if (rows.length === 0) break;
    for (const row of rows) byId.set(row.id, row);
    const lastId = rows[rows.length - 1].id;
    // The cursor must move, or this would never end. Only "same id again" is checked: the server
    // orders ids by the database's rules, which can differ from JavaScript's string order.
    if (afterId !== null && lastId === afterId) break;
    afterId = lastId;
  }
  return [...byId.values()];
}

/**
 * Newest first by a timestamp column (rows without one go last), the id breaking ties. Done here
 * after reading, because paging needs the order to be by id.
 */
export function sortNewestFirst<T extends { id: string }>(rows: T[], column = 'created_at'): T[] {
  const keyed = rows.map((row) => {
    const time = Date.parse(String((row as Record<string, unknown>)[column] ?? ''));
    return { row, time: Number.isNaN(time) ? -Infinity : time };
  });
  keyed.sort((a, b) => (b.time === a.time ? (a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0) : b.time - a.time));
  return keyed.map((entry) => entry.row);
}
