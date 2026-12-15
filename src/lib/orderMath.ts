import type { Order, OrderItem } from '@/types/pos';

const round2 = (n: number) => Math.round(n * 100) / 100;

/** How a discount was entered at the till: rupees ('fixed') or percent ('percentage'). */
export type DiscountType = 'fixed' | 'percentage';

/** Typed value with junk (blank, NaN, negative) read as no discount. */
const discountValue = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);

/**
 * Rupees taken off one cart line. A percent is of the line (unit price x quantity); a rupee
 * discount is per unit, so it scales with the quantity. Never more than the line is worth, so a
 * line can't go below zero however much is typed.
 */
export function lineDiscount(unitPrice: number, quantity: number, value: number, type: DiscountType): number {
  const v = discountValue(value);
  const lineTotal = unitPrice * quantity;
  if (lineTotal <= 0) return 0;
  const discount = type === 'percentage' ? (lineTotal * Math.min(v, 100)) / 100 : Math.min(v, unitPrice) * quantity;
  return round2(discount);
}

/**
 * Rupees taken off the whole bill (after item discounts): a percent of `subtotal`, or a rupee
 * amount. Never more than the subtotal, so the bill can't go below zero.
 */
export function billDiscount(subtotal: number, value: number, type: DiscountType): number {
  const v = discountValue(value);
  if (subtotal <= 0) return 0;
  const discount = type === 'percentage' ? (subtotal * Math.min(v, 100)) / 100 : Math.min(v, subtotal);
  return round2(discount);
}

/**
 * Rounds a rupee amount to a whole rupee, halves away from zero (a refund of 100.50 and a charge of
 * 100.50 round by the same rule). Never returns -0.
 */
export function roundToRupee(amount: number): number {
  const rounded = Math.sign(amount) * Math.round(Math.abs(amount));
  return rounded === 0 ? 0 : rounded;
}

/** A rounding amount for a receipt line, always with paisa so a small amount is not shown as 0: "+0.40". */
export function formatRounding(amount: number): string {
  return `${amount < 0 ? '-' : '+'}${Math.abs(amount).toFixed(2)}`;
}

export interface SaleLineInput {
  unitPrice: number;
  quantity: number;
  /** As typed at the till: rupees per unit, or a percent of the line (see `discountType`). */
  discountAmount: number;
  discountType: DiscountType;
}

export interface SaleTotals {
  /** Per input line, in order: rupees taken off that line. */
  itemDiscounts: number[];
  itemDiscountTotal: number;
  /** After item discounts, before the cart-wide discount (what `Order.subtotal` holds). */
  subtotal: number;
  /** Cart-wide discount in rupees. */
  globalDiscount: number;
  taxRate: number;
  taxAmount: number;
  cardFeeRate: number;
  cardFeeAmount: number;
  /** Added (or taken off) to make the total a whole rupee: total - exact. Between -0.5 and 0.5. */
  roundingAmount: number;
  /** What the customer pays: a whole number of rupees. */
  totalAmount: number;
}

/**
 * Every figure of a sale, from the cart lines. The single place a bill's total is worked out, so
 * the cart, the pay window, the saved bill, the receipt and the drawer all show the same number.
 * The total is rounded to a whole rupee and the difference is kept as `roundingAmount` so
 * subtotal - discount + tax + card fee + rounding = total, to the paisa.
 */
export function computeSaleTotals(args: {
  lines: SaleLineInput[];
  globalDiscount: number;
  globalDiscountType: DiscountType;
  taxRate: number;
  /** Percent; 0 unless the sale is paid by card. */
  cardFeeRate?: number;
  /**
   * A split bill: the fee is worked out on the card part alone (see cardFeeInside), so it is given
   * here instead of being a percentage of the whole bill.
   */
  cardFeeAmount?: number;
}): SaleTotals {
  const { lines, globalDiscount: globalDiscountValue, globalDiscountType, taxRate } = args;
  const itemDiscounts = lines.map((l) => lineDiscount(l.unitPrice, l.quantity, l.discountAmount, l.discountType));
  const itemDiscountTotal = round2(itemDiscounts.reduce((sum, d) => sum + d, 0));
  const gross = lines.reduce((sum, l) => sum + round2(l.unitPrice * l.quantity), 0);
  const subtotal = round2(gross - itemDiscountTotal);
  const globalDiscount = billDiscount(subtotal, globalDiscountValue, globalDiscountType);
  const taxable = round2(subtotal - globalDiscount);
  const taxAmount = round2((taxable * taxRate) / 100);
  const base = round2(taxable + taxAmount);
  const cardFeeRate = args.cardFeeRate && args.cardFeeRate > 0 ? args.cardFeeRate : 0;
  const cardFeeAmount =
    args.cardFeeAmount !== undefined ? round2(Math.max(0, args.cardFeeAmount)) : cardFeeRate > 0 ? round2((base * cardFeeRate) / 100) : 0;
  const exact = round2(base + cardFeeAmount);
  const totalAmount = roundToRupee(exact);
  return {
    itemDiscounts,
    itemDiscountTotal,
    subtotal,
    globalDiscount,
    taxRate,
    taxAmount,
    cardFeeRate,
    cardFeeAmount,
    roundingAmount: round2(totalAmount - exact),
    totalAmount,
  };
}

export interface OrderBreakdown {
  /** Sum of unit price x quantity, before any discount (what the printed item lines add up to). */
  subtotal: number;
  /**
   * Item-level and cart-wide discounts together. On an exchange it can be negative, because
   * returned goods hand back the discount the customer had on them.
   */
  discount: number;
  /** Amount tax was charged on: subtotal - discount. Negative on an exchange that refunds money. */
  taxable: number;
  /**
   * Tax percentage that was actually applied to this order. Always 0 on an exchange: its tax is
   * tax on the new goods less tax refunded on the returned ones, which can be at different rates,
   * so no single rate means anything. Don't print a rate for an exchange.
   */
  taxRate: number;
  cardFee: number;
  /** Rounding to a whole rupee included in the total (0 on bills made before whole-rupee totals). */
  rounding: number;
  /** An exchange/return (see Order.originalOrderId) rather than a normal sale. */
  isExchange: boolean;
}

/**
 * Totals as they should be shown on a bill so the lines add up:
 * subtotal - discount + tax + card fee + rounding = total.
 *
 * `order.subtotal` is already net of item discounts while `order.discountAmount`
 * also contains them, so showing both double counts item discounts. This derives
 * the figures from the item lines and the stored total instead. The tax rate is
 * taken from the order itself, so later changes to the store's tax setting don't
 * rewrite old bills.
 */
export function getOrderBreakdown(order: Order, items: OrderItem[]): OrderBreakdown {
  // Same test as isExchangeOrder (lib/exchange), written out because that module imports this one.
  const isExchange = !!order.originalOrderId;
  const cardFee = order.cardFeeAmount || 0;
  const rounding = order.roundingAmount || 0;
  const taxable = round2(order.totalAmount - rounding - order.taxAmount - cardFee);
  const subtotal =
    items.length > 0
      ? round2(items.reduce((sum, item) => sum + round2(item.unitPriceAtSale * item.quantity), 0))
      : order.subtotal;
  // An exchange's discount is legitimately negative when discounted goods come back, so it is
  // only kept at zero or above on a normal bill.
  const discount = isExchange ? round2(subtotal - taxable) : Math.max(0, round2(subtotal - taxable));
  const taxRate = !isExchange && taxable > 0 ? round2((order.taxAmount / taxable) * 100) : 0;

  return { subtotal, discount, taxable, taxRate, cardFee, rounding, isExchange };
}

export interface ExchangeReceiptLine {
  item: OrderItem;
  /** Units, always positive (returned lines are stored with a negative quantity). */
  quantity: number;
  /** Unit price x units, before discount. */
  gross: number;
  /** Discount on the line. For returned goods, the discount the customer had on them. */
  discount: number;
  /**
   * gross - discount. For returned goods this is what the customer had actually paid for them
   * before tax (after item and cart-wide discounts), i.e. what they get back before tax.
   */
  net: number;
}

export interface ExchangeBreakdown {
  /** The bill the goods came back from. */
  originalOrderId: string;
  returned: ExchangeReceiptLine[];
  added: ExchangeReceiptLine[];
  /** What the customer had paid for the returned goods, before tax. Positive. */
  returnedNet: number;
  /** New goods after their item discounts, before tax. */
  newNet: number;
  /** Tax on the new goods less tax refunded on the returned ones (can be negative). */
  tax: number;
  cardFee: number;
  /** Rounding to a whole rupee included in `total` (0 on exchanges made before totals were rounded). */
  rounding: number;
  /** newNet - returnedNet + tax + card fee + rounding: the difference that changed hands. */
  total: number;
  /** "Customer paid", "Refunded" or "Even exchange". */
  settlement: 'Customer paid' | 'Refunded' | 'Even exchange';
  /** Size of the difference, always positive (0 on an even exchange). */
  settlementAmount: number;
  /** How the difference was settled, e.g. { label: 'Refunded by', method: 'Cash' }. Null on an even exchange. */
  settledVia: { label: string; method: string } | null;
}

/**
 * An exchange/return split into the goods that came back and the goods that went out, for
 * receipts and bill views. Only meaningful for an exchange order (see Order.originalOrderId).
 */
export function getExchangeBreakdown(order: Order, items: OrderItem[]): ExchangeBreakdown {
  const toLine = (item: OrderItem): ExchangeReceiptLine => {
    const quantity = Math.abs(item.quantity);
    const gross = round2(item.unitPriceAtSale * quantity);
    // Line net as stored is negative for returned goods; flip it so both lists read as positive amounts.
    const net = round2((item.quantity < 0 ? -1 : 1) * (item.unitPriceAtSale * item.quantity - item.discountAmount));
    return { item, quantity, gross, discount: round2(gross - net), net };
  };
  const returned = items.filter((i) => i.quantity < 0).map(toLine);
  const added = items.filter((i) => i.quantity > 0).map(toLine);
  const total = order.totalAmount;
  const settlement = total > 0.005 ? 'Customer paid' : total < -0.005 ? 'Refunded' : 'Even exchange';

  const method =
    order.paymentMethod === 'credit'
      ? 'Customer account'
      : order.paymentMethod.charAt(0).toUpperCase() +
        order.paymentMethod.slice(1) +
        (order.transferType ? ` (${order.transferType})` : '');
  const settledVia =
    settlement === 'Even exchange'
      ? null
      : order.paymentMethod === 'credit'
        ? { label: settlement === 'Refunded' ? 'Refunded to' : 'Added to', method }
        : { label: settlement === 'Refunded' ? 'Refunded by' : 'Paid by', method };

  return {
    originalOrderId: order.originalOrderId || '',
    returned,
    added,
    returnedNet: round2(returned.reduce((s, l) => s + l.net, 0)),
    newNet: round2(added.reduce((s, l) => s + l.net, 0)),
    tax: order.taxAmount,
    cardFee: order.cardFeeAmount || 0,
    rounding: order.roundingAmount || 0,
    total,
    settlement,
    settlementAmount: settlement === 'Even exchange' ? 0 : round2(Math.abs(total)),
    settledVia,
  };
}

/**
 * The body of an exchange as plain text lines for sharing on WhatsApp (*bold* markers included),
 * from the item lists down to how the difference was settled. `money` formats a positive amount.
 */
export function exchangeShareLines(order: Order, items: OrderItem[], money: (amount: number) => string): string[] {
  const ex = getExchangeBreakdown(order, items);
  const signed = (n: number) => (n < 0 ? `-${money(-n)}` : money(n));
  const lines: string[] = [];
  if (ex.returned.length > 0) {
    lines.push('*Returned:*');
    ex.returned.forEach((l) => lines.push(`${l.quantity}x ${l.item.productName} - -${money(l.net)}`));
  }
  if (ex.added.length > 0) {
    lines.push('*New items:*');
    ex.added.forEach((l) => lines.push(`${l.quantity}x ${l.item.productName} - ${money(l.net)}`));
  }
  lines.push('');
  lines.push(`Returned: -${money(ex.returnedNet)}`);
  if (ex.added.length > 0) lines.push(`New items: ${money(ex.newNet)}`);
  if (Math.abs(ex.tax) > 0.005) lines.push(`Tax: ${signed(ex.tax)}`);
  if (ex.cardFee > 0) lines.push(`Card Fee: ${money(ex.cardFee)}`);
  if (Math.abs(ex.rounding) > 0.004) lines.push(`Rounding: ${formatRounding(ex.rounding)}`);
  lines.push(ex.settlement === 'Even exchange' ? '*Even exchange*' : `*${ex.settlement}: ${money(ex.settlementAmount)}*`);
  if (ex.settledVia) lines.push(`${ex.settledVia.label}: ${ex.settledVia.method}`);
  return lines;
}

/** Cart-wide discount on an order: total discount minus what the item lines account for. */
export function getOrderGlobalDiscount(order: Order, items: OrderItem[]): number {
  const itemDiscounts = items.reduce((sum, item) => sum + item.discountAmount, 0);
  return Math.max(0, round2(order.discountAmount - itemDiscounts));
}

export function escapeHtml(value: string | number | undefined | null): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface EditedOrderTotals {
  /** Net of item discounts, same meaning as Order.subtotal. */
  subtotal: number;
  /** Cart-wide discount carried over from the original bill. */
  globalDiscount: number;
  taxRate: number;
  taxAmount: number;
  cardFeeRate: number;
  cardFeeAmount: number;
  /** Rounding to a whole rupee (see SaleTotals.roundingAmount). */
  roundingAmount: number;
  totalAmount: number;
  /** Item discounts plus the cart-wide discount (Order.discountAmount). */
  totalDiscount: number;
}

/**
 * Totals for a bill after its items/payment method are edited. Keeps the original
 * cart-wide discount and tax rate instead of silently dropping/changing them.
 */
export function computeEditedOrderTotals(args: {
  existingOrder: Order;
  oldItems: OrderItem[];
  newItems: Array<{ unitPrice: number; quantity: number; discountAmount: number }>;
  paymentMethod: string;
  fallbackTaxRate: number;
  fallbackCardFeePercent: number;
}): EditedOrderTotals {
  const { existingOrder, oldItems, newItems, paymentMethod, fallbackTaxRate, fallbackCardFeePercent } = args;

  let subtotal = 0;
  let itemDiscounts = 0;
  for (const item of newItems) {
    const gross = round2(item.unitPrice * item.quantity);
    const net = Math.max(0, gross - item.discountAmount);
    subtotal += net;
    itemDiscounts += gross - net;
  }
  subtotal = round2(subtotal);

  const prior = getOrderBreakdown(existingOrder, oldItems);
  // A bill discounted by a percentage keeps that percentage when its lines change; a rupee
  // discount keeps its amount (never more than the bill).
  const globalDiscount =
    existingOrder.billDiscountType === 'percentage' && (existingOrder.billDiscountValue ?? 0) > 0
      ? billDiscount(subtotal, existingOrder.billDiscountValue ?? 0, 'percentage')
      : Math.min(getOrderGlobalDiscount(existingOrder, oldItems), subtotal);
  const taxRate = prior.taxable > 0 ? prior.taxRate : fallbackTaxRate;
  const taxable = round2(subtotal - globalDiscount);
  const taxAmount = round2((taxable * taxRate) / 100);

  const cardFeeRate = paymentMethod === 'card' ? existingOrder.cardFeeRate || fallbackCardFeePercent || 0 : 0;
  const cardFeeAmount = cardFeeRate > 0 ? round2(((taxable + taxAmount) * cardFeeRate) / 100) : 0;

  const exact = round2(taxable + taxAmount + cardFeeAmount);
  const totalAmount = roundToRupee(exact);

  return {
    subtotal,
    globalDiscount,
    taxRate,
    taxAmount,
    cardFeeRate,
    cardFeeAmount,
    roundingAmount: round2(totalAmount - exact),
    totalAmount,
    totalDiscount: round2(itemDiscounts + globalDiscount),
  };
}
