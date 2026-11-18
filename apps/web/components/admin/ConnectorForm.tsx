'use client';

import type { ConnectorField, ConnectorInfo } from '@/lib/adminApi';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Switch } from './Switch';

export type ConfigValue = string | number | boolean | undefined;

/** `string` sets a new secret, `null` asks to clear it; absent keeps the stored one. */
export type SecretDraft = Record<string, string | null>;

/** Initial config for a connector: each non-secret field's declared default. */
export function defaultConfig(connector: ConnectorInfo): Record<string, ConfigValue> {
  const out: Record<string, ConfigValue> = {};
  for (const f of connector.fields) {
    if (!f.secret && f.default !== undefined) out[f.key] = f.default;
  }
  return out;
}

/** The server may report a path ("config.ntlmDomain"); the form keys by field. */
export function fieldKey(field: string): string {
  return field.startsWith('config.') ? field.slice('config.'.length)
    : field.startsWith('secrets.') ? field.slice('secrets.'.length)
    : field;
}

const SELECT_CLASS =
  'h-9 w-full px-2 text-sm rounded-md border border-border/60 bg-muted/50 text-foreground focus:outline-none focus:ring-1 focus:ring-primary/20 focus:border-primary/30 aria-invalid:border-destructive';

/**
 * Renders a connector's field schema. This is the ONLY place that maps a
 * FieldType to an input control, so a new connector needs no frontend change.
 * Secret fields are always empty password inputs, labelled set or not set: a
 * secret value is never sent to the browser.
 */
export function ConnectorForm({
  connector, value, onChange, mode = 'create', secretsSet, secrets = {}, onSecretsChange, errors = {}, disabled,
}: {
  connector: ConnectorInfo;
  value: Record<string, ConfigValue>;
  onChange?: (next: Record<string, ConfigValue>) => void;
  mode?: 'create' | 'edit';
  /** Keys of secrets already stored on the server. */
  secretsSet: string[];
  secrets?: SecretDraft;
  onSecretsChange?: (next: SecretDraft) => void;
  /** Server field errors, keyed by field key. */
  errors?: Record<string, string>;
  disabled?: boolean;
}) {
  const setValue = (key: string, v: ConfigValue) => onChange?.({ ...value, [key]: v });

  const renderControl = (f: ConnectorField, id: string, invalid: boolean) => {
    const current = value[f.key] ?? f.default;
    // A secret field is a password input whatever its declared type: its value
    // must travel through `secrets`, never `config`.
    const kind = f.secret ? 'password' : f.type;
    switch (kind) {
      case 'boolean':
        return (
          <Switch id={id} ariaLabel={f.label} checked={Boolean(current)} disabled={disabled}
            onChange={(v) => setValue(f.key, v)} />
        );
      case 'number':
        return (
          <Input id={id} type="number" aria-invalid={invalid} disabled={disabled}
            placeholder={f.placeholder} value={current === undefined ? '' : String(current)}
            onChange={(e) => setValue(f.key, e.target.value === '' ? undefined : Number(e.target.value))} />
        );
      case 'select':
        return (
          <select id={id} aria-invalid={invalid} disabled={disabled} className={SELECT_CLASS}
            value={current === undefined ? '' : String(current)}
            onChange={(e) => setValue(f.key, e.target.value)}>
            {!f.required && current === undefined && <option value="">—</option>}
            {(f.options ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        );
      case 'password':
        return (
          <Input id={id} type="password" autoComplete="new-password" aria-invalid={invalid}
            disabled={disabled || secrets[f.key] === null} placeholder={f.placeholder}
            value={secrets[f.key] ?? ''}
            onChange={(e) => onSecretsChange?.({ ...secrets, [f.key]: e.target.value })} />
        );
      case 'host':
      case 'text':
      default:
        return (
          <Input id={id} type="text" aria-invalid={invalid} disabled={disabled} placeholder={f.placeholder}
            value={current === undefined ? '' : String(current)}
            onChange={(e) => setValue(f.key, e.target.value)} />
        );
    }
  };

  return (
    <div className="space-y-5">
      {connector.fields.map((f) => {
        const id = `field-${f.key}`;
        const error = errors[f.key];
        const isSecret = f.secret || f.type === 'password';
        const stored = secretsSet.includes(f.key);
        const clearing = secrets[f.key] === null;
        return (
          <div key={f.key} data-field={f.key} className="space-y-1.5">
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor={id} className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                {f.label}{f.required && !isSecret ? <span aria-hidden className="text-destructive"> *</span> : null}
              </Label>
              {isSecret && (
                <span className="text-xs text-muted-foreground">
                  {clearing ? 'Will be cleared' : stored ? 'Set' : 'Not set'}
                </span>
              )}
            </div>
            {renderControl(f, id, Boolean(error))}
            {isSecret && mode === 'edit' && stored && (
              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                {clearing ? (
                  <Button type="button" variant="ghost" size="sm"
                    onClick={() => { const { [f.key]: _drop, ...rest } = secrets; onSecretsChange?.(rest); }}>
                    Keep the stored value
                  </Button>
                ) : (
                  <>
                    <span>Leave blank to keep the stored value.</span>
                    <Button type="button" variant="ghost" size="sm"
                      aria-label={`Clear stored ${f.label.toLowerCase()}`}
                      onClick={() => onSecretsChange?.({ ...secrets, [f.key]: null })}>
                      Clear
                    </Button>
                  </>
                )}
              </div>
            )}
            {f.help && <p className="text-xs text-muted-foreground">{f.help}</p>}
            {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
          </div>
        );
      })}
    </div>
  );
}
