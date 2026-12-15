import { Fragment, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Printer, RefreshCw, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { useStore } from '@/contexts/useStore';
import { useAllHistory } from '@/contexts/useHistory';
import { useAuth } from '@/contexts/useAuth';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ExpiryExchangeModal } from '@/components/inventory/ExpiryExchangeModal';
import { parseLocalDate } from '@/lib/dates';
import { undoBlockReason } from '@/lib/expiryExchange';
import { escapeHtml } from '@/lib/orderMath';
import { formatPKR } from '@/lib/format';
import type { SupplierExchange } from '@/types/pos';

const fmt = (value?: string) =>
  value ? parseLocalDate(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '-';

const exchangeValue = (e: SupplierExchange) => e.items.reduce((sum, i) => sum + i.quantity * i.unitCost, 0);

/** Exchange invoices: near-expiry stock swapped for fresh stock. Never part of any ledger. */
export function SupplierExchanges() {
  const { suppliers, supplierExchanges, stockBatches, settings, undoExpiryExchange } = useStore();
  // Whether replacement stock was sold since can involve bills of any age.
  const { orderItems } = useAllHistory();
  const { isAdmin } = useAuth();
  const [supplierFilter, setSupplierFilter] = useState('all');
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [undoing, setUndoing] = useState<SupplierExchange | null>(null);

  const supplierName = useMemo(() => new Map(suppliers.map((s) => [s.id, s.name])), [suppliers]);
  const rows = useMemo(
    () =>
      supplierExchanges
        .filter((e) => supplierFilter === 'all' || e.supplierId === supplierFilter)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [supplierExchanges, supplierFilter]
  );

  // Looked up only for the exchange that is open.
  const batchById = useMemo(() => (open ? new Map(stockBatches.map((b) => [b.id, b])) : null), [open, stockBatches]);

  const askUndo = (exchange: SupplierExchange) => {
    const problem = undoBlockReason(exchange, stockBatches, orderItems);
    if (problem) toast.error(problem);
    else setUndoing(exchange);
  };

  const print = (e: SupplierExchange) => {
    const win = window.open('', '_blank');
    if (!win) return;
    const lines = e.items
      .map(
        (i) => `<tr><td>${escapeHtml(i.productName)}</td><td class="r">${i.quantity}</td>
          <td>${escapeHtml(fmt(i.oldExpiry))}</td><td>${escapeHtml(fmt(i.newExpiry))}</td>
          <td class="r">${escapeHtml(formatPKR(i.unitCost))}</td><td class="r">${escapeHtml(formatPKR(i.quantity * i.unitCost))}</td></tr>`
      )
      .join('');
    win.document.write(`<html><head><title>Exchange ${escapeHtml(e.invoiceNumber)}</title>
      <style>body{font-family:Arial,sans-serif;padding:24px;color:#111}h1,h2{margin:0 0 4px}
      table{width:100%;border-collapse:collapse;margin-top:16px}th,td{border-bottom:1px solid #ccc;padding:6px;text-align:left;font-size:13px}
      .r{text-align:right}.muted{color:#555;font-size:13px}</style></head><body>
      <h1>${escapeHtml(settings.storeName)}</h1><div class="muted">${escapeHtml(settings.address)} ${escapeHtml(settings.phone)}</div>
      <h2 style="margin-top:16px">Expiry Exchange ${escapeHtml(e.invoiceNumber)}</h2>
      <div class="muted">Supplier: ${escapeHtml(supplierName.get(e.supplierId) || 'Unknown')} &middot; Date: ${escapeHtml(fmt(e.exchangeDate))}</div>
      ${e.note ? `<div class="muted">Note: ${escapeHtml(e.note)}</div>` : ''}
      <table><thead><tr><th>Product</th><th class="r">Qty</th><th>Old expiry</th><th>New expiry</th><th class="r">Unit cost</th><th class="r">Value</th></tr></thead>
      <tbody>${lines}</tbody></table>
      <p class="r"><strong>Total value: ${escapeHtml(formatPKR(exchangeValue(e)))}</strong></p>
      <p class="muted">Stock exchange only: this is not a purchase and is not added to the supplier balance.</p>
      </body></html>`);
    win.document.close();
    win.focus();
    win.print();
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3">
        <div>
          <CardTitle>Expiry Exchanges</CardTitle>
          <CardDescription>Near-expiry stock swapped with suppliers for fresh stock. Not part of the ledger.</CardDescription>
        </div>
        <div className="flex gap-2">
          <Select value={supplierFilter} onValueChange={setSupplierFilter}>
            <SelectTrigger className="w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All suppliers</SelectItem>
              {suppliers.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            onClick={() => (suppliers.length === 0 ? toast.error('Please add at least one supplier first') : setCreating(true))}
          >
            <RefreshCw className="h-4 w-4 mr-2" />
            New exchange
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-8" />
              <TableHead>Invoice</TableHead>
              <TableHead>Date</TableHead>
              <TableHead>Supplier</TableHead>
              <TableHead className="text-right">Units</TableHead>
              <TableHead className="text-right">Value</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={7} className="text-center text-muted-foreground py-6">
                  No expiry exchanges yet.
                </TableCell>
              </TableRow>
            )}
            {rows.map((e) => {
              const expanded = open === e.id;
              return (
                <Fragment key={e.id}>
                  <TableRow>
                    <TableCell>
                      <Button size="icon" variant="ghost" onClick={() => setOpen(expanded ? null : e.id)}>
                        {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                      </Button>
                    </TableCell>
                    <TableCell className="font-medium">{e.invoiceNumber}</TableCell>
                    <TableCell>{fmt(e.exchangeDate)}</TableCell>
                    <TableCell>{supplierName.get(e.supplierId) || 'Unknown'}</TableCell>
                    <TableCell className="text-right">{e.items.reduce((s, i) => s + i.quantity, 0)}</TableCell>
                    <TableCell className="text-right">{formatPKR(exchangeValue(e))}</TableCell>
                    <TableCell className="text-right">
                      <Button size="icon" variant="ghost" title="Print" onClick={() => print(e)}>
                        <Printer className="h-4 w-4" />
                      </Button>
                      {isAdmin && (
                        <Button size="icon" variant="ghost" title="Undo" onClick={() => askUndo(e)}>
                          <Undo2 className="h-4 w-4" />
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                  {expanded &&
                    e.items.map((i) => {
                      const fresh = batchById?.get(i.toBatchId);
                      return (
                        <TableRow key={i.toBatchId} className="bg-muted/30 text-sm">
                          <TableCell />
                          <TableCell colSpan={3}>{i.productName}</TableCell>
                          <TableCell className="text-right">{i.quantity}</TableCell>
                          <TableCell colSpan={2}>
                            {fmt(i.oldExpiry)} → {fmt(fresh?.expiryDate ?? i.newExpiry)}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                </Fragment>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>

      <ExpiryExchangeModal open={creating} onOpenChange={setCreating} />
      <AlertDialog open={!!undoing} onOpenChange={(v) => !v && setUndoing(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Undo exchange {undoing?.invoiceNumber}?</AlertDialogTitle>
            <AlertDialogDescription>
              The fresh stock is removed and the old stock goes back on the shelf with its old expiry.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (undoing) undoExpiryExchange(undoing.id);
                setUndoing(null);
              }}
            >
              Undo exchange
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
