'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Plus } from 'lucide-react';
import { adminApi, type ConnectorInfo, type InstitutionSummary } from '@/lib/adminApi';
import { AdminShell } from '@/components/admin/AdminShell';
import { HealthBadge } from '@/components/admin/HealthBadge';
import { useAdminGuard } from '@/components/admin/useAdminGuard';
import { Badge } from '@/components/ui/badge';
import { buttonVariants } from '@/components/ui/button';

export default function AdminHomePage() {
  const ready = useAdminGuard();
  const [institutions, setInstitutions] = useState<InstitutionSummary[] | null>(null);
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ready) return;
    Promise.all([adminApi.institutions.list(), adminApi.connectors.list()])
      .then(([inst, conns]) => { setInstitutions(inst); setConnectors(conns); })
      .catch((e) => setError(e.message ?? 'Could not load institutions'));
  }, [ready]);

  if (!ready) return null;

  const connectorLabel = (key: string) => connectors.find((c) => c.key === key)?.label ?? key;

  return (
    <AdminShell
      title="Institutions"
      actions={
        <Link href="/admin/institutions/new" className={buttonVariants({ size: 'sm' })}>
          <Plus className="w-4 h-4" /> Add institution
        </Link>
      }
    >
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!institutions && !error && <p className="text-sm text-muted-foreground">Loading institutions…</p>}
      {institutions && institutions.length === 0 && (
        <p className="text-sm text-muted-foreground">No institutions yet. Add the first mail server.</p>
      )}
      {institutions && institutions.length > 0 && (
        <ul className="divide-y divide-border/50 rounded-2xl border border-border/60 bg-card">
          {institutions.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <div className="space-y-0.5">
                <Link href={`/admin/institutions/${i.id}`} className="text-sm font-medium hover:underline">
                  {i.label}
                </Link>
                <p className="text-xs text-muted-foreground">
                  {i.emailDomain ?? 'No email domain'} · {i.id}
                </p>
              </div>
              <div className="flex items-center gap-4">
                <span className="text-xs">{connectorLabel(i.provider)}</span>
                <Badge variant={i.enabled ? 'secondary' : 'outline'}>{i.enabled ? 'Enabled' : 'Disabled'}</Badge>
                <HealthBadge ok={i.lastHealthOk} lastHealthAt={i.lastHealthAt} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </AdminShell>
  );
}
