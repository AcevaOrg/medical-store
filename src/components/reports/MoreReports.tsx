import { useMemo, useState } from 'react';
import { format } from 'date-fns';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useStore } from '@/contexts/useStore';
import { useHistoryRange } from '@/contexts/useHistory';
import { ReportTable, StatCard } from '@/components/reports/ReportTable';
import { formatMoney as money, type ReportColumn } from '@/lib/reportExport';
import { parseLocalDate, todayLocal } from '@/lib/dates';
import type { DateRange } from '@/lib/reports';
import {
  buildBatchExpiryReport,
  buildCashMovementReport,
  buildDaySummary,
  buildPurchasesByItem,
  type BatchExpiryRow,
  type CashMovementRow,
  type DaySummaryRow,
  type PurchaseItemRow,
} from '@/lib/reportsMore';

const fmtDay = (day: string) => format(parseLocalDate(day), 'dd MMM yyyy');

/** Every batch with stock and an expiry date, soonest first. */
export function ExpiryByBatchTab({ asOf }: { asOf: string }) {
  const { stockBatches, products, suppliers } = useStore();
  const [soonDays, setSoonDays] = useState(60);
  const report = useMemo(
    () => buildBatchExpiryReport({ batches: stockBatches, products, suppliers, today: todayLocal(), soonDays }),
    [stockBatches, products, suppliers, soonDays]
  );

  const columns: ReportColumn<BatchExpiryRow>[] = [
    { header: 'Product', value: (r) => r.product },
    { header: 'Supplier', value: (r) => r.supplier },
    { header: 'Invoice', value: (r) => r.invoice },
    { header: 'Expiry', value: (r) => r.expiryDate, format: 'date' },
    {
      header: 'Days left',
      value: (r) => r.daysLeft,
      format: 'number',
      render: (r) => (
        <Badge variant={r.status === 'expired' ? 'destructive' : r.status === 'soon' ? 'secondary' : 'outline'}>
          {r.status === 'expired' ? `Expired ${-r.daysLeft} d ago` : `${r.daysLeft} d`}
        </Badge>
      ),
    },
    { header: 'Units left', value: (r) => r.quantity, format: 'number' },
    { header: 'Cost value', value: (r) => r.costValue, format: 'money' },
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
        <StatCard label="Expired stock (at cost)" value={money(report.expiredValue)} tone={report.expiredValue > 0 ? 'bad' : undefined} hint={asOf} />
        <StatCard label={`Expiring within ${soonDays} days`} value={money(report.soonValue)} />
        <StatCard label="Batches listed" value={String(report.rows.length)} />
      </div>
      <ReportTable
        title="Expiry by batch"
        subtitle={asOf}
        description={`${asOf}. Each delivery (batch) on its own, so you can see which supplier's stock is about to expire.`}
        columns={columns}
        rows={report.rows}
        rowKey={(r) => r.batchId}
        fileName="expiry-by-batch"
        emptyText="No batch with an expiry date holds stock."
        toolbar={
          <div className="flex items-center gap-2">
            <Label htmlFor="soon-days" className="text-xs">Soon = within</Label>
            <Input
              id="soon-days"
              type="number"
              min="1"
              className="h-8 w-20"
              value={soonDays}
              onChange={(e) => setSoonDays(Math.max(1, Number(e.target.value) || 1))}
            />
            <span className="text-xs text-muted-foreground">days</span>
          </div>
        }
      />
    </div>
  );
}

/** Cash put in and taken out of the drawers in the period. */
export function CashMovementsTab({ range, period }: { range: DateRange; period: string }) {
  const { cashMovements, cashShifts } = useStore();
  const report = useMemo(
    () => buildCashMovementReport({ movements: cashMovements, shifts: cashShifts, range }),
    [cashMovements, cashShifts, range.from, range.to] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const columns: ReportColumn<CashMovementRow>[] = [
    { header: 'Date', value: (r) => r.date, format: 'date' },
    { header: 'Type', value: (r) => r.kind },
    { header: 'Reason', value: (r) => r.reason },
    { header: 'By', value: (r) => r.person },
    { header: 'Till', value: (r) => r.till },
    { header: 'Cash in', value: (r) => r.amountIn, format: 'money' },
    { header: 'Cash out', value: (r) => r.amountOut, format: 'money' },
  ];
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
        <StatCard label="Cash in" value={money(report.totalIn)} tone="good" hint={period} />
        <StatCard label="Cash out" value={money(report.totalOut)} tone={report.totalOut > 0 ? 'bad' : undefined} />
        <StatCard label="Net" value={money(report.totalIn - report.totalOut)} />
      </div>
      <ReportTable
        title="Cash in and out"
        subtitle={period}
        description={`${period}. Cash put in or taken out by hand, customer payments taken in cash, and cash changes from older bills.`}
        columns={columns}
        rows={report.rows}
        rowKey={(r) => r.id}
        footer={['Total', '', '', '', '', report.totalIn, report.totalOut]}
        fileName={`cash-in-out_${range.from}_${range.to}`}
      />
    </div>
  );
}

/** What was bought in the period, by product. */
export function PurchasesByItemTab({ range, period }: { range: DateRange; period: string }) {
  const { stockBatches, products, suppliers } = useStore();
  const report = useMemo(
    () => buildPurchasesByItem({ batches: stockBatches, products, suppliers, range }),
    [stockBatches, products, suppliers, range.from, range.to] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const columns: ReportColumn<PurchaseItemRow>[] = [
    { header: 'Product', value: (r) => r.product },
    { header: 'Suppliers', value: (r) => r.suppliers },
    { header: 'Deliveries', value: (r) => r.deliveries, format: 'number' },
    { header: 'Units', value: (r) => r.quantity, format: 'number' },
    { header: 'Avg cost', value: (r) => r.averageCost, format: 'money' },
    { header: 'Total cost', value: (r) => r.totalCost, format: 'money' },
  ];
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        <StatCard label="Bought (at cost)" value={money(report.totalCost)} hint={period} />
        <StatCard label="Units received" value={report.totalQuantity.toLocaleString('en-PK')} />
      </div>
      <ReportTable
        title="Purchases by item"
        subtitle={period}
        description={`${period}. Stock received in the period, by product. Stock returned in an expiry exchange is not counted.`}
        columns={columns}
        rows={report.rows}
        rowKey={(r) => r.productId}
        footer={['Total', '', '', report.totalQuantity, '', report.totalCost]}
        fileName={`purchases-by-item_${range.from}_${range.to}`}
      />
    </div>
  );
}

/** One line per day and cashier: bills and money by way of paying. */
export function DaySummaryTab({ range, period }: { range: DateRange; period: string }) {
  const fromIso = range.from ? parseLocalDate(range.from).toISOString() : null;
  const toIso = range.to ? new Date(parseLocalDate(range.to).getTime() + 24 * 60 * 60 * 1000 - 1).toISOString() : null;
  const history = useHistoryRange(fromIso, toIso);
  const report = useMemo(
    () => buildDaySummary({ orders: history.orders, range }),
    [history.orders, range.from, range.to] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const columns: ReportColumn<DaySummaryRow>[] = [
    { header: 'Date', value: (r) => r.date, format: 'date', render: (r) => fmtDay(r.date) },
    { header: 'Cashier', value: (r) => r.cashier },
    { header: 'Bills', value: (r) => r.bills, format: 'number' },
    { header: 'Cash', value: (r) => r.cash, format: 'money' },
    { header: 'Card', value: (r) => r.card, format: 'money' },
    { header: 'Transfer', value: (r) => r.transfer, format: 'money' },
    { header: 'Credit', value: (r) => r.credit, format: 'money' },
    { header: 'Total', value: (r) => r.total, format: 'money' },
  ];
  const t = report.totals;
  return (
    <ReportTable
      title="Day summary by cashier"
      subtitle={period}
      description={`${period}. Bills and money taken by each cashier each day. Cancelled bills are left out; exchanges count as the money that changed hands.${history.loading ? ' Reading older bills...' : ''}`}
      columns={columns}
      rows={report.rows}
      rowKey={(r) => r.key}
      footer={['Total', '', t.bills, t.cash, t.card, t.transfer, t.credit, t.total]}
      fileName={`day-summary_${range.from}_${range.to}`}
    />
  );
}
