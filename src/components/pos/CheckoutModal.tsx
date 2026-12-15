import { unitsByProduct } from '@/lib/packs';
import { useEffect, useRef, useState } from 'react';
import { CustomerPicker } from '@/components/pos/CustomerPicker';
import { useCart, useCatalog, useLedgers, useSettings, useStoreActions } from '@/contexts/storeSlices';
import { useAuth } from '@/contexts/useAuth';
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
import { PaymentMethod, PayMethod, PaymentPart, TransferType, Order } from '@/types/pos';
import { SplitPaymentFields } from '@/components/pos/SplitPaymentFields';
import { SPLIT_ORDER, balanceFor, cardFeeInside, splitProblem } from '@/lib/payments';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Banknote, CreditCard, ArrowLeftRight, UserCheck, Building2, Smartphone, User, Layers } from 'lucide-react';
import { toast } from 'sonner';
import { useScanGuard } from '@/lib/scanGuard';
import { formatPKR, formatPKRExact } from '@/lib/format';
import { creditLimitProblem } from '@/lib/ledger';

// cardFeePercent is now retrieved from settings in useStore hook

interface CheckoutModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onComplete: (order: Order) => void;
}

export function CheckoutModal({ open, onOpenChange, onComplete }: CheckoutModalProps) {
  const { cart, getCartTotals, globalDiscount, globalDiscountType, cartTaxRate } = useCart();
  const settings = useSettings();
  const { customers } = useLedgers();
  const { products } = useCatalog();
  const { createOrder, clearCart, getCustomerById, getExpiredStockIssue } = useStoreActions();
  const { isAdmin } = useAuth();
  // Set while an admin is asked to confirm selling expired stock on this bill.
  const [expiredPrompt, setExpiredPrompt] = useState<string[] | null>(null);

  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [amountTendered, setAmountTendered] = useState('');
  const [clientName, setClientName] = useState('');
  const [clientPhone, setClientPhone] = useState('');
  const [transferType, setTransferType] = useState<TransferType>('bank');
  const [transactionId, setTransactionId] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Split payment: an amount per way of paying.
  const emptySplit: Record<PayMethod, string> = { cash: '', card: '', transfer: '', credit: '' };
  const [splitAmounts, setSplitAmounts] = useState<Record<PayMethod, string>>(emptySplit);
  const isSplitMode = paymentMethod === 'split';
  const feeRate = settings.cardFeePercent ?? 0;
  const splitNumber = (m: PayMethod) => {
    const n = Number(splitAmounts[m]);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  // The card fee is charged on the card part only.
  const splitFee = isSplitMode ? cardFeeInside(splitNumber('card'), feeRate) : 0;

  // Worked out by the same function createOrder uses, so the amount shown is the amount saved.
  const sale = isSplitMode
    ? getCartTotals(feeRate, splitFee)
    : getCartTotals(paymentMethod === 'card' ? settings.cardFeePercent : 0);
  const splitParts: PaymentPart[] = isSplitMode
    ? SPLIT_ORDER.filter((m) => splitNumber(m) > 0).map((m) => ({
        method: m,
        amount: splitNumber(m),
        ...(m === 'transfer' ? { transferType, transactionId: transactionId.trim() } : {}),
      }))
    : [];
  const splitRemaining = isSplitMode ? sale.totalAmount - splitParts.reduce((s, p) => s + p.amount, 0) : 0;
  const splitCash = splitNumber('cash');
  const splitCredit = splitNumber('credit');
  const fillSplit = (method: PayMethod) => {
    const typed: Partial<Record<PayMethod, number>> = {};
    for (const m of SPLIT_ORDER) typed[m] = splitNumber(m);
    const value = balanceFor(method, typed, (card) => getCartTotals(feeRate, cardFeeInside(card, feeRate)).totalAmount);
    setSplitAmounts((prev) => ({ ...prev, [method]: value > 0 ? String(value) : '' }));
  };
  const total = sale.totalAmount;
  const tendered = parseFloat(amountTendered) || 0;
  const cardFeeRate = sale.cardFeeRate;
  const cardFee = sale.cardFeeAmount;
  const finalTotal = total;
  const change = tendered - finalTotal;

  // A second click (or a key press) while the sale is being saved must not save it twice.
  const submittingRef = useRef(false);

  // A closed window forgets everything typed in it: an abandoned credit sale must not come back
  // for the next customer.
  useEffect(() => {
    if (!open) {
      setAmountTendered('');
      setPaymentMethod('cash');
      setClientName('');
      setClientPhone('');
      setTransferType('bank');
      setTransactionId('');
      setSelectedCustomerId('');
      setSplitAmounts({ cash: '', card: '', transfer: '', credit: '' });
    }
  }, [open]);

  // F1-F4 pick the payment method without the mouse: cash, card, transfer, credit.
  useEffect(() => {
    if (!open) return;
    const methods: Record<string, PaymentMethod> = { F1: 'cash', F2: 'card', F3: 'transfer', F4: 'credit', F5: 'split' };
    const onKey = (e: KeyboardEvent) => {
      const method = methods[e.key];
      if (!method || e.ctrlKey || e.altKey || e.metaKey) return;
      e.preventDefault();
      setPaymentMethod(method);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const onScanKey = useScanGuard(setAmountTendered);

  const canProceed = () => {
    if (cart.length === 0) return false;
    if (paymentMethod === 'split') {
      if (splitProblem(splitParts, finalTotal, selectedCustomerId !== '') !== null) return false;
      return !(splitCash > 0 && tendered > 0 && tendered < splitCash);
    }
    if (paymentMethod === 'cash') {
      return tendered >= finalTotal;
    }
    if (paymentMethod === 'credit') {
      // Credit sale must be linked to an existing customer for ledger tracking
      return selectedCustomerId !== '';
    }
    if (paymentMethod === 'transfer') {
      return transactionId.trim() !== '';
    }
    return true; // card
  };

  const handleComplete = async (allowExpired = false) => {
    if (submittingRef.current) return;
    if (cart.length === 0) {
      toast.error('The cart is empty.');
      return;
    }
    // In single units per product: a product may be in the cart as units and as packs.
    const wantedUnits = unitsByProduct(cart);
    for (const item of cart) {
      // Check against current stock: the cart's product copy may be older than a stock change.
      const liveStock = products.find((p) => p.id === item.product.id)?.stockQuantity ?? item.product.stockQuantity;
      if (liveStock < (wantedUnits.get(item.product.id) ?? 0) && !settings.allowNegativeStock) {
        toast.error(`Insufficient stock for ${item.product.name}`);
        return;
      }
    }

    // Expired stock: a cashier is refused; an admin confirms for this bill only.
    const expiredLines = [...wantedUnits].flatMap(([productId, units]) => {
      const issue = getExpiredStockIssue(productId, units);
      return issue
        ? [`${issue.productName}: ${units} wanted, ${issue.expiredUnits} expired, ${issue.sellableUnits} in date`]
        : [];
    });
    if (expiredLines.length > 0 && !allowExpired) {
      if (!isAdmin) {
        toast.error(`Expired stock in this sale. Ask an admin. ${expiredLines.join('; ')}`);
      } else {
        setExpiredPrompt(expiredLines);
      }
      return;
    }

    // For credit, get customer info
    let finalClientName = clientName;
    let finalClientPhone = clientPhone;
    let customerId = selectedCustomerId || undefined;

    if (paymentMethod === 'split') {
      const problem = splitProblem(splitParts, total, selectedCustomerId !== '');
      if (problem) {
        toast.error(problem);
        return;
      }
      if (splitCredit > 0) {
        const customer = getCustomerById(selectedCustomerId);
        if (!customer) {
          toast.error('Selected customer not found');
          return;
        }
        const limitProblem = creditLimitProblem(customer, splitCredit);
        if (limitProblem) {
          toast.error(limitProblem);
          return;
        }
        finalClientName = customer.name;
        finalClientPhone = customer.phone;
        customerId = customer.id;
      } else {
        customerId = undefined;
      }
    } else if (paymentMethod === 'credit') {
      if (!selectedCustomerId) {
        toast.error('Please select a customer for credit sale');
        return;
      }
      const customer = getCustomerById(selectedCustomerId);
      if (!customer) {
        toast.error('Selected customer not found');
        return;
      }
      const limitProblem = creditLimitProblem(customer, total);
      if (limitProblem) {
        toast.error(limitProblem);
        return;
      }
      finalClientName = customer.name;
      finalClientPhone = customer.phone;
      customerId = customer.id;
    }

    submittingRef.current = true;
    setIsSubmitting(true);
    try {
      const order = await createOrder({
        items: cart,
        paymentMethod,
        globalDiscount,
        globalDiscountType,
        taxRate: cartTaxRate,
        payments: paymentMethod === 'split' ? splitParts : undefined,
        amountTendered: paymentMethod === 'cash' || (paymentMethod === 'split' && splitCash > 0 && tendered > 0) ? tendered : undefined,
        clientName: finalClientName || undefined,
        clientPhone: finalClientPhone || undefined,
        transferType: paymentMethod === 'transfer' ? transferType : undefined,
        transactionId: paymentMethod === 'transfer' ? transactionId : undefined,
        customerId: paymentMethod === 'credit' || (paymentMethod === 'split' && splitCredit > 0) ? customerId : undefined,
        allowExpired: allowExpired && expiredLines.length > 0,
      });

      clearCart();
      resetForm();
      onComplete(order);
    } catch (error) {
      console.error('Checkout error:', error);
      toast.error(error instanceof Error && error.message ? error.message : 'Failed to complete checkout');
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const resetForm = () => {
    setAmountTendered('');
    setPaymentMethod('cash');
    setClientName('');
    setClientPhone('');
    setTransferType('bank');
    setTransactionId('');
    setSelectedCustomerId('');
    setSplitAmounts({ cash: '', card: '', transfer: '', credit: '' });
  };

  const quickAmounts = [
    total,
    Math.ceil(total / 100) * 100,
    Math.ceil(total / 500) * 500,
    Math.ceil(total / 1000) * 1000,
  ].filter((v, i, a) => a.indexOf(v) === i);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Complete Payment</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
                <div className="text-center p-4 bg-muted rounded-lg">
                  <p className="text-sm text-muted-foreground">Total Amount</p>
                  <p className="text-3xl font-bold">{formatPKR(finalTotal)}</p>
                  {(paymentMethod === 'card' || isSplitMode) && cardFee > 0 && (
                    <p className="text-xs text-muted-foreground mt-1">Includes card fee {cardFeeRate}% ({formatPKRExact(cardFee)})</p>
                  )}
                </div>

          {/* Client Info (Optional for non-credit payments) */}
          {paymentMethod !== 'credit' && (
            <div className="space-y-3 p-3 border rounded-lg bg-card">
              <Label className="text-sm font-medium">Customer Info (Optional)</Label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Input
                  placeholder="Customer Name"
                  value={clientName}
                  onChange={(e) => setClientName(e.target.value)}
                  className="h-10"
                />
                <Input
                  placeholder="Phone (optional)"
                  value={clientPhone}
                  onChange={(e) => setClientPhone(e.target.value)}
                  className="h-10"
                />
              </div>
            </div>
          )}

          <div>
            <Label className="text-sm">Payment Method</Label>
            <ToggleGroup
              type="single"
              value={paymentMethod}
              onValueChange={(v) => v && setPaymentMethod(v as PaymentMethod)}
              className="mt-2 grid grid-cols-3 sm:grid-cols-5 gap-2"
            >
              <ToggleGroupItem value="cash" className="flex-col h-auto py-3">
                <Banknote className="w-5 h-5 mb-1" />
                <span className="text-xs">Cash <kbd className="text-[10px] opacity-60">F1</kbd></span>
              </ToggleGroupItem>
              <ToggleGroupItem value="card" className="flex-col h-auto py-3">
                <CreditCard className="w-5 h-5 mb-1" />
                <span className="text-xs">Card <kbd className="text-[10px] opacity-60">F2</kbd></span>
              </ToggleGroupItem>
              <ToggleGroupItem value="transfer" className="flex-col h-auto py-3">
                <ArrowLeftRight className="w-5 h-5 mb-1" />
                <span className="text-xs">Transfer <kbd className="text-[10px] opacity-60">F3</kbd></span>
              </ToggleGroupItem>
              <ToggleGroupItem value="credit" className="flex-col h-auto py-3">
                <UserCheck className="w-5 h-5 mb-1" />
                <span className="text-xs">Credit <kbd className="text-[10px] opacity-60">F4</kbd></span>
              </ToggleGroupItem>
              <ToggleGroupItem value="split" className="flex-col h-auto py-3">
                <Layers className="w-5 h-5 mb-1" />
                <span className="text-xs">Split <kbd className="text-[10px] opacity-60">F5</kbd></span>
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          {/* Split payment: several ways of paying one bill */}
          {paymentMethod === 'split' && (
            <SplitPaymentFields
              amounts={splitAmounts}
              onAmount={(m, v) => setSplitAmounts((prev) => ({ ...prev, [m]: v }))}
              onFill={fillSplit}
              remaining={splitRemaining}
              cardFee={cardFee}
              transferType={transferType}
              onTransferType={setTransferType}
              transactionId={transactionId}
              onTransactionId={setTransactionId}
              tendered={amountTendered}
              onTendered={setAmountTendered}
              cashPart={splitCash}
              customers={customers}
              customerId={selectedCustomerId}
              onCustomer={setSelectedCustomerId}
            />
          )}

          {/* Cash Payment Options */}
          {paymentMethod === 'cash' && (
            <div className="space-y-3">
              <div>
                <Label htmlFor="tendered">Amount Tendered</Label>
                <Input
                  id="tendered"
                  type="number"
                  value={amountTendered}
                  onChange={(e) => setAmountTendered(e.target.value)}
                  onKeyDown={(e) => {
                    onScanKey(e); // a barcode scanned into this box is sent to the product search
                    // Enter on enough cash finishes the sale: no reaching for the mouse.
                    if (e.key === 'Enter' && !e.defaultPrevented && canProceed()) {
                      e.preventDefault();
                      void handleComplete();
                    }
                  }}
                  placeholder="0"
                  min="0"
                  step="1"
                  className="text-lg h-12 mt-1"
                  autoFocus
                />
              </div>

              <div className="grid grid-cols-4 gap-2">
                {quickAmounts.slice(0, 4).map((amount, i) => (
                  <Button
                    key={i}
                    variant="outline"
                    size="sm"
                    onClick={() => setAmountTendered(amount.toString())}
                  >
                    {amount >= 1000 ? `${(amount/1000).toFixed(0)}k` : amount}
                  </Button>
                ))}
              </div>

              {tendered > 0 && (
                <div className="p-3 bg-muted rounded-lg text-center">
                  <p className="text-sm text-muted-foreground">Change Due</p>
                  <p className={`text-2xl font-bold ${change >= 0 ? 'text-success' : 'text-destructive'}`}>
                    {formatPKR(Math.max(0, change))}
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Transfer Payment Options */}
          {paymentMethod === 'transfer' && (
            <div className="space-y-3 p-3 border rounded-lg bg-card">
              <Label className="text-sm font-medium">Transfer Details</Label>
              <ToggleGroup
                type="single"
                value={transferType}
                onValueChange={(v) => v && setTransferType(v as TransferType)}
                className="grid grid-cols-3 gap-2"
              >
                <ToggleGroupItem value="bank" className="flex-col h-auto py-2">
                  <Building2 className="w-4 h-4 mb-1" />
                  <span className="text-xs">Bank</span>
                </ToggleGroupItem>
                <ToggleGroupItem value="jazzcash" className="flex-col h-auto py-2 data-[state=on]:bg-red-500/20 data-[state=on]:text-red-500">
                  <Smartphone className="w-4 h-4 mb-1" />
                  <span className="text-xs">JazzCash</span>
                </ToggleGroupItem>
                <ToggleGroupItem value="easypaisa" className="flex-col h-auto py-2 data-[state=on]:bg-green-500/20 data-[state=on]:text-green-500">
                  <Smartphone className="w-4 h-4 mb-1" />
                  <span className="text-xs">Easypaisa</span>
                </ToggleGroupItem>
              </ToggleGroup>
              <div>
                <Label htmlFor="tid">Transaction ID (TID) <span className="text-destructive">*</span></Label>
                <Input
                  id="tid"
                  value={transactionId}
                  onChange={(e) => setTransactionId(e.target.value)}
                  placeholder="Enter transaction ID"
                  className="mt-1"
                />
              </div>
            </div>
          )}

          {/* Credit Payment Info */}
          {paymentMethod === 'credit' && (
            <div className="space-y-3 p-3 border border-warning/50 rounded-lg bg-warning/10">
              <div className="flex items-center justify-between">
                <p className="text-sm text-warning font-medium">⚠️ Credit Sale (Digi Khata)</p>
              </div>
              
              {customers.length > 0 && (
                <div className="space-y-2">
                  <Label className="text-sm">Select Existing Customer <span className="text-destructive">*</span></Label>
                  <CustomerPicker customers={customers} value={selectedCustomerId} onChange={setSelectedCustomerId} placeholder="Select a customer" showBalance />
                  
                  {selectedCustomerId && (
                    <div className="p-2 rounded bg-background/50 text-xs">
                      {(() => {
                        const c = getCustomerById(selectedCustomerId);
                        return c ? (
                          <div className="space-y-1">
                            <p><strong>Name:</strong> {c.name}</p>
                            <p><strong>Phone:</strong> {c.phone}</p>
                            <p><strong>Current Balance:</strong> <span className="text-red-500">Rs. {c.balance.toLocaleString()}</span></p>
                            <p><strong>After this sale:</strong> <span className="text-red-500 font-bold">Rs. {(c.balance + total).toLocaleString()}</span></p>
                            {c.creditLimit ? (
                              <p className={creditLimitProblem(c, total) ? 'text-destructive font-medium' : 'text-muted-foreground'}>
                                Credit limit: Rs. {c.creditLimit.toLocaleString()}
                                {creditLimitProblem(c, total) ? ' (over the limit)' : ''}
                              </p>
                            ) : null}
                          </div>
                        ) : null;
                      })()}
                    </div>
                  )}
                </div>
              )}

              {customers.length === 0 && (
                <div className="space-y-2">
                  <Label className="text-sm">Customer Info <span className="text-destructive">*</span></Label>
                  <Input
                    placeholder="Customer Name"
                    value={clientName}
                    onChange={(e) => setClientName(e.target.value)}
                    className="bg-background"
                  />
                  <Input
                    placeholder="Phone (optional)"
                    value={clientPhone}
                    onChange={(e) => setClientPhone(e.target.value)}
                    className="bg-background"
                  />
                  <p className="text-xs text-muted-foreground">
                    Please add customer first from the Customers page, then select that customer for credit sale.
                  </p>
                </div>
              )}

              {customers.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  Credit sales are only allowed for existing customers so Digi Khata balance updates correctly.
                </p>
              )}
            </div>
          )}

          <Button
            size="lg"
            className="w-full h-12"
            onClick={() => void handleComplete()}
            disabled={!canProceed() || isSubmitting}
          >
            {isSubmitting ? 'Processing...' : 'Complete Sale'}
          </Button>
        </div>
      </DialogContent>

      <AlertDialog open={expiredPrompt !== null} onOpenChange={(o) => !o && setExpiredPrompt(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Sell expired stock?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p>This sale uses units past their expiry date:</p>
                <ul className="list-disc pl-5 text-sm">
                  {(expiredPrompt ?? []).map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
                <p>Selling expired medicine can harm a customer. Only continue if you are sure.</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Go back</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setExpiredPrompt(null);
                void handleComplete(true);
              }}
            >
              Sell anyway
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
}
