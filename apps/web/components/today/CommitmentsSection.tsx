'use client';

import Link from 'next/link';
import type { Counted, TodayCommitment } from '@/types/today';
import { SectionShell, Row } from './SectionShell';

export function CommitmentsSection({
  owe,
  waiting,
  resolveHints,
  unavailable,
  onPromote,
  onResolve,
  onDismiss,
}: {
  owe: Counted<TodayCommitment>;
  waiting: Counted<TodayCommitment>;
  resolveHints: Counted<TodayCommitment>;
  unavailable?: boolean;
  onPromote: (id: string) => void;
  onResolve: (id: string) => void;
  onDismiss: (id: string) => void;
}) {
  const groups = [
    { label: 'Reply received, please review', data: resolveHints, hint: true },
    { label: 'I owe', data: owe },
    { label: 'Waiting on others', data: waiting },
  ];
  const count = owe.total + waiting.total + resolveHints.total;
  const shown = groups.reduce((n, g) => n + g.data.items.length, 0);
  return (
    <SectionShell
      title="Commitments"
      count={count}
      shown={shown}
      total={count}
      empty="No open promises, and nobody owes you a reply."
      unavailable={unavailable}
    >
      {groups.flatMap((g) =>
        g.data.items.length === 0
          ? []
          : [
              <li key={`h-${g.label}`} className="pt-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {g.label} ({g.data.total})
              </li>,
              ...g.data.items.map((c) => (
                <Row key={c.id}>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm">{c.text}</div>
                    {c.dueHint && <div className="text-xs text-muted-foreground">{c.dueHint}</div>}
                  </div>
                  <Link href={`/mail?open=${encodeURIComponent(c.messageId)}`} className="shrink-0 text-xs text-primary hover:underline">
                    Source
                  </Link>
                  {g.hint ? (
                    <button type="button" onClick={() => onResolve(c.id)} className="shrink-0 text-xs text-primary hover:underline">
                      Done
                    </button>
                  ) : c.type === 'promised' ? (
                    <button type="button" onClick={() => onPromote(c.id)} className="shrink-0 text-xs text-primary hover:underline">
                      Make task
                    </button>
                  ) : null}
                  <button type="button" onClick={() => onDismiss(c.id)} className="shrink-0 text-xs text-muted-foreground hover:underline">
                    Dismiss
                  </button>
                </Row>
              )),
            ],
      )}
    </SectionShell>
  );
}
