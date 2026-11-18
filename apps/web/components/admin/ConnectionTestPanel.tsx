'use client';

import { useState } from 'react';
import { Loader2, CheckCircle2, XCircle } from 'lucide-react';
import type { HealthResult } from '@/lib/adminApi';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';

/**
 * Tries the form's settings against the real server with a mailbox the
 * administrator supplies. The probe credentials live only in this component's
 * state and are handed to `onTest`; they are never stored.
 */
export function ConnectionTestPanel({ onTest, result, stale, busy, hint }: {
  onTest: (probe: { email: string; password: string }) => void | Promise<void>;
  result: HealthResult | null;
  /** The settings changed after `result` was produced. */
  stale: boolean;
  busy: boolean;
  hint?: string;
}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        {hint ?? 'Sign in to the server with a real mailbox to prove these settings work. The password is used once and never stored.'}
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="probe-email" className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
            Test mailbox
          </Label>
          <Input id="probe-email" type="email" autoComplete="off" placeholder="it.support@risa.gov.rw" value={email}
            onChange={(e) => setEmail(e.target.value)} disabled={busy} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="probe-password" className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
            Test password
          </Label>
          <Input id="probe-password" type="password" autoComplete="off" value={password}
            onChange={(e) => setPassword(e.target.value)} disabled={busy} />
        </div>
      </div>
      <div className="flex items-center gap-3">
        <Button type="button" variant="outline" size="sm" disabled={busy || !email || !password}
          onClick={async () => {
            try { await onTest({ email, password }); } finally { setPassword(''); }
          }}>
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
          Test connection
        </Button>
        {result && (
          <span role="status"
            className={`inline-flex items-center gap-1.5 text-sm ${result.ok ? 'text-emerald-600' : 'text-destructive'}`}>
            {result.ok ? <CheckCircle2 className="w-4 h-4" /> : <XCircle className="w-4 h-4" />}
            <span>{result.message}</span>
            {result.latencyMs != null && <span className="text-muted-foreground">({result.latencyMs} ms)</span>}
          </span>
        )}
      </div>
      {result && stale && (
        <p className="text-xs text-muted-foreground">Settings changed since this test. Run it again.</p>
      )}
    </div>
  );
}
