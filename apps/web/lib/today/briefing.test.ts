import { describe, it, expect } from 'vitest';
import { buildBriefing, plainText, firstName, relative, fmtTime, meetingLink } from './briefing';
import { buildRibbon } from './ribbon';
import type { TodayPayload, TodayEvent, TodayMail } from '@/types/today';

const C = { items: [], total: 0 };
const at = (h: number, m = 0) => new Date(2026, 11, 11, h, m);
const now = at(9, 5);
const empty = (): TodayPayload => ({
  date: '2026-12-11', tz: 'UTC', generatedAt: '', unavailable: [],
  events: { items: [], available: true }, mail: C,
  tasks: { overdue: C, today: C, reminders: C },
  commitments: { owe: C, waiting: C, resolveHints: C }, docs: C,
});
const ev = (id: string, title: string, s: Date, e: Date, o: Partial<TodayEvent> = {}): TodayEvent => ({
  id, title, startAt: s.toISOString(), endAt: e.toISOString(), allDay: false, location: null, minutesDocId: null, ...o,
});
const mail = (id: string, from: string, subject: string, reasons: string[] = []): TodayMail => ({
  messageId: id, conversationId: null, from, subject, gist: 'g', asksOfMe: [], deadlines: [], importance: 'high',
  unread: true, receivedAt: '', reasons, score: 5,
});
const build = (d: TodayPayload, handled = new Set<string>(), handledCount = 0) =>
  buildBriefing(d, { now, name: 'Ada', handled, handledCount });
const chapter = (b: ReturnType<typeof build>, id: string) => b.chapters.find((c) => c.id === id);

describe('language helpers', () => {
  it('firstName handles display names, bare addresses and odd input', () => {
    expect(firstName('Jean Mugabo <jean@x.rw>')).toBe('Jean');
    expect(firstName('claire.uwase@risa.gov.rw')).toBe('Claire');
    expect(firstName('<a@b.rw>')).toBe('A');
  });
  it('relative reads naturally', () => {
    expect(relative(10_000)).toBe('a moment');
    expect(relative(60_000)).toBe('1 minute');
    expect(relative(25 * 60_000)).toBe('25 minutes');
    expect(relative(60 * 60_000)).toBe('about an hour');
    expect(relative(150 * 60_000)).toBe('about three hours');
  });
  it('fmtTime pads', () => expect(fmtTime(at(9, 5))).toBe('09:05'));
  it('meetingLink finds known providers only', () => {
    expect(meetingLink('Room 2 / https://teams.microsoft.com/l/x')).toContain('teams');
    expect(meetingLink('Boardroom')).toBeNull();
  });
});

describe('schedule chapter', () => {
  it('a clear calendar says so', () => {
    const c = chapter(build(empty()), 'now')!;
    expect(plainText(c.segs)).toBe('Your calendar is clear today.');
    expect(c.status).toBe('Clear');
  });

  it('an unreachable calendar is stated, never presented as a free day', () => {
    const d = empty();
    d.events = { items: [], available: false };
    const c = chapter(build(d), 'now')!;
    expect(plainText(c.segs)).toMatch(/could not reach your calendar/);
    expect(c.status).toBe('Calendar unavailable');
  });

  it('narrates the next meeting, its minutes, and the free time after it', () => {
    const d = empty();
    d.events.items = [
      ev('a', 'Budget review', at(9, 30), at(10, 30), { minutesDocId: 'doc1' }),
      ev('b', '1:1 with Director', at(13), at(13, 30)),
    ];
    const b = build(d);
    const c = chapter(b, 'now')!;
    expect(plainText(c.segs)).toBe(
      'Your next meeting is the Budget review at 09:30, in 25 minutes. The minutes document for it is ready. After it you are free until 13:00, when you have 1:1 with Director.',
    );
    expect(c.segs.filter((s) => s.kind === 'link').map((s) => [s.text, (s as any).drawer])).toEqual([
      ['Budget review', 'next'], ['free until 13:00', 'day'],
    ]);
    expect(b.focusEventId).toBe('a');
    expect(c.drawers.next.items[0].acts.map((a) => a.label)).toEqual(['Open the minutes', 'Open event']);
    expect(c.drawers.day.items.map((i) => i.title)).toEqual(['Budget review', '1:1 with Director']);
  });

  it('says you are in a meeting right now', () => {
    const d = empty();
    d.events.items = [ev('a', 'Standup', at(9), at(9, 30))];
    const c = chapter(build(d), 'now')!;
    expect(plainText(c.segs)).toBe('You are in the Standup until 09:30. That is your last meeting today.');
    expect(c.status).toBe('In a meeting now');
  });

  it('back-to-back meetings say "straight on" instead of claiming free time', () => {
    const d = empty();
    d.events.items = [ev('a', 'A', at(9, 30), at(10)), ev('b', 'B', at(10, 10), at(11))];
    expect(plainText(chapter(build(d), 'now')!.segs)).toContain('Then B follows straight on.');
  });

  it('past meetings are not announced as next, and an all-day event is mentioned', () => {
    const d = empty();
    d.events.items = [
      ev('a', 'Early', at(7), at(7, 30)),
      ev('z', 'Public holiday', at(0), at(23, 59), { allDay: true }),
    ];
    const c = chapter(build(d), 'now')!;
    expect(plainText(c.segs)).toBe('You have no more meetings today. Also on today: Public holiday.');
  });

  it('Join appears for a meeting link and the location is not repeated as text', () => {
    const d = empty();
    d.events.items = [ev('a', 'Call', at(9, 30), at(10), { location: 'https://meet.google.com/abc-defg' })];
    const item = chapter(build(d), 'now')!.drawers.next.items[0];
    expect(item.acts[0]).toMatchObject({ label: 'Join', external: true });
  });
});

describe('mail chapter', () => {
  it('is left out when nothing needs an answer', () => {
    expect(chapter(build(empty()), 'mail')).toBeUndefined();
  });

  it('two mails: names both, with deadlines', () => {
    const d = empty();
    d.mail = { total: 2, items: [mail('1', 'Jean Mugabo <j@x.rw>', 'Approval needed: FY27 plan', ['asks you to act', 'deadline Fri']), mail('2', 'Claire <c@x.rw>', 'Re: outage')] };
    const c = chapter(build(d), 'mail')!;
    expect(plainText(c.segs)).toBe('Two mails need an answer from you: Jean’s “Approval needed: FY27 plan”, due Fri, and Claire’s “Re: outage”.');
    expect(c.status).toBe('2 need you');
  });

  it('many mails: counts all, names the top two, says the rest can wait, and discloses coverage', () => {
    const d = empty();
    d.mail = { total: 23, items: [mail('1', 'Jean <j@x.rw>', 'A'), mail('2', 'Claire <c@x.rw>', 'B'), mail('3', 'Eric <e@x.rw>', 'C')] };
    const c = chapter(build(d), 'mail')!;
    expect(plainText(c.segs)).toBe('23 mails need you, and the most pressing are Jean’s “A” and Claire’s “B”. The other 21 can wait.');
    expect(c.drawers.mail.foot).toBe('Showing 3 of 23 · View all in Mail');
  });

  it('a long subject is clipped', () => {
    const d = empty();
    d.mail = { total: 1, items: [mail('1', 'Jean <j@x.rw>', 'x'.repeat(80))] };
    const seg = chapter(build(d), 'mail')!.segs.find((s) => s.kind === 'link')!;
    expect(seg.text.length).toBeLessThan(50);
    expect(seg.text).toContain('…');
  });

  it('a mail marked "not now" disappears and the sentence stays true', () => {
    const d = empty();
    d.mail = { total: 3, items: [mail('1', 'Jean <j@x.rw>', 'A'), mail('2', 'Claire <c@x.rw>', 'B'), mail('3', 'Eric <e@x.rw>', 'C')] };
    const c = chapter(build(d, new Set(['mail:1'])), 'mail')!;
    expect(plainText(c.segs)).toBe('Two mails need an answer from you: Claire’s “B”, and Eric’s “C”.');
  });
});

describe('loose ends chapter', () => {
  const task = (id: string, title: string) => ({ id, title, priority: 'HIGH', status: 'TODO', dueDate: at(0).toISOString(), reminderAt: null });
  const commit = (id: string, type: string, text: string, o: any = {}) => ({ id, type, text, dueHint: null, messageId: 'm' + id, suggestResolve: false, ...o });

  it('tasks and promises in one natural paragraph', () => {
    const d = empty();
    d.tasks = { overdue: { items: [task('1', 'Report')], total: 1 }, today: { items: [task('2', 'A'), task('3', 'B')], total: 2 }, reminders: C };
    d.commitments = {
      owe: { items: [commit('c1', 'promised', 'Send the signed MoU to Finance', { dueHint: 'by Friday' })], total: 1 },
      waiting: C,
      resolveHints: { items: [commit('c2', 'promised', 'Confirm audit dates', { suggestResolve: true })], total: 1 },
    };
    const c = chapter(build(d), 'loose')!;
    expect(plainText(c.segs)).toBe(
      'You have one overdue task and two due today. You also promised “Send the signed MoU to Finance”, by Friday. And a reply has arrived, so that one may be settled.',
    );
    expect(c.open).toHaveLength(5);
    expect(Object.keys(c.drawers)).toEqual(['tasks', 'owe', 'hints']);
  });

  it('handled tasks drop out of the sentence immediately', () => {
    const d = empty();
    d.tasks = { overdue: { items: [task('1', 'Report')], total: 1 }, today: { items: [task('2', 'A')], total: 1 }, reminders: C };
    const c = chapter(build(d, new Set(['task:1'])), 'loose')!;
    expect(plainText(c.segs)).toBe('You have one due today.');
  });

  it('once everything is handled the chapter is gone', () => {
    const d = empty();
    d.tasks = { overdue: { items: [task('1', 'Report')], total: 1 }, today: C, reminders: C };
    expect(chapter(build(d, new Set(['task:1'])), 'loose')).toBeUndefined();
  });

  it('waiting-only does not count as something to do', () => {
    const d = empty();
    d.commitments.waiting = { items: [commit('w', 'waiting', 'Vendor assessment')], total: 1 };
    const c = chapter(build(d), 'loose')!;
    expect(plainText(c.segs)).toBe('You are waiting on one reply.');
    expect(c.open).toEqual([]);
  });

  it('reminders already listed as overdue are not repeated', () => {
    const d = empty();
    d.tasks = { overdue: { items: [task('1', 'Report')], total: 1 }, today: C, reminders: { items: [task('1', 'Report')], total: 1 } };
    expect(plainText(chapter(build(d), 'loose')!.segs)).toBe('You have one overdue task.');
  });
});

describe('docs chapter and the whole briefing', () => {
  const doc = (id: string, title: string, reason: any) => ({ id, title, emoji: null, reason, at: '' });

  it('narrates comments and shares', () => {
    const d = empty();
    d.docs = { items: [doc('1', 'Budget minutes', 'commented'), doc('2', 'Data policy', 'shared')], total: 2 };
    expect(plainText(chapter(build(d), 'docs')!.segs)).toBe(
      'There is a new comment on “Budget minutes”. “Data policy” was shared with you.',
    );
  });

  it('favorites alone never count as something to do', () => {
    const d = empty();
    d.docs = { items: [doc('1', 'Notes', 'favorite')], total: 1 };
    const c = chapter(build(d), 'docs')!;
    expect(c.open).toEqual([]);
  });

  it('a quiet day reads calm, with just the schedule chapter', () => {
    const b = build(empty());
    expect(b.chapters.map((c) => c.id)).toEqual(['now']);
    expect(b.subtitle).toBe('A calm day. Nothing is waiting on you.');
    expect(b.endLine).toBe('Nothing else needs you today.');
    expect(b.remaining).toBe(0);
  });

  it('greets by time of day', () => {
    expect(build(empty()).greeting).toBe('Good morning, Ada.');
    expect(buildBriefing(empty(), { now: at(15), name: null, handled: new Set(), handledCount: 0 }).greeting).toBe('Good afternoon.');
    expect(buildBriefing(empty(), { now: at(20), name: 'Ada', handled: new Set(), handledCount: 0 }).greeting).toBe('Good evening, Ada.');
  });

  it('finishing everything says so', () => {
    const d = empty();
    d.mail = { total: 1, items: [mail('1', 'Jean <j@x.rw>', 'A')] };
    const b = build(d, new Set(['mail:1']), 1);
    expect(b.subtitle).toBe('Everything is handled. Enjoy the rest of your day.');
    expect(b.endLine).toBe('You are all caught up. Have a good one, Ada.');
  });

  it('chapters appear in a fixed, sensible order', () => {
    const d = empty();
    d.docs = { items: [doc('1', 'D', 'shared')], total: 1 };
    d.mail = { total: 1, items: [mail('1', 'Jean <j@x.rw>', 'A')] };
    d.tasks.today = { items: [{ id: 't', title: 'T', priority: 'LOW', status: 'TODO', dueDate: null, reminderAt: null }], total: 1 };
    expect(build(d).chapters.map((c) => c.id)).toEqual(['now', 'mail', 'loose', 'docs']);
  });

  it('item keys are unique across the briefing', () => {
    const d = empty();
    d.mail = { total: 2, items: [mail('1', 'Jean <j@x.rw>', 'A'), mail('2', 'Claire <c@x.rw>', 'B')] };
    d.docs = { items: [doc('1', 'D', 'shared')], total: 1 };
    const keys = build(d).chapters.flatMap((c) => Object.values(c.drawers).flatMap((dr) => dr.items.map((i) => i.key)));
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('buildRibbon', () => {
  it('positions blocks, marks the past, and places "now"', () => {
    const events = [ev('a', 'Early', at(7), at(7, 30)), ev('b', 'Budget', at(9, 30), at(10, 30)), ev('c', '1:1', at(13), at(13, 30))];
    const r = buildRibbon(events, now, 'b');
    expect([r.startHour, r.endHour]).toEqual([7, 18]);
    expect(r.blocks.map((b) => [b.id, b.past, b.drawer])).toEqual([['a', true, null], ['b', false, 'next'], ['c', false, 'day']]);
    expect(r.blocks[1].leftPct).toBeCloseTo(((9.5 - 7) / 11) * 100, 1);
    expect(r.nowPct).toBeCloseTo(((9 + 5 / 60 - 7) / 11) * 100, 1);
  });
  it('widens the window for early or late events and hides "now" outside it', () => {
    const r = buildRibbon([ev('a', 'Late', at(19), at(21))], now, null);
    expect(r.endHour).toBe(21);
    const r2 = buildRibbon([], at(23), null);
    expect(r2.nowPct).toBeNull();
  });
  it('ignores all-day events', () => {
    expect(buildRibbon([ev('z', 'Holiday', at(0), at(23, 59), { allDay: true })], now, null).blocks).toEqual([]);
  });
});
