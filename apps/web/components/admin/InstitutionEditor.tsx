'use client';

import { useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import {
  adminApi, type CapabilityKey, type ConnectorInfo, type HealthResult, type InstitutionDetail, type FieldError,
} from '@/lib/adminApi';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { ConnectorPicker } from './ConnectorPicker';
import {
  ConnectorForm, defaultConfig, fieldKey, type ConfigValue, type SecretDraft,
} from './ConnectorForm';
import { ConnectionTestPanel } from './ConnectionTestPanel';
import { CapabilityToggles } from './CapabilityToggles';

/** "Ministry of Foreign Affairs" -> "ministry-of-foreign-affairs", within the API's 39-character id rule. */
export function slugify(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 39).replace(/-+$/, '');
}

function toErrorMap(list: FieldError[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of list) out[fieldKey(e.field)] ??= e.message;
  return out;
}

function nonBlankSecrets(drafts: SecretDraft): Record<string, string> {
  return Object.fromEntries(Object.entries(drafts).filter(([, v]) => typeof v === 'string' && v !== '')) as Record<string, string>;
}

/** Cards share the settings page's visual language. */
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-border/60 bg-card p-6 space-y-4">
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function TextField({ id, label, error, hint, children }: {
  id: string; label: string; error?: string; hint?: string; children: React.ReactNode;
}) {
  return (
    <div data-field={id} className="space-y-1.5">
      <Label htmlFor={id} className="text-xs font-medium text-muted-foreground uppercase tracking-wider">{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

/**
 * The create/edit form for one institution. Create demands a passing
 * connection test; edit demands one only when connection settings changed on an
 * enabled institution, and then offers an explicit override.
 */
export function InstitutionEditor({ mode, connectors, connectorsLoading, initial, onSaved, onHealthRecorded }: {
  mode: 'create' | 'edit';
  connectors: ConnectorInfo[];
  connectorsLoading?: boolean;
  initial?: InstitutionDetail;
  onSaved: (saved: InstitutionDetail) => void;
  onHealthRecorded?: () => void;
}) {
  const editing = mode === 'edit';
  const [provider, setProvider] = useState(initial?.provider ?? '');
  const connector = connectors.find((c) => c.key === provider);

  const [label, setLabel] = useState(initial?.label ?? '');
  const [id, setId] = useState(initial?.id ?? '');
  const [idTouched, setIdTouched] = useState(false);
  const [emailDomain, setEmailDomain] = useState(initial?.emailDomain ?? '');
  const [config, setConfig] = useState<Record<string, ConfigValue>>(
    () => (initial?.config ?? {}) as Record<string, ConfigValue>,
  );
  const [secrets, setSecrets] = useState<SecretDraft>({});
  const [overrides, setOverrides] = useState<Partial<Record<CapabilityKey, boolean>>>(initial?.capabilityOverrides ?? {});

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<HealthResult | null>(null);
  const [testedSnapshot, setTestedSnapshot] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);

  // Effective config: the stored one over the connector's defaults.
  const effectiveConfig = useMemo(
    () => (connector ? { ...defaultConfig(connector), ...config } : config),
    [connector, config],
  );
  const connectionSnapshot = JSON.stringify({ provider, config: effectiveConfig, secrets });
  const baseline = useMemo(() => {
    if (!initial || !connector) return null;
    return JSON.stringify({
      provider: initial.provider,
      config: { ...defaultConfig(connector), ...(initial.config as Record<string, ConfigValue>) },
      secrets: {},
    });
  }, [initial, connector]);
  const connectionDirty = editing && baseline !== null && connectionSnapshot !== baseline;
  const testIsCurrent = testResult?.ok === true && testedSnapshot === connectionSnapshot;
  const needsTest = editing ? connectionDirty && initial?.enabled === true : true;
  const canSave = !saving && (editing ? !needsTest || testIsCurrent : Boolean(connector) && testIsCurrent);

  const touchConnection = () => { setErrors({}); setFormError(null); };

  const onLabel = (v: string) => {
    setLabel(v);
    if (!editing && !idTouched) setId(slugify(v));
  };

  const pickConnector = (key: string) => {
    const next = connectors.find((c) => c.key === key);
    setProvider(key);
    setConfig(next ? defaultConfig(next) : {});
    setSecrets({});
    setOverrides({});
    setTestResult(null);
    touchConnection();
  };

  const applyFailure = (err: unknown): string => {
    const e = err as { fieldErrors?: FieldError[]; message?: string };
    if (e?.fieldErrors?.length) {
      setErrors(toErrorMap(e.fieldErrors));
      return 'Some fields need attention.';
    }
    return e?.message ?? 'Something went wrong.';
  };

  const runTest = async (probe: { email: string; password: string }) => {
    if (!connector) return;
    setTesting(true);
    setErrors({});
    try {
      // Unchanged saved settings are re-tested server-side with the stored secrets.
      const result = editing && !connectionDirty && initial
        ? await adminApi.institutions.checkHealth(initial.id, probe)
        : await adminApi.institutions.test({
            provider,
            config: effectiveConfig,
            ...(Object.keys(nonBlankSecrets(secrets)).length ? { secrets: nonBlankSecrets(secrets) } : {}),
            probe,
          });
      setTestResult(result);
      setTestedSnapshot(connectionSnapshot);
      if (editing && !connectionDirty) onHealthRecorded?.();
    } catch (err) {
      setTestResult({ ok: false, latencyMs: 0, message: applyFailure(err) });
      setTestedSnapshot(connectionSnapshot);
    } finally {
      setTesting(false);
    }
  };

  const save = async (withoutTesting = false) => {
    if (!connector || saving) return;
    setSaving(true);
    setFormError(null);
    setErrors({});
    try {
      let saved: InstitutionDetail;
      if (editing && initial) {
        const changedSecrets = Object.fromEntries(
          Object.entries(secrets).filter(([, v]) => v === null || v !== ''),
        ) as Record<string, string | null>;
        const configChanged = JSON.stringify(effectiveConfig) !== JSON.stringify(
          { ...defaultConfig(connector), ...(initial.config as Record<string, ConfigValue>) },
        );
        saved = await adminApi.institutions.update(initial.id, {
          label,
          emailDomain,
          ...(configChanged ? { config: effectiveConfig } : {}),
          ...(Object.keys(changedSecrets).length ? { secrets: changedSecrets } : {}),
          capabilityOverrides: overrides,
          testPassed: testIsCurrent,
          ...(withoutTesting ? { saveWithoutTesting: true } : {}),
        });
      } else {
        const typed = nonBlankSecrets(secrets);
        saved = await adminApi.institutions.create({
          id, label, provider,
          ...(emailDomain ? { emailDomain } : {}),
          config: effectiveConfig,
          ...(Object.keys(typed).length ? { secrets: typed } : {}),
          capabilityOverrides: overrides,
          testPassed: true,
        });
      }
      onSaved(saved);
    } catch (err) {
      setFormError(applyFailure(err));
    } finally {
      setSaving(false);
    }
  };

  const unavailable = connector && !connector.available.ok ? connector.available.reason : null;

  return (
    <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); if (canSave) void save(); }}>
      <Section title="Mail server type">
        {editing ? (
          <p className="text-sm">{connector?.label ?? initial?.provider}</p>
        ) : connectorsLoading ? (
          <p className="text-sm text-muted-foreground">Loading connectors…</p>
        ) : (
          <ConnectorPicker connectors={connectors} value={provider} onChange={pickConnector} />
        )}
        {unavailable && <p className="text-xs text-destructive">{unavailable}</p>}
      </Section>

      <Section title="Institution">
        <TextField id="label" label="Institution name" error={errors.label}>
          <Input id="label" autoComplete="off" value={label} placeholder="Ministry of Foreign Affairs (MINAFFET)"
            aria-invalid={Boolean(errors.label)} onChange={(e) => onLabel(e.target.value)} />
        </TextField>
        {editing ? (
          <div data-field="id" className="space-y-1.5">
            <span className="block text-xs font-medium text-muted-foreground uppercase tracking-wider">Id</span>
            <p className="text-sm font-mono">{initial?.id}</p>
          </div>
        ) : (
          <TextField id="id" label="Id" error={errors.id} hint="Lowercase letters, digits and hyphens. Cannot be changed later.">
            <Input id="id" autoComplete="off" value={id} placeholder="minaffet" aria-invalid={Boolean(errors.id)}
              onChange={(e) => { setIdTouched(true); setId(e.target.value); }} />
          </TextField>
        )}
        <TextField id="emailDomain" label="Email domain" error={errors.emailDomain}
          hint="Users signing in with this domain are sent to this institution.">
          <Input id="emailDomain" autoComplete="off" value={emailDomain} placeholder="risa.gov.rw"
            aria-invalid={Boolean(errors.emailDomain)} onChange={(e) => setEmailDomain(e.target.value)} />
        </TextField>
      </Section>

      {connector && (
        <>
          <Section title="Connection">
            <ConnectorForm
              connector={connector}
              mode={mode}
              value={effectiveConfig}
              onChange={(v) => { setConfig(v); touchConnection(); }}
              secretsSet={initial?.secretsSet ?? []}
              secrets={secrets}
              onSecretsChange={(s) => { setSecrets(s); touchConnection(); }}
              errors={errors}
            />
          </Section>

          <Section title="Test the connection">
            <ConnectionTestPanel
              onTest={runTest}
              result={testResult}
              stale={testResult !== null && testedSnapshot !== connectionSnapshot}
              busy={testing}
              hint={editing && !connectionDirty
                ? 'Re-checks the saved settings against the server and records the result.'
                : editing && (initial?.secretsSet ?? []).some((k) => secrets[k] === undefined || secrets[k] === '')
                  ? 'To test changed settings, re-enter the secrets: stored ones cannot be used for a test.'
                  : undefined}
            />
          </Section>

          <Section title="Features">
            <CapabilityToggles capabilities={connector.capabilities} overrides={overrides} onChange={setOverrides} />
          </Section>
        </>
      )}

      {formError && (
        <div role="alert" className="text-sm text-destructive bg-destructive/10 border border-destructive/20 rounded-lg px-3 py-2">
          {formError}
        </div>
      )}

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={!canSave}>
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
          Save
        </Button>
        {editing && needsTest && (
          <Button type="button" variant="outline" disabled={saving || testIsCurrent} onClick={() => void save(true)}>
            Save without testing
          </Button>
        )}
        {!editing && !testIsCurrent && (
          <span className="text-xs text-muted-foreground">Save unlocks once the connection test passes.</span>
        )}
      </div>
    </form>
  );
}
