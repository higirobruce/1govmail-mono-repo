import { UnauthorizedException, BadRequestException } from '@nestjs/common';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { TodayService } from './today.service';
import { UpdateTodayPrefsDto } from './dto/update-today-prefs.dto';

function makePrisma(overrides: any = {}) {
  return {
    user: {
      findUnique: jest.fn().mockResolvedValue({ email: 'me@risa.gov.rw', timeZone: null }),
      update: jest.fn().mockResolvedValue({}),
    },
    messageCard: { findMany: jest.fn().mockResolvedValue([]) },
    snoozedMessage: { findMany: jest.fn().mockResolvedValue([]) },
    mutedConversation: { findMany: jest.fn().mockResolvedValue([]) },
    message: { findMany: jest.fn().mockResolvedValue([]) },
    contact: { findMany: jest.fn().mockResolvedValue([]) },
    task: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
    commitment: { findMany: jest.fn().mockResolvedValue([]) },
    docComment: { findMany: jest.fn().mockResolvedValue([]) },
    documentInvite: { findMany: jest.fn().mockResolvedValue([]) },
    document: { findMany: jest.fn().mockResolvedValue([]) },
    meetingMinutes: { findMany: jest.fn().mockResolvedValue([]) },
    ...overrides,
  } as any;
}
const makeCalendar = (impl?: any) => ({ getEvents: impl ?? jest.fn().mockResolvedValue([]) }) as any;

describe('TodayService.getToday', () => {
  it('composes every section for the caller', async () => {
    const prisma = makePrisma();
    const calendar = makeCalendar();
    const r = await new TodayService(prisma, calendar).getToday('u1', { tz: 'Africa/Kigali', date: '2026-12-11' });
    expect(r.date).toBe('2026-12-11');
    expect(r.tz).toBe('Africa/Kigali');
    expect(r.unavailable).toEqual([]);
    expect(r.events.available).toBe(true);
    expect(calendar.getEvents).toHaveBeenCalledWith('u1', expect.any(Date), expect.any(Date));
  });

  it('a failing section degrades alone; the rest of the page is still returned', async () => {
    const prisma = makePrisma({ commitment: { findMany: jest.fn().mockRejectedValue(new Error('boom')) } });
    const r = await new TodayService(prisma, makeCalendar()).getToday('u1', { tz: 'UTC' });
    expect(r.unavailable).toEqual(['commitments']);
    expect(r.commitments.owe).toEqual({ items: [], total: 0 });
    expect(r.tasks.today).toBeDefined();
  });

  it('a calendar failure is reported as unavailable (never a silently free day)', async () => {
    const r = await new TodayService(makePrisma(), makeCalendar(jest.fn().mockRejectedValue(new Error('EWS')))).getToday('u1', {});
    expect(r.events).toEqual({ items: [], available: false });
    expect(r.unavailable).toContain('events');
  });

  it('every query is scoped to the caller', async () => {
    const prisma = makePrisma();
    await new TodayService(prisma, makeCalendar()).getToday('u-42', { tz: 'UTC' });
    expect(prisma.user.findUnique.mock.calls[0][0].where).toEqual({ id: 'u-42' });
    expect(prisma.task.findMany.mock.calls.every(([a]: any) => a.where.userId === 'u-42')).toBe(true);
    expect(prisma.commitment.findMany.mock.calls[0][0].where.userId).toBe('u-42');
    expect(prisma.messageCard.findMany.mock.calls[0][0].where.userId).toBe('u-42');
  });

  it('persists a valid, changed zone and ignores an invalid one without throwing', async () => {
    const prisma = makePrisma();
    const svc = new TodayService(prisma, makeCalendar());
    await svc.getToday('u1', { tz: 'Africa/Kigali' });
    expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { timeZone: 'Africa/Kigali' } });
    prisma.user.update.mockClear();
    const r = await svc.getToday('u1', { tz: 'Not/AZone' });
    expect(r.tz).toBe('UTC');
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('falls back to the stored zone when none is sent', async () => {
    const prisma = makePrisma();
    prisma.user.findUnique.mockResolvedValue({ email: 'me@x.rw', timeZone: 'Europe/Paris' });
    const r = await new TodayService(prisma, makeCalendar()).getToday('u1', {});
    expect(r.tz).toBe('Europe/Paris');
  });

  it('rejects a malformed date and an unknown user', async () => {
    await expect(new TodayService(makePrisma(), makeCalendar()).getToday('u1', { date: 'nope' })).rejects.toThrow(BadRequestException);
    const prisma = makePrisma();
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(new TodayService(prisma, makeCalendar()).getToday('u1', {})).rejects.toThrow(UnauthorizedException);
  });
});

describe('TodayService.updatePrefs', () => {
  const run = (dto: any) => {
    const prisma = makePrisma();
    return new TodayService(prisma, makeCalendar()).updatePrefs('u1', dto).then(() => prisma.user.update.mock.calls[0][0]);
  };

  it('introSeen:true stamps todayIntroSeenAt', async () => {
    const call = await run({ introSeen: true });
    expect(call.where).toEqual({ id: 'u1' });
    expect(call.data.todayIntroSeenAt).toBeInstanceOf(Date);
  });
  it('introSeen:false never un-sets it', async () => {
    expect((await run({ introSeen: false })).data).toEqual({});
  });
  it('maps mode, lastShownDate and a valid tz; drops an invalid tz', async () => {
    expect((await run({ mode: 'modal', lastShownDate: '2026-12-11', tz: 'Africa/Kigali' })).data).toEqual({
      todayMode: 'modal', todayLastShownDate: '2026-12-11', timeZone: 'Africa/Kigali',
    });
    expect((await run({ tz: 'Not/AZone' })).data).toEqual({});
  });
});

describe('UpdateTodayPrefsDto', () => {
  const check = (o: object) => validate(plainToInstance(UpdateTodayPrefsDto, o));
  it('accepts valid input', async () => {
    expect(await check({ mode: 'tab', introSeen: true, lastShownDate: '2026-12-11', tz: 'UTC' })).toHaveLength(0);
  });
  it.each([{ mode: 'sidebar' }, { lastShownDate: '12/11/2026' }, { introSeen: 'yes' }, { tz: 'x'.repeat(65) }])(
    'rejects %j',
    async (o) => expect((await check(o)).length).toBeGreaterThan(0),
  );
});
