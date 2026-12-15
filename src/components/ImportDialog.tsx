import { useMemo, useRef, useState } from 'react';
import { Upload, Download, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useCatalog, useLedgers, useStoreActions } from '@/contexts/storeSlices';
import {
  CUSTOMER_TEMPLATE,
  PRODUCT_TEMPLATE,
  parseCsv,
  planCustomerImport,
  planProductImport,
  type ImportProblem,
} from '@/lib/csvImport';

type Kind = 'products' | 'customers';

const downloadText = (fileName: string, text: string) => {
  const blob = new Blob(['\uFEFF' + text], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const SHOWN = 30;

function ProblemList({ title, items, tone }: { title: string; items: ImportProblem[]; tone: 'error' | 'warn' }) {
  if (items.length === 0) return null;
  return (
    <div className="space-y-1">
      <p className={`text-sm font-medium ${tone === 'error' ? 'text-destructive' : 'text-yellow-600 dark:text-yellow-400'}`}>
        {title} ({items.length})
      </p>
      <ScrollArea className="max-h-32 rounded border border-border/50">
        <ul className="p-2 text-xs space-y-0.5">
          {items.slice(0, SHOWN).map((p, i) => (
            <li key={i}>
              <span className="text-muted-foreground">Line {p.line}:</span> {p.message}
            </li>
          ))}
          {items.length > SHOWN && <li className="text-muted-foreground">…and {items.length - SHOWN} more</li>}
        </ul>
      </ScrollArea>
    </div>
  );
}

/**
 * Bulk import from a CSV file: pick the file, see what will be added and what is wrong (nothing is
 * saved yet), then import the good rows in one go. Bad rows are listed with their line number and
 * skipped, so the sheet can be fixed and the same file imported again (rows already added are
 * recognised and skipped).
 */
export function ImportDialog({ kind, open, onOpenChange }: { kind: Kind; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { products, categories, units } = useCatalog();
  const { customers } = useLedgers();
  const { importProducts, importCustomers } = useStoreActions();
  const fileRef = useRef<HTMLInputElement>(null);
  const [table, setTable] = useState<string[][] | null>(null);
  const [fileName, setFileName] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [unitId, setUnitId] = useState('');
  const [busy, setBusy] = useState(false);

  const defaultCategory = categoryId || categories[0]?.id || '';
  const defaultUnit = unitId || units[0]?.id || '';

  const plan = useMemo(() => {
    if (!table) return null;
    if (kind === 'products') {
      return planProductImport(table, {
        existingSkus: products.map((p) => p.sku),
        existingBarcodes: products.map((p) => p.barcode || ''),
        categories,
        units,
        defaultCategoryId: defaultCategory,
        defaultUnitId: defaultUnit,
      });
    }
    return planCustomerImport(table, customers.map((c) => c.phone));
  }, [table, kind, products, customers, categories, units, defaultCategory, defaultUnit]);

  const reset = () => {
    setTable(null);
    setFileName('');
    if (fileRef.current) fileRef.current.value = '';
  };

  const close = (next: boolean) => {
    if (!next) reset();
    onOpenChange(next);
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      toast.error('That file is too large (over 10 MB). Split it into smaller files.');
      return;
    }
    try {
      const text = await file.text();
      setTable(parseCsv(text));
      setFileName(file.name);
    } catch {
      toast.error('Could not read that file.');
    }
  };

  const noun = kind === 'products' ? 'product' : 'customer';
  const rowCount = plan?.rows.length ?? 0;
  const canImport = !!plan && !plan.fatal && rowCount > 0 && !busy && (kind !== 'products' || (!!defaultCategory && !!defaultUnit));

  const run = () => {
    if (!plan || !canImport) return;
    setBusy(true);
    try {
      const added =
        kind === 'products'
          ? importProducts(plan.rows as Parameters<typeof importProducts>[0])
          : importCustomers(plan.rows as Parameters<typeof importCustomers>[0]);
      toast.success(`${added} ${noun}${added === 1 ? '' : 's'} imported`);
      close(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import {kind} from a file</DialogTitle>
          <DialogDescription>
            Save your spreadsheet as CSV (File → Save As → CSV) with column titles in the first row. You can check everything below
            before anything is saved.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(e) => void onFile(e.target.files?.[0])}
            />
            <Button variant="outline" className="gap-2" onClick={() => fileRef.current?.click()}>
              <Upload className="h-4 w-4" />
              Choose CSV file
            </Button>
            <Button
              variant="ghost"
              className="gap-2"
              onClick={() =>
                kind === 'products'
                  ? downloadText('products-template.csv', PRODUCT_TEMPLATE)
                  : downloadText('customers-template.csv', CUSTOMER_TEMPLATE)
              }
            >
              <Download className="h-4 w-4" />
              Download template
            </Button>
            {fileName && <span className="text-sm text-muted-foreground">{fileName}</span>}
          </div>

          {kind === 'products' && (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label className="text-xs">Category when the file has none (or an unknown one)</Label>
                <Select value={defaultCategory} onValueChange={setCategoryId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Category" />
                  </SelectTrigger>
                  <SelectContent>
                    {categories.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Unit when the file has none (or an unknown one)</Label>
                <Select value={defaultUnit} onValueChange={setUnitId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Unit" />
                  </SelectTrigger>
                  <SelectContent>
                    {units.map((u) => (
                      <SelectItem key={u.id} value={u.id}>
                        {u.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}

          {plan?.fatal && (
            <div className="flex gap-2 rounded border border-destructive/40 bg-destructive/10 p-3 text-sm">
              <AlertTriangle className="h-4 w-4 shrink-0 text-destructive mt-0.5" />
              {plan.fatal}
            </div>
          )}

          {plan && !plan.fatal && (
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-sm">
                <CheckCircle2 className="h-4 w-4 text-green-600" />
                <span>
                  <strong>{rowCount}</strong> {noun}
                  {rowCount === 1 ? '' : 's'} ready to import
                  {plan.problems.length > 0 && (
                    <>
                      , <strong className="text-destructive">{plan.problems.length}</strong> row{plan.problems.length === 1 ? '' : 's'} skipped
                    </>
                  )}
                </span>
              </div>
              <ProblemList title="Skipped rows" items={plan.problems} tone="error" />
              <ProblemList title="Notes" items={plan.warnings} tone="warn" />
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => close(false)}>
            Cancel
          </Button>
          <Button onClick={run} disabled={!canImport}>
            Import {rowCount > 0 ? rowCount : ''} {noun}
            {rowCount === 1 ? '' : 's'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
