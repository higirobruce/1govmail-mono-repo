import { parseDeadline, scoreCard } from './today.score';

const now = new Date('2026-12-11T09:00:00Z'); // a Friday
const msg = { isRead: true, isStarred: false, fromEmail: 'x@y.rw' };
const ctx = { now, knownSenders: new Set<string>() };
const card = (o: any = {}) => ({ importance: 'normal', asksOfMe: [], deadlines: [], ...o });

describe('scoreCard', () => {
  it('high importance alone is a candidate worth 3', () => {
    const r = scoreCard(card({ importance: 'high' }), msg, ctx);
    expect(r).toMatchObject({ score: 3, candidate: true, reasons: ['high importance'] });
  });
  it('asksOfMe alone is a candidate worth 3', () => {
    const r = scoreCard(card({ asksOfMe: ['approve budget'] }), msg, ctx);
    expect(r).toMatchObject({ score: 3, candidate: true, reasons: ['asks you to act'] });
  });
  it('a deadline within 48h scores 2 and names the deadline', () => {
    const r = scoreCard(card({ deadlines: ['tomorrow'] }), msg, ctx);
    expect(r).toMatchObject({ score: 2, candidate: true, reasons: ['deadline tomorrow'] });
  });
  it('an unparseable deadline neither scores nor makes the card a candidate', () => {
    const r = scoreCard(card({ deadlines: ['when the stars align'] }), msg, ctx);
    expect(r).toMatchObject({ score: 0, candidate: false });
  });
  it('a deadline far in the future does not score', () => {
    expect(scoreCard(card({ deadlines: ['2026-12-30'] }), msg, ctx).candidate).toBe(false);
  });
  it('unread, starred and known sender add one point each; unread/known are not candidates alone', () => {
    const r = scoreCard(
      card(),
      { isRead: false, isStarred: true, fromEmail: 'Boss@Gov.rw' },
      { now, knownSenders: new Set(['boss@gov.rw']) },
    );
    expect(r.score).toBe(3);
    expect(r.candidate).toBe(false);
  });
  it('signals combine', () => {
    const r = scoreCard(
      card({ importance: 'high', asksOfMe: ['a'], deadlines: ['today'] }),
      { isRead: false, isStarred: false, fromEmail: 'a@b.rw' },
      ctx,
    );
    expect(r.score).toBe(3 + 3 + 2 + 1);
  });
  it('null / non-array JSON columns do not throw', () => {
    expect(() => scoreCard({ importance: 'normal', asksOfMe: null, deadlines: { x: 1 } }, msg, ctx)).not.toThrow();
  });
});

describe('parseDeadline', () => {
  it('handles weekday names relative to now', () => {
    const d = parseDeadline('by Monday', now)!;
    expect(d.toISOString().slice(0, 10)).toBe('2026-12-14');
  });
  it('handles ISO dates', () => {
    expect(parseDeadline('due 2026-12-12', now)!.toISOString().slice(0, 10)).toBe('2026-12-12');
  });
  it('returns null for gibberish', () => expect(parseDeadline('soonish', now)).toBeNull());
});
