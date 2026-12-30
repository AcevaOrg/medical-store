import { useState } from 'react';
import { useStore } from '@/contexts/useStore';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from 'sonner';
import { useScanGuard } from '@/lib/scanGuard';
import { isValidLocalDate } from '@/lib/dates';
import { quantityProblem } from '@/lib/quantity';

interface QuickAddModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function QuickAddModal({ open, onOpenChange }: QuickAddModalProps) {
  const { products, adjustProductStock } = useStore();
  const [sku, setSku] = useState('');
  const [quantity, setQuantity] = useState('');
  const [expiry, setExpiry] = useState('');
  const [cost, setCost] = useState('');
  const [foundProduct, setFoundProduct] = useState<typeof products[0] | null>(null);

  const handleSkuChange = (value: string) => {
    setSku(value);
    const query = value.trim().toLowerCase();
    const product = query
      ? products.find(
          (p) =>
            p.sku.toLowerCase() === query ||
            (p.barcodeEnabled && !!p.barcode && p.barcode.toLowerCase() === query)
        )
      : undefined;
    setFoundProduct(product || null);
    setCost(product ? String(product.costPrice) : '');
    setExpiry('');
  };

  const onScanKey = useScanGuard(setQuantity);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!foundProduct || !quantity) return;

    const addQty = Number(quantity);
    const qtyIssue = quantityProblem(addQty, !!foundProduct.allowDecimal);
    if (qtyIssue) {
      toast.error(qtyIssue);
      return;
    }

    const unitCost = cost.trim() === '' ? foundProduct.costPrice : parseFloat(cost);
    if (!Number.isFinite(unitCost) || unitCost < 0) {
      toast.error('Invalid cost');
      return;
    }
    if (expiry && (!isValidLocalDate(expiry) || expiry < '2000-01-01')) {
      toast.error('Invalid expiry date');
      return;
    }

    // Adds to the stock as it is now, so sales made while this dialog was open are kept. The new
    // units are their own batch with the expiry and cost entered here.
    void adjustProductStock(foundProduct.id, addQty, 'Quick add', undefined, { expiryDate: expiry || undefined, unitCost });

    toast.success(`Added ${addQty} units to ${foundProduct.name}`);
    setSku('');
    setQuantity('');
    setExpiry('');
    setCost('');
    setFoundProduct(null);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Quick Add Stock</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="quick-sku">Scan or Enter SKU</Label>
            <Input
              id="quick-sku"
              value={sku}
              onChange={(e) => handleSkuChange(e.target.value)}
              placeholder="PROD-001"
              className="font-mono"
              autoFocus
            />
          </div>

          {foundProduct && (
            <div className="p-3 bg-muted rounded-lg">
              <p className="font-medium">{foundProduct.name}</p>
              <p className="text-sm text-muted-foreground">
                Current stock: {foundProduct.stockQuantity}
              </p>
            </div>
          )}

          {sku && !foundProduct && (
            <p className="text-sm text-destructive">Medicine not found</p>
          )}

          <div className="space-y-2">
            <Label htmlFor="quick-qty">Quantity to Add</Label>
            <Input
              id="quick-qty"
              type="number"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              onKeyDown={onScanKey}
              min="0"
              step={foundProduct?.allowDecimal ? 'any' : '1'}
              disabled={!foundProduct}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="quick-expiry">Expiry date</Label>
              <Input
                id="quick-expiry"
                type="date"
                value={expiry}
                onChange={(e) => setExpiry(e.target.value)}
                disabled={!foundProduct}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="quick-cost">Cost per unit</Label>
              <Input
                id="quick-cost"
                type="number"
                min="0"
                step="any"
                value={cost}
                onChange={(e) => setCost(e.target.value)}
                disabled={!foundProduct}
              />
            </div>
          </div>
          <p className="text-xs text-muted-foreground -mt-2">
            These units are saved as their own batch. Leave the expiry empty only for goods that do not expire.
          </p>

          <Button type="submit" className="w-full" disabled={!foundProduct || !quantity}>
            Add Stock
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
