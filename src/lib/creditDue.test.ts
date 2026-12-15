import { describe, expect, it } from 'vitest';
import { creditRemainingByOrder, openCreditEntries } from './reports';
import type { CustomerTransaction } from '@/types/pos';

let n = 0;
const tx = (o: Partial<CustomerTransaction>): CustomerTransaction =>
  ({ id: `t${n++}`, customerId: 'c1', type: 'credit', amount: 100, description: '', createdAt: `2026-05-0${1 + (n % 9)}T10:00:00.000Z`, ...o }) as CustomerTransaction;

describe('credit still owed, bill by bill', () => {
  it('a payment pays the oldest bill first', () => {
    const owed = creditRemainingByOrder([
      tx({ orderId: 'a', amount: 100, createdAt: '2026-05-01T10:00:00.000Z' }),
      tx({ orderId: 'b', amount: 200, createdAt: '2026-05-02T10:00:00.000Z' }),
      tx({ type: 'payment', amount: 150, description: 'Cash', createdAt: '2026-05-03T10:00:00.000Z' }),
    ]);
    expect(owed.get('a') ?? 0).toBe(0);
    expect(owed.get('b')).toBe(150);
  });

  it('a reversal comes off its own bill, not the oldest one, and is no payment', () => {
    const open = openCreditEntries([
      tx({ orderId: 'a', amount: 100, createdAt: '2026-05-01T10:00:00.000Z' }),
      tx({ orderId: 'b', amount: 200, createdAt: '2026-05-02T10:00:00.000Z' }),
      tx({ type: 'payment', orderId: 'b', amount: 200, description: 'Credit reversal - bill cancelled', createdAt: '2026-05-03T10:00:00.000Z' }),
    ]);
    expect(open).toEqual([{ orderId: 'a', day: '2026-05-01', remaining: 100 }]);
  });

  it('a negative reversal (exchange that cost more on account) adds credit to that bill', () => {
    const owed = creditRemainingByOrder([
      tx({ orderId: 'a', amount: 100, createdAt: '2026-05-01T10:00:00.000Z' }),
      tx({ type: 'payment', orderId: 'a', amount: -40, description: 'Credit reversal - exchange', createdAt: '2026-05-02T10:00:00.000Z' }),
    ]);
    expect(owed.get('a')).toBe(140);
  });

  it('keeps customers apart', () => {
    const owed = creditRemainingByOrder([
      tx({ customerId: 'c1', orderId: 'a', amount: 100 }),
      tx({ customerId: 'c2', orderId: 'b', amount: 50 }),
      tx({ customerId: 'c2', type: 'payment', amount: 50, description: 'Cash' }),
    ]);
    expect(owed.get('a')).toBe(100);
    expect(owed.get('b') ?? 0).toBe(0);
  });
});
