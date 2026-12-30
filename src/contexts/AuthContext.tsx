import React, { useState, useEffect, useRef, ReactNode, useCallback } from 'react';
import { User, UserRole, UserCredentials } from '@/types/pos';
import { createClient, type User as SupabaseAuthUser } from '@supabase/supabase-js';
import { supabase, CLOUD_URL, CLOUD_ANON_KEY } from '@/lib/supabase';
import { toast } from 'sonner';
import { AuthContext } from './AuthContextValue';
import {
  checkOfflineVerifier,
  clearOfflineVerifier,
  loadOfflineVerifier,
  makeOfflineVerifier,
  saveOfflineVerifier,
  storedSessionUserId,
} from '@/lib/offlineLogin';

export interface AuthContextType {
  user: User | null;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<boolean>;
  logout: () => void;
  isAdmin: boolean;
  /** Changes the signed-in user's own name, email (local mode only) or password. */
  updateCredentials: (
    oldEmail: string,
    newCredentials: Partial<UserCredentials>,
    currentPassword?: string
  ) => Promise<boolean>;
  getUsers: () => ManagedUser[];
  createUser: (credentials: Omit<UserCredentials, 'role'> & { role?: UserRole }) => Promise<boolean>;
  deleteUser: (email: string) => Promise<boolean>;
  setUserRole: (email: string, role: UserRole) => Promise<boolean>;
  setUserPassword: (email: string, password: string) => Promise<boolean>;
  /** Email addresses can only be changed in local mode (in Supabase a change needs email confirmation). */
  canChangeEmail: boolean;
  resetPassword: (email: string) => Promise<boolean>;
  /** Set while the vendor has blocked the system: the text to show on the login screen. */
  appBlockedMessage: string | null;
  /** Re-checks the vendor block switch. Returns true when the system is allowed to run. */
  refreshAppStatus: () => Promise<boolean>;
}

export interface ManagedUser extends UserCredentials {
  /** Supabase auth user id (not set in local mode). */
  id?: string;
}

// Staff accounts are created, deleted and changed by the "manage-users" Edge Function, which holds
// the service-role key on the server and only acts for admins.
async function callManageUsers(body: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
  const { error } = await supabase.functions.invoke('manage-users', { body });
  if (!error) return { ok: true };

  let message = error.message;
  const response = (error as { context?: Response }).context;
  if (response && typeof response.json === 'function') {
    if (response.status === 404) {
      return { ok: false, error: 'User management is not set up yet: deploy the "manage-users" Edge Function in Supabase.' };
    }
    try {
      const detail = await response.json();
      message = detail?.error || detail?.message || message;
    } catch {
      /* not JSON */
    }
  } else if (/failed to send|fetch|network|timed out|abort/i.test(message)) {
    // A function that isn't deployed also fails here (its 404 fails the browser's CORS check
    // before any reply can be read), so only blame the internet when the PC is actually offline.
    message =
      typeof navigator !== 'undefined' && !navigator.onLine
        ? 'No connection to the server. Adding or changing users needs internet.'
        : 'Could not reach user management. Check that the "manage-users" Edge Function is deployed in Supabase (Edge Functions).';
  }
  return { ok: false, error: message };
}

// ============================================================
// Local / Demo Mode
// Only ever reached in development: a packaged app asks for a store code (see main.tsx) instead.
// ============================================================
const IS_LOCAL_MODE = !CLOUD_URL;

const DEFAULT_LOCAL_USERS: UserCredentials[] = [
  { email: 'admin@pos.com', password: 'password', fullName: 'Admin User', role: 'admin' },
  { email: 'cashier@pos.com', password: 'password', fullName: 'Cashier User', role: 'cashier' },
  { email: 'frontdesk@pos.com', password: 'password', fullName: 'Front Desk', role: 'frontdesk' },
];

function getLocalUsers(): UserCredentials[] {
  try {
    const stored = localStorage.getItem('pos_local_users');
    if (stored) return JSON.parse(stored);
  } catch { /* ignore */ }
  return DEFAULT_LOCAL_USERS;
}

function saveLocalUsers(users: UserCredentials[]) {
  localStorage.setItem('pos_local_users', JSON.stringify(users));
}

// ============================================================
// Saved profile
// The last signed-in user's profile is remembered on this PC until they sign out. The app still
// asks for the password on every start; without internet, that user's password is checked against
// the hash saved at their last online sign-in (lib/offlineLogin) and the app opens from this profile.
// ============================================================
const CACHED_PROFILE_KEY = 'pos_cached_profile_v1';

function readCachedProfile(): User | null {
  try {
    const raw = localStorage.getItem(CACHED_PROFILE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && parsed.id && parsed.email && parsed.role ? (parsed as User) : null;
  } catch {
    return null;
  }
}

function writeCachedProfile(user: User) {
  try {
    localStorage.setItem(CACHED_PROFILE_KEY, JSON.stringify(user));
  } catch { /* storage full or blocked: the app still works for this run */ }
}

function clearCachedProfile() {
  try {
    localStorage.removeItem(CACHED_PROFILE_KEY);
  } catch { /* ignore */ }
  // Whoever loses the saved profile (sign-out, vendor block, no role) must not sign in offline either.
  clearOfflineVerifier();
}

function cachedRoleFor(userId: string): UserRole | null {
  const cached = readCachedProfile();
  return cached && cached.id === userId ? cached.role : null;
}

/** Removes the Supabase session from this PC (signOut cannot do it while offline). */
function clearStoredSupabaseSession() {
  try {
    Object.keys(localStorage)
      .filter((key) => key.startsWith('sb-') && key.endsWith('-auth-token'))
      .forEach((key) => localStorage.removeItem(key));
  } catch { /* ignore */ }
}

function isNetworkLikeError(err: unknown): boolean {
  const name = (err as { name?: string } | null)?.name ?? '';
  const status = (err as { status?: number } | null)?.status;
  const message = (err instanceof Error ? err.message : typeof err === 'string' ? err : JSON.stringify(err ?? '')).toLowerCase();
  return (
    name === 'AuthRetryableFetchError' ||
    status === 0 ||
    message.includes('failed to fetch') ||
    message.includes('networkerror') ||
    message.includes('network request failed') ||
    message.includes('load failed') ||
    message.includes('timed out') ||
    message.includes('name_not_resolved') ||
    message.includes('err_internet_disconnected')
  );
}

// ============================================================
// Supabase helpers (used only when Supabase is configured)
// ============================================================

function withTimeout<T>(promise: PromiseLike<T>, timeoutMs: number, timeoutMessage: string): Promise<T> {
  return Promise.race([
    Promise.resolve(promise),
    new Promise<T>((_, reject) => {
      window.setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
    }),
  ]);
}

const SESSION_REQUEST_TIMEOUT_MS = 8000;
const PROFILE_REQUEST_TIMEOUT_MS = 10000;

// ============================================================
// Vendor kill switch
// The vendor can disable the whole system from the Supabase dashboard
// (app_control.is_enabled = false). The database (Row Level Security) is what
// truly blocks the data; this client check is only so the user sees a clean
// message and is signed out instead of a broken, empty screen.
// On a network/setup error we treat the system as ENABLED, so a transient
// outage (or a database where APP_KILL_SWITCH.sql hasn't been run yet) never
// locks anyone out by mistake.
// ============================================================
const DEFAULT_DISABLED_MESSAGE = 'This system is currently deactivated. Please contact the vendor.';

async function fetchAppEnabled(): Promise<{ enabled: boolean; message: string }> {
  if (IS_LOCAL_MODE) return { enabled: true, message: DEFAULT_DISABLED_MESSAGE };
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { enabled: true, message: DEFAULT_DISABLED_MESSAGE };
  }
  try {
    const { data, error } = await withTimeout(
      supabase.from('app_control').select('is_enabled, message').eq('id', 1).maybeSingle(),
      SESSION_REQUEST_TIMEOUT_MS,
      'App control check timed out'
    );
    if (error) return { enabled: true, message: DEFAULT_DISABLED_MESSAGE };
    const row = data as { is_enabled?: boolean | null; message?: string | null } | null;
    if (!row) return { enabled: true, message: DEFAULT_DISABLED_MESSAGE };
    return {
      enabled: row.is_enabled !== false,
      message: row.message || DEFAULT_DISABLED_MESSAGE,
    };
  } catch {
    // Offline / timeout: cannot verify, so do not lock out.
    return { enabled: true, message: DEFAULT_DISABLED_MESSAGE };
  }
}

type UserRoleRow = {
  role?: string | null;
  full_name?: string | null;
  fullName?: string | null;
  name?: string | null;
  email?: string | null;
  user_id?: string | null;
  userId?: string | null;
};

function normalizeUserRole(role: string | null | undefined): UserRole {
  const normalized = (role || '').trim().toLowerCase();
  if (normalized === 'admin') return 'admin';
  if (normalized === 'frontdesk') return 'frontdesk';
  return 'cashier';
}

function resolveDisplayName(row: UserRoleRow | null, fallbackEmail: string): string {
  return row?.full_name || row?.fullName || row?.name || fallbackEmail.split('@')[0];
}

function resolveDisplayNameFromAuthUser(authUser: SupabaseAuthUser | null, fallbackEmail: string): string {
  const metadata = authUser?.user_metadata || {};
  return (
    metadata.full_name ||
    metadata.fullName ||
    metadata.name ||
    metadata.display_name ||
    fallbackEmail.split('@')[0]
  );
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [dbUsers, setDbUsers] = useState<ManagedUser[]>([]);
  const [appBlockedMessage, setAppBlockedMessage] = useState<string | null>(null);
  const hasLoggedProfileTimeout = useRef(false);
  const currentUserRef = useRef<User | null>(null);
  /** Set when the last profile load found a login with no access, so `login` can report it. */
  const accessDeniedRef = useRef(false);
  /**
   * Becomes true once someone types their password in this run of the app. Until then the saved
   * session (kept for syncing) must not open the app, not even when it refreshes in the background.
   */
  const unlockedRef = useRef(false);

  // Vendor block: end this PC's session and show why. Called from every path that lets someone
  // in (sign-in, reopening the app, token refresh) and from the periodic check below.
  const blockSession = useCallback((message: string) => {
    accessDeniedRef.current = true;
    unlockedRef.current = false;
    setAppBlockedMessage(message);
    toast.error(message, { id: 'app-blocked' });
    clearCachedProfile();
    currentUserRef.current = null;
    setUser(null);
    setIsLoading(false);
    // Deferred: signing out from inside an auth event callback can deadlock the Supabase client.
    window.setTimeout(() => {
      supabase.auth
        .signOut()
        .catch(() => undefined)
        .finally(() => clearStoredSupabaseSession());
    }, 0);
  }, []);

  // ----------------------------------------------------------
  // LOCAL MODE: simple credential check against localStorage
  // ----------------------------------------------------------
  useEffect(() => {
    currentUserRef.current = user;
  }, [user]);

  const fetchAllUsers = useCallback(async () => {
    if (IS_LOCAL_MODE) return;
    try {
      const { data } = await supabase.from('user_roles').select('user_id, email, role, full_name');
      if (data) {
        setDbUsers(
          data.map((d) => ({
            id: d.user_id,
            email: d.email,
            password: '***',
            fullName: d.full_name,
            role: d.role as UserRole,
          }))
        );
      }
    } catch (err) {
      console.error('Failed to fetch all users:', err);
    }
  }, []);

  const applyUser = useCallback((next: User) => {
    setUser(next);
    writeCachedProfile(next);
  }, []);

  /**
   * The server answered, and this login has no role in this store: sign it out. The database only
   * lets staff (a row in user_roles) read or write, so such a login would see an empty app anyway;
   * saying so is clearer. (A failed lookup is different: that keeps the last known role, see below.)
   */
  const denyAccess = useCallback((reason: string) => {
    accessDeniedRef.current = true;
    unlockedRef.current = false;
    toast.error(reason, { duration: 12000 });
    clearCachedProfile();
    setUser(null);
    // Not awaited here: this can run inside the auth state callback, where waiting on another
    // auth call can deadlock.
    window.setTimeout(() => {
      void supabase.auth.signOut().catch(() => clearStoredSupabaseSession());
    }, 0);
  }, []);

  const loadUserProfile = useCallback(async (userId: string, email: string, authUser: SupabaseAuthUser | null = null) => {
    accessDeniedRef.current = false;
    // Vendor kill switch: a blocked system signs straight back out (blockSession also sets
    // accessDeniedRef, so `login` reports it as a failed sign-in).
    const control = await fetchAppEnabled();
    if (!control.enabled) {
      blockSession(control.message);
      return;
    }
    setAppBlockedMessage(null);

    try {
      // Falls back to the role saved at the last successful sign-in, so an admin who is offline
      // is not demoted to cashier just because the role lookup could not reach the server.
      const lastKnownRoleForThisUser: UserRole | null =
        currentUserRef.current?.id === userId ? currentUserRef.current.role : cachedRoleFor(userId);

      // Primary lookup by authenticated user id
      const { data: roleByUserId, error: byUserIdError } = await withTimeout(
        supabase.from('user_roles').select('*').eq('user_id', userId).maybeSingle(),
        PROFILE_REQUEST_TIMEOUT_MS,
        'User role query by user_id timed out'
      );

      if (byUserIdError) {
        const message = (byUserIdError.message || '').toLowerCase();
        const isSchemaOrServerIssue =
          message.includes('schema cache') ||
          message.includes('could not find the table') ||
          message.includes('relation') ||
          !!byUserIdError.code?.startsWith('5');

        if (isSchemaOrServerIssue) {
          console.warn('User roles table is unavailable. Falling back to cashier role.');
          toast.warning('User roles table not found. Defaulting to Cashier. Run SUPABASE_SETUP.sql (including user_roles).');
        } else {
          console.error('Failed to fetch user role by user_id:', byUserIdError);
          toast.warning('Could not load your role. Defaulting to Cashier. Check RLS + user_roles row.');
        }

        applyUser({
          id: userId,
          email,
          fullName: resolveDisplayNameFromAuthUser(authUser, email),
          role: lastKnownRoleForThisUser ?? 'cashier',
        });
        return;
      }

      let resolvedRoleRow: UserRoleRow | null = (roleByUserId as UserRoleRow | null) || null;

      if (!resolvedRoleRow) {
        const { data: roleByEmail, error: byEmailError } = await withTimeout(
          supabase.from('user_roles').select('*').eq('email', email).maybeSingle(),
          PROFILE_REQUEST_TIMEOUT_MS,
          'User role query by email timed out'
        );

        if (byEmailError) {
          const message = (byEmailError.message || '').toLowerCase();
          const isSchemaOrServerIssue =
            message.includes('schema cache') ||
            message.includes('could not find the table') ||
            message.includes('relation') ||
            !!byEmailError.code?.startsWith('5');

          if (isSchemaOrServerIssue) {
            console.warn('User roles table is unavailable. Falling back to cashier role.');
            toast.warning('User roles table not found. Defaulting to Cashier. Run SUPABASE_SETUP.sql (including user_roles).');
          } else {
            console.error('Failed to fetch user role by email fallback:', byEmailError);
            toast.warning('Could not load your role. Defaulting to Cashier. Check RLS + user_roles row.');
          }

          applyUser({
            id: userId,
            email,
            fullName: resolveDisplayNameFromAuthUser(authUser, email),
            role: lastKnownRoleForThisUser ?? 'cashier',
          });
          return;
        }

        resolvedRoleRow = (roleByEmail as UserRoleRow | null) || null;

        // A role saved under this email but linked to a different login id: the database does not
        // treat this login as staff, so it would see nothing. Run the repair in SUPABASE_SETUP.sql.
        const linkedTo = resolvedRoleRow?.user_id ?? resolvedRoleRow?.userId ?? null;
        if (resolvedRoleRow && linkedTo && linkedTo !== userId) {
          denyAccess('This account is not linked to its staff role correctly. Ask your admin to run the latest SUPABASE_SETUP.sql.');
          return;
        }
      }


      if (resolvedRoleRow) {
        const resolvedRole = normalizeUserRole(resolvedRoleRow.role);
        applyUser({
          id: userId,
          email,
          fullName: resolveDisplayName(resolvedRoleRow, email),
          role: resolvedRole,
        });
        if (resolvedRole === 'admin') fetchAllUsers();
      } else {
        console.warn('No role row found in user_roles for this login: signing out.');
        denyAccess('This account has no access to this store. Ask your admin to add you under Settings > Users.');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
      if (message.includes('timed out')) {
        if (!hasLoggedProfileTimeout.current) {
          console.warn('User profile fetch timed out. Using fallback role.');
          hasLoggedProfileTimeout.current = true;
        }
      } else {
        console.error("Failed to load user profile:", err);
      }
      // Fallback if request fails (e.g., DNS error after successfully caching session)
      applyUser({
        id: userId,
        email: email,
        fullName: resolveDisplayNameFromAuthUser(authUser, email),
        role: (currentUserRef.current?.id === userId ? currentUserRef.current.role : cachedRoleFor(userId)) ?? 'cashier',
      });
    } finally {
      setIsLoading(false);
    }
  }, [fetchAllUsers, applyUser, denyAccess, blockSession]);

  useEffect(() => {
    if (IS_LOCAL_MODE) {
      console.info(
        '%c[LOCAL MODE] Supabase is not configured. Using demo accounts.\n' +
        'Login with: admin@pos.com / password  (or cashier@pos.com / frontdesk@pos.com)',
        'color: #f59e0b; font-weight: bold;'
      );

      const savedSession = localStorage.getItem('pos_local_session');
      if (savedSession) {
        try {
          setUser(JSON.parse(savedSession));
        } catch { /* ignore bad data */ }
      }

      setIsLoading(false);
      return;
    }

    // Every start of the app opens on the login screen: the saved session is not enough to get in.
    // It stays on this PC only so that a sign-in without internet (see login) can upload once the
    // connection is back. Signing in checks the vendor block switch and the role (loadUserProfile).
    setIsLoading(false);

    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (event === 'INITIAL_SESSION') return;

      if (session?.user) {
        // A background token refresh before anyone typed a password in this run must not open
        // the app. (`login` loads the profile itself once the password is accepted.)
        if (!unlockedRef.current) return;

        const existingUser = currentUserRef.current;

        // Only trigger global loading if we don't have a user yet, or if the user changed.
        // This prevents the "blank screen" blink on tab focus/background refresh.
        const isNewUserOrLogin = !existingUser || existingUser.id !== session.user.id;

        if (isNewUserOrLogin) {
          setIsLoading(true);
        }

        await loadUserProfile(session.user.id, session.user.email!, session.user);
      } else {
        unlockedRef.current = false;
        clearCachedProfile();
        setUser(null);
        setIsLoading(false);
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, [loadUserProfile]);

  // ----------------------------------------------------------
  // Vendor block switch: re-check it while the app is open, so signed-in users are
  // logged out shortly after the vendor blocks the system, and the login screen's
  // "blocked" notice goes away once the vendor unblocks it.
  // ----------------------------------------------------------
  const refreshAppStatus = useCallback(async (): Promise<boolean> => {
    if (IS_LOCAL_MODE) return true;
    const control = await fetchAppEnabled();
    if (control.enabled) {
      setAppBlockedMessage(null);
      return true;
    }
    if (currentUserRef.current) blockSession(control.message);
    else setAppBlockedMessage(control.message);
    return false;
  }, [blockSession]);

  useEffect(() => {
    if (IS_LOCAL_MODE) return;

    const check = () => { void refreshAppStatus(); };
    const interval = window.setInterval(check, 60000);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [refreshAppStatus]);

  // ----------------------------------------------------------
  // Login
  // ----------------------------------------------------------
  const login = async (email: string, password: string): Promise<boolean> => {
    setIsLoading(true);

    // LOCAL MODE
    if (IS_LOCAL_MODE) {
      const users = getLocalUsers();
      const match = users.find(
        u => u.email.toLowerCase() === email.toLowerCase() && u.password === password
      );

      if (match) {
        const localUser: User = {
          id: `local-${match.email}`,
          email: match.email,
          fullName: match.fullName,
          role: match.role,
        };
        setUser(localUser);
        localStorage.setItem('pos_local_session', JSON.stringify(localUser));
        setIsLoading(false);
        return true;
      } else {
        toast.error('Invalid email or password');
        setIsLoading(false);
        return false;
      }
    }

    // SUPABASE MODE
    try {
      // Without internet the server cannot check the password: try the offline sign-in at once.
      if (typeof navigator !== 'undefined' && !navigator.onLine) return await offlineLogin(email, password);

      // (Auto refresh is stopped after an offline sign-out.)
      void supabase.auth.startAutoRefresh();
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });

      if (error) {
        if (isNetworkLikeError(error)) return await offlineLogin(email, password);
        toast.error(error.message);
        return false;
      }

      if (data?.user) {
        unlockedRef.current = true;
        await loadUserProfile(data.user.id, data.user.email || email, data.user);
        // A login with no role, or a system blocked by the vendor, was already told why and signed out.
        if (accessDeniedRef.current) {
          unlockedRef.current = false;
          return false;
        }
        // Lets this person sign in on this PC again during an internet outage (the password itself
        // is not stored, only a salted hash of it).
        const verifier = await makeOfflineVerifier(data.user.id, data.user.email || email, password).catch(() => null);
        if (verifier && !accessDeniedRef.current) saveOfflineVerifier(verifier);
      } else {
        toast.error('Login succeeded but no user session was returned.');
        return false;
      }

      return true;
    } catch (err) {
      if (isNetworkLikeError(err)) return await offlineLogin(email, password);
      toast.error('Login failed. Please try again.');
      return false;
    } finally {
      setIsLoading(false);
    }
  };

  /**
   * Sign-in when the server cannot be reached. Only the last person who signed in on this PC while
   * online can do it, with the same password: their saved profile, the hash of their password and
   * their saved session (which uploads the offline work later) must all belong to the same login.
   */
  const offlineLogin = async (email: string, password: string): Promise<boolean> => {
    const cached = readCachedProfile();
    const verifier = loadOfflineVerifier();
    const sessionUserId = storedSessionUserId();
    const usable =
      !!cached && !!verifier && cached.id === verifier.userId && cached.id === sessionUserId &&
      cached.email.trim().toLowerCase() === email.trim().toLowerCase();

    if (!usable) {
      const problem =
        typeof navigator !== 'undefined' && !navigator.onLine
          ? 'No internet connection.'
          : 'Cannot reach the server (check the internet connection and that the Supabase project is running).';
      toast.error(
        `${problem} Without a connection, only the last person who signed in on this PC can sign in.`,
        { duration: 10000 }
      );
      return false;
    }
    if (!(await checkOfflineVerifier(verifier, email, password))) {
      toast.error('Invalid email or password');
      return false;
    }

    unlockedRef.current = true;
    accessDeniedRef.current = false;
    setUser(cached);
    toast.warning('Signed in without internet. Sales are saved on this PC and upload when the connection is back.', {
      duration: 8000,
    });
    return true;
  };

  // ----------------------------------------------------------
  // Logout
  // ----------------------------------------------------------
  const logout = async () => {
    // Clear any on-screen messages (e.g. a sync in progress) so none are left over on the login screen.
    toast.dismiss();
    // Forget the saved profile (and the offline sign-in) first so the app can never reopen as this
    // user after sign-out.
    unlockedRef.current = false;
    clearCachedProfile();
    setUser(null);

    if (IS_LOCAL_MODE) {
      localStorage.removeItem('pos_local_session');
      return;
    }

    let revokedOnServer = true;
    try {
      const { error } = await supabase.auth.signOut();
      revokedOnServer = !error;
    } catch {
      revokedOnServer = false;
    }

    if (!revokedOnServer) {
      // Offline: signOut leaves the session on this PC, so remove it ourselves and stop the
      // client from refreshing (and re-saving) it if the connection comes back.
      await supabase.auth.stopAutoRefresh();
      clearStoredSupabaseSession();
    }
  };

  // ----------------------------------------------------------
  // Reset Password
  // ----------------------------------------------------------
  const resetPassword = async (email: string): Promise<boolean> => {
    setIsLoading(true);

    if (IS_LOCAL_MODE) {
      const users = getLocalUsers();
      const userExists = users.find(u => u.email.toLowerCase() === email.toLowerCase());
      
      if (userExists) {
        toast.info(`Local Mode: Password for ${email} is "${userExists.password}"`);
        setIsLoading(false);
        return true;
      } else {
        toast.error('Email not found in system.');
        setIsLoading(false);
        return false;
      }
    }

    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: window.location.origin + '/login',
      });
      if (error) {
        toast.error(error.message);
        return false;
      }
      toast.success('Password reset link sent to your email.');
      return true;
    } catch (err) {
      toast.error('Failed to send reset email. Please try again.');
      return false;
    } finally {
      setIsLoading(false);
    }
  };

  // ----------------------------------------------------------
  // User management
  // ----------------------------------------------------------
  const findDbUser = (email: string) => dbUsers.find((u) => u.email.toLowerCase() === email.toLowerCase());

  const updateCredentials = async (
    oldEmail: string,
    newCredentials: Partial<UserCredentials>,
    currentPassword?: string
  ): Promise<boolean> => {
    if (IS_LOCAL_MODE) {
      const users = getLocalUsers();
      const idx = users.findIndex(u => u.email.toLowerCase() === oldEmail.toLowerCase());
      if (idx === -1) { toast.error('User not found'); return false; }
      if (newCredentials.password && users[idx].password !== currentPassword) {
        toast.error('Current password is incorrect');
        return false;
      }
      users[idx] = { ...users[idx], ...newCredentials };
      saveLocalUsers(users);
      setDbUsers([...users]);
      return true;
    }

    if (newCredentials.email && newCredentials.email.toLowerCase() !== oldEmail.toLowerCase()) {
      toast.error('Email addresses cannot be changed here. Create a new user instead.');
      return false;
    }

    if (newCredentials.password) {
      // Check the current password with a separate client, so this session is left untouched.
      const checker = createClient(CLOUD_URL as string, CLOUD_ANON_KEY as string, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      const { error: checkError } = await checker.auth.signInWithPassword({ email: oldEmail, password: currentPassword || '' });
      if (checkError) {
        toast.error(/invalid/i.test(checkError.message) ? 'Current password is incorrect' : checkError.message);
        return false;
      }
      void checker.auth.signOut({ scope: 'local' });
      const { error } = await supabase.auth.updateUser({ password: newCredentials.password });
      if (error) {
        toast.error(error.message);
        return false;
      }
    }

    if (newCredentials.fullName !== undefined) {
      const result = await callManageUsers({ action: 'update_own_name', fullName: newCredentials.fullName });
      if (!result.ok) {
        toast.error(result.error);
        return false;
      }
      if (user) applyUser({ ...user, fullName: newCredentials.fullName });
      await fetchAllUsers();
    }
    return true;
  };

  const getUsers = (): ManagedUser[] => {
    if (IS_LOCAL_MODE) return getLocalUsers();
    return dbUsers;
  };

  const createUser = async (credentials: Omit<UserCredentials, 'role'> & { role?: UserRole }): Promise<boolean> => {
    if (IS_LOCAL_MODE) {
      const users = getLocalUsers();
      if (users.find(u => u.email.toLowerCase() === credentials.email.toLowerCase())) {
        toast.error('A user with this email already exists');
        return false;
      }
      const newUser: UserCredentials = {
        email: credentials.email,
        password: credentials.password,
        fullName: credentials.fullName,
        role: credentials.role || 'cashier',
      };
      users.push(newUser);
      saveLocalUsers(users);
      setDbUsers([...users]);
      return true;
    }
    const result = await callManageUsers({
      action: 'create',
      email: credentials.email,
      password: credentials.password,
      fullName: credentials.fullName,
      role: credentials.role || 'cashier',
    });
    if (!result.ok) {
      toast.error(result.error);
      return false;
    }
    await fetchAllUsers();
    return true;
  };

  const deleteUser = async (email: string): Promise<boolean> => {
    if (IS_LOCAL_MODE) {
      let users = getLocalUsers();
      users = users.filter(u => u.email.toLowerCase() !== email.toLowerCase());
      saveLocalUsers(users);
      setDbUsers([...users]);
      return true;
    }
    const target = findDbUser(email);
    if (!target?.id) {
      toast.error('User not found');
      return false;
    }
    const result = await callManageUsers({ action: 'delete', userId: target.id });
    if (!result.ok) {
      toast.error(result.error);
      return false;
    }
    await fetchAllUsers();
    return true;
  };

  const setUserRole = async (email: string, role: UserRole): Promise<boolean> => {
    if (IS_LOCAL_MODE) {
      const users = getLocalUsers().map(u => (u.email.toLowerCase() === email.toLowerCase() ? { ...u, role } : u));
      saveLocalUsers(users);
      setDbUsers([...users]);
      return true;
    }
    const target = findDbUser(email);
    if (!target?.id) {
      toast.error('User not found');
      return false;
    }
    const result = await callManageUsers({ action: 'set_role', userId: target.id, role });
    if (!result.ok) {
      toast.error(result.error);
      return false;
    }
    await fetchAllUsers();
    return true;
  };

  const setUserPassword = async (email: string, password: string): Promise<boolean> => {
    if (IS_LOCAL_MODE) {
      const users = getLocalUsers().map(u => (u.email.toLowerCase() === email.toLowerCase() ? { ...u, password } : u));
      saveLocalUsers(users);
      setDbUsers([...users]);
      return true;
    }
    const target = findDbUser(email);
    if (!target?.id) {
      toast.error('User not found');
      return false;
    }
    const result = await callManageUsers({ action: 'set_password', userId: target.id, password });
    if (!result.ok) {
      toast.error(result.error);
      return false;
    }
    return true;
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        isLoading,
        login,
        logout,
        isAdmin: user?.role === 'admin',
        updateCredentials,
        getUsers,
        createUser,
        deleteUser,
        setUserRole,
        setUserPassword,
        canChangeEmail: IS_LOCAL_MODE,
        resetPassword,
        appBlockedMessage,
        refreshAppStatus,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}


