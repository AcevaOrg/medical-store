import { cartKey, cartUnitPrice } from '@/lib/packs';
import { useEffect, useRef } from 'react';
import { useCart, useStoreActions } from '@/contexts/storeSlices';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { CartItemRow } from '@/components/pos/CartItemRow';
import { GlobalDiscountInput } from '@/components/pos/GlobalDiscountInput';
import { TaxRateInput } from '@/components/pos/TaxRateInput';
import { formatPKR, formatPKRExact } from '@/lib/format';
import { cartItemCount } from '@/lib/quantity';
import { formatRounding } from '@/lib/orderMath';
import { ShoppingCart, Pause, Trash2, CreditCard } from 'lucide-react';
import { toast } from 'sonner';

interface CartPanelProps {
  onCheckout: () => void;
  /** Called after the sale is put on hold. */
  onHold?: () => void;
}

/** The sale in progress: its items, discounts, tax, total and pay buttons. */
export function CartPanel({ onCheckout, onHold }: CartPanelProps) {
  const {
    cart,
    calculateSubtotal,
    calculateTotal,
    calculateRounding,
    calculateGlobalDiscountAmount,
    globalDiscount,
    globalDiscountType,
  } = useCart();
  const { clearCart, holdCart } = useStoreActions();

  // Price before any discount, so the item and bill discounts show as their own lines.
  const grossSubtotal = cart.reduce((sum, item) => sum + cartUnitPrice(item) * item.quantity, 0);
  const itemDiscounts = grossSubtotal - calculateSubtotal();
  const billDiscountAmount = calculateGlobalDiscountAmount();

  // New items go to the bottom of the list, so keep the latest one in view.
  const listRef = useRef<HTMLDivElement>(null);
  const lineCount = useRef(0);
  useEffect(() => {
    const list = listRef.current;
    if (list && cart.length > lineCount.current) list.scrollTop = list.scrollHeight;
    lineCount.current = cart.length;
  }, [cart.length]);

  const handleHoldCart = () => {
    if (cart.length === 0) {
      toast.error('Cart is empty');
      return;
    }
    holdCart();
    toast.success('Cart held');
    onHold?.();
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-y-auto">
      <div ref={listRef} className="flex-1 min-h-[9rem] overflow-auto">
        {cart.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-muted-foreground p-8">
            <ShoppingCart className="w-16 h-16 mb-4 opacity-30" />
            <p className="text-lg">Cart is empty</p>
            <p className="text-sm">Add products to begin</p>
          </div>
        ) : (
          <div className="divide-y">
            {cart.map((item) => (
              <CartItemRow key={cartKey(item)} item={item} />
            ))}
          </div>
        )}
      </div>

      {cart.length > 0 && (
        <div className="p-4 border-t space-y-3 bg-muted/30">
          <GlobalDiscountInput />

          <Separator />

          <div className="space-y-2 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Subtotal</span>
              <span>{formatPKRExact(grossSubtotal)}</span>
            </div>
            {itemDiscounts > 0.005 && (
              <div className="flex justify-between text-success">
                <span>Item discounts</span>
                <span>-{formatPKRExact(itemDiscounts)}</span>
              </div>
            )}
            {billDiscountAmount > 0 && (
              <div className="flex justify-between text-success">
                <span>
                  Bill discount{globalDiscountType === 'percentage' ? ` (${Math.min(globalDiscount, 100)}%)` : ''}
                </span>
                <span>-{formatPKRExact(billDiscountAmount)}</span>
              </div>
            )}
            <TaxRateInput />
            {Math.abs(calculateRounding()) > 0.004 && (
              <div className="flex justify-between text-muted-foreground">
                <span>Rounding</span>
                <span>{formatRounding(calculateRounding())}</span>
              </div>
            )}
            <Separator />
            <div className="flex justify-between text-xl font-bold">
              <span>Total</span>
              <span>{formatPKR(calculateTotal())}</span>
            </div>
          </div>

          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={handleHoldCart}
              className="flex-1"
            >
              <Pause className="w-4 h-4 mr-1" />
              Hold
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                clearCart();
                toast.info('Cart cleared');
              }}
              className="flex-1"
            >
              <Trash2 className="w-4 h-4 mr-1" />
              Clear
            </Button>
          </div>

          <Button
            size="lg"
            className="w-full h-14 text-lg"
            onClick={onCheckout}
          >
            <CreditCard className="w-5 h-5 mr-2" />
            Pay {formatPKR(calculateTotal())}
          </Button>
        </div>
      )}
    </div>
  );
}

interface CartDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCheckout: () => void;
}

/** The cart as a slide-over, for windows too narrow to keep it beside the products. */
export function CartDrawer({ open, onOpenChange, onCheckout }: CartDrawerProps) {
  const { cart } = useCart();

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-md flex flex-col p-0">
        <SheetHeader className="p-4 border-b">
          <SheetTitle className="flex items-center gap-2">
            <ShoppingCart className="w-5 h-5" />
            Cart ({cartItemCount(cart)} items)
          </SheetTitle>
        </SheetHeader>

        <CartPanel onCheckout={onCheckout} onHold={() => onOpenChange(false)} />
      </SheetContent>
    </Sheet>
  );
}
