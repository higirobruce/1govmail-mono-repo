import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('@/lib/api', () => ({
  api: { today: { get: vi.fn(), updatePrefs: vi.fn() }, auth: { me: vi.fn() } },
}));
import { api } from '@/lib/api';
import { useTodayStore } from '@/stores/today.store';
import { MyDaySetting } from './MyDaySetting';

const m = api as any;
const prefs = (mode: any) => ({ todayMode: mode, todayIntroSeenAt: 'T', todayLastShownDate: null, timeZone: null });

beforeEach(() => {
  vi.clearAllMocks();
  m.today.updatePrefs.mockImplementation(async (b: any) => prefs(b.mode));
});

describe('MyDaySetting', () => {
  it('defaults to Tab when nothing was ever chosen', () => {
    useTodayStore.setState({ prefs: prefs(null) });
    render(<MyDaySetting />);
    expect((screen.getByLabelText(/Tab/) as HTMLInputElement).checked).toBe(true);
  });

  it('switching to Modal saves exactly once; re-clicking the current option does not save', async () => {
    useTodayStore.setState({ prefs: prefs('tab') });
    render(<MyDaySetting />);
    fireEvent.click(screen.getByLabelText(/Modal/));
    await waitFor(() => expect(m.today.updatePrefs).toHaveBeenCalledTimes(1));
    expect(m.today.updatePrefs).toHaveBeenCalledWith({ mode: 'modal' });
    fireEvent.click(screen.getByLabelText(/Modal/));
    expect(m.today.updatePrefs).toHaveBeenCalledTimes(1);
  });

  it('loads preferences itself when the store has none', async () => {
    useTodayStore.setState({ prefs: null });
    m.auth.me.mockResolvedValue({ todayMode: 'modal', todayIntroSeenAt: 'T' });
    render(<MyDaySetting />);
    await waitFor(() => expect((screen.getByLabelText(/Modal/) as HTMLInputElement).checked).toBe(true));
  });
});
