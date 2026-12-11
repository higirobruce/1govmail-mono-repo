'use client';

import Link from 'next/link';
import type { TodayMail } from '@/types/today';
import { SectionShell, Row } from './SectionShell';

/** Card text is model output derived from external mail: rendered as text nodes only. */
export function MailSection({
  items,
  total,
  unavailable,
  onNavigate,
}: {
  items: TodayMail[];
  total: number;
  unavailable?: boolean;
  onNavigate?: () => void;
}) {
  return (
    <SectionShell
      title="Mail that needs you"
      count={total}
      shown={items.length}
      total={total}
      href="/mail"
      empty="Nothing in your inbox is waiting on you."
      unavailable={unavailable}
    >
      {items.map((m) => (
        <Row key={m.messageId}>
          <span
            className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${m.unread ? 'bg-primary' : 'bg-transparent'}`}
            aria-label={m.unread ? 'Unread' : undefined}
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <span className="truncate text-sm font-medium">{m.subject || '(no subject)'}</span>
            </div>
            <div className="truncate text-xs text-muted-foreground">{m.from}</div>
            <p className="mt-0.5 line-clamp-2 text-sm">{m.gist}</p>
            {m.reasons.length > 0 && (
              <div className="mt-1 flex flex-wrap gap-1.5">
                {m.reasons.map((r) => (
                  <span key={r} className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                    {r}
                  </span>
                ))}
              </div>
            )}
          </div>
          <Link
            href={`/mail?open=${encodeURIComponent(m.messageId)}`}
            onClick={onNavigate}
            className="shrink-0 text-xs text-primary hover:underline"
          >
            Open
          </Link>
        </Row>
      ))}
    </SectionShell>
  );
}
