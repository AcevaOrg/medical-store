import Dexie, { Table } from 'dexie';
import {
  Product,
  Category,
  Unit,
  Order,
  OrderItem,
  OrderEditLog,
  StoreSettings,
  Customer,
  CustomerTransaction,
  CustomerReminder,
  Supplier,
  SupplierExchange,
  SupplierPurchase,
  SupplierPaymentSchedule,
  HeldCart,
  CashShift,
  CashMovement,
  StockBatch,
  ActivityEntry,
} from '@/types/pos';

export class POSDatabase extends Dexie {
  products!: Table<Product, string>;
  categories!: Table<Category, string>;
  units!: Table<Unit, string>;
  orders!: Table<Order, string>;
  orderItems!: Table<OrderItem, string>;
  orderEditLogs!: Table<OrderEditLog, string>;
  customers!: Table<Customer, string>;
  customerTransactions!: Table<CustomerTransaction, string>;
  customerReminders!: Table<CustomerReminder, string>;
  suppliers!: Table<Supplier, string>;
  supplierPurchases!: Table<SupplierPurchase, string>;
  supplierPaymentSchedules!: Table<SupplierPaymentSchedule, string>;
  settings!: Table<StoreSettings, string>;
  heldCarts!: Table<HeldCart, string>;
  cashShifts!: Table<CashShift, string>;
  cashMovements!: Table<CashMovement, string>;
  stockBatches!: Table<StockBatch, string>;
  supplierExchanges!: Table<SupplierExchange, string>;
  activityLog!: Table<ActivityEntry, string>;
  /** Small key/value notes about syncing, e.g. when the cloud was last read. */
  syncMeta!: Table<{ key: string; value: string }, string>;

  syncQueue!: Table<{
    id: string;
    type: string;
    payload: unknown;
    createdAt: string;
    retryCount: number;
    lastError?: string;
    parked?: boolean;
    seq?: number;
  }, string>;

  constructor() {
    // 'strict': a write is on disk before it counts as done, so a power cut right after a sale
    // can't lose it. (Writes happen in the background, never while the cashier waits.)
    super('MedicalStorePOS', { chromeTransactionDurability: 'strict' });

    this.version(2).stores({
      products: 'id, sku, categoryId, unitId',
      categories: 'id',
      units: 'id',
      orders: 'id, createdAt, customerId, status',
      orderItems: 'id, orderId, productId',
      orderEditLogs: 'id, orderId',
      customers: 'id',
      customerTransactions: 'id, customerId, orderId',
      customerReminders: 'id, customerId',
      suppliers: 'id',
      supplierPurchases: 'id, supplierId',
      supplierPaymentSchedules: 'id, supplierId',
      settings: 'storeName',
      heldCarts: 'id',
      syncQueue: 'id, createdAt'
    });

    // Check-in / check-out (day close). Adding tables keeps everything already stored.
    this.version(3).stores({
      cashShifts: 'id, userId, openedAt',
      cashMovements: 'id, shiftId',
    });

    // Supplier batches.
    this.version(4).stores({
      stockBatches: 'id, productId, supplierId',
    });

    // Expiry exchanges with suppliers.
    this.version(5).stores({
      supplierExchanges: 'id, supplierId',
    });

    // Activity log: who cancelled, edited or deleted what.
    this.version(6).stores({
      activityLog: 'id, at, userId, action',
    });

    // Old bills live only here (memory holds the recent ones): look them up by date, customer and
    // the bill they were exchanged against. syncMeta remembers when the cloud was last read.
    this.version(7).stores({
      orders: 'id, createdAt, customerId, status, originalOrderId',
      orderEditLogs: 'id, orderId, editedAt',
      syncMeta: 'key',
    });
  }
}

export const db = new POSDatabase();

export async function saveArrayToDexie(tableName: keyof POSDatabase, data: unknown[]) {
  try {
    const table = db[tableName] as Table<unknown, unknown>;
    if (!table) return;
    await db.transaction('rw', table, async () => {
      await table.clear();
      await table.bulkPut(data);
    });
  } catch (err) {
    console.error(`Failed to save array to Dexie table ${String(tableName)}:`, err);
  }
}

export async function loadArrayFromDexie(tableName: keyof POSDatabase): Promise<unknown[]> {
  try {
    const table = db[tableName] as Table<unknown, unknown>;
    if (!table) return [];
    return await table.toArray();
  } catch (err) {
    console.error(`Failed to load array from Dexie table ${String(tableName)}:`, err);
    return [];
  }
}

export async function saveSettingsToDexie(settings: StoreSettings) {
  try {
    await db.settings.clear();
    await db.settings.put(settings);
  } catch (err) {
    console.error('Failed to save settings to Dexie:', err);
  }
}

export async function loadSettingsFromDexie(): Promise<StoreSettings | null> {
  try {
    const all = await db.settings.toArray();
    return all.length > 0 ? all[0] : null;
  } catch (err) {
    console.error('Failed to load settings from Dexie:', err);
    return null;
  }
}
