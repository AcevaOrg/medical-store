import { describe, expect, it } from 'vitest';
import {
  checkOfflineVerifier,
  clearOfflineVerifier,
  loadOfflineVerifier,
  makeOfflineVerifier,
  saveOfflineVerifier,
  storedSessionUserId,
} from '@/lib/offlineLogin';

/** A small in-memory stand-in for localStorage. */
function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
    key: (i: number) => [...data.keys()][i] ?? null,
    get length() {
      return data.size;
    },
    dump: () => [...data.values()].join('\n'),
  };
}

describe('offline sign-in verifier', () => {
  it('accepts the same email (any case) and password, and nothing else', async () => {
    const v = await makeOfflineVerifier('u1', 'Owner@Shop.pk', 'secret-123');
    expect(await checkOfflineVerifier(v, 'owner@shop.pk', 'secret-123')).toBe(true);
    expect(await checkOfflineVerifier(v, ' OWNER@SHOP.PK ', 'secret-123')).toBe(true);
    expect(await checkOfflineVerifier(v, 'owner@shop.pk', 'secret-124')).toBe(false);
    expect(await checkOfflineVerifier(v, 'owner@shop.pk', '')).toBe(false);
    expect(await checkOfflineVerifier(v, 'cashier@shop.pk', 'secret-123')).toBe(false);
  });

  it('never stores the password, and salts every verifier', async () => {
    const store = memoryStorage();
    const a = await makeOfflineVerifier('u1', 'owner@shop.pk', 'secret-123');
    const b = await makeOfflineVerifier('u1', 'owner@shop.pk', 'secret-123');
    expect(a.hash).not.toBe(b.hash);
    saveOfflineVerifier(a, store);
    expect(store.dump()).not.toContain('secret-123');
    expect(loadOfflineVerifier(store)).toEqual(a);
    clearOfflineVerifier(store);
    expect(loadOfflineVerifier(store)).toBeNull();
  });

  it('ignores a damaged saved verifier', async () => {
    expect(loadOfflineVerifier(memoryStorage({ pos_offline_login_v1: '{not json' }))).toBeNull();
    expect(loadOfflineVerifier(memoryStorage({ pos_offline_login_v1: '{"userId":"u1"}' }))).toBeNull();
  });
});

describe('storedSessionUserId', () => {
  const jwt = (sub: string) => `x.${btoa(JSON.stringify({ sub })).replace(/=+$/, '')}.y`;

  it('reads the user of the saved Supabase session', () => {
    const store = memoryStorage({
      other: 'x',
      'sb-abc-auth-token': JSON.stringify({ access_token: jwt('u1'), refresh_token: 'r', user: { id: 'u1' } }),
    });
    expect(storedSessionUserId(store)).toBe('u1');
  });

  it('falls back to the token subject when the user is not saved with it', () => {
    const store = memoryStorage({ 'sb-abc-auth-token': JSON.stringify({ access_token: jwt('u2'), refresh_token: 'r' }) });
    expect(storedSessionUserId(store)).toBe('u2');
  });

  it('is null without a usable session', () => {
    expect(storedSessionUserId(memoryStorage())).toBeNull();
    expect(storedSessionUserId(memoryStorage({ 'sb-abc-auth-token': 'null' }))).toBeNull();
    expect(storedSessionUserId(memoryStorage({ 'sb-abc-auth-token': JSON.stringify({ user: { id: 'u1' } }) }))).toBeNull();
  });
});
