import { useMemo, useState } from 'react';
import { LogOut } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/contexts/useAuth';
import { useStore } from '@/contexts/useStore';
import { useSales } from '@/contexts/storeSlices';
import { getTill } from '@/lib/till';
import { formatDistanceToNow } from 'date-fns';
import { DENOMINATIONS, denominationTotal } from '@/lib/shifts';
import { formatPKR } from '@/lib/format';
import type { CashShift } from '@/types/pos';
import { DifferenceBadge, ShiftShareButtons, ShiftSummaryView } from './ShiftSummaryView';

interface CloseShiftDialogProps {
  /** The shift to close. Kept on screen after closing even when the parent clears it. */
  shift: CashShift | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Check-out: the cashier counts the drawer note by note, then sees what it should have held and
 * the difference. Cashiers count blind (the expected amount shows only after submitting); admins
 * see it all along.
 */
export function CloseShiftDialog({ shift, open, onOpenChange }: CloseShiftDialogProps) {
  const { isAdmin, user } = useAuth();
  const { closeShift, getShiftSummary } = useStore();
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [coins, setCoins] = useState('');
  const [note, setNote] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [closed, setClosed] = useState<CashShift | null>(null);

  const numbers: Record<string, number> = {};
  for (const d of DENOMINATIONS) {
    const n = Number(counts[d] || 0);
    if (n > 0) numbers[String(d)] = n;
  }
  const coinsAmount = Number(coins || 0);
  if (coinsAmount > 0) numbers.coins = coinsAmount;
  const total = denominationTotal(numbers);
  const badInput =
    Object.values(counts).some((v) => v !== '' && !(Number.isInteger(Number(v)) && Number(v) >= 0)) ||
    (coins !== '' && !(coinsAmount >= 0));

  const reset = () => {
    setCounts({});
    setCoins('');
    setNote('');
    setConfirming(false);
    setClosed(null);
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) reset();
    onOpenChange(next);
  };

  const handleConfirm = () => {
    if (!shift) return;
    const result = closeShift(shift.id, { countedCash: total, denominations: numbers, note });
    if (result) setClosed(result);
    setConfirming(false);
  };

  const shown = closed ?? shift;
  // The drawer figure is worked out from every bill and payment of the shift, so only while the
  // admin has the dialog open (not on every till redraw), and once per render.
  const liveSummary = useMemo(
    () => (open && isAdmin && shown && !closed ? getShiftSummary(shown) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- getShiftSummary changes every render
    [open, isAdmin, shown, closed]
  );
  const someoneElse = shown && user && shown.userId !== user.id;

  // Closing a shift opened on another till: bills that till has not uploaded yet are not here, so
  // they would be missing from the count. Say when its last bill reached this PC.
  const { orders } = useSales();
  const otherTill = !!shown && !closed && !!shown.tillId && shown.tillId !== getTill().id;
  const lastFromThatTill = useMemo(() => {
    if (!open || !otherTill || !shown) return null;
    let latest: string | null = null;
    for (const o of orders) {
      if (o.tillId === shown.tillId && o.cashierId === shown.userId && o.createdAt >= shown.openedAt) {
        if (!latest || o.createdAt > latest) latest = o.createdAt;
      }
    }
    return latest;
  }, [open, otherTill, shown, orders]);

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <LogOut className="w-5 h-5 text-primary" />
            {closed ? 'Shift Closed' : 'Check Out - Close Shift'}
          </DialogTitle>
          <DialogDescription>
            {closed
              ? 'Here is how the cash drawer added up.'
              : someoneElse
                ? `Closing ${shown?.userName}'s shift. Count the cash in their drawer.`
                : 'Count the cash in the drawer, note by note.'}
          </DialogDescription>
        </DialogHeader>

        {otherTill && shown && (
          <div className="rounded-md border border-warning/50 bg-warning/10 p-3 text-sm">
            This shift was opened on <strong>{shown.tillName || 'another till'}</strong>.{' '}
            {lastFromThatTill
              ? `The last bill from it that reached this PC was ${formatDistanceToNow(new Date(lastFromThatTill), { addSuffix: true })}.`
              : 'No bill from it has reached this PC yet.'}{' '}
            Make sure that till is online and has synced first, or its latest bills will not be counted.
          </div>
        )}

        {!shown ? null : closed ? (
          <div className="space-y-4">
            <ShiftSummaryView shift={closed} summary={closed.summary ?? getShiftSummary(closed)} />
            <ShiftShareButtons shift={closed} summary={closed.summary ?? getShiftSummary(closed)} />
            <Button className="w-full" onClick={() => handleOpenChange(false)}>
              Done
            </Button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="rounded-md border">
              <div className="grid grid-cols-[1fr_6rem_7rem] gap-2 px-3 py-2 text-xs text-muted-foreground border-b">
                <span>Note</span>
                <span className="text-center">How many</span>
                <span className="text-right">Amount</span>
              </div>
              {DENOMINATIONS.map((d) => (
                <div key={d} className="grid grid-cols-[1fr_6rem_7rem] items-center gap-2 px-3 py-1">
                  <Label htmlFor={`note-${d}`} className="font-medium">
                    Rs {d.toLocaleString('en-PK')}
                  </Label>
                  <Input
                    id={`note-${d}`}
                    type="number"
                    inputMode="numeric"
                    min="0"
                    step="1"
                    value={counts[d] ?? ''}
                    onChange={(e) => setCounts((prev) => ({ ...prev, [d]: e.target.value }))}
                    placeholder="0"
                    className="h-8 text-center"
                    disabled={confirming}
                  />
                  <span className="text-right text-sm">{formatPKR(d * (Number(counts[d]) || 0))}</span>
                </div>
              ))}
              <div className="grid grid-cols-[1fr_6rem_7rem] items-center gap-2 px-3 py-1 border-t">
                <Label htmlFor="note-coins" className="font-medium">
                  Coins / other
                </Label>
                <Input
                  id="note-coins"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  value={coins}
                  onChange={(e) => setCoins(e.target.value)}
                  placeholder="Rs"
                  className="h-8 text-center"
                  disabled={confirming}
                />
                <span className="text-right text-sm">{formatPKR(coinsAmount || 0)}</span>
              </div>
              <div className="flex justify-between px-3 py-2 border-t bg-muted/50 text-base font-bold">
                <span>Total counted</span>
                <span>{formatPKR(total)}</span>
              </div>
            </div>

            {isAdmin && (
              <div className="rounded-md bg-muted/40 p-3 text-sm space-y-1">
                <p className="text-xs text-muted-foreground">Admin view (the cashier does not see this before counting)</p>
                <div className="flex items-center justify-between">
                  <span>Should be in drawer: {formatPKR(liveSummary?.expectedCash ?? 0)}</span>
                  <DifferenceBadge difference={total - (liveSummary?.expectedCash ?? 0)} />
                </div>
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="closing-note">Note (optional)</Label>
              <Textarea
                id="closing-note"
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="e.g. Rs 500 kept aside for tomorrow's change"
                disabled={confirming}
              />
            </div>

            {badInput && <p className="text-xs text-destructive">Note counts must be whole numbers, 0 or more.</p>}

            {confirming ? (
              <div className="rounded-md border border-warning/50 bg-warning/10 p-3 space-y-3">
                <p className="text-sm">
                  You counted <span className="font-bold">{formatPKR(total)}</span>. After you check out, this count
                  can't be changed.
                </p>
                <div className="flex gap-2">
                  <Button variant="outline" className="flex-1" onClick={() => setConfirming(false)}>
                    Back
                  </Button>
                  <Button className="flex-1" onClick={handleConfirm}>
                    Yes, check out
                  </Button>
                </div>
              </div>
            ) : (
              <Button className="w-full h-11" disabled={badInput} onClick={() => setConfirming(true)}>
                <LogOut className="w-4 h-4 mr-2" />
                Submit count and check out
              </Button>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
