import { describe, expect, it } from 'vitest';
import {
  applyCustomerLedger,
  customerPaymentCharges,
  customerTxEffect,
  editedCustomerTransaction,
  isCreditReversal,
  parseAmount,
  supplierEntryEffect,
} from './ledger';
import type { Customer, CustomerTransaction } from '@/types/pos';

const customer = { id: 'c1', totalCredit: 1000, totalPaid: 400, balance: 600 } as Customer;
const tx = (o: Partial<CustomerTransaction>): CustomerTransaction =>
  ({ id: 't1', customerId: 'c1', type: 'payment', amount: 100, description: 'Payment', createdAt: '2026-05-01T10:00:00.000Z', ...o }) as CustomerTransaction;

describe('customer ledger', () => {
  it('a credit sale adds to credit; a payment adds to paid', () => {
    expect(customerTxEffect({ type: 'credit', amount: 50, description: '' })).toEqual({ credit: 50, paid: 0 });
    expect(customerTxEffect({ type: 'payment', amount: 50, description: 'Cash' })).toEqual({ credit: 0, paid: 50 });
  });

  it('a credit reversal takes credit off instead of counting as a payment', () => {
    const rev = { type: 'payment' as const, amount: 70, description: 'Credit reversal (bill cancelled)' };
    expect(isCreditReversal(rev)).toBe(true);
    expect(customerTxEffect(rev)).toEqual({ credit: -70, paid: 0 });
  });

  it('applies removals and additions, keeping balance = credit - paid', () => {
    const next = applyCustomerLedger(customer, {
      removed: [{ type: 'payment', amount: 100, description: 'old' }],
      added: [{ type: 'payment', amount: 250.5, description: 'new' }],
    });
    expect(next.totalPaid).toBe(550.5);
    expect(next.balance).toBe(449.5);
  });

  it('parses typed amounts strictly', () => {
    expect(parseAmount(' 12.5 ')).toBe(12.5);
    expect(parseAmount('')).toBeNull();
    expect(parseAmount('0')).toBeNull();
    expect(parseAmount('-5')).toBeNull();
    expect(parseAmount('1.234')).toBeNull();
    expect(parseAmount('abc')).toBeNull();
  });

  it('card payments add the fee on top; cash has none', () => {
    expect(customerPaymentCharges(1000, 'card', 2).totalCharged).toBe(1020);
    expect(customerPaymentCharges(1000, 'cash', 2).totalCharged).toBe(1000);
  });

  it('editing a payment from cash to card works out the fee with today\'s rate', () => {
    const { next, dbUpdates } = editedCustomerTransaction(tx({ paymentMethod: 'cash' }), { paymentMethod: 'card' }, 3);
    expect(next.cardFeeAmount).toBe(3);
    expect(next.totalCharged).toBe(103);
    expect(dbUpdates.payment_method).toBe('card');
  });

  it('an edit that changes nothing sends nothing', () => {
    const { dbUpdates } = editedCustomerTransaction(tx({ paymentMethod: 'cash' }), {}, 0);
    expect(dbUpdates).toEqual({});
  });
});

describe('supplier ledger', () => {
  it('positive entries are purchases, negative are payments', () => {
    expect(supplierEntryEffect({ amount: 500 })).toEqual({ purchased: 500, paid: 0 });
    expect(supplierEntryEffect({ amount: -200 })).toEqual({ purchased: 0, paid: 200 });
  });
});
