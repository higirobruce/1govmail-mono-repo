'use client';

import Link from 'next/link';
import { Video, FileText } from 'lucide-react';
import type { TodayEvent } from '@/types/today';
import { SectionShell, Row } from './SectionShell';

const MIN_GAP_MS = 30 * 60_000;
const MEETING_LINK = /https?:\/\/\S*(zoom\.us|teams\.microsoft\.com|meet\.google\.com|webex\.com|jitsi)\S*/i;

export function meetingLink(location: string | null): string | null {
  const m = location ? MEETING_LINK.exec(location) : null;
  return m ? m[0] : null;
}

const fmt = (iso: string | number) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

type Item = { kind: 'event'; e: TodayEvent } | { kind: 'gap'; from: number; to: number };

/** Events in order, with 30+ minute free gaps between them (timed events only). */
export function buildTimeline(events: TodayEvent[]): Item[] {
  const out: Item[] = [];
  let cursor: number | null = null;
  for (const e of events) {
    if (!e.allDay) {
      const s = new Date(e.startAt).getTime();
      if (cursor !== null && s - cursor >= MIN_GAP_MS) out.push({ kind: 'gap', from: cursor, to: s });
      cursor = Math.max(cursor ?? 0, new Date(e.endAt).getTime());
    }
    out.push({ kind: 'event', e });
  }
  return out;
}

export function TodayTimeline({ events, available }: { events: TodayEvent[]; available: boolean }) {
  if (!available) {
    return (
      <SectionShell title="Today's schedule" count={0} empty="" unavailable href="/calendar">
        {null}
      </SectionShell>
    );
  }
  const items = buildTimeline(events);
  return (
    <SectionShell
      title="Today's schedule"
      count={events.length}
      href="/calendar"
      empty="No meetings today. A clear day."
    >
      {items.map((it, i) =>
        it.kind === 'gap' ? (
          <li key={`g${i}`} className="py-1.5 text-xs italic text-muted-foreground">
            Free {fmt(it.from)}–{fmt(it.to)}
          </li>
        ) : (
          <Row key={it.e.id}>
            <div className="w-24 shrink-0 text-sm tabular-nums text-muted-foreground">
              {it.e.allDay ? 'All day' : `${fmt(it.e.startAt)}`}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{it.e.title}</div>
              {it.e.location && !meetingLink(it.e.location) && (
                <div className="truncate text-xs text-muted-foreground">{it.e.location}</div>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {meetingLink(it.e.location) && (
                <a
                  href={meetingLink(it.e.location)!}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                >
                  <Video className="h-3.5 w-3.5" aria-hidden /> Join
                </a>
              )}
              {it.e.minutesDocId && (
                <Link
                  href={`/docs?open=${it.e.minutesDocId}`}
                  className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                >
                  <FileText className="h-3.5 w-3.5" aria-hidden /> Minutes
                </Link>
              )}
            </div>
          </Row>
        ),
      )}
    </SectionShell>
  );
}
