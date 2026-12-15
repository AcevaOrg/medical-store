import { describe, expect, it } from 'vitest';
import { createStableActions } from './storeSlices';
import type { StoreContextType } from './StoreContext';

const fake = (label: string) =>
  ({ products: [label], addToCart: (n: number) => `${label}:${n}`, clearCart: () => label }) as unknown as StoreContextType;

describe('createStableActions', () => {
  it('keeps one identity but always calls the newest store code', () => {
    const latest = { current: fake('first') };
    const actions = createStableActions(latest.current, latest);
    const add = actions.addToCart;
    expect((add as unknown as (n: number) => string)(1)).toBe('first:1');
    latest.current = fake('second');
    expect(actions.addToCart).toBe(add);
    expect((add as unknown as (n: number) => string)(2)).toBe('second:2');
  });

  it('contains only functions, not data', () => {
    const latest = { current: fake('x') };
    const actions = createStableActions(latest.current, latest) as unknown as Record<string, unknown>;
    expect(Object.keys(actions).sort()).toEqual(['addToCart', 'clearCart']);
  });
});
