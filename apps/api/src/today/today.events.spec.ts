import { getTodayEvents } from './today.events';

const bounds = { start: new Date('2026-12-10T22:00:00Z'), end: new Date('2026-12-11T22:00:00Z') };
const ev = (o: any) => ({ id: 'e', title: 't', allDay: false, location: null, icalUid: null, ...o });

function setup(rows: any[], links: any[] = []) {
  const calendar = { getEvents: jest.fn().mockResolvedValue(rows) };
  const prisma = { meetingMinutes: { findMany: jest.fn().mockResolvedValue(links) } };
  return { calendar, prisma };
}

describe('getTodayEvents', () => {
  it('includes an event that started before the day and ends inside it', async () => {
    const { calendar, prisma } = setup([
      ev({ id: 'a', startAt: new Date('2026-12-10T20:00:00Z'), endAt: new Date('2026-12-10T23:00:00Z') }),
    ]);
    const r = await getTodayEvents(calendar as any, prisma as any, 'u1', bounds);
    expect(r.items.map((i) => i.id)).toEqual(['a']);
  });

  it('excludes events entirely outside the day', async () => {
    const { calendar, prisma } = setup([
      ev({ id: 'x', startAt: new Date('2026-12-10T10:00:00Z'), endAt: new Date('2026-12-10T11:00:00Z') }),
      ev({ id: 'y', startAt: new Date('2026-12-11T22:00:00Z'), endAt: new Date('2026-12-11T23:00:00Z') }),
    ]);
    expect((await getTodayEvents(calendar as any, prisma as any, 'u1', bounds)).items).toEqual([]);
  });

  it('puts all-day events first, then sorts by start', async () => {
    const { calendar, prisma } = setup([
      ev({ id: 'late', startAt: new Date('2026-12-11T13:00:00Z'), endAt: new Date('2026-12-11T14:00:00Z') }),
      ev({ id: 'early', startAt: new Date('2026-12-11T07:00:00Z'), endAt: new Date('2026-12-11T08:00:00Z') }),
      ev({ id: 'allday', allDay: true, startAt: new Date('2026-12-10T22:00:00Z'), endAt: new Date('2026-12-11T22:00:00Z') }),
    ]);
    const r = await getTodayEvents(calendar as any, prisma as any, 'u1', bounds);
    expect(r.items.map((i) => i.id)).toEqual(['allday', 'early', 'late']);
  });

  it('a provider failure returns unavailable and does not throw', async () => {
    const calendar = { getEvents: jest.fn().mockRejectedValue(new Error('EWS down')) };
    const prisma = { meetingMinutes: { findMany: jest.fn() } };
    const r = await getTodayEvents(calendar as any, prisma as any, 'u1', bounds);
    expect(r).toEqual({ items: [], available: false });
    expect(prisma.meetingMinutes.findMany).not.toHaveBeenCalled();
  });

  it('links the minutes document for the matching occurrence only', async () => {
    const start = new Date('2026-12-11T07:00:00Z');
    const { calendar, prisma } = setup(
      [ev({ id: 'm', icalUid: 'uid1', startAt: start, endAt: new Date('2026-12-11T08:00:00Z') })],
      [
        { icalUid: 'uid1', occurrenceStartAt: start, documentId: 'doc-today' },
        { icalUid: 'uid1', occurrenceStartAt: new Date('2026-12-04T07:00:00Z'), documentId: 'doc-last-week' },
      ],
    );
    const r = await getTodayEvents(calendar as any, prisma as any, 'u1', bounds);
    expect(r.items[0].minutesDocId).toBe('doc-today');
  });
});
