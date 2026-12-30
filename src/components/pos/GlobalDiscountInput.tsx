import { useEffect, useState } from 'react';
import { useCart, useStoreActions } from '@/contexts/storeSlices';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';
import { formatPKRExact } from '@/lib/format';
import type { DiscountType } from '@/lib/orderMath';
import { useScanGuard } from '@/lib/scanGuard';

/** Makes the chosen discount type (Rs or %) stand out. */
const SELECTED = 'data-[state=on]:bg-primary data-[state=on]:text-primary-foreground';

/** Discount on the whole bill, after item discounts, in percent or rupees. */
export function GlobalDiscountInput() {
  const { globalDiscount, globalDiscountType, calculateSubtotal } = useCart();
  const { setGlobalDiscount } = useStoreActions();
  const [inputValue, setInputValue] = useState(globalDiscount > 0 ? String(globalDiscount) : '');

  // Follow the store when the discount changes from outside this box (a held bill recalled, the
  // cart cleared), but leave half-typed input such as "5." alone.
  useEffect(() => {
    setInputValue((current) =>
      (parseFloat(current) || 0) === globalDiscount ? current : globalDiscount > 0 ? String(globalDiscount) : ''
    );
  }, [globalDiscount]);

  const subtotal = calculateSubtotal();
  const typed = parseFloat(inputValue) || 0;
  const overLimit = globalDiscountType === 'percentage' ? typed > 100 : typed > subtotal;

  const handleValueChange = (value: string) => {
    setInputValue(value);
    setGlobalDiscount(Math.max(0, parseFloat(value) || 0), globalDiscountType);
  };

  const onScanKey = useScanGuard(handleValueChange);

  const handleTypeChange = (type: string) => {
    if (type) {
      setGlobalDiscount(globalDiscount, type as DiscountType);
    }
  };

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <Label htmlFor="bill-discount" className="text-sm whitespace-nowrap">
          Bill Discount
        </Label>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={globalDiscountType}
          onValueChange={handleTypeChange}
        >
          <ToggleGroupItem value="percentage" aria-label="Discount in percent" className={cn('h-8 px-3 font-semibold', SELECTED)}>
            %
          </ToggleGroupItem>
          <ToggleGroupItem value="fixed" aria-label="Discount in rupees" className={cn('h-8 px-3 font-semibold', SELECTED)}>
            Rs
          </ToggleGroupItem>
        </ToggleGroup>
        <Input
          id="bill-discount"
          type="number"
          inputMode="decimal"
          value={inputValue}
          onChange={(e) => handleValueChange(e.target.value)}
          onKeyDown={onScanKey}
          min="0"
          max={globalDiscountType === 'percentage' ? 100 : subtotal}
          step="any"
          placeholder={globalDiscountType === 'percentage' ? '0 %' : 'Rs 0'}
          className="h-8 w-24 ml-auto text-sm"
        />
      </div>
      {overLimit && (
        <p className="text-xs text-warning">
          {globalDiscountType === 'percentage'
            ? 'Max is 100%. 100% will be applied.'
            : `Max is the bill amount, ${formatPKRExact(subtotal)}. That will be applied.`}
        </p>
      )}
    </div>
  );
}
