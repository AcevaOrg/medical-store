import { describe, expect, it, vi } from 'vitest';

vi.mock('@/db/db', () => ({ db: {} }));

import { historyCutoff, isInMemoryWindow, splitByWindow, HISTORY_WINDOW_DAYS } from '@/lib/history';
import type { Order } from '@/types/pos';

const order = (id: string, createdAt: string) => ({ id, createdAt }) as Order;

describe('history window', () => {
  const now = Date.parse('2026-06-01T00:00:00.000Z');

  it('cuts off 90 days back', () => {
    expect(historyCutoff(now)).toBe(new Date(now - HISTORY_WINDOW_DAYS * 86_400_000).toISOString());
  });

  it('knows when a range is entirely in memory', () => {
    expect(isInMemoryWindow(new Date('2026-05-15T00:00:00Z'), now)).toBe(true);
    expect(isInMemoryWindow(new Date('2026-01-01T00:00:00Z'), now)).toBe(false);
    expect(isInMemoryWindow(null, now)).toBe(false);
  });

  it('keeps recent bills and bills memory already holds; older ones go to disk only', () => {
    const cutoff = historyCutoff(now);
    const { keep, older } = splitByWindow(
      [order('new', '2026-05-30T10:00:00.000Z'), order('held-old', '2025-01-01T00:00:00.000Z'), order('old', '2025-02-01T00:00:00.000Z')],
      cutoff,
      new Set(['held-old'])
    );
    expect(keep.map((o) => o.id)).toEqual(['new', 'held-old']);
    expect(older.map((o) => o.id)).toEqual(['old']);
  });
});
