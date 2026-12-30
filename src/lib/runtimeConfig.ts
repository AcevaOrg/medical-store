import type { CloudConfig } from '@/lib/storeCode';

/*
 * Where the cloud database is. A packaged app gets it from the store code entered at first run
 * (kept on this PC); a build made with VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY keeps using those.
 * With neither, the app is in demo mode, which only exists for development.
 */

const KEY = 'pos:connection';

const looksReal = (value: string | undefined): value is string => !!value && !/your[_-]/i.test(value);

/** The saved connection, if the store code was entered on this PC. */
export function loadSavedConnection(storage: Pick<Storage, 'getItem'> | null = safeStorage()): CloudConfig | null {
  try {
    const parsed = JSON.parse(storage?.getItem(KEY) ?? 'null') as Partial<CloudConfig> | null;
    return parsed?.url && parsed.anonKey ? { url: parsed.url, anonKey: parsed.anonKey } : null;
  } catch {
    return null;
  }
}

export function saveConnection(config: CloudConfig, storage: Pick<Storage, 'setItem'> | null = safeStorage()): void {
  storage?.setItem(KEY, JSON.stringify(config));
}

export function clearConnection(storage: Pick<Storage, 'removeItem'> | null = safeStorage()): void {
  storage?.removeItem(KEY);
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** The connection to use now: the saved store code, else the one built into this build, else none. */
export function getCloudConfig(): CloudConfig | null {
  const saved = loadSavedConnection();
  if (saved) return saved;
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  return looksReal(url) && looksReal(anonKey) ? { url, anonKey } : null;
}

/**
 * Whether this PC holds any shop data or unsent changes, in which case it must not be pointed at a
 * different database (its data would be sent to the wrong store).
 */
export async function hasLocalShopData(): Promise<boolean> {
  try {
    const { db } = await import('@/db/db');
    const [products, orders, queued] = await Promise.all([db.products.count(), db.orders.count(), db.syncQueue.count()]);
    return products + orders + queued > 0;
  } catch {
    return true; // can't tell: assume yes, the safe answer
  }
}
