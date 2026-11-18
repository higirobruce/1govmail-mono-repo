'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { adminApi, type ConnectorInfo, type HealthRecord, type InstitutionDetail } from '@/lib/adminApi';
import { useConfirmStore } from '@/stores/confirm.store';
import { AdminShell } from '@/components/admin/AdminShell';
import { InstitutionEditor } from '@/components/admin/InstitutionEditor';
import { HealthBadge } from '@/components/admin/HealthBadge';
import { HealthHistory } from '@/components/admin/HealthHistory';
import { useAdminGuard } from '@/components/admin/useAdminGuard';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';

export default function InstitutionDetailPage() {
  const { id } = useParams<{ id: string }>();
  const ready = useAdminGuard();
  const confirm = useConfirmStore((s) => s.confirm);
  const [institution, setInstitution] = useState<InstitutionDetail | null>(null);
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  const [history, setHistory] = useState<HealthRecord[]>([]);
  const [historyError, setHistoryError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Bumped on save so the editor remounts with the freshly saved values.
  const [revision, setRevision] = useState(0);

  const load = useCallback(async () => {
    try {
      const [inst, conns] = await Promise.all([adminApi.institutions.get(id), adminApi.connectors.list()]);
      setInstitution(inst);
      setConnectors(conns);
      // History is secondary: if it fails the page still works, but the panel
      // must say it does not know, never that there are no checks.
      try {
        setHistory(await adminApi.institutions.healthHistory(id));
        setHistoryError(false);
      } catch {
        setHistoryError(true);
      }
      setError(null);
    } catch (e: any) {
      setError(e.message ?? 'Could not load this institution');
    }
  }, [id]);

  useEffect(() => { if (ready) void load(); }, [ready, load]);

  if (!ready) return null;
  if (!institution) {
    return (
      <AdminShell title="Institution" back={{ href: '/admin', label: 'Institutions' }}>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p>
          : <p className="text-sm text-muted-foreground">Loading…</p>}
      </AdminShell>
    );
  }

  const setEnabled = async (enabled: boolean) => {
    try {
      const r = await adminApi.institutions.setEnabled(institution.id, enabled);
      setInstitution({ ...institution, enabled: r.enabled });
      setError(null);
      setNotice(enabled ? 'Institution enabled.'
        : `Institution disabled. ${r.revokedSessions} session${r.revokedSessions === 1 ? '' : 's'} signed out.`);
    } catch (e: any) {
      setError(e.message ?? 'Could not change the institution');
    }
  };

  const askDisable = () => {
    const n = institution.activeSessions;
    confirm({
      title: `Disable ${institution.label}?`,
      description:
        `${n} ${n === 1 ? 'person is' : 'people are'} signed in right now. `
        + 'Disabling signs them all out, and no one at this institution can sign in until it is enabled again.',
      confirmLabel: 'Disable',
      destructive: true,
      onConfirm: () => void setEnabled(false),
    });
  };

  return (
    <AdminShell
      title={institution.label}
      back={{ href: '/admin', label: 'Institutions' }}
      actions={
        institution.enabled
          ? <Button variant="outline" size="sm" onClick={askDisable}>Disable institution</Button>
          : <Button size="sm" onClick={() => void setEnabled(true)}>Enable institution</Button>
      }
    >
      <div className="flex flex-wrap items-center gap-3">
        <Badge variant={institution.enabled ? 'secondary' : 'outline'}>
          {institution.enabled ? 'Enabled' : 'Disabled'}
        </Badge>
        <HealthBadge ok={institution.lastHealthOk} lastHealthAt={institution.lastHealthAt} />
      </div>
      {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <InstitutionEditor
        key={revision}
        mode="edit"
        connectors={connectors}
        initial={institution}
        onHealthRecorded={() => void load()}
        onSaved={(saved) => {
          setInstitution({ ...institution, ...saved });
          setRevision((r) => r + 1);
          setError(null);
          setNotice('Saved.');
        }}
      />
      <HealthHistory rows={history} error={historyError} />
    </AdminShell>
  );
}
