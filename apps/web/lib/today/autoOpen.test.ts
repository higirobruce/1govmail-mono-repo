import { describe, it, expect } from 'vitest';
import { shouldAutoOpen, localDate } from './autoOpen';

const base = { introSeenAt: '2026-12-01T00:00:00Z', todayLocal: '2026-12-11' };

describe('shouldAutoOpen', () => {
  it('first run: intro never seen, whatever the mode', () => {
    for (const mode of [null, 'tab', 'modal'] as const) {
      expect(shouldAutoOpen({ ...base, introSeenAt: null, mode, lastShownDate: null })).toBe('first-run');
    }
  });
  it('tab mode and never-chosen never auto-open', () => {
    expect(shouldAutoOpen({ ...base, mode: 'tab', lastShownDate: null })).toBeNull();
    expect(shouldAutoOpen({ ...base, mode: null, lastShownDate: '2026-01-01' })).toBeNull();
  });
  it('modal mode opens once per day', () => {
    expect(shouldAutoOpen({ ...base, mode: 'modal', lastShownDate: '2026-12-10' })).toBe('daily');
    expect(shouldAutoOpen({ ...base, mode: 'modal', lastShownDate: null })).toBe('daily');
    expect(shouldAutoOpen({ ...base, mode: 'modal', lastShownDate: '2026-12-11' })).toBeNull();
  });
  it('rolls over at local midnight', () => {
    const shown = '2026-12-11';
    expect(shouldAutoOpen({ ...base, mode: 'modal', lastShownDate: shown, todayLocal: '2026-12-12' })).toBe('daily');
  });
});

describe('localDate', () => {
  it('uses the given zone, not UTC', () => {
    const t = new Date('2026-12-11T22:30:00Z');
    expect(localDate(t, 'Africa/Kigali')).toBe('2026-12-12');
    expect(localDate(t, 'UTC')).toBe('2026-12-11');
  });
  it('does not throw on a bad zone', () => {
    expect(localDate(new Date('2026-12-11T10:00:00Z'), 'Nope/Zone')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
