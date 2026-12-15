import { useEffect, useState } from 'react';
import { useCart, useSettings, useStoreActions } from '@/contexts/storeSlices';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { formatPKRExact } from '@/lib/format';
import { useScanGuard } from '@/lib/scanGuard';

/**
 * Tax line of the cart with the tax % editable for this bill only. Starts at the store's tax rate
 * (Settings) and goes back to it when the cart is cleared or the sale is completed.
 */
export function TaxRateInput() {
  const { cartTaxRate, calculateTax } = useCart();
  const { setCartTaxRate } = useStoreActions();
  const settings = useSettings();
  const [inputValue, setInputValue] = useState(String(cartTaxRate));

  // Follow the store when the rate changes from outside this box (a held bill recalled, the cart
  // cleared, Settings changed), but leave half-typed input such as "7." alone.
  useEffect(() => {
    setInputValue((current) => ((parseFloat(current) || 0) === cartTaxRate ? current : String(cartTaxRate)));
  }, [cartTaxRate]);

  const typed = parseFloat(inputValue);
  const overLimit = typed > 100;
  const changed = cartTaxRate !== settings.taxRate;

  const handleChange = (value: string) => {
    setInputValue(value);
    // A cleared box means no tax on this bill until something is typed.
    setCartTaxRate(parseFloat(value) || 0);
  };

  const onScanKey = useScanGuard(handleChange);

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Label htmlFor="bill-tax" className="text-sm font-normal text-muted-foreground">
            Tax
          </Label>
          <Input
            id="bill-tax"
            type="number"
            inputMode="decimal"
            value={inputValue}
            onChange={(e) => handleChange(e.target.value)}
            onKeyDown={onScanKey}
            onBlur={() => {
              if (inputValue.trim() === '') setInputValue(String(cartTaxRate));
            }}
            min="0"
            max="100"
            step="any"
            aria-label="Tax percent for this bill"
            className="h-8 w-20 text-sm"
          />
          <span className="text-sm text-muted-foreground">%</span>
          {changed && (
            <button
              type="button"
              className="text-xs text-primary hover:underline"
              onClick={() => setCartTaxRate(null)}
            >
              Reset to {settings.taxRate}%
            </button>
          )}
        </div>
        <span>{formatPKRExact(calculateTax())}</span>
      </div>
      {overLimit && <p className="text-xs text-warning">Max is 100%. 100% will be applied.</p>}
    </div>
  );
}
