import { Banknote, CreditCard, ArrowLeftRight, UserCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { CustomerPicker } from '@/components/pos/CustomerPicker';
import { formatPKR } from '@/lib/format';
import { SPLIT_ORDER, METHOD_LABELS } from '@/lib/payments';
import type { Customer, PayMethod, TransferType } from '@/types/pos';

const ICONS: Record<PayMethod, JSX.Element> = {
  cash: <Banknote className="w-4 h-4" />,
  card: <CreditCard className="w-4 h-4" />,
  transfer: <ArrowLeftRight className="w-4 h-4" />,
  credit: <UserCheck className="w-4 h-4" />,
};

interface Props {
  amounts: Record<PayMethod, string>;
  onAmount: (method: PayMethod, value: string) => void;
  /** Sets the way of paying to whatever is left of the bill. */
  onFill: (method: PayMethod) => void;
  /** Bill total less everything typed; 0 when the parts add up. */
  remaining: number;
  cardFee: number;
  transferType: TransferType;
  onTransferType: (t: TransferType) => void;
  transactionId: string;
  onTransactionId: (v: string) => void;
  tendered: string;
  onTendered: (v: string) => void;
  cashPart: number;
  customers: Customer[];
  customerId: string;
  onCustomer: (id: string) => void;
}

/** The "Split" way of paying: an amount per way of paying, which together must make the bill. */
export function SplitPaymentFields(p: Props) {
  const used = (m: PayMethod) => Number(p.amounts[m]) > 0;
  const change = Number(p.tendered) - p.cashPart;
  return (
    <div className="space-y-3 p-3 border rounded-lg bg-card">
      <Label className="text-sm font-medium">Pay the bill in parts (whole rupees)</Label>
      {SPLIT_ORDER.map((m) => (
        <div key={m} className="flex items-center gap-2">
          <span className="flex w-24 items-center gap-1.5 text-sm">
            {ICONS[m]}
            {METHOD_LABELS[m]}
          </span>
          <Input
            type="number"
            inputMode="numeric"
            min="0"
            step="1"
            value={p.amounts[m]}
            onChange={(e) => p.onAmount(m, e.target.value)}
            placeholder="0"
            className="h-9"
            aria-label={`${METHOD_LABELS[m]} amount`}
          />
          <Button type="button" variant="outline" size="sm" onClick={() => p.onFill(m)} title="Put the rest of the bill here">
            Rest
          </Button>
        </div>
      ))}

      <div
        className={`rounded p-2 text-center text-sm font-medium ${
          p.remaining === 0 ? 'bg-green-500/10 text-green-600' : 'bg-destructive/10 text-destructive'
        }`}
      >
        {p.remaining === 0
          ? 'Parts add up to the bill'
          : p.remaining > 0
            ? `${formatPKR(p.remaining)} still to be paid`
            : `${formatPKR(-p.remaining)} too much`}
      </div>
      {p.cardFee > 0 && <p className="text-xs text-muted-foreground">The card part includes a card fee of {formatPKR(p.cardFee)}.</p>}

      {used('cash') && (
        <div>
          <Label htmlFor="split-tendered" className="text-xs">
            Cash handed over (optional, for the change)
          </Label>
          <Input id="split-tendered" type="number" min="0" value={p.tendered} onChange={(e) => p.onTendered(e.target.value)} className="h-9 mt-1" />
          {Number(p.tendered) > 0 && (
            <p className={`mt-1 text-xs ${change >= 0 ? 'text-muted-foreground' : 'text-destructive'}`}>
              {change >= 0 ? `Change due ${formatPKR(change)}` : 'Less than the cash part'}
            </p>
          )}
        </div>
      )}

      {used('transfer') && (
        <div className="space-y-2">
          <ToggleGroup type="single" value={p.transferType} onValueChange={(v) => v && p.onTransferType(v as TransferType)} className="grid grid-cols-3 gap-2">
            <ToggleGroupItem value="bank" className="h-8 text-xs">
              Bank
            </ToggleGroupItem>
            <ToggleGroupItem value="jazzcash" className="h-8 text-xs">
              JazzCash
            </ToggleGroupItem>
            <ToggleGroupItem value="easypaisa" className="h-8 text-xs">
              Easypaisa
            </ToggleGroupItem>
          </ToggleGroup>
          <Input value={p.transactionId} onChange={(e) => p.onTransactionId(e.target.value)} placeholder="Transaction ID (TID) *" className="h-9" />
        </div>
      )}

      {used('credit') && (
        <div className="space-y-1">
          <Label className="text-xs">
            Customer for the credit part <span className="text-destructive">*</span>
          </Label>
          <CustomerPicker customers={p.customers} value={p.customerId} onChange={p.onCustomer} placeholder="Select a customer" showBalance />
        </div>
      )}
    </div>
  );
}
