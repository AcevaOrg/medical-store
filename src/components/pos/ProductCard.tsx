import { memo } from 'react';
import { ShoppingCart } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { formatPKRExact } from '@/lib/format';
import { stockLevel } from '@/lib/stockStatus';
import type { Product, ProductPack } from '@/types/pos';

interface ProductCardProps {
  product: Product;
  allowNegativeStock: boolean;
  /** Units past their expiry date (0 when none). */
  expiredUnits?: number;
  /** Must be the same function on every render, or the card redraws every time. */
  onPick: (product: Product) => void;
  /** Sells one of the product's packs (strip, box). Also a function that never changes. */
  onPickPack?: (product: Product, pack: ProductPack) => void;
}

/**
 * One product on the till. Memoized: adding to the cart, typing in the search box or a background
 * sync changes nothing here, so only a card whose own product changed (e.g. its stock after a sale)
 * is drawn again.
 */
export const ProductCard = memo(function ProductCard({ product, allowNegativeStock, expiredUnits = 0, onPick, onPickPack }: ProductCardProps) {
  const level = stockLevel(product.stockQuantity, product.lowStockThreshold);
  const isLowStock = level === 'low';
  const isOutOfStock = level === 'out';

  const packs = product.packs ?? [];

  return (
    <div className="group relative glass-card rounded-xl hover:bg-primary/5 hover:border-primary/30 transition-all duration-300 flex flex-col overflow-hidden">
    <button
      onClick={() => onPick(product)}
      disabled={isOutOfStock && !allowNegativeStock}
      className="relative p-4 text-left disabled:opacity-50 disabled:cursor-not-allowed flex flex-col flex-1 w-full"
    >
      <div className="absolute inset-0 bg-gradient-to-br from-primary/5 to-transparent opacity-0 group-hover:opacity-100 transition-opacity" />

      <div className="relative z-10 flex justify-between items-start gap-2 mb-3">
        <span className="font-mono text-[10px] text-muted-foreground/70 bg-muted/50 px-1.5 py-0.5 rounded border border-border/50 truncate max-w-[70%]">
          {product.sku}
        </span>
        {isLowStock && (
          <Badge variant="outline" className="text-warning border-warning/50 bg-warning/10 text-[10px] px-1.5 h-5">
            Low
          </Badge>
        )}
        {expiredUnits > 0 && (
          <Badge variant="destructive" className="text-[10px] px-1.5 h-5" title={`${expiredUnits} unit(s) past expiry`}>
            {expiredUnits >= product.stockQuantity ? 'Expired' : `${expiredUnits} exp`}
          </Badge>
        )}
        {isOutOfStock && (
          <Badge variant="destructive" className="text-[10px] px-1.5 h-5 shadow-lg shadow-destructive/20">
            Out
          </Badge>
        )}
      </div>

      <p className="relative z-10 font-medium text-sm break-words text-foreground/90 group-hover:text-primary transition-colors">
        {product.name}
      </p>
      <span
        className={cn(
          'relative z-10 self-start mt-1.5 text-[10px] font-bold px-1.5 py-0.5 rounded-md',
          isOutOfStock
            ? 'bg-destructive/20 text-destructive border border-destructive/30'
            : isLowStock
              ? 'bg-amber-500/20 text-amber-500 border border-amber-500/30'
              : 'bg-success/20 text-success border border-success/30'
        )}
      >
        Qty: {product.stockQuantity}
      </span>

      <div className="relative z-10 mt-auto pt-3 flex items-end justify-between">
        <p className="text-lg font-bold text-foreground tracking-tight">{formatPKRExact(product.sellingPrice)}</p>
        <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center text-primary opacity-0 group-hover:opacity-100 transform translate-y-2 group-hover:translate-y-0 transition-all duration-300">
          <ShoppingCart className="w-4 h-4" />
        </div>
      </div>
    </button>
    {packs.length > 0 && onPickPack && (
      <div className="relative z-10 flex flex-wrap gap-1 px-3 pb-3">
        {packs.map((pack) => (
          <button
            key={pack.id}
            type="button"
            onClick={() => onPickPack(product, pack)}
            disabled={product.stockQuantity < pack.unitsPerPack && !allowNegativeStock}
            className="rounded-md border border-primary/30 bg-primary/10 px-2 py-1 text-[11px] font-medium text-primary hover:bg-primary/20 disabled:opacity-40 disabled:cursor-not-allowed"
            title={`${pack.unitsPerPack} units`}
          >
            {pack.name} · {formatPKRExact(pack.price)}
          </button>
        ))}
      </div>
    )}
    </div>
  );
});
