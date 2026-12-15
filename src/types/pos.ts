export type UserRole = 'admin' | 'cashier' | 'frontdesk';

export interface User {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
}

export interface Category {
  id: string;
  name: string;
  description: string;
}

export interface Unit {
  id: string;
  name: string;
  description?: string;
}

/**
 * A way of selling a product in a bigger lot (a strip, a box) at its own price. Stock is always
 * kept in single units; selling one pack takes `unitsPerPack` units.
 */
export interface ProductPack {
  id: string;
  /** What the cashier and the receipt call it, e.g. "Strip of 10". */
  name: string;
  /** Single units in one pack (a whole number, 2 or more). */
  unitsPerPack: number;
  /** Price of one pack. */
  price: number;
  /** Scanning this adds the pack instead of a single unit. */
  barcode?: string;
}

export interface Product {
  id: string;
  sku: string;
  name: string;
  description: string;
  categoryId: string;
  unitId: string;
  costPrice: number;
  sellingPrice: number;
  stockQuantity: number;
  lowStockThreshold: number;
  expiryDate?: string; // ISO date string (YYYY-MM-DD)
  barcode?: string; // Optional barcode/EAN
  barcodeEnabled: boolean; // Whether barcode scanning is enabled for this product
  /** Other ways to sell it (strip, box). Empty or missing: sold by the single unit only. */
  packs?: ProductPack[];
  /** Sold by weight or volume: quantities may have up to 3 decimals (see lib/quantity). Otherwise whole units. */
  allowDecimal?: boolean;
}

/**
 * One delivery of a product: who it came from, what it cost and how much of it is left. Stock is
 * sold batch by batch, so profit is known per supplier.
 */
export interface StockBatch {
  id: string;
  productId: string;
  /** Missing for stock with no supplier (opening stock, stock counts). */
  supplierId?: string;
  /** The supplier ledger entry of the delivery. */
  purchaseId?: string;
  invoiceNumber?: string;
  unitCost: number;
  quantityReceived: number;
  quantityRemaining: number;
  expiryDate?: string; // ISO date string (YYYY-MM-DD)
  receivedAt: string;
  note?: string;
  /** Set on stock that came back from a supplier in an expiry exchange. */
  exchangeId?: string;
  /** The batch this stock replaces (the near-expiry one that was sent back). */
  replacesBatchId?: string;
}

/** One line of an expiry exchange: units of an old batch that came back as a fresh batch. */
export interface ExpiryExchangeItem {
  productId: string;
  productName: string;
  fromBatchId: string;
  toBatchId: string;
  quantity: number;
  unitCost: number;
  oldExpiry?: string;
  newExpiry: string;
}

/**
 * Near-expiry stock sent back to a supplier and exchanged for fresh stock. It has its own record
 * and never touches the supplier or customer ledgers.
 */
export interface SupplierExchange {
  id: string;
  supplierId: string;
  invoiceNumber: string;
  exchangeDate: string; // YYYY-MM-DD
  note?: string;
  items: ExpiryExchangeItem[];
  createdBy?: string;
  createdAt: string;
}

/** Units of a bill line taken from one batch. Negative on goods brought back. */
export interface BatchAllocation {
  batchId: string;
  supplierId?: string;
  quantity: number;
  unitCost: number;
}

// Customer / Digi Khata
export interface Customer {
  id: string;
  name: string;
  phone: string;
  address: string;
  nic?: string; // National Identity Card - optional
  createdAt: string;
  totalCredit: number; // Total credit given
  totalPaid: number; // Total amount paid back
  balance: number; // Outstanding balance (credit - paid)
  creditLimit?: number; // Most this customer may owe; empty = no limit
}

export interface CustomerTransaction {
  id: string;
  customerId: string;
  orderId?: string; // Link to order if it's a credit sale
  type: 'credit' | 'payment'; // credit = sale on credit, payment = customer paid back
  amount: number;
  paymentMethod?: 'cash' | 'card';
  cardFeeRate?: number;
  cardFeeAmount?: number;
  totalCharged?: number;
  description: string;
  createdAt: string;
}

export type ReminderFrequency = 'daily' | 'weekly' | 'monthly';

export type ScheduleFrequency = 'daily' | 'weekly' | 'monthly';

export interface CustomerReminder {
  id: string;
  customerId: string;
  frequency: ReminderFrequency;
  nextReminderDate: string; // ISO date string (YYYY-MM-DD)
  isActive: boolean;
  note?: string;
  createdAt: string;
  lastTriggeredAt?: string;
}

export interface Supplier {
  id: string;
  name: string;
  phone: string;
  address: string;
  contactPerson?: string;
  notes?: string;
  createdAt: string;
  totalPurchased: number;
  totalPaid: number;
  balance: number;
}

export interface SupplierPurchase {
  id: string;
  supplierId: string;
  description: string;
  amount: number;
  purchaseDate: string;
  invoiceNumber?: string;
  createdAt: string;
}

export interface SupplierPaymentSchedule {
  id: string;
  supplierId: string;
  frequency: ScheduleFrequency;
  nextPaymentDate: string;
  amount: number;
  isActive: boolean;
  note?: string;
  createdAt: string;
  lastPaidAt?: string;
}

/** One way of paying. */
export type PayMethod = 'cash' | 'card' | 'transfer' | 'credit';
/** What a bill records: one way of paying, or 'split' (several, listed in Order.payments). */
export type PaymentMethod = PayMethod | 'split';
export type TransferType = 'bank' | 'jazzcash' | 'easypaisa';

/** One part of a bill paid in several ways. The parts add up to the bill's total. */
export interface PaymentPart {
  method: PayMethod;
  /** What this part pays, in rupees. A card part includes its card fee. */
  amount: number;
  transferType?: TransferType;
  transactionId?: string;
}
export type OrderStatus = 'completed' | 'refunded' | 'credit';

export interface Order {
  id: string;
  createdAt: string;
  cashierId: string;
  cashierName: string;
  subtotal: number;
  taxAmount: number;
  discountAmount: number;
  totalAmount: number;
  paymentMethod: PaymentMethod;
  /** Only when paymentMethod is 'split': the parts (2 or more, each a different way of paying). */
  payments?: PaymentPart[];
  status: OrderStatus;
  amountTendered?: number;
  changeGiven?: number;
  // Client and transfer fields
  clientName?: string;
  clientPhone?: string;
  transferType?: TransferType;
  transactionId?: string;
  customerId?: string; // Link to customer for credit sales
  // Card fee (if payment by card)
  cardFeeAmount?: number;
  cardFeeRate?: number;
  /**
   * Rounding to a whole rupee that is part of `totalAmount` (total minus the exact amount, between
   * -0.5 and 0.5). Missing on bills made before totals were rounded.
   */
  roundingAmount?: number;
  /** The till (PC) that made the bill. Missing on bills made before tills existed. */
  tillId?: string;
  /** Running number given at the till, e.g. "T1-000123". Missing on older bills (they show the end of their id). */
  billNo?: string;
  /** How the cart-wide discount was entered, so a percentage still applies when the bill is edited. */
  billDiscountType?: 'fixed' | 'percentage';
  billDiscountValue?: number;
  /**
   * Set on an exchange/return: the bill the goods came back from. Such an order is dated when
   * the exchange happened; returned goods are lines with a negative quantity, replacement goods
   * are normal lines, and the total is the difference (negative = money refunded).
   */
  originalOrderId?: string;
}

export interface OrderItem {
  id: string;
  orderId: string;
  productId: string;
  /** For a pack line this already ends with the pack, e.g. "Panadol (Strip of 10)". */
  productName: string;
  productSku: string;
  /** Units sold; on a pack line, packs sold (stock moves `quantity x unitsPerPack` units). */
  quantity: number;
  /** Price of one unit, or of one pack on a pack line. */
  unitPriceAtSale: number;
  /** Set on a pack line: the pack's name and how many single units it holds. */
  packName?: string;
  unitsPerPack?: number;
  /**
   * Cost of one unit sold from the batches (of one pack on a pack line), so that cost x quantity is
   * always the cost of the line. Missing on sales recorded before this was tracked.
   */
  unitCostAtSale?: number;
  /** Which batches the units came from. Missing on sales recorded before batches were tracked. */
  batchAllocations?: BatchAllocation[];
  discountAmount: number;
}

export interface StoreSettings {
  storeName: string;
  address: string;
  phone: string;
  taxRate: number;
  cardFeePercent?: number;
  receiptFooterMessage: string;
  allowNegativeStock: boolean;
  logo?: string; // Base64 encoded logo image
}

export interface UserCredentials {
  email: string;
  password: string;
  fullName: string;
  role: UserRole;
}

export interface CartItem {
  product: Product;
  /** Set when the line sells a pack: quantity then counts packs. */
  pack?: ProductPack;
  quantity: number;
  discountAmount: number;
  discountType: 'fixed' | 'percentage';
}

export interface HeldCart {
  id: string;
  items: CartItem[];
  globalDiscount: number;
  globalDiscountType: 'fixed' | 'percentage';
  /** Tax % typed for this bill at the till. Missing when it uses the store's tax rate. */
  taxRate?: number;
  heldAt: string;
  note?: string;
}

/**
 * Cash figures of a shift. Worked out from the shift's bills and cash entries while it is open,
 * and saved with the shift when it closes so later bill edits don't change a closed shift.
 */
export interface ShiftSummary {
  /** Sales bills in the shift (exchanges not counted). */
  billCount: number;
  /**
   * Bills of this shift's cashier, made during the shift, that have been cancelled since (they are
   * left out of everything else here). Missing on shifts closed before this was tracked.
   */
  cancelledCount?: number;
  cancelledAmount?: number;
  exchangeCount: number;
  /** Cash taken on bills and on exchanges where the customer paid extra. */
  cashSales: number;
  /** Cash handed back on exchanges/returns (positive). */
  cashRefunds: number;
  cardSales: number;
  transferSales: number;
  /** Sold on credit (udhaar): no cash came in. */
  creditSales: number;
  /** Udhaar paid back in cash during the shift. */
  customerPayments: number;
  /** Cash put into / taken out of the drawer by hand (change added, tea, bills, owner took). */
  cashIn: number;
  cashOut: number;
  /** Cash in or out because an older bill (from an earlier shift) was cancelled or edited. */
  earlierBillsCash: number;
  /** Opening cash + everything above that moves cash: what the drawer should hold. */
  expectedCash: number;
}

/** One person's turn at the till, from check-in to check-out. */
export interface CashShift {
  id: string;
  userId: string;
  userName: string;
  /** The till (PC) the shift was opened on. Missing on older shifts. */
  tillId?: string;
  tillName?: string;
  openedAt: string;
  /** Cash in the drawer at check-in. */
  openingCash: number;
  openingNote?: string;
  /** Set at check-out; missing while the shift is open. */
  closedAt?: string;
  /** Who did the check-out (the cashier, or an admin closing a forgotten shift). */
  closedBy?: string;
  countedCash?: number;
  expectedCash?: number;
  /** countedCash - expectedCash: negative = cash short, positive = cash over. */
  difference?: number;
  summary?: ShiftSummary;
  /** Notes counted at check-out, e.g. { "5000": 2, "1000": 3, coins: 45 }. */
  denominations?: Record<string, number>;
  closingNote?: string;
}

/**
 * Cash going into or out of a shift's drawer other than a sale: by hand (manual), udhaar paid back
 * in cash (customer_payment), or an older bill cancelled/edited (bill_adjustment).
 */
export interface CashMovement {
  id: string;
  shiftId: string;
  type: 'in' | 'out';
  kind: 'manual' | 'customer_payment' | 'bill_adjustment';
  amount: number;
  reason: string;
  orderId?: string;
  /** For customer_payment: the ledger entry, so an edited or deleted payment counts as it is now. */
  customerTransactionId?: string;
  /** The till (PC) that made the entry. Missing on older entries. */
  tillId?: string;
  createdBy: string;
  createdAt: string;
}

/**
 * What a signed-in person did that matters for checking the till afterwards: cancelling or editing
 * a bill, changing or deleting a ledger entry, deleting records, changing a price. Written once,
 * never edited or deleted (the database has no update or delete rule for it).
 */
export type ActivityAction =
  | 'bill_cancelled'
  | 'bill_edited'
  | 'exchange_created'
  | 'expired_stock_sold'
  | 'customer_deleted'
  | 'ledger_edited'
  | 'ledger_credit_added'
  | 'ledger_deleted'
  | 'supplier_deleted'
  | 'purchase_edited'
  | 'purchase_deleted'
  | 'products_deleted'
  | 'products_imported'
  | 'customers_imported'
  | 'price_changed'
  | 'stock_adjusted'
  | 'batch_edited'
  | 'stock_written_off'
  | 'stock_returned'
  | 'settings_changed'
  | 'sync_change_discarded';

export interface ActivityEntry {
  id: string;
  /** When it happened (ISO). */
  at: string;
  userId: string;
  userName: string;
  role: string;
  action: ActivityAction;
  /** What kind of record: 'bill', 'customer', 'product'... */
  entity: string;
  entityId?: string;
  /** One line in plain words, e.g. "Cancelled bill #AB12CD34 (Rs 1,250). Reason: wrong item". */
  summary: string;
  /** The values before/after, for anyone who needs the detail. */
  details?: Record<string, unknown>;
  /** The till (PC) it happened on. */
  tillId?: string;
}

export interface OrderEditLog {
  id: string;
  orderId: string;
  editedBy: string;       // user email or fullName
  editedAt: string;       // ISO date string
  changesSummary: string;  // human-readable summary of changes
  previousOrder: Partial<Order>;
  previousItems: OrderItem[];
}

