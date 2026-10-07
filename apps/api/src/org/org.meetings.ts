import { MEETING_MIN_ATTENDEES, type OrgItem } from './org.types';

interface Range {
  aheadFrom: Date; aheadTo: Date; pastFrom: Date; pastTo: Date;
}

const EVENT_SELECT = {
  id: true, title: true, startAt: true, icalUid: true, attendees: true,
} as const;

/** The provider fills `attendees` on the organiser's row; other shapes have
 *  been seen in the wild, so anything that is not an array counts as zero. */
function attendeeCount(attendees: unknown): number {
  return Array.isArray(attendees) ? attendees.length : 0;
}

/**
 * Identity for de-duplication. `icalUid` is the real key, but it is absent on
 * most rows synced before it was introduced, so fall back to the pair that
 * actually identifies a meeting to a reader.
 */
function dedupeKey(row: { icalUid: string | null; title: string; startAt: Date }): string {
  return row.icalUid ?? `${row.title.trim().toLowerCase()}|${row.startAt.toISOString()}`;
}

function toItems(rows: Array<{
  id: string; title: string; startAt: Date; icalUid: string | null; attendees: unknown;
}>): OrgItem[] {
  const seen = new Set<string>();
  const out: OrgItem[] = [];
  for (const r of rows) {
    const count = attendeeCount(r.attendees);
    if (count < MEETING_MIN_ATTENDEES) continue;
    const key = dedupeKey(r);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      kind: 'meeting',
      id: r.id,
      title: r.title,
      at: r.startAt.toISOString(),
      participantCount: count,
    });
  }
  return out;
}

/**
 * A meeting's row id belongs to whichever mailbox synced it, so linking the
 * organiser's id 404s for everyone else. Resolve each meeting to the reading
 * user's OWN copy by `icalUid`; where they hold none, the row stays plain text
 * rather than becoming a dead link.
 */
async function attachOwnHrefs(
  prisma: any,
  userId: string,
  items: OrgItem[],
  uidByItemId: Map<string, string>,
): Promise<void> {
  const uids = [...new Set([...uidByItemId.values()])];
  if (uids.length === 0) return;

  const mine = await prisma.calendarEvent.findMany({
    where: { userId, icalUid: { in: uids } },
    select: { id: true, icalUid: true },
    // Deterministic winner when a duplicate-sync artifact leaves this user
    // with two of their own rows sharing one icalUid: first by id, stably,
    // never "whatever order Postgres happened to return."
    orderBy: { id: 'asc' },
  });
  const ownIdByUid = new Map<string, string>();
  for (const r of mine as Array<{ id: string; icalUid: string }>) {
    if (!ownIdByUid.has(r.icalUid)) ownIdByUid.set(r.icalUid, r.id);
  }

  for (const item of items) {
    const uid = uidByItemId.get(item.id);
    const ownId = uid ? ownIdByUid.get(uid) : undefined;
    if (ownId) item.href = `/calendar?event=${ownId}`;
  }
}

/**
 * Meetings the institution is collectively having. Selection counts the
 * INVITATION, not how many mailboxes have synced a copy: only a fraction of
 * mailboxes carry an icalUid at all, so counting rows would measure sync
 * coverage rather than what the institution is doing.
 */
export async function selectMeetings(
  prisma: any,
  institutionId: string,
  range: Range,
  userId: string,
): Promise<{ ahead: OrgItem[]; concluded: OrgItem[] }> {
  const [aheadRows, pastRows] = await Promise.all([
    prisma.calendarEvent.findMany({
      where: { user: { institutionId }, startAt: { gte: range.aheadFrom, lte: range.aheadTo } },
      select: EVENT_SELECT,
      orderBy: { startAt: 'asc' },
    }),
    prisma.calendarEvent.findMany({
      where: { user: { institutionId }, startAt: { gte: range.pastFrom, lt: range.pastTo } },
      select: EVENT_SELECT,
      orderBy: { startAt: 'desc' },
    }),
  ]);

  const ahead = toItems(aheadRows);
  const concluded = toItems(pastRows);
  const items = [...ahead, ...concluded];

  // Keyed by row id -> icalUid, but only for ids that actually made it into an
  // item: rows dropped by the attendee threshold or shadowed as a duplicate
  // get no entry, so they never trigger the href lookup below.
  const uidByRowId = new Map<string, string>();
  for (const r of [...aheadRows, ...pastRows]) {
    if (r.icalUid) uidByRowId.set(r.id, r.icalUid);
  }
  const uidByItemId = new Map<string, string>();
  for (const item of items) {
    const uid = uidByRowId.get(item.id);
    if (uid) uidByItemId.set(item.id, uid);
  }
  await attachOwnHrefs(prisma, userId, items, uidByItemId);

  return { ahead, concluded };
}
