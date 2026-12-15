import { describe, expect, it } from 'vitest';
import { hasValidPrecision, parseQuantity, quantityProblem, roundQty, stepWithinStock, sumQty } from './quantity';

describe('quantities', () => {
  it('rounds to 3 decimals so sums do not drift', () => {
    expect(0.1 + 0.2).not.toBe(0.3);
    expect(roundQty(0.1 + 0.2)).toBe(0.3);
    expect(sumQty([0.1, 0.2, 0.7])).toBe(1);
    expect(roundQty(1.23456)).toBe(1.235);
    expect(Object.is(roundQty(-0.0001), 0)).toBe(true);
  });

  it('checks precision and whole-unit products', () => {
    expect(hasValidPrecision(0.125)).toBe(true);
    expect(hasValidPrecision(0.1255)).toBe(false);
    expect(quantityProblem(2, false)).toBeNull();
    expect(quantityProblem(2.5, false)).toMatch(/whole units/);
    expect(quantityProblem(2.5, true)).toBeNull();
    expect(quantityProblem(0.0005, true)).toMatch(/3 decimals/);
    expect(quantityProblem(0, true)).toMatch(/above 0/);
    expect(quantityProblem(NaN, true)).toMatch(/above 0/);
  });

  it('reads typed quantities', () => {
    expect(parseQuantity('0.25', true)).toBe(0.25);
    expect(parseQuantity('.5', true)).toBe(0.5);
    expect(parseQuantity('0.25', false)).toBeNull();
    expect(parseQuantity('3', false)).toBe(3);
    expect(parseQuantity('abc', true)).toBeNull();
    expect(parseQuantity('-1', true)).toBeNull();
    expect(parseQuantity('', true)).toBeNull();
    expect(parseQuantity('1.2345', true)).toBeNull();
  });
});

describe('stepWithinStock', () => {
  it('lets the last fraction of a weight product be added', () => {
    expect(stepWithinStock(1, 0, 0.5, true)).toBe(0.5);
    expect(stepWithinStock(1, 0.5, 2, true)).toBe(1);
    expect(stepWithinStock(1, 2, 2, true)).toBe(0);
    expect(stepWithinStock(1, 0.1 + 0.2, 1, true)).toBe(0.7);
  });
  it('leaves whole-unit products to the normal stock check', () => {
    expect(stepWithinStock(1, 0, 0.5, false)).toBe(1);
  });
});
