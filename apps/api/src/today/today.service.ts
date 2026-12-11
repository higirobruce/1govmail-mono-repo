import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CalendarService } from '../calendar/calendar.service';
import { dayBounds, resolveTz } from './today.dates';
import { getTodayEvents } from './today.events';
import { getTodayMail } from './today.mail';
import { getTodayTasks } from './today.tasks';
import { getTodayCommitments } from './today.commitments';
import { getTodayDocs } from './today.docs';
import type { TodayPayload } from './today.types';
import type { UpdateTodayPrefsDto } from './dto/update-today-prefs.dto';

const empty = { items: [], total: 0 };

@Injectable()
export class TodayService {
  private readonly log = new Logger(TodayService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly calendar: CalendarService,
  ) {}

  async getToday(userId: string, opts: { tz?: string; date?: string } = {}): Promise<TodayPayload> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, timeZone: true },
    });
    if (!user) throw new UnauthorizedException();

    const tz = resolveTz(opts.tz, user.timeZone);
    const now = new Date();
    const bounds = dayBounds(tz, opts.date, now); // throws 400 on a malformed date

    if (tz !== user.timeZone && tz === opts.tz) {
      // Best effort: remembering the zone must never fail the page.
      this.prisma.user.update({ where: { id: userId }, data: { timeZone: tz } }).catch(() => undefined);
    }

    const [events, mail, tasks, commitments, docs] = await Promise.allSettled([
      getTodayEvents(this.calendar, this.prisma, userId, bounds),
      getTodayMail(this.prisma, userId, now),
      getTodayTasks(this.prisma, userId, bounds),
      getTodayCommitments(this.prisma, userId),
      getTodayDocs(this.prisma, userId, user.email, now),
    ]);

    const unavailable: string[] = [];
    const take = <T>(name: string, r: PromiseSettledResult<T>, fallback: T): T => {
      if (r.status === 'fulfilled') return r.value;
      this.log.warn(`today section "${name}" failed: ${(r.reason as Error)?.message}`);
      unavailable.push(name);
      return fallback;
    };

    const payload: TodayPayload = {
      date: bounds.dateStr,
      tz,
      generatedAt: now.toISOString(),
      events: take('events', events, { items: [], available: false }),
      mail: take('mail', mail, empty),
      tasks: take('tasks', tasks, { overdue: empty, today: empty, reminders: empty }),
      commitments: take('commitments', commitments, { owe: empty, waiting: empty, resolveHints: empty }),
      docs: take('docs', docs, empty),
      unavailable,
    };
    // getTodayEvents reports its own failure as available:false rather than throwing.
    if (!payload.events.available && !unavailable.includes('events')) unavailable.push('events');
    return payload;
  }

  async updatePrefs(userId: string, dto: UpdateTodayPrefsDto) {
    const data: Record<string, unknown> = {};
    if (dto.mode) data.todayMode = dto.mode;
    if (dto.introSeen === true) data.todayIntroSeenAt = new Date();
    if (dto.lastShownDate) data.todayLastShownDate = dto.lastShownDate;
    // Only a valid IANA zone is stored; an invalid one is ignored rather than rejected.
    if (dto.tz && resolveTz(dto.tz, null) === dto.tz) data.timeZone = dto.tz;

    const user = await this.prisma.user.update({
      where: { id: userId },
      data,
      select: { todayMode: true, todayIntroSeenAt: true, todayLastShownDate: true, timeZone: true },
    });
    return user;
  }
}
