'use client';

import { formatDistanceToNow } from 'date-fns';
import { cn } from '@/lib/utils';

/**
 * Health is always dated. A bare green tick for a server that died last week
 * is worse than showing nothing, so the age is the primary text.
 */
export function HealthBadge({ ok, lastHealthAt }: {
  ok: boolean | null;
  lastHealthAt: string | Date | null;
}) {
  if (lastHealthAt == null || ok == null) {
    return <span className="text-xs text-muted-foreground">Never checked</span>;
  }
  const when = formatDistanceToNow(new Date(lastHealthAt), { addSuffix: true });
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <span
        aria-hidden
        className={cn('h-1.5 w-1.5 rounded-full', ok ? 'bg-emerald-500' : 'bg-destructive')}
      />
      <span className={cn(!ok && 'text-destructive')}>{ok ? 'Passed' : 'Failed'}</span>
      <span>· checked {when}</span>
    </span>
  );
}
