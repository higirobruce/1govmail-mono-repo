'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { ChevronDown, Check } from 'lucide-react';
import { cn } from '@/lib/utils';
import { MAIL_PEEK, type ActSpec, type BItem, type Chapter, type Drawer, type Seg } from '@/lib/today/briefing';

const btn = 'inline-flex h-8 items-center rounded-md px-3 text-ui font-semibold transition-colors';
const primaryBtn = `${btn} bg-primary text-primary-foreground hover:bg-primary/90`;
const ghostBtn = `${btn} border bg-background hover:bg-muted`;

export interface ChapterView {
  id: string;
  label: string;
  complete: boolean;
  segs: Seg[];
  drawers: Chapter['drawers'];
}

function Act({
  act,
  item,
  onRun,
  onHref,
}: {
  act: ActSpec;
  item: BItem;
  onRun: (act: ActSpec, item: BItem) => void;
  onHref: (item: BItem, handles: boolean) => void;
}) {
  const cls = act.primary ? primaryBtn : ghostBtn;
  if (act.kind === 'href') {
    return act.external ? (
      <a href={act.href} target="_blank" rel="noopener noreferrer" className={cls}>
        {act.label}
      </a>
    ) : (
      <Link href={act.href} className={cls} onClick={() => onHref(item, !!act.handles)}>
        {act.label}
      </Link>
    );
  }
  return (
    <button type="button" className={cls} onClick={() => onRun(act, item)}>
      {act.label}
    </button>
  );
}

function DrawerCard({
  drawer,
  handled,
  openItem,
  showAll,
  onToggleItem,
  onShowAll,
  onClose,
  onRun,
  onHref,
}: {
  drawer: Drawer;
  handled: Set<string>;
  openItem: string | null;
  showAll: boolean;
  onToggleItem: (key: string) => void;
  onShowAll: () => void;
  onClose: () => void;
  onRun: (act: ActSpec, item: BItem) => void;
  onHref: (item: BItem, handles: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Bring a freshly opened card into view (it can open below the fold).
  useEffect(() => {
    ref.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, []);
  const capped = drawer.items.length > MAIL_PEEK && drawer.title === 'Mail that needs you' && !showAll;
  const items = capped ? drawer.items.slice(0, MAIL_PEEK) : drawer.items;

  // ↑ / ↓ move between the rows without leaving the keyboard.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const rows = Array.from(ref.current?.querySelectorAll<HTMLElement>('[data-item-row]') ?? []);
    const i = rows.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    e.preventDefault();
    rows[Math.min(rows.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
  };

  return (
    <div
      ref={ref}
      role="region"
      aria-label={drawer.title}
      onKeyDown={onKeyDown}
      className="mt-4 overflow-hidden rounded-xl border border-border-strong bg-card shadow-sm"
    >
      <div className="flex items-center border-b bg-muted/50 py-1.5 pl-4 pr-2">
        <div className="text-xs font-semibold text-ink-2">{drawer.title}</div>
        <div className="flex-1" />
        <button type="button" onClick={onClose} className="rounded-md px-2.5 py-1 text-xs font-semibold text-ink-2 hover:bg-muted">
          Close
        </button>
      </div>
      {items.map((it) => {
        const done = handled.has(it.key);
        const open = openItem === it.key && !done;
        return (
          <div key={it.key} className="border-b last:border-b-0">
            <button
              type="button"
              data-item-row
              aria-expanded={open}
              onClick={() => onToggleItem(it.key)}
              className="flex w-full items-center gap-2.5 px-4 py-3 text-left hover:bg-muted/50"
            >
              <span className={cn('text-title', done ? 'font-medium text-ink-4 line-through' : 'text-foreground')}>{it.title}</span>
              {!done &&
                it.chips.map((c) => (
                  <span key={c} className="whitespace-nowrap rounded-full bg-muted px-2 py-0.5 text-micro text-ink-2">
                    {c}
                  </span>
                ))}
              <span className="flex-1" />
              {done ? (
                <span className="flex items-center gap-1 text-xs font-semibold text-success">
                  <Check className="h-3.5 w-3.5" aria-hidden /> handled
                </span>
              ) : (
                <span className="whitespace-nowrap text-xs text-ink-3">{it.meta}</span>
              )}
              <ChevronDown className={cn('h-4 w-4 text-ink-4 transition-transform', open && 'rotate-180')} aria-hidden />
            </button>
            {open && (
              <div className="px-4 pb-4">
                <p className="text-body text-foreground">{it.gist}</p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {it.acts.map((a) => (
                    <Act key={a.label} act={a} item={it} onRun={onRun} onHref={onHref} />
                  ))}
                </div>
              </div>
            )}
          </div>
        );
      })}
      {capped && (
        <button type="button" onClick={onShowAll} className="w-full bg-muted/50 px-4 py-2.5 text-ui font-semibold text-primary hover:bg-muted">
          Show {drawer.items.length - MAIL_PEEK} more
        </button>
      )}
      {drawer.foot && <div className="px-4 py-2.5 text-ui text-ink-2">{drawer.foot}</div>}
    </div>
  );
}

/** One chapter of the briefing: a paragraph with underlined phrases, and the drawer one of them opened. */
export function ChapterBlock(props: {
  chapter: ChapterView;
  openDrawer: string | null;
  drawerData: Drawer | null;
  openItem: string | null;
  handled: Set<string>;
  showAll: boolean;
  onToggleDrawer: (drawer: string) => void;
  onToggleItem: (key: string) => void;
  onShowAll: () => void;
  onClose: () => void;
  onRun: (act: ActSpec, item: BItem) => void;
  onHref: (item: BItem, handles: boolean) => void;
}) {
  const { chapter: c, openDrawer } = props;
  const drawer = openDrawer ? props.drawerData : null;
  return (
    <section id={`my-day-${c.id}`} aria-label={c.label.toLowerCase()} className="relative scroll-mt-4 pb-8 pl-7">
      <span
        aria-hidden
        className={cn(
          'absolute -left-[8px] top-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full border-2 bg-background',
          c.complete ? 'border-success bg-success text-white' : 'border-primary',
        )}
      >
        {c.complete && <Check className="h-2.5 w-2.5" strokeWidth={3.5} />}
      </span>
      <div className="text-micro font-semibold uppercase tracking-wider text-primary">{c.label}</div>
      <p className={cn('mt-2 text-lg leading-[1.7] tracking-tight sm:text-[19px]', c.complete ? 'text-ink-2' : 'text-foreground')}>
        {c.segs.map((s, i) =>
          s.kind === 'text' ? (
            <span key={i} className="whitespace-pre-wrap">
              {s.text}
            </span>
          ) : (
            <button
              key={i}
              type="button"
              aria-expanded={openDrawer === s.drawer}
              onClick={() => props.onToggleDrawer(s.drawer)}
              className={cn(
                '-mx-px rounded border-b-2 border-dotted border-primary px-1 font-semibold text-primary transition-colors',
                openDrawer === s.drawer ? 'bg-primary/20' : 'bg-primary/10 hover:bg-primary/20',
              )}
            >
              {s.text}
            </button>
          ),
        )}
      </p>
      {drawer && !c.complete && (
        <DrawerCard
          drawer={drawer}
          handled={props.handled}
          openItem={props.openItem}
          showAll={props.showAll}
          onToggleItem={props.onToggleItem}
          onShowAll={props.onShowAll}
          onClose={props.onClose}
          onRun={props.onRun}
          onHref={props.onHref}
        />
      )}
    </section>
  );
}
