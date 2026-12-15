import { useCallback, useRef, type KeyboardEvent } from 'react';
import { toast } from 'sonner';

/*
 * A barcode scanner is a keyboard that types a whole code in a few milliseconds and presses Enter.
 * If focus is in a number box (discount, tax, cash received, quantity) the code lands there and
 * becomes a huge discount or a payment. This recognises a scan - six or more digits typed one
 * right after the other, then Enter - takes it out of the box and offers it to the till's search.
 */

/** Digits typed less than this many ms apart count as one burst (people type slower than this). */
export const BURST_GAP_MS = 50;
/** A burst needs at least this many digits to be a scan. */
export const MIN_SCAN_DIGITS = 6;
/** Enter must come this soon after the last digit. */
export const ENTER_WITHIN_MS = 100;

export const SCAN_EVENT = 'pos:scan';

export interface ScanEventDetail {
  code: string;
  /** Set by the listener that took the scan. */
  handled: boolean;
}

/**
 * Tracks key presses of one input. Pure (time is passed in) so it can be tested.
 * `feed` returns the scanned code when this key (Enter) completes a scan, with the box's text from
 * before the burst started so the caller can put it back.
 */
export function createScanDetector() {
  let digits = '';
  let last = 0;
  let before = '';
  return {
    feed(key: string, now: number, currentValue: string): { code: string; before: string } | null {
      if (/^[0-9]$/.test(key)) {
        if (digits === '' || now - last > BURST_GAP_MS) {
          digits = '';
          before = currentValue;
        }
        digits += key;
        last = now;
        return null;
      }
      if (key === 'Enter') {
        const isScan = digits.length >= MIN_SCAN_DIGITS && now - last <= ENTER_WITHIN_MS;
        const result = isScan ? { code: digits, before } : null;
        digits = '';
        return result;
      }
      // Shift/Control/etc. don't end a burst; anything else does.
      if (key !== 'Shift' && key !== 'Control' && key !== 'Alt' && key !== 'Meta') digits = '';
      return null;
    },
  };
}

/**
 * Key handler for a number box. `restore` puts the box's text back to what it was before the scan.
 * The scan goes to the till's search when the till is free to take it; otherwise it is dropped
 * with a message (never left in the box).
 */
export function useScanGuard(restore: (value: string) => void) {
  const detector = useRef(createScanDetector());
  return useCallback(
    (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const found = detector.current.feed(e.key, performance.now(), e.currentTarget.value);
      if (!found) return;
      e.preventDefault();
      e.stopPropagation();
      restore(found.before);
      const detail: ScanEventDetail = { code: found.code, handled: false };
      window.dispatchEvent(new CustomEvent<ScanEventDetail>(SCAN_EVENT, { detail }));
      if (!detail.handled) toast.info('A barcode was scanned into a number box and ignored.');
    },
    [restore]
  );
}
