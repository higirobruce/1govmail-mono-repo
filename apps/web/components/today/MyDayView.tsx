'use client';

import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { useTodayStore } from '@/stores/today.store';
import { useAuthStore } from '@/stores/auth.store';
import { buildBriefing, type ActSpec, type BItem, type Chapter, type Drawer } from '@/lib/today/briefing';
import { buildRibbon } from '@/lib/today/ribbon';
import { ChapterBlock, type ChapterView } from './ChapterBlock';
import { DayRibbon } from './DayRibbon';
import { OutlineRail, type RailEntry } from './OutlineRail';

const CHAPTER_ORDER: Chapter['id'][] = ['now', 'mail', 'loose', 'docs'];
const META: Record<Chapter['id'], { label: string; rail: string }> = {
  now: { label: 'RIGHT NOW', rail: 'Right now' },
  mail: { label: 'WAITING ON YOU', rail: 'Waiting on you' },
  loose: { label: 'LOOSE ENDS', rail: 'Loose ends' },
  docs: { label: 'WORTH A LOOK', rail: 'Worth a look' },
};
const SECTION_NAMES: Record<string, string> = { mail: 'mail', tasks: 'tasks', commitments: 'promises', docs: 'documents' };

function useNow(everyMs = 60_000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

/**
 * My Day as a short written briefing. Rendered by both the /today tab and the modal.
 * Nothing is dumped: the page is prose, and details open only when the user taps a phrase.
 */
export function MyDayView({ onNavigate }: { onNavigate?: () => void }) {
  const { data, loading, error, load, handled, markHandled } = useTodayStore();
  const name = useAuthStore((s) => s.user?.displayName)?.split(' ')[0] ?? null;
  const now = useNow();

  // The open drawer's items are frozen when it opens, so handled items stay visible
  // (struck through) until the drawer is closed, even after the data reloads.
  const [open, setOpen] = useState<{ chapter: string; drawer: string; snapshot: Drawer } | null>(null);
  const [openItem, setOpenItem] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [activeId, setActiveId] = useState<string>('now');

  useEffect(() => {
    void load();
  }, [load]);

  const briefing = useMemo(
    () => (data ? buildBriefing(data, { now, name, handled, handledCount: handled.size }) : null),
    [data, now, name, handled],
  );
  const ribbon = useMemo(
    () => (data && briefing ? buildRibbon(data.events.items, now, briefing.focusEventId) : null),
    [data, briefing, now],
  );

  // A chapter that has vanished but whose items the user handled this session is "done",
  // not "never had anything": derive that from the handled keys, no extra state needed.
  const hadOpen = useMemo(() => {
    const had: Record<string, boolean> = {};
    for (const k of handled) {
      if (k.startsWith('mail:')) had.mail = true;
      else if (k.startsWith('task:') || k.startsWith('commit:')) had.loose = true;
      else if (k.startsWith('doc:')) had.docs = true;
    }
    return had;
  }, [handled]);

  const views: ChapterView[] = useMemo(() => {
    if (!briefing) return [];
    const byId = new Map(briefing.chapters.map((c) => [c.id, c]));
    const out: ChapterView[] = [];
    for (const id of CHAPTER_ORDER) {
      const c = byId.get(id);
      if (c) out.push({ id, label: c.label, complete: false, segs: c.segs, drawers: c.drawers });
      else if (hadOpen[id])
        out.push({
          id, label: META[id].label, complete: true, drawers: {},
          segs: [{ kind: 'text', text: 'Everything here is handled. Nicely done.' }],
        });
    }
    return out;
  }, [briefing, hadOpen]);

  const rail: RailEntry[] = useMemo(() => {
    const byId = new Map((briefing?.chapters ?? []).map((c) => [c.id, c]));
    return views.map((v) => ({
      id: v.id,
      label: META[v.id as Chapter['id']].rail,
      status: v.complete ? 'All handled' : byId.get(v.id as Chapter['id'])?.status ?? '',
      complete: v.complete,
    }));
  }, [views, briefing]);

  const toggleDrawer = (chapter: string, drawer: string) => {
    if (open?.chapter === chapter && open.drawer === drawer) {
      setOpen(null);
      setOpenItem(null);
      return;
    }
    const snapshot = briefing?.chapters.find((c) => c.id === chapter)?.drawers[drawer];
    if (!snapshot) return;
    setOpen({ chapter, drawer, snapshot });
    setOpenItem((snapshot.items.find((i) => i.countable && !handled.has(i.key)) ?? snapshot.items[0])?.key ?? null);
    setShowAll(false);
    setActiveId(chapter);
  };

  const jump = (id: string) => {
    setActiveId(id);
    document.getElementById(`my-day-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const run = async (act: ActSpec, item: BItem) => {
    try {
      switch (act.kind) {
        case 'task-done': await api.tasks.update(act.id, { status: 'DONE' }); break;
        case 'task-tomorrow': await api.tasks.update(act.id, { dueDate: new Date(Date.now() + 86_400_000).toISOString() }); break;
        case 'commit-promote': await api.mail.promoteCommitment(act.id); break;
        case 'commit-done': await api.mail.updateCommitment(act.id, 'done'); break;
        case 'commit-dismiss': await api.mail.updateCommitment(act.id, 'dismissed'); break;
        case 'dismiss': break; // local only: hides it for this session
        default: return;
      }
    } catch {
      toast.error('Could not update that. Please try again.');
      return;
    }
    // Triage flow: after handling an item, open the next unhandled one in the same drawer.
    const next = open?.snapshot.items.find((i) => i.key !== item.key && i.countable && !handled.has(i.key));
    setOpenItem(next?.key ?? null);
    markHandled(item.key);
    void load();
  };

  const onHref = (item: BItem, handles: boolean) => {
    if (handles) markHandled(item.key);
    onNavigate?.();
  };

  if (!data || !briefing || !ribbon) {
    return (
      <div className="p-8 text-sm text-muted-foreground" role="status">
        {error ? (
          <>
            Could not load My Day. <button className="text-primary underline" onClick={() => void load()}>Retry</button>
          </>
        ) : (
          'Putting your day together…'
        )}
      </div>
    );
  }

  const total = handled.size + briefing.remaining;
  const failed = data.unavailable.filter((u) => u !== 'events').map((u) => SECTION_NAMES[u] ?? u);
  const dateLabel = now.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' }).toUpperCase();
  const timeLabel = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

  return (
    <div className="flex gap-9 p-4 pb-12 sm:p-6 lg:pl-5 lg:pr-10" aria-busy={loading}>
      <OutlineRail entries={rail} activeId={open?.chapter ?? activeId} onJump={jump} />

      <div className="min-w-0 max-w-[720px] flex-1">
        <div className="flex items-center gap-3">
          <div className="text-micro font-semibold uppercase tracking-wider text-ink-3">
            {dateLabel} · {timeLabel}
          </div>
          {total > 0 && (
            <div className="ml-auto flex items-center gap-2" role="status" aria-label={`${handled.size} of ${total} handled`}>
              <div className="h-1.5 w-24 overflow-hidden rounded-full bg-muted" aria-hidden>
                <div className="h-full rounded-full bg-success transition-all" style={{ width: `${Math.round((handled.size / total) * 100)}%` }} />
              </div>
              <span className="text-xs font-semibold text-ink-2">
                {handled.size} of {total} handled
              </span>
            </div>
          )}
        </div>
        <h2 className="mt-2.5 text-[34px] font-bold leading-[1.15] tracking-tight text-foreground">{briefing.greeting}</h2>
        <p className="mt-2 text-[17px] text-ink-2">{briefing.subtitle}</p>

        <DayRibbon
          ribbon={ribbon}
          onPick={(drawer) => (setActiveId('now'), toggleDrawer('now', drawer))}
        />

        <div className="ml-[5px] mt-7 border-l-2 border-border">
          {views.map((v) => (
            <ChapterBlock
              key={v.id}
              chapter={v}
              openDrawer={open?.chapter === v.id ? open.drawer : null}
              drawerData={open?.chapter === v.id ? open.snapshot : null}
              openItem={openItem}
              handled={handled}
              showAll={showAll}
              onToggleDrawer={(d) => toggleDrawer(v.id, d)}
              onToggleItem={(k) => setOpenItem(openItem === k ? null : k)}
              onShowAll={() => setShowAll(true)}
              onClose={() => (setOpen(null), setOpenItem(null))}
              onRun={run}
              onHref={onHref}
            />
          ))}
          <section className="relative pl-7">
            <span aria-hidden className="absolute -left-[8px] top-2 h-3.5 w-3.5 rounded-full bg-success" />
            <p className="text-lg leading-[1.7] text-ink-2 sm:text-[19px]">{briefing.endLine}</p>
          </section>
        </div>

        {failed.length > 0 && (
          <p className="mt-6 text-ui text-ink-3">
            Some parts of your day could not be loaded ({failed.join(', ')}).{' '}
            <button className="text-primary underline" onClick={() => void load()}>Try again</button>
          </p>
        )}
      </div>
    </div>
  );
}
