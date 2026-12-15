import { useEffect, useRef } from 'react';
import { useAuth } from '@/contexts/useAuth';
import { useCart } from '@/contexts/storeSlices';
import { backupsAvailable, isBackupDue, runBackup } from '@/lib/backup';

const cartEmptyRef = { current: true };

/**
 * Makes the daily backup in the background: about two minutes after start, then every 10 minutes
 * it checks whether the last one is a day old. It waits while a sale is in progress.
 */
export function AutoBackup() {
  const { user } = useAuth();
  const { cart } = useCart();
  const busyRef = useRef(false);
  cartEmptyRef.current = cart.length === 0;

  useEffect(() => {
    if (!user || !backupsAvailable()) return;
    const tick = () => {
      if (busyRef.current || !cartEmptyRef.current || !isBackupDue()) return;
      busyRef.current = true;
      const start = () =>
        runBackup('daily')
          .catch((e) => console.error('Daily backup failed:', e))
          .finally(() => {
            busyRef.current = false;
          });
      if ('requestIdleCallback' in window) window.requestIdleCallback(start, { timeout: 30_000 });
      else setTimeout(start, 0);
    };
    const first = setTimeout(tick, 2 * 60 * 1000);
    const every = setInterval(tick, 10 * 60 * 1000);
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
  }, [user]);

  return null;
}
