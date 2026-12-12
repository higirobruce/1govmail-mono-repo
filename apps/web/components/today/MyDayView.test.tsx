import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

vi.mock('@/lib/api', () => ({
  api: {
    today: { get: vi.fn(), updatePrefs: vi.fn() },
    auth: { me: vi.fn() },
    tasks: { update: vi.fn().mockResolvedValue({}) },
    mail: { promoteCommitment: vi.fn().mockResolvedValue({}), updateCommitment: vi.fn().mockResolvedValue({}) },
  },
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('next/link', () => ({ default: ({ href, children, ...r }: any) => <a href={href} {...r}>{children}</a> }));
vi.mock('@/stores/auth.store', () => {
  const state = { user: { displayName: 'Ada Lovelace' }, isAuthenticated: true };
  return { useAuthStore: (sel?: any) => (sel ? sel(state) : state) };
});

import { api } from '@/lib/api';
import { toast } from 'sonner';
import { useTodayStore } from '@/stores/today.store';
import { MyDayView } from './MyDayView';
import type { TodayPayload } from '@/types/today';

const m = api as any;
const C = { items: [], total: 0 };
const minutesFromNow = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
const base = (o: Partial<TodayPayload> = {}): TodayPayload => ({
  date: '2026-12-11', tz: 'UTC', generatedAt: '', unavailable: [],
  events: { items: [], available: true }, mail: C,
  tasks: { overdue: C, today: C, reminders: C },
  commitments: { owe: C, waiting: C, resolveHints: C }, docs: C,
  ...o,
});
const task = (id: string, title: string) => ({ id, title, priority: 'HIGH', status: 'TODO', dueDate: null, reminderAt: null });
const mailItem = (i: number, subject = `Subject ${i}`) => ({
  messageId: `m${i}`, conversationId: null, from: `Person${i} <p${i}@x.rw>`, subject, gist: `Gist ${i}`,
  asksOfMe: [], deadlines: [], importance: 'high', unread: true, receivedAt: '', reasons: ['high importance'], score: 5,
});
const withTasks = () =>
  base({ tasks: { overdue: { items: [task('t1', 'File report')], total: 1 }, today: { items: [task('t2', 'Review policy')], total: 1 }, reminders: C } });

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  useTodayStore.setState({ data: null, loading: false, error: null, handled: new Set() });
});

describe('MyDayView', () => {
  it('reads as a briefing: greeting and sentences, with the detail hidden until asked', async () => {
    m.today.get.mockResolvedValue(withTasks());
    render(<MyDayView />);
    expect(await screen.findByText(/Good (morning|afternoon|evening), Ada\./)).toBeTruthy();
    expect(screen.getByText('one overdue task and one due today')).toBeTruthy();
    expect(screen.queryByText('File report')).toBeNull();
  });

  it('tapping a phrase opens its items; tapping again or Close hides them', async () => {
    m.today.get.mockResolvedValue(withTasks());
    render(<MyDayView />);
    const phrase = await screen.findByText('one overdue task and one due today');
    fireEvent.click(phrase);
    expect(screen.getByText('File report')).toBeTruthy();
    expect(screen.getByText('Review policy')).toBeTruthy();
    fireEvent.click(phrase);
    expect(screen.queryByText('File report')).toBeNull();
    fireEvent.click(phrase);
    fireEvent.click(screen.getByText('Close'));
    expect(screen.queryByText('File report')).toBeNull();
  });

  it('the first item that needs you is already expanded when a drawer opens', async () => {
    m.today.get.mockResolvedValue(withTasks());
    render(<MyDayView />);
    fireEvent.click(await screen.findByText('one overdue task and one due today'));
    expect(screen.getAllByText('Mark done')).toHaveLength(1);
  });

  it('marking done updates the task, advances to the next item, and moves progress', async () => {
    m.today.get.mockResolvedValue(withTasks());
    render(<MyDayView />);
    fireEvent.click(await screen.findByText('one overdue task and one due today'));
    fireEvent.click(screen.getByText('Mark done'));
    await waitFor(() => expect(m.tasks.update).toHaveBeenCalledWith('t1', { status: 'DONE' }));
    await waitFor(() => expect(screen.getByRole('status', { name: '1 of 2 handled' })).toBeTruthy());
    // the next item is open now
    expect(screen.getByText('Mark done')).toBeTruthy();
    expect(screen.getByText('handled')).toBeTruthy();
    expect(m.today.get).toHaveBeenCalledTimes(2); // reloaded
  });

  it('finishing everything in a chapter shows it as done', async () => {
    m.today.get.mockResolvedValue(withTasks());
    render(<MyDayView />);
    fireEvent.click(await screen.findByText('one overdue task and one due today'));
    fireEvent.click(screen.getByText('Mark done'));
    await waitFor(() => screen.getByText('handled'));
    fireEvent.click(screen.getByText('Mark done'));
    expect(await screen.findByText('Everything here is handled. Nicely done.')).toBeTruthy();
    expect(screen.getByText(/You are all caught up/)).toBeTruthy();
    expect(screen.getAllByText('All handled').length).toBeGreaterThan(0);
  });

  it('a failed update tells the user and does not mark the item handled', async () => {
    m.today.get.mockResolvedValue(withTasks());
    m.tasks.update.mockRejectedValueOnce(new Error('nope'));
    render(<MyDayView />);
    fireEvent.click(await screen.findByText('one overdue task and one due today'));
    fireEvent.click(screen.getByText('Mark done'));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(useTodayStore.getState().handled.size).toBe(0);
    expect(screen.queryByText('handled')).toBeNull();
  });

  it('mail shows the top three, then the rest on request, and discloses coverage', async () => {
    m.today.get.mockResolvedValue(base({ mail: { total: 23, items: [1, 2, 3, 4, 5].map((i) => mailItem(i)) } }));
    render(<MyDayView />);
    fireEvent.click(await screen.findByText(/Person1’s “Subject 1”/));
    const region = screen.getByRole('region', { name: 'Mail that needs you' });
    expect(within(region).getAllByText(/^Subject \d$/)).toHaveLength(3);
    fireEvent.click(within(region).getByText('Show 2 more'));
    expect(within(region).getAllByText(/^Subject \d$/)).toHaveLength(5);
    expect(within(region).getByText('Showing 5 of 23 · View all in Mail')).toBeTruthy();
  });

  it('"Not now" on mail hides it for the session and counts as handled', async () => {
    m.today.get.mockResolvedValue(base({ mail: { total: 1, items: [mailItem(1)] } }));
    render(<MyDayView />);
    fireEvent.click(await screen.findByText(/Person1’s “Subject 1”/));
    fireEvent.click(screen.getByText('Not now'));
    await waitFor(() => expect(useTodayStore.getState().handled.has('mail:m1')).toBe(true));
    expect(m.tasks.update).not.toHaveBeenCalled();
  });

  it('renders model-derived text literally, never as HTML', async () => {
    const evil = '<img src=x onerror="window.__pwned=1">';
    const item = { ...mailItem(1, evil), gist: evil };
    m.today.get.mockResolvedValue(base({ mail: { total: 1, items: [item] } }));
    const { container } = render(<MyDayView />);
    fireEvent.click(await screen.findByText(/Person1’s/));
    expect(container.querySelector('img')).toBeNull();
    expect((window as any).__pwned).toBeUndefined();
  });

  it('narrates the next meeting; the ribbon and the phrase open the same detail', async () => {
    m.today.get.mockResolvedValue(
      base({ events: { available: true, items: [{ id: 'e1', title: 'Budget review', startAt: minutesFromNow(25), endAt: minutesFromNow(85), allDay: false, location: 'Boardroom', minutesDocId: 'd1' }] } }),
    );
    render(<MyDayView />);
    expect(await screen.findByText(/Your next meeting is the/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Budget review, \d\d:\d\d$/ }));
    const region = screen.getByRole('region', { name: 'Your next meeting' });
    expect(within(region).getByText('Open the minutes').getAttribute('href')).toBe('/docs?open=d1');
  });

  it('says so when the calendar cannot be reached, instead of implying a free day', async () => {
    m.today.get.mockResolvedValue(base({ events: { items: [], available: false }, unavailable: ['events'] }));
    render(<MyDayView />);
    expect(await screen.findByText(/could not reach your calendar/)).toBeTruthy();
    expect(screen.queryByText(/calendar is clear/)).toBeNull();
  });

  it('a quiet day is a calm, short page', async () => {
    m.today.get.mockResolvedValue(base());
    render(<MyDayView />);
    expect(await screen.findByText('A calm day. Nothing is waiting on you.')).toBeTruthy();
    expect(screen.getByText('Your calendar is clear today.')).toBeTruthy();
    expect(screen.queryByRole('status', { name: /handled/ })).toBeNull();
  });

  it('the outline lists the chapters with a status and jumps to one', async () => {
    m.today.get.mockResolvedValue(withTasks());
    render(<MyDayView />);
    await screen.findByText(/Good (morning|afternoon|evening)/);
    const nav = screen.getByRole('navigation', { name: 'Sections of your day' });
    expect(within(nav).getByText('Loose ends')).toBeTruthy();
    expect(within(nav).getByText('2 open')).toBeTruthy();
    fireEvent.click(within(nav).getByText('Loose ends'));
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it('↓ moves focus between the rows of an open drawer', async () => {
    m.today.get.mockResolvedValue(withTasks());
    render(<MyDayView />);
    fireEvent.click(await screen.findByText('one overdue task and one due today'));
    const rows = document.querySelectorAll<HTMLElement>('[data-item-row]');
    rows[0].focus();
    fireEvent.keyDown(rows[0], { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rows[1]);
  });

  it('names sections that failed to load, with a retry', async () => {
    m.today.get.mockResolvedValue(base({ unavailable: ['mail'] }));
    render(<MyDayView />);
    expect(await screen.findByText(/could not be loaded \(mail\)/)).toBeTruthy();
  });

  it('shows a retry when the whole load fails', async () => {
    m.today.get.mockRejectedValue(new Error('down'));
    render(<MyDayView />);
    expect(await screen.findByText(/Could not load My Day/)).toBeTruthy();
  });
});
