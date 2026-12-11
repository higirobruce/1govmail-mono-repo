import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('@/lib/api', () => ({
  api: {
    today: { get: vi.fn(), updatePrefs: vi.fn() },
    auth: { me: vi.fn() },
  },
}));

import { api } from '@/lib/api';
import { useTodayStore } from './today.store';

const prefs0 = { todayMode: null, todayIntroSeenAt: null, todayLastShownDate: null, timeZone: null };
const m = api as any;

beforeEach(() => {
  vi.clearAllMocks();
  useTodayStore.setState({ data: null, loading: false, error: null, prefs: { ...prefs0 }, modalOpen: false, firstRun: false });
});

describe('useTodayStore', () => {
  it('load() sends the browser time zone', async () => {
    m.today.get.mockResolvedValue({ date: '2026-12-11' });
    await useTodayStore.getState().load();
    expect(m.today.get).toHaveBeenCalledWith(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(useTodayStore.getState().data).toEqual({ date: '2026-12-11' });
  });

  it('load() records an error instead of throwing', async () => {
    m.today.get.mockRejectedValue(new Error('down'));
    await useTodayStore.getState().load();
    expect(useTodayStore.getState()).toMatchObject({ loading: false, error: 'down' });
  });

  it('loadPrefs() maps /auth/me, defaulting missing fields to null (existing user)', async () => {
    m.auth.me.mockResolvedValue({ id: 'u1', email: 'a@b.rw' });
    expect(await useTodayStore.getState().loadPrefs()).toEqual(prefs0);
  });

  it('setMode persists and applies the server response', async () => {
    m.today.updatePrefs.mockResolvedValue({ ...prefs0, todayMode: 'modal' });
    await useTodayStore.getState().setMode('modal');
    expect(m.today.updatePrefs).toHaveBeenCalledWith({ mode: 'modal' });
    expect(useTodayStore.getState().prefs?.todayMode).toBe('modal');
  });

  it('setMode applies optimistically, and rolls back when the write fails', async () => {
    let reject!: (e: Error) => void;
    m.today.updatePrefs.mockReturnValue(new Promise((_, r) => (reject = r)));
    const p = useTodayStore.getState().setMode('modal');
    expect(useTodayStore.getState().prefs?.todayMode).toBe('modal');
    reject(new Error('nope'));
    await p;
    expect(useTodayStore.getState().prefs?.todayMode).toBeNull();
  });

  it('markIntroSeen stamps the intro and markShownToday records the date', async () => {
    m.today.updatePrefs.mockImplementation(async (b: any) => ({
      ...prefs0,
      todayIntroSeenAt: b.introSeen ? 'T' : null,
      todayLastShownDate: b.lastShownDate ?? null,
    }));
    await useTodayStore.getState().markIntroSeen();
    expect(m.today.updatePrefs).toHaveBeenCalledWith({ introSeen: true });
    await useTodayStore.getState().markShownToday('2026-12-11');
    expect(m.today.updatePrefs).toHaveBeenLastCalledWith({ lastShownDate: '2026-12-11' });
  });

  it('openModal / closeModal toggle state and clear firstRun', () => {
    useTodayStore.getState().openModal({ firstRun: true });
    expect(useTodayStore.getState()).toMatchObject({ modalOpen: true, firstRun: true });
    useTodayStore.getState().closeModal();
    expect(useTodayStore.getState()).toMatchObject({ modalOpen: false, firstRun: false });
  });
});
