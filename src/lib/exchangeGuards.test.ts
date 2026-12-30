import { describe, expect, it } from 'vitest';
import { cancelBlockReason, editBlockReason, exchangeBlockReason, getActiveExchanges } from './exchange';
import { cancellationDays, buildSalesProfitReport } from './reports';
import type { Order, OrderEditLog } from '@/types/pos';

const order = (o: Partial<Order>): Order =>
  ({ id: 'o1', createdAt: '2026-05-01T10:00:00.000Z', status: 'completed', paymentMethod: 'cash', totalAmount: 100, taxAmount: 0, subtotal: 100, discountAmount: 0, ...o }) as Order;

describe('bill guards', () => {
  const bill = order({ id: 'b1' });
  const exchange = order({ id: 'x1', originalOrderId: 'b1', createdAt: '2026-05-02T10:00:00.000Z' });

  it('a bill with a standing exchange cannot be edited or cancelled', () => {
    expect(getActiveExchanges('b1', [bill, exchange])).toHaveLength(1);
    expect(editBlockReason(bill, [bill, exchange])).toMatch(/Cancel the exchange first/);
    expect(cancelBlockReason(bill, [bill, exchange])).toMatch(/Cancel the exchange first/);
  });

  it('once the exchange is cancelled the bill is free again', () => {
    const gone = { ...exchange, status: 'refunded' as const };
    expect(editBlockReason(bill, [bill, gone])).toBeNull();
    expect(cancelBlockReason(bill, [bill, gone])).toBeNull();
  });

  it('cancelled bills and exchanges cannot be returned against or edited', () => {
    expect(exchangeBlockReason({ ...bill, status: 'refunded' })).toMatch(/cancelled/);
    expect(exchangeBlockReason(exchange)).toMatch(/is an exchange/);
    expect(editBlockReason(exchange, [bill, exchange])).toMatch(/exchange cannot be edited/);
  });
});

describe('cancelled bills by the day they were cancelled', () => {
  const log = (orderId: string, editedAt: string, changesSummary: string): OrderEditLog =>
    ({ id: orderId + editedAt, orderId, editedBy: 'x', editedAt, changesSummary, previousOrder: {}, previousItems: [] });

  it('uses the last cancel entry and ignores plain edits', () => {
    const days = cancellationDays([
      log('o1', '2026-05-05T09:00:00.000Z', 'Bill edited.'),
      log('o1', '2026-05-06T09:00:00.000Z', 'Bill cancelled.'),
    ]);
    expect(days.get('o1')).toBe('2026-05-06');
  });

  it('a bill made on the 1st and cancelled on the 6th counts on the 6th', () => {
    const base = {
      orders: [order({ id: 'o1', status: 'refunded' })],
      orderItems: [],
      products: [],
      categories: [],
      customerTransactions: [],
      orderEditLogs: [log('o1', '2026-05-06T09:00:00.000Z', 'Bill cancelled.')],
    };
    const first = buildSalesProfitReport({ ...base, range: { from: '2026-05-01', to: '2026-05-01' } });
    const sixth = buildSalesProfitReport({ ...base, range: { from: '2026-05-06', to: '2026-05-06' } });
    expect(first.cancelledOrders).toBe(0);
    expect(sixth.cancelledOrders).toBe(1);
  });

  it('falls back to the bill date when no log exists', () => {
    const r = buildSalesProfitReport({
      orders: [order({ id: 'o1', status: 'refunded' })],
      orderItems: [], products: [], categories: [], customerTransactions: [],
      range: { from: '2026-05-01', to: '2026-05-01' },
    });
    expect(r.cancelledOrders).toBe(1);
  });
});
