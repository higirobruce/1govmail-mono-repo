export interface ScoreCard {
  importance: string;
  asksOfMe: unknown;
  deadlines: unknown;
}
export interface ScoreMsg {
  isRead: boolean;
  isStarred: boolean;
  fromEmail: string;
}

const DAY = 86_400_000;
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

export function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];
}

/**
 * Best-effort parse of fuzzy deadline text ("Friday", "tomorrow", "Dec 13", "2026-12-12").
 * Returns null when it cannot tell — such a deadline is shown but never scores.
 */
export function parseDeadline(text: string, now: Date): Date | null {
  const t = text.toLowerCase();
  const startOfToday = new Date(now);
  startOfToday.setUTCHours(0, 0, 0, 0);
  if (/\b(today|tonight|eod|end of day|asap|immediately)\b/.test(t)) return new Date(startOfToday.getTime() + DAY - 1);
  if (/\btomorrow\b/.test(t)) return new Date(startOfToday.getTime() + 2 * DAY - 1);
  const wd = WEEKDAYS.findIndex((d) => t.includes(d) || t.includes(d.slice(0, 3) + ' ') || t === d.slice(0, 3));
  if (wd >= 0) {
    const diff = (wd - now.getUTCDay() + 7) % 7;
    return new Date(startOfToday.getTime() + (diff + 1) * DAY - 1);
  }
  const iso = /\b(\d{4}-\d{2}-\d{2})\b/.exec(text);
  const direct = Date.parse(iso ? iso[1] : text);
  if (!Number.isNaN(direct)) {
    const d = new Date(direct);
    // Date.parse("Dec 13") lands in 2001 on V8; reject years that are clearly not this one.
    if (Math.abs(d.getUTCFullYear() - now.getUTCFullYear()) <= 1) return new Date(d.getTime() + DAY - 1);
  }
  return null;
}

export function nearestDeadline(deadlines: string[], now: Date): { text: string; at: Date } | null {
  let best: { text: string; at: Date } | null = null;
  for (const text of deadlines) {
    const at = parseDeadline(text, now);
    if (!at) continue;
    if (at.getTime() < now.getTime() - DAY || at.getTime() > now.getTime() + 2 * DAY) continue;
    if (!best || at < best.at) best = { text, at };
  }
  return best;
}

/** Additive, explainable score. `reasons` backs the "why is this here" text on each row. */
export function scoreCard(
  card: ScoreCard,
  msg: ScoreMsg,
  ctx: { now: Date; knownSenders: Set<string> },
): { score: number; reasons: string[]; candidate: boolean } {
  let score = 0;
  const reasons: string[] = [];
  const asks = asStringArray(card.asksOfMe);
  const dl = nearestDeadline(asStringArray(card.deadlines), ctx.now);

  if (card.importance === 'high') { score += 3; reasons.push('high importance'); }
  if (asks.length > 0) { score += 3; reasons.push('asks you to act'); }
  if (dl) { score += 2; reasons.push(`deadline ${dl.text}`); }
  const candidate = card.importance === 'high' || asks.length > 0 || !!dl;
  if (!msg.isRead) score += 1;
  if (msg.isStarred) { score += 1; reasons.push('starred'); }
  if (ctx.knownSenders.has(msg.fromEmail.toLowerCase())) score += 1;
  return { score, reasons, candidate };
}
