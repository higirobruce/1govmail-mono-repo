'use client';

import type { CapabilityFlags, CapabilityKey } from '@/lib/adminApi';
import { Switch } from './Switch';

const LABELS: Record<CapabilityKey, string> = {
  signatures: 'Signatures',
  identities: 'Sender identities',
  serverPrefs: 'Server preferences',
  changePassword: 'Change password',
  twoFactor: 'Two-factor authentication',
  structuredSearch: 'Structured search',
  galSearch: 'Directory (GAL) search',
  freeBusy: 'Free/busy lookup',
  attachmentUpload: 'Attachment upload',
  inviteReply: 'Reply to meeting invites',
};

/**
 * Administrators may only narrow what a connector can do. Capabilities the
 * connector lacks are not offered; switching one off stores an override of
 * `false`, switching it back on removes the override.
 */
export function CapabilityToggles({ capabilities, overrides, onChange }: {
  capabilities: CapabilityFlags;
  overrides: Partial<Record<CapabilityKey, boolean>>;
  onChange: (next: Partial<Record<CapabilityKey, boolean>>) => void;
}) {
  const keys = (Object.keys(capabilities) as CapabilityKey[]).filter((k) => capabilities[k]);
  return (
    <ul className="divide-y divide-border/50 rounded-xl border border-border/60">
      {keys.map((k) => {
        const on = overrides[k] !== false;
        const label = LABELS[k] ?? k;
        return (
          <li key={k} className="flex items-center justify-between px-4 py-2.5">
            <span className="text-sm">{label}</span>
            <Switch
              ariaLabel={label}
              checked={on}
              onChange={(v) => {
                const next = { ...overrides };
                if (v) delete next[k];
                else next[k] = false;
                onChange(next);
              }}
            />
          </li>
        );
      })}
    </ul>
  );
}
