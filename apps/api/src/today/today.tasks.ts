import type { PrismaService } from '../prisma/prisma.service';
import type { Counted, TodayTask } from './today.types';

export const TODAY_LIST_CAP = 10;
const OPEN = ['TODO', 'IN_PROGRESS'] as const;
const select = { id: true, title: true, priority: true, status: true, dueDate: true, reminderAt: true } as const;

const cap = (rows: any[], total: number): Counted<TodayTask> => ({ items: rows as TodayTask[], total });

export async function getTodayTasks(
  prisma: PrismaService,
  userId: string,
  bounds: { start: Date; end: Date },
) {
  const base = { userId, status: { in: [...OPEN] } } as any;
  const overdueW = { ...base, dueDate: { lt: bounds.start } };
  const todayW = { ...base, dueDate: { gte: bounds.start, lt: bounds.end } };
  const remW = { ...base, reminderAt: { gte: bounds.start, lt: bounds.end } };

  const [o, oc, t, tc, r] = await Promise.all([
    prisma.task.findMany({ where: overdueW, select, orderBy: { dueDate: 'asc' }, take: TODAY_LIST_CAP }),
    prisma.task.count({ where: overdueW }),
    prisma.task.findMany({ where: todayW, select, orderBy: [{ priority: 'desc' }, { dueDate: 'asc' }], take: TODAY_LIST_CAP }),
    prisma.task.count({ where: todayW }),
    // Reminders already listed under today/overdue would be duplicates; filter after the fetch.
    prisma.task.findMany({ where: remW, select, orderBy: { reminderAt: 'asc' }, take: TODAY_LIST_CAP * 2 }),
  ]);

  const listed = new Set([...o, ...t].map((x: any) => x.id));
  const reminders = (r as any[]).filter((x) => !listed.has(x.id));
  return {
    overdue: cap(o, oc),
    today: cap(t, tc),
    reminders: cap(reminders.slice(0, TODAY_LIST_CAP), reminders.length),
  };
}
