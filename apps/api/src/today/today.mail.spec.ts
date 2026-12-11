import { getTodayMail } from './today.mail';

const now = new Date('2026-12-11T09:00:00Z');
const T = (h: number) => new Date(now.getTime() - h * 3600_000);

function card(id: string, o: any = {}, msg: any = {}) {
  return {
    messageId: id,
    gist: `gist ${id}`,
    importance: 'normal',
    asksOfMe: ['do it'],
    deadlines: [],
    message: {
      id, conversationId: `c-${id}`, subject: `s ${id}`, fromEmail: `${id}@x.rw`, fromName: null,
      isRead: false, isStarred: false, receivedAt: T(2), ...msg,
    },
    ...o,
  };
}

function makePrisma(cards: any[], extra: any = {}) {
  return {
    messageCard: { findMany: jest.fn().mockResolvedValue(cards) },
    snoozedMessage: { findMany: jest.fn().mockResolvedValue(extra.snoozed ?? []) },
    mutedConversation: { findMany: jest.fn().mockResolvedValue(extra.muted ?? []) },
    message: { findMany: jest.fn().mockResolvedValue(extra.sent ?? []) },
    contact: { findMany: jest.fn().mockResolvedValue(extra.contacts ?? []) },
  } as any;
}

describe('getTodayMail', () => {
  it('scopes the card query to the caller, the Inbox, failed:false and the 7-day window', async () => {
    const prisma = makePrisma([]);
    await getTodayMail(prisma, 'u1', now);
    const where = prisma.messageCard.findMany.mock.calls[0][0].where;
    expect(where.userId).toBe('u1');
    expect(where.failed).toBe(false);
    expect(where.message.userId).toBe('u1');
    expect(where.message.folder).toEqual({ path: '/Inbox' });
    expect(where.message.receivedAt.gte.toISOString()).toBe('2026-12-04T09:00:00.000Z');
  });

  it('returns nothing without further queries when there are no cards', async () => {
    const prisma = makePrisma([]);
    expect(await getTodayMail(prisma, 'u1', now)).toEqual({ items: [], total: 0 });
    expect(prisma.snoozedMessage.findMany).not.toHaveBeenCalled();
  });

  it('excludes snoozed messages', async () => {
    const prisma = makePrisma([card('a'), card('b')], { snoozed: [{ messageId: 'a' }] });
    expect((await getTodayMail(prisma, 'u1', now)).items.map((i) => i.messageId)).toEqual(['b']);
  });

  it('excludes muted conversations', async () => {
    const prisma = makePrisma([card('a'), card('b')], { muted: [{ conversationId: 'c-a' }] });
    expect((await getTodayMail(prisma, 'u1', now)).items.map((i) => i.messageId)).toEqual(['b']);
  });

  it('excludes mail already answered by a later Sent message in the conversation', async () => {
    const prisma = makePrisma([card('a'), card('b')], {
      sent: [{ conversationId: 'c-a', sentAt: T(1), receivedAt: T(1) }],
    });
    expect((await getTodayMail(prisma, 'u1', now)).items.map((i) => i.messageId)).toEqual(['b']);
  });

  it('keeps mail when the only Sent message in the conversation is OLDER', async () => {
    const prisma = makePrisma([card('a')], {
      sent: [{ conversationId: 'c-a', sentAt: T(5), receivedAt: T(5) }],
    });
    expect((await getTodayMail(prisma, 'u1', now)).items).toHaveLength(1);
  });

  it('keeps mail with a null conversationId (cannot be matched to a reply)', async () => {
    const prisma = makePrisma([card('a', {}, { conversationId: null })], {
      sent: [{ conversationId: null, sentAt: T(1), receivedAt: T(1) }],
    });
    expect((await getTodayMail(prisma, 'u1', now)).items).toHaveLength(1);
  });

  it('drops non-candidates (no ask, not high, no near deadline)', async () => {
    const prisma = makePrisma([card('a', { asksOfMe: [] }), card('b')]);
    expect((await getTodayMail(prisma, 'u1', now)).items.map((i) => i.messageId)).toEqual(['b']);
  });

  it('ranks by score then recency, caps at 10, and reports the true total', async () => {
    const cards = Array.from({ length: 13 }, (_, i) => card(`m${i}`, {}, { receivedAt: T(i + 1) }));
    cards.push(card('hi', { importance: 'high' }, { receivedAt: T(100) }));
    const r = await getTodayMail(makePrisma(cards), 'u1', now);
    expect(r.total).toBe(14);
    expect(r.items).toHaveLength(10);
    expect(r.items[0].messageId).toBe('hi');
    expect(r.items[1].messageId).toBe('m0');
  });

  it('boosts mail from known contacts, tolerating odd email shapes', async () => {
    const prisma = makePrisma([card('a'), card('b')], {
      contacts: [{ emails: [{ email: 'B@x.rw' }] }, { emails: null }, { emails: ['zzz@x.rw'] }],
    });
    const r = await getTodayMail(prisma, 'u1', now);
    expect(r.items[0].messageId).toBe('b');
  });
});
