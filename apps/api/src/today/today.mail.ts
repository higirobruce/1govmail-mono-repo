import type { PrismaService } from '../prisma/prisma.service';
import { asStringArray, scoreCard } from './today.score';
import type { Counted, TodayMail } from './today.types';

export const TODAY_MAIL_CAP = 10;
const LOOKBACK_MS = 7 * 86_400_000;
const MAX_CANDIDATE_ROWS = 300;

function contactEmails(rows: Array<{ emails: unknown }>): Set<string> {
  const out = new Set<string>();
  for (const r of rows) {
    if (!Array.isArray(r.emails)) continue;
    for (const e of r.emails as unknown[]) {
      const v = typeof e === 'string' ? e : (e as any)?.email ?? (e as any)?.value;
      if (typeof v === 'string') out.add(v.toLowerCase());
    }
  }
  return out;
}

/**
 * Important mail from EXISTING cards only (no extraction is triggered). Hidden: snoozed,
 * muted, and anything already answered — a later /Sent message in the same conversation.
 * A message with no conversationId can't be matched to a reply, so it stays visible.
 */
export async function getTodayMail(
  prisma: PrismaService,
  userId: string,
  now: Date,
): Promise<Counted<TodayMail>> {
  const cards: any[] = await prisma.messageCard.findMany({
    where: {
      userId,
      failed: false,
      message: {
        userId,
        receivedAt: { gte: new Date(now.getTime() - LOOKBACK_MS) },
        folder: { path: '/Inbox' },
      },
    },
    include: { message: true },
    orderBy: { message: { receivedAt: 'desc' } },
    take: MAX_CANDIDATE_ROWS,
  });
  if (cards.length === 0) return { items: [], total: 0 };

  const messageIds = cards.map((c) => c.messageId as string);
  const convIds = [...new Set(cards.map((c) => c.message.conversationId).filter(Boolean))] as string[];

  const [snoozed, muted, sent, contacts] = await Promise.all([
    prisma.snoozedMessage.findMany({ where: { userId, messageId: { in: messageIds } }, select: { messageId: true } }),
    convIds.length
      ? prisma.mutedConversation.findMany({ where: { userId, conversationId: { in: convIds } }, select: { conversationId: true } })
      : Promise.resolve([] as Array<{ conversationId: string }>),
    convIds.length
      ? prisma.message.findMany({
          where: { userId, folder: { path: '/Sent' }, conversationId: { in: convIds } },
          select: { conversationId: true, sentAt: true, receivedAt: true },
        })
      : Promise.resolve([] as Array<{ conversationId: string | null; sentAt: Date | null; receivedAt: Date }>),
    prisma.contact.findMany({ where: { userId }, select: { emails: true } }),
  ]);

  const snoozedIds = new Set(snoozed.map((s) => s.messageId));
  const mutedConvs = new Set(muted.map((m) => m.conversationId));
  const lastSentByConv = new Map<string, number>();
  for (const s of sent) {
    if (!s.conversationId) continue;
    const t = (s.sentAt ?? s.receivedAt).getTime();
    if (t > (lastSentByConv.get(s.conversationId) ?? 0)) lastSentByConv.set(s.conversationId, t);
  }
  const knownSenders = contactEmails(contacts as any);

  const scored: TodayMail[] = [];
  for (const c of cards) {
    const m = c.message;
    if (snoozedIds.has(c.messageId)) continue;
    if (m.conversationId && mutedConvs.has(m.conversationId)) continue;
    if (m.conversationId) {
      const replied = lastSentByConv.get(m.conversationId);
      if (replied !== undefined && replied > new Date(m.receivedAt).getTime()) continue;
    }
    const s = scoreCard(c, m, { now, knownSenders });
    if (!s.candidate) continue;
    scored.push({
      messageId: c.messageId,
      conversationId: m.conversationId ?? null,
      from: m.fromName ? `${m.fromName} <${m.fromEmail}>` : m.fromEmail,
      subject: m.subject ?? null,
      gist: c.gist,
      asksOfMe: asStringArray(c.asksOfMe),
      deadlines: asStringArray(c.deadlines),
      importance: c.importance,
      unread: !m.isRead,
      receivedAt: new Date(m.receivedAt),
      reasons: s.reasons,
      score: s.score,
    });
  }

  scored.sort((a, b) => b.score - a.score || b.receivedAt.getTime() - a.receivedAt.getTime());
  return { items: scored.slice(0, TODAY_MAIL_CAP), total: scored.length };
}
