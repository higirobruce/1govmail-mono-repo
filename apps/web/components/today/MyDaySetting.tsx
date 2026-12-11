'use client';

import { useEffect } from 'react';
import { useTodayStore } from '@/stores/today.store';
import type { TodayMode } from '@/types/today';

const OPTIONS: { value: TodayMode; label: string; hint: string }[] = [
  { value: 'tab', label: 'Tab', hint: 'A "My Day" page in the sidebar. Nothing opens by itself.' },
  { value: 'modal', label: 'Modal', hint: 'A large window that opens once each day, and from the sidebar.' },
];

/** Saves immediately (it is not part of the Zimbra preferences Save button). */
export function MyDaySetting() {
  const prefs = useTodayStore((s) => s.prefs);
  const loadPrefs = useTodayStore((s) => s.loadPrefs);
  const setMode = useTodayStore((s) => s.setMode);

  useEffect(() => {
    if (!prefs) void loadPrefs();
  }, [prefs, loadPrefs]);

  const current: TodayMode = prefs?.todayMode ?? 'tab';
  return (
    <fieldset className="py-3">
      <legend className="text-sm font-medium text-foreground">My Day</legend>
      <p className="mb-2 text-xs text-muted-foreground/60">How My Day is shown.</p>
      <div className="flex flex-col gap-2 sm:flex-row" role="radiogroup" aria-label="Show My Day as">
        {OPTIONS.map((o) => (
          <label
            key={o.value}
            className={`flex flex-1 cursor-pointer items-start gap-2 rounded-lg border p-3 text-sm ${current === o.value ? 'border-primary bg-primary/5' : 'border-border/40'}`}
          >
            <input
              type="radio"
              name="my-day-mode"
              value={o.value}
              checked={current === o.value}
              onChange={() => {
                if (current !== o.value) void setMode(o.value);
              }}
              className="mt-1"
            />
            <span>
              <span className="font-medium">{o.label}</span>
              <span className="block text-xs text-muted-foreground">{o.hint}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
