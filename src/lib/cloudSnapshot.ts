/* eslint-disable @typescript-eslint/no-explicit-any -- rows come back untyped from Supabase */
import { supabase } from '@/lib/supabase';
import { fetchAllById, sortNewestFirst, PAGE_SIZE } from '@/lib/pagedFetch';
import type {
  CashMovement,
  CashShift,
  Category,
  Customer,
  CustomerReminder,
  CustomerTransaction,
  Order,
  OrderEditLog,
  OrderItem,
  Product,
  StockBatch,
  StoreSettings,
  Supplier,
  SupplierExchange,
  SupplierPaymentSchedule,
  SupplierPurchase,
  Unit,
} from '@/types/pos';

/**
 * Everything the app keeps in the cloud, read in one go.
 * `null` means the table could not be read (optional / not created yet): keep the local copy.
 */
export interface CloudSnapshot {
  categories: Category[];
  /** null when the table is missing or empty: use the locally stored units. */
  units: Unit[] | null;
  products: Product[];
  orders: Order[];
  orderItems: OrderItem[];
  /** null when the table is missing (database not updated yet): keep the local bill history. */
  orderEditLogs: OrderEditLog[] | null;
  /** null when there is no settings row: use the locally stored settings. */
  settings: Omit<StoreSettings, 'cardFeePercent'> & { cardFeePercent?: number } | null;
  customers: Customer[];
  customerTransactions: CustomerTransaction[];
  customerReminders: CustomerReminder[] | null;
  suppliers: Supplier[] | null;
  supplierPurchases: SupplierPurchase[] | null;
  supplierPaymentSchedules: SupplierPaymentSchedule[] | null;
  /** null when the table is missing (database not updated yet): keep the local shifts. */
  cashShifts: CashShift[] | null;
  cashMovements: CashMovement[] | null;
  /** null when the table is missing (database not updated yet): keep the local batches. */
  stockBatches: StockBatch[] | null;
  /** null when the table is missing (database not updated yet). */
  supplierExchanges: SupplierExchange[] | null;
}

/**
 * Reads every row of a table. Supabase returns at most 1000 rows per request, so a plain
 * select('*') silently drops older sales once a shop has more than that. Pages are read by id
 * (see lib/pagedFetch) so rows saved by another PC meanwhile can't make a row appear twice or vanish.
 */
async function fetchAllRows(table: string, newestFirst: boolean): Promise<any[]> {
  const rows = await fetchAllById<any>(async ({ afterId, limit }) => {
    let query = supabase.from(table).select('*');
    if (afterId !== null) query = query.gt('id', afterId);
    const { data, error } = await query.order('id', { ascending: true }).limit(limit);
    if (error) throw error;
    return { rows: data || [] };
  }, PAGE_SIZE);
  return newestFirst ? sortNewestFirst(rows) : rows;
}

/** Optional tables: a missing table must not stop the rest of the app from loading. */
async function fetchOptional(table: string, newestFirst: boolean): Promise<any[] | null> {
  try {
    return await fetchAllRows(table, newestFirst);
  } catch (error) {
    console.warn(`${table} not available yet:`, (error as { message?: string })?.message);
    return null;
  }
}

// Row converters (database columns -> app objects), shared by the full load, live updates and the
// changes-only download. Every converter picks the fields it needs by name, so extra database
// columns (like updated_at) never leak into the app's rows and make them look changed.

/**
 * One timestamp format everywhere (the database returns '...+00:00' with microseconds, this app
 * writes '...Z' with milliseconds): the same instant must be the same text, or rows look changed
 * and date ranges on the local database's indexes miss rows.
 */
export const isoTime = (v: any): any => {
  if (typeof v !== 'string') return v;
  const t = Date.parse(v);
  return Number.isNaN(t) ? v : new Date(t).toISOString();
};

export const mapCategory = (c: any): Category => ({
  id: c.id,
  name: c.name,
  description: c.description ?? '',
});

export const mapUnit = (u: any): Unit => ({
  id: u.id,
  name: u.name,
  description: u.description ?? undefined,
});

export const mapProduct = (p: any): Product => ({
  id: p.id,
  sku: p.sku,
  name: p.name,
  description: p.description,
  categoryId: p.category_id,
  unitId: p.unit_id || 'unit-pcs',
  costPrice: p.cost_price,
  sellingPrice: p.selling_price,
  stockQuantity: p.stock_quantity,
  lowStockThreshold: p.low_stock_threshold,
  expiryDate: p.expiry_date,
  barcode: p.barcode,
  barcodeEnabled: p.barcode_enabled ?? false,
  allowDecimal: p.allow_decimal ? true : undefined,
  packs: Array.isArray(p.packs) && p.packs.length > 0 ? p.packs : undefined,
});

export const mapOrder = (o: any): Order => ({
  id: o.id,
  createdAt: isoTime(o.created_at),
  cashierId: o.cashier_id,
  cashierName: o.cashier_name,
  subtotal: o.subtotal,
  taxAmount: o.tax_amount,
  discountAmount: o.discount_amount,
  totalAmount: o.total_amount,
  paymentMethod: o.payment_method,
  status: o.status,
  amountTendered: o.amount_tendered,
  changeGiven: o.change_given,
  clientName: o.client_name,
  clientPhone: o.client_phone,
  transferType: o.transfer_type,
  transactionId: o.transaction_id,
  customerId: o.customer_id,
  cardFeeAmount: o.card_fee_amount,
  cardFeeRate: o.card_fee_rate,
  roundingAmount: Number(o.rounding_amount ?? 0) || undefined,
  billDiscountType: o.bill_discount_type ?? undefined,
  billDiscountValue: o.bill_discount_value ?? undefined,
  originalOrderId: o.original_order_id ?? undefined,
  tillId: o.till_id ?? undefined,
  billNo: o.bill_no ?? undefined,
  payments: o.payments ?? undefined,
});

export const mapOrderItem = (i: any): OrderItem => ({
  id: i.id,
  orderId: i.order_id,
  productId: i.product_id,
  productName: i.product_name,
  productSku: i.product_sku,
  quantity: i.quantity,
  unitPriceAtSale: i.unit_price_at_sale,
  unitCostAtSale: i.unit_cost_at_sale ?? undefined,
  packName: i.pack_name ?? undefined,
  unitsPerPack: i.units_per_pack ?? undefined,
  discountAmount: i.discount_amount,
  batchAllocations: i.batch_allocations ?? undefined,
});

export const mapStockBatch = (b: any): StockBatch => ({
  id: b.id,
  productId: b.product_id,
  supplierId: b.supplier_id ?? undefined,
  purchaseId: b.purchase_id ?? undefined,
  invoiceNumber: b.invoice_number ?? undefined,
  unitCost: Number(b.unit_cost ?? 0),
  quantityReceived: Number(b.quantity_received ?? 0),
  quantityRemaining: Number(b.quantity_remaining ?? 0),
  expiryDate: b.expiry_date ?? undefined,
  receivedAt: b.received_at,
  note: b.note ?? undefined,
  exchangeId: b.exchange_id ?? undefined,
  replacesBatchId: b.replaces_batch_id ?? undefined,
});

export const mapSupplierExchange = (e: any): SupplierExchange => ({
  id: e.id,
  supplierId: e.supplier_id,
  invoiceNumber: e.invoice_number,
  exchangeDate: e.exchange_date,
  note: e.note ?? undefined,
  items: Array.isArray(e.items) ? e.items : [],
  createdBy: e.created_by ?? undefined,
  createdAt: e.created_at,
});

export const mapOrderEditLog = (l: any): OrderEditLog => ({
  id: l.id,
  orderId: l.order_id,
  editedBy: l.edited_by ?? '',
  editedAt: isoTime(l.edited_at),
  changesSummary: l.changes_summary ?? '',
  previousOrder: l.previous_order ?? {},
  previousItems: l.previous_items ?? [],
});

export const mapSettings = (s: any): NonNullable<CloudSnapshot['settings']> => ({
  storeName: s.store_name,
  address: s.address ?? '',
  phone: s.phone ?? '',
  taxRate: s.tax_rate,
  cardFeePercent: s.card_fee_percent ?? undefined,
  receiptFooterMessage: s.receipt_footer_message ?? '',
  allowNegativeStock: s.allow_negative_stock,
  logo: s.logo ?? undefined,
});

export const mapCustomer = (c: any): Customer => ({
  id: c.id,
  name: c.name,
  phone: c.phone,
  address: c.address,
  nic: c.nic,
  createdAt: c.created_at,
  totalCredit: c.total_credit,
  totalPaid: c.total_paid,
  balance: c.balance,
  creditLimit: c.credit_limit == null ? undefined : Number(c.credit_limit),
});

export const mapCustomerTransaction = (t: any): CustomerTransaction => ({
  id: t.id,
  customerId: t.customer_id,
  orderId: t.order_id,
  type: t.type,
  amount: t.amount,
  paymentMethod: t.payment_method || undefined,
  cardFeeRate: t.card_fee_rate || undefined,
  cardFeeAmount: t.card_fee_amount || undefined,
  totalCharged: t.total_charged || undefined,
  description: t.description,
  createdAt: isoTime(t.created_at),
});

export const mapCustomerReminder = (r: any): CustomerReminder => ({
  id: r.id,
  customerId: r.customer_id,
  frequency: r.frequency,
  nextReminderDate: r.next_reminder_date,
  isActive: r.is_active,
  note: r.note,
  createdAt: r.created_at,
  lastTriggeredAt: r.last_triggered_at,
});

export const mapSupplier = (s: any): Supplier => ({
  id: s.id,
  name: s.name,
  phone: s.phone,
  address: s.address,
  contactPerson: s.contact_person,
  notes: s.notes,
  createdAt: s.created_at,
  totalPurchased: s.total_purchased,
  totalPaid: s.total_paid,
  balance: s.balance,
});

export const mapSupplierPurchase = (p: any): SupplierPurchase => ({
  id: p.id,
  supplierId: p.supplier_id,
  description: p.description,
  amount: p.amount,
  purchaseDate: p.purchase_date,
  invoiceNumber: p.invoice_number,
  createdAt: p.created_at,
});

export const mapSupplierPaymentSchedule = (s: any): SupplierPaymentSchedule => ({
  id: s.id,
  supplierId: s.supplier_id,
  frequency: s.frequency,
  nextPaymentDate: s.next_payment_date,
  amount: s.amount,
  isActive: s.is_active,
  note: s.note,
  createdAt: s.created_at,
  lastPaidAt: s.last_paid_at,
});

const num = (v: any): number | undefined => (v === null || v === undefined ? undefined : Number(v));

export const mapCashShift = (s: any): CashShift => ({
  id: s.id,
  userId: s.user_id,
  userName: s.user_name ?? '',
  tillId: s.till_id ?? undefined,
  tillName: s.till_name ?? undefined,
  openedAt: s.opened_at,
  openingCash: Number(s.opening_cash ?? 0),
  openingNote: s.opening_note ?? undefined,
  closedAt: s.closed_at ?? undefined,
  closedBy: s.closed_by ?? undefined,
  countedCash: num(s.counted_cash),
  expectedCash: num(s.expected_cash),
  difference: num(s.difference),
  summary: s.summary ?? undefined,
  denominations: s.denominations ?? undefined,
  closingNote: s.closing_note ?? undefined,
});

export const mapCashMovement = (m: any): CashMovement => ({
  id: m.id,
  shiftId: m.shift_id,
  type: m.type,
  kind: m.kind ?? 'manual',
  amount: Number(m.amount ?? 0),
  reason: m.reason ?? '',
  orderId: m.order_id ?? undefined,
  customerTransactionId: m.customer_transaction_id ?? undefined,
  tillId: m.till_id ?? undefined,
  createdBy: m.created_by ?? '',
  createdAt: m.created_at,
});

export async function fetchCloudSnapshot(): Promise<CloudSnapshot> {
  const [
    categoriesData,
    unitsData,
    productsData,
    ordersData,
    orderItemsData,
    editLogsData,
    settingsResult,
    customersData,
    transactionsData,
    remindersData,
    suppliersData,
    purchasesData,
    schedulesData,
    shiftsData,
    movementsData,
    batchesData,
    exchangesData,
  ] = await Promise.all([
    fetchAllRows('categories', false),
    fetchOptional('units', false),
    fetchAllRows('products', false),
    fetchAllRows('orders', true),
    fetchAllRows('order_items', false),
    fetchOptional('order_edit_logs', false),
    supabase.from('store_settings').select('*').single(),
    fetchAllRows('customers', true),
    fetchAllRows('customer_transactions', true),
    fetchOptional('customer_reminders', true),
    fetchOptional('suppliers', true),
    fetchOptional('supplier_purchases', true),
    fetchOptional('supplier_payment_schedules', true),
    fetchOptional('cash_shifts', true),
    fetchOptional('cash_movements', true),
    fetchOptional('stock_batches', true),
    fetchOptional('supplier_exchanges', true),
  ]);

  return {
    categories: categoriesData.map(mapCategory),
    units: unitsData && unitsData.length > 0 ? unitsData.map(mapUnit) : null,
    products: productsData.map(mapProduct),
    orders: ordersData.map(mapOrder),
    orderItems: orderItemsData.map(mapOrderItem),
    orderEditLogs: editLogsData?.map(mapOrderEditLog) ?? null,
    settings: settingsResult.error || !settingsResult.data ? null : mapSettings(settingsResult.data),
    customers: customersData.map(mapCustomer),
    customerTransactions: transactionsData.map(mapCustomerTransaction),
    customerReminders: remindersData?.map(mapCustomerReminder) ?? null,
    suppliers: suppliersData?.map(mapSupplier) ?? null,
    supplierPurchases: purchasesData?.map(mapSupplierPurchase) ?? null,
    supplierPaymentSchedules: schedulesData?.map(mapSupplierPaymentSchedule) ?? null,
    cashShifts: shiftsData?.map(mapCashShift) ?? null,
    cashMovements: movementsData?.map(mapCashMovement) ?? null,
    stockBatches: batchesData?.map(mapStockBatch) ?? null,
    supplierExchanges: exchangesData?.map(mapSupplierExchange) ?? null,
  };
}
