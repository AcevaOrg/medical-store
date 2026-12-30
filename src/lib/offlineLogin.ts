/*
 * Sign-in without internet. Every start of the app asks for the password, and checking a password
 * needs the server. So that a shop can still open during an internet outage, the last person who
 * signed in on this PC while online can sign in again offline: their typed password is checked
 * against a salted PBKDF2 hash saved at that online sign-in. The password itself is never stored.
 */

const VERIFIER_KEY = 'pos_offline_login_v1';
const ITERATIONS = 150_000;

export interface OfflineVerifier {
  userId: string;
  email: string;
  /** Base64 salt and PBKDF2-SHA-256 hash. */
  salt: string;
  hash: string;
  iterations: number;
}

type ReadStorage = Pick<Storage, 'getItem'>;
type WriteStorage = Pick<Storage, 'setItem'>;
type RemoveStorage = Pick<Storage, 'removeItem'>;

const safeStorage = (): Storage | null => {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
};

const normalizeEmail = (email: string) => email.trim().toLowerCase();

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return toBase64(new Uint8Array(bits));
}

/** The verifier to save after a successful online sign-in. */
export async function makeOfflineVerifier(userId: string, email: string, password: string): Promise<OfflineVerifier> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return {
    userId,
    email: normalizeEmail(email),
    salt: toBase64(salt),
    hash: await derive(password, salt, ITERATIONS),
    iterations: ITERATIONS,
  };
}

/** True when the email and password are the ones the verifier was made from. */
export async function checkOfflineVerifier(verifier: OfflineVerifier, email: string, password: string): Promise<boolean> {
  if (normalizeEmail(email) !== verifier.email) return false;
  try {
    const hash = await derive(password, fromBase64(verifier.salt), verifier.iterations);
    // Compare every character so the time taken does not depend on where the first difference is.
    let diff = hash.length ^ verifier.hash.length;
    for (let i = 0; i < Math.max(hash.length, verifier.hash.length); i++) {
      diff |= (hash.charCodeAt(i) || 0) ^ (verifier.hash.charCodeAt(i) || 0);
    }
    return diff === 0;
  } catch {
    return false;
  }
}

export function saveOfflineVerifier(verifier: OfflineVerifier, storage: WriteStorage | null = safeStorage()): void {
  try {
    storage?.setItem(VERIFIER_KEY, JSON.stringify(verifier));
  } catch { /* storage full or blocked: offline sign-in is just not available */ }
}

export function loadOfflineVerifier(storage: ReadStorage | null = safeStorage()): OfflineVerifier | null {
  try {
    const raw = storage?.getItem(VERIFIER_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<OfflineVerifier>;
    return v && v.userId && v.email && v.salt && v.hash && v.iterations ? (v as OfflineVerifier) : null;
  } catch {
    return null;
  }
}

export function clearOfflineVerifier(storage: RemoveStorage | null = safeStorage()): void {
  try {
    storage?.removeItem(VERIFIER_KEY);
  } catch { /* ignore */ }
}

/**
 * The user id of the Supabase session saved on this PC (key `sb-<project>-auth-token`), or null.
 * Offline sign-in needs it: that session is what uploads the offline sales once the internet is back.
 */
export function storedSessionUserId(storage: Pick<Storage, 'getItem' | 'key' | 'length'> | null = safeStorage()): string | null {
  if (!storage) return null;
  try {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key || !key.startsWith('sb-') || !key.endsWith('-auth-token')) continue;
      const session = JSON.parse(storage.getItem(key) || 'null') as
        | { user?: { id?: string }; access_token?: string; refresh_token?: string }
        | null;
      if (!session?.refresh_token) continue;
      if (session.user?.id) return session.user.id;
      // Fall back to the token's subject when the user is not stored with the session.
      const payload = session.access_token?.split('.')[1];
      if (payload) {
        const sub = (JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: string }).sub;
        if (sub) return sub;
      }
    }
  } catch { /* unreadable session: no offline sign-in */ }
  return null;
}
