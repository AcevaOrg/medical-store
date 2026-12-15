import { useCallback, useEffect, useMemo, useState } from 'react';
import { format } from 'date-fns';
import { Loader2, RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ReportTable } from '@/components/reports/ReportTable';
import { db } from '@/db/db';
import { supabase } from '@/lib/supabase';
import { ACTIVITY_ACTIONS, ACTIVITY_LABELS, mapActivityRow, mergeActivity } from '@/lib/activityLog';
import type { ReportColumn } from '@/lib/reportExport';
import type { ActivityAction, ActivityEntry } from '@/types/pos';

const CLOUD_LIMIT = 500;
const PAGE = 100;
const ALL = 'all';

/**
 * What staff did that changes money or stock records: who, when, what.
 * Reads this PC's own log and the newest entries from the cloud (other PCs), so it
 * works offline too. Admin only; the log can be read but never changed.
 */
export function ActivityReport() {
  const [userId, setUserId] = useState(ALL);
  const [action, setAction] = useState<string>(ALL);
  const [local, setLocal] = useState<ActivityEntry[]>([]);
  const [cloud, setCloud] = useState<ActivityEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [cloudNote, setCloudNote] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);
  const [reloadKey, setReloadKey] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    setCloudNote(null);
    // This PC first: it is instant and works offline.
    const mine = await db.activityLog.orderBy('at').reverse().limit(2000).toArray();
    setLocal(mine);

    try {
      let query = supabase.from('activity_log').select('*').order('at', { ascending: false }).limit(CLOUD_LIMIT);
      if (userId !== ALL) query = query.eq('user_id', userId);
      if (action !== ALL) query = query.eq('action', action);
      const { data, error } = await query;
      if (error) throw error;
      setCloud((data ?? []).map(mapActivityRow));
    } catch {
      setCloud([]);
      setCloudNote('Could not reach the cloud, so only this PC\'s entries are shown.');
    }
    setLoading(false);
  }, [userId, action]);

  useEffect(() => {
    void load();
    setShown(PAGE);
  }, [load, reloadKey]);

  const everyone = useMemo(() => {
    const names = new Map<string, string>();
    for (const e of [...local, ...cloud]) if (e.userId && !names.has(e.userId)) names.set(e.userId, e.userName || e.userId);
    return [...names.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [local, cloud]);

  const rows = useMemo(
    () =>
      mergeActivity(local, cloud, {
        userId: userId === ALL ? undefined : userId,
        action: action === ALL ? undefined : (action as ActivityAction),
      }),
    [local, cloud, userId, action]
  );
  const visible = rows.slice(0, shown);

  const columns: ReportColumn<ActivityEntry>[] = [
    { header: 'When', value: (e) => format(new Date(e.at), 'dd MMM yyyy, hh:mm a') },
    { header: 'Who', value: (e) => e.userName },
    {
      header: 'Role',
      value: (e) => e.role,
      render: (e) => <Badge variant={e.role === 'admin' ? 'default' : 'secondary'}>{e.role || '-'}</Badge>,
    },
    { header: 'Action', value: (e) => ACTIVITY_LABELS[e.action] ?? e.action },
    { header: 'What happened', value: (e) => e.summary },
  ];

  return (
    <ReportTable
      title="Activity log"
      description="Cancelled and edited bills, deleted records, price and stock changes. Entries cannot be edited or deleted."
      subtitle={`${rows.length} entries`}
      columns={columns}
      rows={visible}
      rowKey={(e) => e.id}
      fileName="activity-log"
      emptyText={loading ? 'Loading...' : 'Nothing logged yet'}
      toolbar={
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <Label className="text-xs">Person</Label>
            <Select value={userId} onValueChange={setUserId}>
              <SelectTrigger className="h-8 w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>Everyone</SelectItem>
                {everyone.map(([id, name]) => (
                  <SelectItem key={id} value={id}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Action</Label>
            <Select value={action} onValueChange={setAction}>
              <SelectTrigger className="h-8 w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All actions</SelectItem>
                {ACTIVITY_ACTIONS.map((a) => (
                  <SelectItem key={a} value={a}>
                    {ACTIVITY_LABELS[a]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button variant="outline" size="sm" disabled={loading} onClick={() => setReloadKey((k) => k + 1)}>
            {loading ? <Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> : <RefreshCw className="w-4 h-4 mr-1.5" />}
            Refresh
          </Button>
          {cloudNote && <span className="text-xs text-warning">{cloudNote}</span>}
          {rows.length > shown && (
            <Button variant="secondary" size="sm" onClick={() => setShown((n) => n + PAGE)}>
              Show {Math.min(PAGE, rows.length - shown)} more ({rows.length - shown} left)
            </Button>
          )}
        </div>
      }
    />
  );
}
