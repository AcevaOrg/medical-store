import { useEffect, useState } from 'react';
import { KeyRound, Loader2, Power, PowerOff, RefreshCw } from 'lucide-react';
import { supabase, CLOUD_URL } from '@/lib/supabase';
import { useAuth } from '@/contexts/useAuth';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

// ============================================================
// System ON / OFF panel (hidden; opened from any screen with Ctrl + Shift + F12
// or Ctrl + Shift + Alt + L). Lets the vendor turn the whole system on or off
// with a password. The password is checked in the database by
// vendor_set_app_enabled() / vendor_change_password() (APP_KILL_SWITCH.sql,
// sections 4-5); the app itself never knows it, so finding this panel gives
// the client nothing.
// ============================================================

// Same connection as the rest of the app: a store code or the address built in from .env.
const IS_LOCAL_MODE = !CLOUD_URL;
const MIN_PASSWORD_LENGTH = 6;

type Status = { isEnabled: boolean; message: string; updatedAt: string | null };
type Busy = null | 'check' | 'off' | 'on' | 'change';

type RpcFailure = { ok: false; error: string };
type SwitchResult = { ok: true; is_enabled: boolean; message: string | null; updated_at: string | null } | RpcFailure;
type ChangeResult = { ok: true } | RpcFailure;

const ERROR_TEXT: Record<string, string> = {
  wrong_password: 'Wrong password.',
  locked: 'Too many wrong tries. The panel is locked for 15 minutes. You can still turn the system on or off from the Supabase dashboard.',
  not_configured: 'No password set yet. Write your password in step 5 of APP_KILL_SWITCH.sql and run it in the Supabase SQL Editor.',
  too_short: `The new password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
};

function describeRequestError(err: { code?: string; message?: string } | null | undefined): string {
  const text = err?.message || String(err ?? '');
  if (err?.code === 'PGRST202' || /could not find the function/i.test(text)) {
    return 'The ON / OFF system is not installed in this database. Run APP_KILL_SWITCH.sql in the Supabase SQL Editor first.';
  }
  if (/fetch|network|timed out|abort/i.test(text)) {
    return 'Cannot reach the server. Turning the system on or off needs internet.';
  }
  return text || 'Something went wrong. Please try again.';
}

/**
 * Mounted once for the whole app: listens for the hidden shortcut on every screen (login, POS,
 * anywhere) and opens the panel. Ctrl + Shift + Alt + L is there for laptops where F12
 * needs the Fn key or does something else.
 */
export function VendorControlHotkey() {
  const { refreshAppStatus } = useAuth();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.ctrlKey || !e.shiftKey) return;
      const isF12 = e.key === 'F12' || e.code === 'F12';
      const isAltL = e.altKey && e.code === 'KeyL';
      if (!isF12 && !isAltL) return;
      // Captured first and stopped here, so screens with their own F12 shortcut (POS "Pay") don't also react.
      e.preventDefault();
      e.stopPropagation();
      setOpen(true);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  return <VendorControlDialog open={open} onOpenChange={setOpen} onChanged={() => { void refreshAppStatus(); }} />;
}

interface VendorControlDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after the system was turned on or off, so the screen can follow straight away. */
  onChanged?: () => void;
}

export function VendorControlDialog({ open, onOpenChange, onChanged }: VendorControlDialogProps) {
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState<Busy>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [changing, setChanging] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  // Forget everything typed here as soon as the panel closes.
  useEffect(() => {
    if (!open) {
      setPassword('');
      setMessage('');
      setStatus(null);
      setError('');
      setNotice('');
      setBusy(null);
      setChanging(false);
      setNewPassword('');
      setConfirmPassword('');
    }
  }, [open]);

  const runSwitch = async (action: 'check' | 'off' | 'on') => {
    if (!password) {
      setError('Enter the password.');
      return;
    }
    setBusy(action);
    setError('');
    setNotice('');
    try {
      const { data, error: rpcError } = await supabase.rpc('vendor_set_app_enabled', {
        p_password: password,
        p_enabled: action === 'check' ? null : action === 'on',
        p_message: action === 'off' && message.trim() ? message.trim() : null,
      });
      if (rpcError) {
        setError(describeRequestError(rpcError));
        return;
      }
      const result = data as SwitchResult;
      if (!result?.ok) {
        const code = (result as RpcFailure | null)?.error || 'unknown';
        setError(ERROR_TEXT[code] || `Could not change the system (${code}).`);
        return;
      }
      setStatus({ isEnabled: result.is_enabled, message: result.message || '', updatedAt: result.updated_at });
      if (action !== 'check') onChanged?.();
    } catch (err) {
      setError(describeRequestError(err as { message?: string }));
    } finally {
      setBusy(null);
    }
  };

  const changePassword = async () => {
    setError('');
    setNotice('');
    if (!password) {
      setError('Enter your current password in the Password box first.');
      return;
    }
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setError(ERROR_TEXT.too_short);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('The two new passwords do not match.');
      return;
    }
    setBusy('change');
    try {
      const { data, error: rpcError } = await supabase.rpc('vendor_change_password', {
        p_password: password,
        p_new_password: newPassword,
      });
      if (rpcError) {
        setError(describeRequestError(rpcError));
        return;
      }
      const result = data as ChangeResult;
      if (!result?.ok) {
        const code = (result as RpcFailure | null)?.error || 'unknown';
        setError(ERROR_TEXT[code] || `Could not change the password (${code}).`);
        return;
      }
      setPassword(newPassword);
      setNewPassword('');
      setConfirmPassword('');
      setChanging(false);
      setNotice('Password changed. Use the new password from now on.');
    } catch (err) {
      setError(describeRequestError(err as { message?: string }));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>System ON / OFF</DialogTitle>
          <DialogDescription>
            Turn the system off or on for every user and every PC. Turning it off keeps all data safe; turning it on
            brings everything back as it was.
          </DialogDescription>
        </DialogHeader>

        {IS_LOCAL_MODE ? (
          <p className="text-sm text-muted-foreground">
            This copy is running in local mode (no Supabase settings were built in), so there is no ON / OFF system.
          </p>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void runSwitch('check');
            }}
          >
            <div className="space-y-2">
              <Label htmlFor="vendor-password">Password</Label>
              <Input
                id="vendor-password"
                type="password"
                autoComplete="off"
                autoFocus
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>

            {!changing && (
              <div className="space-y-2">
                <Label htmlFor="vendor-message">Message shown while OFF (optional)</Label>
                <Textarea
                  id="vendor-message"
                  rows={2}
                  placeholder="Leave empty to keep the current message"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                />
              </div>
            )}

            {error && <p className="text-sm text-destructive">{error}</p>}
            {notice && <p className="text-sm text-emerald-600 dark:text-emerald-400">{notice}</p>}

            {status && !changing && (
              <div
                className={`rounded-md border p-3 text-sm ${
                  status.isEnabled
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-destructive/40 bg-destructive/10 text-destructive'
                }`}
              >
                <div className="font-semibold">
                  {status.isEnabled ? 'System is ON: users can log in.' : 'System is OFF: nobody can log in.'}
                </div>
                {!status.isEnabled && status.message && <div className="mt-1">Message: {status.message}</div>}
                {status.updatedAt && (
                  <div className="mt-1 opacity-70">Last changed: {new Date(status.updatedAt).toLocaleString()}</div>
                )}
              </div>
            )}

            {changing ? (
              <div className="space-y-3 rounded-md border p-3">
                <div className="space-y-2">
                  <Label htmlFor="vendor-new-password">New password</Label>
                  <Input
                    id="vendor-new-password"
                    type="password"
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="vendor-confirm-password">Type the new password again</Label>
                  <Input
                    id="vendor-confirm-password"
                    type="password"
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" disabled={busy !== null} onClick={() => void changePassword()}>
                    {busy === 'change' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    Save new password
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={() => { setChanging(false); setNewPassword(''); setConfirmPassword(''); setError(''); }}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button type="button" variant="destructive" disabled={busy !== null} onClick={() => void runSwitch('off')}>
                    {busy === 'off' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <PowerOff className="mr-2 h-4 w-4" />}
                    Turn OFF
                  </Button>
                  <Button
                    type="button"
                    className="bg-emerald-600 text-white hover:bg-emerald-700"
                    disabled={busy !== null}
                    onClick={() => void runSwitch('on')}
                  >
                    {busy === 'on' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Power className="mr-2 h-4 w-4" />}
                    Turn ON
                  </Button>
                  <Button type="submit" variant="outline" disabled={busy !== null}>
                    {busy === 'check' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
                    Check status
                  </Button>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-muted-foreground">
                    Users already logged in are signed out within about a minute of turning it off.
                  </p>
                  <Button
                    type="button"
                    variant="link"
                    className="h-auto shrink-0 p-0 text-xs"
                    disabled={busy !== null}
                    onClick={() => { setChanging(true); setError(''); setNotice(''); }}
                  >
                    <KeyRound className="mr-1 h-3 w-3" />
                    Change password
                  </Button>
                </div>
              </>
            )}
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
