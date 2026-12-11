'use client';

import Link from 'next/link';
import type { TodayDoc, TodayDocReason } from '@/types/today';
import { SectionShell, Row } from './SectionShell';

const REASON: Record<TodayDocReason, string> = {
  commented: 'New comment',
  shared: 'Shared with you',
  edited: 'Edited recently',
  favorite: 'Favorite',
};

export function DocsSection({
  items,
  total,
  unavailable,
  onNavigate,
}: {
  items: TodayDoc[];
  total: number;
  unavailable?: boolean;
  onNavigate?: () => void;
}) {
  return (
    <SectionShell
      title="Docs"
      count={total}
      shown={items.length}
      total={total}
      href="/docs"
      empty="No document activity to catch up on."
      unavailable={unavailable}
    >
      {items.map((d) => (
        <Row key={d.id}>
          <span className="shrink-0 text-base" aria-hidden>{d.emoji || '📄'}</span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium">{d.title || 'Untitled'}</div>
            <div className="text-xs text-muted-foreground">{REASON[d.reason]}</div>
          </div>
          <Link href={`/docs?open=${d.id}`} onClick={onNavigate} className="shrink-0 text-xs text-primary hover:underline">
            Open
          </Link>
        </Row>
      ))}
    </SectionShell>
  );
}
