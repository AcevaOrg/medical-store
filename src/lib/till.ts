/*
 * Which till (PC) this is. Made once per install and kept on this PC only: it is not a login and
 * not a secret, just a label saved on bills, shifts and cash entries so tills can be told apart.
 */

export interface TillInfo {
  /** Never changes for this install. */
  id: string;
  /** What staff call it, e.g. "Front counter". */
  name: string;
  /** Short code that starts bill numbers, e.g. "T1". */
  code: string;
}

export interface TillStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const KEY = 'pos:till';
const DEFAULT_NAME = 'Till 1';
const DEFAULT_CODE = 'T1';

/**
 * A new install's bill code comes from its id ("T4F2"), so two PCs that are never renamed still
 * print different bill numbers. Staff can set a friendlier code in Settings.
 */
export const defaultCode = (id: string): string => {
  const hex = id.replace(/^till-/, '').replace(/[^a-z0-9]/gi, '').toUpperCase();
  return `T${hex.slice(0, 3)}`.padEnd(4, '0');
};

const newId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto ? `till-${crypto.randomUUID()}` : `till-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** Letters and digits only, upper case, at most 6: it is printed in front of every bill number. */
export const cleanTillCode = (code: string): string => code.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 6);

function browserStorage(): TillStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

let cached: TillInfo | null = null;

/** This install's till, created on first use. */
export function getTill(storage: TillStorage | null = browserStorage()): TillInfo {
  if (storage === browserStorage() && cached) return cached;
  let info: TillInfo | null = null;
  try {
    const raw = storage?.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<TillInfo>;
      if (parsed.id) {
        info = {
          id: parsed.id,
          name: parsed.name?.trim() || DEFAULT_NAME,
          code: cleanTillCode(parsed.code ?? '') || DEFAULT_CODE,
        };
      }
    }
  } catch {
    info = null;
  }
  if (!info) {
    const id = newId();
    info = { id, name: DEFAULT_NAME, code: defaultCode(id) };
    try {
      storage?.setItem(KEY, JSON.stringify(info));
    } catch {
      /* no storage: the id lasts until the app closes */
    }
  }
  if (storage === browserStorage()) cached = info;
  return info;
}

/** Renames this till. The id stays. */
export function saveTill(update: { name: string; code: string }, storage: TillStorage | null = browserStorage()): TillInfo {
  const current = getTill(storage);
  const next: TillInfo = {
    id: current.id,
    name: update.name.trim() || DEFAULT_NAME,
    code: cleanTillCode(update.code) || DEFAULT_CODE,
  };
  try {
    storage?.setItem(KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  if (storage === browserStorage()) cached = next;
  return next;
}

// ---- Running bill numbers ----
// One counter per PC, kept in the same place as the till, so a new bill's number costs nothing (no
// look at old bills). Two PCs can't clash as long as their codes differ.

const SEQ_KEY = 'pos:billSeq';
const SEQ_WIDTH = 6;

const readSeq = (storage: TillStorage | null): number => {
  const n = Number(storage?.getItem(SEQ_KEY));
  return Number.isInteger(n) && n > 0 ? n : 0;
};

/** The next running bill number for this till, e.g. "T1-000124". */
export function nextBillNo(storage: TillStorage | null = browserStorage()): string {
  const next = readSeq(storage) + 1;
  try {
    storage?.setItem(SEQ_KEY, String(next));
  } catch {
    /* no storage: numbers still go up while the app is open, via the cache below */
  }
  return `${getTill(storage).code}-${String(next).padStart(SEQ_WIDTH, '0')}`;
}

/** The counter of a running number made with `code`, or null if it was made with another code. */
export function billSeqOf(billNo: string | undefined, code: string): number | null {
  const m = billNo ? /^([A-Z0-9]+)-(\d+)$/.exec(billNo) : null;
  return m && m[1] === code ? Number(m[2]) : null;
}

/**
 * Makes sure the counter is past every number this till already made (bills seen in the local
 * database), so clearing the app's saved settings can never make it hand out a number twice.
 */
export function catchUpBillSeq(billNos: Iterable<string | undefined>, storage: TillStorage | null = browserStorage()): void {
  const code = getTill(storage).code;
  let highest = readSeq(storage);
  for (const billNo of billNos) {
    const n = billSeqOf(billNo, code);
    if (n !== null && n > highest) highest = n;
  }
  if (highest > readSeq(storage)) {
    try {
      storage?.setItem(SEQ_KEY, String(highest));
    } catch {
      /* ignore */
    }
  }
}
