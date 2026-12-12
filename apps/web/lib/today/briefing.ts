import type {
  TodayCommitment, TodayDoc, TodayEvent, TodayMail, TodayPayload, TodayTask,
} from '@/types/today';

/**
 * Turns the /today payload into a short, human-written briefing: chapters of prose with
 * underlined phrases, each opening a drawer of the items behind the sentence.
 *
 * Deterministic on purpose: plain templates filled with real data, so it works with AI
 * off, offline, and can never invent a fact. (An AI rewrite could later only *reword*
 * this text and fall back to it.)
 */

export type Seg = { kind: 'text'; text: string } | { kind: 'link'; text: string; drawer: string };

export type ActSpec =
  | { kind: 'href'; label: string; href: string; primary?: boolean; external?: boolean; handles?: boolean }
  | {
      kind: 'task-done' | 'task-tomorrow' | 'commit-promote' | 'commit-done' | 'commit-dismiss' | 'dismiss';
      label: string;
      id: string;
      primary?: boolean;
    };

export interface BItem {
  /** Unique across the whole briefing, e.g. "mail:abc". */
  key: string;
  title: string;
  meta: string;
  gist: string;
  chips: string[];
  acts: ActSpec[];
  /** Counts toward "N handled". Meetings do not. */
  countable: boolean;
}

export interface Drawer {
  title: string;
  items: BItem[];
  foot?: string;
}

export interface Chapter {
  id: 'now' | 'mail' | 'loose' | 'docs';
  label: string;
  rail: string;
  status: string;
  segs: Seg[];
  drawers: Record<string, Drawer>;
  /** Keys of the countable items still open in this chapter. */
  open: string[];
}

export interface Briefing {
  greeting: string;
  subtitle: string;
  chapters: Chapter[];
  endLine: string;
  /** Countable items still open across the whole briefing. */
  remaining: number;
  /** The event the "Right now" sentence is about, if any. */
  focusEventId: string | null;
}

export const MAIL_PEEK = 3;
const MIN_FREE_GAP_MS = 30 * 60_000;
const MEETING_LINK = /https?:\/\/\S*(zoom\.us|teams\.microsoft\.com|meet\.google\.com|webex\.com|jitsi)\S*/i;

export function meetingLink(location: string | null): string | null {
  const m = location ? MEETING_LINK.exec(location) : null;
  return m ? m[0] : null;
}

// ── small language helpers ────────────────────────────────────────────────────

const NUM = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
export const word = (n: number) => (n >= 0 && n < NUM.length ? NUM[n] : String(n));
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const plural = (n: number, one: string, many = one + 's') => (n === 1 ? one : many);
const pad = (n: number) => String(n).padStart(2, '0');
export const fmtTime = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

export function relative(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 1) return 'a moment';
  if (min < 60) return `${min} ${plural(min, 'minute')}`;
  const h = Math.round(min / 60);
  return h === 1 ? 'about an hour' : `about ${word(h)} hours`;
}

export function greetingFor(now: Date, name?: string | null): string {
  const h = now.getHours();
  const hello = h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  return name ? `${hello}, ${name}.` : `${hello}.`;
}

/** "Jean Mugabo <jean@x.rw>" → "Jean"; falls back to the address's local part. */
export function firstName(from: string): string {
  const display = from.includes('<') ? from.slice(0, from.indexOf('<')).trim() : '';
  const base = display || from.replace(/[<>]/g, '').split('@')[0].replace(/[._-]+/g, ' ').trim();
  const first = base.split(/\s+/)[0] || from;
  return cap(first);
}

const T = (text: string): Seg => ({ kind: 'text', text });
const L = (text: string, drawer: string): Seg => ({ kind: 'link', text, drawer });

// ── chapter: right now (schedule) ─────────────────────────────────────────────

function eventItem(e: TodayEvent): BItem {
  const start = new Date(e.startAt);
  const end = new Date(e.endAt);
  const mins = Math.round((end.getTime() - start.getTime()) / 60_000);
  const join = meetingLink(e.location);
  const acts: ActSpec[] = [];
  if (join) acts.push({ kind: 'href', label: 'Join', href: join, external: true, primary: true });
  if (e.minutesDocId) acts.push({ kind: 'href', label: 'Open the minutes', href: `/docs?open=${e.minutesDocId}`, primary: !join });
  acts.push({ kind: 'href', label: 'Open event', href: '/calendar' });
  return {
    key: `event:${e.id}`,
    title: e.title,
    meta: e.allDay ? 'All day' : `${fmtTime(start)}–${fmtTime(end)}`,
    gist: e.allDay
      ? 'An all-day event.'
      : `${mins} minutes${e.location && !join ? `, at ${e.location}` : ''}.${e.minutesDocId ? ' The minutes document is ready.' : ''}`,
    chips: e.minutesDocId ? ['minutes ready'] : [],
    acts,
    countable: false,
  };
}

function scheduleChapter(data: TodayPayload, now: Date): { chapter: Chapter; focusEventId: string | null } {
  const drawers: Record<string, Drawer> = {};
  const segs: Seg[] = [];
  let status = 'Clear';
  let focusId: string | null = null;

  if (!data.events.available) {
    segs.push(T('I could not reach your calendar just now. Try again in a moment.'));
    status = 'Calendar unavailable';
  } else {
    const all = data.events.items;
    const timed = all.filter((e) => !e.allDay);
    const allDay = all.filter((e) => e.allDay);
    const t = now.getTime();
    const current = timed.find((e) => new Date(e.startAt).getTime() <= t && t < new Date(e.endAt).getTime());
    const upcoming = timed.filter((e) => new Date(e.startAt).getTime() > t);
    const focus = current ?? upcoming[0];
    const following = current ? upcoming[0] : upcoming[1];

    if (!all.length) {
      segs.push(T('Your calendar is clear today.'));
    } else if (!focus) {
      segs.push(T(timed.length ? 'You have no more meetings today.' : 'You have nothing timed on your calendar today.'));
    } else {
      focusId = focus.id;
      const fs = new Date(focus.startAt);
      const fe = new Date(focus.endAt);
      if (current) {
        segs.push(T('You are in the '), L(focus.title, 'next'), T(` until ${fmtTime(fe)}.`));
        status = 'In a meeting now';
      } else {
        segs.push(
          T('Your next meeting is the '), L(focus.title, 'next'),
          T(` at ${fmtTime(fs)}, in ${relative(fs.getTime() - t)}.`),
        );
        status = `Next at ${fmtTime(fs)}`;
      }
      if (focus.minutesDocId) segs.push(T(' The minutes document for it is ready.'));
      if (following) {
        const fol = new Date(following.startAt);
        if (fol.getTime() - fe.getTime() >= MIN_FREE_GAP_MS) {
          segs.push(T(' After it you are '), L(`free until ${fmtTime(fol)}`, 'day'), T(`, when you have ${following.title}.`));
        } else {
          segs.push(T(' Then '), L(following.title, 'day'), T(' follows straight on.'));
        }
      } else {
        segs.push(T(' That is your last meeting today.'));
      }
    }
    if (allDay.length) {
      segs.push(T(` Also on today: ${allDay.map((e) => e.title).slice(0, 2).join(' and ')}.`));
    }

    const rest = timed.filter((e) => new Date(e.endAt).getTime() > t);
    if (focus) drawers.next = { title: 'Your next meeting', items: [eventItem(focus)] };
    drawers.day = { title: 'The rest of your day', items: (focus ? rest : all).map(eventItem) };
  }

  return {
    focusEventId: focusId,
    chapter: { id: 'now', label: 'RIGHT NOW', rail: 'Right now', status, segs, drawers, open: [] },
  };
}

// ── chapter: waiting on you (mail) ────────────────────────────────────────────

function mailItem(m: TodayMail): BItem {
  const due = m.reasons.find((r) => r.startsWith('deadline '));
  return {
    key: `mail:${m.messageId}`,
    title: m.subject || '(no subject)',
    meta: `${firstName(m.from)} · ${m.from.includes('<') ? m.from.slice(m.from.indexOf('<') + 1).replace('>', '') : m.from}`,
    gist: m.gist,
    chips: m.reasons.filter((r) => r !== due).concat(due ? [due] : []),
    acts: [
      { kind: 'href', label: 'Open', href: `/mail?open=${encodeURIComponent(m.messageId)}`, primary: true, handles: true },
      { kind: 'dismiss', label: 'Not now', id: `mail:${m.messageId}` },
    ],
    countable: true,
  };
}

function mailChapter(data: TodayPayload, handled: Set<string>): Chapter | null {
  const items = data.mail.items.filter((m) => !handled.has(`mail:${m.messageId}`));
  const removed = data.mail.items.length - items.length;
  const total = Math.max(items.length, data.mail.total - removed);
  if (!items.length) return null;

  const link = (m: TodayMail) => L(`${firstName(m.from)}’s “${clip(m.subject || 'no subject', 36)}”`, 'mail');
  const dueOf = (m: TodayMail) => m.reasons.find((r) => r.startsWith('deadline '))?.replace('deadline ', '');
  const [a, b] = items;
  const segs: Seg[] = [];
  if (total <= 2 && items.length === total) {
    segs.push(T(`${cap(word(total))} ${plural(total, 'mail needs', 'mails need')} an answer from you: `), link(a));
    if (dueOf(a)) segs.push(T(`, due ${dueOf(a)}`));
    if (b) { segs.push(T(', and '), link(b)); if (dueOf(b)) segs.push(T(`, due ${dueOf(b)}`)); }
    segs.push(T('.'));
  } else {
    segs.push(T(`${total} ${plural(total, 'mail needs', 'mails need')} you, and the most pressing ${b ? 'are ' : 'is '}`), link(a));
    if (dueOf(a)) segs.push(T(`, due ${dueOf(a)}`));
    if (b) { segs.push(T(' and '), link(b)); if (dueOf(b)) segs.push(T(`, due ${dueOf(b)}`)); }
    segs.push(T(`. The other ${total - (b ? 2 : 1)} can wait.`));
  }

  return {
    id: 'mail', label: 'WAITING ON YOU', rail: 'Waiting on you',
    status: `${total} ${plural(total, 'needs', 'need')} you`,
    segs,
    drawers: {
      mail: {
        title: 'Mail that needs you',
        items: items.map(mailItem),
        foot: total > items.length ? `Showing ${items.length} of ${total} · View all in Mail` : undefined,
      },
    },
    open: items.map((m) => `mail:${m.messageId}`),
  };
}

// ── chapter: loose ends (tasks + promises) ────────────────────────────────────

function taskItem(t: TodayTask, group: 'overdue' | 'today' | 'reminder'): BItem {
  const due = t.dueDate ? new Date(t.dueDate) : null;
  return {
    key: `task:${t.id}`,
    title: t.title,
    meta: group === 'overdue' ? `overdue${due ? ` since ${due.getDate()} ${due.toLocaleString('en', { month: 'short' })}` : ''}` : group === 'today' ? 'due today' : 'reminder',
    gist: `${t.priority.charAt(0)}${t.priority.slice(1).toLowerCase()} priority.`,
    chips: group === 'overdue' ? ['overdue'] : [],
    acts: [
      { kind: 'task-done', label: 'Mark done', id: t.id, primary: true },
      { kind: 'task-tomorrow', label: 'Move to tomorrow', id: t.id },
    ],
    countable: group !== 'reminder',
  };
}

function commitmentItem(c: TodayCommitment, mode: 'owe' | 'hint' | 'waiting'): BItem {
  const acts: ActSpec[] =
    mode === 'owe'
      ? [
          { kind: 'commit-promote', label: 'Make it a task', id: c.id, primary: true },
          { kind: 'commit-dismiss', label: 'Dismiss', id: c.id },
        ]
      : mode === 'hint'
        ? [
            { kind: 'commit-done', label: 'It is settled', id: c.id, primary: true },
            { kind: 'href', label: 'View the reply', href: `/mail?open=${encodeURIComponent(c.messageId)}` },
          ]
        : [
            { kind: 'href', label: 'View the mail', href: `/mail?open=${encodeURIComponent(c.messageId)}`, primary: true },
            { kind: 'commit-dismiss', label: 'Dismiss', id: c.id },
          ];
  return {
    key: `commit:${c.id}`,
    title: c.text,
    meta: c.dueHint ?? (mode === 'waiting' ? 'waiting for a reply' : mode === 'hint' ? 'reply received' : 'you promised'),
    gist:
      mode === 'hint'
        ? 'A reply arrived in the same conversation. Take a look and tell us if it settles this.'
        : mode === 'owe'
          ? 'You promised this in a mail you sent.'
          : 'You asked for this and have not heard back.',
    chips: mode === 'hint' ? ['reply received'] : [],
    acts,
    countable: mode !== 'waiting',
  };
}

function looseChapter(data: TodayPayload, handled: Set<string>): Chapter | null {
  const keep = <T extends { id: string }>(xs: T[], prefix: string) => xs.filter((x) => !handled.has(`${prefix}:${x.id}`));
  const overdue = keep(data.tasks.overdue.items, 'task');
  const today = keep(data.tasks.today.items, 'task');
  const reminders = keep(data.tasks.reminders.items, 'task').filter(
    (r) => !overdue.some((o) => o.id === r.id) && !today.some((o) => o.id === r.id),
  );
  const nOverdue = Math.max(overdue.length, data.tasks.overdue.total - (data.tasks.overdue.items.length - overdue.length));
  const nToday = Math.max(today.length, data.tasks.today.total - (data.tasks.today.items.length - today.length));
  const nRem = reminders.length;

  const hints = keep(data.commitments.resolveHints.items, 'commit');
  const owe = keep(data.commitments.owe.items, 'commit');
  const waiting = keep(data.commitments.waiting.items, 'commit');

  const segs: Seg[] = [];
  const drawers: Record<string, Drawer> = {};

  const taskParts: string[] = [];
  if (nOverdue) taskParts.push(`${word(nOverdue)} overdue ${plural(nOverdue, 'task')}`);
  if (nToday) taskParts.push(`${word(nToday)} due today`);
  if (nRem) taskParts.push(`${word(nRem)} ${plural(nRem, 'reminder')}`);
  if (taskParts.length) {
    const phrase = taskParts.length > 1 ? `${taskParts.slice(0, -1).join(', ')} and ${taskParts[taskParts.length - 1]}` : taskParts[0];
    segs.push(T('You have '), L(phrase, 'tasks'), T('.'));
    drawers.tasks = {
      title: 'Tasks',
      items: [
        ...overdue.map((t) => taskItem(t, 'overdue')),
        ...today.map((t) => taskItem(t, 'today')),
        ...reminders.map((t) => taskItem(t, 'reminder')),
      ],
    };
  }

  const nOwe = owe.length;
  if (nOwe) {
    const first = owe[0];
    segs.push(T(segs.length ? ' You also promised ' : 'You promised '));
    segs.push(
      nOwe === 1
        ? L(`“${clip(first.text, 48)}”`, 'owe')
        : L(`${word(nOwe)} things`, 'owe'),
    );
    if (nOwe === 1 && first.dueHint) segs.push(T(`, ${first.dueHint}`));
    segs.push(T('.'));
    drawers.owe = { title: 'Your promises', items: owe.map((c) => commitmentItem(c, 'owe')) };
  }
  if (hints.length) {
    segs.push(T(segs.length ? ' And ' : 'Of your follow-ups, '));
    segs.push(
      hints.length === 1
        ? L('a reply has arrived', 'hints')
        : L(`${word(hints.length)} replies have arrived`, 'hints'),
    );
    segs.push(T(', so ' + (hints.length === 1 ? 'that one' : 'those') + ' may be settled.'));
    drawers.hints = { title: 'Replies to review', items: hints.map((c) => commitmentItem(c, 'hint')) };
  }
  if (waiting.length) {
    segs.push(T(segs.length ? ' You are still waiting on ' : 'You are waiting on '));
    segs.push(L(`${word(waiting.length)} ${plural(waiting.length, 'reply', 'replies')}`, 'waiting'));
    segs.push(T('.'));
    drawers.waiting = { title: 'Waiting on others', items: waiting.map((c) => commitmentItem(c, 'waiting')) };
  }

  if (!segs.length) return null;
  const open = Object.values(drawers).flatMap((d) => d.items).filter((i) => i.countable).map((i) => i.key);
  return {
    id: 'loose', label: 'LOOSE ENDS', rail: 'Loose ends',
    status: open.length ? `${open.length} open` : `${waiting.length} waiting`,
    segs, drawers, open,
  };
}

// ── chapter: worth a look (docs) ──────────────────────────────────────────────

function docItem(d: TodayDoc): BItem {
  const why = { commented: 'New comments', shared: 'Shared with you', edited: 'You edited this recently', favorite: 'One of your favorites' }[d.reason];
  return {
    key: `doc:${d.id}`,
    title: d.title || 'Untitled',
    meta: why,
    gist: why + '.',
    chips: d.reason === 'commented' ? ['new comment'] : d.reason === 'shared' ? ['shared with you'] : [],
    acts: [{ kind: 'href', label: 'Open', href: `/docs?open=${d.id}`, primary: true, handles: true }],
    countable: d.reason === 'commented' || d.reason === 'shared',
  };
}

function docsChapter(data: TodayPayload, handled: Set<string>): Chapter | null {
  const docs = data.docs.items.filter((d) => !handled.has(`doc:${d.id}`));
  if (!docs.length) return null;
  const q = (d: TodayDoc) => L(`“${clip(d.title || 'Untitled', 34)}”`, 'docs');
  const commented = docs.filter((d) => d.reason === 'commented');
  const shared = docs.filter((d) => d.reason === 'shared');
  const edited = docs.filter((d) => d.reason === 'edited');
  const segs: Seg[] = [];
  const join = (xs: TodayDoc[]): Seg[] =>
    xs.slice(0, 2).flatMap((d, i) => (i ? [T(' and '), q(d)] : [q(d)]));
  if (commented.length) segs.push(T(`There ${commented.length === 1 ? 'is a new comment' : 'are new comments'} on `), ...join(commented), T('.'));
  if (shared.length) segs.push(T(commented.length ? ' ' : ''), ...join(shared), T(shared.length === 1 ? ' was shared with you.' : ' were shared with you.'));
  if (!commented.length && !shared.length && edited.length) segs.push(T('You were recently working on '), ...join(edited), T('.'));
  if (!segs.length) segs.push(T('A few of your documents are worth a look: '), q(docs[0]), T('.'));
  const items = docs.map(docItem);
  const open = items.filter((i) => i.countable).map((i) => i.key);
  return {
    id: 'docs', label: 'WORTH A LOOK', rail: 'Worth a look',
    status: `${docs.length} ${plural(docs.length, 'document')}`,
    segs, drawers: { docs: { title: 'Documents', items, foot: data.docs.total > docs.length ? `Showing ${docs.length} of ${data.docs.total} · View all in Docs` : undefined } },
    open,
  };
}

// ── the whole briefing ────────────────────────────────────────────────────────

export function buildBriefing(
  data: TodayPayload,
  opts: { now: Date; name?: string | null; handled: Set<string>; handledCount: number },
): Briefing {
  const { now, handled } = opts;
  const sched = scheduleChapter(data, now);
  const chapters: Chapter[] = [sched.chapter];
  for (const c of [mailChapter(data, handled), looseChapter(data, handled), docsChapter(data, handled)]) if (c) chapters.push(c);

  const remaining = chapters.reduce((n, c) => n + c.open.length, 0);
  const name = opts.name || null;
  const quiet = chapters.length === 1;
  const subtitle =
    remaining === 0 && opts.handledCount > 0
      ? 'Everything is handled. Enjoy the rest of your day.'
      : quiet
        ? 'A calm day. Nothing is waiting on you.'
        : 'Here is how your day looks. Tap anything underlined to look closer.';
  const endLine =
    remaining === 0 && opts.handledCount > 0
      ? `You are all caught up.${name ? ` Have a good one, ${name}.` : ''}`
      : quiet
        ? 'Nothing else needs you today.'
        : `That is everything that needs you today.${name ? ` Have a good one, ${name}.` : ''}`;

  return {
    greeting: greetingFor(now, name), subtitle, chapters, endLine, remaining, focusEventId: sched.focusEventId,
  };
}

/** Plain text of a chapter's sentences (used for tests and screen readers). */
export const plainText = (segs: Seg[]) => segs.map((s) => s.text).join('');
