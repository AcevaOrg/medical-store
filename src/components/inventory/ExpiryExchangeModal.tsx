import { useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useStore } from '@/contexts/useStore';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { addMonths, parseLocalDate, todayLocal } from '@/lib/dates';
import { NEAR_EXPIRY_MONTHS, nearExpiryBatches, type ExchangeLine } from '@/lib/expiryExchange';
import { NO_SUPPLIER_KEY, supplierLabel } from '@/lib/reports';
import { formatPKR } from '@/pages/Analytics';

const MAX_ROWS = 200;
const WINDOWS = ['3', '4', '5', String(NEAR_EXPIRY_MONTHS), '9', '12', 'all'];

interface Split {
  quantity: string;
  newExpiry: string;
}

const fmt = (value?: string) =>
  value ? parseLocalDate(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : 'No date';

/** Sends near-expiry stock back to a supplier: the same units come back with a fresh expiry. */
export function ExpiryExchangeModal({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { products, suppliers, stockBatches, exchangeExpiringStock } = useStore();
  const [supplierId, setSupplierId] = useState('');
  const [months, setMonths] = useState(String(NEAR_EXPIRY_MONTHS));
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<Record<string, Split[]>>({});
  const [bulkExpiry, setBulkExpiry] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [exchangeDate, setExchangeDate] = useState(todayLocal());
  const [note, setNote] = useState('');

  const today = todayLocal();
  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  // Worked out only while the window is open.
  const candidates = useMemo(() => {
    if (!open || !supplierId) return [];
    const q = search.trim().toLowerCase();
    return nearExpiryBatches(stockBatches, supplierId, months === 'all' ? null : Number(months), todayLocal()).filter((b) => {
      if (!q) return true;
      const p = productById.get(b.productId);
      return !!p && `${p.name} ${p.sku} ${p.barcode ?? ''}`.toLowerCase().includes(q);
    });
  }, [open, supplierId, months, search, stockBatches, productById]);
  const shown = candidates.slice(0, MAX_ROWS);

  const reset = () => {
    setPicked({});
    setBulkExpiry('');
    setInvoiceNumber('');
    setNote('');
    setExchangeDate(todayLocal());
  };

  const toggle = (batchId: string, remaining: number, on: boolean) =>
    setPicked((prev) => {
      const next = { ...prev };
      if (on) next[batchId] = [{ quantity: String(remaining), newExpiry: bulkExpiry }];
      else delete next[batchId];
      return next;
    });

  const setSplit = (batchId: string, index: number, patch: Partial<Split>) =>
    setPicked((prev) => ({ ...prev, [batchId]: prev[batchId].map((s, i) => (i === index ? { ...s, ...patch } : s)) }));

  const addSplit = (batchId: string) =>
    setPicked((prev) => ({ ...prev, [batchId]: [...prev[batchId], { quantity: '', newExpiry: bulkExpiry }] }));

  const removeSplit = (batchId: string, index: number) =>
    setPicked((prev) => {
      const rest = prev[batchId].filter((_, i) => i !== index);
      const next = { ...prev };
      if (rest.length === 0) delete next[batchId];
      else next[batchId] = rest;
      return next;
    });

  const applyBulk = (value: string) => {
    setBulkExpiry(value);
    setPicked((prev) =>
      Object.fromEntries(Object.entries(prev).map(([id, splits]) => [id, splits.map((s) => ({ ...s, newExpiry: value }))]))
    );
  };

  const pickedBatches = stockBatches.filter((b) => picked[b.id]);
  const totalValue = pickedBatches.reduce(
    (sum, b) => sum + b.unitCost * picked[b.id].reduce((q, s) => q + (Number(s.quantity) || 0), 0),
    0
  );

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const lines: ExchangeLine[] = Object.entries(picked).flatMap(([batchId, splits]) =>
      splits.map((s) => ({ batchId, quantity: Number(s.quantity), newExpiry: s.newExpiry }))
    );
    if (exchangeExpiringStock({ supplierId, lines, invoiceNumber, exchangeDate, note })) {
      reset();
      onOpenChange(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Expiry Exchange</DialogTitle>
          <DialogDescription>
            Stock near expiry goes back to the supplier and comes back with a fresh expiry. Quantity and cost stay the same,
            and the supplier balance is not changed.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-4">
            <div className="space-y-1">
              <Label>Supplier</Label>
              <Select
                value={supplierId}
                onValueChange={(v) => {
                  setSupplierId(v);
                  setPicked({});
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select supplier" />
                </SelectTrigger>
                <SelectContent>
                  {suppliers.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Expiring within</Label>
              <Select value={months} onValueChange={setMonths}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {WINDOWS.map((w) => (
                    <SelectItem key={w} value={w}>
                      {w === 'all' ? 'All stock' : `${w} months`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Search</Label>
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, SKU or barcode" />
            </div>
            <div className="space-y-1">
              <Label>New expiry for all selected</Label>
              <Input type="date" min={addMonths(today, 0)} value={bulkExpiry} onChange={(e) => applyBulk(e.target.value)} />
            </div>
          </div>

          <div className="border rounded-md">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10" />
                  <TableHead>Product</TableHead>
                  <TableHead>Supplier</TableHead>
                  <TableHead>Old expiry</TableHead>
                  <TableHead className="text-right">In stock</TableHead>
                  <TableHead>Send back / new expiry</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {!supplierId ? (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center text-muted-foreground py-6">
                      Select a supplier to see its near-expiry stock.
                    </TableCell>
                  </TableRow>
                ) : shown.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center text-muted-foreground py-6">
                      No stock found for this supplier in this window.
                    </TableCell>
                  </TableRow>
                ) : (
                  shown.map((b) => {
                    const splits = picked[b.id];
                    const expired = !!b.expiryDate && b.expiryDate < today;
                    return (
                      <TableRow key={b.id} className="align-top">
                        <TableCell>
                          <Checkbox checked={!!splits} onCheckedChange={(v) => toggle(b.id, b.quantityRemaining, v === true)} />
                        </TableCell>
                        <TableCell>
                          <div className="font-medium">{productById.get(b.productId)?.name ?? 'Unknown'}</div>
                          <div className="text-xs text-muted-foreground">
                            {b.invoiceNumber ? `Inv ${b.invoiceNumber} \u00b7 ` : ''}Cost {formatPKR(b.unitCost)}
                          </div>
                        </TableCell>
                        <TableCell>{supplierLabel(b.supplierId || NO_SUPPLIER_KEY, suppliers)}</TableCell>
                        <TableCell>
                          <Badge variant={expired ? 'destructive' : 'secondary'} className="whitespace-nowrap">
                            {fmt(b.expiryDate)}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right">{b.quantityRemaining}</TableCell>
                        <TableCell>
                          {splits ? (
                            <div className="space-y-1">
                              {splits.map((s, i) => (
                                <div key={i} className="flex items-center gap-1">
                                  <Input
                                    type="number"
                                    min={1}
                                    max={b.quantityRemaining}
                                    step={1}
                                    className="w-20"
                                    value={s.quantity}
                                    onChange={(e) => setSplit(b.id, i, { quantity: e.target.value })}
                                  />
                                  <Input
                                    type="date"
                                    className="w-40"
                                    value={s.newExpiry}
                                    onChange={(e) => setSplit(b.id, i, { newExpiry: e.target.value })}
                                  />
                                  <Button type="button" size="icon" variant="ghost" onClick={() => removeSplit(b.id, i)}>
                                    <Trash2 className="h-4 w-4" />
                                  </Button>
                                </div>
                              ))}
                              <Button type="button" size="sm" variant="ghost" onClick={() => addSplit(b.id)}>
                                <Plus className="h-3 w-3 mr-1" /> Split expiry
                              </Button>
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground">Not selected</span>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </div>
          {candidates.length > MAX_ROWS && (
            <p className="text-xs text-muted-foreground">
              Showing the first {MAX_ROWS} of {candidates.length}. Narrow the search to see the rest.
            </p>
          )}

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Label>Exchange invoice no. (optional)</Label>
              <Input value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} placeholder="Automatic if empty" />
            </div>
            <div className="space-y-1">
              <Label>Date</Label>
              <Input type="date" value={exchangeDate} onChange={(e) => setExchangeDate(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>Note</Label>
              <Input value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
          </div>

          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">
              {pickedBatches.length} batch{pickedBatches.length === 1 ? '' : 'es'} selected, value {formatPKR(totalValue)}.
              Not added to the supplier balance.
            </p>
            <Button type="submit" disabled={pickedBatches.length === 0}>
              Save Exchange
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
