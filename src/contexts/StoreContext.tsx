import { APP_NAME } from '@/lib/brand';
import {
  allocationMoves,
  applyMoves,
  applyMovesMany,
  averageCost,
  expiredStockIssue,
  expiredUnitsFor,
  isSensibleExpiry,
  nearestExpiry,
  openingBatchId,
  pickBatches,
  planBatchRemoval,
  type RemovalKind,
  releaseAllocations,
  remainingAllocations,
  type ExpiredStockIssue,
  type StockMove,
} from '@/lib/batches';
import {
  buildExchange,
  exchangeInvoiceNumber,
  undoBlockReason,
  validateExchangeLines,
  type ExchangeLine,
} from '@/lib/expiryExchange';
import { todayLocal, nextDueDate, isValidLocalDate, toLocalISODate } from '@/lib/dates';
import React, { useState, useEffect, useRef, useCallback, useMemo, ReactNode, type Dispatch, type SetStateAction } from 'react';
import {
  ActivityAction,
  ActivityEntry,
  Product,
  ProductPack,
  StockBatch,
  SupplierExchange,
  ExpiryExchangeItem,
  BatchAllocation,
  Category,
  Unit,
  Order,
  OrderItem,
  OrderEditLog,
  StoreSettings,
  CartItem,
  HeldCart,
  PaymentMethod,
  PaymentPart,
  PayMethod,
  TransferType,
  Customer,
  CustomerTransaction,
  CustomerReminder,
  ReminderFrequency,
  Supplier,
  SupplierPurchase,
  SupplierPaymentSchedule,
  ScheduleFrequency,
  CashShift,
  CashMovement,
  ShiftSummary,
} from '@/types/pos';
import { useAuth } from './useAuth';
import { StoreContext } from './StoreContextValue';
import { supabase, getCloudWriteActivity, CLOUD_URL } from '@/lib/supabase';
import {
  fetchCloudSnapshot,
  mapCategory,
  mapUnit,
  mapCashMovement,
  mapCashShift,
  mapCustomer,
  mapCustomerReminder,
  mapCustomerTransaction,
  mapOrder,
  mapOrderEditLog,
  mapOrderItem,
  mapProduct,
  mapStockBatch,
  mapSupplierExchange,
  mapSettings,
  mapSupplier,
  mapSupplierPaymentSchedule,
  mapSupplierPurchase,
  type CloudSnapshot,
} from '@/lib/cloudSnapshot';
import { toast } from 'sonner';
import {
  applyCustomerLedger,
  creditLimitProblem,
  applySupplierLedger,
  customerPaymentCharges,
  customerTxEffect,
  editedCustomerTransaction,
  editedSupplierPurchase,
  isCreditReversal,
  isValidAmount,
} from '@/lib/ledger';
import { db, loadArrayFromDexie, saveSettingsToDexie, loadSettingsFromDexie } from '@/db/db';
import { getTill, nextBillNo, catchUpBillSeq } from '@/lib/till';
import { createTableWriter, dexieRowStore, dexiePutOnlyStore, type TableWriter } from '@/lib/localPersist';
import {
  applyDelta,
  fetchCloudDelta,
  fetchServerTime,
  isMarkerUsable,
  type CloudDelta,
} from '@/lib/cloudDelta';
import {
  deleteHistoryRows,
  historyCutoff,
  loadBillBundle,
  loadRecentHistory,
  replaceHistory,
  saveHistoryRows,
  splitByWindow,
} from '@/lib/history';
import { nextSeq, restoreQueue } from '@/lib/syncQueue';
import { mergeRows } from '@/lib/mergeRows';
import {
  batchesOfProduct,
  customerById,
  itemsOfOrder,
  logsOfOrder,
  ordersOfCustomer,
  productById,
  purchasesOfSupplier,
  supplierById,
  transactionsOfCustomer,
} from '@/lib/indexes';
import { backupsAvailable, runBackup } from '@/lib/backup';
import {
  ActionsContext,
  CartContext,
  CatalogContext,
  LedgersContext,
  SalesContext,
  SettingsContext,
  ShiftContext,
  SyncContext,
  createStableActions,
  type CartSlice,
  type CatalogSlice,
  type LedgersSlice,
  type SalesSlice,
  type SettingsSlice,
  type ShiftSlice,
  type SyncSlice,
} from '@/contexts/storeSlices';
import type { ImportCustomerRow, ImportProductRow } from '@/lib/csvImport';
import { activityRow, rs } from '@/lib/activityLog';
import { describeRefusal, findSuspiciousTables, GUARDED_TABLES, type GuardedTable } from '@/lib/snapshotGuard';
import { billDiscount, computeEditedOrderTotals, computeSaleTotals, lineDiscount, type SaleTotals } from '@/lib/orderMath';
import { amountPaidBy, cardFeeInside, splitProblem } from '@/lib/payments';
import { quantityProblem, roundQty } from '@/lib/quantity';
import { cartKey, cartUnitPrice, cartUnits, orderItemUnits, packLineName, unitsByProduct } from '@/lib/packs';
import {
  billNumber,
  cancelBlockReason,
  computeExchange,
  describeExchange,
  editBlockReason,
  exchangeBlockReason,
  getActiveExchanges,
  getReturnableLines,
  isExchangeOrder,
  type ExchangeNewItem,
  type ExchangeReturn,
  rememberBillNumbers,
} from '@/lib/exchange';
import {
  cashOfOrder,
  findOpenShift,
  mergeCloudMovements,
  mergeCloudShifts,
  openShiftWithOrder,
  summarizeShift,
} from '@/lib/shifts';

/** A tax % kept between 0 and 100; anything that isn't a number counts as 0. */
const clampTaxRate = (rate: number) => (Number.isFinite(rate) ? Math.min(100, Math.max(0, rate)) : 0);

interface CreateOrderOptions {
  items: CartItem[];
  paymentMethod: PaymentMethod;
  globalDiscount: number;
  globalDiscountType: 'fixed' | 'percentage';
  /** Tax % for this sale (the cart's cartTaxRate). Defaults to the store's tax rate. */
  taxRate?: number;
  /** Cash handed over (for a split bill: for its cash part). */
  amountTendered?: number;
  /** Two or more parts: the bill is saved as a split bill and paymentMethod is ignored. */
  payments?: PaymentPart[];
  clientName?: string;
  clientPhone?: string;
  transferType?: TransferType;
  transactionId?: string;
  customerId?: string;
  /**
   * Admin only: sell expired stock on this bill. Without it a sale that would use expired units
   * is refused.
   */
  allowExpired?: boolean;
}

/** How the difference on an exchange is settled. */
export interface ExchangeSettlement {
  /** credit = the customer's account (Digi Khata). */
  paymentMethod: PayMethod;
  /** Cash handed over when the customer pays the difference. */
  amountTendered?: number;
  customerId?: string;
  transferType?: TransferType;
  transactionId?: string;
}

/** A line on a bill being edited. */
export interface BillEditLine {
  /** The bill line this came from, if any (lines of deleted products have no product to match on). */
  sourceItemId?: string;
  productId: string;
  productName: string;
  productSku: string;
  quantity: number;
  unitPrice: number;
  /** Discount on the whole line. */
  discountAmount: number;
}

export interface StoreContextType {
  // Products (the functions returning boolean say whether the change was made; refusals are shown as a toast)
  products: Product[];
  /** `supplierId` records who the opening stock came from. */
  addProduct: (product: Omit<Product, 'id'>, supplierId?: string) => boolean;
  updateProduct: (id: string, product: Partial<Product>) => boolean;
  deleteProducts: (ids: string[]) => void;
  /**
   * Adds or removes stock by hand. Added units become a batch; `batch` sets that batch's expiry
   * and cost (without it they are copied from the product).
   */
  adjustProductStock: (
    productId: string,
    delta: number,
    reason?: string,
    orderId?: string,
    batch?: { expiryDate?: string; unitCost?: number }
  ) => Promise<void>;
  getProductBySku: (sku: string) => Product | undefined;

  // Units
  units: Unit[];
  addUnit: (unit: Omit<Unit, 'id'>) => boolean;
  updateUnit: (id: string, unit: Partial<Unit>) => boolean;
  /** Products still using the unit are moved to `replacementId` first; refused when some use it and none is given. */
  deleteUnit: (id: string, replacementId?: string) => boolean;
  getUnitById: (id: string) => Unit | undefined;

  // Categories
  categories: Category[];
  addCategory: (category: Omit<Category, 'id'>) => boolean;
  updateCategory: (id: string, category: Partial<Category>) => boolean;
  /** Products still in the category are moved to `replacementId` first; refused when some are and none is given. */
  deleteCategory: (id: string, replacementId?: string) => boolean;

  // Customers (Digi Khata)
  customers: Customer[];
  customerTransactions: CustomerTransaction[];
  customerReminders: CustomerReminder[];
  addCustomer: (customer: Omit<Customer, 'id' | 'createdAt' | 'totalCredit' | 'totalPaid' | 'balance'>) => string;
  updateCustomer: (id: string, customer: Partial<Customer>) => void;
  /** Refuses (returns false) while the customer has a balance. */
  deleteCustomer: (id: string) => boolean;
  getCustomerById: (id: string) => Customer | undefined;
  addCustomerPayment: (customerId: string, amount: number, description: string, paymentMethod: 'cash' | 'card') => boolean;
  addCustomerCredit: (customerId: string, amount: number, description: string) => boolean;
  /** `date` is YYYY-MM-DD; the entry keeps its time of day. Bill entries only allow the description to change. */
  updateCustomerTransaction: (
    id: string,
    updates: { amount?: number; description?: string; paymentMethod?: 'cash' | 'card'; date?: string }
  ) => boolean;
  /** Refused for entries that belong to a bill. */
  deleteCustomerTransaction: (id: string) => boolean;
  getCustomerTransactions: (customerId: string) => CustomerTransaction[];
  addCustomerReminder: (customerId: string, frequency: ReminderFrequency, nextReminderDate: string, note?: string) => boolean;
  updateCustomerReminder: (id: string, updates: Partial<CustomerReminder>) => boolean;
  deleteCustomerReminder: (id: string) => void;
  getCustomerReminders: (customerId: string) => CustomerReminder[];
  getDueCustomerReminders: () => CustomerReminder[];
  markReminderTriggered: (id: string) => void;

  // Suppliers
  suppliers: Supplier[];
  supplierPurchases: SupplierPurchase[];
  supplierPaymentSchedules: SupplierPaymentSchedule[];
  addSupplier: (supplier: Omit<Supplier, 'id' | 'createdAt' | 'totalPurchased' | 'totalPaid' | 'balance'>) => void;
  updateSupplier: (id: string, updates: Partial<Supplier>) => void;
  /** Refuses (returns false) while the supplier has a balance. */
  deleteSupplier: (id: string) => boolean;
  getSupplierById: (id: string) => Supplier | undefined;
  /** `amount` is negative for a payment to the supplier. */
  addSupplierPurchase: (purchase: Omit<SupplierPurchase, 'id' | 'createdAt'>) => boolean;
  receiveSupplierStock: (input: {
    productId: string;
    supplierId: string;
    quantity: number;
    unitCost?: number;
    paidAmount?: number;
    purchaseDate?: string;
    invoiceNumber?: string;
    note?: string;
  }) => boolean;
  receiveSupplierStockBatch: (input: {
    supplierId: string;
    items: Array<{
      productId: string;
      quantity: number;
      unitCost?: number;
      expiryDate?: string;
      note?: string;
    }>;
    paidAmount?: number;
    purchaseDate?: string;
    invoiceNumber?: string;
    note?: string;
  }) => boolean;
  getSupplierPurchases: (supplierId: string) => SupplierPurchase[];
  /** Deliveries of every product, with what is left of each (see StockBatch). */
  stockBatches: StockBatch[];
  /** Corrects a batch's cost, expiry or supplier. Quantities only change through stock changes. */
  updateStockBatch: (id: string, updates: StockBatchUpdates) => boolean;
  /** Near-expiry stock sent back to suppliers and exchanged for fresh stock (never in a ledger). */
  supplierExchanges: SupplierExchange[];
  /** Records an exchange: each line's units move from the old batch to a new one with the new expiry. */
  exchangeExpiringStock: (input: {
    supplierId: string;
    lines: ExchangeLine[];
    invoiceNumber?: string;
    exchangeDate?: string;
    note?: string;
  }) => boolean;
  /** Admin only, and only while none of the fresh stock has been sold. */
  undoExpiryExchange: (id: string) => boolean;
  /** `amount` is signed (negative = payment); `purchaseDate` is YYYY-MM-DD; an empty invoice number clears it. */
  updateSupplierPurchase: (
    id: string,
    updates: { amount?: number; description?: string; purchaseDate?: string; invoiceNumber?: string }
  ) => boolean;
  deleteSupplierPurchase: (id: string) => boolean;
  addSupplierPaymentSchedule: (schedule: Omit<SupplierPaymentSchedule, 'id' | 'createdAt' | 'isActive' | 'lastPaidAt'>) => boolean;
  updateSupplierPaymentSchedule: (id: string, updates: Partial<SupplierPaymentSchedule>) => boolean;
  deleteSupplierPaymentSchedule: (id: string) => void;
  getSupplierPaymentSchedules: (supplierId: string) => SupplierPaymentSchedule[];
  getDueSupplierPaymentSchedules: () => SupplierPaymentSchedule[];
  markSupplierSchedulePaid: (id: string) => boolean;

  // Orders
  orders: Order[];
  orderItems: OrderItem[];
  orderEditLogs: OrderEditLog[];
  createOrder: (options: CreateOrderOptions) => Promise<Order>;
  /**
   * Set when selling `quantity` units of the product would use expired stock (the batches past
   * their expiry date). Null when it would not.
   */
  getExpiredStockIssue: (productId: string, quantity: number) => (ExpiredStockIssue & { productName: string }) | null;
  updateOrder: (id: string, updates: Partial<Order>) => Promise<void>;
  /** Saves an edited bill. `orderUpdates.customerId` present but empty removes the customer. Resolves false if refused. */
  updateOrderFull: (id: string, newItems: BillEditLine[], orderUpdates: Partial<Order>) => Promise<boolean>;
  /** Cancels a bill or an exchange and puts everything back. Resolves false if refused. */
  cancelOrder: (id: string, reason?: string) => Promise<boolean>;
  /**
   * Records a return/exchange against a bill as a new order (see Order.originalOrderId).
   * Throws an Error with a message for the cashier when it can't be done.
   */
  createExchange: (
    originalOrderId: string,
    returns: Array<{ itemId: string; quantity: number }>,
    newItems: Array<{ productId: string; quantity: number; unitPrice: number; discountAmount: number }>,
    settlement: ExchangeSettlement
  ) => Promise<Order>;
  getOrderItems: (orderId: string) => OrderItem[];
  getOrderEditLogs: (orderId: string) => OrderEditLog[];
  getCustomerOrders: (customerId: string) => Order[];

  // Settings
  settings: StoreSettings;
  updateSettings: (settings: Partial<StoreSettings>) => void;

  // Cart
  cart: CartItem[];
  /** `pack`: sell that pack of the product (quantity then counts packs). */
  addToCart: (product: Product, quantity?: number, pack?: ProductPack) => void;
  /** `key` is the line's cartKey (lib/packs): the product id, plus the pack id on a pack line. */
  updateCartItem: (key: string, updates: Partial<CartItem>) => void;
  removeFromCart: (key: string) => void;
  clearCart: () => void;
  globalDiscount: number;
  globalDiscountType: 'fixed' | 'percentage';
  setGlobalDiscount: (amount: number, type: 'fixed' | 'percentage') => void;
  /** Tax % on the open sale: the store's tax rate unless changed for this bill. */
  cartTaxRate: number;
  /** Change the open sale's tax % (kept between 0 and 100); null goes back to the store's rate. */
  setCartTaxRate: (rate: number | null) => void;

  // Held carts
  heldCarts: HeldCart[];
  holdCart: (note?: string) => void;
  recallCart: (id: string) => void;
  deleteHeldCart: (id: string) => void;

  // Calculations
  calculateSubtotal: () => number;
  calculateTax: () => number;
  calculateTotal: () => number;
  /** Rounding to a whole rupee that `calculateTotal` includes (0 when the cart is already whole). */
  calculateRounding: () => number;
  /**
   * Every figure of the open cart, as the saved bill will have them. `cardFeeRate` is the percent
   * charged when paying by card (0 otherwise); the total is a whole rupee.
   */
  getCartTotals: (cardFeeRate?: number, cardFeeAmount?: number) => SaleTotals;
  calculateItemDiscount: (item: CartItem) => number;
  calculateGlobalDiscountAmount: () => number;

  // Check-in / check-out (day close)
  cashShifts: CashShift[];
  cashMovements: CashMovement[];
  /** The signed-in user's open shift; sales need one. */
  currentShift: CashShift | null;
  /** Check-in with the cash in the drawer. */
  startShift: (openingCash: number, note?: string) => boolean;
  /** Cash put into or taken out of the drawer by hand during the open shift. */
  addCashMovement: (type: 'in' | 'out', amount: number, reason: string) => boolean;
  /**
   * Check-out: saves the counted cash with the expected figures worked out now. The cashier closes
   * their own shift; an admin can close anyone's (e.g. a forgotten one). Returns the closed shift.
   */
  closeShift: (
    shiftId: string,
    count: { countedCash: number; denominations?: Record<string, number>; note?: string }
  ) => CashShift | null;
  /** Figures of a shift: the saved ones once closed, worked out live while open. */
  getShiftSummary: (shift: CashShift) => ShiftSummary;

  manualSync: () => Promise<void>;
  /**
   * Replaces this PC's data with the cloud copy even though the cloud looks far emptier than this
   * PC (see lib/snapshotGuard). Only for an admin who has confirmed it on screen.
   */
  forceCloudRefresh: () => Promise<void>;
  /**
   * Takes units out of one batch: written off (expired, damaged, lost) or sent back to its supplier.
   * Recorded as a stock movement and in the activity log. Returns false (with a message) if refused.
   */
  removeBatchStock: (input: { batchId: string; quantity: number; kind: RemovalKind; reason: string; note?: string }) => boolean;
  /**
   * Adds many products from a checked spreadsheet in one go (one state update, a few big uploads),
   * with their opening stock as batches. Rows are already validated (see lib/csvImport).
   */
  importProducts: (rows: ImportProductRow[]) => number;
  /** Adds many customers (and their opening balances) from a checked spreadsheet in one go. */
  importCustomers: (rows: ImportCustomerRow[]) => number;
  /** Gives a product that another PC's SKU blocked a new SKU, then uploads it again. */
  renameSkuOfFailedProduct: (changeId: string, sku: string) => boolean;
  /**
   * Admin: gives up on a change the database keeps rejecting, so it no longer blocks this PC from
   * receiving other PCs' changes. The change stays on this PC only, until a repair from the cloud.
   */
  discardFailedChange: (changeId: string) => boolean;
  /** Loads bills (and their lines and history) that may be older than memory holds. */
  ensureBillsLoaded: (ids: string[]) => Promise<void>;
  syncStatus: SyncStatus;
}

export type StockBatchUpdates = Partial<Pick<StockBatch, 'unitCost' | 'expiryDate' | 'supplierId'>>;

export interface SyncStatus {
  online: boolean;
  syncing: boolean;
  /** Changes saved on this device that are not in the cloud yet. */
  pending: number;
  /** Changes the database keeps rejecting; Sync now retries them. */
  failed: number;
  lastError?: string;
  lastSyncedAt: string | null;
  /** The database still needs MULTI_PC_SETUP.sql; changes wait on this device until then. */
  needsDbUpdate: boolean;
  /**
   * The database works but has no shift tables yet (MULTI_PC_SETUP.sql not run for version 4):
   * check-in/check-out stays on each PC. Nothing else is held up.
   */
  shiftsNeedDbUpdate: boolean;
  /** Check-in/check-out changes kept on this device until the database has the shift tables. */
  shiftsWaiting: number;
  /** Receiving other PCs' changes instantly. */
  live: boolean;
  /** Each change the database keeps rejecting, with the reason. */
  failedChanges: FailedChange[];
  /**
   * Set when the cloud copy was not applied because it looks far emptier than this PC's data.
   * This PC's data is kept; an admin can still force it from Sync.
   */
  cloudCopyRefused: string | null;
}

export interface FailedChange {
  id: string;
  /** What the change was, in plain words. */
  label: string;
  error?: string;
  since: string;
  /** A new product refused because its SKU is taken (on another PC): offer to rename it. */
  renameSku?: { productName: string; sku: string };
}

/** What a queued change was, in plain words (for the list of changes that could not upload). */
const SYNC_OP_LABELS: Record<string, string> = {
  order_with_items: 'Sale',
  sale: 'Sale',
  customer_add: 'New customer',
  customer_update: 'Customer edit',
  customer_delete: 'Customer deleted',
  customer_payment: 'Customer payment',
  customer_transaction_update: 'Ledger entry edit',
  customer_transaction_delete: 'Ledger entry deleted',
  customer_credit: 'Credit sale',
  customer_reminder_add: 'New reminder',
  customer_reminder_update: 'Reminder edit',
  customer_reminder_delete: 'Reminder deleted',
  supplier_add: 'New supplier',
  supplier_update: 'Supplier edit',
  supplier_delete: 'Supplier deleted',
  supplier_purchase_add: 'Supplier purchase',
  supplier_payment_add: 'Supplier payment',
  supplier_stock_receive: 'Stock received',
  supplier_stock_receive_batch: 'Stock received',
  supplier_schedule_add: 'New payment schedule',
  supplier_schedule_update: 'Payment schedule edit',
  supplier_schedule_delete: 'Payment schedule deleted',
  supplier_purchase_update: 'Supplier purchase edit',
  supplier_purchase_delete: 'Supplier purchase deleted',
  product_add: 'New product',
  product_update: 'Product edit',
  product_delete: 'Product deleted',
  db_writes: 'Saved changes',
  shift_writes: 'Check-in / check-out',
  stock_movement: 'Stock change',
  stock_movements: 'Stock changes',
};
const describeSyncOp = (type: string) => SYNC_OP_LABELS[type] ?? 'Change';

type PendingSyncOperationType =
  | 'order_with_items'
  /** A new sale as one database call (see pos_record_sale in MULTI_PC_SETUP.sql). */
  | 'sale'
  | 'customer_add'
  /** Several stock changes in one queue entry (an import). */
  | 'stock_movements'
  | 'customer_update'
  | 'customer_delete'
  | 'customer_payment'
  | 'customer_transaction_update'
  | 'customer_transaction_delete'
  | 'customer_credit'
  | 'customer_reminder_add'
  | 'customer_reminder_update'
  | 'customer_reminder_delete'
  | 'supplier_add'
  | 'supplier_update'
  | 'supplier_delete'
  | 'supplier_purchase_add'
  | 'supplier_payment_add'
  | 'supplier_stock_receive'
  | 'supplier_stock_receive_batch'
  | 'supplier_schedule_add'
  | 'supplier_schedule_update'
  | 'supplier_schedule_delete'
  | 'supplier_purchase_update'
  | 'supplier_purchase_delete'
  | 'product_add'
  | 'product_update'
  | 'product_delete'
  | 'db_writes'
  /** Check-in/check-out data; held back while the database has no shift tables (see SHIFTS_SCHEMA_VERSION). */
  | 'shift_writes'
  | 'stock_movement';

interface PendingSyncOperation {
  id: string;
  type: PendingSyncOperationType;
  payload: unknown;
  createdAt: string;
  retryCount: number;
  lastError?: string;
  /** Set aside after repeated database (not connection) errors so it can't block the queue. */
  parked?: boolean;
  /** Keeps changes made in the same millisecond in order when the queue is read back (see syncQueue.ts). */
  seq?: number;
}

/** An upload of check-in/check-out data, which needs the shift tables (database version 4). */
function isShiftOp(op: PendingSyncOperation): boolean {
  if (op.type === 'shift_writes') return true;
  // An earlier build of this feature queued them as plain db_writes.
  const writes = op.type === 'db_writes' ? (op.payload as { writes?: DbWrite[] })?.writes : undefined;
  return !!writes && writes.length > 0 && writes.every((w) => SHIFT_TABLES.includes(w.table));
}

interface SyncResult {
  synced: number;
  failed: number;
  reason?: 'offline' | 'signed-out' | 'unconfigured';
}

const DEFAULT_SETTINGS: StoreSettings = {
  storeName: 'Medical Store',
  address: '',
  phone: '',
  taxRate: 0,
  cardFeePercent: 2,
  receiptFooterMessage: 'Thank you for your visit. Get well soon!',
  allowNegativeStock: false,
};

// The upload queue lives in the local database (one row per change). localStorage only holds an
// emergency copy: written when the local database refuses the queue, and read at start-up in case
// an older version (which kept the whole queue there) or such a failure left changes in it.
const PENDING_SYNC_STORAGE_KEY = 'pos_pending_sync_ops_v1';

function readQueueEmergencyCopy(): PendingSyncOperation[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(PENDING_SYNC_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function clearQueueEmergencyCopy() {
  try {
    localStorage.removeItem(PENDING_SYNC_STORAGE_KEY);
  } catch {
    // Nothing to do: the next start reads it again and merges it harmlessly.
  }
}

let queueCopyWarned = false;
/** Keeps the whole queue in localStorage, the way older versions did. */
function writeQueueEmergencyCopy(ops: readonly PendingSyncOperation[]) {
  try {
    localStorage.setItem(PENDING_SYNC_STORAGE_KEY, JSON.stringify(ops));
    queueCopyWarned = false;
  } catch {
    // Storage full (only after a very long time offline): keep working, but say so once.
    if (!queueCopyWarned) {
      queueCopyWarned = true;
      toast.error('Too many changes waiting to upload. Connect to the internet soon so nothing is lost if the app is closed.');
    }
  }
}

let latestQueue: readonly PendingSyncOperation[] = [];
const queueWriter = createTableWriter(dexieRowStore(db.syncQueue), 'upload queue', {
  // The local database refused a write: keep a copy where the next start will find it.
  onError: () => writeQueueEmergencyCopy(latestQueue),
});

function calculateNextReminderDate(currentDate: string, frequency: ReminderFrequency): string {
  return nextDueDate(currentDate, frequency);
}

function calculateNextScheduleDate(currentDate: string, frequency: ScheduleFrequency): string {
  return nextDueDate(currentDate, frequency);
}

// Starting units and categories when there is no database (development only).
const SAMPLE_UNITS: Unit[] = [
  { id: 'unit-pcs', name: 'Pieces', description: 'Individual pieces' },
  { id: 'unit-tablet', name: 'Tablets', description: 'Single tablets' },
  { id: 'unit-capsule', name: 'Capsules', description: 'Single capsules' },
  { id: 'unit-strip', name: 'Strips', description: 'Strips of tablets or capsules' },
  { id: 'unit-bottle', name: 'Bottles', description: 'Syrups, suspensions, drops' },
  { id: 'unit-box', name: 'Boxes', description: 'Box or pack' },
  { id: 'unit-tube', name: 'Tubes', description: 'Creams and ointments' },
  { id: 'unit-vial', name: 'Vials/Ampoules', description: 'Injections' },
  { id: 'unit-sachet', name: 'Sachets', description: 'Single sachets' },
  { id: 'unit-ml', name: 'Milliliters', description: 'Volume in milliliters' },
];

const SAMPLE_CATEGORIES: Category[] = [
  { id: 'cat-tablets', name: 'Tablets', description: 'Tablet medicines' },
  { id: 'cat-capsules', name: 'Capsules', description: 'Capsule medicines' },
  { id: 'cat-syrups', name: 'Syrups & Suspensions', description: 'Liquid oral medicines' },
  { id: 'cat-injections', name: 'Injections', description: 'Injectable medicines' },
  { id: 'cat-drops', name: 'Drops', description: 'Eye, ear, nose and oral drops' },
  { id: 'cat-creams', name: 'Creams & Ointments', description: 'Applied to the skin' },
  { id: 'cat-surgical', name: 'Surgical', description: 'Dressings and surgical supplies' },
  { id: 'cat-baby', name: 'Baby Care', description: 'Baby food and care' },
  { id: 'cat-personal', name: 'Personal Care', description: 'Hygiene and personal care' },
  { id: 'cat-general', name: 'OTC / General', description: 'Over the counter and other items' },
];

// Sales save the product's cost so profit stays correct later. Until the `unit_cost_at_sale`
// column is added in Supabase (see SUPABASE_SETUP.sql), saving without it keeps sales working.
const isMissingCostColumnError = (error: { message?: string } | null | undefined) =>
  !!error?.message && error.message.includes('unit_cost_at_sale');

const withoutCostColumn = <T extends { unit_cost_at_sale?: unknown }>(rows: T[]) =>
  rows.map(({ unit_cost_at_sale: _cost, ...rest }) => rest);

// A bill can mention a product or customer deleted since (on this PC or another one). The database
// clears such links on rows it already has (on delete set null) but rejects new rows carrying them,
// which would hold up every later change. Those bills are saved without the link instead.
const isForeignKeyError = (
  error: { code?: string; message?: string; details?: string } | null | undefined,
  column: string
) => !!error && error.code === '23503' && `${error.message ?? ''} ${error.details ?? ''}`.includes(column);

const orderItemRow = (item: OrderItem) => ({
  id: item.id,
  order_id: item.orderId,
  // Empty (or null from the cloud) once the product no longer exists.
  product_id: item.productId || null,
  product_name: item.productName,
  product_sku: item.productSku,
  quantity: item.quantity,
  unit_price_at_sale: item.unitPriceAtSale,
  unit_cost_at_sale: item.unitCostAtSale ?? null,
  pack_name: item.packName ?? null,
  units_per_pack: item.unitsPerPack ?? null,
  batch_allocations: item.batchAllocations ?? null,
  discount_amount: item.discountAmount,
});
type OrderItemRow = ReturnType<typeof orderItemRow>;

async function upsertOrderItemRows(rows: OrderItemRow[]) {
  let { error } = await supabase.from('order_items').upsert(rows, { onConflict: 'id' });
  if (isMissingCostColumnError(error)) {
    ({ error } = await supabase.from('order_items').upsert(withoutCostColumn(rows), { onConflict: 'id' }));
  }
  if (!isForeignKeyError(error, 'product_id')) return error;
  // Lines of products deleted meanwhile keep their own name/SKU copy, just not the link.
  const ids = [...new Set(rows.map((r) => r.product_id).filter((id): id is string => !!id))];
  const { data, error: readError } = await supabase.from('products').select('id').in('id', ids);
  if (readError) return readError;
  const existing = new Set((data || []).map((p: { id: string }) => p.id));
  const unlinked = rows.map((r) => (r.product_id && !existing.has(r.product_id) ? { ...r, product_id: null } : r));
  ({ error } = await supabase.from('order_items').upsert(unlinked, { onConflict: 'id' }));
  if (isMissingCostColumnError(error)) {
    ({ error } = await supabase.from('order_items').upsert(withoutCostColumn(unlinked), { onConflict: 'id' }));
  }
  return error;
}

const orderUploadRow = (order: Order) => ({
  id: order.id,
  created_at: order.createdAt,
  cashier_id: order.cashierId,
  cashier_name: order.cashierName,
  subtotal: order.subtotal,
  tax_amount: order.taxAmount,
  discount_amount: order.discountAmount,
  total_amount: order.totalAmount,
  card_fee_amount: order.cardFeeAmount ?? 0,
  card_fee_rate: order.cardFeeRate ?? 0,
  rounding_amount: order.roundingAmount ?? 0,
  bill_discount_type: order.billDiscountType ?? null,
  bill_discount_value: order.billDiscountValue ?? null,
  payment_method: order.paymentMethod,
  status: order.status,
  // Sent as null when empty, so a value cleared on an edited bill is cleared in the cloud too.
  amount_tendered: order.amountTendered ?? null,
  change_given: order.changeGiven ?? null,
  client_name: order.clientName ?? null,
  client_phone: order.clientPhone ?? null,
  transfer_type: order.transferType ?? null,
  transaction_id: order.transactionId ?? null,
  customer_id: order.customerId || null,
  original_order_id: order.originalOrderId ?? null,
  till_id: order.tillId ?? null,
  bill_no: order.billNo ?? null,
  payments: order.payments ?? null,
});

const customerTransactionRow = (t: CustomerTransaction) => ({
  id: t.id,
  customer_id: t.customerId,
  order_id: t.orderId,
  type: t.type,
  amount: t.amount,
  payment_method: t.paymentMethod,
  card_fee_rate: t.cardFeeRate,
  card_fee_amount: t.cardFeeAmount,
  total_charged: t.totalCharged,
  description: t.description,
  created_at: t.createdAt,
});

const orderEditLogRow = (log: OrderEditLog) => ({
  id: log.id,
  order_id: log.orderId,
  edited_by: log.editedBy,
  edited_at: log.editedAt,
  changes_summary: log.changesSummary,
  previous_order: log.previousOrder ?? null,
  previous_items: log.previousItems ?? null,
});

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Saved rows plus what is already in memory; the in-memory copy wins (it is the newer one). */
function mergeById<T extends { id: string }>(stored: T[], current: T[]): T[] {
  if (current.length === 0) return stored;
  const ids = new Set(current.map((item) => item.id));
  return [...current, ...stored.filter((item) => !ids.has(item.id))];
}

/** Database row for a shift. Empty fields are sent as null so a re-upload clears them too. */
const cashShiftRow = (s: CashShift) => ({
  id: s.id,
  user_id: s.userId,
  user_name: s.userName,
  till_id: s.tillId ?? null,
  till_name: s.tillName ?? null,
  opened_at: s.openedAt,
  opening_cash: s.openingCash,
  opening_note: s.openingNote ?? null,
  closed_at: s.closedAt ?? null,
  closed_by: s.closedBy ?? null,
  counted_cash: s.countedCash ?? null,
  expected_cash: s.expectedCash ?? null,
  difference: s.difference ?? null,
  summary: s.summary ?? null,
  denominations: s.denominations ?? null,
  closing_note: s.closingNote ?? null,
});

const cashMovementRow = (m: CashMovement) => ({
  id: m.id,
  shift_id: m.shiftId,
  type: m.type,
  kind: m.kind,
  amount: m.amount,
  reason: m.reason,
  order_id: m.orderId ?? null,
  customer_transaction_id: m.customerTransactionId ?? null,
  till_id: m.tillId ?? null,
  created_by: m.createdBy,
  created_at: m.createdAt,
});

/**
 * A plain database write. Used for queued changes that have no dedicated operation type.
 * Inserts are sent as upserts so a retry after a lost response never creates a duplicate.
 */
type DbWrite =
  | { table: string; kind: 'upsert'; rows: Record<string, unknown> | Record<string, unknown>[]; ignoreDuplicates?: boolean }
  | { table: string; kind: 'update'; values: Record<string, unknown>; eq: [string, unknown] }
  | { table: string; kind: 'delete'; eq?: [string, unknown]; in?: [string, unknown[]] };

// Customer and supplier totals are kept by the database from their ledgers (MULTI_PC_SETUP.sql), so
// two PCs can never overwrite each other's figures. The app only shows them; it never uploads them.
const SERVER_MANAGED_COLUMNS: Record<string, string[]> = {
  customers: ['total_credit', 'total_paid', 'balance'],
  suppliers: ['total_purchased', 'total_paid', 'balance'],
};

function withoutServerTotals<T extends Record<string, unknown>>(table: string, values: T): Partial<T> {
  const managed = SERVER_MANAGED_COLUMNS[table];
  if (!managed) return values;
  return Object.fromEntries(Object.entries(values).filter(([key]) => !managed.includes(key))) as Partial<T>;
}

/** Updates a customer/supplier row, leaving out the totals the database maintains. */
async function updateWithoutTotals(table: 'customers' | 'suppliers', values: Record<string, unknown> | undefined, id: string) {
  const rest = withoutServerTotals(table, values || {});
  if (Object.keys(rest).length === 0) return;
  const { error } = await supabase.from(table).update(rest).eq('id', id);
  if (error) throw error;
}

/**
 * A supplier ledger entry as a database row. Description and date are required there, so an entry
 * queued without them (by an older version) still uploads instead of being rejected for ever.
 */
function supplierPurchaseRow(p: SupplierPurchase) {
  return {
    id: p.id,
    supplier_id: p.supplierId,
    description: p.description?.trim() || (p.amount < 0 ? 'Payment to supplier' : 'Purchase'),
    amount: p.amount,
    purchase_date: p.purchaseDate || toLocalISODate(p.createdAt ? new Date(p.createdAt) : new Date()),
    invoice_number: p.invoiceNumber,
    created_at: p.createdAt,
  };
}

/**
 * A new batch as a database row. It is uploaded empty: its units arrive as movements, so a retried
 * upload can never reset a quantity another PC has changed since.
 */
const stockBatchRow = (b: StockBatch) => ({
  id: b.id,
  product_id: b.productId,
  supplier_id: b.supplierId ?? null,
  purchase_id: b.purchaseId ?? null,
  invoice_number: b.invoiceNumber ?? null,
  unit_cost: b.unitCost,
  quantity_received: b.quantityReceived,
  quantity_remaining: 0,
  expiry_date: b.expiryDate || null,
  received_at: b.receivedAt,
  note: b.note ?? null,
  exchange_id: b.exchangeId ?? null,
  replaces_batch_id: b.replacesBatchId ?? null,
});

const supplierExchangeRow = (e: SupplierExchange) => ({
  id: e.id,
  supplier_id: e.supplierId,
  invoice_number: e.invoiceNumber,
  exchange_date: e.exchangeDate,
  note: e.note ?? null,
  items: e.items,
  created_by: e.createdBy ?? null,
  created_at: e.createdAt,
});

/** A stock change, applied by the database exactly once (see apply_stock_movement). */
interface StockMovement {
  id: string;
  productId: string;
  delta: number;
  reason: string;
  orderId?: string;
  createdAt: string;
  /** The batch that changes too. */
  batchId?: string;
}

async function applyStockMovement(m: StockMovement) {
  const { error } = await supabase.rpc(m.batchId ? 'apply_batch_movement' : 'apply_stock_movement', {
    p_id: m.id,
    p_product_id: m.productId,
    ...(m.batchId ? { p_batch_id: m.batchId } : {}),
    p_delta: m.delta,
    p_reason: m.reason,
    p_order_id: m.orderId ?? null,
    p_created_at: m.createdAt,
  });
  if (error) throw error;
}

async function runDbWrite(write: DbWrite): Promise<void> {
  const table = supabase.from(write.table);
  let result: { error: { message?: string } | null };
  if (write.kind === 'upsert') {
    result = await table.upsert(write.rows, { onConflict: 'id', ignoreDuplicates: write.ignoreDuplicates });
    if (isMissingCostColumnError(result.error) && Array.isArray(write.rows)) {
      result = await supabase.from(write.table).upsert(withoutCostColumn(write.rows), { onConflict: 'id' });
    }
  } else if (write.kind === 'update') {
    const values = withoutServerTotals(write.table, write.values);
    if (Object.keys(values).length === 0) return;
    result = await table.update(values).eq(write.eq[0], write.eq[1]);
  } else if (write.in) {
    result = await table.delete().in(write.in[0], write.in[1]);
  } else if (write.eq) {
    result = await table.delete().eq(write.eq[0], write.eq[1]);
  } else {
    throw new Error('Refusing to delete without a filter');
  }
  if (result.error) throw result.error;
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error) return String((error as { message: unknown }).message);
  return 'Unknown sync error';
}

/** Connection problems (and expired logins) are retried for ever; anything else is a database rejection. */
function isTransientSyncError(message: string): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  return /failed to fetch|fetch failed|networkerror|network request failed|load failed|timed out|timeout|abort|err_|enotfound|econn|jwt|401|503|502|504/i.test(
    message
  );
}

const MAX_DATABASE_ERROR_RETRIES = 5;
// How often the background check runs. With live updates working, a full reload from the cloud
// only happens every FULL_REFRESH_WHEN_LIVE_MS as a safety net.
// Each local table is saved by its own writer, which writes only the rows that changed since the
// last save (see lib/localPersist). Saving used to rewrite whole tables after every sale.
const writers = {
  products: createTableWriter(dexieRowStore(db.products), 'products'),
  units: createTableWriter(dexieRowStore(db.units), 'units'),
  categories: createTableWriter(dexieRowStore(db.categories), 'categories'),
  customers: createTableWriter(dexieRowStore(db.customers), 'customers'),
  customerTransactions: createTableWriter(dexieRowStore(db.customerTransactions), 'customer transactions'),
  customerReminders: createTableWriter(dexieRowStore(db.customerReminders), 'customer reminders'),
  suppliers: createTableWriter(dexieRowStore(db.suppliers), 'suppliers'),
  supplierPurchases: createTableWriter(dexieRowStore(db.supplierPurchases), 'supplier purchases'),
  supplierPaymentSchedules: createTableWriter(dexieRowStore(db.supplierPaymentSchedules), 'supplier payment schedules'),
  cashShifts: createTableWriter(dexieRowStore(db.cashShifts), 'shifts'),
  cashMovements: createTableWriter(dexieRowStore(db.cashMovements), 'cash movements'),
  stockBatches: createTableWriter(dexieRowStore(db.stockBatches), 'stock batches'),
  supplierExchanges: createTableWriter(dexieRowStore(db.supplierExchanges), 'supplier exchanges'),
  // Memory holds only recent bills (see lib/history): these writers add and replace rows but never
  // delete, so bills leaving memory stay in the local database. Real deletions go through
  // deleteHistoryRows.
  orders: createTableWriter(dexiePutOnlyStore(db.orders), 'orders'),
  orderItems: createTableWriter(dexiePutOnlyStore(db.orderItems), 'order items'),
  orderEditLogs: createTableWriter(dexiePutOnlyStore(db.orderEditLogs), 'bill history'),
  heldCarts: createTableWriter(dexieRowStore(db.heldCarts), 'held carts'),
};

type WriterRows<K extends keyof typeof writers> = (typeof writers)[K] extends TableWriter<infer Row> ? Row[] : never;

/** Reads a table from this device and tells its writer the table holds exactly that. */
async function loadTable<K extends keyof typeof writers>(name: K): Promise<WriterRows<K>> {
  const rows = (await loadArrayFromDexie(name)) as WriterRows<K>;
  (writers[name] as { prime(rows: readonly unknown[]): void }).prime(rows);
  return rows;
}

// How often the background check runs (it uploads anything waiting, or decides on a full reload).
const BACKGROUND_REFRESH_MS = 60000;
// A full reload of every table from the cloud. While the live connection is up, other PCs' changes
// arrive on their own and this is only a safety net; without it, it is the only way changes arrive.
const FULL_REFRESH_WHEN_LIVE_MS = 60 * 60000;
const FULL_REFRESH_WHEN_NOT_LIVE_MS = 3 * 60000;
// With changes-only syncing a check costs little, so it runs more often than a full download could.
const DELTA_REFRESH_WHEN_LIVE_MS = 5 * 60000;
const DELTA_REFRESH_WHEN_NOT_LIVE_MS = 2 * 60000;
// After a failed changes-only download, wait this long before trying it again.
const DELTA_RETRY_MS = 60 * 60000;
// A reload waits for a quiet till: an empty cart and no change of this PC for this long. It is not
// put off for ever though: after this many times the interval it happens regardless.
const IDLE_BEFORE_REFRESH_MS = 30000;
const REFRESH_OVERDUE_FACTOR = 3;
// The database version this app needs (see MULTI_PC_SETUP.sql); uploads wait until it is there.
const REQUIRED_SCHEMA_VERSION = 12;
// Check-in/check-out shifts need version 4, but it is optional: until the database has it, shifts
// stay on this PC (and upload once it is there) while everything else uploads as usual.
const SHIFTS_SCHEMA_VERSION = 4;
const SHIFT_TABLES = ['cash_shifts', 'cash_movements'];
// How often to look again whether the database has been updated for shifts.
const SHIFTS_RECHECK_MS = 2 * 60000;
// Tables whose changes on other PCs are applied here as they happen (plus SHIFT_TABLES once the
// database has them).
const LIVE_TABLES = [
  'products', 'orders', 'order_items', 'customers', 'customer_transactions', 'customer_reminders',
  'suppliers', 'supplier_purchases', 'supplier_payment_schedules', 'categories', 'units', 'store_settings',
  'order_edit_logs', 'stock_batches', 'supplier_exchanges',
];

interface LiveChange {
  table: string;
  eventType: 'INSERT' | 'UPDATE' | 'DELETE';
  row: Record<string, unknown>;
  oldRow: Record<string, unknown>;
}

/** Two sets of allocations as one, adding up units from the same batch. */
function mergeAllocations(first: BatchAllocation[], second: BatchAllocation[]): BatchAllocation[] {
  const merged = first.map((a) => ({ ...a }));
  for (const a of second) {
    const same = merged.find((m) => m.batchId === a.batchId);
    if (same) same.quantity += a.quantity;
    else merged.push({ ...a });
  }
  return merged;
}

function generateId(): string {
  return `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
}

const CART_DRAFT_KEY = 'pos:cartDraft';
interface CartDraft {
  lines: { id: string; packId?: string; quantity: number; discountAmount: number; discountType: 'fixed' | 'percentage' }[];
  globalDiscount: number;
  globalDiscountType: 'fixed' | 'percentage';
  cartTaxOverride: number | null;
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();

  const [products, setProducts] = useState<Product[]>([]);
  const [units, setUnits] = useState<Unit[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [orderItems, setOrderItems] = useState<OrderItem[]>([]);
  const [settings, setSettings] = useState<StoreSettings>(DEFAULT_SETTINGS);
  const [cart, setCart] = useState<CartItem[]>([]);
  const cartRef = useRef(cart);
  cartRef.current = cart;
  const [globalDiscount, setGlobalDiscountState] = useState(0);
  const [globalDiscountType, setGlobalDiscountType] = useState<'fixed' | 'percentage'>('fixed');
  // Tax % typed for the open sale; null = use the store's tax rate (settings.taxRate).
  const [cartTaxOverride, setCartTaxOverride] = useState<number | null>(null);
  const [heldCarts, setHeldCarts] = useState<HeldCart[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [customerTransactions, setCustomerTransactions] = useState<CustomerTransaction[]>([]);
  const [customerReminders, setCustomerReminders] = useState<CustomerReminder[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [supplierPurchases, setSupplierPurchases] = useState<SupplierPurchase[]>([]);
  const [supplierPaymentSchedules, setSupplierPaymentSchedules] = useState<SupplierPaymentSchedule[]>([]);
  const [orderEditLogs, setOrderEditLogs] = useState<OrderEditLog[]>([]);
  const [cashShifts, setCashShifts] = useState<CashShift[]>([]);
  const [cashMovements, setCashMovements] = useState<CashMovement[]>([]);
  const [stockBatches, setStockBatches] = useState<StockBatch[]>([]);
  const [supplierExchanges, setSupplierExchanges] = useState<SupplierExchange[]>([]);
  // Starts empty and is filled by loadSavedQueue (below) as soon as the local database has been read.
  const [pendingSyncOps, setPendingSyncOps] = useState<PendingSyncOperation[]>([]);
  const [loading, setLoading] = useState(true);
  // Local (IndexedDB) copies are only written once the initial load has finished,
  // otherwise the empty startup state would wipe them before they are read.
  const [isHydrated, setIsHydrated] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const pendingSyncTimer = useRef<number | null>(null);
  const signedInRef = useRef(!!user);
  signedInRef.current = !!user;
  // Always the latest products, so stock maths never starts from a stale snapshot.
  const productsRef = useRef<Product[]>([]);
  productsRef.current = products;
  // The ref is the source of truth for the queue (state mirrors it for rendering and saving), so
  // timers and in-flight runs never act on a stale copy.
  const pendingSyncOpsRef = useRef<PendingSyncOperation[]>(pendingSyncOps);
  // Until the saved queue has been read and merged in, nothing may be saved over it (an empty or
  // short list would delete changes from the last session), uploaded, or compared with the cloud.
  const queueReadyRef = useRef(false);
  const queueDbOkRef = useRef(true);
  const queueLoadRef = useRef<Promise<void> | null>(null);
  const persistQueue = useCallback((ops: PendingSyncOperation[]) => {
    latestQueue = ops;
    if (!queueReadyRef.current) return;
    if (queueDbOkRef.current) queueWriter.save(ops);
    else writeQueueEmergencyCopy(ops);
  }, []);
  const updateQueue = useCallback((fn: (ops: PendingSyncOperation[]) => PendingSyncOperation[]) => {
    const next = fn(pendingSyncOpsRef.current);
    pendingSyncOpsRef.current = next;
    setPendingSyncOps(next);
    persistQueue(next);
  }, [persistQueue]);

  /** Reads the queue saved on this device and merges it with anything queued meanwhile. Runs once. */
  const loadSavedQueue = useCallback((): Promise<void> => {
    if (!queueLoadRef.current) {
      queueLoadRef.current = restoreQueue<PendingSyncOperation>({
        readStored: () => db.syncQueue.toArray() as Promise<PendingSyncOperation[]>,
        readEmergencyCopy: readQueueEmergencyCopy,
        queuedSoFar: () => pendingSyncOpsRef.current,
        publish: (merged, stored) => {
          queueDbOkRef.current = stored !== null;
          if (stored !== null) queueWriter.prime(stored);
          queueReadyRef.current = true;
          pendingSyncOpsRef.current = merged;
          setPendingSyncOps(merged);
          persistQueue(merged);
        },
        savedToDatabase: async () => {
          await queueWriter.idle();
          return queueWriter.isSynced();
        },
        clearEmergencyCopy: clearQueueEmergencyCopy,
      }).then((merged) => {
        // Changes left from the last session upload now, without waiting for the next timer.
        if (merged.length > 0) void processQueueRef.current();
      });
    }
    return queueLoadRef.current;
  }, [persistQueue]);
  const processingRef = useRef<Promise<SyncResult> | null>(null);
  const processQueueRef = useRef<() => Promise<SyncResult>>(async () => ({ synced: 0, failed: 0 }));
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [cloudCopyRefused, setCloudCopyRefused] = useState<string | null>(null);
  const cloudCopyRefusedRef = useRef<string | null>(null);
  const [isOnline, setIsOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  const [needsDbUpdate, setNeedsDbUpdate] = useState(false);
  // Whether the database has the shift tables: unknown until asked, then missing or ready.
  const [shiftsDb, setShiftsDb] = useState<'unknown' | 'missing' | 'ready'>('unknown');
  const shiftsReadyRef = useRef(false);
  const lastShiftsCheckRef = useRef(0);
  /** Records what the database said its version is (for the shift tables). */
  const noteServerVersion = useCallback((version: number) => {
    lastShiftsCheckRef.current = Date.now();
    const ready = version >= SHIFTS_SCHEMA_VERSION;
    shiftsReadyRef.current = ready;
    setShiftsDb(ready ? 'ready' : 'missing');
  }, []);
  /** Uploads that wait without blocking the rest: set aside after errors, or shifts the database can't take yet. */
  const isOnHold = useCallback(
    (op: PendingSyncOperation) => !!op.parked || (!shiftsReadyRef.current && isShiftOp(op)),
    []
  );
  const [isLive, setIsLive] = useState(false);
  const isLiveRef = useRef(false);
  const serverReadyRef = useRef(false);
  // Live changes from other PCs that arrived while this PC still had uploads waiting.
  const liveBufferRef = useRef<LiveChange[]>([]);
  const flushLiveBufferRef = useRef<() => void>(() => {});
  const lastFullRefreshRef = useRef(0);
  // When this PC last saved a change, so a background reload can wait for a quiet moment.
  const lastLocalChangeRef = useRef(0);

  const scheduleSync = useCallback((delayMs: number) => {
    if (pendingSyncTimer.current !== null) window.clearTimeout(pendingSyncTimer.current);
    pendingSyncTimer.current = window.setTimeout(() => {
      pendingSyncTimer.current = null;
      void processQueueRef.current();
    }, delayMs);
  }, []);

  // Every cloud write goes through this queue, in order. The change is already shown and saved on
  // this device; the queue uploads it in the background straight away and keeps retrying while
  // the internet is down. (Writing directly could let an older queued change land after a newer one.)
  const enqueuePendingSync = useCallback(
    (type: PendingSyncOperationType, payload: unknown) => {
      lastLocalChangeRef.current = Date.now();
      updateQueue((ops) => [
        ...ops,
        { id: generateId(), type, payload, createdAt: new Date().toISOString(), retryCount: 0, seq: nextSeq() },
      ]);
      scheduleSync(0);
    },
    [updateQueue, scheduleSync]
  );

  const executePendingSyncOperation = useCallback(async (op: PendingSyncOperation) => {
    switch (op.type) {
      case 'order_with_items': {
        // A new bill, an exchange, or an edited bill (the whole bill again, plus the lines it no longer has).
        const payload = op.payload as { order: Order; orderItems: OrderItem[]; removeItemIds?: string[] };
        const { order, orderItems, removeItemIds } = payload;
        const orderRow = orderUploadRow(order);
        let { error: orderError } = await supabase.from('orders').upsert(orderRow, { onConflict: 'id' });
        if (isForeignKeyError(orderError, 'customer_id')) {
          // The customer was deleted meanwhile: keep the sale, without the link.
          ({ error: orderError } = await supabase.from('orders').upsert({ ...orderRow, customer_id: null }, { onConflict: 'id' }));
        }
        if (orderError) throw orderError;

        // New lines are written before old ones are removed, so a failure never leaves the bill empty.
        const itemsError = await upsertOrderItemRows(orderItems.map(orderItemRow));
        if (itemsError) throw itemsError;

        if (removeItemIds && removeItemIds.length > 0) {
          const { error } = await supabase.from('order_items').delete().in('id', removeItemIds);
          if (error) throw error;
        }
        return;
      }

      case 'sale': {
        // The whole sale in one transaction; every part is skipped if it is already there (retries).
        const payload = op.payload as {
          order: Order;
          orderItems: OrderItem[];
          movements: StockMovement[];
          ledger?: CustomerTransaction;
        };
        const { error } = await supabase.rpc('pos_record_sale', {
          p: {
            order: orderUploadRow(payload.order),
            items: payload.orderItems.map(orderItemRow),
            movements: payload.movements.map((m) => ({
              id: m.id,
              product_id: m.productId,
              batch_id: m.batchId ?? null,
              delta: m.delta,
              reason: m.reason,
              order_id: m.orderId ?? null,
              created_at: m.createdAt,
            })),
            ledger: payload.ledger ? customerTransactionRow(payload.ledger) : null,
          },
        });
        if (error) throw error;
        return;
      }

      case 'product_add': {
        // omitStock: the opening stock is a separate stock movement, so a retried upsert can never
        // reset stock that other PCs have changed since.
        const payload = op.payload as { newProduct: Product; omitStock?: boolean };
        const p = payload.newProduct;
        const { error } = await supabase.from('products').upsert(
          {
            ...(payload.omitStock ? {} : { stock_quantity: p.stockQuantity }),
            id: p.id,
            sku: p.sku,
            name: p.name,
            description: p.description,
            category_id: p.categoryId,
            unit_id: p.unitId,
            cost_price: p.costPrice,
            selling_price: p.sellingPrice,
            low_stock_threshold: p.lowStockThreshold,
            expiry_date: p.expiryDate || null,
            barcode: p.barcode || null,
            barcode_enabled: p.barcodeEnabled || false,
            packs: p.packs && p.packs.length > 0 ? p.packs : null,
            allow_decimal: p.allowDecimal || false,
          },
          { onConflict: 'id' }
        );
        if (error) throw error;
        return;
      }

      case 'product_update': {
        const payload = op.payload as { id: string; dbUpdates: Record<string, unknown> };
        const { error } = await supabase
          .from('products')
          .update(payload.dbUpdates)
          .eq('id', payload.id);
        if (error) throw error;
        return;
      }

      case 'product_delete': {
        const payload = op.payload as { ids: string[] };
        const { error } = await supabase
          .from('products')
          .delete()
          .in('id', payload.ids);
        if (error) throw error;
        return;
      }

      case 'customer_add': {
        const payload = op.payload as { customer: Customer };
        const c = payload.customer;
        const { error } = await supabase
          .from('customers')
          .upsert(
            {
              id: c.id,
              name: c.name,
              phone: c.phone,
              address: c.address,
              nic: c.nic,
              credit_limit: c.creditLimit ?? null,
              created_at: c.createdAt,
            },
            { onConflict: 'id' }
          );
        if (error) throw error;
        return;
      }

      case 'customer_update': {
        const payload = op.payload as { id: string; dbUpdates: Record<string, unknown> };
        await updateWithoutTotals('customers', payload.dbUpdates, payload.id);
        return;
      }

      case 'customer_delete': {
        const payload = op.payload as { id: string };
        const { error } = await supabase
          .from('customers')
          .delete()
          .eq('id', payload.id);
        if (error) throw error;
        return;
      }

      // The customer's totals follow from the ledger entry in the database. (Older queued entries
      // also carry totals; those are ignored.)
      case 'customer_payment':
      case 'customer_credit': {
        const payload = op.payload as { transaction: CustomerTransaction };
        const t = payload.transaction;
        const { error } = await supabase.from('customer_transactions').upsert(customerTransactionRow(t), { onConflict: 'id' });
        if (error) throw error;
        return;
      }

      case 'customer_reminder_add': {
        const payload = op.payload as { reminder: CustomerReminder };
        const r = payload.reminder;
        const { error } = await supabase.from('customer_reminders').upsert(
          {
            id: r.id,
            customer_id: r.customerId,
            frequency: r.frequency,
            next_reminder_date: r.nextReminderDate,
            is_active: r.isActive,
            note: r.note,
            created_at: r.createdAt,
            last_triggered_at: r.lastTriggeredAt,
          },
          { onConflict: 'id' }
        );
        if (error) throw error;
        return;
      }

      case 'customer_reminder_update': {
        const payload = op.payload as { id: string; dbUpdates: Record<string, unknown> };
        const { error } = await supabase
          .from('customer_reminders')
          .update(payload.dbUpdates)
          .eq('id', payload.id);
        if (error) throw error;
        return;
      }

      case 'customer_reminder_delete': {
        const payload = op.payload as { id: string };
        const { error } = await supabase
          .from('customer_reminders')
          .delete()
          .eq('id', payload.id);
        if (error) throw error;
        return;
      }

      case 'supplier_add': {
        const payload = op.payload as { supplier: Supplier };
        const s = payload.supplier;
        const { error } = await supabase.from('suppliers').upsert(
          {
            id: s.id,
            name: s.name,
            phone: s.phone,
            address: s.address,
            contact_person: s.contactPerson,
            notes: s.notes,
            created_at: s.createdAt,
          },
          { onConflict: 'id' }
        );
        if (error) throw error;
        return;
      }

      case 'supplier_update': {
        const payload = op.payload as { id: string; dbUpdates: Record<string, unknown> };
        await updateWithoutTotals('suppliers', payload.dbUpdates, payload.id);
        return;
      }

      case 'supplier_delete': {
        const payload = op.payload as { id: string };
        const { error } = await supabase
          .from('suppliers')
          .delete()
          .eq('id', payload.id);
        if (error) throw error;
        return;
      }

      // The supplier's totals follow from the ledger entry in the database. (Older queued entries
      // also carry totals; those are ignored.)
      case 'supplier_purchase_add':
      case 'supplier_payment_add': {
        const payload = op.payload as { purchase: SupplierPurchase };
        const { error } = await supabase
          .from('supplier_purchases')
          .upsert(supplierPurchaseRow(payload.purchase), { onConflict: 'id' });
        if (error) throw error;
        return;
      }

      case 'supplier_stock_receive': {
        const payload = op.payload as {
          productId: string;
          newStockQuantity: number;
          purchase: SupplierPurchase;
          supplierId: string;
          newTotalPurchased: number;
          newTotalPaid: number;
          newBalance: number;
        };

        const [productResult, purchaseResult] = await Promise.all([
          supabase
            .from('products')
            .update({ stock_quantity: payload.newStockQuantity })
            .eq('id', payload.productId),
          supabase.from('supplier_purchases').upsert(
            {
              id: payload.purchase.id,
              supplier_id: payload.purchase.supplierId,
              description: payload.purchase.description,
              amount: payload.purchase.amount,
              purchase_date: payload.purchase.purchaseDate,
              invoice_number: payload.purchase.invoiceNumber,
              created_at: payload.purchase.createdAt,
            },
            { onConflict: 'id' }
          ),
        ]);

        if (productResult.error || purchaseResult.error) {
          throw productResult.error || purchaseResult.error;
        }
        return;
      }

      case 'supplier_stock_receive_batch': {
        const payload = op.payload as {
          productUpdates?: Array<{ productId: string; newStockQuantity: number; newCostPrice: number }>;
          productUpserts?: Product[];
          /** Newest entries: just the cost and expiry that changed (the rest of the row is left alone). */
          productPatches?: Array<{ productId: string; costPrice: number; expiryDate: string | null }>;
          /** Newer entries: received stock arrives as movements and product rows carry no stock figure. */
          stockMovements?: StockMovement[];
          purchases: SupplierPurchase[];
          batches?: StockBatch[];
        };
        const viaMovements = Array.isArray(payload.stockMovements);

        // Products first: a new batch row must exist before stock is added to it.
        if (payload.productUpserts && payload.productUpserts.length > 0) {
          const { error } = await supabase.from('products').upsert(
            payload.productUpserts.map((p) => ({
              ...(viaMovements ? {} : { stock_quantity: p.stockQuantity }),
              id: p.id,
              sku: p.sku,
              name: p.name,
              description: p.description,
              category_id: p.categoryId,
              unit_id: p.unitId,
              cost_price: p.costPrice,
              selling_price: p.sellingPrice,
              low_stock_threshold: p.lowStockThreshold,
              expiry_date: p.expiryDate || null,
              barcode: p.barcode || null,
              barcode_enabled: p.barcodeEnabled,
            })),
            { onConflict: 'id' }
          );
          if (error) throw error;
        } else if (payload.productPatches && payload.productPatches.length > 0) {
          const results = await Promise.all(
            payload.productPatches.map((p) =>
              supabase.from('products').update({ cost_price: p.costPrice, expiry_date: p.expiryDate }).eq('id', p.productId)
            )
          );
          const failed = results.find((r) => r.error);
          if (failed?.error) throw failed.error;
        } else if (payload.productUpdates && payload.productUpdates.length > 0) {
          for (const item of payload.productUpdates) {
            const { error } = await supabase
              .from('products')
              .update({ stock_quantity: item.newStockQuantity, cost_price: item.newCostPrice })
              .eq('id', item.productId);
            if (error) throw error;
          }
        }
        if (payload.batches && payload.batches.length > 0) {
          const { error } = await supabase
            .from('stock_batches')
            .upsert(payload.batches.map(stockBatchRow), { onConflict: 'id', ignoreDuplicates: true });
          if (error) throw error;
        }
        for (const movement of payload.stockMovements || []) await applyStockMovement(movement);

        // The supplier's totals follow from these ledger entries in the database.
        const { error } = await supabase
          .from('supplier_purchases')
          .upsert(payload.purchases.map(supplierPurchaseRow), { onConflict: 'id' });
        if (error) throw error;
        return;
      }

      case 'supplier_schedule_add': {
        const payload = op.payload as { schedule: SupplierPaymentSchedule };
        const s = payload.schedule;
        const { error } = await supabase.from('supplier_payment_schedules').upsert(
          {
            id: s.id,
            supplier_id: s.supplierId,
            frequency: s.frequency,
            next_payment_date: s.nextPaymentDate,
            amount: s.amount,
            is_active: s.isActive,
            note: s.note,
            created_at: s.createdAt,
            last_paid_at: s.lastPaidAt,
          },
          { onConflict: 'id' }
        );
        if (error) throw error;
        return;
      }

      case 'supplier_schedule_update': {
        const payload = op.payload as { id: string; dbUpdates: Record<string, unknown> };
        const { error } = await supabase
          .from('supplier_payment_schedules')
          .update(payload.dbUpdates)
          .eq('id', payload.id);
        if (error) throw error;
        return;
      }

      case 'supplier_schedule_delete': {
        const payload = op.payload as { id: string };
        const { error } = await supabase
          .from('supplier_payment_schedules')
          .delete()
          .eq('id', payload.id);
        if (error) throw error;
        return;
      }

      case 'customer_transaction_update': {
        const payload = op.payload as {
          id: string;
          dbUpdates?: Record<string, unknown>;
          updates?: { amount?: number; description?: string };
          customerId?: string;
          customerUpdates?: Record<string, unknown>;
        };
        // `updates` is the payload shape written by older app versions.
        const txUpdates: Record<string, unknown> = payload.dbUpdates ?? {};
        if (!payload.dbUpdates && payload.updates) {
          if (payload.updates.amount !== undefined) txUpdates.amount = payload.updates.amount;
          if (payload.updates.description !== undefined) txUpdates.description = payload.updates.description;
        }

        // The customer's totals follow from the edited entry in the database.
        if (Object.keys(txUpdates).length > 0) {
          const { error } = await supabase.from('customer_transactions').update(txUpdates).eq('id', payload.id);
          if (error) throw error;
        }
        return;
      }

      case 'customer_transaction_delete': {
        const payload = op.payload as {
          id: string;
          customerId?: string;
          customerUpdates?: Record<string, unknown>;
        };
        // The customer's totals follow from the removed entry in the database.
        const { error } = await supabase.from('customer_transactions').delete().eq('id', payload.id);
        if (error) throw error;
        return;
      }

      case 'supplier_purchase_update': {
        const payload = op.payload as {
          id: string;
          dbUpdates?: Record<string, unknown>;
          updates?: { amount?: number; description?: string };
          supplierId?: string;
          supplierUpdates?: Record<string, unknown>;
        };
        const purchaseUpdates: Record<string, unknown> = { ...(payload.dbUpdates ?? {}) };
        if (!payload.dbUpdates && payload.updates) {
          if (payload.updates.amount !== undefined) purchaseUpdates.amount = payload.updates.amount;
          if (payload.updates.description !== undefined) purchaseUpdates.description = payload.updates.description;
        }
        // Description and date are required in the database: an empty one would be rejected for ever.
        if ('description' in purchaseUpdates && !String(purchaseUpdates.description ?? '').trim()) delete purchaseUpdates.description;
        if ('purchase_date' in purchaseUpdates && !purchaseUpdates.purchase_date) delete purchaseUpdates.purchase_date;

        // The supplier's totals follow from the edited entry in the database.
        if (Object.keys(purchaseUpdates).length > 0) {
          const { error } = await supabase.from('supplier_purchases').update(purchaseUpdates).eq('id', payload.id);
          if (error) throw error;
        }
        return;
      }

      case 'supplier_purchase_delete': {
        const payload = op.payload as {
          id: string;
          supplierId?: string;
          supplierUpdates?: Record<string, unknown>;
        };
        // The supplier's totals follow from the removed entry in the database.
        const { error } = await supabase.from('supplier_purchases').delete().eq('id', payload.id);
        if (error) throw error;
        return;
      }

      case 'stock_movement': {
        await applyStockMovement((op.payload as { movement: StockMovement }).movement);
        return;
      }

      // An import's opening stock: in order, each applied once by the database (safe to retry).
      case 'stock_movements': {
        for (const movement of (op.payload as { movements: StockMovement[] }).movements) await applyStockMovement(movement);
        return;
      }

      case 'db_writes':
      case 'shift_writes': {
        const payload = op.payload as { writes: DbWrite[] };
        // In order: e.g. new bill lines are written before the old ones are removed.
        for (const write of payload.writes) await runDbWrite(write);
        return;
      }

      default:
        // Never report an operation we cannot run as synced: keep it queued with a visible error.
        throw new Error(`Unknown sync operation: ${String((op as { type: string }).type)}`);
    }
  }, []);

  /**
   * Uploads wait until the database has the multi-PC update: stock and balances are applied by
   * the database itself. Until then changes stay safely queued on this device.
   */
  const checkServerReady = useCallback(async (): Promise<'ready' | 'needs-update' | 'unreachable'> => {
    if (serverReadyRef.current) return 'ready';
    const { data, error } = await supabase.rpc('pos_schema_version');
    if (error) {
      if (isTransientSyncError(errorText(error))) return 'unreachable';
      setNeedsDbUpdate(true);
      return 'needs-update';
    }
    noteServerVersion(Number(data));
    if (Number(data) < REQUIRED_SCHEMA_VERSION) {
      setNeedsDbUpdate(true);
      return 'needs-update';
    }
    serverReadyRef.current = true;
    setNeedsDbUpdate(false);
    return 'ready';
  }, [noteServerVersion]);

  /**
   * Whether the database has the shift tables yet. Asks again at most every SHIFTS_RECHECK_MS (or
   * straight away with `force`), so running MULTI_PC_SETUP.sql takes effect without a restart.
   */
  const checkShiftsReady = useCallback(
    async (force = false): Promise<boolean> => {
      if (shiftsReadyRef.current) return true;
      if (!force && Date.now() - lastShiftsCheckRef.current < SHIFTS_RECHECK_MS) return false;
      lastShiftsCheckRef.current = Date.now();
      const { data, error } = await supabase.rpc('pos_schema_version');
      if (error) return false;
      noteServerVersion(Number(data));
      return shiftsReadyRef.current;
    },
    [noteServerVersion]
  );

  const processPendingSyncQueue = useCallback((): Promise<SyncResult> => {
    if (!CLOUD_URL) {
      return Promise.resolve({ synced: 0, failed: 0, reason: 'unconfigured' });
    }
    if (!user) {
      // RLS only allows signed-in users to write.
      return Promise.resolve({ synced: 0, failed: 0, reason: 'signed-out' });
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return Promise.resolve({ synced: 0, failed: pendingSyncOpsRef.current.length, reason: 'offline' });
    }
    // Join a run that is already in progress so callers can wait for it instead of skipping.
    if (processingRef.current) return processingRef.current;

    const run = async (): Promise<SyncResult> => {
      await loadSavedQueue();
      if (pendingSyncOpsRef.current.every((op) => isOnHold(op))) return { synced: 0, failed: 0 };
      setIsSyncing(true);

      const server = await checkServerReady();
      if (server !== 'ready') {
        scheduleSync(server === 'unreachable' ? 15000 : 60000);
        return { synced: 0, failed: pendingSyncOpsRef.current.filter((op) => !op.parked).length };
      }
      // Shift uploads waiting for the database: see whether it has been updated meanwhile.
      if (pendingSyncOpsRef.current.some((op) => !op.parked && isShiftOp(op))) await checkShiftsReady();

      // Shifts the database can't take yet are skipped here (they have no links to anything
      // else), so they never hold up sales, payments or stock.
      const snapshot = pendingSyncOpsRef.current.filter((op) => !isOnHold(op));
      if (snapshot.length === 0) {
        flushLiveBufferRef.current();
        return { synced: 0, failed: 0 };
      }

      const succeeded = new Set<string>();
      const failures = new Map<string, Pick<PendingSyncOperation, 'retryCount' | 'lastError' | 'parked'>>();
      let blockedBy: PendingSyncOperation | null = null;

      for (const op of snapshot) {
        try {
          await executePendingSyncOperation(op);
          succeeded.add(op.id);
        } catch (error) {
          const message = errorText(error);
          const retryCount = op.retryCount + 1;
          const parked = !isTransientSyncError(message) && retryCount >= MAX_DATABASE_ERROR_RETRIES;
          failures.set(op.id, { retryCount, lastError: message, parked });
          if (!parked) {
            // Keep changes in order: stop so nothing newer overtakes this one (e.g. an older
            // stock figure landing after a newer one).
            blockedBy = { ...op, retryCount };
            break;
          }
        }
      }

      updateQueue((ops) =>
        ops
          .filter((op) => !succeeded.has(op.id))
          .map((op) => {
            const failure = failures.get(op.id);
            return failure ? { ...op, ...failure } : op;
          })
      );

      if (succeeded.size > 0) {
        setLastSyncedAt(new Date().toISOString());
        // Only mention it when changes had been waiting (e.g. the internet just came back);
        // normal saves upload silently.
        const waited = snapshot.some((op) => succeeded.has(op.id) && Date.now() - Date.parse(op.createdAt) > 30000);
        if (waited) toast.success(`Back online: ${succeeded.size} saved change${succeeded.size === 1 ? '' : 's'} uploaded to the cloud.`);
      }

      const remaining = pendingSyncOpsRef.current.filter((op) => !isOnHold(op)).length;
      if (remaining > 0) {
        // Retry with a growing delay when blocked; carry straight on with changes queued meanwhile.
        scheduleSync(blockedBy ? Math.min(60000, 5000 * blockedBy.retryCount) : 0);
      } else {
        // Everything is uploaded (shifts on hold aside): now apply what other PCs changed meanwhile.
        flushLiveBufferRef.current();
      }

      return { synced: succeeded.size, failed: remaining };
    };

    const promise = run().finally(() => {
      processingRef.current = null;
      setIsSyncing(false);
    });
    processingRef.current = promise;
    return promise;
  }, [executePendingSyncOperation, user, updateQueue, scheduleSync, checkServerReady, checkShiftsReady, isOnHold, loadSavedQueue]);
  processQueueRef.current = processPendingSyncQueue;

  // Latest data, so the background refresh can tell whether anything changed on this device meanwhile.
  const dataRef = useRef({
    products, units, categories, orders, orderItems, settings, customers, customerTransactions,
    customerReminders, suppliers, supplierPurchases, supplierPaymentSchedules, orderEditLogs,
    cashShifts, cashMovements, stockBatches, supplierExchanges,
  });
  dataRef.current = {
    products, units, categories, orders, orderItems, settings, customers, customerTransactions,
    customerReminders, suppliers, supplierPurchases, supplierPaymentSchedules, orderEditLogs,
    cashShifts, cashMovements, stockBatches, supplierExchanges,
  };
  const cloudLoadInProgressRef = useRef(false);
  // Bill history entries found only on this PC that were queued for upload this session.
  const editLogsQueuedRef = useRef(new Set<string>());

  /**
   * Brings the cloud copy in, table by table. Each table is merged row by row (see lib/mergeRows):
   * a row whose data is the same keeps this device's object and a table with no differences is
   * left alone, so screens and the local database only deal with what really changed. (Comparing
   * whole tables as text, and replacing every row, used to freeze the till for longer every year.)
   */
  const applyCloudSnapshot = useCallback((snap: CloudSnapshot) => {
    const current = dataRef.current;
    setCategories((prev) => mergeRows(prev, snap.categories));
    // Missing optional tables keep the local copy.
    if (snap.units) setUnits((prev) => mergeRows(prev, snap.units!));
    setProducts((prev) => mergeRows(prev, snap.products));
    // Memory holds recent bills only (older ones were written to the local database before this).
    const { keep: keptOrders } = splitByWindow(snap.orders, historyCutoff(), new Set(current.orders.map((o) => o.id)));
    const keptIds = new Set(keptOrders.map((o) => o.id));
    rememberBillNumbers(keptOrders);
    setOrders((prev) => mergeRows(prev, keptOrders));
    setOrderItems((prev) => mergeRows(prev, snap.orderItems.filter((i) => keptIds.has(i.orderId))));
    if (snap.settings) {
      const next = { ...snap.settings, cardFeePercent: snap.settings.cardFeePercent ?? DEFAULT_SETTINGS.cardFeePercent };
      if (JSON.stringify(current.settings) !== JSON.stringify(next)) setSettings(next);
    }
    setCustomers((prev) => mergeRows(prev, snap.customers));
    setCustomerTransactions((prev) => mergeRows(prev, snap.customerTransactions));
    if (snap.customerReminders) setCustomerReminders((prev) => mergeRows(prev, snap.customerReminders!));
    if (snap.suppliers) setSuppliers((prev) => mergeRows(prev, snap.suppliers!));
    if (snap.supplierPurchases) setSupplierPurchases((prev) => mergeRows(prev, snap.supplierPurchases!));
    if (snap.supplierPaymentSchedules) {
      setSupplierPaymentSchedules((prev) => mergeRows(prev, snap.supplierPaymentSchedules!));
    }
    // Merged: shifts not uploaded yet (e.g. held until the database has the shift tables) stay.
    if (snap.cashShifts) setCashShifts((prev) => mergeRows(prev, mergeCloudShifts(snap.cashShifts!, prev)));
    if (snap.stockBatches) setStockBatches((prev) => mergeRows(prev, snap.stockBatches!));
    if (snap.supplierExchanges) setSupplierExchanges((prev) => mergeRows(prev, snap.supplierExchanges!));
    if (snap.cashMovements) setCashMovements((prev) => mergeRows(prev, mergeCloudMovements(snap.cashMovements!, prev)));
    // Bill history is only ever added to, so entries kept only on this PC (saved before the cloud
    // kept them, or still waiting to upload) are merged in rather than dropped, and uploaded once.
    if (snap.orderEditLogs) {
      const cloudLogs = snap.orderEditLogs.filter((l) => keptIds.has(l.orderId));
      const cloudIds = new Set(cloudLogs.map((l) => l.id));
      const localOnly = current.orderEditLogs.filter((l) => !cloudIds.has(l.id));
      setOrderEditLogs((prev) =>
        mergeRows(
          prev,
          [...cloudLogs, ...prev.filter((l) => !cloudIds.has(l.id))].sort(
            (a, b) => Date.parse(a.editedAt) - Date.parse(b.editedAt)
          )
        )
      );
      const toUpload = localOnly.filter((l) => !editLogsQueuedRef.current.has(l.id));
      if (toUpload.length > 0) {
        toUpload.forEach((l) => editLogsQueuedRef.current.add(l.id));
        enqueuePendingSync('db_writes', {
          writes: [{ table: 'order_edit_logs', kind: 'upsert', rows: toUpload.map(orderEditLogRow) }],
        });
      }
    }
  }, [enqueuePendingSync]);

  /**
   * Last check before the cloud copy replaces local data: refuses a copy that has none, or under
   * half, of the products / bills / customers this PC holds (a wrong project, emptied tables, a rule
   * hiding rows). Local data is then kept and the sidebar says why. Returns true when it is fine.
   */
  const acceptCloudCopy = useCallback((snap: CloudSnapshot, force = false, stored?: { orders: number; orderItems: number }): boolean => {
    const current = dataRef.current;
    const local = {
      products: current.products.length,
      // Memory holds only recent bills; the local database holds them all.
      orders: Math.max(current.orders.length, stored?.orders ?? 0),
      orderItems: Math.max(current.orderItems.length, stored?.orderItems ?? 0),
      customers: current.customers.length,
      customerTransactions: current.customerTransactions.length,
    } satisfies Record<GuardedTable, number>;
    const cloud = Object.fromEntries(GUARDED_TABLES.map((table) => [table, snap[table].length])) as Record<GuardedTable, number>;
    const reason = force ? null : describeRefusal(findSuspiciousTables(local, cloud));
    if (reason === null) {
      cloudCopyRefusedRef.current = null;
      setCloudCopyRefused(null);
      return true;
    }
    console.error(reason);
    if (cloudCopyRefusedRef.current !== reason) {
      cloudCopyRefusedRef.current = reason;
      setCloudCopyRefused(reason);
      toast.error(`${reason} Your data on this PC was kept.`, { duration: 15000 });
    }
    return false;
  }, []);

  /**
   * Whether a cloud copy fetched since `startedAt` can replace local data without losing anything:
   * every local change is uploaded, no upload is running or started meanwhile, and nothing was
   * changed on this device while it was being fetched.
   */
  const isSafeToApplyCloudCopy = useCallback((startedAt: number, before: typeof dataRef.current, ignoreParked = false) => {
    const { writesInFlight, lastWriteStartedAt } = getCloudWriteActivity();
    const now = dataRef.current;
    return (
      queueReadyRef.current &&
      // Shifts held for the database update don't count: the cloud copy is merged with them.
      // Changes the database rejected DO count: the cloud doesn't have them, so replacing local
      // data with the cloud copy would erase them for good.
      // (An admin's backed-up "replace with the cloud copy" is the one case that gives them up.)
      pendingSyncOpsRef.current.every((op) => (ignoreParked && op.parked) || (!op.parked && isOnHold(op))) &&
      !processingRef.current &&
      writesInFlight === 0 &&
      lastWriteStartedAt < startedAt &&
      (Object.keys(before) as Array<keyof typeof before>).every((key) => before[key] === now[key])
    );
  }, [isOnHold]);

  // ---- Changes-only sync (lib/cloudDelta) ----
  // The marker is the database's clock from just before the last read. With a recent one, only rows
  // changed since are downloaded; without one (first start, long offline, after a restore, database
  // not updated) everything is.
  const markerRef = useRef<string | null>(null);
  const markerLoadedRef = useRef(false);
  const deltaFailedAtRef = useRef(0);
  const markerKey = `cloudMarker:${CLOUD_URL ?? ''}`;

  const loadMarker = useCallback(async () => {
    if (markerLoadedRef.current) return;
    try {
      markerRef.current = (await db.syncMeta.get(markerKey))?.value ?? null;
    } catch {
      markerRef.current = null;
    }
    markerLoadedRef.current = true;
  }, [markerKey]);

  /**
   * Remembers that this PC now holds everything up to `time`. The marker is saved only after what
   * was just applied is on disk: after a crash an older marker simply means reading a little more.
   */
  const rememberMarker = useCallback((time: string | null) => {
    markerRef.current = time;
    window.setTimeout(() => {
      void Promise.all(Object.values(writers).map((w) => w.idle()))
        .then(async () => {
          if (markerRef.current) await db.syncMeta.put({ key: markerKey, value: markerRef.current });
          else await db.syncMeta.delete(markerKey);
        })
        .catch((error) => console.warn('Could not save the sync marker:', errorText(error)));
    }, 2000);
  }, [markerKey]);

  type CloudCopy =
    | { kind: 'full'; snapshot: CloudSnapshot; serverTime: string | null }
    | { kind: 'delta'; delta: CloudDelta };

  /** The cloud's changes if a usable marker exists, otherwise a full copy. */
  const fetchCloudCopy = useCallback(async (allowDelta: boolean): Promise<CloudCopy> => {
    const marker = markerRef.current;
    if (allowDelta && isMarkerUsable(marker) && Date.now() - deltaFailedAtRef.current > DELTA_RETRY_MS) {
      try {
        return { kind: 'delta', delta: await fetchCloudDelta(marker) };
      } catch (error) {
        // e.g. the database has not been updated for changes-only syncing yet: use the full copy.
        deltaFailedAtRef.current = Date.now();
        console.warn('Changes-only download failed, downloading everything:', errorText(error));
      }
    }
    // The clock is read BEFORE the tables, so anything changed while reading is read again next time.
    const serverTime = await fetchServerTime();
    return { kind: 'full', snapshot: await fetchCloudSnapshot(), serverTime };
  }, []);

  /** Changes-only apply: only the rows that differ are touched. */
  const applyCloudDelta = useCallback((delta: CloudDelta) => {
    const { changed: c, deleted: d } = delta;
    const current = dataRef.current;
    const memoryIds = new Set(current.orders.map((o) => o.id));
    const { keep } = splitByWindow(c.orders, historyCutoff(), memoryIds);
    const keptIds = new Set([...memoryIds, ...keep.map((o) => o.id)]);
    const byCreated = <R extends { createdAt: string }>(r: R) => r.createdAt;

    setCategories((prev) => applyDelta(prev, c.categories, d.categories));
    setUnits((prev) => applyDelta(prev, c.units, d.units));
    setProducts((prev) => applyDelta(prev, c.products, d.products));
    rememberBillNumbers(keep);
    setOrders((prev) => applyDelta(prev, keep, d.orders, { newestFirst: true, timeOf: byCreated }));
    setOrderItems((prev) =>
      applyDelta(prev, c.orderItems.filter((i) => keptIds.has(i.orderId)), d.orderItems)
    );
    setOrderEditLogs((prev) =>
      applyDelta(prev, c.orderEditLogs.filter((l) => keptIds.has(l.orderId)), d.orderEditLogs)
    );
    setCustomers((prev) => applyDelta(prev, c.customers, d.customers, { newestFirst: true }));
    setCustomerTransactions((prev) =>
      applyDelta(prev, c.customerTransactions, d.customerTransactions, { newestFirst: true, timeOf: byCreated })
    );
    setCustomerReminders((prev) => applyDelta(prev, c.customerReminders, d.customerReminders, { newestFirst: true }));
    setSuppliers((prev) => applyDelta(prev, c.suppliers, d.suppliers, { newestFirst: true }));
    setSupplierPurchases((prev) => applyDelta(prev, c.supplierPurchases, d.supplierPurchases, { newestFirst: true }));
    setSupplierPaymentSchedules((prev) =>
      applyDelta(prev, c.supplierPaymentSchedules, d.supplierPaymentSchedules, { newestFirst: true })
    );
    setCashShifts((prev) =>
      applyDelta(prev, c.cashShifts, d.cashShifts, {
        newestFirst: true,
        // A shift this PC has closed is never reopened by an older copy.
        resolve: (local, incoming) => (local.closedAt && !incoming.closedAt ? local : incoming),
      })
    );
    setCashMovements((prev) => applyDelta(prev, c.cashMovements, d.cashMovements, { newestFirst: true }));
    setStockBatches((prev) => applyDelta(prev, c.stockBatches, d.stockBatches, { newestFirst: true }));
    setSupplierExchanges((prev) => applyDelta(prev, c.supplierExchanges, d.supplierExchanges, { newestFirst: true }));
    if (delta.settings) {
      const next = { ...delta.settings, cardFeePercent: delta.settings.cardFeePercent ?? DEFAULT_SETTINGS.cardFeePercent };
      if (JSON.stringify(current.settings) !== JSON.stringify(next)) setSettings(next);
    }
  }, []);

  /**
   * Bills older than what memory holds go straight to the local database (memory only gets the
   * recent ones), and rows deleted in the cloud are deleted there. Done before the final safety
   * check: it only touches bills memory does not hold, so it can't clash with anything being edited.
   */
  const saveOlderBills = useCallback(async (copy: CloudCopy, startedAt: number) => {
    if (copy.kind === 'full') {
      const snap = copy.snapshot;
      // What memory held when writing began, by object: a row that is new or a different object
      // later was saved or edited on this PC meanwhile, and must not be removed or overwritten.
      const held = {
        orders: new Map(dataRef.current.orders.map((o) => [o.id, o] as const)),
        orderItems: new Map(dataRef.current.orderItems.map((i) => [i.id, i] as const)),
      };
      // Rebuilt only when memory's list changes, so checking each of many rows stays cheap.
      const cache: Record<'orders' | 'orderItems', { list: unknown; map: Map<string, unknown> }> = {
        orders: { list: null, map: new Map() },
        orderItems: { list: null, map: new Map() },
      };
      const liveOf = (table: 'orders' | 'orderItems') => {
        const list = table === 'orders' ? dataRef.current.orders : dataRef.current.orderItems;
        if (cache[table].list !== list) cache[table] = { list, map: new Map<string, unknown>(list.map((r) => [r.id, r] as const)) };
        return cache[table].map;
      };
      await replaceHistory(
        { orders: snap.orders, orderItems: snap.orderItems, orderEditLogs: snap.orderEditLogs ?? [] },
        {
          // Looked up when each sweep runs, not when this started: a sale made meanwhile is in memory by then.
          isProtected: (table, id) => held[table].has(id) || liveOf(table).has(id),
          skipWrite: (table, id) => {
            const now = liveOf(table).get(id);
            return now !== undefined && now !== held[table].get(id);
          },
          // The fetch began at startedAt: any bill saved here since is unknown to the copy.
          protectNewerThan: new Date(startedAt).toISOString(),
          logs: snap.orderEditLogs !== null,
        }
      );
      return;
    }
    const { changed, deleted } = copy.delta;
    const memoryIds = new Set(dataRef.current.orders.map((o) => o.id));
    const { keep, older } = splitByWindow(changed.orders, historyCutoff(), memoryIds);
    const keptIds = new Set([...memoryIds, ...keep.map((o) => o.id)]);
    await saveHistoryRows({
      orders: older,
      orderItems: changed.orderItems.filter((i) => !keptIds.has(i.orderId)),
      orderEditLogs: changed.orderEditLogs.filter((l) => !keptIds.has(l.orderId)),
    });
    await deleteHistoryRows({ orders: deleted.orders, orderItems: deleted.orderItems, orderEditLogs: deleted.orderEditLogs });
  }, []);

  /**
   * Puts a fetched cloud copy in place, if it is safe and plausible. 'unsafe': something changed on
   * this device meanwhile (try again later). 'refused': the copy looks wrong (kept local data).
   */
  const installCloudCopy = useCallback(async (
    copy: CloudCopy,
    startedAt: number,
    before: typeof dataRef.current,
    force = false
  ): Promise<'applied' | 'unsafe' | 'refused'> => {
    if (!signedInRef.current || !isSafeToApplyCloudCopy(startedAt, before, force)) return 'unsafe';
    if (copy.kind === 'full') {
      const stored = { orders: await db.orders.count(), orderItems: await db.orderItems.count() };
      if (!acceptCloudCopy(copy.snapshot, force, stored)) return 'refused';
    }
    // Counting took a moment: check again right before anything is written or removed.
    if (!signedInRef.current || !isSafeToApplyCloudCopy(startedAt, before, force)) return 'unsafe';
    await saveOlderBills(copy, startedAt);
    // Writing took a while: make sure nothing was changed here meanwhile.
    if (!signedInRef.current || !isSafeToApplyCloudCopy(startedAt, before, force)) return 'unsafe';
    if (copy.kind === 'full') {
      applyCloudSnapshot(copy.snapshot);
      rememberMarker(copy.serverTime);
    } else {
      applyCloudDelta(copy.delta);
      rememberMarker(copy.delta.serverTime);
    }
    liveBufferRef.current = [];
    lastFullRefreshRef.current = Date.now();
    setLastSyncedAt(new Date().toISOString());
    return 'applied';
  }, [isSafeToApplyCloudCopy, acceptCloudCopy, saveOlderBills, applyCloudSnapshot, applyCloudDelta, rememberMarker]);

  /** Brings in changes made on other devices, in the background. Returns true if the cloud copy was applied. */
  const refreshFromCloud = useCallback(async (options?: { force?: boolean }): Promise<boolean> => {
    if (!CLOUD_URL || !signedInRef.current || cloudLoadInProgressRef.current) return false;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return false;
    const startedAt = Date.now();
    const before = dataRef.current;
    if (!isSafeToApplyCloudCopy(startedAt - 1, before, !!options?.force)) return false;
    cloudLoadInProgressRef.current = true;
    try {
      await loadMarker();
      // A forced refresh (admin "repair") always downloads everything.
      const copy = await fetchCloudCopy(!options?.force);
      const result = await installCloudCopy(copy, startedAt, before, options?.force);
      // A copy that was refused: don't ask again straight away.
      if (result === 'refused') lastFullRefreshRef.current = Date.now();
      return result === 'applied';
    } catch (error) {
      console.warn('Background refresh failed:', errorText(error));
      return false;
    } finally {
      cloudLoadInProgressRef.current = false;
    }
  }, [isSafeToApplyCloudCopy, loadMarker, fetchCloudCopy, installCloudCopy]);
  const refreshFromCloudRef = useRef(refreshFromCloud);
  refreshFromCloudRef.current = refreshFromCloud;

  /** Applies one row changed on another PC (or the echo of this PC's own upload). */
  const applyLiveChange = useCallback((change: LiveChange) => {
    const isDelete = change.eventType === 'DELETE';
    const id = (isDelete ? change.oldRow : change.row)?.id as string | undefined;
    if (id === undefined || id === null) return;

    function upsert<T extends { id: string }>(setter: Dispatch<SetStateAction<T[]>>, mapped: T | null, newestFirst = false) {
      setter((prev) => {
        const index = prev.findIndex((item) => item.id === id);
        if (!mapped) return index === -1 ? prev : prev.filter((item) => item.id !== id);
        if (index === -1) return newestFirst ? [mapped, ...prev] : [...prev, mapped];
        if (JSON.stringify(prev[index]) === JSON.stringify(mapped)) return prev;
        const next = prev.slice();
        next[index] = mapped;
        return next;
      });
    }

    const row = change.row;
    /** Whether memory holds this bill (so its lines and history are kept in memory too). */
    const heldOrder = (orderId: string) => dataRef.current.orders.some((o) => o.id === orderId);
    switch (change.table) {
      case 'products':
        upsert(setProducts, isDelete ? null : mapProduct(row));
        break;
      case 'orders': {
        const mapped = isDelete ? null : mapOrder(row);
        if (mapped) rememberBillNumbers([mapped]);
        if (isDelete) void deleteHistoryRows({ orders: [id] });
        // An old bill memory does not hold goes to the local database only.
        if (mapped && mapped.createdAt < historyCutoff() && !heldOrder(id)) {
          void saveHistoryRows({ orders: [mapped] });
          break;
        }
        upsert(setOrders, mapped, true);
        break;
      }
      case 'order_items': {
        const mapped = isDelete ? null : mapOrderItem(row);
        if (isDelete) void deleteHistoryRows({ orderItems: [id] });
        if (mapped && !heldOrder(mapped.orderId)) {
          void saveHistoryRows({ orderItems: [mapped] });
          break;
        }
        upsert(setOrderItems, mapped);
        break;
      }
      case 'order_edit_logs': {
        const mapped = isDelete ? null : mapOrderEditLog(row);
        if (isDelete) void deleteHistoryRows({ orderEditLogs: [id] });
        if (mapped && !heldOrder(mapped.orderId)) {
          void saveHistoryRows({ orderEditLogs: [mapped] });
          break;
        }
        upsert(setOrderEditLogs, mapped);
        break;
      }
      case 'customers':
        upsert(setCustomers, isDelete ? null : mapCustomer(row), true);
        break;
      case 'customer_transactions':
        upsert(setCustomerTransactions, isDelete ? null : mapCustomerTransaction(row));
        break;
      case 'customer_reminders':
        upsert(setCustomerReminders, isDelete ? null : mapCustomerReminder(row), true);
        break;
      case 'suppliers':
        upsert(setSuppliers, isDelete ? null : mapSupplier(row), true);
        break;
      case 'supplier_purchases':
        upsert(setSupplierPurchases, isDelete ? null : mapSupplierPurchase(row), true);
        break;
      case 'supplier_payment_schedules':
        upsert(setSupplierPaymentSchedules, isDelete ? null : mapSupplierPaymentSchedule(row), true);
        break;
      case 'cash_shifts': {
        const incoming = isDelete ? null : mapCashShift(row);
        // A shift this PC has closed is never reopened by an older copy.
        const mine = dataRef.current.cashShifts.find((s) => s.id === id);
        if (incoming && mine?.closedAt && !incoming.closedAt) break;
        upsert(setCashShifts, incoming, true);
        break;
      }
      case 'stock_batches':
        upsert(setStockBatches, isDelete ? null : mapStockBatch(row));
        break;
      case 'supplier_exchanges':
        upsert(setSupplierExchanges, isDelete ? null : mapSupplierExchange(row), true);
        break;
      case 'cash_movements':
        upsert(setCashMovements, isDelete ? null : mapCashMovement(row));
        break;
      case 'categories':
        upsert(setCategories, isDelete ? null : mapCategory(row));
        break;
      case 'units':
        upsert(setUnits, isDelete ? null : mapUnit(row));
        break;
      case 'store_settings':
        if (!isDelete) {
          const next = mapSettings(row);
          setSettings({ ...next, cardFeePercent: next.cardFeePercent ?? DEFAULT_SETTINGS.cardFeePercent });
        }
        break;
    }
  }, []);

  flushLiveBufferRef.current = () => {
    const buffered = liveBufferRef.current;
    liveBufferRef.current = [];
    buffered.forEach(applyLiveChange);
  };

  // Load data from Supabase
  useEffect(() => {
    const loadUnitsFallback = async (): Promise<Unit[]> => {
      // Units are seeded in the database; sample data is only for local (no Supabase) mode.
      return await loadTable('units');
    };

    // A session that is valid right now (not just stored). Without one the database would
    // answer with empty lists, which must never replace the local copy.
    const getLiveSession = async () => {
      try {
        const result = await Promise.race([
          supabase.auth.getSession(),
          new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error('timeout')), 8000)),
        ]);
        return result.error ? null : result.data.session;
      } catch {
        return null;
      }
    };

    const fetchData = async () => {
      try {
        setLoading(true);
        
        // Check if Supabase is configured
        if (!CLOUD_URL) {
          console.warn('Supabase not configured, using local storage fallback');
          await loadFromDexie(true);
          setLoading(false);
          return;
        }

        // Tables require a signed-in user. Before sign-in only the saved store name/logo is
        // loaded, for the login screen.
        if (!user) {
          const localSettings = await loadSettingsFromDexie();
          if (localSettings) setSettings({ ...DEFAULT_SETTINGS, ...localSettings });
          setLoading(false);
          return;
        }

        // Show the saved local copy straight away so the app opens instantly and works offline.
        if (!isHydrated) await loadFromDexie(false);
        // Know what is still waiting to upload before comparing with the cloud.
        await loadSavedQueue();

        // Only talk to the server with a live session; otherwise keep working from the local copy.
        const liveSession = await getLiveSession();
        if (!liveSession) {
          toast.warning('Working offline. Changes are saved on this device and will sync when the connection returns.');
          setLoading(false);
          return;
        }

        // Upload local changes first so the cloud copy below already contains them.
        await checkServerReady();
        await processPendingSyncQueue();

        await loadMarker();
        const startedAt = Date.now();
        const before = dataRef.current;
        cloudLoadInProgressRef.current = true;
        let copy: Awaited<ReturnType<typeof fetchCloudCopy>>;
        try {
          copy = await fetchCloudCopy(true);
        } finally {
          cloudLoadInProgressRef.current = false;
        }
        const result = await installCloudCopy(copy, startedAt, before);
        if (result === 'refused') {
          lastFullRefreshRef.current = Date.now();
        } else if (result === 'unsafe') {
          // Changes on this device are not in the cloud yet (offline, or made just now). Keep the
          // local copy so they don't disappear; the background refresh brings in the cloud copy
          // once they are uploaded.
          window.setTimeout(() => void refreshFromCloudRef.current(), 5000);
        }

        // Held carts are not stored in Supabase, so they always come from the local database.
        // (Bill history was loaded from it above and merged with the cloud copy.)
        setHeldCarts(await loadTable('heldCarts'));
        setIsHydrated(true);
      } catch (error) {
        const rawMessage =
          error instanceof Error
            ? error.message
            : typeof error === 'string'
              ? error
              : JSON.stringify(error);
        if (isTransientSyncError(rawMessage)) {
          console.warn('Supabase unreachable, using local storage fallback.');
          toast.warning('Cloud database unreachable. Working from data saved on this device.');
        } else {
          console.error('Error fetching data from Supabase:', error);
          toast.error('Failed to load data from database');
        }
        // Already showing local data: keep it (it may hold changes newer than the saved copy).
        if (!isHydrated) await loadFromDexie(false);
      } finally {
        setLoading(false);
      }
    };

    // Sample products/units/categories are for the no-Supabase demo only. With a database they would
    // reference rows that don't exist there and break every sale that includes them.
    const loadFromDexie = async (allowSamples: boolean) => {
      const dbProducts = await loadTable('products');
      setProducts(dbProducts);

      const dbUnits = await loadTable('units');
      setUnits(dbUnits.length || !allowSamples ? dbUnits : SAMPLE_UNITS);

      const dbCategories = await loadTable('categories');
      setCategories(dbCategories.length || !allowSamples ? dbCategories : SAMPLE_CATEGORIES);
      
      // Only recent bills (and those tied to them by an exchange) go to memory; older ones stay in
      // the local database and are read from there when needed (lib/history).
      const history = await loadRecentHistory();
      writers.orders.prime(history.orders);
      writers.orderItems.prime(history.orderItems);
      writers.orderEditLogs.prime(history.orderEditLogs);
      // Never hand out a bill number this till already used, even if its saved counter was lost.
      catchUpBillSeq(history.orders.map((o) => o.billNo));
      setOrders(history.orders);
      setOrderItems(history.orderItems);
      
      const dbSettings = await loadSettingsFromDexie();
      setSettings(dbSettings ? { ...DEFAULT_SETTINGS, ...dbSettings } : DEFAULT_SETTINGS);
      
      setHeldCarts(await loadTable('heldCarts'));
      setCustomers(await loadTable('customers'));
      setCustomerTransactions(await loadTable('customerTransactions'));
      setCustomerReminders(await loadTable('customerReminders'));
      setSuppliers(await loadTable('suppliers'));
      setSupplierPurchases(await loadTable('supplierPurchases'));
      setSupplierPaymentSchedules(await loadTable('supplierPaymentSchedules'));
      setOrderEditLogs(history.orderEditLogs);
      setStockBatches(await loadTable('stockBatches'));
      setSupplierExchanges(await loadTable('supplierExchanges'));
      // Merged, not replaced: this also runs again right after sign-in, and a check-in made while it
      // was still reading must not be wiped by the older saved copy.
      const storedShifts: CashShift[] = await loadTable('cashShifts');
      setCashShifts((prev) => mergeById(storedShifts, prev));
      const storedMovements: CashMovement[] = await loadTable('cashMovements');
      setCashMovements((prev) => mergeById(storedMovements, prev));
      setIsHydrated(true);
    };

    fetchData();
  }, [user?.id, refreshKey]);

  // Read the saved queue as soon as the app opens, so changes left from the last session upload.
  useEffect(() => {
    void loadSavedQueue();
  }, [loadSavedQueue]);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      // Upload what was saved while offline, then bring in what other devices changed.
      void processPendingSyncQueue().then(() => refreshFromCloudRef.current());
    };
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [processPendingSyncQueue]);

  // Background sync, so nobody has to press Sync: upload anything still waiting (also covers
  // Wi-Fi without internet, where no 'online' event ever fires), otherwise check the cloud for
  // changes made on other devices.
  useEffect(() => {
    if (!CLOUD_URL || !user) return;
    const timer = window.setInterval(() => {
      if (pendingSyncOpsRef.current.some((op) => !isOnHold(op))) {
        void processQueueRef.current();
      } else {
        const deltaOk = isMarkerUsable(markerRef.current) && Date.now() - deltaFailedAtRef.current > DELTA_RETRY_MS;
        const every = deltaOk
          ? isLiveRef.current ? DELTA_REFRESH_WHEN_LIVE_MS : DELTA_REFRESH_WHEN_NOT_LIVE_MS
          : isLiveRef.current ? FULL_REFRESH_WHEN_LIVE_MS : FULL_REFRESH_WHEN_NOT_LIVE_MS;
        const waited = Date.now() - lastFullRefreshRef.current;
        const quiet = cartRef.current.length === 0 && Date.now() - lastLocalChangeRef.current > IDLE_BEFORE_REFRESH_MS;
        if (waited > every && (quiet || waited > every * REFRESH_OVERDUE_FACTOR)) {
          void refreshFromCloudRef.current();
        }
        // Shifts held for the database update upload as soon as it has been run.
        if (pendingSyncOpsRef.current.some((op) => !op.parked && isShiftOp(op))) {
          void checkShiftsReady().then((ready) => ready && void processQueueRef.current());
        }
      }
    }, BACKGROUND_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [user, isOnHold, checkShiftsReady]);

  const shiftTablesLive = shiftsDb === 'ready';

  // Live updates: a sale, payment or stock change on the other PC shows up here within a second
  // or two. Changes arriving while this PC still has uploads waiting are held back and applied
  // once those are in, so they can't hide this PC's own newer changes.
  useEffect(() => {
    if (!CLOUD_URL || !user) return;
    let subscribedBefore = false;
    const channel = supabase.channel(`pos-live-${user.id}`);
    // Shift tables only once the database has them, so a missing table can't upset the channel.
    const tables = shiftTablesLive ? [...LIVE_TABLES, ...SHIFT_TABLES] : LIVE_TABLES;
    for (const table of tables) {
      channel.on('postgres_changes', { event: '*', schema: 'public', table }, (payload) => {
        const change: LiveChange = {
          table,
          eventType: payload.eventType as LiveChange['eventType'],
          row: (payload.new || {}) as Record<string, unknown>,
          oldRow: (payload.old || {}) as Record<string, unknown>,
        };
        const busy =
          !queueReadyRef.current || processingRef.current !== null || pendingSyncOpsRef.current.some((op) => !isOnHold(op));
        if (!busy) {
          applyLiveChange(change);
        } else if (liveBufferRef.current.length < 5000) {
          liveBufferRef.current.push(change);
        } else {
          // Far too much to hold back: reload everything at the next background check instead.
          liveBufferRef.current = [];
          lastFullRefreshRef.current = 0;
        }
      });
    }
    channel.subscribe((status) => {
      const live = status === 'SUBSCRIBED';
      isLiveRef.current = live;
      setIsLive(live);
      // After a dropped connection, changes may have been missed: reload once.
      if (live && subscribedBefore) void refreshFromCloudRef.current();
      if (live) subscribedBefore = true;
    });
    return () => {
      isLiveRef.current = false;
      setIsLive(false);
      void supabase.removeChannel(channel);
    };
  }, [user, applyLiveChange, isOnHold, shiftTablesLive]);

  // Cancel a scheduled retry when the provider unmounts.
  useEffect(
    () => () => {
      if (pendingSyncTimer.current !== null) {
        window.clearTimeout(pendingSyncTimer.current);
      }
    },
    []
  );

  // Save held carts to localStorage (keep local)
  useEffect(() => {
    if (!isHydrated) return;
    writers.heldCarts.save(heldCarts);
  }, [heldCarts, isHydrated]);

  // Persist reference/inventory data locally as a durability fallback even when Supabase is configured.
  // This prevents data loss on refresh if a Supabase table is missing/misconfigured.
  useEffect(() => {
    if (!isHydrated) return;
    writers.products.save(products);
  }, [products, isHydrated]);

  useEffect(() => {
    if (!isHydrated) return;
    writers.units.save(units);
  }, [units, isHydrated]);

  useEffect(() => {
    if (!isHydrated) return;
    writers.categories.save(categories);
  }, [categories, isHydrated]);

  // Save customers to localStorage
  useEffect(() => {
    if (!isHydrated) return;
    writers.customers.save(customers);
  }, [customers, isHydrated]);

  // Save customer transactions to localStorage
  useEffect(() => {
    if (!isHydrated) return;
    writers.customerTransactions.save(customerTransactions);
  }, [customerTransactions, isHydrated]);

  // Save customer reminders to localStorage
  useEffect(() => {
    if (!isHydrated) return;
    writers.customerReminders.save(customerReminders);
  }, [customerReminders, isHydrated]);

  // Save suppliers to localStorage
  useEffect(() => {
    if (!isHydrated) return;
    writers.suppliers.save(suppliers);
  }, [suppliers, isHydrated]);

  // Save supplier purchases to localStorage
  useEffect(() => {
    if (!isHydrated) return;
    writers.supplierPurchases.save(supplierPurchases);
  }, [supplierPurchases, isHydrated]);

  // Save supplier payment schedules to localStorage
  useEffect(() => {
    if (!isHydrated) return;
    writers.supplierPaymentSchedules.save(supplierPaymentSchedules);
  }, [supplierPaymentSchedules, isHydrated]);

  // Shifts and their cash entries are kept on this PC too, so check-in works offline.
  useEffect(() => {
    if (!isHydrated) return;
    writers.cashShifts.save(cashShifts);
  }, [cashShifts, isHydrated]);

  useEffect(() => {
    if (!isHydrated) return;
    writers.cashMovements.save(cashMovements);
  }, [cashMovements, isHydrated]);

  useEffect(() => {
    if (!isHydrated) return;
    writers.stockBatches.save(stockBatches);
  }, [stockBatches, isHydrated]);

  useEffect(() => {
    if (!isHydrated) return;
    writers.supplierExchanges.save(supplierExchanges);
  }, [supplierExchanges, isHydrated]);

  useEffect(() => {
    document.title = settings.storeName?.trim() || APP_NAME;
  }, [settings.storeName]);

  // Sales history, bill-edit history and settings are also kept locally so the app can start offline.
  useEffect(() => {
    if (!isHydrated) return;
    writers.orders.save(orders);
  }, [orders, isHydrated]);

  useEffect(() => {
    if (!isHydrated) return;
    writers.orderItems.save(orderItems);
  }, [orderItems, isHydrated]);

  useEffect(() => {
    if (!isHydrated) return;
    writers.orderEditLogs.save(orderEditLogs);
  }, [orderEditLogs, isHydrated]);

  useEffect(() => {
    if (!isHydrated) return;
    void saveSettingsToDexie(settings);
  }, [settings, isHydrated]);

  // Latest master data and ledgers (like productsRef), so a double click or two quick edits in a
  // row never act on a stale copy (e.g. taking the same payment off a balance twice).
  const unitsRef = useRef(units);
  unitsRef.current = units;
  const categoriesRef = useRef(categories);
  categoriesRef.current = categories;
  const customersRef = useRef(customers);
  customersRef.current = customers;
  const customerTransactionsRef = useRef(customerTransactions);
  customerTransactionsRef.current = customerTransactions;
  const customerRemindersRef = useRef(customerReminders);
  customerRemindersRef.current = customerReminders;
  const suppliersRef = useRef(suppliers);
  suppliersRef.current = suppliers;
  const supplierPurchasesRef = useRef(supplierPurchases);
  supplierPurchasesRef.current = supplierPurchases;
  const supplierPaymentSchedulesRef = useRef(supplierPaymentSchedules);
  supplierPaymentSchedulesRef.current = supplierPaymentSchedules;

  // A product must point at a category and unit that exist, or the database rejects it and the
  // change never reaches the cloud.
  const missingProductReference = (p: Partial<Pick<Product, 'categoryId' | 'unitId'>>): string | null => {
    if (p.categoryId !== undefined && !categoriesRef.current.some((c) => c.id === p.categoryId)) {
      return 'Choose a category for this product (its category no longer exists).';
    }
    if (p.unitId !== undefined && !unitsRef.current.some((u) => u.id === p.unitId)) {
      return 'Choose a unit for this product (its unit no longer exists).';
    }
    return null;
  };

  // Like productsRef: the latest batches, so two changes in a row build on each other.
  const stockBatchesRef = useRef(stockBatches);
  stockBatchesRef.current = stockBatches;

  /** A product shows the nearest expiry of the stock it still has, once its batches carry dates. */
  const expiryFor = (product: Product, batches: StockBatch[]) => {
    const own = batchesOfProduct(batches, product.id);
    return own.some((b) => b.expiryDate) ? nearestExpiry(own) : product.expiryDate;
  };

  const saveStockBatches = (added: StockBatch[]) => {
    if (added.length === 0 || !CLOUD_URL) return;
    enqueuePendingSync('db_writes', {
      writes: [{ table: 'stock_batches', kind: 'upsert', ignoreDuplicates: true, rows: added.map(stockBatchRow) }],
    });
  };

  /**
   * The one place stock changes: moves units in or out of batches and the product's total with
   * them. Each move is uploaded as a movement the database applies once, so sales on several PCs
   * add up instead of overwriting each other.
   */
  /**
   * Moves stock for any number of products in one go: one copy of the batch list, one of the
   * product list, one state update each. A sale of ten lines costs about the same as one line.
   */
  const moveStockMany = (
    entries: Array<{ productId: string; moves: StockMove[]; reason: string }>,
    orderId?: string,
    /** When given, the stock movements are handed back here instead of being uploaded on their own. */
    collect?: StockMovement[]
  ) => {
    const work: Array<{ productId: string; move: StockMove; reason: string }> = [];
    const stockOf = new Map<string, Product>();
    for (const entry of entries) {
      const current = stockOf.get(entry.productId) ?? productById(productsRef.current, entry.productId);
      if (!current) continue;
      stockOf.set(entry.productId, current);
      for (const move of entry.moves) {
        if (move.delta !== 0) work.push({ productId: entry.productId, move, reason: entry.reason });
      }
    }
    if (work.length === 0) return;
    const createdAt = new Date().toISOString();
    const { batches, created } = applyMovesMany(stockBatchesRef.current, work, createdAt);
    stockBatchesRef.current = batches;
    setStockBatches((prev) => applyMovesMany(prev, work, createdAt).batches);

    const delta = new Map<string, number>();
    for (const w of work) delta.set(w.productId, (delta.get(w.productId) ?? 0) + w.move.delta);
    const changes = new Map<string, { stockQuantity: number; expiryDate: string | undefined }>();
    for (const [productId, sum] of delta) {
      const current = stockOf.get(productId)!;
      changes.set(productId, { stockQuantity: roundQty(current.stockQuantity + sum), expiryDate: expiryFor(current, batches) });
    }
    const apply = (list: Product[]) => list.map((p) => (changes.has(p.id) ? { ...p, ...changes.get(p.id)! } : p));
    productsRef.current = apply(productsRef.current);
    setProducts(apply);

    if (!CLOUD_URL) return;
    saveStockBatches(created);
    for (const { productId, move, reason } of work) {
      const movement: StockMovement = { id: generateId(), productId, batchId: move.batchId, delta: move.delta, reason, orderId, createdAt };
      if (collect) collect.push(movement);
      else enqueuePendingSync('stock_movement', { movement });
    }
    for (const [productId, change] of changes) {
      if (change.expiryDate !== stockOf.get(productId)!.expiryDate) {
        enqueuePendingSync('product_update', { id: productId, dbUpdates: { expiry_date: change.expiryDate || null } });
      }
    }
  };

  const moveStock = (productId: string, moves: StockMove[], reason: string, orderId?: string) =>
    moveStockMany([{ productId, moves, reason }], orderId);

  /** Stock that did not come through a supplier delivery (its supplier may still be noted). */
  const addStockAsBatch = (
    product: Product,
    quantity: number,
    reason: string,
    supplierId?: string,
    details?: { expiryDate?: string; unitCost?: number }
  ) => {
    const opening = openingBatchId(product.id);
    const batch: StockBatch = {
      id: stockBatchesRef.current.some((b) => b.id === opening) ? generateId() : opening,
      productId: product.id,
      supplierId: supplierId || undefined,
      unitCost: details?.unitCost ?? product.costPrice,
      quantityReceived: quantity,
      quantityRemaining: 0,
      // With details given, the expiry is what was entered (blank = none), not the product's.
      expiryDate: details ? details.expiryDate || undefined : product.expiryDate || undefined,
      receivedAt: new Date().toISOString(),
    };
    stockBatchesRef.current = [...stockBatchesRef.current, batch];
    setStockBatches((prev) => [...prev, batch]);
    saveStockBatches([batch]);
    moveStock(product.id, [{ batchId: batch.id, supplierId: batch.supplierId, unitCost: batch.unitCost, delta: quantity }], reason);
  };

  const exchangeExpiringStock: StoreContextType['exchangeExpiringStock'] = (input) => {
    const supplier = suppliers.find((s) => s.id === input.supplierId);
    if (!supplier) {
      toast.error('Select a supplier');
      return false;
    }
    const today = todayLocal();
    const problem = validateExchangeLines(input.lines, stockBatchesRef.current, today, (id) => !!productsRef.current.find((p) => p.id === id)?.allowDecimal);
    if (problem) {
      toast.error(problem);
      return false;
    }
    const exchangeDate = input.exchangeDate && isValidLocalDate(input.exchangeDate) ? input.exchangeDate : today;
    const invoiceNumber =
      input.invoiceNumber?.trim() || exchangeInvoiceNumber(exchangeDate, Date.now() % 1000000);
    const now = new Date().toISOString();
    const exchangeId = generateId();
    const { newBatches, items, moves } = buildExchange({
      lines: input.lines,
      batches: stockBatchesRef.current,
      productNames: new Map(productsRef.current.map((p) => [p.id, p.name])),
      supplierId: supplier.id,
      exchangeId,
      invoiceNumber,
      now,
      newId: generateId,
    });

    // The fresh batches exist first (empty), then the units move: stock in total stays the same.
    stockBatchesRef.current = [...stockBatchesRef.current, ...newBatches];
    setStockBatches((prev) => [...prev, ...newBatches]);
    saveStockBatches(newBatches);
    for (const [productId, productMoves] of moves) {
      moveStock(productId, productMoves, `Expiry exchange ${invoiceNumber} (${supplier.name})`);
    }

    const exchange: SupplierExchange = {
      id: exchangeId,
      supplierId: supplier.id,
      invoiceNumber,
      exchangeDate,
      note: input.note?.trim() || undefined,
      items,
      createdBy: userLabel(),
      createdAt: now,
    };
    setSupplierExchanges((prev) => [exchange, ...prev]);
    if (CLOUD_URL) {
      enqueuePendingSync('db_writes', {
        writes: [{ table: 'supplier_exchanges', kind: 'upsert', rows: [supplierExchangeRow(exchange)] }],
      });
    }
    toast.success(`Expiry exchange saved (Invoice: ${invoiceNumber})`);
    return true;
  };

  const undoExpiryExchange = (id: string): boolean => {
    if (user?.role !== 'admin') {
      toast.error('Only an admin can undo an exchange');
      return false;
    }
    const exchange = dataRef.current.supplierExchanges.find((e) => e.id === id);
    if (!exchange) return false;
    const problem = undoBlockReason(exchange, stockBatchesRef.current, dataRef.current.orderItems);
    if (problem) {
      toast.error(problem);
      return false;
    }
    const byProduct = new Map<string, ExpiryExchangeItem[]>();
    for (const item of exchange.items) byProduct.set(item.productId, [...(byProduct.get(item.productId) ?? []), item]);
    for (const [productId, items] of byProduct) {
      const moves: StockMove[] = items.flatMap((i) => {
        const from = stockBatchesRef.current.find((b) => b.id === i.fromBatchId);
        return [
          { batchId: i.toBatchId, supplierId: exchange.supplierId, unitCost: i.unitCost, delta: -i.quantity },
          { batchId: i.fromBatchId, supplierId: from?.supplierId, unitCost: i.unitCost, delta: i.quantity },
        ];
      });
      moveStock(productId, moves, `Expiry exchange ${exchange.invoiceNumber} undone`);
    }
    const freshIds = new Set(exchange.items.map((i) => i.toBatchId));
    stockBatchesRef.current = stockBatchesRef.current.filter((b) => !freshIds.has(b.id));
    setStockBatches((prev) => prev.filter((b) => !freshIds.has(b.id)));
    setSupplierExchanges((prev) => prev.filter((e) => e.id !== id));
    if (CLOUD_URL) {
      enqueuePendingSync('db_writes', {
        writes: [
          { table: 'stock_batches', kind: 'delete', in: ['id', [...freshIds]] },
          { table: 'supplier_exchanges', kind: 'delete', eq: ['id', id] },
        ],
      });
    }
    toast.success(`Exchange ${exchange.invoiceNumber} undone`);
    return true;
  };

  const updateStockBatch = (id: string, updates: StockBatchUpdates): boolean => {
    const old = stockBatchesRef.current.find((b) => b.id === id);
    if (!old) return false;
    if (updates.unitCost !== undefined && !(updates.unitCost >= 0)) {
      toast.error('Cost must be 0 or more');
      return false;
    }
    const next = { ...old, ...updates };
    const batchProduct = productsRef.current.find((p) => p.id === old.productId);
    const batchChanges = [
      next.unitCost !== old.unitCost ? `cost ${rs(old.unitCost)} -> ${rs(next.unitCost)}` : '',
      next.expiryDate !== old.expiryDate ? `expiry ${old.expiryDate ?? 'none'} -> ${next.expiryDate ?? 'none'}` : '',
      next.supplierId !== old.supplierId ? 'supplier changed' : '',
    ].filter(Boolean);
    if (batchChanges.length > 0) {
      logActivity('batch_edited', 'batch', id, `${batchProduct?.name ?? 'Product'} batch: ${batchChanges.join(', ')}`, {
        productId: old.productId,
        before: { unitCost: old.unitCost, expiryDate: old.expiryDate ?? null, supplierId: old.supplierId ?? null },
        after: { unitCost: next.unitCost, expiryDate: next.expiryDate ?? null, supplierId: next.supplierId ?? null },
      });
    }
    const batches = stockBatchesRef.current.map((b) => (b.id === id ? next : b));
    stockBatchesRef.current = batches;
    setStockBatches((prev) => prev.map((b) => (b.id === id ? next : b)));

    const product = productsRef.current.find((p) => p.id === old.productId);
    const expiryDate = product ? expiryFor(product, batches) : undefined;
    if (product && expiryDate !== product.expiryDate) {
      productsRef.current = productsRef.current.map((p) => (p.id === product.id ? { ...p, expiryDate } : p));
      setProducts((prev) => prev.map((p) => (p.id === product.id ? { ...p, expiryDate } : p)));
      if (CLOUD_URL) {
        enqueuePendingSync('product_update', { id: product.id, dbUpdates: { expiry_date: expiryDate || null } });
      }
    }
    if (CLOUD_URL) {
      enqueuePendingSync('db_writes', {
        writes: [
          {
            table: 'stock_batches',
            kind: 'update',
            eq: ['id', id],
            values: { unit_cost: next.unitCost, expiry_date: next.expiryDate || null, supplier_id: next.supplierId ?? null },
          },
        ],
      });
    }
    return true;
  };

  // Product functions
  const addProduct = (product: Omit<Product, 'id'>, supplierId?: string): boolean => {
    const problem = missingProductReference(product);
    if (problem) {
      toast.error(problem);
      return false;
    }
    // The product starts empty; its opening stock arrives as a batch.
    const newProduct = { ...product, id: generateId(), stockQuantity: 0 };

    // Optimistic update
    productsRef.current = [...productsRef.current, newProduct];
    setProducts((prev) => [...prev, newProduct]);

    if (CLOUD_URL) {
      enqueuePendingSync('product_add', { newProduct, omitStock: true });
    }
    if (product.stockQuantity > 0) addStockAsBatch(newProduct, product.stockQuantity, 'Opening stock', supplierId);
    else if (product.stockQuantity < 0) void adjustProductStock(newProduct.id, product.stockQuantity, 'Opening stock');
    return true;
  };

  const updateProduct = (id: string, updates: Partial<Product>): boolean => {
    const problem = missingProductReference(updates);
    if (problem) {
      toast.error(problem);
      return false;
    }
    // A changed stock figure (e.g. a stock count typed in on the product form) is applied as the
    // difference, so sales made meanwhile on the other PC are not wiped out.
    const before = productsRef.current.find((p) => p.id === id);
    const stockDelta =
      updates.stockQuantity !== undefined && before ? roundQty(updates.stockQuantity - before.stockQuantity) : 0;
    const { stockQuantity: _stock, ...fields } = updates;
    if (before) {
      const priceChanged = updates.sellingPrice !== undefined && updates.sellingPrice !== before.sellingPrice;
      const costChangedForLog = updates.costPrice !== undefined && updates.costPrice !== before.costPrice;
      if (priceChanged || costChangedForLog) {
        const parts = [
          priceChanged ? `price ${rs(before.sellingPrice)} -> ${rs(updates.sellingPrice as number)}` : '',
          costChangedForLog ? `cost ${rs(before.costPrice)} -> ${rs(updates.costPrice as number)}` : '',
        ].filter(Boolean);
        logActivity('price_changed', 'product', id, `${before.name}: ${parts.join(', ')}`, {
          sellingPrice: priceChanged ? { before: before.sellingPrice, after: updates.sellingPrice } : undefined,
          costPrice: costChangedForLog ? { before: before.costPrice, after: updates.costPrice } : undefined,
        });
      }
    }
    productsRef.current = productsRef.current.map((p) => (p.id === id ? { ...p, ...fields } : p));

    // Optimistic update
    setProducts((prev) =>
      prev.map((p) => (p.id === id ? { ...p, ...fields } : p))
    );

    // A corrected cost or expiry also applies to the stock it describes: the batches with no
    // supplier, or the only batch left. Supplier batches are corrected under Batches.
    const costChanged = updates.costPrice !== undefined && updates.costPrice !== before?.costPrice;
    const expiryChanged =
      updates.expiryDate !== undefined && (updates.expiryDate || undefined) !== (before?.expiryDate || undefined);
    if (costChanged || expiryChanged) {
      const inStock = stockBatchesRef.current.filter((b) => b.productId === id && b.quantityRemaining > 0);
      for (const batch of inStock) {
        const changes: StockBatchUpdates = {};
        if (costChanged && !batch.supplierId) changes.unitCost = updates.costPrice;
        if (expiryChanged && (!batch.supplierId || inStock.length === 1)) changes.expiryDate = updates.expiryDate || undefined;
        if (Object.keys(changes).length > 0) updateStockBatch(batch.id, changes);
      }
    }

    if (CLOUD_URL) {
      const dbUpdates: Record<string, unknown> = {};
      if (updates.sku) dbUpdates.sku = updates.sku;
      if (updates.name) dbUpdates.name = updates.name;
      if (updates.description !== undefined) dbUpdates.description = updates.description;
      if (updates.categoryId) dbUpdates.category_id = updates.categoryId;
      if (updates.unitId) dbUpdates.unit_id = updates.unitId;
      if (updates.costPrice !== undefined) dbUpdates.cost_price = updates.costPrice;
      if (updates.sellingPrice !== undefined) dbUpdates.selling_price = updates.sellingPrice;
      if (updates.lowStockThreshold !== undefined) dbUpdates.low_stock_threshold = updates.lowStockThreshold;
      if (updates.expiryDate !== undefined) dbUpdates.expiry_date = updates.expiryDate || null;
      if (updates.barcode !== undefined) dbUpdates.barcode = updates.barcode || null;
      if (updates.barcodeEnabled !== undefined) dbUpdates.barcode_enabled = updates.barcodeEnabled;
      if (updates.allowDecimal !== undefined) dbUpdates.allow_decimal = updates.allowDecimal;
      if (updates.packs !== undefined) dbUpdates.packs = updates.packs.length > 0 ? updates.packs : null;

      // Avoid a DB call with an empty update payload (can cause a 400 in PostgREST).
      if (Object.keys(dbUpdates).length > 0) {
        enqueuePendingSync('product_update', { id, dbUpdates });
      }
    }
    if (stockDelta !== 0) void adjustProductStock(id, stockDelta);
    return true;
  };

  // A manual change of stock (stock count, quick add, a bill line without batch records). Added
  // units become a batch with no supplier; removed ones leave the earliest expiry first.
  const adjustProductStock = (
    productId: string,
    delta: number,
    reason = 'Stock adjusted',
    orderId?: string,
    batch?: { expiryDate?: string; unitCost?: number }
  ) => {
    const current = productsRef.current.find((p) => p.id === productId);
    if (!current || delta === 0) return Promise.resolve();
    // Stock moved by a bill (cancel, edit, exchange) is part of that bill's own record.
    if (!orderId) {
      logActivity(
        'stock_adjusted',
        'product',
        productId,
        `${current.name}: ${delta > 0 ? '+' : ''}${delta} (${reason}), stock ${current.stockQuantity} -> ${current.stockQuantity + delta}`,
        { delta, reason, before: current.stockQuantity, expiryDate: batch?.expiryDate ?? null, unitCost: batch?.unitCost ?? null }
      );
    }
    if (delta > 0) {
      addStockAsBatch(current, delta, reason, undefined, batch);
    } else {
      const picked = pickBatches(stockBatchesRef.current, productId, -delta, current.costPrice);
      moveStock(productId, allocationMoves(picked, -1), reason, orderId);
    }
    return Promise.resolve();
  };

  // Past sales keep the product's name and SKU on their lines (the database sets the line's
  // product link to null). The open sale and held bills drop it: see the cart clean-up below.
  const deleteProducts = (ids: string[]) => {
    const removing = new Set(ids);
    const names = productsRef.current.filter((p) => removing.has(p.id)).map((p) => p.name);
    if (names.length > 0) {
      logActivity(
        'products_deleted',
        'product',
        ids.length === 1 ? ids[0] : undefined,
        `Deleted ${names.length} product${names.length === 1 ? '' : 's'}: ${names.slice(0, 5).join(', ')}${names.length > 5 ? ` and ${names.length - 5} more` : ''}`,
        { ids, names }
      );
    }
    productsRef.current = productsRef.current.filter((p) => !removing.has(p.id));
    setProducts((prev) => prev.filter((p) => !removing.has(p.id)));
    stockBatchesRef.current = stockBatchesRef.current.filter((b) => !removing.has(b.productId));
    setStockBatches((prev) => prev.filter((b) => !removing.has(b.productId)));

    if (CLOUD_URL) {
      enqueuePendingSync('product_delete', { ids });
      enqueuePendingSync('db_writes', { writes: [{ table: 'stock_batches', kind: 'delete', in: ['product_id', ids] }] });
    }
  };

  const getProductBySku = (sku: string) => {
    return products.find((p) => p.sku.toLowerCase() === sku.toLowerCase());
  };

  // Unit and category names are compared trimmed and ignoring case. Unit names are unique in the
  // database, so a duplicate would be rejected and never reach the cloud.
  const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

  // Unit functions
  const addUnit = (unit: Omit<Unit, 'id'>): boolean => {
    const name = unit.name.trim();
    if (!name) {
      toast.error('Unit name is required');
      return false;
    }
    if (unitsRef.current.some((u) => sameName(u.name, name))) {
      toast.error(`A unit called "${name}" already exists`);
      return false;
    }
    const newUnit: Unit = { id: generateId(), name, description: unit.description?.trim() || '' };
    unitsRef.current = [...unitsRef.current, newUnit];
    setUnits((prev) => [...prev, newUnit]);

    if (CLOUD_URL) {
      enqueuePendingSync('db_writes', { writes: [{ table: 'units', kind: 'upsert', rows: newUnit }] });
    }
    return true;
  };

  const updateUnit = (id: string, updates: Partial<Unit>): boolean => {
    const current = unitsRef.current.find((u) => u.id === id);
    if (!current) return false;
    const next: Unit = { ...current };
    if (updates.name !== undefined) {
      const name = updates.name.trim();
      if (!name) {
        toast.error('Unit name is required');
        return false;
      }
      if (unitsRef.current.some((u) => u.id !== id && sameName(u.name, name))) {
        toast.error(`A unit called "${name}" already exists`);
        return false;
      }
      next.name = name;
    }
    if (updates.description !== undefined) next.description = updates.description.trim();
    unitsRef.current = unitsRef.current.map((u) => (u.id === id ? next : u));
    setUnits((prev) => prev.map((u) => (u.id === id ? next : u)));

    if (CLOUD_URL) {
      enqueuePendingSync('db_writes', {
        writes: [{ table: 'units', kind: 'update', values: { name: next.name, description: next.description ?? null }, eq: ['id', id] }],
      });
    }
    return true;
  };

  /**
   * Deletes a unit. Products still using it must be moved to `replacementId`: the database refuses
   * to delete a unit that products point at, so it would stay in the cloud while gone here.
   */
  const deleteUnit = (id: string, replacementId?: string): boolean => {
    if (!unitsRef.current.some((u) => u.id === id)) return false;
    const target =
      replacementId && replacementId !== id && unitsRef.current.some((u) => u.id === replacementId) ? replacementId : undefined;
    const inUse = productsRef.current.filter((p) => p.unitId === id).length;
    if (inUse > 0 && !target) {
      toast.error(`${inUse} product${inUse === 1 ? '' : 's'} still use this unit. Choose another unit for them first.`);
      return false;
    }

    if (target) {
      productsRef.current = productsRef.current.map((p) => (p.unitId === id ? { ...p, unitId: target } : p));
      setProducts((prev) => prev.map((p) => (p.unitId === id ? { ...p, unitId: target } : p)));
    }
    unitsRef.current = unitsRef.current.filter((u) => u.id !== id);
    setUnits((prev) => prev.filter((u) => u.id !== id));

    if (CLOUD_URL) {
      // In this order: the products move first (also any the other PC added), then the unit goes.
      const writes: DbWrite[] = [];
      if (target) writes.push({ table: 'products', kind: 'update', values: { unit_id: target }, eq: ['unit_id', id] });
      writes.push({ table: 'units', kind: 'delete', eq: ['id', id] });
      enqueuePendingSync('db_writes', { writes });
    }
    return true;
  };

  const getUnitById = (id: string) => {
    return units.find((u) => u.id === id);
  };

  // Category functions
  const addCategory = (category: Omit<Category, 'id'>): boolean => {
    const name = category.name.trim();
    if (!name) {
      toast.error('Category name is required');
      return false;
    }
    if (categoriesRef.current.some((c) => sameName(c.name, name))) {
      toast.error(`A category called "${name}" already exists`);
      return false;
    }
    const newCategory: Category = { id: generateId(), name, description: category.description?.trim() || '' };
    categoriesRef.current = [...categoriesRef.current, newCategory];
    setCategories((prev) => [...prev, newCategory]);

    if (CLOUD_URL) {
      enqueuePendingSync('db_writes', { writes: [{ table: 'categories', kind: 'upsert', rows: newCategory }] });
    }
    return true;
  };

  const updateCategory = (id: string, updates: Partial<Category>): boolean => {
    const current = categoriesRef.current.find((c) => c.id === id);
    if (!current) return false;
    const next: Category = { ...current };
    if (updates.name !== undefined) {
      const name = updates.name.trim();
      if (!name) {
        toast.error('Category name is required');
        return false;
      }
      if (categoriesRef.current.some((c) => c.id !== id && sameName(c.name, name))) {
        toast.error(`A category called "${name}" already exists`);
        return false;
      }
      next.name = name;
    }
    if (updates.description !== undefined) next.description = updates.description.trim();
    categoriesRef.current = categoriesRef.current.map((c) => (c.id === id ? next : c));
    setCategories((prev) => prev.map((c) => (c.id === id ? next : c)));

    if (CLOUD_URL) {
      enqueuePendingSync('db_writes', {
        writes: [{ table: 'categories', kind: 'update', values: { name: next.name, description: next.description }, eq: ['id', id] }],
      });
    }
    return true;
  };

  /** Deletes a category, moving products that still use it to `replacementId` first (see deleteUnit). */
  const deleteCategory = (id: string, replacementId?: string): boolean => {
    if (!categoriesRef.current.some((c) => c.id === id)) return false;
    const target =
      replacementId && replacementId !== id && categoriesRef.current.some((c) => c.id === replacementId)
        ? replacementId
        : undefined;
    const inUse = productsRef.current.filter((p) => p.categoryId === id).length;
    if (inUse > 0 && !target) {
      toast.error(`${inUse} product${inUse === 1 ? '' : 's'} still use this category. Choose another category for them first.`);
      return false;
    }

    if (target) {
      productsRef.current = productsRef.current.map((p) => (p.categoryId === id ? { ...p, categoryId: target } : p));
      setProducts((prev) => prev.map((p) => (p.categoryId === id ? { ...p, categoryId: target } : p)));
    }
    categoriesRef.current = categoriesRef.current.filter((c) => c.id !== id);
    setCategories((prev) => prev.filter((c) => c.id !== id));

    if (CLOUD_URL) {
      const writes: DbWrite[] = [];
      if (target) writes.push({ table: 'products', kind: 'update', values: { category_id: target }, eq: ['category_id', id] });
      writes.push({ table: 'categories', kind: 'delete', eq: ['id', id] });
      enqueuePendingSync('db_writes', { writes });
    }
    return true;
  };

  // Cart calculations
  const calculateItemDiscount = (item: CartItem): number =>
    lineDiscount(cartUnitPrice(item), item.quantity, item.discountAmount, item.discountType);

  const cartTaxRate = cartTaxOverride ?? settings.taxRate;

  // One worked-out set of figures for the cart, so every number on screen (and on the saved bill)
  // comes from the same place (see lib/orderMath computeSaleTotals).
  const getCartTotals = (cardFeeRate = 0, cardFeeAmount?: number): SaleTotals =>
    computeSaleTotals({
      lines: cart.map((item) => ({
        unitPrice: cartUnitPrice(item),
        quantity: item.quantity,
        discountAmount: item.discountAmount,
        discountType: item.discountType,
      })),
      globalDiscount,
      globalDiscountType,
      taxRate: cartTaxRate,
      cardFeeRate,
      cardFeeAmount,
    });

  const calculateSubtotal = (): number => getCartTotals().subtotal;
  const calculateGlobalDiscountAmount = (): number => getCartTotals().globalDiscount;

  const setCartTaxRate = (rate: number | null) => {
    setCartTaxOverride(rate === null ? null : clampTaxRate(rate));
  };

  const calculateTax = (): number => getCartTotals().taxAmount;
  const calculateTotal = (): number => getCartTotals().totalAmount;
  const calculateRounding = (): number => getCartTotals().roundingAmount;

  // Cart functions
  const addToCart = (product: Product, quantity = 1, pack?: ProductPack) => {
    const key = cartKey({ product, pack });
    setCart((prev) => {
      const existing = prev.find((item) => cartKey(item) === key);
      if (existing) {
        return prev.map((item) =>
          cartKey(item) === key
            ? { ...item, quantity: roundQty(item.quantity + quantity) }
            : item
        );
      }
      return [...prev, { product, pack, quantity, discountAmount: 0, discountType: 'fixed' }];
    });
  };

  // Cart lines are told apart by cartKey: a product's single units and each of its packs are separate lines.
  const updateCartItem = (key: string, updates: Partial<CartItem>) => {
    setCart((prev) =>
      prev.map((item) =>
        cartKey(item) === key ? { ...item, ...updates } : item
      )
    );
  };

  const removeFromCart = (key: string) => {
    setCart((prev) => prev.filter((item) => cartKey(item) !== key));
  };

  const clearCart = () => {
    localStorage.removeItem(CART_DRAFT_KEY); // right away: a sale that is finished must not come back
    setCart([]);
    setGlobalDiscountState(0);
    setGlobalDiscountType('fixed');
    setCartTaxOverride(null);
  };

  const setGlobalDiscount = (amount: number, type: 'fixed' | 'percentage') => {
    setGlobalDiscountState(amount);
    setGlobalDiscountType(type);
  };

  // Held cart functions
  const holdCart = (note?: string) => {
    if (cart.length === 0) return;
    const held: HeldCart = {
      id: generateId(),
      items: [...cart],
      globalDiscount,
      globalDiscountType,
      taxRate: cartTaxOverride ?? undefined,
      heldAt: new Date().toISOString(),
      note,
    };
    setHeldCarts((prev) => [...prev, held]);
    clearCart();
  };

  /**
   * Cart lines with today's product data. A cart (an open sale, or one held for hours) keeps a copy
   * of each product; if the price changed meanwhile the sale must use the new one.
   */
  const withLivePrices = (items: CartItem[]): { items: CartItem[]; changes: string[] } => {
    const changes: string[] = [];
    const next = items.map((item) => {
      const live = productsRef.current.find((p) => p.id === item.product.id);
      if (!live) return item;
      if (item.pack) {
        const livePack = live.packs?.find((x) => x.id === item.pack!.id);
        // A pack removed meanwhile keeps the price the cashier saw.
        if (!livePack || livePack.price === item.pack.price) return item;
        changes.push(`${live.name} (${livePack.name}): ${item.pack.price} -> ${livePack.price}`);
        return { ...item, product: live, pack: livePack };
      }
      if (live.sellingPrice === item.product.sellingPrice) return item;
      changes.push(`${live.name}: ${item.product.sellingPrice} -> ${live.sellingPrice}`);
      return { ...item, product: live };
    });
    return { items: changes.length > 0 ? next : items, changes };
  };

  const recallCart = (id: string) => {
    const held = heldCarts.find((h) => h.id === id);
    if (!held) return;
    const refreshed = withLivePrices(held.items);
    if (refreshed.changes.length > 0) toast.warning(`Price changed since this bill was held: ${refreshed.changes.join('; ')}`);
    // Recalling over an unfinished sale would lose it, so that sale is held instead.
    const open: HeldCart | null =
      cart.length > 0
        ? {
            id: generateId(),
            items: [...cart],
            globalDiscount,
            globalDiscountType,
            taxRate: cartTaxOverride ?? undefined,
            heldAt: new Date().toISOString(),
          }
        : null;
    setCart(refreshed.items);
    setGlobalDiscountState(held.globalDiscount);
    setGlobalDiscountType(held.globalDiscountType);
    setCartTaxOverride(held.taxRate ?? null);
    setHeldCarts((prev) => [...prev.filter((h) => h.id !== id), ...(open ? [open] : [])]);
    if (open) toast.info('The sale that was open has been put on hold.');
  };

  const deleteHeldCart = (id: string) => {
    setHeldCarts((prev) => prev.filter((h) => h.id !== id));
  };

  // A price changed (here, or on another PC) while a sale is open: the sale uses the new price.
  useEffect(() => {
    if (!isHydrated || cartRef.current.length === 0) return;
    const { items, changes } = withLivePrices(cartRef.current);
    if (changes.length === 0) return;
    setCart(items);
    toast.warning(`Price changed: ${changes.join('; ')}`);
  }, [products, isHydrated]);

  // The open sale is kept as a tiny draft (ids and numbers only), so a reload or crash does not
  // lose it. It is read back once, after the local data has loaded.
  const draftRestoredRef = useRef(false);
  useEffect(() => {
    if (!isHydrated || draftRestoredRef.current) return;
    draftRestoredRef.current = true;
    try {
      const raw = localStorage.getItem(CART_DRAFT_KEY);
      if (!raw || cartRef.current.length > 0) return;
      const draft = JSON.parse(raw) as CartDraft;
      const byId = new Map(products.map((p) => [p.id, p]));
      const items: CartItem[] = [];
      for (const l of draft.lines ?? []) {
        const product = byId.get(l.id);
        const pack = l.packId ? product?.packs?.find((x) => x.id === l.packId) : undefined;
        // A pack that was removed meanwhile can't come back.
        if (product && l.quantity > 0 && (!l.packId || pack)) {
          items.push({ product, pack, quantity: l.quantity, discountAmount: l.discountAmount, discountType: l.discountType });
        }
      }
      if (items.length === 0) return;
      setCart(items);
      setGlobalDiscountState(draft.globalDiscount ?? 0);
      setGlobalDiscountType(draft.globalDiscountType ?? 'fixed');
      setCartTaxOverride(draft.cartTaxOverride ?? null);
      toast.info('Your unfinished sale was brought back.');
    } catch {
      localStorage.removeItem(CART_DRAFT_KEY);
    }
  }, [isHydrated, products]);

  useEffect(() => {
    if (!isHydrated || !draftRestoredRef.current) return;
    const timer = setTimeout(() => {
      if (cart.length === 0) {
        localStorage.removeItem(CART_DRAFT_KEY);
        return;
      }
      const draft: CartDraft = {
        lines: cart.map((i) => ({
          id: i.product.id,
          packId: i.pack?.id,
          quantity: i.quantity,
          discountAmount: i.discountAmount,
          discountType: i.discountType,
        })),
        globalDiscount,
        globalDiscountType,
        cartTaxOverride,
      };
      localStorage.setItem(CART_DRAFT_KEY, JSON.stringify(draft));
    }, 500);
    return () => clearTimeout(timer);
  }, [isHydrated, cart, globalDiscount, globalDiscountType, cartTaxOverride]);

  // Products deleted here or on another PC leave the open sale and held bills. Selling one would
  // upload a sale line for a product the database no longer has, and the whole sale would be rejected.
  useEffect(() => {
    if (!isHydrated) return;
    // Looked up by id (the index is built once per product list), not by rebuilding a Set of every
    // product each time the cart changes.
    const exists = { has: (id: string) => !!productById(products, id) };
    const gone = cart.filter((item) => !exists.has(item.product.id));
    if (gone.length > 0) {
      setCart((prev) => prev.filter((item) => exists.has(item.product.id)));
      toast.warning(`Removed from the sale (deleted from inventory): ${gone.map((item) => item.product.name).join(', ')}`);
    }
    if (heldCarts.some((h) => h.items.some((item) => !exists.has(item.product.id)))) {
      setHeldCarts((prev) =>
        prev
          .map((h) => ({ ...h, items: h.items.filter((item) => exists.has(item.product.id)) }))
          .filter((h) => h.items.length > 0)
      );
    }
  }, [products, cart, heldCarts, isHydrated]);

  // ---------------------------------------------------------------------------
  // Check-in / check-out (day close)
  // ---------------------------------------------------------------------------
  // Latest copies, so two quick actions never work from an outdated list.
  const cashShiftsRef = useRef(cashShifts);
  cashShiftsRef.current = cashShifts;
  const cashMovementsRef = useRef(cashMovements);
  cashMovementsRef.current = cashMovements;

  const currentShift = findOpenShift(cashShifts, user?.id, getTill().id) ?? null;
  const userLabel = () => user?.fullName || user?.email || 'Unknown';

  /**
   * Writes a line to the activity log: who did what, and when. Kept on this PC and uploaded in the
   * background like everything else; never edited or deleted afterwards. Never blocks or fails the
   * action it describes.
   */
  const logActivity = (
    action: ActivityAction,
    entity: string,
    entityId: string | undefined,
    summary: string,
    details?: Record<string, unknown>
  ) => {
    try {
      const entry: ActivityEntry = {
        id: generateId(),
        at: new Date().toISOString(),
        userId: user?.id || 'unknown',
        userName: userLabel(),
        role: user?.role || '',
        action,
        entity,
        entityId,
        summary,
        details,
        tillId: getTill().id,
      };
      void db.activityLog.put(entry).catch((error) => console.error('Could not save the activity log entry:', error));
      if (CLOUD_URL) {
        enqueuePendingSync('db_writes', {
          writes: [{ table: 'activity_log', kind: 'upsert', rows: activityRow(entry), ignoreDuplicates: true }],
        });
      }
    } catch (error) {
      console.error('Could not write the activity log:', error);
    }
  };

  /** Adds or replaces a shift here and uploads it. */
  const saveShift = (shift: CashShift) => {
    const put = (list: CashShift[]) =>
      list.some((s) => s.id === shift.id) ? list.map((s) => (s.id === shift.id ? shift : s)) : [shift, ...list];
    cashShiftsRef.current = put(cashShiftsRef.current);
    setCashShifts(put);
    if (CLOUD_URL) {
      enqueuePendingSync('shift_writes', { writes: [{ table: 'cash_shifts', kind: 'upsert', rows: cashShiftRow(shift) }] });
    }
  };

  const recordCashMovement = (entry: Omit<CashMovement, 'id' | 'createdAt' | 'createdBy'>): CashMovement => {
    const movement: CashMovement = {
      ...entry,
      id: generateId(),
      createdAt: new Date().toISOString(),
      createdBy: userLabel(),
      tillId: getTill().id,
    };
    cashMovementsRef.current = [...cashMovementsRef.current, movement];
    setCashMovements((prev) => [...prev, movement]);
    if (CLOUD_URL) {
      enqueuePendingSync('shift_writes', { writes: [{ table: 'cash_movements', kind: 'upsert', rows: cashMovementRow(movement) }] });
    }
    return movement;
  };

  const startShift = (openingCash: number, note?: string): boolean => {
    if (!user) {
      toast.error('Sign in first');
      return false;
    }
    if (findOpenShift(cashShiftsRef.current, user.id, getTill().id)) {
      toast.error('Your shift is already open.');
      return false;
    }
    if (!Number.isFinite(openingCash) || openingCash < 0) {
      toast.error('Enter the cash in the drawer (0 or more).');
      return false;
    }
    saveShift({
      id: generateId(),
      userId: user.id,
      userName: userLabel(),
      tillId: getTill().id,
      tillName: getTill().name,
      openedAt: new Date().toISOString(),
      openingCash: round2(openingCash),
      openingNote: note?.trim() || undefined,
    });
    toast.success('Checked in. Your shift has started.');
    return true;
  };

  const addCashMovement = (type: 'in' | 'out', amount: number, reason: string): boolean => {
    const shift = findOpenShift(cashShiftsRef.current, user?.id, getTill().id);
    if (!shift) {
      toast.error('Start your shift first.');
      return false;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      toast.error('Enter an amount more than 0.');
      return false;
    }
    if (!reason.trim()) {
      toast.error('Write what the cash was for.');
      return false;
    }
    recordCashMovement({ shiftId: shift.id, type, kind: 'manual', amount: round2(amount), reason: reason.trim() });
    toast.success(type === 'in' ? 'Cash in recorded' : 'Cash out recorded');
    return true;
  };

  const getShiftSummary = (shift: CashShift): ShiftSummary =>
    shift.closedAt && shift.summary
      ? shift.summary
      : summarizeShift(shift, { orders, movements: cashMovements, customerTransactions });

  const closeShift = (
    shiftId: string,
    count: { countedCash: number; denominations?: Record<string, number>; note?: string }
  ): CashShift | null => {
    const shift = cashShiftsRef.current.find((s) => s.id === shiftId);
    if (!shift) {
      toast.error('Shift not found');
      return null;
    }
    if (shift.closedAt) {
      toast.error('This shift is already closed.');
      return null;
    }
    if (!user || (shift.userId !== user.id && user.role !== 'admin')) {
      toast.error('Only the cashier or an admin can close this shift.');
      return null;
    }
    if (!Number.isFinite(count.countedCash) || count.countedCash < 0) {
      toast.error('Enter the cash you counted (0 or more).');
      return null;
    }
    const closedAt = new Date().toISOString();
    // Frozen here: editing an old bill later must not change a shift that is already counted.
    const summary = summarizeShift(
      { ...shift, closedAt },
      { orders, movements: cashMovementsRef.current, customerTransactions: customerTransactionsRef.current }
    );
    const countedCash = round2(count.countedCash);
    const closed: CashShift = {
      ...shift,
      closedAt,
      closedBy: userLabel(),
      countedCash,
      expectedCash: summary.expectedCash,
      difference: round2(countedCash - summary.expectedCash),
      summary,
      denominations: count.denominations,
      closingNote: count.note?.trim() || undefined,
    };
    saveShift(closed);
    return closed;
  };

  /**
   * Cash that moves because a bill was cancelled or edited. A bill counted live by an open shift
   * needs nothing (that shift's figures follow the bill). An older bill (from a closed shift, or from
   * before shifts existed) moves cash now, so it is recorded in the signed-in user's shift.
   */
  const recordOlderBillCash = (before: Order, after: Order | null, label: string) => {
    const delta = round2((after ? cashOfOrder(after) : 0) - cashOfOrder(before));
    if (Math.abs(delta) < 0.005 || openShiftWithOrder(cashShiftsRef.current, before)) return;
    const shift = findOpenShift(cashShiftsRef.current, user?.id, getTill().id);
    if (!shift) {
      toast.warning(
        `No shift is open, so the Rs ${Math.abs(delta).toLocaleString('en-PK')} ${delta < 0 ? 'given back' : 'taken'} for this bill is not counted in any cash drawer.`
      );
      return;
    }
    recordCashMovement({
      shiftId: shift.id,
      type: delta > 0 ? 'in' : 'out',
      kind: 'bill_adjustment',
      amount: Math.abs(delta),
      reason: label,
      orderId: before.id,
    });
  };

  // Order functions
  const getExpiredStockIssue = (productId: string, quantity: number) => {
    const product = productsRef.current.find((p) => p.id === productId);
    if (!product) return null;
    const expired = expiredUnitsFor(
      stockBatchesRef.current.filter((b) => b.productId === productId),
      product.stockQuantity,
      product.expiryDate,
      todayLocal()
    );
    const issue = expiredStockIssue(product.stockQuantity, expired, quantity);
    return issue ? { ...issue, productName: product.name } : null;
  };

  const createOrder = async (options: CreateOrderOptions): Promise<Order> => {
    // Every sale belongs to a shift, so the cash count at check-out includes it.
    if (!findOpenShift(cashShiftsRef.current, user?.id, getTill().id)) {
      throw new Error('Check in first: start your shift before making a sale.');
    }
    const {
      items: cartItems,
      paymentMethod: requestedMethod,
      globalDiscount: orderGlobalDiscount,
      globalDiscountType: orderGlobalDiscountType,
      taxRate: orderTaxRate,
      amountTendered,
      clientName,
      clientPhone,
      transferType,
      transactionId,
      customerId,
    } = options;

    if (cartItems.length === 0) throw new Error('The cart is empty.');
    // The sale is charged at today's prices even if the cart was filled before a price change.
    const items = withLivePrices(cartItems).items;
    // Whole units, except for products sold by weight or volume.
    for (const item of items) {
      const live = productById(productsRef.current, item.product.id) ?? item.product;
      const problem = quantityProblem(item.quantity, !!live.allowDecimal && !item.pack);
      if (problem) throw new Error(`${item.product.name}: ${problem}`);
    }
    // Expired stock is never sold by accident. An admin can allow it for one bill.
    const expiredSold: string[] = [];
    // Per product, in single units: a product may be on the bill as units and as packs.
    for (const [productId, soldUnits] of unitsByProduct(items)) {
      const issue = getExpiredStockIssue(productId, soldUnits);
      if (!issue) continue;
      expiredSold.push(`${issue.productName} (${issue.expiredUnits} expired of ${soldUnits} sold)`);
      if (!options.allowExpired || user?.role !== 'admin') {
        throw new Error(
          `${issue.productName}: ${issue.expiredUnits} unit${issue.expiredUnits === 1 ? ' is' : 's are'} expired, only ${issue.sellableUnits} in date. ${
            user?.role === 'admin' ? 'Confirm to sell expired stock.' : 'Ask an admin to allow it.'
          }`
        );
      }
    }
    const splitParts = options.payments && options.payments.length > 1 ? options.payments : undefined;
    const paymentMethod: PaymentMethod = splitParts ? 'split' : requestedMethod;
    const cardPart = splitParts?.find((p) => p.method === 'card');
    const creditPart = splitParts?.find((p) => p.method === 'credit');
    // Without a customer a credit sale would never reach anyone's account.
    if ((paymentMethod === 'credit' || creditPart) && !(customerId && customers.some((c) => c.id === customerId))) {
      throw new Error('A credit sale needs a customer.');
    }

    // The same figures the cart and the pay window showed, worked out by the same function.
    const sale = computeSaleTotals({
      lines: items.map((item) => ({
        unitPrice: cartUnitPrice(item),
        quantity: item.quantity,
        discountAmount: item.discountAmount,
        discountType: item.discountType,
      })),
      globalDiscount: orderGlobalDiscount,
      globalDiscountType: orderGlobalDiscountType,
      taxRate: clampTaxRate(orderTaxRate ?? settings.taxRate),
      cardFeeRate: paymentMethod === 'card' || cardPart ? settings.cardFeePercent : 0,
      // A split bill pays the fee on its card part only.
      cardFeeAmount: splitParts ? cardFeeInside(cardPart?.amount ?? 0, settings.cardFeePercent ?? 0) : undefined,
    });
    const { itemDiscounts, subtotal, taxAmount, cardFeeAmount, cardFeeRate, totalAmount } = sale;
    if (splitParts) {
      const problem = splitProblem(splitParts, totalAmount, !!customerId);
      if (problem) throw new Error(problem);
    }
    const cashPart = splitParts ? amountPaidBy({ paymentMethod, payments: splitParts, totalAmount }, 'cash') : 0;
    const globalDiscountAmt = sale.globalDiscount;
    const itemDiscountTotal = sale.itemDiscountTotal;
    const dueOnAccount = splitParts ? creditPart?.amount ?? 0 : paymentMethod === 'credit' ? totalAmount : 0;
    if (splitParts && cashPart > 0 && amountTendered && amountTendered < cashPart) {
      throw new Error('The cash handed over is less than the cash part.');
    }
    const changeGiven = amountTendered ? amountTendered - (splitParts ? cashPart : totalAmount) : undefined;

    if (dueOnAccount > 0 && customerId) {
      const owing = customersRef.current.find((c) => c.id === customerId);
      const problem = owing ? creditLimitProblem(owing, dueOnAccount) : null;
      if (problem) throw new Error(problem);
    }

    const order: Order = {
      id: generateId(),
      createdAt: new Date().toISOString(),
      cashierId: user?.id || 'unknown',
      cashierName: user?.fullName || 'Unknown',
      tillId: getTill().id,
      billNo: nextBillNo(),
      subtotal,
      taxAmount,
      discountAmount: round2(globalDiscountAmt + itemDiscountTotal),
      totalAmount,
      roundingAmount: sale.roundingAmount || undefined,
      billDiscountType: orderGlobalDiscount > 0 ? orderGlobalDiscountType : undefined,
      billDiscountValue: orderGlobalDiscount > 0 ? orderGlobalDiscount : undefined,
      cardFeeAmount: cardFeeAmount || undefined,
      cardFeeRate: cardFeeRate || undefined,
      paymentMethod,
      payments: splitParts?.map((p) => ({ ...p })),
      status: dueOnAccount > 0 ? 'credit' : 'completed',
      amountTendered: splitParts && cashPart === 0 ? undefined : amountTendered,
      changeGiven: splitParts && cashPart === 0 ? undefined : changeGiven,
      clientName,
      clientPhone,
      transferType,
      transactionId,
      customerId,
    };

    // Each line records the batches it takes from, earliest expiry first, and their cost.
    // All lines are picked from the same stock and moved in one pass. (A cart holds each product once;
    // if one ever appeared twice, move line by line so the second pick sees what the first took.)
    const saleMoves: Array<{ productId: string; moves: StockMove[]; reason: string }> = [];
    // What the cloud needs for this sale is gathered here and uploaded as one call (see 'sale').
    const upload = CLOUD_URL ? { movements: [] as StockMovement[], ledger: [] as CustomerTransaction[] } : null;
    const lineByLine = new Set(items.map((i) => i.product.id)).size !== items.length; // e.g. units and a pack of one product
    const newOrderItems: OrderItem[] = items.map((item, index) => {
      const product = productById(productsRef.current, item.product.id);
      const allocations = product
        ? pickBatches(stockBatchesRef.current, product.id, cartUnits(item), product.costPrice, todayLocal(), !!options.allowExpired)
        : undefined;
      const perPack = item.pack?.unitsPerPack ?? 1;
      if (product && allocations) {
        const entry = { productId: product.id, moves: allocationMoves(allocations, -1), reason: 'Sale' };
        if (lineByLine) moveStockMany([entry], order.id, upload?.movements);
        else saleMoves.push(entry);
      }
      return {
        id: generateId(),
        orderId: order.id,
        productId: item.product.id,
        productName: item.pack ? packLineName(item.product, item.pack) : item.product.name,
        productSku: item.product.sku,
        quantity: item.quantity,
        unitPriceAtSale: cartUnitPrice(item),
        packName: item.pack?.name,
        unitsPerPack: item.pack?.unitsPerPack,
        // Cost of what was sold per line unit: of a whole pack on a pack line.
        unitCostAtSale: perPack * ((allocations && averageCost(allocations)) ?? item.product.costPrice),
        batchAllocations: allocations,
        discountAmount: itemDiscounts[index],
      };
    });

    moveStockMany(saleMoves, order.id, upload?.movements);

    // Optimistic update
    rememberBillNumbers([order]);
    setOrders((prev) => [order, ...prev]);
    setOrderItems((prev) => [...prev, ...newOrderItems]);
    if (expiredSold.length > 0) {
      logActivity('expired_stock_sold', 'bill', order.id, `Sold expired stock on bill #${billNumber(order.id)}: ${expiredSold.join('; ')}`, {
        products: expiredSold,
      });
    }

    // If credit sale with customer, add credit transaction (Digi Khata)
    if (dueOnAccount > 0 && customerId) {
      await addCreditTransaction(customerId, order.id, dueOnAccount, upload?.ledger);
    }

    if (upload) {
      // Uploaded in the background: checkout never waits for the internet.
      enqueuePendingSync('sale', { order, orderItems: newOrderItems, movements: upload.movements, ledger: upload.ledger[0] });
    }

    return order;
  };

  /**
   * Makes sure these bills (older ones live only in the local database), their lines, history and
   * the bills tied to them by an exchange are in memory. Call before opening, cancelling, editing,
   * exchanging or printing a bill that may be old.
   */
  const ensureBillsLoaded = async (ids: string[]): Promise<void> => {
    const held = new Set(dataRef.current.orders.map((o) => o.id));
    const missing = ids.filter((id) => !held.has(id));
    if (missing.length === 0) return;
    const bundle = await loadBillBundle(missing);
    // Rows already in memory are newer than the saved ones: keep them.
    const keepLocal = <R,>(local: R) => local;
    setOrders((prev) => applyDelta(prev, bundle.orders, [], { newestFirst: true, timeOf: (o) => o.createdAt, resolve: keepLocal }));
    setOrderItems((prev) => applyDelta(prev, bundle.orderItems, [], { resolve: keepLocal }));
    setOrderEditLogs((prev) => applyDelta(prev, bundle.orderEditLogs, [], { resolve: keepLocal }));
  };

  const getOrderItems = (orderId: string) => {
    return itemsOfOrder(orderItems, orderId);
  };

  const getCustomerOrders = (customerId: string) => {
    return ordersOfCustomer(orders, customerId);
  };

  const updateOrder = async (id: string, updates: Partial<Order>) => {
    setOrders((prev) => prev.map((o) => (o.id === id ? { ...o, ...updates } : o)));

    if (CLOUD_URL) {
      const dbUpdates: Record<string, unknown> = {};
      if (updates.paymentMethod !== undefined) dbUpdates.payment_method = updates.paymentMethod;
      if (updates.status !== undefined) dbUpdates.status = updates.status;
      if (updates.amountTendered !== undefined) dbUpdates.amount_tendered = updates.amountTendered;
      if (updates.changeGiven !== undefined) dbUpdates.change_given = updates.changeGiven;
      if (updates.clientName !== undefined) dbUpdates.client_name = updates.clientName;
      if (updates.clientPhone !== undefined) dbUpdates.client_phone = updates.clientPhone;
      if (updates.transferType !== undefined) dbUpdates.transfer_type = updates.transferType;
      if (updates.transactionId !== undefined) dbUpdates.transaction_id = updates.transactionId;
      if (updates.customerId !== undefined) dbUpdates.customer_id = updates.customerId;

      enqueuePendingSync('db_writes', { writes: [{ table: 'orders', kind: 'update', values: dbUpdates, eq: ['id', id] }] });
    }
  };

  /** What a bill looked like, kept in its history. */
  const orderSnapshot = (o: Order): Partial<Order> => ({
    subtotal: o.subtotal,
    taxAmount: o.taxAmount,
    discountAmount: o.discountAmount,
    totalAmount: o.totalAmount,
    paymentMethod: o.paymentMethod,
    status: o.status,
    clientName: o.clientName,
    clientPhone: o.clientPhone,
    customerId: o.customerId,
    cardFeeAmount: o.cardFeeAmount,
    cardFeeRate: o.cardFeeRate,
    roundingAmount: o.roundingAmount,
    amountTendered: o.amountTendered,
    changeGiven: o.changeGiven,
    originalOrderId: o.originalOrderId,
  });

  /** Adds an entry to a bill's history (edit, cancellation, exchange) and uploads it. */
  const recordOrderEditLog = (orderId: string, changesSummary: string, previous: Order, previousItems: OrderItem[]) => {
    const log: OrderEditLog = {
      id: generateId(),
      orderId,
      editedBy: user?.fullName || user?.email || 'Unknown',
      editedAt: new Date().toISOString(),
      changesSummary,
      previousOrder: orderSnapshot(previous),
      previousItems: [...previousItems],
    };
    setOrderEditLogs((prev) => [...prev, log]);
    if (CLOUD_URL) {
      editLogsQueuedRef.current.add(log.id);
      enqueuePendingSync('db_writes', { writes: [{ table: 'order_edit_logs', kind: 'upsert', rows: orderEditLogRow(log) }] });
    }
  };

  /** A customer ledger entry for a bill. The customer's totals follow from it, as in the database. */
  const postOrderLedgerEntry = (
    entry: Omit<CustomerTransaction, 'id' | 'createdAt'>,
    /** When given, the entry is handed back here instead of being uploaded on its own. */
    collect?: CustomerTransaction[]
  ) => {
    const transaction: CustomerTransaction = { ...entry, id: generateId(), createdAt: new Date().toISOString() };
    setCustomerTransactions((prev) => [...prev, transaction]);
    setCustomers((prev) =>
      prev.map((c) => (c.id === transaction.customerId ? applyCustomerLedger(c, { added: [transaction] }) : c))
    );
    if (collect) collect.push(transaction);
    else if (CLOUD_URL) {
      enqueuePendingSync(transaction.type === 'credit' ? 'customer_credit' : 'customer_payment', { transaction });
    }
  };

  /**
   * Takes off customer accounts whatever a bill still puts on them: the credit its ledger entries
   * add up to (a credit sale less any reversals) is reversed, and a refund to the account (an
   * exchange with a negative total) is taken back. Customers deleted since are skipped.
   */
  const reverseOrderLedger = (orderId: string, label: string) => {
    const netCredit = new Map<string, number>();
    for (const t of customerTransactions) {
      if (t.orderId !== orderId) continue;
      netCredit.set(t.customerId, (netCredit.get(t.customerId) || 0) + customerTxEffect(t).credit);
    }
    for (const [customerId, amount] of netCredit) {
      if (Math.abs(amount) < 0.005 || !customers.some((c) => c.id === customerId)) continue;
      postOrderLedgerEntry(
        amount > 0
          ? { customerId, orderId, type: 'payment', amount, description: `Credit reversal - ${label}` }
          : { customerId, orderId, type: 'credit', amount: -amount, description: `Refund taken back - ${label}` }
      );
    }
  };

  const cancelOrder = async (id: string, reason?: string): Promise<boolean> => {
    const order = orders.find((o) => o.id === id);
    if (!order) {
      toast.error('Bill not found');
      return false;
    }
    // A bill with exchanges against it would count those goods and refunds twice.
    const blocked = cancelBlockReason(order, orders);
    if (blocked) {
      toast.error(blocked);
      return false;
    }

    const relatedItems = getOrderItems(id);
    const exchange = isExchangeOrder(order);

    // Put stock back. On an exchange the returned goods (negative lines) go out of stock again.
    const cancelReason = exchange ? 'Exchange cancelled' : 'Bill cancelled';
    moveStockMany(
      relatedItems
        .filter((item) => item.batchAllocations)
        .map((item) => ({ productId: item.productId, moves: allocationMoves(item.batchAllocations!, 1), reason: cancelReason })),
      id
    );
    for (const item of relatedItems) {
      if (!item.batchAllocations) await adjustProductStock(item.productId, orderItemUnits(item), cancelReason, id);
    }

    await updateOrder(id, { status: 'refunded' });
    recordOlderBillCash(order, null, `${exchange ? 'Exchange' : 'Bill'} #${billNumber(id)} cancelled`);

    reverseOrderLedger(id, `Cancelled ${exchange ? 'exchange' : 'order'} #${billNumber(id)}`);

    const note = reason?.trim() ? ` Reason: ${reason.trim()}` : '';
    recordOrderEditLog(id, `${exchange ? 'Exchange' : 'Bill'} cancelled.${note}`, order, relatedItems);
    logActivity(
      'bill_cancelled',
      'bill',
      id,
      `Cancelled ${exchange ? 'exchange' : 'bill'} #${billNumber(id)} (${rs(order.totalAmount)}, ${order.paymentMethod}).${note}`,
      { totalAmount: order.totalAmount, paymentMethod: order.paymentMethod, reason: reason?.trim() || null, madeBy: order.cashierName }
    );
    const original = exchange ? orders.find((o) => o.id === order.originalOrderId) : undefined;
    if (original) {
      recordOrderEditLog(
        original.id,
        `Exchange #${billNumber(id)} cancelled (it ${describeExchange(relatedItems, order.totalAmount, order.paymentMethod)}).${note}`,
        original,
        getOrderItems(original.id)
      );
    }
    return true;
  };

  const updateOrderFull = async (id: string, newItems: BillEditLine[], orderUpdates: Partial<Order>): Promise<boolean> => {
    const existingOrder = orders.find((o) => o.id === id);
    if (!existingOrder) {
      toast.error('Bill not found');
      return false;
    }
    // Cancelled bills, exchanges, and bills with exchanges against them can't be changed.
    const blocked = editBlockReason(existingOrder, orders, orderItems.filter((item) => item.orderId === id));
    if (blocked) {
      toast.error(blocked);
      return false;
    }
    if (newItems.length === 0) {
      toast.error('Bill must have at least one item');
      return false;
    }
    const badLine = newItems.find(
      (i) =>
        quantityProblem(i.quantity, !!productsRef.current.find((p) => p.id === i.productId)?.allowDecimal) !== null ||
        !(i.unitPrice >= 0) ||
        !(i.discountAmount >= 0)
    );
    if (badLine) {
      toast.error(`Check the quantity, price and discount of ${badLine.productName}`);
      return false;
    }

    const finalPaymentMethod = orderUpdates.paymentMethod || existingOrder.paymentMethod;
    // `customerId` given but empty removes the customer. A customer deleted since can't stay linked.
    const wantedCustomerId = 'customerId' in orderUpdates ? orderUpdates.customerId : existingOrder.customerId;
    const finalCustomerId = wantedCustomerId && customers.some((c) => c.id === wantedCustomerId) ? wantedCustomerId : undefined;
    if (finalPaymentMethod === 'credit' && !finalCustomerId) {
      toast.error('A credit bill needs a customer. Choose one, or pick another payment method.');
      return false;
    }
    const finalClientName = 'clientName' in orderUpdates ? orderUpdates.clientName || undefined : existingOrder.clientName;
    const finalClientPhone = 'clientPhone' in orderUpdates ? orderUpdates.clientPhone || undefined : existingOrder.clientPhone;

    const oldItems = orderItems.filter((item) => item.orderId === id);
    // The bill line an edited line came from (lines of deleted products have no product id to match on).
    const sourceOf = (line: BillEditLine) =>
      (line.sourceItemId ? oldItems.find((o) => o.id === line.sourceItemId) : undefined) ??
      (line.productId ? oldItems.find((o) => o.productId === line.productId) : undefined);

    // --- History entry ---
    const changes: string[] = [];
    const keptLines = new Set<string>();
    for (const ni of newItems) {
      const existing = sourceOf(ni);
      if (!existing) {
        changes.push(`Added ${ni.productName} (×${ni.quantity})`);
        continue;
      }
      keptLines.add(existing.id);
      const diffs: string[] = [];
      if (existing.quantity !== ni.quantity) diffs.push(`qty: ${existing.quantity}→${ni.quantity}`);
      if (existing.unitPriceAtSale !== ni.unitPrice) diffs.push(`price: ${existing.unitPriceAtSale}→${ni.unitPrice}`);
      if (existing.discountAmount !== ni.discountAmount) diffs.push(`discount: ${existing.discountAmount}→${ni.discountAmount}`);
      if (diffs.length > 0) changes.push(`${ni.productName}: ${diffs.join(', ')}`);
    }
    for (const oi of oldItems) {
      if (!keptLines.has(oi.id)) changes.push(`Removed ${oi.productName} (×${oi.quantity})`);
    }
    if ((finalClientName || '') !== (existingOrder.clientName || '')) {
      changes.push(`Client name: "${existingOrder.clientName || ''}" → "${finalClientName || ''}"`);
    }
    if ((finalClientPhone || '') !== (existingOrder.clientPhone || '')) {
      changes.push(`Client phone: "${existingOrder.clientPhone || ''}" → "${finalClientPhone || ''}"`);
    }
    if (finalPaymentMethod !== existingOrder.paymentMethod) {
      changes.push(`Payment: ${existingOrder.paymentMethod} → ${finalPaymentMethod}`);
    }
    if ((existingOrder.customerId || undefined) !== finalCustomerId) {
      const nameOf = (cid?: string) => (cid ? customers.find((c) => c.id === cid)?.name || 'deleted customer' : 'none');
      changes.push(`Customer: ${nameOf(existingOrder.customerId)} → ${nameOf(finalCustomerId)}`);
    }

    // --- Stock: apply only the difference between the old and the new quantities ---
    const stockDeltas = new Map<string, number>();
    for (const oi of oldItems) {
      if (oi.productId) stockDeltas.set(oi.productId, roundQty((stockDeltas.get(oi.productId) || 0) + oi.quantity));
    }
    for (const ni of newItems) {
      if (ni.productId) stockDeltas.set(ni.productId, roundQty((stockDeltas.get(ni.productId) || 0) - ni.quantity));
    }

    if (!settings.allowNegativeStock) {
      for (const [productId, delta] of stockDeltas) {
        const product = productsRef.current.find((p) => p.id === productId);
        if (product && delta < 0 && roundQty(product.stockQuantity + delta) < 0) {
          toast.error(`Insufficient stock for ${product.name}`);
          return false;
        }
      }
    }

    // Batch by batch: units coming off a line go back where they came from, then the lines that
    // grew take theirs.
    const used = new Set<string>();
    const plan = newItems.map((line) => {
      const source = sourceOf(line);
      const own = source && !used.has(source.id) && source.productId === (line.productId || '') ? source : undefined;
      if (own) used.add(own.id);
      return { source: own, allocations: own?.batchAllocations };
    });
    for (const old of oldItems) {
      if (used.has(old.id)) continue;
      if (old.batchAllocations) moveStock(old.productId, allocationMoves(old.batchAllocations, 1), 'Bill edited', id);
      else await adjustProductStock(old.productId, old.quantity, 'Bill edited', id);
    }
    for (const [index, line] of newItems.entries()) {
      const { source } = plan[index];
      if (!source) continue;
      const fewer = roundQty(source.quantity - line.quantity);
      if (!source.batchAllocations) {
        if (fewer !== 0) await adjustProductStock(line.productId, fewer, 'Bill edited', id);
      } else if (fewer > 0) {
        const { released, kept } = releaseAllocations(source.batchAllocations, fewer);
        moveStock(line.productId, allocationMoves(released, 1), 'Bill edited', id);
        plan[index].allocations = kept;
      }
    }
    for (const [index, line] of newItems.entries()) {
      const { source, allocations } = plan[index];
      const more = roundQty(line.quantity - (source?.quantity ?? 0));
      const product = productsRef.current.find((p) => p.id === line.productId);
      if (!product || more <= 0 || (source && !source.batchAllocations)) continue;
      const picked = pickBatches(stockBatchesRef.current, product.id, more, product.costPrice, todayLocal());
      moveStock(product.id, allocationMoves(picked, -1), 'Bill edited', id);
      plan[index].allocations = mergeAllocations(allocations ?? [], picked);
    }

    // --- Recalculate totals (keeps the bill's cart-wide discount and the tax rate it was sold with) ---
    const { subtotal, taxAmount, cardFeeRate, cardFeeAmount, roundingAmount, totalAmount, totalDiscount } = computeEditedOrderTotals({
      existingOrder,
      oldItems,
      newItems,
      paymentMethod: finalPaymentMethod,
      fallbackTaxRate: settings.taxRate,
      fallbackCardFeePercent: settings.cardFeePercent || 0,
    });

    // --- Customer account: take off what the bill put on it, then put the new amount on ---
    const ledgerFieldsChanged =
      round2(existingOrder.totalAmount) !== totalAmount ||
      existingOrder.paymentMethod !== finalPaymentMethod ||
      (existingOrder.customerId || undefined) !== finalCustomerId;

    if (ledgerFieldsChanged) {
      const label = `Edited order #${billNumber(id)}`;
      reverseOrderLedger(id, label);
      if (finalPaymentMethod === 'credit' && finalCustomerId && totalAmount > 0) {
        postOrderLedgerEntry({
          customerId: finalCustomerId,
          orderId: id,
          type: 'credit',
          amount: totalAmount,
          description: `Credit sale - ${label}`,
        });
      }
    }

    // --- New lines ---
    const newOrderItems: OrderItem[] = newItems.map((item, index) => {
      const source = sourceOf(item);
      const { allocations } = plan[index];
      const product = item.productId ? productsRef.current.find((p) => p.id === item.productId) : undefined;
      return {
        id: generateId(),
        orderId: id,
        // Empty once the product is deleted: the cloud would refuse a link to a missing product.
        productId: product ? item.productId : '',
        productName: item.productName,
        productSku: item.productSku,
        quantity: item.quantity,
        unitPriceAtSale: item.unitPrice,
        // Keep the cost recorded when the bill was made; only newly added products use today's cost.
        unitCostAtSale: (allocations && averageCost(allocations)) ?? source?.unitCostAtSale ?? product?.costPrice,
        batchAllocations: allocations,
        discountAmount: item.discountAmount,
      };
    });

    // Change is worked out again from the cash handed over; cleared once that no longer covers the bill.
    const tendered = existingOrder.amountTendered;
    const cashCovers = finalPaymentMethod === 'cash' && typeof tendered === 'number' && tendered >= totalAmount;

    const updatedOrder: Order = {
      ...existingOrder,
      ...orderUpdates,
      paymentMethod: finalPaymentMethod,
      customerId: finalCustomerId,
      clientName: finalClientName,
      clientPhone: finalClientPhone,
      subtotal,
      taxAmount,
      discountAmount: totalDiscount,
      totalAmount,
      roundingAmount: roundingAmount || undefined,
      cardFeeAmount: cardFeeAmount || undefined,
      cardFeeRate: cardFeeRate || undefined,
      // Changing to/from credit changes whether the bill counts as pending.
      status: finalPaymentMethod === 'credit' ? 'credit' : 'completed',
      amountTendered: cashCovers ? tendered : undefined,
      changeGiven: cashCovers ? round2(tendered - totalAmount) : undefined,
      transferType: finalPaymentMethod === 'transfer' ? orderUpdates.transferType ?? existingOrder.transferType : undefined,
      transactionId: finalPaymentMethod === 'transfer' ? orderUpdates.transactionId ?? existingOrder.transactionId : undefined,
    };

    setOrderItems((prev) => [...prev.filter((item) => item.orderId !== id), ...newOrderItems]);
    // The saving of rows to the local database never deletes (see writers): say which lines are gone.
    void deleteHistoryRows({ orderItems: oldItems.map((item) => item.id) });
    setOrders((prev) => prev.map((o) => (o.id === id ? updatedOrder : o)));
    recordOlderBillCash(existingOrder, updatedOrder, `Bill #${billNumber(id)} edited`);

    if (CLOUD_URL) {
      // The whole bill is uploaded again (so cleared fields are cleared in the cloud too), then the old lines removed.
      enqueuePendingSync('order_with_items', {
        order: updatedOrder,
        orderItems: newOrderItems,
        removeItemIds: oldItems.map((item) => item.id),
      });
    }

    recordOrderEditLog(id, changes.length > 0 ? changes.join('; ') : 'No changes detected', existingOrder, oldItems);
    logActivity(
      'bill_edited',
      'bill',
      id,
      `Edited bill #${billNumber(id)}: ${rs(existingOrder.totalAmount)} -> ${rs(updatedOrder.totalAmount)}. ${
        changes.length > 0 ? changes.join('; ') : 'No changes detected'
      }`,
      { before: existingOrder.totalAmount, after: updatedOrder.totalAmount, changes }
    );
    toast.success('Bill updated successfully');
    return true;
  };

  const getOrderEditLogs = (orderId: string): OrderEditLog[] => {
    return logsOfOrder(orderEditLogs, orderId);
  };

  const createExchange = async (
    originalOrderId: string,
    returns: Array<{ itemId: string; quantity: number }>,
    newItems: Array<{ productId: string; quantity: number; unitPrice: number; discountAmount: number }>,
    settlement: ExchangeSettlement
  ): Promise<Order> => {
    if (!findOpenShift(cashShiftsRef.current, user?.id, getTill().id)) {
      throw new Error('Check in first: start your shift before an exchange or return.');
    }
    const original = orders.find((o) => o.id === originalOrderId);
    if (!original) throw new Error('Bill not found.');
    const blocked = exchangeBlockReason(original);
    if (blocked) throw new Error(blocked);

    // --- What comes back (never more than is still on the bill) ---
    const returnable = getReturnableLines(original, orders, orderItems);
    const returnQty = new Map<string, number>();
    for (const r of returns) returnQty.set(r.itemId, (returnQty.get(r.itemId) || 0) + r.quantity);
    const returnInputs: ExchangeReturn[] = [];
    for (const [itemId, quantity] of returnQty) {
      if (!quantity) continue;
      const line = returnable.find((l) => l.item.id === itemId);
      if (!line) throw new Error('A returned item is not on this bill.');
      if (quantityProblem(quantity, !line.item.unitsPerPack && !!productsRef.current.find((p) => p.id === line.item.productId)?.allowDecimal) !== null || quantity > line.returnable) {
        throw new Error(`Only ${line.returnable} x ${line.item.productName} can be returned.`);
      }
      // The units go back to the batches this line took them from, less what came back before.
      let allocations: BatchAllocation[] | undefined;
      if (line.item.batchAllocations) {
        const exchangeIds = new Set(getActiveExchanges(original.id, orders).map((o) => o.id));
        const returnedBefore = orderItems
          .filter(
            (i) =>
              exchangeIds.has(i.orderId) &&
              i.quantity < 0 &&
              i.productId === line.item.productId &&
              (i.unitsPerPack ?? 1) === (line.item.unitsPerPack ?? 1)
          )
          .flatMap((i) => i.batchAllocations ?? []);
        // Batches count single units: a pack line gives back `quantity` packs of its size.
        const unitsBack = roundQty(quantity * (line.item.unitsPerPack ?? 1));
        const { released } = releaseAllocations(remainingAllocations(line.item.batchAllocations, returnedBefore), unitsBack);
        if (roundQty(released.reduce((sum, a) => sum + a.quantity, 0)) === unitsBack) allocations = released;
      }
      returnInputs.push({ item: line.item, alreadyReturned: line.returned, quantity, allocations });
    }
    if (returnInputs.length === 0) throw new Error('Choose at least one item the customer is bringing back.');

    // --- What the customer takes instead ---
    const newInputs: ExchangeNewItem[] = [];
    for (const n of newItems) {
      if (!n.quantity) continue;
      const product = productsRef.current.find((p) => p.id === n.productId);
      if (!product) throw new Error('A new item is no longer in the product list.');
      if (quantityProblem(n.quantity, !!product.allowDecimal) !== null || !(n.unitPrice >= 0) || !(n.discountAmount >= 0)) {
        throw new Error(`Check the quantity, price and discount of ${product.name}.`);
      }
      newInputs.push({
        productId: product.id,
        productName: product.name,
        productSku: product.sku,
        quantity: n.quantity,
        unitPrice: n.unitPrice,
        unitCost: product.costPrice,
        discountAmount: n.discountAmount,
      });
    }

    // Stock for the new items; returned units of the same product count towards it.
    if (!settings.allowNegativeStock) {
      const deltas = new Map<string, number>();
      for (const r of returnInputs) {
        if (r.item.productId) deltas.set(r.item.productId, roundQty((deltas.get(r.item.productId) || 0) + r.quantity * (r.item.unitsPerPack ?? 1)));
      }
      for (const n of newInputs) deltas.set(n.productId, roundQty((deltas.get(n.productId) || 0) - n.quantity));
      for (const [productId, delta] of deltas) {
        const product = productsRef.current.find((p) => p.id === productId);
        if (product && delta < 0 && roundQty(product.stockQuantity + delta) < 0) {
          throw new Error(`Insufficient stock for ${product.name}.`);
        }
      }
    }

    const { paymentMethod } = settlement;
    const customer = settlement.customerId ? customers.find((c) => c.id === settlement.customerId) : undefined;
    if (paymentMethod === 'credit' && !customer) {
      throw new Error('Choose the customer whose account this goes on.');
    }

    // Which batches the new goods come from, counting the returned units as back on the shelf.
    let shelf = stockBatchesRef.current;
    const now = new Date().toISOString();
    for (const r of returnInputs) {
      if (r.allocations) shelf = applyMoves(shelf, r.item.productId, allocationMoves(r.allocations, 1), now).batches;
    }
    for (const n of newInputs) {
      const allocations = pickBatches(shelf, n.productId, n.quantity, n.unitCost ?? 0, todayLocal());
      shelf = applyMoves(shelf, n.productId, allocationMoves(allocations, -1), now).batches;
      n.allocations = allocations;
      n.unitCost = averageCost(allocations) ?? n.unitCost;
    }

    const { lines, totals } = computeExchange({
      original,
      originalItems: orderItems.filter((i) => i.orderId === original.id),
      returns: returnInputs,
      newItems: newInputs,
      paymentMethod,
      taxRate: settings.taxRate,
      cardFeePercent: settings.cardFeePercent || 0,
    });
    const total = totals.totalAmount;
    const tendered = paymentMethod === 'cash' && total > 0 && settlement.amountTendered ? settlement.amountTendered : undefined;
    if (tendered !== undefined && tendered < total) throw new Error('The cash received is less than the amount due.');

    const id = generateId();
    // Name and phone stay as on the bill unless the exchange is put on another customer.
    const otherCustomer = customer && customer.id !== original.customerId ? customer : undefined;
    const order: Order = {
      id,
      createdAt: new Date().toISOString(),
      cashierId: user?.id || 'unknown',
      cashierName: user?.fullName || 'Unknown',
      tillId: getTill().id,
      billNo: nextBillNo(),
      subtotal: totals.subtotal,
      taxAmount: totals.taxAmount,
      discountAmount: totals.discountAmount,
      totalAmount: total,
      roundingAmount: totals.roundingAmount || undefined,
      cardFeeAmount: totals.cardFeeAmount || undefined,
      cardFeeRate: totals.cardFeeRate || undefined,
      paymentMethod,
      status: paymentMethod === 'credit' && total > 0 ? 'credit' : 'completed',
      amountTendered: tendered,
      changeGiven: tendered !== undefined ? round2(tendered - total) : undefined,
      clientName: otherCustomer ? otherCustomer.name : original.clientName ?? customer?.name,
      clientPhone: otherCustomer ? otherCustomer.phone : original.clientPhone ?? customer?.phone,
      transferType: paymentMethod === 'transfer' ? settlement.transferType : undefined,
      transactionId: paymentMethod === 'transfer' ? settlement.transactionId?.trim() || undefined : undefined,
      customerId: customer?.id,
      originalOrderId: original.id,
    };
    const exchangeItems: OrderItem[] = lines.map((line) => ({
      ...line,
      id: generateId(),
      orderId: id,
      // Empty once the product is deleted: the cloud would refuse a link to a missing product.
      productId: line.productId && productsRef.current.some((p) => p.id === line.productId) ? line.productId : '',
    }));

    rememberBillNumbers([order]);
    setOrders((prev) => [order, ...prev]);
    setOrderItems((prev) => [...prev, ...exchangeItems]);
    if (CLOUD_URL) {
      enqueuePendingSync('order_with_items', { order, orderItems: exchangeItems });
    }

    // Returned goods go back into stock, new goods come out of it (deleted products are skipped).
    moveStockMany(
      exchangeItems
        .filter((item) => item.batchAllocations)
        .map((item) => ({
          productId: item.productId,
          moves: allocationMoves(item.batchAllocations!, -1),
          reason: item.quantity < 0 ? 'Exchange return' : 'Exchange',
        })),
      id
    );
    for (const item of exchangeItems) {
      if (!item.batchAllocations) await adjustProductStock(item.productId, -orderItemUnits(item), item.quantity < 0 ? 'Exchange return' : 'Exchange', id);
    }

    // Settled on the customer's account: what they owe goes up, or a refund takes it down.
    const tag = `Exchange #${billNumber(id)} (bill #${billNumber(original.id)})`;
    if (paymentMethod === 'credit' && customer && total !== 0) {
      postOrderLedgerEntry(
        total > 0
          ? { customerId: customer.id, orderId: id, type: 'credit', amount: total, description: `Credit sale - ${tag}` }
          : { customerId: customer.id, orderId: id, type: 'payment', amount: -total, description: `Credit reversal - ${tag}` }
      );
    }

    recordOrderEditLog(
      original.id,
      `Exchange #${billNumber(id)}: ${describeExchange(exchangeItems, total, paymentMethod)}`,
      original,
      orderItems.filter((i) => i.orderId === original.id)
    );
    logActivity(
      'exchange_created',
      'bill',
      id,
      `Exchange #${billNumber(id)} on bill #${billNumber(original.id)}: ${describeExchange(exchangeItems, total, paymentMethod)}`,
      { originalOrderId: original.id, totalAmount: total, paymentMethod }
    );

    return order;
  };

  const updateSettings = async (updates: Partial<StoreSettings>) => {
    // The logo is a big picture: only say that it changed.
    const changedKeys = (Object.keys(updates) as Array<keyof StoreSettings>).filter(
      (key) => JSON.stringify(updates[key]) !== JSON.stringify(settings[key])
    );
    if (changedKeys.length > 0) {
      const show = (key: keyof StoreSettings) =>
        key === 'logo' ? 'logo changed' : `${key}: ${String(settings[key] ?? '')} -> ${String(updates[key] ?? '')}`;
      logActivity('settings_changed', 'settings', undefined, `Settings changed: ${changedKeys.map(show).join('; ')}`, {
        changed: changedKeys.filter((key) => key !== 'logo'),
      });
    }
    setSettings((prev) => ({ ...prev, ...updates }));

    if (CLOUD_URL) {
      const dbUpdates: Record<string, unknown> = {};
      if (updates.storeName !== undefined) dbUpdates.store_name = updates.storeName;
      if (updates.address !== undefined) dbUpdates.address = updates.address;
      if (updates.phone !== undefined) dbUpdates.phone = updates.phone;
      if (updates.taxRate !== undefined) dbUpdates.tax_rate = updates.taxRate;
      if (updates.cardFeePercent !== undefined) dbUpdates.card_fee_percent = updates.cardFeePercent;
      if (updates.receiptFooterMessage !== undefined) dbUpdates.receipt_footer_message = updates.receiptFooterMessage;
      if (updates.allowNegativeStock !== undefined) dbUpdates.allow_negative_stock = updates.allowNegativeStock;
      // Removing the logo arrives as `logo: undefined` and must clear it.
      if ('logo' in updates) dbUpdates.logo = updates.logo ?? null;

      // Single settings row (id 1).
      enqueuePendingSync('db_writes', { writes: [{ table: 'store_settings', kind: 'upsert', rows: { id: 1, ...dbUpdates } }] });
    } else {
      const newSettings = { ...settings, ...updates };
      void saveSettingsToDexie(newSettings);
    }
  };

  // Customer functions (Digi Khata)
  const addCustomer = (customer: Omit<Customer, 'id' | 'createdAt' | 'totalCredit' | 'totalPaid' | 'balance'>) => {
    const newCustomer: Customer = {
      ...customer,
      id: generateId(),
      createdAt: new Date().toISOString(),
      totalCredit: 0,
      totalPaid: 0,
      balance: 0,
    };
    customersRef.current = [...customersRef.current, newCustomer];
    setCustomers((prev) => [...prev, newCustomer]);

    if (CLOUD_URL) {
      enqueuePendingSync('customer_add', { customer: newCustomer });
    }
    return newCustomer.id;
  };

  const updateCustomer = (id: string, updates: Partial<Customer>) => {
    // Totals only ever change through ledger entries (see applyCustomerLedger).
    const { id: _id, createdAt: _createdAt, totalCredit: _credit, totalPaid: _paid, balance: _balance, ...details } = updates;
    setCustomers((prev) =>
      prev.map((c) => (c.id === id ? { ...c, ...details } : c))
    );

    if (CLOUD_URL) {
      const dbUpdates: Record<string, unknown> = {};
      if (details.name !== undefined) dbUpdates.name = details.name;
      if (details.phone !== undefined) dbUpdates.phone = details.phone;
      if (details.address !== undefined) dbUpdates.address = details.address;
      // A cleared NIC arrives as `nic: undefined` and must be cleared in the cloud too.
      if ('nic' in details) dbUpdates.nic = details.nic?.trim() || null;
      // A cleared limit arrives as `creditLimit: undefined` and must be cleared in the cloud too.
      if ('creditLimit' in details) dbUpdates.credit_limit = details.creditLimit && details.creditLimit > 0 ? details.creditLimit : null;

      if (Object.keys(dbUpdates).length > 0) enqueuePendingSync('customer_update', { id, dbUpdates });
    }
  };

  // The database also deletes the customer's ledger entries and reminders, and unlinks their bills
  // (which keep the name printed on them), so the same happens here.
  const deleteCustomer = (id: string): boolean => {
    const customer = customersRef.current.find((c) => c.id === id);
    // Deleting a customer erases their ledger, so money still owed (or held for them) can't just vanish.
    if (customer && Math.abs(customer.balance) >= 0.005) {
      toast.error(`${customer.name} has a balance of ${rs(customer.balance)}. Clear it before deleting the customer.`);
      return false;
    }
    if (customer) {
      logActivity('customer_deleted', 'customer', id, `Deleted customer ${customer.name} (${customer.phone || 'no phone'})`, {
        name: customer.name,
        phone: customer.phone,
        totalCredit: customer.totalCredit,
        totalPaid: customer.totalPaid,
      });
    }
    customersRef.current = customersRef.current.filter((c) => c.id !== id);
    customerTransactionsRef.current = customerTransactionsRef.current.filter((t) => t.customerId !== id);
    customerRemindersRef.current = customerRemindersRef.current.filter((r) => r.customerId !== id);
    setCustomers((prev) => prev.filter((c) => c.id !== id));
    setCustomerTransactions((prev) => prev.filter((t) => t.customerId !== id));
    setCustomerReminders((prev) => prev.filter((r) => r.customerId !== id));
    setOrders((prev) =>
      prev.some((o) => o.customerId === id) ? prev.map((o) => (o.customerId === id ? { ...o, customerId: undefined } : o)) : prev
    );

    if (CLOUD_URL) {
      enqueuePendingSync('customer_delete', { id });
    }
    return true;
  };

  const getCustomerById = (id: string) => {
    return customerById(customers, id);
  };

  // "Credit reversal ..." entries take a cancelled bill off the balance (see isCreditReversal), so a
  // payment typed in by hand must never be worded like one.
  const REVERSAL_WORDING_ERROR = 'A payment description can\'t start with "Credit reversal": that wording is kept for cancelled bills.';

  const addCustomerPayment = (customerId: string, amount: number, description: string, paymentMethod: 'cash' | 'card'): boolean => {
    if (!customersRef.current.some((c) => c.id === customerId)) {
      toast.error('Customer not found');
      return false;
    }
    if (!isValidAmount(amount)) {
      toast.error('Enter an amount above 0 with at most 2 decimals');
      return false;
    }
    const text = description.trim() || `${paymentMethod === 'card' ? 'Card' : 'Cash'} payment received`;
    if (isCreditReversal({ type: 'payment', description: text })) {
      toast.error(REVERSAL_WORDING_ERROR);
      return false;
    }
    const value = Number(amount.toFixed(2));
    const transaction: CustomerTransaction = {
      id: generateId(),
      customerId,
      type: 'payment',
      amount: value,
      paymentMethod,
      ...customerPaymentCharges(value, paymentMethod, settings.cardFeePercent ?? 0),
      description: text,
      createdAt: new Date().toISOString(),
    };
    customerTransactionsRef.current = [...customerTransactionsRef.current, transaction];
    setCustomerTransactions((prev) => [...prev, transaction]);
    setCustomers((prev) => prev.map((c) => (c.id === customerId ? applyCustomerLedger(c, { added: [transaction] }) : c)));

    if (CLOUD_URL) {
      // The customer's totals follow from the entry in the database.
      enqueuePendingSync('customer_payment', { transaction });
    }

    // Udhaar paid in cash goes into the drawer of whoever took it.
    if (paymentMethod === 'cash') {
      const shift = findOpenShift(cashShiftsRef.current, user?.id, getTill().id);
      if (shift) {
        const name = customers.find((c) => c.id === customerId)?.name || 'customer';
        recordCashMovement({
          shiftId: shift.id,
          type: 'in',
          kind: 'customer_payment',
          amount: value,
          reason: `Udhaar received from ${name}`,
          customerTransactionId: transaction.id,
        });
      } else {
        toast.warning('No shift is open, so this cash is not counted in any cash drawer.');
      }
    }
    return true;
  };

  /**
   * A credit (udhaar) entry typed in by hand: an opening balance carried over from the old
   * register, or goods given outside the till. It is a ledger entry like a credit bill, without a
   * bill, so the balance, the statement and the database totals all follow it.
   */
  const addCustomerCredit = (customerId: string, amount: number, description: string): boolean => {
    const customer = customersRef.current.find((c) => c.id === customerId);
    if (!customer) {
      toast.error('Customer not found');
      return false;
    }
    if (!isValidAmount(amount)) {
      toast.error('Enter an amount above 0 with at most 2 decimals');
      return false;
    }
    const value = Number(amount.toFixed(2));
    const text = description.trim() || 'Opening balance';
    const transaction: CustomerTransaction = {
      id: generateId(),
      customerId,
      type: 'credit',
      amount: value,
      description: text,
      createdAt: new Date().toISOString(),
    };
    customerTransactionsRef.current = [...customerTransactionsRef.current, transaction];
    setCustomerTransactions((prev) => [...prev, transaction]);
    setCustomers((prev) => prev.map((c) => (c.id === customerId ? applyCustomerLedger(c, { added: [transaction] }) : c)));
    logActivity('ledger_credit_added', 'customer', customerId, `Added credit of ${rs(value)} to ${customer.name}: ${text}`, {
      customer: customer.name,
      amount: value,
      description: text,
    });
    if (CLOUD_URL) enqueuePendingSync('customer_credit', { transaction });
    return true;
  };

  /**
   * Edits a customer ledger entry: amount, payment method, date (the calendar day; the time of day
   * is kept) and description. Entries that belong to a bill (credit sales and their reversals) only
   * allow the description to change: their amount follows the bill, which is edited or cancelled
   * from POS → Manage Bills.
   */
  /**
   * A payment switched between cash and card moves cash in or out of the drawer, in the shift of
   * whoever made the change. Amount edits and deletions don't: the cash was taken, and the
   * drawer figure keeps it (the change is in the activity log; a real correction is a Cash out entry).
   */
  const switchPaymentCash = (old: CustomerTransaction, next: CustomerTransaction) => {
    if (old.type !== 'payment') return;
    const wasCash = old.paymentMethod === 'cash';
    const isCash = next.paymentMethod === 'cash';
    if (wasCash === isCash) return;
    // Only cash that really went into a drawer can be taken out again.
    if (wasCash && !cashMovementsRef.current.some((m) => m.customerTransactionId === old.id && m.kind === 'customer_payment' && m.type === 'in')) return;
    const shift = findOpenShift(cashShiftsRef.current, user?.id, getTill().id);
    const amount = wasCash ? old.amount : next.amount;
    if (!shift) {
      toast.warning(`No shift is open, so the Rs ${amount.toLocaleString('en-PK')} that moved ${wasCash ? 'out of' : 'into'} the drawer is not counted in any cash drawer.`);
      return;
    }
    recordCashMovement({
      shiftId: shift.id,
      type: wasCash ? 'out' : 'in',
      kind: 'customer_payment',
      amount,
      reason: wasCash ? 'Payment changed from cash to card' : 'Payment changed from card to cash',
      customerTransactionId: old.id,
    });
  };

  const updateCustomerTransaction = (
    id: string,
    updates: { amount?: number; description?: string; paymentMethod?: 'cash' | 'card'; date?: string }
  ): boolean => {
    const old = customerTransactionsRef.current.find((t) => t.id === id);
    if (!old) return false;

    if (updates.amount !== undefined && !isValidAmount(updates.amount)) {
      toast.error('Enter an amount above 0 with at most 2 decimals');
      return false;
    }
    if (updates.date !== undefined && !isValidLocalDate(updates.date)) {
      toast.error('Enter a valid date');
      return false;
    }
    if (updates.date !== undefined && updates.date > todayLocal()) {
      toast.error("The date can't be in the future");
      return false;
    }

    // A card payment keeps the fee rate it was taken with; switching to card uses today's rate.
    const { next, dbUpdates } = editedCustomerTransaction(old, updates, settings.cardFeePercent ?? 0);

    if (old.orderId && (next.amount !== old.amount || next.paymentMethod !== old.paymentMethod || next.createdAt !== old.createdAt)) {
      toast.error(`This entry belongs to Bill #${billNumber(old.orderId)}. Edit or cancel the bill from POS → Manage Bills.`);
      return false;
    }
    if (isCreditReversal(old) !== isCreditReversal(next)) {
      toast.error(
        isCreditReversal(old)
          ? 'Keep "Credit reversal" at the start of this description: it is what takes the bill off the balance.'
          : REVERSAL_WORDING_ERROR
      );
      return false;
    }

    customerTransactionsRef.current = customerTransactionsRef.current.map((t) => (t.id === id ? next : t));
    setCustomerTransactions((prev) => prev.map((t) => (t.id === id ? next : t)));
    switchPaymentCash(old, next);
    logActivity(
      'ledger_edited',
      'customer_entry',
      id,
      `Edited ${old.type} entry of ${customersRef.current.find((c) => c.id === old.customerId)?.name ?? 'a customer'}: ${rs(old.amount)} ${old.paymentMethod ?? ''} -> ${rs(next.amount)} ${next.paymentMethod ?? ''}`.replace(/\s+/g, ' ').trim(),
      {
        customerId: old.customerId,
        before: { amount: old.amount, method: old.paymentMethod ?? null, description: old.description, at: old.createdAt },
        after: { amount: next.amount, method: next.paymentMethod ?? null, description: next.description, at: next.createdAt },
      }
    );
    setCustomers((prev) =>
      prev.map((c) => (c.id === old.customerId ? applyCustomerLedger(c, { removed: [old], added: [next] }) : c))
    );

    // The customer's totals follow from the edited entry in the database.
    if (CLOUD_URL && Object.keys(dbUpdates).length > 0) {
      enqueuePendingSync('customer_transaction_update', { id, dbUpdates });
    }
    return true;
  };

  const deleteCustomerTransaction = (id: string): boolean => {
    const old = customerTransactionsRef.current.find((t) => t.id === id);
    if (!old) return false;
    if (old.orderId) {
      toast.error(`This entry belongs to Bill #${billNumber(old.orderId)}. Edit or cancel the bill from POS → Manage Bills.`);
      return false;
    }

    customerTransactionsRef.current = customerTransactionsRef.current.filter((t) => t.id !== id);
    setCustomerTransactions((prev) => prev.filter((t) => t.id !== id));
    setCustomers((prev) => prev.map((c) => (c.id === old.customerId ? applyCustomerLedger(c, { removed: [old] }) : c)));
    logActivity(
      'ledger_deleted',
      'customer_entry',
      id,
      `Deleted ${old.type} entry of ${customersRef.current.find((c) => c.id === old.customerId)?.name ?? 'a customer'}: ${rs(old.amount)}${old.paymentMethod ? ` (${old.paymentMethod})` : ''} - ${old.description}`,
      { customerId: old.customerId, amount: old.amount, method: old.paymentMethod ?? null, description: old.description, at: old.createdAt }
    );

    if (CLOUD_URL) {
      // The customer's totals follow from the removed entry in the database.
      enqueuePendingSync('customer_transaction_delete', { id, customerId: old.customerId });
    }
    return true;
  };

  const getCustomerTransactions = (customerId: string) => {
    return transactionsOfCustomer(customerTransactions, customerId);
  };

  const addCustomerReminder = (
    customerId: string,
    frequency: ReminderFrequency,
    nextReminderDate: string,
    note?: string
  ): boolean => {
    if (!customersRef.current.some((c) => c.id === customerId)) {
      toast.error('Customer not found');
      return false;
    }
    if (!isValidLocalDate(nextReminderDate)) {
      toast.error('Choose a valid reminder date');
      return false;
    }
    const reminder: CustomerReminder = {
      id: generateId(),
      customerId,
      frequency,
      nextReminderDate,
      isActive: true,
      note: note?.trim() || undefined,
      createdAt: new Date().toISOString(),
    };

    customerRemindersRef.current = [reminder, ...customerRemindersRef.current];
    setCustomerReminders((prev) => [reminder, ...prev]);

    if (CLOUD_URL) {
      enqueuePendingSync('customer_reminder_add', { reminder });
    }
    return true;
  };

  const updateCustomerReminder = (id: string, updates: Partial<CustomerReminder>): boolean => {
    if (!customerRemindersRef.current.some((r) => r.id === id)) return false;
    if (updates.nextReminderDate !== undefined && !isValidLocalDate(updates.nextReminderDate)) {
      toast.error('Choose a valid reminder date');
      return false;
    }
    const { id: _id, customerId: _customerId, createdAt: _createdAt, ...changes } = updates;
    if ('note' in changes) changes.note = changes.note?.trim() || undefined;
    customerRemindersRef.current = customerRemindersRef.current.map((r) => (r.id === id ? { ...r, ...changes } : r));
    setCustomerReminders((prev) =>
      prev.map((reminder) => (reminder.id === id ? { ...reminder, ...changes } : reminder))
    );

    if (CLOUD_URL) {
      const dbUpdates: Record<string, unknown> = {};
      if (changes.frequency !== undefined) dbUpdates.frequency = changes.frequency;
      if (changes.nextReminderDate !== undefined) dbUpdates.next_reminder_date = changes.nextReminderDate;
      if (changes.isActive !== undefined) dbUpdates.is_active = changes.isActive;
      // A cleared note arrives as `note: undefined` and must be cleared in the cloud too.
      if ('note' in changes) dbUpdates.note = changes.note ?? null;
      if (changes.lastTriggeredAt !== undefined) dbUpdates.last_triggered_at = changes.lastTriggeredAt;

      if (Object.keys(dbUpdates).length > 0) enqueuePendingSync('customer_reminder_update', { id, dbUpdates });
    }
    return true;
  };

  const deleteCustomerReminder = (id: string) => {
    customerRemindersRef.current = customerRemindersRef.current.filter((r) => r.id !== id);
    setCustomerReminders((prev) => prev.filter((reminder) => reminder.id !== id));

    if (CLOUD_URL) {
      enqueuePendingSync('customer_reminder_delete', { id });
    }
  };

  const getCustomerReminders = (customerId: string) => {
    return customerReminders.filter((reminder) => reminder.customerId === customerId);
  };

  const getDueCustomerReminders = () => {
    const today = todayLocal();
    return customerReminders.filter((reminder) => reminder.isActive && reminder.nextReminderDate <= today);
  };

  const markReminderTriggered = (id: string) => {
    const reminder = customerRemindersRef.current.find((r) => r.id === id);
    if (!reminder) return;

    updateCustomerReminder(id, {
      lastTriggeredAt: new Date().toISOString(),
      nextReminderDate: calculateNextReminderDate(reminder.nextReminderDate, reminder.frequency),
    });
  };

  // Supplier functions
  const addSupplier = (
    supplier: Omit<Supplier, 'id' | 'createdAt' | 'totalPurchased' | 'totalPaid' | 'balance'>
  ) => {
    const newSupplier: Supplier = {
      ...supplier,
      id: generateId(),
      createdAt: new Date().toISOString(),
      totalPurchased: 0,
      totalPaid: 0,
      balance: 0,
    };

    suppliersRef.current = [newSupplier, ...suppliersRef.current];
    setSuppliers((prev) => [newSupplier, ...prev]);

    if (CLOUD_URL) {
      enqueuePendingSync('supplier_add', { supplier: newSupplier });
    }
  };

  const updateSupplier = (id: string, updates: Partial<Supplier>) => {
    // Totals only ever change through ledger entries (see applySupplierLedger).
    const { id: _id, createdAt: _createdAt, totalPurchased: _purchased, totalPaid: _paid, balance: _balance, ...details } = updates;
    setSuppliers((prev) => prev.map((s) => (s.id === id ? { ...s, ...details } : s)));

    if (CLOUD_URL) {
      const dbUpdates: Record<string, unknown> = {};
      if (details.name !== undefined) dbUpdates.name = details.name;
      if (details.phone !== undefined) dbUpdates.phone = details.phone;
      if (details.address !== undefined) dbUpdates.address = details.address;
      // Cleared optional fields arrive as `undefined` and must be cleared in the cloud too.
      if ('contactPerson' in details) dbUpdates.contact_person = details.contactPerson?.trim() || null;
      if ('notes' in details) dbUpdates.notes = details.notes?.trim() || null;

      if (Object.keys(dbUpdates).length > 0) enqueuePendingSync('supplier_update', { id, dbUpdates });
    }
  };

  // The database also deletes the supplier's purchases, payments and payment schedules.
  const deleteSupplier = (id: string): boolean => {
    const supplier = suppliersRef.current.find((s) => s.id === id);
    if (supplier && Math.abs(supplier.balance) >= 0.005) {
      toast.error(`${supplier.name} has a balance of ${rs(supplier.balance)}. Settle it before deleting the supplier.`);
      return false;
    }
    if (supplier) {
      logActivity('supplier_deleted', 'supplier', id, `Deleted supplier ${supplier.name}`, {
        name: supplier.name,
        totalPurchased: supplier.totalPurchased,
        totalPaid: supplier.totalPaid,
      });
    }
    suppliersRef.current = suppliersRef.current.filter((s) => s.id !== id);
    supplierPurchasesRef.current = supplierPurchasesRef.current.filter((p) => p.supplierId !== id);
    supplierPaymentSchedulesRef.current = supplierPaymentSchedulesRef.current.filter((s) => s.supplierId !== id);
    setSuppliers((prev) => prev.filter((s) => s.id !== id));
    setSupplierPurchases((prev) => prev.filter((p) => p.supplierId !== id));
    setSupplierPaymentSchedules((prev) => prev.filter((s) => s.supplierId !== id));

    if (CLOUD_URL) {
      enqueuePendingSync('supplier_delete', { id });
    }
    return true;
  };

  const getSupplierById = (id: string) => supplierById(suppliers, id);

  // Supplier ledger amounts are signed: purchases are positive, payments to the supplier negative.
  const isValidSupplierAmount = (amount: number) => isValidAmount(Math.abs(amount));

  const addSupplierPurchase = (purchase: Omit<SupplierPurchase, 'id' | 'createdAt'>): boolean => {
    if (!suppliersRef.current.some((s) => s.id === purchase.supplierId)) {
      toast.error('Supplier not found');
      return false;
    }
    if (!isValidSupplierAmount(purchase.amount)) {
      toast.error('Enter an amount above 0 with at most 2 decimals');
      return false;
    }
    if (!isValidLocalDate(purchase.purchaseDate)) {
      toast.error('Enter a valid date');
      return false;
    }
    const amount = Number(purchase.amount.toFixed(2));
    const newPurchase: SupplierPurchase = {
      ...purchase,
      amount,
      // The database requires a description.
      description: purchase.description.trim() || (amount < 0 ? 'Payment to supplier' : 'Purchase'),
      invoiceNumber: purchase.invoiceNumber?.trim() || undefined,
      id: generateId(),
      createdAt: new Date().toISOString(),
    };

    supplierPurchasesRef.current = [newPurchase, ...supplierPurchasesRef.current];
    setSupplierPurchases((prev) => [newPurchase, ...prev]);
    setSuppliers((prev) => prev.map((s) => (s.id === newPurchase.supplierId ? applySupplierLedger(s, { added: [newPurchase] }) : s)));

    if (CLOUD_URL) {
      // The supplier's totals follow from the entry in the database.
      enqueuePendingSync('supplier_purchase_add', { purchase: newPurchase });
    }
    return true;
  };

  /**
   * Edits a supplier ledger entry: amount (negative = payment, so flipping the sign turns a
   * purchase into a payment), date, invoice number and description.
   */
  const updateSupplierPurchase = (
    id: string,
    updates: { amount?: number; description?: string; purchaseDate?: string; invoiceNumber?: string }
  ): boolean => {
    const old = supplierPurchasesRef.current.find((p) => p.id === id);
    if (!old) return false;
    if (updates.amount !== undefined && !isValidSupplierAmount(updates.amount)) {
      toast.error('Enter an amount above 0 with at most 2 decimals');
      return false;
    }
    if (updates.purchaseDate !== undefined && !isValidLocalDate(updates.purchaseDate)) {
      toast.error('Enter a valid date');
      return false;
    }

    const { next, dbUpdates } = editedSupplierPurchase(old, updates);
    supplierPurchasesRef.current = supplierPurchasesRef.current.map((p) => (p.id === id ? next : p));
    setSupplierPurchases((prev) => prev.map((p) => (p.id === id ? next : p)));
    setSuppliers((prev) =>
      prev.map((s) => (s.id === old.supplierId ? applySupplierLedger(s, { removed: [old], added: [next] }) : s))
    );

    logActivity(
      'purchase_edited',
      'supplier_entry',
      id,
      `Edited supplier entry "${old.description}": ${rs(Math.abs(old.amount))} -> ${rs(Math.abs(next.amount))}`,
      { supplierId: old.supplierId, before: { amount: old.amount, description: old.description, date: old.purchaseDate }, after: { amount: next.amount, description: next.description, date: next.purchaseDate } }
    );
    // The supplier's totals follow from the edited entry in the database.
    if (CLOUD_URL && Object.keys(dbUpdates).length > 0) {
      enqueuePendingSync('supplier_purchase_update', { id, dbUpdates });
    }
    return true;
  };

  // Deleting a "Receive stock" entry does not take the stock back out (see isStockIntakeEntry).
  const deleteSupplierPurchase = (id: string): boolean => {
    const old = supplierPurchasesRef.current.find((p) => p.id === id);
    if (!old) return false;

    supplierPurchasesRef.current = supplierPurchasesRef.current.filter((p) => p.id !== id);
    setSupplierPurchases((prev) => prev.filter((p) => p.id !== id));
    setSuppliers((prev) => prev.map((s) => (s.id === old.supplierId ? applySupplierLedger(s, { removed: [old] }) : s)));
    logActivity('purchase_deleted', 'supplier_entry', id, `Deleted supplier entry "${old.description}" (${rs(Math.abs(old.amount))})`, {
      supplierId: old.supplierId,
      amount: old.amount,
      description: old.description,
      date: old.purchaseDate,
    });

    if (CLOUD_URL) {
      // The supplier's totals follow from the removed entry in the database.
      enqueuePendingSync('supplier_purchase_delete', { id, supplierId: old.supplierId });
    }
    return true;
  };

  const receiveSupplierStockBatch = (input: {
    supplierId: string;
    items: Array<{
      productId: string;
      quantity: number;
      unitCost?: number;
      expiryDate?: string;
      note?: string;
    }>;
    paidAmount?: number;
    purchaseDate?: string;
    invoiceNumber?: string;
    note?: string;
  }): boolean => {
    if (!input.items || input.items.length === 0) {
      toast.error('Please add at least one product item');
      return false;
    }

    const supplier = suppliersRef.current.find((s) => s.id === input.supplierId);
    if (!supplier) {
      toast.error('Supplier not found');
      return false;
    }
    if (input.purchaseDate && !isValidLocalDate(input.purchaseDate)) {
      toast.error('Enter a valid purchase date');
      return false;
    }

    const purchaseDate = input.purchaseDate || todayLocal();
    const createdAt = new Date().toISOString();

    const resolvedInvoiceNumber = input.invoiceNumber?.trim()
      ? input.invoiceNumber.trim()
      : `INV-${purchaseDate.replace(/-/g, '')}-${Date.now().toString().slice(-6)}`;

    let totalPurchaseAmount = 0;
    const itemSummaries: string[] = [];
    const purchaseId = generateId();
    // One batch per row: the same product bought from another supplier stays a separate batch.
    const batches: StockBatch[] = [];

    for (const item of input.items) {
      const product = productsRef.current.find((p) => p.id === item.productId);
      if (!product) {
        toast.error('One or more products were not found');
        return false;
      }
      const quantity = roundQty(item.quantity);
      const quantityIssue = quantityProblem(quantity, !!product.allowDecimal);
      if (quantityIssue) {
        toast.error(`${product.name}: ${quantityIssue}`);
        return false;
      }

      const unitCost = item.unitCost !== undefined ? item.unitCost : product.costPrice;
      if (!Number.isFinite(unitCost) || unitCost < 0) {
        toast.error('Unit cost must be a valid non-negative number');
        return false;
      }

      if (item.expiryDate && !isSensibleExpiry(item.expiryDate)) {
        toast.error(`${product.name}: the expiry date looks wrong. Check the year.`);
        return false;
      }

      totalPurchaseAmount += Number((unitCost * quantity).toFixed(2));
      itemSummaries.push(`${product.name} x${quantity}`);
      batches.push({
        id: generateId(),
        productId: product.id,
        supplierId: supplier.id,
        purchaseId,
        invoiceNumber: resolvedInvoiceNumber,
        unitCost,
        quantityReceived: quantity,
        quantityRemaining: 0,
        expiryDate: item.expiryDate || undefined,
        receivedAt: createdAt,
        note: item.note || undefined,
      });
    }

    const paidAmount = Number((input.paidAmount ?? 0).toFixed(2));
    if (!Number.isFinite(paidAmount) || paidAmount < 0) {
      toast.error('Paid amount must be a valid non-negative number');
      return false;
    }
    if (paidAmount > Number(totalPurchaseAmount.toFixed(2))) {
      toast.error('Paid amount cannot be greater than total purchase amount');
      return false;
    }

    const invoicePurchase: SupplierPurchase = {
      id: purchaseId,
      supplierId: supplier.id,
      // Always starts with "Stock intake" so the ledger can tell this entry also added stock.
      description:
        `Stock intake (${input.items.length} item${input.items.length === 1 ? '' : 's'}): ${itemSummaries.join(', ')}` +
        (input.note?.trim() ? ` - ${input.note.trim()}` : ''),
      amount: Number(totalPurchaseAmount.toFixed(2)),
      purchaseDate,
      invoiceNumber: resolvedInvoiceNumber,
      createdAt,
    };

    const paymentPurchase: SupplierPurchase | null = paidAmount > 0
      ? {
          id: generateId(),
          supplierId: supplier.id,
          description: `Payment received${resolvedInvoiceNumber ? ` for invoice ${resolvedInvoiceNumber}` : ''}`,
          amount: Number((-paidAmount).toFixed(2)),
          purchaseDate,
          invoiceNumber: resolvedInvoiceNumber,
          createdAt,
        }
      : null;

    const ledgerEntries = paymentPurchase ? [invoicePurchase, paymentPurchase] : [invoicePurchase];

    // Optimistic Update
    const received = batches.map((b) => ({ ...b, quantityRemaining: b.quantityReceived }));
    const nextBatches = [...stockBatchesRef.current, ...received];
    stockBatchesRef.current = nextBatches;
    setStockBatches((prev) => [...prev, ...received]);

    const changedProducts = new Map<string, Product>();
    for (const batch of received) {
      const product = changedProducts.get(batch.productId) ?? productsRef.current.find((p) => p.id === batch.productId)!;
      changedProducts.set(batch.productId, {
        ...product,
        stockQuantity: roundQty(product.stockQuantity + batch.quantityReceived),
        // A free bonus row (cost 0) must not turn the product's cost into 0.
        costPrice: batch.unitCost > 0 ? batch.unitCost : product.costPrice,
        expiryDate: expiryFor(product, nextBatches),
      });
    }
    productsRef.current = productsRef.current.map((p) => changedProducts.get(p.id) ?? p);
    setProducts((prev) => prev.map((p) => changedProducts.get(p.id) ?? p));
    supplierPurchasesRef.current = [...ledgerEntries, ...supplierPurchasesRef.current];
    setSupplierPurchases((prev) => [...ledgerEntries, ...prev]);
    setSuppliers((prev) => prev.map((s) => (s.id === supplier.id ? applySupplierLedger(s, { added: ledgerEntries }) : s)));

    // Uploaded in the background through the sync queue.
    if (CLOUD_URL) {
      enqueuePendingSync('supplier_stock_receive_batch', {
        // Only the two things that change on the product; stock arrives as movements.
        productPatches: [...changedProducts.values()].map((p) => ({
          productId: p.id,
          costPrice: p.costPrice,
          expiryDate: p.expiryDate ?? null,
        })),
        batches,
        stockMovements: batches.map((b) => ({
          id: generateId(),
          productId: b.productId,
          batchId: b.id,
          delta: b.quantityReceived,
          reason: `Received from ${supplier.name} (${resolvedInvoiceNumber})`,
          createdAt,
        })),
        purchases: ledgerEntries,
        supplierId: supplier.id,
      });
    }
    toast.success(`Stock intake saved (Invoice: ${resolvedInvoiceNumber})`);
    return true;
  };

  const receiveSupplierStock = (input: {
    productId: string;
    supplierId: string;
    quantity: number;
    unitCost?: number;
    paidAmount?: number;
    purchaseDate?: string;
    invoiceNumber?: string;
    note?: string;
  }): boolean => {
    return receiveSupplierStockBatch({
      supplierId: input.supplierId,
      items: [
        {
          productId: input.productId,
          quantity: input.quantity,
          unitCost: input.unitCost,
          note: input.note,
        },
      ],
      paidAmount: input.paidAmount,
      purchaseDate: input.purchaseDate,
      invoiceNumber: input.invoiceNumber,
      note: input.note,
    });
  };

  const getSupplierPurchases = (supplierId: string) =>
    purchasesOfSupplier(supplierPurchases, supplierId);

  const addSupplierPaymentSchedule = (
    schedule: Omit<SupplierPaymentSchedule, 'id' | 'createdAt' | 'isActive' | 'lastPaidAt'>
  ): boolean => {
    if (!suppliersRef.current.some((s) => s.id === schedule.supplierId)) {
      toast.error('Supplier not found');
      return false;
    }
    if (!isValidAmount(schedule.amount)) {
      toast.error('Enter an amount above 0 with at most 2 decimals');
      return false;
    }
    if (!isValidLocalDate(schedule.nextPaymentDate)) {
      toast.error('Choose a valid payment date');
      return false;
    }
    const newSchedule: SupplierPaymentSchedule = {
      ...schedule,
      amount: Number(schedule.amount.toFixed(2)),
      note: schedule.note?.trim() || undefined,
      id: generateId(),
      isActive: true,
      createdAt: new Date().toISOString(),
    };

    supplierPaymentSchedulesRef.current = [newSchedule, ...supplierPaymentSchedulesRef.current];
    setSupplierPaymentSchedules((prev) => [newSchedule, ...prev]);

    if (CLOUD_URL) {
      enqueuePendingSync('supplier_schedule_add', { schedule: newSchedule });
    }
    return true;
  };

  const updateSupplierPaymentSchedule = (id: string, updates: Partial<SupplierPaymentSchedule>): boolean => {
    if (!supplierPaymentSchedulesRef.current.some((s) => s.id === id)) return false;
    if (updates.amount !== undefined && !isValidAmount(updates.amount)) {
      toast.error('Enter an amount above 0 with at most 2 decimals');
      return false;
    }
    if (updates.nextPaymentDate !== undefined && !isValidLocalDate(updates.nextPaymentDate)) {
      toast.error('Choose a valid payment date');
      return false;
    }
    const { id: _id, supplierId: _supplierId, createdAt: _createdAt, ...changes } = updates;
    if (changes.amount !== undefined) changes.amount = Number(changes.amount.toFixed(2));
    if ('note' in changes) changes.note = changes.note?.trim() || undefined;
    supplierPaymentSchedulesRef.current = supplierPaymentSchedulesRef.current.map((s) => (s.id === id ? { ...s, ...changes } : s));
    setSupplierPaymentSchedules((prev) =>
      prev.map((s) => (s.id === id ? { ...s, ...changes } : s))
    );

    if (CLOUD_URL) {
      const dbUpdates: Record<string, unknown> = {};
      if (changes.frequency !== undefined) dbUpdates.frequency = changes.frequency;
      if (changes.nextPaymentDate !== undefined) dbUpdates.next_payment_date = changes.nextPaymentDate;
      if (changes.amount !== undefined) dbUpdates.amount = changes.amount;
      if (changes.isActive !== undefined) dbUpdates.is_active = changes.isActive;
      // A cleared note arrives as `note: undefined` and must be cleared in the cloud too.
      if ('note' in changes) dbUpdates.note = changes.note ?? null;
      if (changes.lastPaidAt !== undefined) dbUpdates.last_paid_at = changes.lastPaidAt;

      if (Object.keys(dbUpdates).length > 0) enqueuePendingSync('supplier_schedule_update', { id, dbUpdates });
    }
    return true;
  };

  const deleteSupplierPaymentSchedule = (id: string) => {
    supplierPaymentSchedulesRef.current = supplierPaymentSchedulesRef.current.filter((s) => s.id !== id);
    setSupplierPaymentSchedules((prev) => prev.filter((s) => s.id !== id));

    if (CLOUD_URL) {
      enqueuePendingSync('supplier_schedule_delete', { id });
    }
  };

  const getSupplierPaymentSchedules = (supplierId: string) =>
    supplierPaymentSchedules.filter((s) => s.supplierId === supplierId);

  const getDueSupplierPaymentSchedules = () => {
    const today = todayLocal();
    return supplierPaymentSchedules.filter((s) => s.isActive && s.nextPaymentDate <= today);
  };

  /** Records the scheduled amount as a payment to the supplier (dated today) and moves the schedule on. */
  const markSupplierSchedulePaid = (id: string): boolean => {
    const schedule = supplierPaymentSchedulesRef.current.find((s) => s.id === id);
    if (!schedule) return false;
    const supplier = suppliersRef.current.find((s) => s.id === schedule.supplierId);
    if (!supplier) {
      toast.error('Supplier not found');
      return false;
    }
    if (!isValidAmount(schedule.amount)) {
      toast.error('Set an amount for this schedule first');
      return false;
    }

    const createdAt = new Date().toISOString();
    const paymentEntry: SupplierPurchase = {
      id: generateId(),
      supplierId: supplier.id,
      description: schedule.note?.trim() || `Payment received (schedule: ${schedule.frequency})`,
      amount: Number((-schedule.amount).toFixed(2)),
      purchaseDate: todayLocal(),
      createdAt,
    };

    supplierPurchasesRef.current = [paymentEntry, ...supplierPurchasesRef.current];
    setSupplierPurchases((prev) => [paymentEntry, ...prev]);
    setSuppliers((prev) => prev.map((s) => (s.id === supplier.id ? applySupplierLedger(s, { added: [paymentEntry] }) : s)));

    if (CLOUD_URL) {
      // The supplier's totals follow from the entry in the database.
      enqueuePendingSync('supplier_payment_add', { purchase: paymentEntry });
    }

    updateSupplierPaymentSchedule(id, {
      lastPaidAt: createdAt,
      nextPaymentDate: calculateNextScheduleDate(schedule.nextPaymentDate, schedule.frequency),
    });
    return true;
  };

  // Helper to add credit transaction when creating credit order. (Always uploaded: it used to be
  // skipped when the customer was not in this render's list, e.g. one added a moment before.)
  const addCreditTransaction = async (customerId: string, orderId: string, amount: number, collect?: CustomerTransaction[]) => {
    postOrderLedgerEntry(
      {
        customerId,
        orderId,
        type: 'credit',
        amount,
        description: `Credit sale - Order #${billNumber(orderId)}`,
      },
      collect
    );
  };

  const manualSync = useCallback(async () => {
    if (!CLOUD_URL) {
      toast.error('Supabase is not configured.');
      return;
    }
    if (!user) {
      toast.error('Sign in to sync.');
      return;
    }
    // Pressing Sync now also retries changes that were set aside after database errors, and asks
    // again straight away whether the database has the shift tables yet.
    updateQueue((ops) => ops.map((op) => (op.parked ? { ...op, parked: false, retryCount: 0 } : op)));
    await checkShiftsReady(true);
    const pending = pendingSyncOpsRef.current.length;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      toast.error(
        pending > 0
          ? `You are offline. ${pending} change${pending === 1 ? '' : 's'} saved on this device, waiting to sync.`
          : 'You are offline.'
      );
      return;
    }

    const toastId = toast.loading(pending > 0 ? `Syncing ${pending} pending changes...` : 'Syncing with cloud...');
    const result = await processPendingSyncQueue();
    toast.dismiss(toastId);
    // Signed out while syncing: nothing more to tell the next screen.
    if (!signedInRef.current) return;

    if (result.failed > 0) {
      const error = pendingSyncOpsRef.current.find((op) => op.lastError)?.lastError;
      toast.error(
        `${result.failed} change${result.failed === 1 ? '' : 's'} could not be uploaded yet. They stay saved on this device and keep retrying.${error ? ` (${error})` : ''}`
      );
      return;
    }

    // Everything is on the server: reload from it without resetting the open cart.
    setRefreshKey((k) => k + 1);
    if (result.synced === 0) toast.success('Everything is up to date.');
  }, [processPendingSyncQueue, user, updateQueue, checkShiftsReady]);

  const removeBatchStock: StoreContextType['removeBatchStock'] = ({ batchId, quantity, kind, reason, note }) => {
    const batch = stockBatchesRef.current.find((b) => b.id === batchId);
    const plan = planBatchRemoval(batch, quantity, !!productsRef.current.find((p) => p.id === batch?.productId)?.allowDecimal);
    if (!plan.ok || !batch) {
      toast.error(plan.error ?? 'That could not be done.');
      return false;
    }
    if (kind === 'writeoff' && reason === 'Other' && !note?.trim()) {
      toast.error('Write what happened to the stock.');
      return false;
    }
    const product = productsRef.current.find((p) => p.id === batch.productId);
    const supplier = suppliersRef.current.find((s) => s.id === batch.supplierId);
    const label = kind === 'writeoff' ? `Write-off (${reason})` : `Returned to ${supplier?.name ?? 'supplier'}`;
    moveStock(batch.productId, plan.moves, note?.trim() ? `${label}: ${note.trim()}` : label);
    logActivity(
      kind === 'writeoff' ? 'stock_written_off' : 'stock_returned',
      'product',
      batch.productId,
      `${product?.name ?? 'Product'}: ${quantity} unit${quantity === 1 ? '' : 's'} ${kind === 'writeoff' ? `written off (${reason})` : `returned to ${supplier?.name ?? 'the supplier'}`}${note?.trim() ? `. ${note.trim()}` : ''}`,
      {
        batchId,
        quantity,
        reason,
        note: note?.trim() || null,
        supplierId: batch.supplierId ?? null,
        costValue: Math.round(quantity * batch.unitCost * 100) / 100,
      }
    );
    toast.success(kind === 'writeoff' ? 'Stock written off' : 'Return recorded');
    return true;
  };

  /** Uploads rows of one table in big chunks instead of one queue entry per row. */
  const enqueueRowChunks = (table: string, rows: unknown[], ignoreDuplicates = false) => {
    for (let i = 0; i < rows.length; i += 200) {
      enqueuePendingSync('db_writes', {
        writes: [{ table, kind: 'upsert', rows: rows.slice(i, i + 200), ignoreDuplicates }],
      });
    }
  };

  const importProducts: StoreContextType['importProducts'] = (rows) => {
    if (rows.length === 0) return 0;
    const taken = new Set(productsRef.current.map((p) => p.sku.trim().toLowerCase()));
    const fresh = rows.filter((r) => !taken.has(r.sku.trim().toLowerCase()));
    if (fresh.length === 0) return 0;

    const products: Product[] = fresh.map((r) => ({
      id: generateId(),
      sku: r.sku,
      name: r.name,
      description: r.description,
      categoryId: r.categoryId,
      unitId: r.unitId,
      costPrice: r.costPrice,
      sellingPrice: r.sellingPrice,
      stockQuantity: 0,
      lowStockThreshold: r.lowStock,
      expiryDate: r.expiryDate,
      barcode: r.barcode,
      barcodeEnabled: !!r.barcode,
    }));
    productsRef.current = [...productsRef.current, ...products];
    setProducts((prev) => [...prev, ...products]);

    if (CLOUD_URL) {
      // Stock is left out: the opening stock goes up as stock movements below.
      enqueueRowChunks(
        'products',
        products.map((p) => ({
          id: p.id,
          sku: p.sku,
          name: p.name,
          description: p.description,
          category_id: p.categoryId,
          unit_id: p.unitId,
          cost_price: p.costPrice,
          selling_price: p.sellingPrice,
          low_stock_threshold: p.lowStockThreshold,
          expiry_date: p.expiryDate || null,
          barcode: p.barcode || null,
          barcode_enabled: p.barcodeEnabled,
        }))
      );
    }

    // Opening stock: an empty batch per product first, then all the units move in together.
    const receivedAt = new Date().toISOString();
    const batches: StockBatch[] = [];
    const entries: Array<{ productId: string; moves: StockMove[]; reason: string }> = [];
    products.forEach((p, i) => {
      const quantity = fresh[i].stock;
      if (quantity <= 0) return;
      const batch: StockBatch = {
        id: openingBatchId(p.id),
        productId: p.id,
        unitCost: p.costPrice,
        quantityReceived: quantity,
        quantityRemaining: 0,
        expiryDate: p.expiryDate,
        receivedAt,
      };
      batches.push(batch);
      entries.push({ productId: p.id, moves: [{ batchId: batch.id, unitCost: batch.unitCost, delta: quantity }], reason: 'Opening stock (import)' });
    });
    if (batches.length > 0) {
      stockBatchesRef.current = [...stockBatchesRef.current, ...batches];
      setStockBatches((prev) => [...prev, ...batches]);
      saveStockBatches(batches);
      const collected: StockMovement[] = [];
      moveStockMany(entries, undefined, collected);
      for (let i = 0; i < collected.length; i += 200) {
        enqueuePendingSync('stock_movements', { movements: collected.slice(i, i + 200) });
      }
    }
    logActivity('products_imported', 'product', undefined, `Imported ${products.length} product${products.length === 1 ? '' : 's'} from a file`, {
      count: products.length,
      withOpeningStock: batches.length,
    });
    return products.length;
  };

  const importCustomers: StoreContextType['importCustomers'] = (rows) => {
    if (rows.length === 0) return 0;
    const now = new Date().toISOString();
    const created: Customer[] = [];
    const ledger: CustomerTransaction[] = [];
    for (const r of rows) {
      let customer: Customer = {
        id: generateId(),
        name: r.name,
        phone: r.phone,
        address: r.address,
        nic: r.nic,
        creditLimit: r.creditLimit,
        createdAt: now,
        totalCredit: 0,
        totalPaid: 0,
        balance: 0,
      };
      if (r.openingBalance) {
        const entry: CustomerTransaction = {
          id: generateId(),
          customerId: customer.id,
          type: 'credit',
          amount: r.openingBalance,
          description: 'Opening balance',
          createdAt: now,
        };
        ledger.push(entry);
        customer = applyCustomerLedger(customer, { added: [entry] });
      }
      created.push(customer);
    }
    customersRef.current = [...customersRef.current, ...created];
    setCustomers((prev) => [...prev, ...created]);
    if (ledger.length > 0) {
      customerTransactionsRef.current = [...customerTransactionsRef.current, ...ledger];
      setCustomerTransactions((prev) => [...prev, ...ledger]);
    }

    if (CLOUD_URL) {
      enqueueRowChunks(
        'customers',
        created.map((c) => ({
          id: c.id,
          name: c.name,
          phone: c.phone,
          address: c.address,
          nic: c.nic ?? null,
          credit_limit: c.creditLimit ?? null,
          created_at: c.createdAt,
        }))
      );
      // The customer's totals follow from these entries in the database.
      enqueueRowChunks('customer_transactions', ledger.map(customerTransactionRow));
    }
    logActivity('customers_imported', 'customer', undefined, `Imported ${created.length} customer${created.length === 1 ? '' : 's'} from a file`, {
      count: created.length,
      openingBalances: ledger.length,
      openingBalanceTotal: Math.round(ledger.reduce((s, t) => s + t.amount, 0) * 100) / 100,
    });
    return created.length;
  };

  const renameSkuOfFailedProduct = (changeId: string, sku: string): boolean => {
    const clean = sku.trim();
    if (!clean) {
      toast.error('Enter a SKU.');
      return false;
    }
    const op = pendingSyncOpsRef.current.find((o) => o.id === changeId && o.type === 'product_add');
    const product = (op?.payload as { newProduct?: Product } | undefined)?.newProduct;
    if (!op || !product) {
      toast.error('That change is no longer waiting.');
      return false;
    }
    if (productsRef.current.some((p) => p.id !== product.id && p.sku.toLowerCase() === clean.toLowerCase())) {
      toast.error('This PC already has a product with that SKU. Choose another.');
      return false;
    }
    productsRef.current = productsRef.current.map((p) => (p.id === product.id ? { ...p, sku: clean } : p));
    setProducts((prev) => prev.map((p) => (p.id === product.id ? { ...p, sku: clean } : p)));
    updateQueue((ops) =>
      ops.map((o) =>
        o.id === changeId
          ? { ...o, payload: { ...(o.payload as object), newProduct: { ...product, sku: clean } }, parked: false, retryCount: 0, lastError: undefined }
          : o
      )
    );
    scheduleSync(0);
    return true;
  };

  const discardFailedChange = (changeId: string): boolean => {
    if (user?.role !== 'admin') {
      toast.error('Only an admin can discard an unsent change.');
      return false;
    }
    const op = pendingSyncOpsRef.current.find((o) => o.id === changeId && o.parked);
    if (!op) {
      toast.error('That change is no longer waiting.');
      return false;
    }
    logActivity('sync_change_discarded', 'sync', changeId, `Gave up uploading: ${describeSyncOp(op.type)} (${op.lastError ?? 'rejected by the database'})`, {
      type: op.type,
      error: op.lastError ?? null,
      since: op.createdAt,
    });
    updateQueue((ops) => ops.filter((o) => o.id !== changeId));
    toast.success('Change discarded. It stays on this PC only; a repair from the cloud will remove it.');
    return true;
  };

  const forceCloudRefresh = useCallback(async () => {
    if (!user) return;
    await processPendingSyncQueue();
    // Keep what is on this PC before it is replaced, so the choice can be undone.
    if (backupsAvailable()) {
      try {
        await runBackup('before-cloud');
      } catch {
        toast.error('Could not save a backup first, so the cloud copy was not applied.');
        return;
      }
    }
    const applied = await refreshFromCloudRef.current({ force: true });
    if (applied) {
      // The replaced data no longer contains what these were about (it is in the backup just made).
      if (pendingSyncOpsRef.current.some((op) => op.parked)) updateQueue((ops) => ops.filter((op) => !op.parked));
      toast.success('This PC now matches the cloud copy.');
    }
    else toast.error('Could not replace this PC\'s data with the cloud copy. Check the connection and that nothing is waiting to upload, then try again.');
  }, [user, processPendingSyncQueue, updateQueue]);

  // `shiftsDb` is read so the counts below follow the database becoming ready for shifts.
  const shiftsWaiting = shiftsDb === 'ready' ? 0 : pendingSyncOps.filter((op) => !op.parked && isShiftOp(op)).length;
  const syncStatus: SyncStatus = {
    online: isOnline,
    syncing: isSyncing,
    pending: pendingSyncOps.filter((op) => !op.parked).length - shiftsWaiting,
    failed: pendingSyncOps.filter((op) => op.parked).length,
    lastError: pendingSyncOps.find((op) => op.lastError)?.lastError,
    lastSyncedAt,
    needsDbUpdate,
    shiftsNeedDbUpdate: shiftsDb === 'missing',
    shiftsWaiting,
    live: isLive,
    failedChanges: pendingSyncOps
      .filter((op) => op.parked)
      .map((op): FailedChange => {
        const clash =
          op.type === 'product_add' && /products_sku_unique|duplicate key.*sku/i.test(op.lastError ?? '')
            ? (op.payload as { newProduct?: Product }).newProduct
            : undefined;
        return {
          id: op.id,
          label: describeSyncOp(op.type),
          error: op.lastError,
          since: op.createdAt,
          renameSku: clash ? { productName: clash.name, sku: clash.sku } : undefined,
        };
      }),
    cloudCopyRefused,
  };

  const storeValue: StoreContextType = {
        products,
        addProduct,
        updateProduct,
        deleteProducts,
        adjustProductStock,
        getProductBySku,
        units,
        addUnit,
        updateUnit,
        deleteUnit,
        getUnitById,
        categories,
        addCategory,
        updateCategory,
        deleteCategory,
        customers,
        customerTransactions,
        customerReminders,
        addCustomer,
        updateCustomer,
        deleteCustomer,
        getCustomerById,
        addCustomerPayment,
        addCustomerCredit,
        updateCustomerTransaction,
        deleteCustomerTransaction,
        getCustomerTransactions,
        addCustomerReminder,
        updateCustomerReminder,
        deleteCustomerReminder,
        getCustomerReminders,
        getDueCustomerReminders,
        markReminderTriggered,
        suppliers,
        supplierPurchases,
        supplierPaymentSchedules,
        addSupplier,
        updateSupplier,
        deleteSupplier,
        getSupplierById,
        addSupplierPurchase,
        updateSupplierPurchase,
        deleteSupplierPurchase,
        receiveSupplierStock,
        receiveSupplierStockBatch,
        getSupplierPurchases,
        addSupplierPaymentSchedule,
        updateSupplierPaymentSchedule,
        deleteSupplierPaymentSchedule,
        getSupplierPaymentSchedules,
        getDueSupplierPaymentSchedules,
        markSupplierSchedulePaid,
        stockBatches,
        updateStockBatch,
        supplierExchanges,
        exchangeExpiringStock,
        undoExpiryExchange,
        orders,
        orderItems,
        orderEditLogs,
        createOrder,
        getExpiredStockIssue,
        updateOrder,
        updateOrderFull,
        cancelOrder,
        createExchange,
        getOrderItems,
        getOrderEditLogs,
        getCustomerOrders,
        settings,
        updateSettings,
        cart,
        addToCart,
        updateCartItem,
        removeFromCart,
        clearCart,
        globalDiscount,
        globalDiscountType,
        setGlobalDiscount,
        cartTaxRate,
        setCartTaxRate,
        heldCarts,
        holdCart,
        recallCart,
        deleteHeldCart,
        calculateSubtotal,
        calculateTax,
        calculateTotal,
        calculateRounding,
        getCartTotals,
        calculateItemDiscount,
        calculateGlobalDiscountAmount,
        cashShifts,
        cashMovements,
        currentShift,
        startShift,
        addCashMovement,
        closeShift,
        getShiftSummary,
        manualSync,
        forceCloudRefresh,
        ensureBillsLoaded,
        renameSkuOfFailedProduct,
        discardFailedChange,
        removeBatchStock,
        importProducts,
        importCustomers,
        syncStatus,
  };

  // Published in narrow pieces too (see storeSlices.ts), each rebuilt only when its own data changes.
  const latestStore = useRef(storeValue);
  latestStore.current = storeValue;
  const actions = useMemo(() => createStableActions(storeValue, latestStore), []); // eslint-disable-line react-hooks/exhaustive-deps

  const cartSlice = useMemo<CartSlice>(
    () => ({
      cart,
      globalDiscount,
      globalDiscountType,
      cartTaxRate,
      heldCarts,
      calculateSubtotal,
      calculateTax,
      calculateTotal,
      calculateRounding,
      getCartTotals,
      calculateItemDiscount,
      calculateGlobalDiscountAmount,
    }),
    [cart, globalDiscount, globalDiscountType, cartTaxRate, heldCarts] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const catalogSlice = useMemo<CatalogSlice>(
    () => ({ products, units, categories, stockBatches, supplierExchanges }),
    [products, units, categories, stockBatches, supplierExchanges]
  );
  const salesSlice = useMemo<SalesSlice>(() => ({ orders, orderItems, orderEditLogs }), [orders, orderItems, orderEditLogs]);
  const ledgersSlice = useMemo<LedgersSlice>(
    () => ({ customers, customerTransactions, customerReminders, suppliers, supplierPurchases, supplierPaymentSchedules }),
    [customers, customerTransactions, customerReminders, suppliers, supplierPurchases, supplierPaymentSchedules]
  );
  const shiftSlice = useMemo<ShiftSlice>(() => ({ cashShifts, cashMovements, currentShift }), [cashShifts, cashMovements, currentShift]);
  const settingsSlice = useMemo<SettingsSlice>(() => ({ settings }), [settings]);
  const syncValue = JSON.stringify(syncStatus);
  const syncSlice = useMemo<SyncSlice>(() => ({ syncStatus }), [syncValue]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <StoreContext.Provider value={storeValue}>
      <ActionsContext.Provider value={actions}>
        <CartContext.Provider value={cartSlice}>
          <CatalogContext.Provider value={catalogSlice}>
            <SalesContext.Provider value={salesSlice}>
              <LedgersContext.Provider value={ledgersSlice}>
                <ShiftContext.Provider value={shiftSlice}>
                  <SettingsContext.Provider value={settingsSlice}>
                    <SyncContext.Provider value={syncSlice}>{children}</SyncContext.Provider>
                  </SettingsContext.Provider>
                </ShiftContext.Provider>
              </LedgersContext.Provider>
            </SalesContext.Provider>
          </CatalogContext.Provider>
        </CartContext.Provider>
      </ActionsContext.Provider>
    </StoreContext.Provider>
  );
}

