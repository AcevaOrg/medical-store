import { useMemo, useState } from 'react';
import { LogIn } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useStore } from '@/contexts/useStore';
import { formatPKR } from '@/pages/Analytics';

interface StartShiftDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Check-in: the cashier writes down the cash already in the drawer. */
export function StartShiftDialog({ open, onOpenChange }: StartShiftDialogProps) {
  const { cashShifts, startShift } = useStore();
  const [openingCash, setOpeningCash] = useState('');
  const [note, setNote] = useState('');

  // The last check-out's count is usually what is in the drawer now.
  const lastClosed = useMemo(
    () =>
      cashShifts
        .filter((s) => s.closedAt && s.countedCash !== undefined)
        .sort((a, b) => Date.parse(b.closedAt!) - Date.parse(a.closedAt!))[0],
    [cashShifts]
  );

  const close = (next: boolean) => {
    if (!next) {
      setOpeningCash('');
      setNote('');
    }
    onOpenChange(next);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (openingCash.trim() === '') return;
    if (startShift(Number(openingCash), note)) close(false);
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <LogIn className="w-5 h-5 text-primary" />
            Check In - Start Shift
          </DialogTitle>
          <DialogDescription>Count the cash in the drawer before your first sale.</DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="opening-cash">Cash in drawer now (opening cash)</Label>
            <Input
              id="opening-cash"
              type="number"
              inputMode="decimal"
              min="0"
              step="any"
              autoFocus
              required
              value={openingCash}
              onChange={(e) => setOpeningCash(e.target.value)}
              placeholder="e.g. 5000"
              className="h-12 text-lg"
            />
            {lastClosed && (
              <p className="text-xs text-muted-foreground">
                Last check-out ({lastClosed.userName}) counted {formatPKR(lastClosed.countedCash ?? 0)}.{' '}
                <button
                  type="button"
                  className="text-primary hover:underline"
                  onClick={() => setOpeningCash(String(lastClosed.countedCash ?? 0))}
                >
                  Use this amount
                </button>
              </p>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="opening-note">Note (optional)</Label>
            <Input
              id="opening-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Morning shift"
            />
          </div>

          <Button type="submit" className="w-full h-11" disabled={openingCash.trim() === ''}>
            <LogIn className="w-4 h-4 mr-2" />
            Check In
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
