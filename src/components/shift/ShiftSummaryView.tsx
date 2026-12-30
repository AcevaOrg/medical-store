import { Copy, MessageCircle, Printer } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useStore } from '@/contexts/useStore';
import { cn } from '@/lib/utils';
import { formatPKR } from '@/lib/format';
import { printReport } from '@/lib/reportExport';
import { shiftReportText } from '@/lib/shifts';
import type { CashShift, ShiftSummary } from '@/types/pos';

interface Line {
  label: string;
  amount: number;
  sign?: '+' | '-' | '=';
  strong?: boolean;
}

const when = (iso?: string) =>
  iso ? new Date(iso).toLocaleString('en-PK', { dateStyle: 'medium', timeStyle: 'short' }) : 'Still open';

/** How the drawer's cash adds up: opening cash, what came in and went out, and what it should hold. */
function drawerLines(shift: CashShift, s: ShiftSummary): Line[] {
  const lines: Line[] = [
    { label: 'Opening cash', amount: shift.openingCash },
    { label: `Cash sales (${s.billCount} bill${s.billCount === 1 ? '' : 's'})`, amount: s.cashSales, sign: '+' },
  ];
  if (s.cashRefunds) lines.push({ label: 'Refunds on returns/exchanges', amount: s.cashRefunds, sign: '-' });
  if (s.customerPayments) lines.push({ label: 'Udhaar received in cash', amount: s.customerPayments, sign: '+' });
  if (s.cashIn) lines.push({ label: 'Cash in', amount: s.cashIn, sign: '+' });
  if (s.cashOut) lines.push({ label: 'Cash out', amount: s.cashOut, sign: '-' });
  if (s.earlierBillsCash) {
    lines.push({
      label: 'Older bills cancelled/edited',
      amount: Math.abs(s.earlierBillsCash),
      sign: s.earlierBillsCash > 0 ? '+' : '-',
    });
  }
  lines.push({ label: 'Should be in drawer', amount: s.expectedCash, sign: '=', strong: true });
  return lines;
}

/** "Cash matched", "Short PKR 200" or "Over PKR 50", coloured. */
export function DifferenceBadge({ difference, className }: { difference: number; className?: string }) {
  const matched = Math.abs(difference) < 0.5;
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-md px-2 py-0.5 text-xs font-semibold',
        matched && 'bg-success/15 text-success',
        !matched && difference < 0 && 'bg-destructive/15 text-destructive',
        !matched && difference > 0 && 'bg-warning/15 text-warning',
        className
      )}
    >
      {matched ? 'Cash matched' : `${difference < 0 ? 'Short' : 'Over'} ${formatPKR(Math.abs(difference))}`}
    </span>
  );
}

/**
 * A shift's figures: the drawer calculation, then sales that never reach the drawer. With
 * `showExpected` off (cashier before counting) only the sales are shown.
 */
export function ShiftSummaryView({
  shift,
  summary,
  showExpected = true,
}: {
  shift: CashShift;
  summary: ShiftSummary;
  showExpected?: boolean;
}) {
  const closed = shift.countedCash !== undefined;
  const difference = shift.difference ?? 0;

  return (
    <div className="space-y-3 text-sm">
      <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>Cashier: <span className="text-foreground font-medium">{shift.userName}</span></span>
        <span>Check-in: <span className="text-foreground">{when(shift.openedAt)}</span></span>
        <span>{shift.closedBy && shift.closedBy !== shift.userName ? `Closed by: ${shift.closedBy}` : ''}</span>
        <span>Check-out: <span className="text-foreground">{when(shift.closedAt)}</span></span>
      </div>

      {showExpected && (
        <div className="rounded-md border divide-y">
          {drawerLines(shift, summary).map((line) => (
            <div
              key={line.label}
              className={cn('flex justify-between px-3 py-1.5', line.strong && 'bg-muted/50 font-semibold')}
            >
              <span>
                {line.sign && line.sign !== '=' && <span className="inline-block w-4 text-muted-foreground">{line.sign}</span>}
                {line.label}
              </span>
              <span>{formatPKR(line.amount)}</span>
            </div>
          ))}
          {closed && (
            <>
              <div className="flex justify-between px-3 py-1.5 font-semibold">
                <span>Counted</span>
                <span>{formatPKR(shift.countedCash ?? 0)}</span>
              </div>
              <div className="flex items-center justify-between px-3 py-2">
                <span className="font-semibold">Difference</span>
                <DifferenceBadge difference={difference} />
              </div>
            </>
          )}
        </div>
      )}

      <div className="rounded-md border px-3 py-2">
        <p className="text-xs text-muted-foreground mb-1">Not in the cash drawer</p>
        <div className="grid grid-cols-3 gap-2 text-xs">
          <div>
            <p className="text-muted-foreground">Card</p>
            <p className="font-medium">{formatPKR(summary.cardSales)}</p>
          </div>
          <div>
            <p className="text-muted-foreground">Bank/wallet</p>
            <p className="font-medium">{formatPKR(summary.transferSales)}</p>
          </div>
          <div>
            <p className="text-muted-foreground">Udhaar sales</p>
            <p className="font-medium">{formatPKR(summary.creditSales)}</p>
          </div>
        </div>
      </div>

      {!!summary.cancelledCount && (
        <div className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
          <span className="font-semibold">
            {summary.cancelledCount} cancelled bill{summary.cancelledCount === 1 ? '' : 's'}
          </span>{' '}
          worth {formatPKR(summary.cancelledAmount ?? 0)} (not counted above). Details are in Reports &gt; Activity.
        </div>
      )}

      {shift.closingNote && <p className="text-xs text-muted-foreground">Note: {shift.closingNote}</p>}
    </div>
  );
}

/** Copy, WhatsApp and print for a shift report. */
export function ShiftShareButtons({ shift, summary }: { shift: CashShift; summary: ShiftSummary }) {
  const { settings } = useStore();
  const text = () => shiftReportText(shift, summary, settings.storeName, formatPKR);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text());
      toast.success('Shift report copied');
    } catch {
      toast.error('Could not copy. Use WhatsApp or Print instead.');
    }
  };

  const handlePrint = () => {
    const rows: Line[] = drawerLines(shift, summary);
    if (shift.countedCash !== undefined) {
      rows.push({ label: 'Counted', amount: shift.countedCash, strong: true });
      rows.push({ label: 'Difference (counted - expected)', amount: shift.difference ?? 0, strong: true });
    }
    rows.push(
      { label: 'Card (not in drawer)', amount: summary.cardSales },
      { label: 'Bank/wallet transfer (not in drawer)', amount: summary.transferSales },
      { label: 'Udhaar sales (not in drawer)', amount: summary.creditSales }
    );
    if (summary.cancelledCount) {
      rows.push({ label: `Cancelled bills (${summary.cancelledCount}, not counted)`, amount: summary.cancelledAmount ?? 0 });
    }
    printReport({
      title: 'Shift Report',
      storeName: settings.storeName,
      subtitle: `${shift.userName} - ${when(shift.openedAt)} to ${when(shift.closedAt)}`,
      summary: shift.closingNote ? [['Note', shift.closingNote]] : undefined,
      columns: [
        { header: 'Item', value: (r: Line) => `${r.sign && r.sign !== '=' ? `${r.sign} ` : ''}${r.label}` },
        { header: 'Amount', value: (r: Line) => r.amount, format: 'money' },
      ],
      rows,
    });
  };

  return (
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" size="sm" onClick={handleCopy}>
        <Copy className="w-4 h-4 mr-1.5" />
        Copy
      </Button>
      <Button
        type="button"
        size="sm"
        className="bg-green-600 hover:bg-green-700 text-white"
        onClick={() => window.open(`https://wa.me/?text=${encodeURIComponent(text())}`, '_blank')}
      >
        <MessageCircle className="w-4 h-4 mr-1.5" />
        WhatsApp
      </Button>
      <Button type="button" variant="outline" size="sm" onClick={handlePrint}>
        <Printer className="w-4 h-4 mr-1.5" />
        Print
      </Button>
    </div>
  );
}
