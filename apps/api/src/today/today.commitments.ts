import type { PrismaService } from '../prisma/prisma.service';
import { TODAY_LIST_CAP } from './today.tasks';
import type { Counted, TodayCommitment } from './today.types';

export async function getTodayCommitments(prisma: PrismaService, userId: string) {
  const rows: any[] = await prisma.commitment.findMany({
    where: { userId, status: 'open' },
    orderBy: { lastActivityAt: 'desc' },
    take: 200,
    select: { id: true, type: true, text: true, dueHint: true, messageId: true, suggestResolve: true },
  });

  const to = (list: any[]): Counted<TodayCommitment> => ({
    items: list.slice(0, TODAY_LIST_CAP) as TodayCommitment[],
    total: list.length,
  });
  // A hinted row lives ONLY under resolveHints so it is never shown twice.
  const hints = rows.filter((r) => r.suggestResolve);
  const rest = rows.filter((r) => !r.suggestResolve);
  return {
    owe: to(rest.filter((r) => r.type === 'promised')),
    waiting: to(rest.filter((r) => r.type === 'waiting')),
    resolveHints: to(hints),
  };
}
