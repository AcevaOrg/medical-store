export {};

declare global {
  interface Window {
    /** Present only inside the Electron desktop app (see electron/preload.cjs). */
    posPrinter?: {
      list(): Promise<Array<{ name: string; isDefault: boolean }>>;
      print(printerName: string, bytes: Uint8Array): Promise<void>;
    };
    /** Present only inside the Electron desktop app: writes and reads backup files. */
    posBackup?: {
      begin(kind: string): Promise<number>;
      chunk(id: number, text: string): Promise<void>;
      end(id: number): Promise<{ name: string; bytes: number }>;
      abort(id: number): Promise<void>;
      list(): Promise<Array<{ name: string; kind: string; bytes: number; modifiedAt: string }>>;
      readOpen(name: string): Promise<number>;
      readLines(id: number, max?: number): Promise<{ lines: string[]; done: boolean }>;
      readClose(id: number): Promise<void>;
      openFolder(): Promise<string>;
    };
  }
}
