import { describe, expect, it, vi } from 'vitest';
import { mergeQueues, nextSeq, restoreQueue, type QueueRestoreIO } from '@/lib/syncQueue';

const op = (id: string, createdAt: string, extra: Record<string, unknown> = {}) => ({ id, createdAt, ...extra });
const ids = (ops: Array<{ id: string }>) => ops.map((o) => o.id);

describe('mergeQueues', () => {
  it('lists every change once, oldest first', () => {
    const stored = [op('b', '2026-01-01T10:00:02.000Z'), op('a', '2026-01-01T10:00:01.000Z')];
    const early = [op('c', '2026-01-01T10:00:09.000Z')];
    expect(ids(mergeQueues(stored, [], early))).toEqual(['a', 'b', 'c']);
  });

  it('keeps changes made in the same millisecond in the order they were made', () => {
    const t = '2026-01-01T10:00:00.000Z';
    const stored = [op('second', t, { seq: 2 }), op('first', t, { seq: 1 }), op('third', t, { seq: 3 })];
    expect(ids(mergeQueues(stored, [], []))).toEqual(['first', 'second', 'third']);
  });

  it('keeps the stored copy of a change that is also in the emergency copy', () => {
    const stored = [op('a', '2026-01-01T10:00:01.000Z', { retryCount: 4 })];
    const emergency = [op('a', '2026-01-01T10:00:01.000Z', { retryCount: 0 })];
    const merged = mergeQueues(stored, emergency, []);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ retryCount: 4 });
  });

  it('adds changes only the emergency copy has, in their place in time', () => {
    // The local database refused the write of "mid", so only the emergency copy holds it.
    const stored = [op('old', '2026-01-01T10:00:01.000Z'), op('new', '2026-01-01T10:00:09.000Z')];
    const emergency = [op('old', '2026-01-01T10:00:01.000Z'), op('mid', '2026-01-01T10:00:05.000Z')];
    expect(ids(mergeQueues(stored, emergency, []))).toEqual(['old', 'mid', 'new']);
  });

  it('takes an old-format queue (no seq) as it comes', () => {
    const legacy = [op('a', '2026-01-01T10:00:01.000Z'), op('b', '2026-01-01T10:00:01.000Z'), op('c', '2026-01-01T10:00:01.000Z')];
    expect(ids(mergeQueues([], legacy, []))).toEqual(['a', 'b', 'c']);
  });

  it('puts changes made while loading after the ones already waiting', () => {
    const stored = [op('waiting', '2026-01-01T09:00:00.000Z')];
    const early = [op('now', '2026-01-01T10:00:00.000Z', { seq: nextSeq() })];
    expect(ids(mergeQueues(stored, [], early))).toEqual(['waiting', 'now']);
  });

  it('copes with nothing at all', () => {
    expect(mergeQueues([], [], [])).toEqual([]);
  });

  it('hands out a higher seq each time', () => {
    const a = nextSeq();
    const b = nextSeq();
    expect(b).toBeGreaterThan(a);
  });
});

type Op = { id: string; createdAt: string; seq?: number };

/** A restore with everything recorded, so the order of events can be checked. */
function restoreHarness(opts: {
  stored?: Op[] | Error;
  emergency?: Op[];
  queued?: Op[];
  saved?: boolean;
  /** Runs while the stored queue is being read: changes made by the user meanwhile. */
  duringRead?: (queued: Op[]) => void;
}) {
  const log: string[] = [];
  const queued = [...(opts.queued ?? [])];
  let published: { merged: Op[]; stored: Op[] | null } | null = null;
  const io: QueueRestoreIO<Op> = {
    async readStored() {
      log.push('read stored');
      await Promise.resolve();
      opts.duringRead?.(queued);
      if (opts.stored instanceof Error) throw opts.stored;
      return opts.stored ?? [];
    },
    readEmergencyCopy: () => (log.push('read emergency'), opts.emergency ?? []),
    queuedSoFar: () => (log.push('read queued'), queued),
    publish(merged, stored) {
      log.push('publish');
      published = { merged, stored };
    },
    async savedToDatabase() {
      log.push('wait for save');
      return opts.saved ?? true;
    },
    clearEmergencyCopy: () => void log.push('clear emergency'),
  };
  return { io, log, published: () => published };
}

describe('restoreQueue', () => {
  const t1 = '2026-01-01T10:00:01.000Z';
  const t2 = '2026-01-01T10:00:02.000Z';
  const t3 = '2026-01-01T10:00:03.000Z';

  it('merges what is saved with what was queued meanwhile, then clears the emergency copy once saved', async () => {
    const h = restoreHarness({
      stored: [{ id: 'a', createdAt: t1 }],
      emergency: [{ id: 'b', createdAt: t2 }],
      queued: [{ id: 'c', createdAt: t3 }],
    });
    const merged = await restoreQueue(h.io);
    expect(ids(merged)).toEqual(['a', 'b', 'c']);
    expect(ids(h.published()!.merged)).toEqual(['a', 'b', 'c']);
    expect(h.published()!.stored).toEqual([{ id: 'a', createdAt: t1 }]);
    expect(h.log.at(-1)).toBe('clear emergency');
  });

  it('merges and publishes in one step, with nothing waited on between reading and publishing', async () => {
    const h = restoreHarness({ stored: [{ id: 'a', createdAt: t1 }] });
    await restoreQueue(h.io);
    expect(h.log).toEqual(['read stored', 'read emergency', 'read queued', 'publish', 'wait for save', 'clear emergency']);
  });

  it('keeps a change the user makes while the saved queue is still being read', async () => {
    const h = restoreHarness({
      stored: [{ id: 'old', createdAt: t1 }],
      duringRead: (queued) => queued.push({ id: 'sale-during-read', createdAt: t3 }),
    });
    const merged = await restoreQueue(h.io);
    expect(ids(merged)).toEqual(['old', 'sale-during-read']);
  });

  it('keeps the emergency copy when the changes are not safely in the database', async () => {
    const h = restoreHarness({ stored: [], emergency: [{ id: 'b', createdAt: t2 }], saved: false });
    const merged = await restoreQueue(h.io);
    expect(ids(merged)).toEqual(['b']);
    expect(h.log).not.toContain('clear emergency');
  });

  it('when the database cannot be read: still queues everything, never claims it is saved, keeps the copy', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const h = restoreHarness({
      stored: new Error('database is locked'),
      emergency: [{ id: 'b', createdAt: t2 }],
      queued: [{ id: 'c', createdAt: t3 }],
    });
    const merged = await restoreQueue(h.io);
    expect(ids(merged)).toEqual(['b', 'c']);
    expect(h.published()!.stored).toBeNull(); // tells the store not to write to the database
    expect(h.log).not.toContain('wait for save');
    expect(h.log).not.toContain('clear emergency');
    spy.mockRestore();
  });
});
