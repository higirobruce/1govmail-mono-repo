'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { adminApi, type ConnectorInfo } from '@/lib/adminApi';
import { AdminShell } from '@/components/admin/AdminShell';
import { InstitutionEditor } from '@/components/admin/InstitutionEditor';
import { useAdminGuard } from '@/components/admin/useAdminGuard';

export default function NewInstitutionPage() {
  const router = useRouter();
  const ready = useAdminGuard();
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ready) return;
    adminApi.connectors.list()
      .then(setConnectors)
      .catch((e) => setError(e.message ?? 'Could not load connectors'))
      .finally(() => setLoading(false));
  }, [ready]);

  if (!ready) return null;

  return (
    <AdminShell title="Add institution" back={{ href: '/admin', label: 'Institutions' }}>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <InstitutionEditor
        mode="create"
        connectors={connectors}
        connectorsLoading={loading}
        onSaved={(saved) => router.push(`/admin/institutions/${saved.id}`)}
      />
    </AdminShell>
  );
}
