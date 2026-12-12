import type { TodayEvent } from '@/types/today';

export interface RibbonBlock {
  id: string;
  leftPct: number;
  widthPct: number;
  past: boolean;
  aria: string;
  drawer: 'next' | 'day' | null;
}
export interface Ribbon {
  startHour: number;
  endHour: number;
  blocks: RibbonBlock[];
  nowPct: number | null;
  ticks: { label: string; leftPct: number }[];
}

const pad = (n: number) => String(n).padStart(2, '0');
const hoursOf = (d: Date) => d.getHours() + d.getMinutes() / 60;

/** A strip of the day: meetings as blocks, free time as the empty space, a marker for now. */
export function buildRibbon(events: TodayEvent[], now: Date, focusEventId: string | null): Ribbon {
  const timed = events.filter((e) => !e.allDay);
  let startHour = 7;
  let endHour = 18;
  for (const e of timed) {
    startHour = Math.min(startHour, Math.floor(hoursOf(new Date(e.startAt))));
    endHour = Math.max(endHour, Math.ceil(hoursOf(new Date(e.endAt)) || 24));
  }
  startHour = Math.max(0, startHour);
  endHour = Math.min(24, Math.max(endHour, startHour + 4));
  const span = endHour - startHour;
  const pct = (h: number) => Math.min(100, Math.max(0, ((h - startHour) / span) * 100));

  const blocks = timed.map((e) => {
    const s = new Date(e.startAt);
    const en = new Date(e.endAt);
    const sh = hoursOf(s);
    const eh = en.getDate() !== s.getDate() ? 24 : hoursOf(en);
    return {
      id: e.id,
      leftPct: pct(sh),
      widthPct: Math.max(1.5, pct(eh) - pct(sh)),
      past: en.getTime() <= now.getTime(),
      aria: `${e.title}, ${pad(s.getHours())}:${pad(s.getMinutes())}${en.getTime() <= now.getTime() ? ', finished' : ''}`,
      drawer: (e.id === focusEventId ? 'next' : en.getTime() <= now.getTime() ? null : 'day') as RibbonBlock['drawer'],
    };
  });

  const nowH = hoursOf(now);
  const step = span > 14 ? 4 : 2;
  const ticks = [];
  for (let h = startHour; h < endHour; h += step) ticks.push({ label: `${pad(h)}:00`, leftPct: pct(h) });
  return { startHour, endHour, blocks, nowPct: nowH >= startHour && nowH <= endHour ? pct(nowH) : null, ticks };
}
