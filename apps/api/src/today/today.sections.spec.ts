import { getTodayTasks } from './today.tasks';
import { getTodayCommitments } from './today.commitments';
import { getTodayDocs } from './today.docs';

const bounds = { start: new Date('2026-12-10T22:00:00Z'), end: new Date('2026-12-11T22:00:00Z') };
const now = new Date('2026-12-11T09:00:00Z');

describe('getTodayTasks', () => {
  function makePrisma(rows: { overdue?: any[]; today?: any[]; reminders?: any[] } = {}) {
    return {
      task: {
        findMany: jest.fn(async ({ where }: any) => {
          if (where.reminderAt) return rows.reminders ?? [];
          if (!where.dueDate.gte) return rows.overdue ?? [];
          return rows.today ?? [];
        }),
        count: jest.fn(async ({ where }: any) => (where.dueDate.gte ? 3 : 25)),
      },
    } as any;
  }

  it('queries only the caller\'s open tasks, with exclusive day boundaries', async () => {
    const prisma = makePrisma();
    await getTodayTasks(prisma, 'u1', bounds);
    for (const [arg] of prisma.task.findMany.mock.calls) {
      expect(arg.where.userId).toBe('u1');
      expect(arg.where.status).toEqual({ in: ['TODO', 'IN_PROGRESS'] });
    }
    const wheres = prisma.task.findMany.mock.calls.map(([a]: any) => a.where);
    expect(wheres.find((w: any) => w.dueDate && !w.dueDate.gte).dueDate).toEqual({ lt: bounds.start });
    expect(wheres.find((w: any) => w.dueDate?.gte).dueDate).toEqual({ gte: bounds.start, lt: bounds.end });
  });

  it('reports true counts beyond the cap', async () => {
    const r = await getTodayTasks(makePrisma({ overdue: [{ id: 'a' }] }), 'u1', bounds);
    expect(r.overdue.total).toBe(25);
    expect(r.today.total).toBe(3);
  });

  it('does not repeat a task under reminders when it is already overdue or due today', async () => {
    const r = await getTodayTasks(
      makePrisma({ overdue: [{ id: 'a' }], today: [{ id: 'b' }], reminders: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }),
      'u1',
      bounds,
    );
    expect(r.reminders.items.map((t: any) => t.id)).toEqual(['c']);
  });
});

describe('getTodayCommitments', () => {
  const row = (id: string, type: string, suggestResolve = false) => ({
    id, type, text: id, dueHint: null, messageId: 'm', suggestResolve,
  });
  const prisma = (rows: any[]) => ({ commitment: { findMany: jest.fn().mockResolvedValue(rows) } }) as any;

  it('only asks for the caller\'s open commitments', async () => {
    const p = prisma([]);
    await getTodayCommitments(p, 'u1');
    expect(p.commitment.findMany.mock.calls[0][0].where).toEqual({ userId: 'u1', status: 'open' });
  });

  it('splits owe / waiting and shows a hinted row only under resolveHints', async () => {
    const r = await getTodayCommitments(
      prisma([row('p1', 'promised'), row('p2', 'promised', true), row('w1', 'waiting')]),
      'u1',
    );
    expect(r.owe.items.map((i) => i.id)).toEqual(['p1']);
    expect(r.waiting.items.map((i) => i.id)).toEqual(['w1']);
    expect(r.resolveHints.items.map((i) => i.id)).toEqual(['p2']);
  });
});

describe('getTodayDocs', () => {
  const doc = (id: string) => ({ id, title: `t-${id}`, emoji: null });
  function makePrisma(o: any = {}) {
    return {
      docComment: { findMany: jest.fn().mockResolvedValue(o.comments ?? []) },
      documentInvite: { findMany: jest.fn().mockResolvedValue(o.invites ?? []) },
      document: {
        findMany: jest.fn(async ({ where }: any) => (where.isFavorite ? o.favorites ?? [] : o.edited ?? [])),
      },
    } as any;
  }

  it('scopes every query to the caller', async () => {
    const p = makePrisma();
    await getTodayDocs(p, 'u1', 'Me@Risa.gov.rw', now);
    expect(p.docComment.findMany.mock.calls[0][0].where.document).toEqual({ userId: 'u1' });
    expect(p.docComment.findMany.mock.calls[0][0].where.authorId).toEqual({ not: 'u1' });
    expect(p.documentInvite.findMany.mock.calls[0][0].where.invitedEmail).toBe('me@risa.gov.rw');
    for (const [a] of p.document.findMany.mock.calls) expect(a.where.userId).toBe('u1');
  });

  it('dedupes by doc with priority commented > shared > edited > favorite', async () => {
    const t = new Date('2026-12-11T08:00:00Z');
    const p = makePrisma({
      comments: [{ createdAt: t, document: doc('d1') }],
      invites: [{ createdAt: t, document: doc('d1') }, { createdAt: t, document: doc('d2') }],
      edited: [{ ...doc('d2'), updatedAt: t }, { ...doc('d3'), updatedAt: t }],
      favorites: [{ ...doc('d3'), updatedAt: t }, { ...doc('d4'), updatedAt: t }],
    });
    const r = await getTodayDocs(p, 'u1', 'me@x.rw', now);
    expect(r.items.map((d) => [d.id, d.reason])).toEqual([
      ['d1', 'commented'], ['d2', 'shared'], ['d3', 'edited'], ['d4', 'favorite'],
    ]);
  });

  it('caps at 8 and reports the true total', async () => {
    const t = new Date('2026-12-11T08:00:00Z');
    const edited = Array.from({ length: 12 }, (_, i) => ({ ...doc(`e${i}`), updatedAt: t }));
    const r = await getTodayDocs(makePrisma({ edited }), 'u1', 'me@x.rw', now);
    expect(r.items).toHaveLength(8);
    expect(r.total).toBe(12);
  });
});
