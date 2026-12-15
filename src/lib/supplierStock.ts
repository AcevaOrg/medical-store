import type { Category, Order, OrderItem, Product, StockBatch, Supplier } from '@/types/pos';
import { stockBySupplier } from '@/lib/batches';
import { buildSalesProfitReport, NO_SUPPLIER_KEY, supplierLabel, UNTRACKED_KEY } from '@/lib/reports';

/** One product from one supplier, over all time. */
export interface SupplierProductStat {
  key: string;
  productId: string;
  productName: string;
  supplierKey: string;
  supplier: string;
  received: number;
  inStock: number;
  /** Units sold less units returned. */
  sold: number;
  /** Average price paid per unit received; null when nothing was received. */
  avgCost: number | null;
  sales: number;
  profit: number;
  margin: number;
}

const ALL_TIME = { from: '0000-01-01', to: '9999-12-31' };

export function buildSupplierProductStats(args: {
  products: Product[];
  categories: Category[];
  suppliers: Supplier[];
  stockBatches: StockBatch[];
  orders: Order[];
  orderItems: OrderItem[];
}): SupplierProductStat[] {
  const { products, suppliers, stockBatches } = args;
  const productById = new Map(products.map((p) => [p.id, p]));
  const stats = new Map<string, SupplierProductStat & { paid: number }>();

  const statFor = (productId: string, productName: string, supplierKey: string) => {
    const key = `${productId}|${supplierKey}`;
    let stat = stats.get(key);
    if (!stat) {
      stat = {
        key,
        productId,
        productName,
        supplierKey,
        supplier: supplierLabel(supplierKey, suppliers),
        received: 0,
        inStock: 0,
        sold: 0,
        avgCost: null,
        sales: 0,
        profit: 0,
        margin: 0,
        paid: 0,
      };
      stats.set(key, stat);
    }
    return stat;
  };

  const batchById = new Map(stockBatches.map((b) => [b.id, b]));
  const batchesByProduct = new Map<string, StockBatch[]>();
  for (const batch of stockBatches) {
    const product = productById.get(batch.productId);
    if (!product) continue;
    const list = batchesByProduct.get(batch.productId);
    if (list) list.push(batch);
    else batchesByProduct.set(batch.productId, [batch]);
    const stat = statFor(product.id, product.name, batch.supplierId || NO_SUPPLIER_KEY);
    stat.received += batch.quantityReceived;
    stat.paid += batch.quantityReceived * batch.unitCost;
    // Stock that came back in an expiry exchange is not a new delivery: its units move from the
    // supplier of the batch it replaced to the supplier it came back from.
    const replaced = batch.replacesBatchId ? batchById.get(batch.replacesBatchId) : undefined;
    if (replaced && replaced.productId === batch.productId) {
      const from = statFor(product.id, product.name, replaced.supplierId || NO_SUPPLIER_KEY);
      from.received -= batch.quantityReceived;
      from.paid -= batch.quantityReceived * replaced.unitCost;
    }
  }

  for (const product of products) {
    for (const row of stockBySupplier(product.stockQuantity, batchesByProduct.get(product.id) || [])) {
      statFor(product.id, product.name, row.supplierId || NO_SUPPLIER_KEY).inStock += row.quantity;
    }
  }

  const report = buildSalesProfitReport({ ...args, range: ALL_TIME, customerTransactions: [] });
  for (const row of report.byProductSupplier) {
    const stat = statFor(row.productId, row.label, row.supplierKey);
    stat.sold = row.quantity;
    stat.sales = row.sales;
    stat.profit = row.profit;
    stat.margin = row.margin;
  }

  const order = (key: string) => (key === UNTRACKED_KEY ? 2 : key === NO_SUPPLIER_KEY ? 1 : 0);
  return [...stats.values()]
    .map(({ paid, ...stat }) => ({ ...stat, avgCost: stat.received > 0 ? Math.round((paid / stat.received) * 100) / 100 : null }))
    .sort(
      (a, b) =>
        a.productName.localeCompare(b.productName) ||
        order(a.supplierKey) - order(b.supplierKey) ||
        a.supplier.localeCompare(b.supplier)
    );
}
