import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { ProductPack } from '@/types/pos';

const newId = () => `pack-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

interface Props {
  packs: ProductPack[];
  onChange: (packs: ProductPack[]) => void;
  /** The price of one single unit, shown beside each pack as a hint. */
  unitPrice: number;
}

/** Edits the ways a product is also sold: a strip of 10, a box of 100, each with its own price. */
export function PackEditor({ packs, onChange, unitPrice }: Props) {
  const set = (id: string, patch: Partial<ProductPack>) => onChange(packs.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <div className="flex items-center justify-between">
        <div>
          <Label className="text-sm font-medium">Pack sizes (optional)</Label>
          <p className="text-xs text-muted-foreground">
            Sell a strip or box at its own price. Stock stays counted in single units; a pack takes its units off stock.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onChange([...packs, { id: newId(), name: '', unitsPerPack: 10, price: 0 }])}
        >
          <Plus className="mr-1 h-4 w-4" />
          Add pack
        </Button>
      </div>
      {packs.map((p) => (
        <div key={p.id} className="grid grid-cols-[1fr_5rem_6rem_1fr_auto] items-end gap-2">
          <div>
            <Label className="text-[11px]">Name</Label>
            <Input value={p.name} onChange={(e) => set(p.id, { name: e.target.value })} placeholder="Strip of 10" className="h-9" />
          </div>
          <div>
            <Label className="text-[11px]">Units</Label>
            <Input
              type="number"
              min="2"
              step="1"
              value={p.unitsPerPack || ''}
              onChange={(e) => set(p.id, { unitsPerPack: Math.floor(Number(e.target.value)) || 0 })}
              className="h-9"
            />
          </div>
          <div>
            <Label className="text-[11px]">Pack price</Label>
            <Input
              type="number"
              min="0"
              step="any"
              value={p.price || ''}
              onChange={(e) => set(p.id, { price: Number(e.target.value) || 0 })}
              className="h-9"
            />
            {unitPrice > 0 && p.unitsPerPack >= 2 && (
              <p className="mt-0.5 text-[10px] text-muted-foreground">units alone: {(unitPrice * p.unitsPerPack).toLocaleString()}</p>
            )}
          </div>
          <div>
            <Label className="text-[11px]">Barcode (optional)</Label>
            <Input value={p.barcode ?? ''} onChange={(e) => set(p.id, { barcode: e.target.value })} className="h-9 font-mono" />
          </div>
          <Button type="button" variant="ghost" size="icon" className="h-9 w-9" onClick={() => onChange(packs.filter((x) => x.id !== p.id))}>
            <Trash2 className="h-4 w-4 text-destructive" />
          </Button>
        </div>
      ))}
    </div>
  );
}
