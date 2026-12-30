import { useMemo, useState } from 'react';
import { useStore } from '@/contexts/useStore';
import { useAllHistory } from '@/contexts/useHistory';
import { useAuth } from '@/contexts/useAuth';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { buildSupplierProductStats } from '@/lib/supplierStock';
import { formatPKR } from '@/lib/format';

/** What each supplier has delivered, and what it has earned. */
export function SupplierProducts() {
  const { products, categories, suppliers, stockBatches } = useStore();
  // Sold figures cover every bill ever, so this reads the whole saved history.
  const { orders, orderItems } = useAllHistory();
  const { isAdmin } = useAuth();
  const [supplierId, setSupplierId] = useState('');
  const [search, setSearch] = useState('');
  const selected = suppliers.find((s) => s.id === supplierId) || suppliers[0];

  const stats = useMemo(
    () => buildSupplierProductStats({ products, categories, suppliers, stockBatches, orders, orderItems }),
    [products, categories, suppliers, stockBatches, orders, orderItems]
  );

  const query = search.trim().toLowerCase();
  const rows = stats.filter((s) => s.supplierKey === selected?.id && s.productName.toLowerCase().includes(query));
  const total = (value: (row: (typeof rows)[number]) => number) => Math.round(rows.reduce((sum, r) => sum + value(r), 0) * 100) / 100;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Products by supplier</CardTitle>
        <CardDescription>Stock received from a supplier, what is left of it and what it has sold, over all time</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {!selected ? (
          <p className="text-sm text-muted-foreground py-6 text-center">Add a supplier first.</p>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              <Select value={selected.id} onValueChange={setSupplierId}>
                <SelectTrigger className="w-64" aria-label="Supplier">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {suppliers.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input className="max-w-xs" placeholder="Search product" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <div className="border rounded-md overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Product</TableHead>
                    <TableHead className="text-right">Received</TableHead>
                    <TableHead className="text-right">In stock</TableHead>
                    <TableHead className="text-right">Sold</TableHead>
                    <TableHead className="text-right">Avg cost</TableHead>
                    {isAdmin && (
                      <>
                        <TableHead className="text-right">Sales</TableHead>
                        <TableHead className="text-right">Profit</TableHead>
                        <TableHead className="text-right">Margin</TableHead>
                      </>
                    )}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={isAdmin ? 8 : 5} className="text-center py-8 text-muted-foreground">
                        No stock received from this supplier
                      </TableCell>
                    </TableRow>
                  ) : (
                    rows.map((r) => (
                      <TableRow key={r.key}>
                        <TableCell className="font-medium">{r.productName}</TableCell>
                        <TableCell className="text-right">{r.received}</TableCell>
                        <TableCell className="text-right">{r.inStock}</TableCell>
                        <TableCell className="text-right">{r.sold}</TableCell>
                        <TableCell className="text-right">{r.avgCost === null ? '-' : formatPKR(r.avgCost)}</TableCell>
                        {isAdmin && (
                          <>
                            <TableCell className="text-right">{formatPKR(r.sales)}</TableCell>
                            <TableCell className="text-right">{formatPKR(r.profit)}</TableCell>
                            <TableCell className="text-right">{r.margin}%</TableCell>
                          </>
                        )}
                      </TableRow>
                    ))
                  )}
                </TableBody>
                {rows.length > 0 && (
                  <TableFooter>
                    <TableRow>
                      <TableCell>Total</TableCell>
                      <TableCell className="text-right">{total((r) => r.received)}</TableCell>
                      <TableCell className="text-right">{total((r) => r.inStock)}</TableCell>
                      <TableCell className="text-right">{total((r) => r.sold)}</TableCell>
                      <TableCell />
                      {isAdmin && (
                        <>
                          <TableCell className="text-right">{formatPKR(total((r) => r.sales))}</TableCell>
                          <TableCell className="text-right">{formatPKR(total((r) => r.profit))}</TableCell>
                          <TableCell />
                        </>
                      )}
                    </TableRow>
                  </TableFooter>
                )}
              </Table>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
