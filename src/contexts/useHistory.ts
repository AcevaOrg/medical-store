import { useEffect, useMemo, useState } from 'react';
import { useSales } from './storeSlices';
import {
  historyCutoff,
  loadHistoryRange,
  loadProductSales,
  type HistoryBundle,
} from '@/lib/history';
import type { Order, OrderItem } from '@/types/pos';

/*
 * Screens that look at old bills (reports, analytics, per-product figures). Memory holds only recent
 * bills; for a longer range these hooks read the rest from the local database, once per range, and
 * combine it with what memory holds (memory is newer for any bill it has).
 */

export interface HistoryResult extends HistoryBundle {
  /** True while older bills are being read; the lists meanwhile hold what memory has. */
  loading: boolean;
}

const newestFirst = (a: Order, b: Order) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0);

/** `memory` rows plus the `loaded` rows memory does not have. */
function overlay<R extends { id: string }>(memory: R[], loaded: R[]): R[] {
  if (loaded.length === 0) return memory;
  const have = new Set(memory.map((r) => r.id));
  const extra = loaded.filter((r) => !have.has(r.id));
  return extra.length === 0 ? memory : [...memory, ...extra];
}

/**
 * Bills dated from `fromIso` to `toIso` (ISO times; null = no limit), with their lines and history.
 * A range inside what memory holds costs nothing; a longer one is read once from the local database.
 */
export function useHistoryRange(fromIso: string | null, toIso: string | null = null): HistoryResult {
  const { orders, orderItems, orderEditLogs } = useSales();
  const needsDisk = fromIso === null || fromIso < historyCutoff();
  const key = `${fromIso ?? ''}|${toIso ?? ''}`;
  const [loaded, setLoaded] = useState<{ key: string; bundle: HistoryBundle } | null>(null);

  useEffect(() => {
    if (!needsDisk) return;
    let cancelled = false;
    void loadHistoryRange(fromIso, toIso)
      .then((bundle) => {
        if (!cancelled) setLoaded({ key, bundle });
      })
      .catch((error) => console.error('Could not read older bills:', error));
    return () => {
      cancelled = true;
    };
  }, [needsDisk, fromIso, toIso, key]);

  return useMemo(() => {
    if (!needsDisk) return { orders, orderItems, orderEditLogs, loading: false };
    if (!loaded || loaded.key !== key) return { orders, orderItems, orderEditLogs, loading: true };
    const merged = overlay(orders, loaded.bundle.orders);
    return {
      orders: merged === orders ? orders : [...merged].sort(newestFirst),
      orderItems: overlay(orderItems, loaded.bundle.orderItems),
      orderEditLogs: overlay(orderEditLogs, loaded.bundle.orderEditLogs),
      loading: false,
    };
  }, [needsDisk, loaded, key, orders, orderItems, orderEditLogs]);
}

/** Every bill ever (stock and supplier figures that look at all of a product's sales). */
export const useAllHistory = (): HistoryResult => useHistoryRange(null, null);

/** Lines sold of one product, from any date, with the bills they belong to. */
export function useProductSales(productId: string | null): { orders: Order[]; orderItems: OrderItem[] } {
  const { orders, orderItems } = useSales();
  const [loaded, setLoaded] = useState<{ id: string; orders: Order[]; orderItems: OrderItem[] } | null>(null);

  useEffect(() => {
    if (!productId) return;
    let cancelled = false;
    void loadProductSales(productId)
      .then((sales) => {
        if (!cancelled) setLoaded({ id: productId, ...sales });
      })
      .catch((error) => console.error('Could not read older sales:', error));
    return () => {
      cancelled = true;
    };
  }, [productId]);

  return useMemo(() => {
    const mine = orderItems.filter((i) => i.productId === productId);
    if (!loaded || loaded.id !== productId) return { orders, orderItems: mine };
    return { orders: overlay(orders, loaded.orders), orderItems: overlay(mine, loaded.orderItems) };
  }, [loaded, productId, orders, orderItems]);
}
