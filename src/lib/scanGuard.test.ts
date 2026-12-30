import { describe, expect, it } from 'vitest';
import { createScanDetector } from './scanGuard';

/** Feeds a string one key at a time, `gap` ms apart, and returns what the last key reported. */
function type(detector: ReturnType<typeof createScanDetector>, keys: string[], start: number, gap: number, value = '') {
  let now = start;
  let result: ReturnType<typeof detector.feed> = null;
  for (const key of keys) {
    result = detector.feed(key, now, value);
    now += gap;
  }
  return result;
}

describe('createScanDetector', () => {
  it('recognises a fast burst of digits ending in Enter as a scan', () => {
    const d = createScanDetector();
    const result = type(d, [...'6281001234567', 'Enter'], 1000, 5, '12');
    expect(result).toEqual({ code: '6281001234567', before: '12' });
  });

  it('ignores a number typed by hand', () => {
    const d = createScanDetector();
    expect(type(d, [...'1500', 'Enter'], 1000, 200)).toBeNull();
  });

  it('ignores short fast bursts (a quick "250")', () => {
    const d = createScanDetector();
    expect(type(d, [...'250', 'Enter'], 1000, 10)).toBeNull();
  });

  it('ignores digits typed slowly even if there are many', () => {
    const d = createScanDetector();
    expect(type(d, [...'1234567', 'Enter'], 1000, 120)).toBeNull();
  });

  it('needs Enter right after the last digit', () => {
    const d = createScanDetector();
    type(d, [...'1234567'], 1000, 5);
    expect(d.feed('Enter', 1000 + 7 * 5 + 500, '')).toBeNull();
  });

  it('a letter in the middle ends the burst', () => {
    const d = createScanDetector();
    expect(type(d, ['1', '2', '3', 'a', '4', '5', 'Enter'], 1000, 5)).toBeNull();
  });

  it('two scans in a row are both found', () => {
    const d = createScanDetector();
    expect(type(d, [...'1111111', 'Enter'], 1000, 5)?.code).toBe('1111111');
    expect(type(d, [...'2222222', 'Enter'], 2000, 5)?.code).toBe('2222222');
  });

  it('Shift does not break a burst', () => {
    const d = createScanDetector();
    expect(type(d, ['1', '2', 'Shift', '3', '4', '5', '6', 'Enter'], 1000, 5)?.code).toBe('123456');
  });
});
