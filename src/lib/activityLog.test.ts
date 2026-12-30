import { describe, expect, it } from 'vitest';
import { activityRow, mapActivityRow, mergeActivity, rs, ACTIVITY_ACTIONS, ACTIVITY_LABELS } from './activityLog';
import type { ActivityEntry } from '@/types/pos';

const entry = (o: Partial<ActivityEntry>): ActivityEntry => ({
  id: 'a1',
  at: '2026-05-01T10:00:00.000Z',
  userId: 'u1',
  userName: 'Ali',
  role: 'cashier',
  action: 'bill_cancelled',
  entity: 'order',
  summary: 'Bill cancelled',
  ...o,
});

describe('activity log', () => {
  it('round-trips an entry through the database row', () => {
    const e = entry({ entityId: 'o1', details: { total: 100 } });
    expect(mapActivityRow(activityRow(e))).toEqual(e);
  });

  it('an entry without details or entity id becomes nulls and back to missing', () => {
    const row = activityRow(entry({}));
    expect(row.entity_id).toBeNull();
    expect(row.details).toBeNull();
    const back = mapActivityRow(row);
    expect(back.entityId).toBeUndefined();
    expect(back.details).toBeUndefined();
  });

  it('has a plain-words label for every action', () => {
    for (const a of ACTIVITY_ACTIONS) expect(ACTIVITY_LABELS[a].length).toBeGreaterThan(0);
  });

  it('merges this PC and the cloud, each entry once, newest first', () => {
    const a = entry({ id: 'a', at: '2026-05-01T10:00:00.000Z' });
    const b = entry({ id: 'b', at: '2026-05-01T12:00:00.000Z' });
    const c = entry({ id: 'c', at: '2026-05-01T11:00:00.000Z' });
    // Same id on both sides (uploaded already); the database writes timestamps in another format.
    const aCloud = entry({ id: 'a', at: '2026-05-01T10:00:00+00:00' });
    const merged = mergeActivity([a, b], [aCloud, c]);
    expect(merged.map((e) => e.id)).toEqual(['b', 'c', 'a']);
  });

  it('filters by person and by action', () => {
    const rows = [
      entry({ id: '1', userId: 'u1', action: 'bill_cancelled' }),
      entry({ id: '2', userId: 'u2', action: 'bill_cancelled' }),
      entry({ id: '3', userId: 'u1', action: 'customer_deleted' }),
    ];
    expect(mergeActivity(rows, [], { userId: 'u1' }).map((e) => e.id).sort()).toEqual(['1', '3']);
    expect(mergeActivity(rows, [], { action: 'bill_cancelled' }).map((e) => e.id).sort()).toEqual(['1', '2']);
    expect(mergeActivity(rows, [], { userId: 'u1', action: 'customer_deleted' }).map((e) => e.id)).toEqual(['3']);
  });

  it('formats rupees', () => {
    expect(rs(1250)).toBe('Rs 1,250');
    expect(rs(10.5)).toBe('Rs 10.5');
    expect(rs(0)).toBe('Rs 0');
  });
});
