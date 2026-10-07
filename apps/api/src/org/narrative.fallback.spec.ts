import { buildFallbackSection } from './narrative.fallback';
import type { OrgItem } from './org.types';

const item = (over: Partial<OrgItem> = {}): OrgItem => ({
  kind: 'meeting', id: 'e1', title: 'Review',
  at: '2026-10-05T09:00:00.000Z', participantCount: 15, ...over,
});

describe('buildFallbackSection', () => {
  it('states the count and the largest gathering, and cites every item', () => {
    const items = [
      item({ participantCount: 2 }),
      item({ kind: 'document', id: 'd1', participantCount: 15 }),
      item({ kind: 'minutes', id: 'm1', participantCount: 8 }),
    ];
    const [section] = buildFallbackSection(items, 'week');

    expect(section.heading).toBe('This week');
    expect(section.body).toContain('3 items');
    expect(section.body).toContain('15 people');
    expect(section.itemRefs).toEqual(['meeting:e1', 'document:d1', 'minutes:m1']);
  });

  it('says nothing about participants when no item has any', () => {
    const [section] = buildFallbackSection([item({ participantCount: 0 })], 'day');
    expect(section.heading).toBe('Today');
    expect(section.body).toContain('1 item');
    expect(section.body).not.toContain('people');
  });

  it('uses singular "person" when exactly one', () => {
    const [section] = buildFallbackSection([item({ participantCount: 1 })], 'day');
    expect(section.body).toContain('1 person');
    expect(section.body).not.toContain('people');
  });

  it('returns nothing for an empty window', () => {
    expect(buildFallbackSection([], 'month')).toEqual([]);
  });

  // The fallback exists so an outage never invents — it may only restate
  // counts and dates already rendered beneath it.
  it('never includes an item title', () => {
    const [section] = buildFallbackSection([item({ title: 'Secret project Falcon' })], 'week');
    expect(section.body).not.toContain('Falcon');
  });
});
