import { useMemo, useState } from 'react';
import { RemoveStockDialog } from '@/components/inventory/RemoveStockDialog';
import { Pencil } from 'lucide-react';
import { useStore } from '@/contexts/useStore';
import { useProductSales } from '@/contexts/useHistory';
import { useAuth } from '@/contexts/useAuth';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { sortForUse } from '@/lib/batches';
import { parseLocalDate, todayLocal } from '@/lib/dates';
import { daysBetween, NO_SUPPLIER_KEY, supplierLabel } from '@/lib/reports';
import { buildSupplierProductStats } from '@/lib/supplierStock';
import { formatPKR } from '@/lib/format';
import type { StockBatch } from '@/types/pos';
import { toast } from 'sonner';

const fmtDate = (value?: string) =>
  value
    ? (value.length === 10 ? parseLocalDate(value) : new Date(value)).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : '-';

function ExpiryCell({ date }: { date?: string }) {
  if (!date) return <span className="text-muted-foreground">-</span>;
  const days = daysBetween(todayLocal(), date);
  return (
    <Badge variant={days < 0 ? 'destructive' : days < 30 ? 'secondary' : 'outline'} className="whitespace-nowrap">
      {fmtDate(date)}
      {days < 0 ? ' (expired)' : ''}
    </Badge>
  );
}

export function ProductBatchesDialog({ productId, onClose }: { productId: string | null; onClose: () => void }) {
  const { products, categories, suppliers, stockBatches, updateStockBatch } = useStore();
  // This product's sales from any date (older ones are read from this PC's saved history).
  const { orders, orderItems } = useProductSales(productId);
  const { isAdmin } = useAuth();
  const [editing, setEditing] = useState<StockBatch | null>(null);
  const [removing, setRemoving] = useState<StockBatch | null>(null);
  const [form, setForm] = useState({ unitCost: '', expiryDate: '', supplierId: NO_SUPPLIER_KEY });

  const product = products.find((p) => p.id === productId);

  const stats = useMemo(() => {
    if (!productId) return [];
    return buildSupplierProductStats({
      products: products.filter((p) => p.id === productId),
      categories,
      suppliers,
      stockBatches,
      orders,
      orderItems,
    });
  }, [productId, products, categories, suppliers, stockBatches, orders, orderItems]);

  const batches = sortForUse(stockBatches.filter((b) => b.productId === productId));

  const startEdit = (batch: StockBatch) => {
    setEditing(batch);
    setForm({
      unitCost: String(batch.unitCost),
      expiryDate: batch.expiryDate || '',
      supplierId: batch.supplierId || NO_SUPPLIER_KEY,
    });
  };

  const saveEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const unitCost = Number(form.unitCost);
    if (form.unitCost.trim() === '' || !Number.isFinite(unitCost) || unitCost < 0) {
      toast.error('Cost must be 0 or more');
      return;
    }
    const saved = updateStockBatch(editing.id, {
      unitCost,
      expiryDate: form.expiryDate || undefined,
      supplierId: form.supplierId === NO_SUPPLIER_KEY ? undefined : form.supplierId,
    });
    if (!saved) return;
    toast.success('Batch updated');
    setEditing(null);
  };

  const close = () => {
    setEditing(null);
    onClose();
  };

  return (
    <Dialog open={!!product} onOpenChange={(open) => !open && close()}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{product?.name}</DialogTitle>
          <DialogDescription>
            {product?.stockQuantity} in stock. Sales use the earliest expiry first; expired batches are used last.
          </DialogDescription>
        </DialogHeader>

        <section className="space-y-2">
          <h3 className="text-sm font-semibold">By supplier</h3>
          <div className="border rounded-md overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Supplier</TableHead>
                  <TableHead className="text-right">Received</TableHead>
                  <TableHead className="text-right">In stock</TableHead>
                  <TableHead className="text-right">Sold</TableHead>
                  <TableHead className="text-right">Avg cost</TableHead>
                  {isAdmin && (
                    <>
                      <TableHead className="text-right">Sales</TableHead>
                      <TableHead className="text-right">Profit</TableHead>
                      <TableHead className="text-right">Margin</TableHead>
                    </>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {stats.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={isAdmin ? 8 : 5} className="text-center py-4 text-muted-foreground">
                      No stock received yet
                    </TableCell>
                  </TableRow>
                ) : (
                  stats.map((s) => (
                    <TableRow key={s.key}>
                      <TableCell className="font-medium">{s.supplier}</TableCell>
                      <TableCell className="text-right">{s.received}</TableCell>
                      <TableCell className="text-right">{s.inStock}</TableCell>
                      <TableCell className="text-right">{s.sold}</TableCell>
                      <TableCell className="text-right">{s.avgCost === null ? '-' : formatPKR(s.avgCost)}</TableCell>
                      {isAdmin && (
                        <>
                          <TableCell className="text-right">{formatPKR(s.sales)}</TableCell>
                          <TableCell className="text-right">{formatPKR(s.profit)}</TableCell>
                          <TableCell className="text-right">{s.margin}%</TableCell>
                        </>
                      )}
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </section>

        <section className="space-y-2">
          <h3 className="text-sm font-semibold">Batches</h3>
          <div className="border rounded-md overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Supplier</TableHead>
                  <TableHead>Invoice</TableHead>
                  <TableHead>Received on</TableHead>
                  <TableHead>Expiry</TableHead>
                  <TableHead className="text-right">Cost</TableHead>
                  <TableHead className="text-right">Received</TableHead>
                  <TableHead className="text-right">Remaining</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {batches.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} className="text-center py-4 text-muted-foreground">
                      No batches
                    </TableCell>
                  </TableRow>
                ) : (
                  batches.map((b) => (
                    <TableRow key={b.id} className={b.quantityRemaining <= 0 ? 'text-muted-foreground' : undefined}>
                      <TableCell>{supplierLabel(b.supplierId || NO_SUPPLIER_KEY, suppliers)}</TableCell>
                      <TableCell>
                        {b.invoiceNumber || '-'}
                        {b.replacesBatchId && (
                          <Badge
                            variant="outline"
                            className="ml-1"
                            title={(() => {
                              const old = stockBatches.find((x) => x.id === b.replacesBatchId);
                              return old ? `Replaces stock received ${fmtDate(old.receivedAt)} (exp ${fmtDate(old.expiryDate)})` : 'Expiry exchange';
                            })()}
                          >
                            Exchange
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{fmtDate(b.receivedAt)}</TableCell>
                      <TableCell><ExpiryCell date={b.expiryDate} /></TableCell>
                      <TableCell className="text-right">{formatPKR(b.unitCost)}</TableCell>
                      <TableCell className="text-right">{b.quantityReceived}</TableCell>
                      <TableCell className="text-right">{b.quantityRemaining}</TableCell>
                      <TableCell className="text-right whitespace-nowrap">
                        {b.quantityRemaining > 0 && (
                          <Button size="sm" variant="ghost" className="h-8" title="Write off or return to the supplier" onClick={() => setRemoving(b)}>
                            Remove
                          </Button>
                        )}
                        {isAdmin && (
                          <Button size="icon" variant="ghost" className="h-8 w-8" title="Correct this batch" onClick={() => startEdit(b)}>
                            <Pencil className="h-4 w-4" />
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </section>

        <RemoveStockDialog
          batch={removing}
          productName={product?.name ?? ''}
          supplierName={removing ? supplierLabel(removing.supplierId || NO_SUPPLIER_KEY, suppliers) : ''}
          onClose={() => setRemoving(null)}
        />

        {editing && (
          <form onSubmit={saveEdit} className="rounded-md border p-3 space-y-3">
            <p className="text-sm font-semibold">
              Correct batch received on {fmtDate(editing.receivedAt)}
              <span className="block text-xs font-normal text-muted-foreground">
                The supplier ledger is not changed. Quantities change only through sales and stock entries.
              </span>
            </p>
            <div className="grid sm:grid-cols-3 gap-3">
              <div className="space-y-1">
                <Label>Supplier</Label>
                <Select value={form.supplierId} onValueChange={(supplierId) => setForm({ ...form, supplierId })}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_SUPPLIER_KEY}>No supplier</SelectItem>
                    {suppliers.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>Cost per unit</Label>
                <Input type="number" min="0" step="any" value={form.unitCost} onChange={(e) => setForm({ ...form, unitCost: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label>Expiry date</Label>
                <Input type="date" value={form.expiryDate} onChange={(e) => setForm({ ...form, expiryDate: e.target.value })} />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
              <Button type="submit">Save batch</Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
