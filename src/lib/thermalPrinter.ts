import { amountPaidBy } from '@/lib/payments';
import type { Order, OrderItem } from '@/types/pos';
import { logoToRaster } from '@/lib/escposLogo';
import {
  DRAWER_KICK,
  buildReceiptBytes,
  type ReceiptExtras,
  buildTestPageBytes,
  type PaperColumns,
  type ReceiptStoreSettings,
} from '@/lib/escposReceipt';

export interface ThermalPrinterConfig {
  /** Windows print queue name. Empty means direct printing is off. */
  printerName: string;
  columns: PaperColumns;
  /** Open the cash drawer (wired to the printer) when a cash bill is printed. */
  openDrawer: boolean;
  /** Print the store logo at the top of receipts. */
  printLogo: boolean;
}

export interface InstalledPrinter {
  name: string;
  isDefault: boolean;
}

// Stored on this computer only: each till has its own printer.
const STORAGE_KEY = 'pos.thermalPrinter';
const DEFAULT_CONFIG: ThermalPrinterConfig = { printerName: '', columns: 48, openDrawer: false, printLogo: false };

export function getThermalPrinterConfig(): ThermalPrinterConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CONFIG };
    const parsed = JSON.parse(raw);
    const columns = [32, 42, 48].includes(parsed?.columns) ? parsed.columns : DEFAULT_CONFIG.columns;
    return {
      printerName: typeof parsed?.printerName === 'string' ? parsed.printerName : '',
      columns,
      openDrawer: parsed?.openDrawer === true,
      printLogo: parsed?.printLogo === true,
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveThermalPrinterConfig(config: ThermalPrinterConfig) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    /* storage unavailable: the setting just won't persist */
  }
}

/** True only inside the desktop app, where the printer bridge exists. */
export function isThermalPrinterAvailable(): boolean {
  return typeof window !== 'undefined' && !!window.posPrinter;
}

export async function listInstalledPrinters(): Promise<InstalledPrinter[]> {
  if (!window.posPrinter) return [];
  return window.posPrinter.list();
}

/** Prints through the configured thermal printer. Throws if it isn't set up or the job fails. */
export async function printReceiptDirect(
  order: Order,
  items: OrderItem[],
  settings: ReceiptStoreSettings
): Promise<void> {
  const config = getThermalPrinterConfig();
  if (!window.posPrinter || !config.printerName) throw new Error('Thermal printer is not set up');
  const extras: ReceiptExtras = {};
  if (config.printLogo && settings.logo) {
    try {
      extras.logo = await logoToRaster(settings.logo, Math.min(config.columns * 8, 384));
    } catch (error) {
      console.warn('Receipt printed without the logo:', error); // a bad logo must never stop a receipt
    }
  }
  // Only for a bill just made: printing an old bill again must not pop the drawer open.
  const justMade = Date.now() - Date.parse(order.createdAt) < 10 * 60 * 1000;
  if (config.openDrawer && amountPaidBy(order, 'cash') > 0 && order.status !== 'refunded' && justMade) {
    extras.openDrawer = true;
  }
  await window.posPrinter.print(config.printerName, buildReceiptBytes(order, items, settings, config.columns, extras));
}

/** Opens the cash drawer without printing a receipt (for testing the connection). */
export async function openCashDrawer(config: ThermalPrinterConfig): Promise<void> {
  if (!window.posPrinter || !config.printerName) throw new Error('Choose a printer first');
  await window.posPrinter.print(config.printerName, new Uint8Array(DRAWER_KICK));
}

export async function printTestPage(storeName: string, config: ThermalPrinterConfig): Promise<void> {
  if (!window.posPrinter || !config.printerName) throw new Error('Choose a printer first');
  await window.posPrinter.print(config.printerName, buildTestPageBytes(storeName, config.printerName, config.columns));
}
