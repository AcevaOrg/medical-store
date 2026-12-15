import { describe, expect, it } from 'vitest';
import { decodeStoreCode, encodeStoreCode } from '@/lib/storeCode';
import { loadSavedConnection, saveConnection } from '@/lib/runtimeConfig';

const config = { url: 'https://abcd1234.supabase.co', anonKey: 'sb_publishable_abcdefghijklmnopqrstuvwxyz' };

describe('store code', () => {
  it('round-trips, ignoring spaces and line breaks from pasting', () => {
    const code = encodeStoreCode(config);
    expect(decodeStoreCode(code)).toEqual({ ok: true, config });
    const wrapped = code.replace(/(.{20})/g, '$1\n ');
    expect(decodeStoreCode(`  ${wrapped}  `)).toEqual({ ok: true, config });
  });

  it('removes a trailing slash from the address', () => {
    const result = decodeStoreCode(encodeStoreCode({ ...config, url: config.url + '/' }));
    expect(result).toEqual({ ok: true, config });
  });

  it('explains what is wrong', () => {
    expect(decodeStoreCode('').ok).toBe(false);
    expect(decodeStoreCode('hello')).toMatchObject({ ok: false, error: expect.stringContaining('MSP1-') });
    expect(decodeStoreCode('MSP1-@@@')).toMatchObject({ ok: false });
    expect(decodeStoreCode(encodeStoreCode({ ...config, url: 'http://insecure.example' }))).toMatchObject({ ok: false });
    expect(decodeStoreCode(encodeStoreCode({ ...config, anonKey: 'short' }))).toMatchObject({ ok: false });
  });
});

describe('saved connection', () => {
  it('is kept and read back', () => {
    const data = new Map<string, string>();
    const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
    expect(loadSavedConnection(storage)).toBeNull();
    saveConnection(config, storage);
    expect(loadSavedConnection(storage)).toEqual(config);
    data.set('pos:connection', '{broken');
    expect(loadSavedConnection(storage)).toBeNull();
  });
});
