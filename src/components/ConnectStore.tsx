import { useState } from 'react';
import { Store } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { saveConnection } from '@/lib/runtimeConfig';
import { decodeStoreCode } from '@/lib/storeCode';

/**
 * First start of a packaged app: connect it to the shop's database by pasting the store code once.
 * The code is not a login; staff sign in with their own accounts after this.
 */
export function ConnectStore() {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');

  const connect = () => {
    const result = decodeStoreCode(code);
    if (!result.ok) {
      setError(result.error ?? 'That code did not work.');
      return;
    }
    saveConnection(result.config);
    window.location.reload();
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-6">
      <div className="w-full max-w-md space-y-5 rounded-2xl border bg-card p-6 shadow-sm">
        <div className="space-y-2 text-center">
          <Store className="mx-auto h-10 w-10 text-primary" />
          <h1 className="text-2xl font-bold">Connect your store</h1>
          <p className="text-sm text-muted-foreground">
            Paste the store code your supplier gave you. You only do this once on this computer.
          </p>
        </div>
        <div className="space-y-1">
          <Label htmlFor="store-code">Store code</Label>
          <Textarea
            id="store-code"
            value={code}
            onChange={(e) => {
              setCode(e.target.value);
              setError('');
            }}
            placeholder="MSP1-..."
            rows={4}
            className="font-mono text-xs"
            autoFocus
          />
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
        <Button className="w-full" onClick={connect}>
          Connect
        </Button>
        <p className="text-xs text-muted-foreground text-center">
          The code only says which store this is. Staff still sign in with their own accounts afterwards.
        </p>
      </div>
    </div>
  );
}
