import { selectMeetings } from './org.meetings';
import { MEETING_MIN_ATTENDEES } from './org.types';

/** Derived from the constant, not hardcoded: the threshold is expected to rise
 *  as adoption grows, and these fixtures should follow it rather than break. */
const atThreshold = Array.from({ length: MEETING_MIN_ATTENDEES }, (_, i) => ({ email: `p${i}@risa.gov.rw` }));
const belowThreshold = atThreshold.slice(0, MEETING_MIN_ATTENDEES - 1);

const range = {
  aheadFrom: new Date('2026-10-06T00:00:00Z'),
  aheadTo:   new Date('2026-10-13T00:00:00Z'),
  pastFrom:  new Date('2026-09-29T00:00:00Z'),
  pastTo:    new Date('2026-10-06T00:00:00Z'),
};

const ev = (over: Partial<any> = {}) => ({
  id: 'e1',
  title: 'Network readiness review',
  startAt: new Date('2026-10-08T09:00:00Z'),
  icalUid: 'uid-1',
  attendees: atThreshold,
  ...over,
});

function makePrisma(rows: any[]) {
  return { calendarEvent: { findMany: jest.fn().mockResolvedValue(rows) } } as any;
}

/** ahead rows, past rows, then the caller's own copies for the href lookup. */
function makePrismaSeq(ahead: any[], past: any[], mine: any[] = []) {
  return {
    calendarEvent: {
      findMany: jest.fn()
        .mockResolvedValueOnce(ahead)
        .mockResolvedValueOnce(past)
        .mockResolvedValueOnce(mine),
    },
  } as any;
}

describe('selectMeetings', () => {
  // Review Focus #2 — a missing institution filter is a cross-institution leak.
  it('scopes every query to the institution', async () => {
    const prisma = makePrisma([]);
    await selectMeetings(prisma, 'risa', range, 'user-1');
    // A for-of over zero calls would vacuously pass every assertion below,
    // so pin down that both the ahead and past queries actually ran.
    expect(prisma.calendarEvent.findMany).toHaveBeenCalledTimes(2);
    for (const call of prisma.calendarEvent.findMany.mock.calls) {
      expect(call[0].where.user).toEqual({ institutionId: 'risa' });
    }
  });

  it('keeps an event at the attendee threshold', async () => {
    const prisma = makePrisma([ev()]);
    const out = await selectMeetings(prisma, 'risa', range, 'user-1');
    expect(out.ahead).toHaveLength(1);
    // makePrisma resolves the same fixture row for every call, including the
    // href lookup, so this row legitimately resolves to its own id.
    expect(out.ahead[0]).toEqual({
      kind: 'meeting',
      id: 'e1',
      title: 'Network readiness review',
      at: '2026-10-08T09:00:00.000Z',
      participantCount: MEETING_MIN_ATTENDEES,
      href: '/calendar?event=e1',
    });
  });

  it('drops an event below the threshold', async () => {
    const prisma = makePrisma([ev({ attendees: belowThreshold })]);
    const out = await selectMeetings(prisma, 'risa', range, 'user-1');
    // An empty expectation is satisfied by a stub that never queries at all,
    // so confirm the row was actually fetched and then filtered out.
    expect(prisma.calendarEvent.findMany).toHaveBeenCalledTimes(2);
    expect(out.ahead).toHaveLength(0);
  });

  // Review Focus #3 — providers vary; a bad column must not break the lane.
  it('survives attendees that are null, missing, or not an array', async () => {
    const prisma = makePrisma([
      ev({ id: 'a', attendees: null }),
      ev({ id: 'b', attendees: undefined }),
      ev({ id: 'c', attendees: 'nonsense' }),
      ev({ id: 'd', attendees: {} }),
    ]);
    const out = await selectMeetings(prisma, 'risa', range, 'user-1');
    // Same vacuous-pass risk as above: a no-op stub also yields two empty
    // arrays, so pin down that the rows were fetched and then rejected.
    expect(prisma.calendarEvent.findMany).toHaveBeenCalledTimes(2);
    expect(out.ahead).toEqual([]);
    expect(out.concluded).toEqual([]);
  });

  it('shows a meeting once when two mailboxes hold it', async () => {
    const prisma = makePrisma([
      ev({ id: 'copy-1', icalUid: 'shared-uid' }),
      ev({ id: 'copy-2', icalUid: 'shared-uid' }),
    ]);
    const out = await selectMeetings(prisma, 'risa', range, 'user-1');
    expect(out.ahead).toHaveLength(1);
  });

  // icalUid is absent on most historical rows; the fallback key carries them.
  it('de-duplicates on title and start when icalUid is missing', async () => {
    const prisma = makePrisma([
      ev({ id: 'x', icalUid: null }),
      ev({ id: 'y', icalUid: null, title: 'NETWORK READINESS REVIEW' }),
    ]);
    const out = await selectMeetings(prisma, 'risa', range, 'user-1');
    expect(out.ahead).toHaveLength(1);
  });

  it('separates future meetings from concluded ones', async () => {
    const prisma = makePrisma([]);
    await selectMeetings(prisma, 'risa', range, 'user-1');
    const wheres = prisma.calendarEvent.findMany.mock.calls.map((c: any[]) => c[0].where.startAt);
    expect(wheres).toContainEqual({ gte: range.aheadFrom, lte: range.aheadTo });
    expect(wheres).toContainEqual({ gte: range.pastFrom, lt: range.pastTo });
  });

  it('links a meeting to the reader\'s own copy, not the organiser\'s row', async () => {
    const prisma = makePrismaSeq(
      [ev({ id: 'organiser-row', icalUid: 'uid-1' })],
      [],
      [{ id: 'my-row', icalUid: 'uid-1' }],
    );

    const { ahead } = await selectMeetings(prisma, 'risa', range, 'user-1');

    expect(ahead[0].href).toBe('/calendar?event=my-row');
    // Scoped to the caller, or it resolves somebody else's row.
    const lookup = prisma.calendarEvent.findMany.mock.calls[2][0];
    expect(lookup.where.userId).toBe('user-1');
    expect(lookup.where.icalUid).toEqual({ in: ['uid-1'] });
  });

  // Review Focus #5
  it('gives no href when the meeting has no icalUid', async () => {
    const prisma = makePrismaSeq([ev({ id: 'e1', icalUid: null })], [], []);
    const { ahead } = await selectMeetings(prisma, 'risa', range, 'user-1');
    expect(ahead[0].href).toBeUndefined();
  });

  it('gives no href when the reader holds no copy of the meeting', async () => {
    const prisma = makePrismaSeq([ev({ id: 'organiser-row', icalUid: 'uid-1' })], [], []);
    const { ahead } = await selectMeetings(prisma, 'risa', range, 'user-1');
    expect(ahead[0].href).toBeUndefined();
  });

  it('does not run the href lookup when nothing has an icalUid', async () => {
    const prisma = makePrismaSeq([ev({ id: 'e1', icalUid: null })], [], []);
    await selectMeetings(prisma, 'risa', range, 'user-1');
    expect(prisma.calendarEvent.findMany).toHaveBeenCalledTimes(2);
  });

  // A duplicate-sync artifact can leave one user holding two of their own
  // rows under the same icalUid. Without an ORDER BY the winner would be
  // whatever order Postgres happened to return; pin it to the first by id.
  it('resolves a duplicate icalUid in the reader\'s own rows to the first by id, stably', async () => {
    const prisma = makePrismaSeq(
      [ev({ id: 'organiser-row', icalUid: 'uid-1' })],
      [],
      [
        { id: 'mine-1', icalUid: 'uid-1' },
        { id: 'mine-2', icalUid: 'uid-1' },
      ],
    );

    const { ahead } = await selectMeetings(prisma, 'risa', range, 'user-1');

    // 'mine-1' is first in the (ORDER BY id asc) result, so it wins over
    // 'mine-2' even though both share the icalUid.
    expect(ahead[0].href).toBe('/calendar?event=mine-1');
    const lookup = prisma.calendarEvent.findMany.mock.calls[2][0];
    expect(lookup.orderBy).toEqual({ id: 'asc' });
  });
});
