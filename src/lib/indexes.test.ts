import { describe, expect, it } from 'vitest';
import { itemsOfOrder, ordersOfCustomer, productById } from './indexes';
import type { Order, OrderItem, Product } from '@/types/pos';

const item = (id: string, orderId: string) => ({ id, orderId }) as OrderItem;

describe('indexes', () => {
  it('finds the lines of one bill in list order', () => {
    const items = [item('1', 'a'), item('2', 'b'), item('3', 'a')];
    expect(itemsOfOrder(items, 'a').map((i) => i.id)).toEqual(['1', '3']);
    expect(itemsOfOrder(items, 'zzz')).toEqual([]);
  });

  it('follows the list when it is replaced', () => {
    const first = [item('1', 'a')];
    expect(itemsOfOrder(first, 'a')).toHaveLength(1);
    const second = [...first, item('2', 'a')];
    expect(itemsOfOrder(second, 'a')).toHaveLength(2);
    expect(itemsOfOrder(first, 'a')).toHaveLength(1);
  });

  it('skips bills with no customer and finds products by id', () => {
    const orders = [{ id: 'o1', customerId: 'c1' }, { id: 'o2' }, { id: 'o3', customerId: '' }] as Order[];
    expect(ordersOfCustomer(orders, 'c1').map((o) => o.id)).toEqual(['o1']);
    const products = [{ id: 'p1', name: 'A' }, { id: 'p2', name: 'B' }] as Product[];
    expect(productById(products, 'p2')?.name).toBe('B');
    expect(productById(products, 'nope')).toBeUndefined();
  });
});
