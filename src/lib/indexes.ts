import type { Customer, Order, OrderEditLog, OrderItem, Product, StockBatch, Supplier, SupplierPurchase, CustomerTransaction } from '@/types/pos';

/**
 * Lookups by id instead of scanning a whole list each time. An index is built the first time a list
 * is asked about and kept until that list changes (the app replaces a list when it changes), so a
 * screen that looks up many rows pays for one pass, not one pass per row.
 */
function groupedBy<T>(key: (row: T) => string | undefined) {
  const cache = new WeakMap<T[], Map<string, T[]>>();
  return (rows: T[]): Map<string, T[]> => {
    let map = cache.get(rows);
    if (!map) {
      map = new Map();
      for (const row of rows) {
        const k = key(row);
        if (k === undefined) continue;
        const list = map.get(k);
        if (list) list.push(row);
        else map.set(k, [row]);
      }
      cache.set(rows, map);
    }
    return map;
  };
}

function keyedBy<T>(key: (row: T) => string) {
  const cache = new WeakMap<T[], Map<string, T>>();
  return (rows: T[]): Map<string, T> => {
    let map = cache.get(rows);
    if (!map) {
      map = new Map();
      for (const row of rows) map.set(key(row), row);
      cache.set(rows, map);
    }
    return map;
  };
}

const EMPTY: never[] = [];

const itemsByOrder = groupedBy<OrderItem>((i) => i.orderId);
const logsByOrder = groupedBy<OrderEditLog>((l) => l.orderId);
const ordersByCustomer = groupedBy<Order>((o) => o.customerId || undefined);
const txByCustomer = groupedBy<CustomerTransaction>((t) => t.customerId);
const purchasesBySupplier = groupedBy<SupplierPurchase>((p) => p.supplierId);
const batchesByProduct = groupedBy<StockBatch>((b) => b.productId);
const productsById = keyedBy<Product>((p) => p.id);
const customersById = keyedBy<Customer>((c) => c.id);
const suppliersById = keyedBy<Supplier>((s) => s.id);

export const itemsOfOrder = (items: OrderItem[], orderId: string): OrderItem[] => itemsByOrder(items).get(orderId) ?? EMPTY;
export const logsOfOrder = (logs: OrderEditLog[], orderId: string): OrderEditLog[] => logsByOrder(logs).get(orderId) ?? EMPTY;
export const ordersOfCustomer = (orders: Order[], customerId: string): Order[] => ordersByCustomer(orders).get(customerId) ?? EMPTY;
export const transactionsOfCustomer = (txs: CustomerTransaction[], customerId: string): CustomerTransaction[] =>
  txByCustomer(txs).get(customerId) ?? EMPTY;
export const purchasesOfSupplier = (purchases: SupplierPurchase[], supplierId: string): SupplierPurchase[] =>
  purchasesBySupplier(purchases).get(supplierId) ?? EMPTY;
export const batchesOfProduct = (batches: StockBatch[], productId: string): StockBatch[] =>
  batchesByProduct(batches).get(productId) ?? EMPTY;
export const productById = (products: Product[], id: string): Product | undefined => productsById(products).get(id);
export const customerById = (customers: Customer[], id: string): Customer | undefined => customersById(customers).get(id);
export const supplierById = (suppliers: Supplier[], id: string): Supplier | undefined => suppliersById(suppliers).get(id);
