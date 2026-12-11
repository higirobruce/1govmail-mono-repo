import type { TodayMode } from '@/types/today';

export type AutoOpen = 'first-run' | 'daily' | null;

/**
 * Whether My Day should open by itself right now.
 *  - never seen the intro (new users AND existing users after the upgrade) → first-run
 *  - tab mode (or never chosen) → never auto-opens
 *  - modal mode → once per local day
 */
export function shouldAutoOpen(p: {
  introSeenAt: string | null;
  mode: TodayMode | null;
  lastShownDate: string | null;
  todayLocal: string;
}): AutoOpen {
  if (!p.introSeenAt) return 'first-run';
  if (p.mode !== 'modal') return null;
  return p.lastShownDate === p.todayLocal ? null : 'daily';
}

/** 'YYYY-MM-DD' for `now` in an IANA zone. Falls back to the browser zone if invalid. */
export function localDate(now: Date, tz?: string | null): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz || undefined, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  }
}

export function browserTz(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}
