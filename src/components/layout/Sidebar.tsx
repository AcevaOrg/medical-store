import { NavLink, useLocation } from 'react-router-dom';
import { useAuth } from '@/contexts/useAuth';
import { friendlySyncError } from '@/lib/syncErrors';
import type { SyncStatus } from '@/contexts/StoreContext';
import { useSettings, useStoreActions, useSyncStatus } from '@/contexts/storeSlices';
import { cn } from '@/lib/utils';
import { useState, useEffect } from 'react';
import {
  LayoutDashboard,
  ShoppingCart,
  Pill,
  Truck,
  BarChart3,
  Settings,
  LogOut,
  Menu,
  X,
  Users,
  Sun,
  Moon,
  CloudUpload,
  CloudOff,
  Cloud,
  RefreshCw,
  AlertTriangle,
  FileBarChart,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useTheme } from '@/contexts/ThemeContext';
import appIcon from '@/assets/app-icon.svg';
import { APP_NAME } from '@/lib/brand';
import { formatDistanceToNow } from 'date-fns';

const adminNavItems = [
  { path: '/pos', icon: ShoppingCart, label: 'POS Terminal' },
  { path: '/inventory', icon: Pill, label: 'Medicines' },
  { path: '/customers', icon: Users, label: 'Customers' },
  { path: '/suppliers', icon: Truck, label: 'Suppliers' },
  { path: '/analytics', icon: BarChart3, label: 'Analytics' },
  { path: '/reports', icon: FileBarChart, label: 'Reports' },
  { path: '/settings', icon: Settings, label: 'Settings' },
];

const cashierNavItems = [
  { path: '/pos', icon: ShoppingCart, label: 'POS Terminal' },
  { path: '/inventory', icon: Pill, label: 'Medicines' },
  { path: '/customers', icon: Users, label: 'Customers' },
  { path: '/suppliers', icon: Truck, label: 'Suppliers' },
];

export function Sidebar() {
  const { user, logout, isAdmin } = useAuth();
  const settings = useSettings();
  const syncStatus = useSyncStatus();
  const { manualSync, forceCloudRefresh, renameSkuOfFailedProduct, discardFailedChange } = useStoreActions();
  const { theme, toggle } = useTheme();
  const location = useLocation();
  const [isMobileOpen, setIsMobileOpen] = useState(false);
  const [problemsOpen, setProblemsOpen] = useState(false);

  const navItems = isAdmin ? adminNavItems : cashierNavItems;

  // Close sidebar when route changes on mobile
  useEffect(() => {
    setIsMobileOpen(false);
  }, [location.pathname]);

  // Close sidebar when clicking outside on mobile
  useEffect(() => {
    const handleResize = () => {
      if (window.innerWidth >= 768) {
        setIsMobileOpen(false);
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  return (
    <>
      {/* Mobile Header Bar */}
      <div className="md:hidden fixed top-0 left-0 right-0 z-50 glass-sidebar border-b border-border/50 px-4 py-3 flex items-center justify-between">
        <div className="flex items-center gap-3">
          {settings.logo ? (
            <div className="w-8 h-8 rounded-lg overflow-hidden bg-sidebar-accent/50 flex items-center justify-center border border-border/50">
              <img
                src={settings.logo}
                alt={settings.storeName}
                className="w-full h-full object-contain"
              />
            </div>
          ) : (
            <img src={appIcon} alt={APP_NAME} className="w-8 h-8 rounded-lg" />
          )}
          <h1 className="font-bold text-base text-white truncate">
            {settings.storeName || APP_NAME}
          </h1>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="text-sidebar-foreground hover:bg-sidebar-accent/50 p-2"
          onClick={() => setIsMobileOpen(!isMobileOpen)}
        >
          {isMobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
        </Button>
      </div>

      {/* Mobile Overlay */}
      {isMobileOpen && (
        <div
          className="md:hidden fixed inset-0 bg-black/60 backdrop-blur-sm z-40"
          onClick={() => setIsMobileOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside className={cn(
        // Scrolls as a whole on short screens, so Sign Out stays reachable.
        "glass-sidebar text-sidebar-foreground flex flex-col h-full overflow-y-auto overflow-x-hidden relative z-50 transition-transform duration-300",
        // Mobile: fixed positioning with slide animation
        "fixed md:relative",
        "w-72 md:w-64",
        "top-0 left-0",
        isMobileOpen ? "translate-x-0" : "-translate-x-full md:translate-x-0"
      )}>
      {/* Logo/Brand Section */}
      <div className="shrink-0 p-6 border-b border-border/50">
        <div className="flex items-center gap-3">
          {settings.logo ? (
            <div className="w-10 h-10 rounded-xl overflow-hidden bg-sidebar-accent/50 backdrop-blur-sm flex items-center justify-center border border-border/50 shadow-inner">
              <img
                src={settings.logo}
                alt={settings.storeName}
                className="w-full h-full object-contain"
              />
            </div>
          ) : (
            <img src={appIcon} alt={APP_NAME} className="w-10 h-10 rounded-xl" />
          )}
          <div className="flex-1 min-w-0">
            <h1 className="font-bold text-lg tracking-tight text-sidebar-foreground truncate">
              {settings.storeName || APP_NAME}
            </h1>
            <div className="flex items-center gap-1.5">
              <div className="w-1.5 h-1.5 rounded-full bg-success animate-pulse" />
              <p className="text-xs text-sidebar-foreground/70 capitalize font-medium">
                {user?.role} Mode
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Navigation: scrolls on short screens so Sign Out below always stays visible */}
      <nav className="flex-1 min-h-0 overflow-y-auto p-4 space-y-2">
        {navItems.map((item) => (
          <NavLink
            key={item.path}
            to={item.path}
            className={({ isActive }) =>
              cn(
                'flex items-center gap-3 px-4 py-3 rounded-xl text-sm font-medium transition-all duration-300 relative overflow-hidden group',
                isActive
                  ? 'text-primary bg-primary/10 border border-primary/20 shadow-[0_0_20px_hsl(var(--primary)/0.15)]'
                  : 'text-sidebar-foreground/80 hover:text-sidebar-foreground hover:bg-sidebar-accent border border-transparent'
              )
            }
          >
            {({ isActive }) => (
              <>
                <item.icon className={cn("w-5 h-5 transition-transform duration-300 group-hover:scale-110", isActive && "animate-pulse")} />
                <span className="relative z-10">{item.label}</span>
                {isActive && <div className="absolute inset-0 bg-gradient-to-r from-primary/10 to-transparent opacity-50" />}
              </>
            )}
          </NavLink>
        ))}
      </nav>

      {/* User Section */}
      <div className="shrink-0 p-4 border-t border-border/50 bg-sidebar-accent/30">
        <div className="flex items-center gap-3 mb-4 px-2">
          <div className="w-8 h-8 rounded-full bg-gradient-to-tr from-primary/80 to-purple-500/80 flex items-center justify-center text-xs font-bold text-white shadow-lg">
            {user?.fullName?.charAt(0)}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-sidebar-foreground truncate">
              {user?.fullName}
            </p>
            <p className="text-xs text-sidebar-foreground/60 truncate">{user?.email}</p>
          </div>
        </div>
        <div className="space-y-2">
          <SyncStatusButton
            status={syncStatus}
            onSync={() => {
              // With a problem to explain, open the details instead of just retrying.
              if (syncStatus.failed > 0 || syncStatus.cloudCopyRefused) setProblemsOpen(true);
              else void manualSync();
            }}
          />
          <SyncProblemsDialog
            open={problemsOpen}
            onOpenChange={setProblemsOpen}
            status={syncStatus}
            isAdmin={isAdmin}
            onRetry={() => void manualSync()}
            onForce={() => forceCloudRefresh()}
            onRenameSku={renameSkuOfFailedProduct}
            onDiscard={discardFailedChange}
          />

          <Button
            variant="ghost"
            className="w-full justify-start text-sidebar-foreground/70 hover:text-sidebar-foreground hover:bg-sidebar-accent transition-all border border-transparent hover:border-border/30 rounded-xl"
            onClick={toggle}
          >
            {theme === 'dark' ? <Sun className="w-4 h-4 mr-3" /> : <Moon className="w-4 h-4 mr-3" />}
            {theme === 'dark' ? 'Light Mode' : 'Dark Mode'}
          </Button>

          {/* Kept apart from Sync to Cloud so Sign Out is never clicked by mistake */}
          <div className="mt-3 pt-3 border-t border-border/30">
          <Button
            variant="ghost"
            className="w-full justify-start text-sidebar-foreground/70 hover:text-destructive hover:bg-destructive/10 transition-all border border-transparent hover:border-destructive/30 rounded-xl"
            onClick={logout}
          >
            <LogOut className="w-4 h-4 mr-3" />
            Sign Out
          </Button>
          </div>
        </div>
      </div>
    </aside>
    </>
  );
}

// Sync runs on its own in the background; this shows where it stands and lets the user force it.
function SyncStatusButton({
  status,
  onSync,
}: {
  status: SyncStatus;
  onSync: () => void;
}) {
  const n = (count: number) => `${count} change${count === 1 ? '' : 's'}`;
  let icon = <Cloud className="w-4 h-4 text-success" />;
  let title = 'All changes synced';
  let detail = status.live
    ? 'Live with other PCs'
    : status.lastSyncedAt
      ? `Updated ${formatDistanceToNow(new Date(status.lastSyncedAt), { addSuffix: true })}`
      : 'Syncs automatically';

  if (status.needsDbUpdate) {
    icon = <AlertTriangle className="w-4 h-4 text-warning" />;
    title = 'Database update needed';
    detail = status.pending > 0 ? `${n(status.pending)} saved here, waiting` : 'Run MULTI_PC_SETUP.sql';
  } else if (status.cloudCopyRefused) {
    // Stays red until it is sorted out: this PC is not receiving the cloud copy.
    icon = <AlertTriangle className="w-4 h-4 text-destructive" />;
    title = 'Cloud copy not applied';
    detail = 'Click for details';
  } else if (status.failed > 0) {
    // Stays red (even while a retry runs) so a change the database refuses can't go unnoticed.
    icon = <AlertTriangle className="w-4 h-4 text-destructive" />;
    title = `${n(status.failed)} not uploaded`;
    detail = status.lastError ? status.lastError : 'Click for details';
  } else if (status.syncing) {
    icon = <RefreshCw className="w-4 h-4 animate-spin text-primary" />;
    title = 'Syncing...';
    detail = status.pending > 0 ? `Uploading ${n(status.pending)}` : 'Checking for updates';
  } else if (!status.online) {
    icon = <CloudOff className="w-4 h-4 text-warning" />;
    title = 'Offline';
    detail = status.pending > 0 ? `${n(status.pending)} saved here, will upload` : 'Changes are saved on this device';
  } else if (status.pending > 0) {
    icon = <CloudUpload className="w-4 h-4 text-warning" />;
    title = `${n(status.pending)} waiting to upload`;
    detail = 'Retrying automatically';
  } else if (status.shiftsNeedDbUpdate) {
    // Everything else is synced; only check-in/check-out stays on this PC until the update.
    icon = <Cloud className="w-4 h-4 text-warning" />;
    title = 'Synced (shifts on this PC only)';
    detail = 'Run MULTI_PC_SETUP.sql to share shifts';
  }

  return (
    <Button
      variant="ghost"
      className="w-full h-auto py-2 justify-start text-left text-sidebar-foreground/70 hover:text-sidebar-foreground hover:bg-sidebar-accent transition-all border border-transparent hover:border-border/30 rounded-xl"
      onClick={onSync}
      title={status.lastError ? `Last error: ${status.lastError}
Click to sync now` : 'Click to sync now'}
    >
      <span className="mr-3 shrink-0">{icon}</span>
      <span className="min-w-0 flex flex-col">
        <span className="text-sm truncate">{title}</span>
        <span className="text-xs text-sidebar-foreground/50 truncate font-normal">{detail}</span>
      </span>
    </Button>
  );
}

// Explains a sync problem: which changes the database refused, and why, or why the cloud copy was
// not applied. Retrying is always safe; replacing this PC's data with the cloud copy is admin only
// and needs the word typed, because it throws away what this PC holds that the cloud does not.
function SyncProblemsDialog({
  open,
  onOpenChange,
  status,
  isAdmin,
  onRetry,
  onForce,
  onRenameSku,
  onDiscard,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  status: SyncStatus;
  isAdmin: boolean;
  onRetry: () => void;
  onForce: () => Promise<void>;
  onRenameSku: (changeId: string, sku: string) => boolean;
  onDiscard: (changeId: string) => boolean;
}) {
  const [newSkus, setNewSkus] = useState<Record<string, string>>({});
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) setTyped('');
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Sync problems</DialogTitle>
          <DialogDescription>
            Everything you entered is safe on this PC. These items are not in the cloud copy yet.
          </DialogDescription>
        </DialogHeader>

        {status.failed > 0 && (
          <div className="space-y-2">
            <p className="text-sm font-medium">
              {status.failed} change{status.failed === 1 ? '' : 's'} the database rejected
            </p>
            <ul className="max-h-48 overflow-auto rounded-md border divide-y text-sm">
              {status.failedChanges.map((change) => (
                <li key={change.id} className="px-3 py-2">
                  <span className="font-medium">{change.label}</span>
                  <span className="text-muted-foreground"> · {formatDistanceToNow(new Date(change.since), { addSuffix: true })}</span>
                  {change.error && <p className="text-xs text-destructive break-words">{friendlySyncError(change.error)}</p>}
                  {change.renameSku && (
                    <div className="mt-2 flex items-center gap-2">
                      <Input
                        value={newSkus[change.id] ?? change.renameSku.sku}
                        onChange={(e) => setNewSkus((prev) => ({ ...prev, [change.id]: e.target.value }))}
                        className="h-8"
                        aria-label={`New SKU for ${change.renameSku.productName}`}
                      />
                      <Button
                        size="sm"
                        onClick={() => onRenameSku(change.id, newSkus[change.id] ?? change.renameSku!.sku)}
                      >
                        Rename and retry
                      </Button>
                    </div>
                  )}
                  {isAdmin && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="mt-1 h-7 px-2 text-xs text-destructive hover:text-destructive"
                      onClick={() => {
                        if (
                          window.confirm(
                            `Give up uploading this change (${change.label})?\n\nIt stays on this PC only, so other PCs will never get it. Do this only if it cannot be fixed.`
                          )
                        ) {
                          onDiscard(change.id);
                        }
                      }}
                    >
                      Discard this change
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">
              Until these upload or are discarded, this PC will not take other PCs' changes from the
              cloud. If the same error keeps coming back, send this list to your support contact.
            </p>
          </div>
        )}

        {status.cloudCopyRefused && (
          <div className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
            <p className="font-medium">The cloud copy was not applied</p>
            <p>{status.cloudCopyRefused}</p>
            <p className="text-xs text-muted-foreground">
              Nothing on this PC was changed. This usually means the app is connected to the wrong
              database, or the cloud tables were emptied. Check with your support contact first.
            </p>
            {isAdmin && (
              <div className="space-y-2 pt-1">
                <p className="text-xs">
                  Only if you are sure the cloud copy is right: type <b>REPLACE</b> to make this PC
                  match it. Anything on this PC that is not in the cloud will be lost.
                </p>
                <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="REPLACE" />
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={typed.trim() !== 'REPLACE' || busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await onForce();
                      onOpenChange(false);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Replace this PC's data with the cloud copy
                </Button>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button
            onClick={() => {
              onRetry();
              onOpenChange(false);
            }}
          >
            Retry now
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
