import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ReportTable, StatCard } from '@/components/reports/ReportTable';
import { CloseShiftDialog } from '@/components/shift/CloseShiftDialog';
import { DifferenceBadge, ShiftShareButtons, ShiftSummaryView } from '@/components/shift/ShiftSummaryView';
import { useStore } from '@/contexts/useStore';
import { dayOf, inRange, type DateRange } from '@/lib/reports';
import type { ReportColumn } from '@/lib/reportExport';
import { DENOMINATIONS } from '@/lib/shifts';
import { formatPKR } from '@/lib/format';
import type { CashMovement, CashShift, ShiftSummary } from '@/types/pos';

interface Row {
  shift: CashShift;
  summary: ShiftSummary;
}

const when = (iso?: string) =>
  iso ? new Date(iso).toLocaleString('en-PK', { dateStyle: 'medium', timeStyle: 'short' }) : '';

const KIND_LABEL: Record<CashMovement['kind'], string> = {
  manual: 'By hand',
  customer_payment: 'Udhaar received',
  bill_adjustment: 'Older bill',
};

/** Day close: every check-in/check-out in the period, plus any shift still open (so it can be closed). */
export function ShiftsReport({ range, period }: { range: DateRange; period: string }) {
  const { cashShifts, cashMovements, getShiftSummary } = useStore();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [closingId, setClosingId] = useState<string | null>(null);

  // Open shifts are worked out live from the bills, so this is recalculated on every render.
  const rows: Row[] = cashShifts
    .filter((s) => !s.closedAt || inRange(dayOf(s.openedAt), range))
    .sort((a, b) => Date.parse(b.openedAt) - Date.parse(a.openedAt))
    .map((shift) => ({ shift, summary: getShiftSummary(shift) }));

  const closedRows = rows.filter((r) => r.shift.closedAt);
  const openCount = rows.length - closedRows.length;
  const sum = (list: Row[], pick: (r: Row) => number) => list.reduce((t, r) => t + pick(r), 0);
  const totalDifference = sum(closedRows, (r) => r.shift.difference ?? 0);

  const selected = rows.find((r) => r.shift.id === selectedId) ?? null;
  const closing = cashShifts.find((s) => s.id === closingId) ?? null;

  const columns: ReportColumn<Row>[] = [
    { header: 'Cashier', value: (r) => r.shift.userName },
    { header: 'Check-in', value: (r) => when(r.shift.openedAt) },
    { header: 'Check-out', value: (r) => (r.shift.closedAt ? when(r.shift.closedAt) : 'Open') },
    { header: 'Opening', value: (r) => r.shift.openingCash, format: 'money' },
    { header: 'Cash sales', value: (r) => r.summary.cashSales, format: 'money' },
    { header: 'Refunds', value: (r) => r.summary.cashRefunds, format: 'money' },
    { header: 'Udhaar received', value: (r) => r.summary.customerPayments, format: 'money' },
    { header: 'Cash in', value: (r) => r.summary.cashIn, format: 'money' },
    { header: 'Cash out', value: (r) => r.summary.cashOut, format: 'money' },
    { header: 'Expected', value: (r) => r.summary.expectedCash, format: 'money' },
    { header: 'Cancelled bills', value: (r) => r.summary.cancelledCount ?? 0 },
    { header: 'Counted', value: (r) => r.shift.countedCash ?? null, format: 'money' },
    {
      header: 'Difference',
      value: (r) => r.shift.difference ?? null,
      format: 'money',
      render: (r) => (r.shift.closedAt ? <DifferenceBadge difference={r.shift.difference ?? 0} /> : ''),
    },
    {
      header: 'Status',
      value: (r) => (r.shift.closedAt ? 'Closed' : 'Open'),
      render: (r) => (
        <div className="flex items-center gap-2">
          {r.shift.closedAt ? <Badge variant="secondary">Closed</Badge> : <Badge>Open</Badge>}
          <Button size="sm" variant="ghost" className="h-7" onClick={() => setSelectedId(r.shift.id)}>
            View
          </Button>
        </div>
      ),
    },
  ];

  const footer = [
    'Total',
    '',
    '',
    null,
    sum(rows, (r) => r.summary.cashSales),
    sum(rows, (r) => r.summary.cashRefunds),
    sum(rows, (r) => r.summary.customerPayments),
    sum(rows, (r) => r.summary.cashIn),
    sum(rows, (r) => r.summary.cashOut),
    null,
    sum(closedRows, (r) => r.shift.countedCash ?? 0),
    totalDifference,
    '',
  ];

  const movementsOf = (shiftId: string) =>
    cashMovements.filter((m) => m.shiftId === shiftId).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <StatCard label="Cash sales" value={formatPKR(sum(rows, (r) => r.summary.cashSales))} hint={`${rows.length} shifts`} />
        <StatCard
          label="Card + bank/wallet"
          value={formatPKR(sum(rows, (r) => r.summary.cardSales + r.summary.transferSales))}
          hint="Not in the cash drawer"
        />
        <StatCard
          label="Cash short / over"
          value={
            Math.abs(totalDifference) < 0.5
              ? 'Matched'
              : `${totalDifference < 0 ? 'Short' : 'Over'} ${formatPKR(Math.abs(totalDifference))}`
          }
          hint={`${closedRows.length} closed shifts`}
          tone={Math.abs(totalDifference) < 0.5 ? 'good' : 'bad'}
        />
        <StatCard
          label="Shifts still open"
          value={String(openCount)}
          hint={openCount ? 'Close forgotten shifts from View' : 'All checked out'}
          tone={openCount ? 'bad' : 'good'}
        />
      </div>

      <ReportTable
        title="Day Close - Check-in / Check-out"
        description="Cash each cashier should have had in the drawer against what they counted. Open shifts show live figures."
        subtitle={period}
        columns={columns}
        rows={rows}
        rowKey={(r) => r.shift.id}
        footer={footer}
        fileName={`day-close-${range.from}-to-${range.to}`}
        emptyText="No shifts in this period"
      />

      <Dialog open={!!selected} onOpenChange={(open) => !open && setSelectedId(null)}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Shift - {selected?.shift.userName}</DialogTitle>
            <DialogDescription>
              {selected?.shift.closedAt ? 'Figures saved at check-out.' : 'Still open: figures are live.'}
            </DialogDescription>
          </DialogHeader>
          {selected && (
            <div className="space-y-4">
              <ShiftSummaryView shift={selected.shift} summary={selected.summary} />

              {selected.shift.denominations && Object.keys(selected.shift.denominations).length > 0 && (
                <div className="rounded-md border px-3 py-2 text-xs space-y-0.5">
                  <p className="text-muted-foreground mb-1">Notes counted</p>
                  {DENOMINATIONS.filter((d) => selected.shift.denominations?.[String(d)]).map((d) => (
                    <div key={d} className="flex justify-between">
                      <span>
                        Rs {d.toLocaleString('en-PK')} x {selected.shift.denominations![String(d)]}
                      </span>
                      <span>{formatPKR(d * selected.shift.denominations![String(d)])}</span>
                    </div>
                  ))}
                  {!!selected.shift.denominations.coins && (
                    <div className="flex justify-between">
                      <span>Coins / other</span>
                      <span>{formatPKR(selected.shift.denominations.coins)}</span>
                    </div>
                  )}
                </div>
              )}

              <div className="rounded-md border px-3 py-2 text-xs space-y-1">
                <p className="text-muted-foreground">Cash in / out during the shift</p>
                {movementsOf(selected.shift.id).length === 0 ? (
                  <p className="text-muted-foreground italic">None</p>
                ) : (
                  movementsOf(selected.shift.id).map((m) => (
                    <div key={m.id} className="flex justify-between gap-2">
                      <span className="truncate">
                        {new Date(m.createdAt).toLocaleTimeString('en-PK', { timeStyle: 'short' })} - {m.reason}{' '}
                        <span className="text-muted-foreground">({KIND_LABEL[m.kind]})</span>
                      </span>
                      <span className={m.type === 'out' ? 'text-destructive' : 'text-success'}>
                        {m.type === 'out' ? '-' : '+'}
                        {formatPKR(m.amount)}
                      </span>
                    </div>
                  ))
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <ShiftShareButtons shift={selected.shift} summary={selected.summary} />
                {!selected.shift.closedAt && (
                  <Button
                    size="sm"
                    onClick={() => {
                      setClosingId(selected.shift.id);
                      setSelectedId(null);
                    }}
                  >
                    Close this shift
                  </Button>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <CloseShiftDialog shift={closing} open={!!closingId} onOpenChange={(open) => !open && setClosingId(null)} />
    </div>
  );
}
