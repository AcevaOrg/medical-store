/*
 * A store code is how one installer connects to any client's database: it holds the project address
 * and the project's public key (the same two values that used to be built into the app). It is not a
 * staff login; staff still sign in with their own accounts, and the database only answers signed-in
 * staff. Made by Aceva with scripts/make-store-code.cjs.
 */

export interface CloudConfig {
  url: string;
  anonKey: string;
}

export const STORE_CODE_PREFIX = 'MSP1-';

const toBase64Url = (text: string) => btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromBase64Url = (text: string) => atob(text.replace(/-/g, '+').replace(/_/g, '/'));

export function encodeStoreCode(config: CloudConfig): string {
  return STORE_CODE_PREFIX + toBase64Url(JSON.stringify({ u: config.url, k: config.anonKey }));
}

/** `config` is set when ok, `error` (in plain words) when not. */
export interface StoreCodeResult {
  ok: boolean;
  config?: CloudConfig;
  error?: string;
}

/** Reads a code typed or pasted by a person: spaces and line breaks are ignored. */
export function decodeStoreCode(input: string): StoreCodeResult {
  const code = input.replace(/\s+/g, '');
  if (!code) return { ok: false, error: 'Enter the store code.' };
  if (!code.startsWith(STORE_CODE_PREFIX)) return { ok: false, error: 'This is not a store code. It starts with ' + STORE_CODE_PREFIX };
  let parsed: { u?: unknown; k?: unknown };
  try {
    parsed = JSON.parse(fromBase64Url(code.slice(STORE_CODE_PREFIX.length)));
  } catch {
    return { ok: false, error: 'The code looks incomplete. Copy all of it and try again.' };
  }
  const url = typeof parsed.u === 'string' ? parsed.u.trim().replace(/\/+$/, '') : '';
  const anonKey = typeof parsed.k === 'string' ? parsed.k.trim() : '';
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') throw new Error('not https');
  } catch {
    return { ok: false, error: 'The code does not hold a valid database address.' };
  }
  if (anonKey.length < 20 || /\s/.test(anonKey)) return { ok: false, error: 'The code does not hold a valid key.' };
  return { ok: true, config: { url, anonKey } };
}
