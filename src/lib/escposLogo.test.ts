import { describe, expect, it } from 'vitest';
import { rasterBytes } from '@/lib/escposLogo';

describe('rasterBytes', () => {
  it('writes the picture header and sets a bit for every dark pixel', () => {
    // 10 x 2: first row black-white-black..., second row all white
    const gray = new Uint8Array(20).fill(255);
    gray[0] = 0;
    gray[9] = 0;
    const bytes = rasterBytes(gray, 10, 2);
    expect(Array.from(bytes.slice(0, 8))).toEqual([0x1d, 0x76, 0x30, 0x00, 2, 0, 2, 0]);
    expect(bytes.length).toBe(8 + 2 * 2);
    expect(bytes[8]).toBe(0b10000000); // x = 0
    expect(bytes[9]).toBe(0b01000000); // x = 9 -> second byte, bit 1
    expect(bytes[10]).toBe(0);
    expect(bytes[11]).toBe(0);
  });
});
