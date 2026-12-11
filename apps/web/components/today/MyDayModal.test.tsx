import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn() }),
  usePathname: () => '/mail',
}));
vi.mock('next/link', () => ({ default: ({ href, children, ...r }: any) => <a href={href} {...r}>{children}</a> }));
vi.mock('@/lib/api', () => ({
  api: {
    today: { get: vi.fn(), updatePrefs: vi.fn() },
    auth: { me: vi.fn() },
    tasks: { update: vi.fn() },
    mail: { promoteCommitment: vi.fn(), updateCommitment: vi.fn() },
  },
}));
vi.mock('@/stores/auth.store', () => {
  const state = { user: { displayName: 'Ada Lovelace' }, isAuthenticated: true };
  return { useAuthStore: (sel?: any) => (sel ? sel(state) : state) };
});

import { api } from '@/lib/api';
import { useTodayStore } from '@/stores/today.store';
import { localDate, browserTz } from '@/lib/today/autoOpen';
import { MyDayModal } from './MyDayModal';

const m = api as any;
const C = { items: [], total: 0 };
const emptyPayload = {
  date: '2026-12-11', tz: 'UTC', generatedAt: '', unavailable: [],
  events: { items: [], available: true }, mail: C,
  tasks: { overdue: C, today: C, reminders: C },
  commitments: { owe: C, waiting: C, resolveHints: C }, docs: C,
};
const todayLocal = () => localDate(new Date(), browserTz());

function mePrefs(p: any) {
  m.auth.me.mockResolvedValue({ id: 'u1', todayMode: null, todayIntroSeenAt: null, todayLastShownDate: null, timeZone: null, ...p });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.today.get.mockResolvedValue(emptyPayload);
  m.today.updatePrefs.mockImplementation(async (b: any) => ({
    todayMode: b.mode ?? null, todayIntroSeenAt: b.introSeen ? 'T' : null, todayLastShownDate: b.lastShownDate ?? null, timeZone: null,
  }));
  useTodayStore.setState({ data: null, prefs: null, modalOpen: false, firstRun: false, error: null, loading: false });
});

describe('MyDayModal', () => {
  it('opens the first-run modal for a user who never saw it (new or existing-after-upgrade)', async () => {
    mePrefs({});
    render(<MyDayModal />);
    expect(await screen.findByText('Show as a tab (recommended)')).toBeTruthy();
    expect(screen.getByText('Always open as a modal')).toBeTruthy();
  });

  it('choosing the tab saves the mode, marks the intro seen and navigates to /today', async () => {
    mePrefs({});
    render(<MyDayModal />);
    fireEvent.click(await screen.findByText('Show as a tab (recommended)'));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/today'));
    expect(m.today.updatePrefs).toHaveBeenCalledWith({ mode: 'tab' });
    expect(m.today.updatePrefs).toHaveBeenCalledWith({ introSeen: true });
    expect(useTodayStore.getState().modalOpen).toBe(false);
  });

  it('choosing modal saves the mode and stamps today so it does not reopen on reload', async () => {
    mePrefs({});
    render(<MyDayModal />);
    fireEvent.click(await screen.findByText('Always open as a modal'));
    await waitFor(() => expect(m.today.updatePrefs).toHaveBeenCalledWith({ mode: 'modal' }));
    expect(m.today.updatePrefs).toHaveBeenCalledWith({ introSeen: true });
    expect(m.today.updatePrefs).toHaveBeenCalledWith({ lastShownDate: todayLocal() });
    expect(push).not.toHaveBeenCalled();
  });

  it('Esc during the intro counts as seen but does not change the mode', async () => {
    mePrefs({});
    render(<MyDayModal />);
    await screen.findByText('Show as a tab (recommended)');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(m.today.updatePrefs).toHaveBeenCalledWith({ introSeen: true }));
    expect(m.today.updatePrefs).not.toHaveBeenCalledWith(expect.objectContaining({ mode: expect.anything() }));
  });

  it('tab mode never auto-opens', async () => {
    mePrefs({ todayMode: 'tab', todayIntroSeenAt: '2026-12-01T00:00:00Z' });
    render(<MyDayModal />);
    await waitFor(() => expect(m.auth.me).toHaveBeenCalled());
    await act(async () => {});
    expect(useTodayStore.getState().modalOpen).toBe(false);
    expect(screen.queryByText('Show as a tab (recommended)')).toBeNull();
  });

  it('modal mode opens once a day (no intro footer) and stamps the date immediately', async () => {
    mePrefs({ todayMode: 'modal', todayIntroSeenAt: '2026-12-01T00:00:00Z', todayLastShownDate: '2000-01-01' });
    render(<MyDayModal />);
    await waitFor(() => expect(useTodayStore.getState().modalOpen).toBe(true));
    expect(screen.queryByText('Show as a tab (recommended)')).toBeNull();
    await waitFor(() => expect(m.today.updatePrefs).toHaveBeenCalledWith({ lastShownDate: todayLocal() }));
  });

  it('modal mode does not reopen when already shown today', async () => {
    mePrefs({ todayMode: 'modal', todayIntroSeenAt: '2026-12-01T00:00:00Z', todayLastShownDate: todayLocal() });
    render(<MyDayModal />);
    await waitFor(() => expect(m.auth.me).toHaveBeenCalled());
    await act(async () => {});
    expect(useTodayStore.getState().modalOpen).toBe(false);
  });

  it('does nothing visible if the preferences cannot be loaded', async () => {
    m.auth.me.mockRejectedValue(new Error('offline'));
    render(<MyDayModal />);
    await waitFor(() => expect(m.auth.me).toHaveBeenCalled());
    await act(async () => {});
    expect(useTodayStore.getState().modalOpen).toBe(false);
  });
});
