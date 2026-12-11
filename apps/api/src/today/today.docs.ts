import type { PrismaService } from '../prisma/prisma.service';
import type { Counted, DocReason, TodayDoc } from './today.types';

export const TODAY_DOCS_CAP = 8;
const DAY = 86_400_000;
const PRIORITY: Record<DocReason, number> = { commented: 0, shared: 1, edited: 2, favorite: 3 };

/**
 * Docs worth a look: comments by others on my docs (3d), docs shared with me (3d),
 * my docs edited in the last 24h, then favorites as filler. One row per doc, the
 * highest-priority reason wins.
 */
export async function getTodayDocs(
  prisma: PrismaService,
  userId: string,
  email: string,
  now: Date,
): Promise<Counted<TodayDoc>> {
  const since3d = new Date(now.getTime() - 3 * DAY);
  const since1d = new Date(now.getTime() - DAY);

  const [comments, invites, edited, favorites] = await Promise.all([
    prisma.docComment.findMany({
      where: {
        createdAt: { gte: since3d },
        authorId: { not: userId },
        resolvedAt: null,
        document: { userId },
      },
      select: { createdAt: true, document: { select: { id: true, title: true, emoji: true } } },
      orderBy: { createdAt: 'desc' },
      take: 50,
    }),
    prisma.documentInvite.findMany({
      where: { invitedEmail: email.toLowerCase(), createdAt: { gte: since3d }, invitedBy: { not: userId } },
      select: { createdAt: true, document: { select: { id: true, title: true, emoji: true } } },
      orderBy: { createdAt: 'desc' },
      take: 50,
    }),
    prisma.document.findMany({
      where: { userId, updatedAt: { gte: since1d } },
      select: { id: true, title: true, emoji: true, updatedAt: true },
      orderBy: { updatedAt: 'desc' },
      take: 50,
    }),
    prisma.document.findMany({
      where: { userId, isFavorite: true },
      select: { id: true, title: true, emoji: true, updatedAt: true },
      orderBy: { updatedAt: 'desc' },
      take: 20,
    }),
  ]);

  const byId = new Map<string, TodayDoc>();
  const add = (id: string, title: string, emoji: string | null, reason: DocReason, at: Date) => {
    const cur = byId.get(id);
    if (!cur || PRIORITY[reason] < PRIORITY[cur.reason]) byId.set(id, { id, title, emoji: emoji ?? null, reason, at });
  };
  for (const c of comments as any[]) add(c.document.id, c.document.title, c.document.emoji, 'commented', c.createdAt);
  for (const i of invites as any[]) add(i.document.id, i.document.title, i.document.emoji, 'shared', i.createdAt);
  for (const d of edited as any[]) add(d.id, d.title, d.emoji, 'edited', d.updatedAt);
  for (const d of favorites as any[]) add(d.id, d.title, d.emoji, 'favorite', d.updatedAt);

  const all = [...byId.values()].sort(
    (a, b) => PRIORITY[a.reason] - PRIORITY[b.reason] || b.at.getTime() - a.at.getTime(),
  );
  return { items: all.slice(0, TODAY_DOCS_CAP), total: all.length };
}
