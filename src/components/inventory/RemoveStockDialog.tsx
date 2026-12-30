import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useStoreActions } from '@/contexts/storeSlices';
import { WRITE_OFF_REASONS, type RemovalKind } from '@/lib/batches';
import { formatPKR } from '@/lib/format';
import type { StockBatch } from '@/types/pos';

/**
 * Takes units out of one batch: written off (expired, damaged, lost) or returned to the supplier it
 * came from. Everything is recorded as a stock movement and in the activity log.
 */
export function RemoveStockDialog({
  batch,
  productName,
  supplierName,
  onClose,
}: {
  batch: StockBatch | null;
  productName: string;
  supplierName: string;
  onClose: () => void;
}) {
  const { removeBatchStock } = useStoreActions();
  const [kind, setKind] = useState<RemovalKind>('writeoff');
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState<string>(WRITE_OFF_REASONS[0]);
  const [note, setNote] = useState('');

  useEffect(() => {
    if (batch) {
      setKind('writeoff');
      setQuantity(String(batch.quantityRemaining));
      setReason(WRITE_OFF_REASONS[0]);
      setNote('');
    }
  }, [batch]);

  const units = Number(quantity);
  const cost = batch && Number.isFinite(units) ? units * batch.unitCost : 0;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!batch) return;
    const done = removeBatchStock({ batchId: batch.id, quantity: units, kind, reason: kind === 'writeoff' ? reason : 'Returned', note });
    if (done) onClose();
  };

  return (
    <Dialog open={!!batch} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Remove stock</DialogTitle>
          <DialogDescription>
            {productName} - {batch?.quantityRemaining} left in this batch ({supplierName}).
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <div className="space-y-1">
            <Label>What happened</Label>
            <Select value={kind} onValueChange={(v) => setKind(v as RemovalKind)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="writeoff">Write off (lost, damaged, expired)</SelectItem>
                <SelectItem value="supplier_return">Return to the supplier</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {kind === 'writeoff' && (
            <div className="space-y-1">
              <Label>Reason</Label>
              <Select value={reason} onValueChange={setReason}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {WRITE_OFF_REASONS.map((r) => (
                    <SelectItem key={r} value={r}>
                      {r}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor="remove-qty">Units</Label>
            <Input id="remove-qty" type="number" min="0" step="any" value={quantity} onChange={(e) => setQuantity(e.target.value)} autoFocus />
            {cost > 0 && <p className="text-xs text-muted-foreground">Worth {formatPKR(cost)} at cost.</p>}
          </div>
          <div className="space-y-1">
            <Label htmlFor="remove-note">Note {kind === 'writeoff' && reason === 'Other' ? '(required)' : '(optional)'}</Label>
            <Input id="remove-note" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          {kind === 'supplier_return' && (
            <p className="text-xs text-muted-foreground">
              This takes the units out of stock. If the supplier gives you credit for them, record it in the supplier's ledger.
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant={kind === 'writeoff' ? 'destructive' : 'default'}>
              {kind === 'writeoff' ? 'Write off' : 'Record return'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
