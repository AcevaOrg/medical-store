import { useState } from 'react';
import { ArrowLeftRight, LogIn, LogOut } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useShift } from '@/contexts/storeSlices';
import { todayLocal, toLocalISODate } from '@/lib/dates';
import { cn } from '@/lib/utils';
import { CashMovementDialog } from './CashMovementDialog';
import { CloseShiftDialog } from './CloseShiftDialog';

interface ShiftBarProps {
  /** Opens the check-in dialog (kept by the page, which also opens it when a sale is tried). */
  onCheckIn: () => void;
}

/** The signed-in user's shift on the POS screen: check in, cash in/out, check out. */
export function ShiftBar({ onCheckIn }: ShiftBarProps) {
  const { currentShift } = useShift();
  const [cashOpen, setCashOpen] = useState(false);
  const [closeOpen, setCloseOpen] = useState(false);

  const openedAt = currentShift ? new Date(currentShift.openedAt) : null;
  const fromEarlierDay = !!openedAt && toLocalISODate(openedAt) < todayLocal();

  return (
    <>
      {!currentShift ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/50 bg-warning/10 px-3 py-2">
          <span className="text-sm font-medium text-warning">You are not checked in. Check in to start selling.</span>
          <Button size="sm" onClick={onCheckIn}>
            <LogIn className="w-4 h-4 mr-1.5" />
            Check In
          </Button>
        </div>
      ) : (
        <div
          className={cn(
            'flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2',
            fromEarlierDay ? 'border-warning/50 bg-warning/10' : 'border-success/40 bg-success/10'
          )}
        >
          <span className="flex items-center gap-2 text-sm">
            <span className={cn('h-2 w-2 rounded-full', fromEarlierDay ? 'bg-warning' : 'bg-success')} />
            {fromEarlierDay ? (
              <span className="text-warning font-medium">
                Shift open since {openedAt!.toLocaleString('en-PK', { dateStyle: 'medium', timeStyle: 'short' })}. Check
                out and start a new one.
              </span>
            ) : (
              <span>
                Shift open since{' '}
                <span className="font-medium">{openedAt!.toLocaleTimeString('en-PK', { timeStyle: 'short' })}</span>
              </span>
            )}
          </span>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => setCashOpen(true)}>
              <ArrowLeftRight className="w-4 h-4 mr-1.5" />
              Cash In/Out
            </Button>
            <Button size="sm" variant="outline" onClick={() => setCloseOpen(true)}>
              <LogOut className="w-4 h-4 mr-1.5" />
              Check Out
            </Button>
          </div>
        </div>
      )}

      <CashMovementDialog open={cashOpen} onOpenChange={setCashOpen} />
      <CloseShiftDialog shift={currentShift} open={closeOpen} onOpenChange={setCloseOpen} />
    </>
  );
}
