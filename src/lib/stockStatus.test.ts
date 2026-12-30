import { describe, expect, it } from 'vitest';
import { stockLevel } from './stockStatus';

describe('stockLevel', () => {
  it('is out at zero or below', () => {
    expect(stockLevel(0, 10)).toBe('out');
    expect(stockLevel(-2, 10)).toBe('out');
  });
  it('is low up to and including the alert level', () => {
    expect(stockLevel(1, 10)).toBe('low');
    expect(stockLevel(10, 10)).toBe('low');
    expect(stockLevel(0.5, 1)).toBe('low');
  });
  it('is ok above the alert level', () => {
    expect(stockLevel(10.001, 10)).toBe('ok');
    expect(stockLevel(50, 10)).toBe('ok');
  });
});
