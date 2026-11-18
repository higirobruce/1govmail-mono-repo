'use client';

import type { ConnectorInfo } from '@/lib/adminApi';
import { cn } from '@/lib/utils';

/**
 * One radio per connector the server knows. An unavailable connector is shown
 * greyed with its reason: a missing option is a mystery, a disabled one with a
 * reason is a work item.
 */
export function ConnectorPicker({ connectors, value, onChange }: {
  connectors: ConnectorInfo[];
  value: string;
  onChange: (key: string) => void;
}) {
  return (
    <div role="radiogroup" aria-label="Mail server type" className="grid gap-3 sm:grid-cols-2">
      {connectors.map((c) => {
        const unavailable = !c.available.ok;
        const selected = value === c.key;
        return (
          <label
            key={c.key}
            className={cn(
              'flex items-start gap-3 rounded-xl border p-4 transition-colors',
              selected ? 'border-primary bg-primary/5' : 'border-border/60',
              unavailable ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer hover:border-primary/40',
            )}
          >
            <input
              type="radio"
              name="connector"
              value={c.key}
              checked={selected}
              disabled={unavailable}
              onChange={() => onChange(c.key)}
              className="mt-1"
            />
            <span className="space-y-0.5">
              <span className="block text-sm font-medium">{c.label}</span>
              <span className="block text-xs text-muted-foreground">{c.description}</span>
              {!c.available.ok && (
                <span className="block text-xs text-destructive">{c.available.reason}</span>
              )}
            </span>
          </label>
        );
      })}
    </div>
  );
}
