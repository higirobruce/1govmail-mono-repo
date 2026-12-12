'use client';

import { create } from 'zustand';
import { api } from '@/lib/api';
import { browserTz } from '@/lib/today/autoOpen';
import type { TodayMode, TodayPayload, TodayPrefs } from '@/types/today';

interface TodayState {
  data: TodayPayload | null;
  loading: boolean;
  error: string | null;
  prefs: TodayPrefs | null;
  /** Item keys the user has handled this session (drives progress and instant feedback). */
  handled: Set<string>;
  modalOpen: boolean;
  /** True while the modal is showing the one-time intro (mode choice). */
  firstRun: boolean;

  load: () => Promise<void>;
  markHandled: (key: string) => void;
  loadPrefs: () => Promise<TodayPrefs | null>;
  openModal: (opts?: { firstRun?: boolean }) => void;
  closeModal: () => void;
  setMode: (mode: TodayMode) => Promise<void>;
  markIntroSeen: () => Promise<void>;
  markShownToday: (date: string) => Promise<void>;
}

export const useTodayStore = create<TodayState>()((set, get) => {
  /** Optimistic prefs write with rollback if the server refuses. */
  const writePrefs = async (
    optimistic: Partial<TodayPrefs>,
    body: Parameters<typeof api.today.updatePrefs>[0],
  ) => {
    const before = get().prefs;
    set({ prefs: { todayMode: null, todayIntroSeenAt: null, todayLastShownDate: null, timeZone: null, ...before, ...optimistic } });
    try {
      const saved = await api.today.updatePrefs(body);
      set({ prefs: saved });
    } catch {
      set({ prefs: before });
    }
  };

  return {
    data: null,
    loading: false,
    error: null,
    prefs: null,
    handled: new Set<string>(),
    modalOpen: false,
    firstRun: false,

    markHandled: (key) => set((s) => ({ handled: new Set(s.handled).add(key) })),

    load: async () => {
      set({ loading: true, error: null });
      try {
        const data = await api.today.get(browserTz());
        set({ data, loading: false });
      } catch (e) {
        set({ loading: false, error: e instanceof Error ? e.message : 'Could not load My Day' });
      }
    },

    loadPrefs: async () => {
      try {
        const me = await api.auth.me();
        const prefs: TodayPrefs = {
          todayMode: me?.todayMode ?? null,
          todayIntroSeenAt: me?.todayIntroSeenAt ?? null,
          todayLastShownDate: me?.todayLastShownDate ?? null,
          timeZone: me?.timeZone ?? null,
        };
        set({ prefs });
        return prefs;
      } catch {
        return null;
      }
    },

    openModal: (opts) => set({ modalOpen: true, firstRun: !!opts?.firstRun }),
    closeModal: () => set({ modalOpen: false, firstRun: false }),

    setMode: (mode) => writePrefs({ todayMode: mode }, { mode }),
    markIntroSeen: () => writePrefs({ todayIntroSeenAt: new Date().toISOString() }, { introSeen: true }),
    markShownToday: (date) => writePrefs({ todayLastShownDate: date }, { lastShownDate: date }),
  };
});
