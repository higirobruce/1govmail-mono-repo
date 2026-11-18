'use client';

import { format } from 'date-fns';
import { cn } from '@/lib/utils';
import type { HealthRecord } from '@/lib/adminApi';

/**
 * Past connection checks, newest first. Nothing polls the server: a row exists
 * only because an administrator ran a test, so every row carries its absolute
 * date and the empty state says "no checks", never "healthy".
 */
export function HealthHistory({ rows, error }: { rows: HealthRecord[]; error?: boolean }) {
  const sorted = [...rows].sort(
    (a, b) => new Date(b.checkedAt).getTime() - new Date(a.checkedAt).getTime(),
  );

  return (
    <section aria-labelledby="health-history-heading" className="space-y-2">
      <h2 id="health-history-heading" className="text-sm font-semibold">Check history</h2>
      <p className="text-xs text-muted-foreground">
        Recorded only when an administrator runs a test. Nothing monitors this server in the background. Shows the most recent 20 checks.
      </p>
      {error ? (
        <p role="alert" className="text-sm text-destructive">Could not load check history.</p>
      ) : sorted.length === 0 ? (
        <p className="text-sm text-muted-foreground">No checks recorded yet.</p>
      ) : (
        <ul className="divide-y rounded-md border">
          {sorted.map((r) => (
            <li key={r.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-3 py-2 text-sm">
              <span className={cn('w-14 shrink-0 text-xs font-medium', r.ok ? 'text-emerald-600' : 'text-destructive')}>
                {r.ok ? 'Passed' : 'Failed'}
              </span>
              <time dateTime={r.checkedAt} className="shrink-0 text-xs text-muted-foreground">
                {format(new Date(r.checkedAt), 'd MMM yyyy, HH:mm zzz')}
              </time>
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{r.latencyMs} ms</span>
              <span className="min-w-0 flex-1 break-words">{r.message}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
