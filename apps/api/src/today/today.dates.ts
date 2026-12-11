import { BadRequestException } from '@nestjs/common';

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function validZone(tz: string | undefined | null): tz is string {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Pick the first valid IANA zone of (requested, stored fallback), else UTC. Never throws. */
export function resolveTz(tz?: string | null, fallback?: string | null): string {
  if (validZone(tz)) return tz;
  if (validZone(fallback)) return fallback;
  return 'UTC';
}

/** The wall-clock parts of `instant` in `tz`. */
function parts(instant: Date, tz: string) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const o: Record<string, number> = {};
  for (const p of f.formatToParts(instant)) if (p.type !== 'literal') o[p.type] = Number(p.value);
  return o as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

/** 'YYYY-MM-DD' of `now` as seen in `tz`. */
export function localDateStr(now: Date, tz: string): string {
  const p = parts(now, tz);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** The UTC instant at which the wall clock in `tz` reads y-m-d 00:00:00. */
function localMidnightUtc(y: number, m: number, d: number, tz: string): Date {
  const target = Date.UTC(y, m - 1, d, 0, 0, 0);
  let guess = target;
  // Each pass removes the remaining wall-clock error; two converge even when the
  // offset changes between the first guess and the answer (DST).
  for (let i = 0; i < 2; i++) {
    const p = parts(new Date(guess), tz);
    const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    guess -= wall - target;
  }
  return new Date(guess);
}

function nextDay(y: number, m: number, d: number): [number, number, number] {
  const n = new Date(Date.UTC(y, m - 1, d + 1));
  return [n.getUTCFullYear(), n.getUTCMonth() + 1, n.getUTCDate()];
}

/** Start (inclusive) and end (exclusive) of a local calendar day in `tz`. */
export function dayBounds(
  tz: string,
  date?: string,
  now: Date = new Date(),
): { start: Date; end: Date; dateStr: string } {
  let dateStr: string;
  if (date !== undefined) {
    const m = DATE_RE.exec(date);
    const probe = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
    if (!m || !probe || probe.getUTCMonth() !== +m[2] - 1 || probe.getUTCDate() !== +m[3]) {
      throw new BadRequestException('date must be a valid YYYY-MM-DD');
    }
    dateStr = date;
  } else {
    dateStr = localDateStr(now, tz);
  }
  const [y, mo, d] = dateStr.split('-').map(Number);
  const start = localMidnightUtc(y, mo, d, tz);
  const [ny, nm, nd] = nextDay(y, mo, d);
  return { start, end: localMidnightUtc(ny, nm, nd, tz), dateStr };
}
