import type { DigestWindow, NarrativeSection, OrgItem } from './org.types';

const WINDOW_LABEL: Record<DigestWindow, string> = {
  day: 'Today', week: 'This week', month: 'This month',
};

/**
 * What the page shows when generation fails. Assembled in code from counts the
 * reader can verify against the rows beneath it — never a title, never a theme,
 * never a claim about what the work means. A bare list is a worse failure than
 * a plain sentence, but an invented sentence is worse than both.
 */
export function buildFallbackSection(
  items: OrgItem[],
  window: DigestWindow,
): NarrativeSection[] {
  if (items.length === 0) return [];

  const noun = items.length === 1 ? '1 item' : `${items.length} items`;
  const largest = Math.max(...items.map((i) => i.participantCount));
  const personNoun = largest === 1 ? 'person' : 'people';
  const tail = largest > 0 ? `; the largest gathering had ${largest} ${personNoun}` : '';

  return [{
    heading: WINDOW_LABEL[window],
    body: `${noun} across the institution${tail}.`,
    itemRefs: items.map((i) => `${i.kind}:${i.id}`),
  }];
}
