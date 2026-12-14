import { useState } from 'react';
import { ArrowDownCircle, ArrowUpCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useStore } from '@/contexts/useStore';
import { cn } from '@/lib/utils';
import { formatPKR } from '@/pages/Analytics';

const QUICK_REASONS: Record<'in' | 'out', string[]> = {
  out: ['Tea / food', 'Utility bill', 'Supplier payment', 'Owner took cash', 'Staff advance'],
  in: ['Change added', 'Owner added cash'],
};

interface CashMovementDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Cash put into or taken out of the drawer during the shift, with what it was for. */
export function CashMovementDialog({ open, onOpenChange }: CashMovementDialogProps) {
  const { currentShift, cashMovements, addCashMovement } = useStore();
  const [type, setType] = useState<'in' | 'out'>('out');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');

  const entries = currentShift
    ? cashMovements.filter((m) => m.shiftId === currentShift.id && m.kind === 'manual').slice(-5).reverse()
    : [];

  const close = (next: boolean) => {
    if (!next) {
      setAmount('');
      setReason('');
      setType('out');
    }
    onOpenChange(next);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (addCashMovement(type, Number(amount), reason)) close(false);
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Cash In / Cash Out</DialogTitle>
          <DialogDescription>Cash added to or taken from the drawer that is not a sale.</DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <ToggleGroup
            type="single"
            variant="outline"
            value={type}
            onValueChange={(v) => v && setType(v as 'in' | 'out')}
            className="w-full"
          >
            <ToggleGroupItem
              value="out"
              className="flex-1 gap-2 data-[state=on]:bg-destructive data-[state=on]:text-destructive-foreground"
            >
              <ArrowUpCircle className="w-4 h-4" />
              Cash Out
            </ToggleGroupItem>
            <ToggleGroupItem
              value="in"
              className="flex-1 gap-2 data-[state=on]:bg-success data-[state=on]:text-success-foreground"
            >
              <ArrowDownCircle className="w-4 h-4" />
              Cash In
            </ToggleGroupItem>
          </ToggleGroup>

          <div className="space-y-2">
            <Label htmlFor="movement-amount">Amount</Label>
            <Input
              id="movement-amount"
              type="number"
              inputMode="decimal"
              min="0"
              step="any"
              autoFocus
              required
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="Rs"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="movement-reason">What for</Label>
            <Input
              id="movement-reason"
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={type === 'out' ? 'e.g. Electricity bill' : 'e.g. Change added'}
            />
            <div className="flex flex-wrap gap-1.5">
              {QUICK_REASONS[type].map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setReason(r)}
                  className={cn(
                    'rounded-full border px-2.5 py-0.5 text-xs hover:bg-muted',
                    reason === r && 'border-primary text-primary'
                  )}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>

          <Button type="submit" className="w-full" disabled={!amount || !reason.trim()}>
            Save {type === 'out' ? 'Cash Out' : 'Cash In'}
          </Button>
        </form>

        {entries.length > 0 && (
          <div className="border-t pt-3 space-y-1">
            <p className="text-xs text-muted-foreground">This shift's recent entries</p>
            {entries.map((m) => (
              <div key={m.id} className="flex justify-between text-xs">
                <span className="truncate pr-2">{m.reason}</span>
                <span className={m.type === 'out' ? 'text-destructive' : 'text-success'}>
                  {m.type === 'out' ? '-' : '+'}
                  {formatPKR(m.amount)}
                </span>
              </div>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
