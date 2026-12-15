import { cartKey, cartUnitPrice, cartUnits } from '@/lib/packs';
import { useCart, useCatalog, useSettings, useStoreActions } from '@/contexts/storeSlices';
import { useAuth } from '@/contexts/useAuth';
import { CartItem } from '@/types/pos';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Minus, Plus, X, Tag } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { useState } from 'react';
import { toast } from 'sonner';
import { Label } from '@/components/ui/label';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { formatPKRExact } from '@/lib/format';
import { lineDiscount, type DiscountType } from '@/lib/orderMath';
import { useScanGuard } from '@/lib/scanGuard';
import { parseQuantity, roundQty, stepWithinStock } from '@/lib/quantity';

interface CartItemRowProps {
  item: CartItem;
}

/** Makes the chosen discount type (Rs or %) stand out. */
const SELECTED = 'data-[state=on]:bg-primary data-[state=on]:text-primary-foreground';

/** "10%" or "Rs 5 / unit": how the discount was entered, shown next to the rupee amount. */
function discountLabel(value: number, type: DiscountType): string {
  return type === 'percentage' ? `${value}%` : `Rs ${value} / unit`;
}

export function CartItemRow({ item }: CartItemRowProps) {
  const { units, products } = useCatalog();
  const settings = useSettings();
  const { cart, calculateItemDiscount } = useCart();
  const { updateCartItem, removeFromCart, getExpiredStockIssue } = useStoreActions();
  const { isAdmin } = useAuth();
  const [discountOpen, setDiscountOpen] = useState(false);
  const [tempDiscount, setTempDiscount] = useState('');
  const [tempType, setTempType] = useState<DiscountType>(item.discountType);
  // What is being typed in the quantity box; null = show the line's quantity. Lets "0." be typed on the way to 0.5.
  const [qtyText, setQtyText] = useState<string | null>(null);

  const unitName = item.pack ? item.pack.name : units.find(u => u.id === item.product.unitId)?.name || '';
  const key = cartKey(item);
  const perPack = item.pack?.unitsPerPack ?? 1;
  const unitPrice = cartUnitPrice(item);
  const decimalOk = !!item.product.allowDecimal && !item.pack;
  const itemTotal = Math.round(unitPrice * item.quantity * 100) / 100;
  const discount = calculateItemDiscount(item);
  const finalTotal = itemTotal - discount;

  // Preview of what the popover would apply, with the same limits the bill uses.
  const typed = parseFloat(tempDiscount) || 0;
  const previewDiscount = lineDiscount(unitPrice, item.quantity, typed, tempType);
  const overLimit = tempType === 'percentage' ? typed > 100 : typed > unitPrice;

  // Raising the quantity stops at what is in stock, unless the store allows selling below zero.
  const setQuantity = (quantity: number) => {
    const stock = products.find((p) => p.id === item.product.id)?.stockQuantity ?? item.product.stockQuantity;
    // Stock is in single units, and the same product may be in the cart on other lines (units, other packs).
    const otherUnits = cart
      .filter((i) => i.product.id === item.product.id && cartKey(i) !== key)
      .reduce((sum, i) => sum + cartUnits(i), 0);
    const wantedUnits = roundQty(otherUnits + quantity * perPack);
    if (quantity > item.quantity && wantedUnits > stock && !settings.allowNegativeStock) {
      toast.error(`Only ${stock} units in stock`);
      return;
    }
    if (quantity > item.quantity) {
      // Expired stock is not sold by a cashier; an admin confirms it when paying.
      const issue = getExpiredStockIssue(item.product.id, wantedUnits);
      if (issue && !isAdmin) {
        toast.error(`Only ${issue.sellableUnits} in date (${issue.expiredUnits} expired). Ask an admin.`);
        return;
      }
    }
    updateCartItem(key, { quantity });
  };

  const handleQuantityChange = (delta: number) => {
    let step = delta;
    if (delta > 0 && decimalOk && !settings.allowNegativeStock) {
      // Goods sold by weight: add what is left when less than a full step remains.
      const stock = products.find((p) => p.id === item.product.id)?.stockQuantity ?? item.product.stockQuantity;
      const inCart = cart.filter((i) => i.product.id === item.product.id).reduce((sum, i) => sum + cartUnits(i), 0);
      step = stepWithinStock(delta, inCart, stock, true);
      if (step <= 0) {
        toast.error(`Only ${stock} units in stock`);
        return;
      }
    }
    const newQty = roundQty(item.quantity + step);
    if (newQty <= 0) {
      removeFromCart(key);
    } else {
      setQuantity(newQty);
    }
  };

  const onScanKey = useScanGuard(setTempDiscount);

  const handleOpenChange = (open: boolean) => {
    if (open) {
      // Start from what's on the line now, not what was last typed and abandoned.
      setTempType(item.discountType);
      setTempDiscount(item.discountAmount > 0 ? String(item.discountAmount) : '');
    }
    setDiscountOpen(open);
  };

  const handleApplyDiscount = () => {
    // Store the value within its limit so the bill and what was typed agree.
    const amount = Math.max(0, Math.min(typed, tempType === 'percentage' ? 100 : unitPrice));
    updateCartItem(key, {
      discountAmount: amount,
      discountType: tempType,
    });
    setDiscountOpen(false);
  };

  const handleRemoveDiscount = () => {
    updateCartItem(key, { discountAmount: 0 });
    setDiscountOpen(false);
  };

  return (
    <div className="px-4 py-3">
      <div className="flex items-start gap-2">
        <div className="flex-1 min-w-0">
          <p className="font-medium text-sm break-words">
            {item.product.name}
            {item.pack && <span className="ml-1 rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-normal text-primary">{item.pack.name}</span>}
          </p>
          <p className="text-xs text-muted-foreground font-mono">
            {item.product.sku}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6 text-muted-foreground hover:text-destructive"
          onClick={() => removeFromCart(key)}
        >
          <X className="w-4 h-4" />
        </Button>
      </div>

      <div className="flex items-center justify-between mt-2">
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon"
            className="h-8 w-8"
            onClick={() => handleQuantityChange(-1)}
          >
            <Minus className="w-3 h-3" />
          </Button>
          <Input
            value={qtyText ?? item.quantity}
            inputMode={decimalOk ? 'decimal' : 'numeric'}
            onChange={(e) => {
              const text = e.target.value;
              setQtyText(text);
              const val = parseQuantity(text, decimalOk);
              if (val !== null) setQuantity(val);
            }}
            onFocus={(e) => e.target.select()}
            onBlur={() => setQtyText(null)}
            // Enter leaves the box, so the next barcode scan isn't typed into the quantity.
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            aria-label={`Quantity of ${item.product.name}`}
            className="w-14 h-8 text-center text-sm px-1"
          />
          <Button
            variant="outline"
            size="icon"
            className="h-8 w-8"
            onClick={() => handleQuantityChange(1)}
          >
            <Plus className="w-3 h-3" />
          </Button>
          {unitName && <span className="text-xs text-muted-foreground ml-1">{unitName}</span>}
        </div>

        <div className="text-right">
          <p className="font-medium">
            {formatPKRExact(finalTotal)}
          </p>
          {discount > 0 && (
            <p className="text-xs text-muted-foreground line-through">
              {formatPKRExact(itemTotal)}
            </p>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 mt-2">
        <span className="text-xs text-muted-foreground">
          @ {formatPKRExact(unitPrice)} {item.pack ? 'per pack' : 'each'}
        </span>

        <Popover open={discountOpen} onOpenChange={handleOpenChange}>
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              className={cn(
                'h-7 text-xs ml-auto gap-1',
                discount > 0 && 'border-success/50 text-success hover:text-success'
              )}
            >
              <Tag className="w-3 h-3" />
              {discount > 0
                ? `-${formatPKRExact(discount)} (${discountLabel(item.discountAmount, item.discountType)})`
                : 'Discount'}
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-64" align="end">
            <div className="space-y-3">
              <div>
                <Label className="text-xs">Discount in</Label>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  value={tempType}
                  onValueChange={(v) => v && setTempType(v as DiscountType)}
                  className="mt-1"
                >
                  <ToggleGroupItem value="percentage" className={cn('flex-1 font-semibold', SELECTED)}>
                    % Percent
                  </ToggleGroupItem>
                  <ToggleGroupItem value="fixed" className={cn('flex-1 font-semibold', SELECTED)}>
                    Rs Rupees
                  </ToggleGroupItem>
                </ToggleGroup>
              </div>
              <div>
                <Label className="text-xs" htmlFor={`discount-${item.product.id}`}>
                  {tempType === 'percentage' ? '% off this item' : 'Rs off per unit'}
                </Label>
                <Input
                  id={`discount-${item.product.id}`}
                  type="number"
                  inputMode="decimal"
                  autoFocus
                  value={tempDiscount}
                  onChange={(e) => setTempDiscount(e.target.value)}
                  onKeyDown={(e) => {
                    onScanKey(e);
                    // A scanned barcode was taken out of the box above; it is not "apply".
                    if (e.defaultPrevented) return;
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleApplyDiscount();
                    }
                  }}
                  min="0"
                  max={tempType === 'percentage' ? 100 : unitPrice}
                  step="any"
                  placeholder="0"
                  className="mt-1"
                />
                {overLimit && (
                  <p className="text-xs text-warning mt-1">
                    {tempType === 'percentage'
                      ? 'Max is 100%. 100% will be applied.'
                      : `Max is the price, ${formatPKRExact(unitPrice)}. That will be applied.`}
                  </p>
                )}
              </div>
              <div className="rounded-md bg-muted/50 p-2 text-xs space-y-1">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Discount</span>
                  <span className="text-success font-medium">-{formatPKRExact(previewDiscount)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Item total</span>
                  <span className="font-medium">{formatPKRExact(itemTotal - previewDiscount)}</span>
                </div>
              </div>
              <div className="flex gap-2">
                {discount > 0 && (
                  <Button size="sm" variant="outline" className="flex-1" onClick={handleRemoveDiscount}>
                    Remove
                  </Button>
                )}
                <Button size="sm" className="flex-1" onClick={handleApplyDiscount}>
                  Apply
                </Button>
              </div>
            </div>
          </PopoverContent>
        </Popover>
      </div>
    </div>
  );
}
