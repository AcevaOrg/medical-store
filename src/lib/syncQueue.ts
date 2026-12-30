/*
 * The queue of changes waiting to be uploaded to the cloud. It is kept in the local database, one
 * row per change. localStorage held it as one text blob that was rewritten on every change and
 * could not grow past about 5 MB, so a long time offline could fill it up.
 */

export interface QueuedOp {
  id: string;
  createdAt: string;
  /** Order within one session: several changes made in the same millisecond keep their order. */
  seq?: number;
}

let counter = 0;
/** A number above every `seq` handed out so far in this session. */
export const nextSeq = () => ++counter;

/**
 * The queue at start-up, from up to three places:
 *  - `stored`: what the local database held from the last session;
 *  - `emergencyCopy`: the copy in localStorage (written by older versions, or by this one when the
 *    local database refused a write);
 *  - `madeWhileLoading`: changes made after the app opened but before the above was read.
 *
 * Every change appears once (a change that is in several places keeps the stored copy, which has
 * the latest retry count) and the queue is oldest first, so uploads still happen in the order the
 * changes were made. Changes are only ever added here, never dropped: uploading one twice is
 * harmless, losing one is not.
 */
export function mergeQueues<T extends QueuedOp>(
  stored: readonly T[],
  emergencyCopy: readonly T[],
  madeWhileLoading: readonly T[]
): T[] {
  const seen = new Map<string, { op: T; index: number }>();
  let index = 0;
  for (const source of [stored, madeWhileLoading, emergencyCopy]) {
    for (const op of source) {
      if (!seen.has(op.id)) seen.set(op.id, { op, index: index++ });
    }
  }
  return [...seen.values()]
    .sort(
      (a, b) =>
        (a.op.createdAt || '').localeCompare(b.op.createdAt || '') ||
        (a.op.seq ?? -1) - (b.op.seq ?? -1) ||
        a.index - b.index
    )
    .map((entry) => entry.op);
}

export interface QueueRestoreIO<T extends QueuedOp> {
  /** Reads the queue saved in the local database. */
  readStored(): Promise<T[]>;
  /** Reads the emergency copy in localStorage (empty when there is none). */
  readEmergencyCopy(): T[];
  /** Changes queued so far this session. Read once, at the moment of merging. */
  queuedSoFar(): T[];
  /**
   * Makes the merged queue the live one and starts saving changes to it. Called once, with no
   * waiting between reading the lists above and this call. `stored` is null when the database
   * could not be read: then nothing may be written to it (that would replace what is in there).
   */
  publish(merged: T[], stored: T[] | null): void;
  /** Waits for the merged queue to be written; true when it is now safely in the database. */
  savedToDatabase(): Promise<boolean>;
  clearEmergencyCopy(): void;
}

/**
 * Brings the saved queue back at start-up. The order matters: the queue is read and merged with
 * anything queued meanwhile in one step, nothing is saved before that, and the emergency copy is
 * only deleted after the same changes are safely in the database.
 */
export async function restoreQueue<T extends QueuedOp>(io: QueueRestoreIO<T>): Promise<T[]> {
  let stored: T[] | null = null;
  try {
    stored = await io.readStored();
  } catch (error) {
    console.error('Could not read the upload queue from the local database:', error);
  }
  // No await between here and `publish`: nothing can be queued in between.
  const merged = mergeQueues(stored ?? [], io.readEmergencyCopy(), io.queuedSoFar());
  io.publish(merged, stored);
  if (stored !== null && (await io.savedToDatabase())) io.clearEmergencyCopy();
  return merged;
}
