import { createContext, useContext } from 'react';
import type { StoreContextType } from './StoreContext';

/**
 * The store, published in narrow pieces. A component that needs only the cart is redrawn when the
 * cart changes, not when a bill, a customer or the sync state does. Every function (add to cart,
 * create order...) lives in one `actions` object whose identity never changes: its methods always
 * run the newest version of the store's code, so calling one is exactly as before.
 *
 * Rule: a getter such as getOrderItems(id) reads the newest data when it is called, but it does not
 * make the component redraw when that data changes. A component that shows what a getter returns
 * must also subscribe to the data behind it (useSales for bills, useLedgers for customers...).
 *
 * useStore() still returns everything (and redraws on every change); it stays for the screens that
 * are not on the till's hot path.
 */
type T = StoreContextType;

type FunctionKeys<O> = { [K in keyof O]: O[K] extends (...args: never[]) => unknown ? K : never }[keyof O];
export type StoreActions = Pick<T, FunctionKeys<T>>;

export type CartSlice = Pick<
  T,
  | 'cart'
  | 'globalDiscount'
  | 'globalDiscountType'
  | 'cartTaxRate'
  | 'heldCarts'
  | 'calculateSubtotal'
  | 'calculateTax'
  | 'calculateTotal'
  | 'calculateRounding'
  | 'getCartTotals'
  | 'calculateItemDiscount'
  | 'calculateGlobalDiscountAmount'
>;
export type CatalogSlice = Pick<T, 'products' | 'units' | 'categories' | 'stockBatches' | 'supplierExchanges'>;
export type SalesSlice = Pick<T, 'orders' | 'orderItems' | 'orderEditLogs'>;
export type LedgersSlice = Pick<
  T,
  'customers' | 'customerTransactions' | 'customerReminders' | 'suppliers' | 'supplierPurchases' | 'supplierPaymentSchedules'
>;
export type ShiftSlice = Pick<T, 'cashShifts' | 'cashMovements' | 'currentShift'>;
export type SettingsSlice = Pick<T, 'settings'>;
export type SyncSlice = Pick<T, 'syncStatus'>;

export const CartContext = createContext<CartSlice | undefined>(undefined);
export const CatalogContext = createContext<CatalogSlice | undefined>(undefined);
export const SalesContext = createContext<SalesSlice | undefined>(undefined);
export const LedgersContext = createContext<LedgersSlice | undefined>(undefined);
export const ShiftContext = createContext<ShiftSlice | undefined>(undefined);
export const SettingsContext = createContext<SettingsSlice | undefined>(undefined);
export const SyncContext = createContext<SyncSlice | undefined>(undefined);
export const ActionsContext = createContext<StoreActions | undefined>(undefined);

function need<V>(value: V | undefined, name: string): V {
  if (!value) throw new Error(`${name} must be used within StoreProvider`);
  return value;
}

export const useCart = () => need(useContext(CartContext), 'useCart');
export const useCatalog = () => need(useContext(CatalogContext), 'useCatalog');
export const useSales = () => need(useContext(SalesContext), 'useSales');
export const useLedgers = () => need(useContext(LedgersContext), 'useLedgers');
export const useShift = () => need(useContext(ShiftContext), 'useShift');
export const useSettings = () => need(useContext(SettingsContext), 'useSettings').settings;
export const useSyncStatus = () => need(useContext(SyncContext), 'useSyncStatus').syncStatus;
export const useStoreActions = () => need(useContext(ActionsContext), 'useStoreActions');

/** Builds the never-changing actions object from a first copy of the store; calls go to `latest`. */
export function createStableActions(first: StoreContextType, latest: { current: StoreContextType }): StoreActions {
  const actions: Record<string, unknown> = {};
  for (const key of Object.keys(first) as Array<keyof T>) {
    if (typeof first[key] !== 'function') continue;
    actions[key as string] = (...args: unknown[]) =>
      (latest.current[key] as unknown as (...a: unknown[]) => unknown)(...args);
  }
  return actions as unknown as StoreActions;
}
