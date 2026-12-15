import type { Order, PayMethod, PaymentPart } from '@/types/pos';

const round2 = (n: number) => Math.round(n * 100) / 100;

export const METHOD_LABELS: Record<PayMethod, string> = { cash: 'Cash', card: 'Card', transfer: 'Transfer', credit: 'Credit' };

type PaidOrder = Pick<Order, 'paymentMethod' | 'totalAmount'> & Partial<Pick<Order, 'payments' | 'transferType' | 'transactionId'>>;

export const isSplit = (order: Pick<Order, 'paymentMethod'>) => order.paymentMethod === 'split';

/**
 * How a bill was paid, as parts. An ordinary bill is one part for the whole total; a split bill is
 * the parts it was saved with. Money questions (drawer cash, khata, card and transfer totals) are
 * answered from these, so a split bill counts once in each of the ways it was paid.
 */
export function paymentParts(order: PaidOrder): PaymentPart[] {
  if (order.paymentMethod === 'split') return order.payments ?? [];
  return [{ method: order.paymentMethod, amount: order.totalAmount, transferType: order.transferType, transactionId: order.transactionId }];
}

/** What a bill took by one way of paying (negative on an exchange that gave money back). */
export function amountPaidBy(order: PaidOrder, method: PayMethod): number {
  let sum = 0;
  for (const p of paymentParts(order)) if (p.method === method) sum += p.amount;
  return round2(sum);
}

/** "Cash Rs 500 + Card Rs 300" for a split bill, "Cash" for an ordinary one. */
export function paymentSummary(order: PaidOrder, money: (n: number) => string = (n) => `Rs ${n.toLocaleString('en-PK')}`): string {
  if (order.paymentMethod !== 'split') {
    const m = order.paymentMethod.charAt(0).toUpperCase() + order.paymentMethod.slice(1);
    return order.transferType ? `${m} (${order.transferType})` : m;
  }
  return paymentParts(order)
    .map((p) => `${METHOD_LABELS[p.method]}${p.transferType ? ` (${p.transferType})` : ''} ${money(p.amount)}`)
    .join(' + ');
}

/** The card fee inside a card part that is charged `amount` in all, at `ratePercent` on top of the goods. */
export function cardFeeInside(amount: number, ratePercent: number): number {
  if (!(ratePercent > 0) || !(amount > 0)) return 0;
  return round2((amount * ratePercent) / (100 + ratePercent));
}

/**
 * Checks the parts typed for a split bill against its total. Returns what is wrong, or null.
 * Rules: 2 or more parts, each a different way of paying, whole rupees above zero, adding up to the
 * total; a credit part needs a customer; a transfer part needs its transaction id.
 */
export function splitProblem(parts: PaymentPart[], total: number, hasCustomer: boolean): string | null {
  if (parts.length < 2) return 'A split bill needs at least two ways of paying.';
  if (new Set(parts.map((p) => p.method)).size !== parts.length) return 'Use each way of paying once.';
  for (const p of parts) {
    if (!Number.isFinite(p.amount) || p.amount <= 0 || !Number.isInteger(p.amount)) {
      return `${METHOD_LABELS[p.method]}: enter a whole-rupee amount above 0.`;
    }
    if (p.method === 'transfer' && !p.transactionId?.trim()) return 'Transfer: enter the transaction id.';
  }
  const sum = parts.reduce((s, p) => s + p.amount, 0);
  if (sum !== total) return `The parts add up to Rs ${sum.toLocaleString('en-PK')}, but the bill is Rs ${total.toLocaleString('en-PK')}.`;
  if (parts.some((p) => p.method === 'credit') && !hasCustomer) return 'The credit part needs a customer.';
  return null;
}

/**
 * The lines a receipt prints under "Payment: SPLIT": one per way of paying, then the cash handed
 * over and the change when there was a cash part. Empty for an ordinary bill.
 */
export function splitReceiptRows(
  order: PaidOrder & Partial<Pick<Order, 'amountTendered' | 'changeGiven'>>,
  money: (n: number) => string
): Array<[string, string]> {
  if (order.paymentMethod !== 'split') return [];
  const rows: Array<[string, string]> = [];
  for (const p of paymentParts(order)) {
    rows.push([`${METHOD_LABELS[p.method]}${p.transferType ? ` (${p.transferType})` : ''}`, money(p.amount)]);
    if (p.transactionId) rows.push(['TID', p.transactionId]);
  }
  if (order.amountTendered && amountPaidBy(order, 'cash') > 0) {
    rows.push(['Cash given', money(order.amountTendered)]);
    rows.push(['Change', money(order.changeGiven || 0)]);
  }
  return rows;
}

export const SPLIT_ORDER: PayMethod[] = ['cash', 'card', 'transfer', 'credit'];

/**
 * The amount `method` must take for the parts to add up to the bill, given what the other ways of
 * paying already take. `totalFor(cardAmount)` is the bill total when the card part is that amount
 * (the card fee depends on it). Worked out by stepping: when the card is the part being filled its
 * own fee moves the total a little, so a few rounds settle it. Never below zero.
 */
export function balanceFor(
  method: PayMethod,
  amounts: Partial<Record<PayMethod, number>>,
  totalFor: (cardAmount: number) => number
): number {
  const others = SPLIT_ORDER.filter((m) => m !== method).reduce((s, m) => s + (amounts[m] || 0), 0);
  let current = Math.max(0, amounts[method] || 0);
  for (let i = 0; i < 8; i++) {
    const card = method === 'card' ? current : amounts.card || 0;
    const remaining = totalFor(card) - others - current;
    if (remaining === 0) break;
    current = Math.max(0, current + remaining);
  }
  return current;
}
