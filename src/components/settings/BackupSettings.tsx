import { useCallback, useEffect, useState } from 'react';
import { DatabaseBackup, FolderOpen, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { backupsAvailable, restoreBackup, runBackup } from '@/lib/backup';

type BackupFile = { name: string; kind: string; bytes: number; modifiedAt: string };

const KIND_LABEL: Record<string, string> = {
  daily: 'Daily',
  manual: 'Manual',
  'before-restore': 'Before a restore',
  'before-cloud': 'Before cloud copy',
};

const size = (bytes: number) => (bytes > 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** Admin: make a backup now, open the backup folder, or put a backup back on this PC. */
export function BackupSettings() {
  const available = backupsAvailable();
  const [files, setFiles] = useState<BackupFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<BackupFile | null>(null);
  const [typed, setTyped] = useState('');

  const refresh = useCallback(async () => {
    if (!window.posBackup) return;
    try {
      setFiles(await window.posBackup.list());
    } catch {
      toast.error('Could not read the backup folder');
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!available) {
    return (
      <Card className="card-interactive">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <DatabaseBackup className="w-5 h-5" /> Backups
          </CardTitle>
          <CardDescription>Backups are made by the desktop app. This browser copy cannot write backup files.</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const backupNow = async () => {
    setBusy(true);
    try {
      const r = await runBackup('manual');
      toast.success(`Backup saved (${r.rows.toLocaleString()} records, ${size(r.bytes)})`);
      await refresh();
    } catch (e) {
      toast.error(`Backup failed: ${e instanceof Error ? e.message : 'unknown error'}`);
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    if (!picked) return;
    setBusy(true);
    try {
      // Keep what is on this PC now, so a wrong choice can be undone.
      await runBackup('before-restore');
      const r = await restoreBackup(picked.name);
      toast.success(`Restored ${r.rows.toLocaleString()} records. Restarting...`);
      setTimeout(() => window.location.reload(), 800);
    } catch (e) {
      toast.error(`Restore failed, nothing was changed: ${e instanceof Error ? e.message : 'unknown error'}`);
      setBusy(false);
    }
  };

  return (
    <Card className="card-interactive">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <DatabaseBackup className="w-5 h-5" /> Backups
        </CardTitle>
        <CardDescription>
          A backup of everything on this PC is saved automatically once a day, in Documents &gt; Medical Store POS
          Backups. The newest 14 of each kind are kept. Copy the folder to a USB drive now and then.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap gap-2">
          <Button onClick={backupNow} disabled={busy}>
            {busy ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <DatabaseBackup className="w-4 h-4 mr-2" />}
            Back up now
          </Button>
          <Button variant="outline" onClick={() => window.posBackup?.openFolder()}>
            <FolderOpen className="w-4 h-4 mr-2" /> Open backup folder
          </Button>
        </div>

        <div className="max-h-60 overflow-auto rounded-md border">
          {files.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">No backups yet.</p>
          ) : (
            files.map((f) => (
              <div key={f.name} className="flex items-center justify-between gap-3 border-b px-3 py-2 text-sm last:border-b-0">
                <div>
                  <p className="font-medium">{new Date(f.modifiedAt).toLocaleString()}</p>
                  <p className="text-xs text-muted-foreground">
                    {KIND_LABEL[f.kind] ?? f.kind} · {size(f.bytes)}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setTyped('');
                    setPicked(f);
                  }}
                >
                  Restore
                </Button>
              </div>
            ))
          )}
        </div>
      </CardContent>

      <AlertDialog open={!!picked} onOpenChange={(open) => !open && !busy && setPicked(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Put this backup back on this PC?</AlertDialogTitle>
            <AlertDialogDescription>
              Everything on this PC is replaced by the backup from{' '}
              {picked ? new Date(picked.modifiedAt).toLocaleString() : ''}. Sales made since then are lost from this PC
              (changes already uploaded stay in the cloud). A backup of today's data is saved first.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1">
            <Label htmlFor="restore-confirm">Type RESTORE to confirm</Label>
            <Input id="restore-confirm" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy || typed.trim().toUpperCase() !== 'RESTORE'}
              onClick={(e) => {
                e.preventDefault();
                void restore();
              }}
            >
              {busy ? 'Restoring...' : 'Restore'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
