'use client';

import type { Ribbon } from '@/lib/today/ribbon';

/** The day as a strip: meetings are blocks, free time is the empty space, red line is now. */
export function DayRibbon({ ribbon, onPick }: { ribbon: Ribbon; onPick: (drawer: 'next' | 'day') => void }) {
  return (
    <div className="mt-6" role="group" aria-label="Your day at a glance">
      <div className="relative h-9 rounded-lg bg-muted">
        {ribbon.blocks.map((b) => (
          <button
            key={b.id}
            type="button"
            aria-label={b.aria}
            title={b.aria}
            disabled={!b.drawer}
            onClick={() => b.drawer && onPick(b.drawer)}
            className={`absolute top-1.5 bottom-1.5 rounded-md transition-opacity hover:opacity-80 disabled:cursor-default disabled:hover:opacity-100 ${
              b.past ? 'bg-border-strong' : b.drawer === 'next' ? 'bg-primary' : 'bg-accent'
            }`}
            style={{ left: `${b.leftPct}%`, width: `${b.widthPct}%` }}
          />
        ))}
        {ribbon.nowPct !== null && (
          <div
            aria-hidden
            className="absolute -top-1.5 -bottom-1.5 w-0.5 rounded bg-destructive"
            style={{ left: `${ribbon.nowPct}%` }}
          />
        )}
      </div>
      <div className="relative mt-1 h-4 text-micro text-ink-3" aria-hidden>
        {ribbon.ticks.map((t) => (
          <span key={t.label} className="absolute" style={{ left: `${t.leftPct}%` }}>
            {t.label}
          </span>
        ))}
      </div>
    </div>
  );
}
