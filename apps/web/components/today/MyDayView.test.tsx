import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('@/lib/api', () => ({
  api: {
    today: { get: vi.fn(), updatePrefs: vi.fn() },
    auth: { me: vi.fn() },
    tasks: { update: vi.fn().mockResolvedValue({}) },
    mail: { promoteCommitment: vi.fn().mockResolvedValue({}), updateCommitment: vi.fn().mockResolvedValue({}) },
  },
}));
vi.mock('next/link', () => ({ default: ({ href, children, ...r }: any) => <a href={href} {...r}>{children}</a> }));

import { api } from '@/lib/api';
import { useTodayStore } from '@/stores/today.store';
import { MyDayView, summaryLine } from './MyDayView';
import { buildTimeline, meetingLink } from './TodayTimeline';
import type { TodayPayload } from '@/types/today';

const C = { items: [], total: 0 };
const payload = (o: Partial<TodayPayload> = {}): TodayPayload => ({
  date: '2026-12-11', tz: 'UTC', generatedAt: '', unavailable: [],
  events: { items: [], available: true },
  mail: C,
  tasks: { overdue: C, today: C, reminders: C },
  commitments: { owe: C, waiting: C, resolveHints: C },
  docs: C,
  ...o,
});
const m = api as any;
const ev = (id: string, s: string, e: string, o: any = {}) => ({
  id, title: id, startAt: `2026-12-11T${s}:00Z`, endAt: `2026-12-11T${e}:00Z`, allDay: false, location: null, minutesDocId: null, ...o,
});

beforeEach(() => {
  vi.clearAllMocks();
  useTodayStore.setState({ data: null, loading: false, error: null });
});

describe('MyDayView', () => {
  it('shows an empty state in every section for a quiet day', async () => {
    m.today.get.mockResolvedValue(payload());
    render(<MyDayView />);
    expect(await screen.findByText(/No meetings today/)).toBeTruthy();
    expect(screen.getByText(/Nothing in your inbox is waiting on you/)).toBeTruthy();
    expect(screen.getByText(/No tasks due today/)).toBeTruthy();
    expect(screen.getByText(/No open promises/)).toBeTruthy();
    expect(screen.getByText(/No document activity/)).toBeTruthy();
  });

  it('renders model-derived mail text literally, never as HTML', async () => {
    const evil = '<img src=x onerror="window.__pwned=1">';
    m.today.get.mockResolvedValue(
      payload({
        mail: {
          total: 1,
          items: [{ messageId: 'm1', conversationId: null, from: 'a@b.rw', subject: evil, gist: evil, asksOfMe: [], deadlines: [], importance: 'high', unread: true, receivedAt: '', reasons: ['high importance'], score: 3 }],
        },
      }),
    );
    const { container } = render(<MyDayView />);
    await screen.findAllByText(evil);
    expect(container.querySelector('img')).toBeNull();
    expect((window as any).__pwned).toBeUndefined();
  });

  it('shows the coverage line when mail is truncated', async () => {
    const item = (i: number) => ({ messageId: `m${i}`, conversationId: null, from: 'a', subject: 's', gist: 'g', asksOfMe: [], deadlines: [], importance: 'high', unread: false, receivedAt: '', reasons: [], score: 3 });
    m.today.get.mockResolvedValue(payload({ mail: { total: 23, items: [item(1), item(2)] } }));
    render(<MyDayView />);
    expect(await screen.findByText('Showing 2 of 23')).toBeTruthy();
  });

  it('says the calendar is unavailable instead of showing a free day', async () => {
    m.today.get.mockResolvedValue(payload({ events: { items: [], available: false }, unavailable: ['events'] }));
    render(<MyDayView />);
    expect(await screen.findByText(/could not be loaded/)).toBeTruthy();
    expect(screen.queryByText(/No meetings today/)).toBeNull();
  });

  it('a failed section does not hide the others', async () => {
    m.today.get.mockResolvedValue(payload({ unavailable: ['mail'] }));
    render(<MyDayView />);
    expect(await screen.findByText(/could not be loaded/)).toBeTruthy();
    expect(screen.getByText(/No tasks due today/)).toBeTruthy();
  });

  it('marking a task done updates it and reloads', async () => {
    const t = { id: 't1', title: 'File report', priority: 'HIGH', status: 'TODO', dueDate: null, reminderAt: null };
    m.today.get.mockResolvedValue(payload({ tasks: { overdue: C, today: { items: [t], total: 1 }, reminders: C } }));
    render(<MyDayView />);
    fireEvent.click(await screen.findByText('Done'));
    await waitFor(() => expect(m.tasks.update).toHaveBeenCalledWith('t1', { status: 'DONE' }));
    await waitFor(() => expect(m.today.get).toHaveBeenCalledTimes(2));
  });

  it('shows a retry when loading fails', async () => {
    m.today.get.mockRejectedValue(new Error('down'));
    render(<MyDayView />);
    expect(await screen.findByText(/Could not load My Day/)).toBeTruthy();
  });
});

describe('timeline helpers', () => {
  it('inserts free gaps of 30+ minutes only', () => {
    const t = buildTimeline([ev('a', '09:00', '10:00'), ev('b', '10:15', '11:00'), ev('c', '13:00', '14:00')]);
    expect(t.map((i) => (i.kind === 'gap' ? 'gap' : i.e.id))).toEqual(['a', 'b', 'gap', 'c']);
  });
  it('all-day events never create gaps', () => {
    const t = buildTimeline([ev('x', '00:00', '23:59', { allDay: true }), ev('a', '09:00', '10:00')]);
    expect(t.map((i) => (i.kind === 'gap' ? 'gap' : i.e.id))).toEqual(['x', 'a']);
  });
  it('detects meeting links in a location', () => {
    expect(meetingLink('Room 2 or https://teams.microsoft.com/l/meetup-join/abc')).toContain('teams.microsoft.com');
    expect(meetingLink('Boardroom')).toBeNull();
  });
});

describe('summaryLine', () => {
  it('summarises counts, and is calm when empty', () => {
    expect(summaryLine(payload())).toMatch(/clear day/);
    expect(
      summaryLine(payload({ events: { items: [ev('a', '09:00', '10:00')], available: true }, mail: { items: [], total: 4 } })),
    ).toBe('1 meeting · 4 mails need you');
  });
});
