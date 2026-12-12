'use client';

import { cn } from '@/lib/utils';

export interface RailEntry {
  id: string;
  label: string;
  status: string;
  complete: boolean;
}

/** Sticky outline: where the briefing's chapters are, how each stands, one click to jump. */
export function OutlineRail({
  entries,
  activeId,
  onJump,
}: {
  entries: RailEntry[];
  activeId: string;
  onJump: (id: string) => void;
}) {
  return (
    <nav aria-label="Sections of your day" className="sticky top-0 hidden w-52 shrink-0 self-start pt-1.5 lg:block">
      <div className="px-3 pb-2 text-micro font-semibold uppercase tracking-wider text-ink-3">Your day</div>
      <ul className="space-y-0.5">
        {entries.map((e) => (
          <li key={e.id}>
            <button
              type="button"
              onClick={() => onJump(e.id)}
              aria-current={e.id === activeId ? 'true' : undefined}
              className={cn(
                'flex w-full items-start gap-2.5 rounded-lg px-3 py-2 text-left transition-colors hover:bg-muted',
                e.id === activeId && 'bg-primary/10',
              )}
            >
              <span
                aria-hidden
                className={cn(
                  'mt-1.5 h-2 w-2 shrink-0 rounded-full',
                  e.complete ? 'bg-success' : e.id === activeId ? 'bg-primary' : 'bg-border-strong',
                )}
              />
              <span className="min-w-0">
                <span className="block text-ui font-semibold text-foreground">{e.label}</span>
                <span className={cn('block text-xs', e.complete ? 'font-semibold text-success' : 'text-ink-3')}>
                  {e.status}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
