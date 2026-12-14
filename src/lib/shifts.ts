import type { CashMovement, CashShift, CustomerTransaction, Order, ShiftSummary } from '@/types/pos';

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Pakistani notes counted at check-out, largest first. Coins and anything else go in "coins". */
export const DENOMINATIONS = [5000, 1000, 500, 100, 50, 20, 10] as const;

/** Total of a note count such as { "5000": 2, "100": 7, coins: 35 }. */
export function denominationTotal(counts: Record<string, number>): number {
  let total = 0;
  for (const [key, count] of Object.entries(counts)) {
    const n = Number(count);
    if (!Number.isFinite(n) || n <= 0) continue;
    total += key === 'coins' ? n : Number(key) * n;
  }
  return round2(total);
}

/** The cash a bill put in the drawer as it stands now (negative = handed back). 0 for cancelled bills. */
export function cashOfOrder(order: Pick<Order, 'paymentMethod' | 'status' | 'totalAmount'>): number {
  return order.paymentMethod === 'cash' && order.status !== 'refunded' ? order.totalAmount : 0;
}

/** Timestamps from the database and from this PC are written differently, so compare them as times. */
const time = (iso: string) => Date.parse(iso);

/** Whether a bill was made by the shift's cashier between its check-in and check-out. */
export function isOrderInShift(order: Pick<Order, 'cashierId' | 'createdAt'>, shift: CashShift): boolean {
  if (order.cashierId !== shift.userId) return false;
  const at = time(order.createdAt);
  return at >= time(shift.openedAt) && (!shift.closedAt || at <= time(shift.closedAt));
}

/** The user's open shift (the newest one, if two were opened on different PCs while offline). */
export function findOpenShift(shifts: CashShift[], userId: string | undefined): CashShift | undefined {
  if (!userId) return undefined;
  return shifts
    .filter((s) => s.userId === userId && !s.closedAt)
    .sort((a, b) => time(b.openedAt) - time(a.openedAt))[0];
}

/** An open shift whose live figures already include this bill (then a change to it needs no cash entry). */
export function openShiftWithOrder(shifts: CashShift[], order: Pick<Order, 'cashierId' | 'createdAt'>): CashShift | undefined {
  return shifts.find((s) => !s.closedAt && isOrderInShift(order, s));
}

/**
 * Works out a shift's cash. Bills count as they are now (an edited or cancelled bill counts as
 * edited/cancelled), and an udhaar payment as its ledger entry is now. Use the saved summary for a
 * closed shift instead; this is for open shifts and for the figures saved at check-out.
 */
export function summarizeShift(
  shift: CashShift,
  data: { orders: Order[]; movements: CashMovement[]; customerTransactions: CustomerTransaction[] }
): ShiftSummary {
  const s: ShiftSummary = {
    billCount: 0,
    exchangeCount: 0,
    cashSales: 0,
    cashRefunds: 0,
    cardSales: 0,
    transferSales: 0,
    creditSales: 0,
    customerPayments: 0,
    cashIn: 0,
    cashOut: 0,
    earlierBillsCash: 0,
    expectedCash: 0,
  };

  for (const order of data.orders) {
    if (order.status === 'refunded' || !isOrderInShift(order, shift)) continue;
    if (order.originalOrderId) s.exchangeCount += 1;
    else s.billCount += 1;
    const total = order.totalAmount;
    switch (order.paymentMethod) {
      case 'cash':
        if (total >= 0) s.cashSales += total;
        else s.cashRefunds += -total;
        break;
      case 'card':
        s.cardSales += total;
        break;
      case 'transfer':
        s.transferSales += total;
        break;
      case 'credit':
        s.creditSales += total;
        break;
    }
  }

  const transactions = new Map(data.customerTransactions.map((t) => [t.id, t]));
  for (const m of data.movements) {
    if (m.shiftId !== shift.id) continue;
    if (m.kind === 'customer_payment') {
      // Only what is still a cash payment counts: an entry deleted or changed to card adds nothing.
      const t = m.customerTransactionId ? transactions.get(m.customerTransactionId) : undefined;
      if (t && t.type === 'payment' && t.paymentMethod === 'cash') s.customerPayments += t.amount;
    } else if (m.kind === 'bill_adjustment') {
      s.earlierBillsCash += m.type === 'in' ? m.amount : -m.amount;
    } else if (m.type === 'in') {
      s.cashIn += m.amount;
    } else {
      s.cashOut += m.amount;
    }
  }

  const money = [
    'cashSales', 'cashRefunds', 'cardSales', 'transferSales', 'creditSales',
    'customerPayments', 'cashIn', 'cashOut', 'earlierBillsCash',
  ] as const;
  for (const key of money) s[key] = round2(s[key]);

  s.expectedCash = round2(
    shift.openingCash + s.cashSales - s.cashRefunds + s.customerPayments + s.cashIn - s.cashOut + s.earlierBillsCash
  );
  return s;
}

/**
 * The cloud copy of the shifts merged with this PC's. Shifts are never deleted and only ever go
 * from open to closed, so a shift kept only here (not uploaded yet) stays, and a shift this PC has
 * closed is never turned back into an open one by an older cloud copy.
 */
export function mergeCloudShifts(cloud: CashShift[], local: CashShift[]): CashShift[] {
  const localById = new Map(local.map((s) => [s.id, s]));
  const merged = cloud.map((c) => {
    const mine = localById.get(c.id);
    return mine && mine.closedAt && !c.closedAt ? mine : c;
  });
  const cloudIds = new Set(cloud.map((s) => s.id));
  return [...merged, ...local.filter((s) => !cloudIds.has(s.id))];
}

/** Cash entries are never changed or deleted: everything from both copies. */
export function mergeCloudMovements(cloud: CashMovement[], local: CashMovement[]): CashMovement[] {
  const cloudIds = new Set(cloud.map((m) => m.id));
  return [...cloud, ...local.filter((m) => !cloudIds.has(m.id))];
}

/** Plain-text day-close slip for WhatsApp or copying. `money` formats an amount. */
export function shiftReportText(
  shift: CashShift,
  summary: ShiftSummary,
  storeName: string,
  money: (amount: number) => string
): string {
  const when = (iso: string) => new Date(iso).toLocaleString('en-PK', { dateStyle: 'medium', timeStyle: 'short' });
  const lines = [
    `*${storeName || 'Store'} - Shift Report*`,
    `Cashier: ${shift.userName}`,
    `Check-in: ${when(shift.openedAt)}`,
    shift.closedAt ? `Check-out: ${when(shift.closedAt)}` : 'Check-out: still open',
    '',
    `Bills: ${summary.billCount}${summary.exchangeCount ? ` (+${summary.exchangeCount} exchanges)` : ''}`,
    `Cash sales: ${money(summary.cashSales)}`,
    `Card: ${money(summary.cardSales)}`,
    `Bank/wallet transfer: ${money(summary.transferSales)}`,
    `Udhaar (credit): ${money(summary.creditSales)}`,
    '',
    '*Cash drawer*',
    `Opening cash: ${money(shift.openingCash)}`,
    `+ Cash sales: ${money(summary.cashSales)}`,
  ];
  if (summary.cashRefunds) lines.push(`- Refunds: ${money(summary.cashRefunds)}`);
  if (summary.customerPayments) lines.push(`+ Udhaar received: ${money(summary.customerPayments)}`);
  if (summary.cashIn) lines.push(`+ Cash in: ${money(summary.cashIn)}`);
  if (summary.cashOut) lines.push(`- Cash out: ${money(summary.cashOut)}`);
  if (summary.earlierBillsCash) {
    lines.push(`${summary.earlierBillsCash > 0 ? '+' : '-'} Older bills changed: ${money(Math.abs(summary.earlierBillsCash))}`);
  }
  lines.push(`*Expected: ${money(summary.expectedCash)}*`);
  if (shift.countedCash !== undefined) {
    const diff = shift.difference ?? round2(shift.countedCash - summary.expectedCash);
    lines.push(`*Counted: ${money(shift.countedCash)}*`);
    lines.push(
      Math.abs(diff) < 0.5 ? '*Cash matched*' : `*${diff < 0 ? 'Short' : 'Over'}: ${money(Math.abs(diff))}*`
    );
  }
  if (shift.closingNote) lines.push(`Note: ${shift.closingNote}`);
  return lines.join('\n');
}
