import { parseNarrativeSections } from './narrative.validate';
import { MAX_BODY_CHARS, MAX_HEADING_CHARS, type OrgItem } from './org.types';

const item = (over: Partial<OrgItem> = {}): OrgItem => ({
  kind: 'meeting', id: 'e1', title: 'Network readiness review',
  at: '2026-10-05T09:00:00.000Z', participantCount: 15, ...over,
});

const wrap = (sections: unknown) => JSON.stringify({ sections });

describe('parseNarrativeSections', () => {
  it('keeps a well-formed section and its known refs', () => {
    const items = [item()];
    const out = parseNarrativeSections(
      wrap([{ heading: 'Readiness', body: 'A review happened.', itemRefs: ['meeting:e1'] }]),
      items,
    );
    expect(out).toEqual([
      { heading: 'Readiness', body: 'A review happened.', itemRefs: ['meeting:e1'] },
    ]);
  });

  // Review Focus #1 — the likeliest real response shape.
  it('parses JSON wrapped in a markdown fence with prose around it', () => {
    const raw = 'Here you go:\n```json\n' +
      wrap([{ heading: 'Readiness', body: 'A review.', itemRefs: ['meeting:e1'] }]) +
      '\n```\nHope that helps.';
    const out = parseNarrativeSections(raw, [item()]);
    expect(out).toHaveLength(1);
    expect(out[0].heading).toBe('Readiness');
  });

  it('drops a ref the server never supplied', () => {
    const out = parseNarrativeSections(
      wrap([{ heading: 'H', body: 'B', itemRefs: ['meeting:e1', 'document:ghost'] }]),
      [item()],
    );
    expect(out[0].itemRefs).toEqual(['meeting:e1']);
  });

  it('rejects a section whose refs are all unknown', () => {
    const out = parseNarrativeSections(
      wrap([{ heading: 'H', body: 'B', itemRefs: ['document:ghost'] }]),
      [item()],
    );
    expect(out).toEqual([]);
  });

  // Review Focus #2
  it('de-duplicates repeated refs while preserving order', () => {
    const items = [item(), item({ kind: 'document', id: 'd1' })];
    const out = parseNarrativeSections(
      wrap([{ heading: 'H', body: 'B', itemRefs: ['document:d1', 'meeting:e1', 'document:d1'] }]),
      items,
    );
    expect(out[0].itemRefs).toEqual(['document:d1', 'meeting:e1']);
  });

  // Review Focus #3 — malformed shapes must not throw.
  it.each([
    ['not json at all', 'sorry, I cannot do that'],
    ['sections not an array', JSON.stringify({ sections: { heading: 'H' } })],
    ['a section that is a bare string', wrap(['just a sentence'])],
    ['a section missing itemRefs', wrap([{ heading: 'H', body: 'B' }])],
  ])('returns [] for %s', (_label, raw) => {
    expect(parseNarrativeSections(raw, [item()])).toEqual([]);
  });

  it.each([
    [1, 1],
    [2, 1],
    [3, 2],
    [5, 2],
    [6, 4],
    [9, 4],
  ])('truncates to the section budget: %i items -> %i section(s)', (itemCount, expected) => {
    const items = Array.from({ length: itemCount }, (_, i) => item({ id: `e${i}` }));
    const sections = Array.from({ length: 6 }, (_, i) => ({
      heading: `H${i}`, body: 'B.', itemRefs: [`meeting:e0`],
    }));
    const out = parseNarrativeSections(wrap(sections), items);
    expect(out).toHaveLength(expected);
    expect(out[0].heading).toBe('H0');
  });

  it('cuts a body to the sentence budget, never mid-sentence', () => {
    const body = 'One. Two. Three. Four. Five.';
    const out = parseNarrativeSections(
      wrap([{ heading: 'H', body, itemRefs: ['meeting:e1'] }]),
      [item(), item({ id: 'e2' })], // 2 items -> 2 sentences
    );
    expect(out[0].body).toBe('One. Two.');
  });

  // Review Focus #4
  it('clamps a body that has no sentence terminator at all', () => {
    const body = 'x'.repeat(MAX_BODY_CHARS + 200);
    const out = parseNarrativeSections(
      wrap([{ heading: 'H', body, itemRefs: ['meeting:e1'] }]),
      [item()],
    );
    expect(out[0].body).toHaveLength(MAX_BODY_CHARS);
  });

  it('flattens control characters and clamps an over-long heading', () => {
    // Fixture: 5 newlines in sequence reduce to 1 space, saving 4 chars during flatten.
    // Before flatten: 81 chars. After flatten: 77 chars. This proves flatten runs before clamp,
    // not after (if clamped first at 80, the newlines would be cut, leaving "Line" only).
    const heading = `Line\n\n\n\n\nbreak ${'y'.repeat(66)}`;
    const out = parseNarrativeSections(
      wrap([{ heading, body: 'B.', itemRefs: ['meeting:e1'] }]),
      [item()],
    );
    expect(out[0].heading).toBe(`Line break ${'y'.repeat(66)}`);
  });
});
