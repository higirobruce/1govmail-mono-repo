import { Logger } from '@nestjs/common';
import type { CalendarService } from '../calendar/calendar.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { TodayEvent } from './today.types';

const log = new Logger('TodayEvents');

/**
 * Events for one local day via the provider read-through (CalendarService.getEvents
 * also refreshes the cache — the table alone would be empty for a user who never
 * opened the calendar). A provider failure degrades to `available: false` so the UI
 * can say "Calendar not available" instead of showing a falsely free day.
 */
export async function getTodayEvents(
  calendar: Pick<CalendarService, 'getEvents'>,
  prisma: Pick<PrismaService, 'meetingMinutes'>,
  userId: string,
  bounds: { start: Date; end: Date },
): Promise<{ items: TodayEvent[]; available: boolean }> {
  let rows: any[];
  try {
    rows = await calendar.getEvents(userId, bounds.start, bounds.end);
  } catch (err) {
    log.warn(`calendar unavailable: ${(err as Error)?.message}`);
    return { items: [], available: false };
  }

  // Overlap, not containment: an event that began yesterday and ends today counts.
  const inDay = rows.filter(
    (r) => new Date(r.startAt) < bounds.end && new Date(r.endAt) > bounds.start,
  );

  const uids = [...new Set(inDay.map((r) => r.icalUid).filter(Boolean))] as string[];
  const minutes = new Map<string, string>();
  if (uids.length > 0) {
    const links = await prisma.meetingMinutes.findMany({
      where: { icalUid: { in: uids } },
      select: { icalUid: true, occurrenceStartAt: true, documentId: true },
    });
    for (const l of links) minutes.set(`${l.icalUid}|${l.occurrenceStartAt.getTime()}`, l.documentId);
  }

  const items: TodayEvent[] = inDay.map((r) => ({
    id: r.id,
    title: r.title,
    startAt: new Date(r.startAt),
    endAt: new Date(r.endAt),
    allDay: !!r.allDay,
    location: r.location ?? null,
    minutesDocId: r.icalUid ? (minutes.get(`${r.icalUid}|${new Date(r.startAt).getTime()}`) ?? null) : null,
  }));

  items.sort((a, b) => {
    if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
    return a.startAt.getTime() - b.startAt.getTime();
  });
  return { items, available: true };
}
