import { useState } from 'react';
import { Monitor } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { cleanTillCode, getTill, saveTill } from '@/lib/till';

/**
 * This PC's till name and short code. The code starts bill numbers made here, so give each PC a
 * different one (T1, T2, ...). It is a label, not a login: nobody has to enter anything to use it.
 */
export function TillSettings() {
  const [saved, setSaved] = useState(() => getTill());
  const [name, setName] = useState(saved.name);
  const [code, setCode] = useState(saved.code);

  const changed = name.trim() !== saved.name || cleanTillCode(code) !== saved.code;

  const save = () => {
    const next = saveTill({ name, code });
    setSaved(next);
    setName(next.name);
    setCode(next.code);
    toast.success('Till saved');
  };

  return (
    <Card className="glass-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Monitor className="w-5 h-5 text-primary" />
          This till
        </CardTitle>
        <CardDescription>
          Every bill, shift and cash entry made on this PC is marked with it, so several tills can work at once.
          Give each PC its own code.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
          <div className="space-y-1">
            <Label htmlFor="till-name">Name</Label>
            <Input id="till-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Front counter" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="till-code">Bill code</Label>
            <Input
              id="till-code"
              value={code}
              onChange={(e) => setCode(cleanTillCode(e.target.value))}
              placeholder="T1"
              maxLength={6}
            />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">Till id: {saved.id.replace('till-', '').slice(0, 8)} (never changes)</p>
        <Button onClick={save} disabled={!changed}>
          Save till
        </Button>
      </CardContent>
    </Card>
  );
}
