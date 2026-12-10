import { useEffect } from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';

const hoisted = vi.hoisted(() => ({
  auth: { user: { id: 'u1' } as { id: string } | null },
}));

vi.mock('@/stores/auth.store', () => ({
  useAuthStore: (selector?: (s: typeof hoisted.auth) => unknown) =>
    selector ? selector(hoisted.auth) : hoisted.auth,
}));

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ApiError: actual.ApiError,
    api: {
      mail: {
        send: vi.fn(),
        sendWithFiles: vi.fn(),
        discardDraft: vi.fn(),
        moveMessage: vi.fn(),
        delete: vi.fn(),
        markRead: vi.fn(),
        bulkDelete: vi.fn(),
        bulkMove: vi.fn(),
        bulkMarkRead: vi.fn(),
      },
    },
  };
});

import { api } from '@/lib/api';
import { OfflineDB, type OutboxOp } from './db';
import { MAIL_SEND_KIND, type MailSendPayload } from './mailSend';
import { INTERRUPTED_UNKNOWN_OUTCOME, SendInFlightError } from './outbox';
import { OfflineProvider, pruneDeadOpIds, useOffline } from './provider';

const mail = api.mail as unknown as Record<string, ReturnType<typeof vi.fn>>;

/** Captured before fake timers are installed: fake-indexeddb settles on the
 *  real event loop, so flush() must yield to a real macrotask. */
const realSetTimeout = globalThis.setTimeout;

let ctx!: ReturnType<typeof useOffline>;

function Probe() {
  const value = useOffline();
  // Assigned in an effect, not during render: the context is read after the
  // commit that produced it, which is exactly what the assertions want.
  useEffect(() => {
    ctx = value;
  }, [value]);
  return null;
}

async function flush(rounds = 10): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise((resolve) => realSetTimeout(resolve, 0));
    });
  }
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await flush();
}

function mount(): Promise<void> {
  render(
    <OfflineProvider>
      <Probe />
    </OfflineProvider>,
  );
  return flush();
}

/** Reads the provider's own IndexedDB directly, to assert the stored rows. */
async function outboxRows(): Promise<OutboxOp[]> {
  const db = new OfflineDB(`offline-mail-${userId}`);
  await db.open();
  const rows = await db.outbox.toArray();
  db.close();
  return rows;
}

function sendPayload(over: Partial<MailSendPayload> = {}): MailSendPayload {
  return {
    message: { to: ['pm@gov.rw'], subject: 'Budget', body: '<p>hi</p>' },
    attachments: [],
    savedDraftId: null,
    compose: { mode: 'new' },
    ...over,
  };
}

let userId = 'u1';
let seq = 0;

beforeEach(() => {
  // The provider names its DB after the user, so a fresh id per test is a
  // fresh IndexedDB and no state leaks between cases.
  seq += 1;
  userId = `u1-${seq}`;
  hoisted.auth.user = { id: userId };
  // Never let an assertion read the previous test's context.
  ctx = undefined as never;

  for (const fn of Object.values(mail)) fn.mockReset().mockResolvedValue({});

  // Date and setTimeout only: faking setImmediate would hang fake-indexeddb.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

afterEach(async () => {
  cleanup();
  await flush(2);
  vi.useRealTimers();
});

describe('OfflineProvider send queue', () => {
  it('an enqueued send is absent from status.pending and from sends until notBefore', async () => {
    await mount();

    const payload = sendPayload();
    await act(async () => {
      await ctx.enqueue({
        kind: MAIL_SEND_KIND,
        payload,
        maxAttempts: 1,
        retainOnFailure: true,
        notBefore: Date.now() + 5_000,
      });
    });
    await flush();

    expect(ctx.status.pending).toBe(0);
    expect(ctx.sends).toHaveLength(0);
    expect(mail.send).not.toHaveBeenCalled();
    // It really is queued — just not due, so the undo window is still open.
    expect(await outboxRows()).toMatchObject([{ kind: MAIL_SEND_KIND, status: 'pending' }]);
  });

  it('suppresses the draft from the moment Send is pressed, before the send is visible', async () => {
    await mount();

    await act(async () => {
      await ctx.enqueue({
        kind: MAIL_SEND_KIND,
        payload: sendPayload({ savedDraftId: 'draft-3' }),
        maxAttempts: 1,
        retainOnFailure: true,
        notBefore: Date.now() + 5_000,
      });
    });
    await flush();

    // The send is deliberately invisible during the undo window, but the
    // draft must already be suppressed or /Drafts offers a second copy.
    expect(ctx.sends).toHaveLength(0);
    expect(ctx.status.pending).toBe(0);
    expect([...ctx.queuedDraftIds]).toEqual(['draft-3']);

    await advance(6_000);

    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(ctx.queuedDraftIds.size).toBe(0);
  });

  it('a failed send is retained and reported in sends and status.failed', async () => {
    mail.send.mockRejectedValue(new Error('boom'));
    await mount();

    const payload = sendPayload({ savedDraftId: 'draft-1' });
    const onFailed = vi.fn();
    let id = '';
    await act(async () => {
      id = await ctx.enqueue({
        kind: MAIL_SEND_KIND,
        payload,
        maxAttempts: 1,
        retainOnFailure: true,
        notBefore: Date.now() + 5_000,
        onFailed,
      });
    });
    await flush();
    await advance(6_000);

    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(mail.send).toHaveBeenCalledWith(payload.message, { noAuthRedirect: true });
    expect(mail.discardDraft).not.toHaveBeenCalled();

    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(onFailed.mock.calls[0][0]).toBe('boom');
    expect(onFailed.mock.calls[0][1]).toMatchObject({ id, kind: MAIL_SEND_KIND });

    expect(ctx.sends).toHaveLength(1);
    expect(ctx.sends[0]).toMatchObject({ id, status: 'failed', lastError: 'boom' });
    expect(ctx.sends[0].payload.message.subject).toBe('Budget');
    expect([...ctx.queuedDraftIds]).toEqual(['draft-1']);
    expect(ctx.status).toMatchObject({ pending: 0, failed: 1 });
    expect(await outboxRows()).toMatchObject([{ id, status: 'failed', retainOnFailure: true }]);
  });

  it('the retained row survives a second reconcile', async () => {
    mail.send.mockRejectedValue(new Error('boom'));
    await mount();

    const onFailed = vi.fn();
    await act(async () => {
      await ctx.enqueue({
        kind: MAIL_SEND_KIND,
        payload: sendPayload(),
        maxAttempts: 1,
        retainOnFailure: true,
        onFailed,
      });
    });
    await flush();
    expect(ctx.sends).toHaveLength(1);

    // The connectivity listener drives another reconcile tick.
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    await flush();

    expect(ctx.sends).toHaveLength(1);
    expect(ctx.status.failed).toBe(1);
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(await outboxRows()).toHaveLength(1);
  });

  it('a failed mail.move is still discarded, as before', async () => {
    mail.moveMessage.mockRejectedValue(new Error('nope'));
    await mount();

    const onFailed = vi.fn();
    await act(async () => {
      await ctx.enqueue({
        kind: 'mail.move',
        payload: { messageId: 'm-1', folderId: 'f-2' },
        maxAttempts: 1,
        onFailed,
      });
    });
    await flush();

    expect(mail.moveMessage).toHaveBeenCalledWith('m-1', 'f-2');
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(onFailed.mock.calls[0][0]).toBe('nope');
    expect(await outboxRows()).toHaveLength(0);
    expect(ctx.status.failed).toBe(0);
    expect(ctx.sends).toHaveLength(0);
  });

  it('queuedDraftIds contains the savedDraftId of a queued send and drops it once sent', async () => {
    let release!: () => void;
    mail.send.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = () => resolve();
        }),
    );
    await mount();

    await act(async () => {
      await ctx.enqueue({
        kind: MAIL_SEND_KIND,
        payload: sendPayload({ savedDraftId: 'draft-7' }),
        maxAttempts: 1,
        retainOnFailure: true,
      });
    });
    await flush();

    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(ctx.sends).toHaveLength(1);
    expect([...ctx.queuedDraftIds]).toEqual(['draft-7']);

    await act(async () => {
      release();
    });
    await flush();

    expect(mail.discardDraft).toHaveBeenCalledWith('draft-7');
    expect(ctx.sends).toHaveLength(0);
    expect(ctx.queuedDraftIds.size).toBe(0);
    expect(await outboxRows()).toHaveLength(0);
  });

  it('lists sends newest first', async () => {
    mail.send.mockRejectedValue(new Error('boom'));
    await mount();

    await act(async () => {
      await ctx.enqueue({
        kind: MAIL_SEND_KIND,
        payload: sendPayload({ savedDraftId: 'older' }),
        maxAttempts: 1,
        retainOnFailure: true,
      });
    });
    await flush();

    // Move the clock on without firing the runner's timer.
    vi.setSystemTime(Date.now() + 60_000);

    await act(async () => {
      await ctx.enqueue({
        kind: MAIL_SEND_KIND,
        payload: sendPayload({ savedDraftId: 'newer' }),
        maxAttempts: 1,
        retainOnFailure: true,
      });
    });
    await flush();

    expect(ctx.sends.map((s) => s.payload.savedDraftId)).toEqual(['newer', 'older']);
    expect(ctx.sends[0].createdAt).toBeGreaterThan(ctx.sends[1].createdAt);
    expect(ctx.status.failed).toBe(2);
    expect([...ctx.queuedDraftIds].sort()).toEqual(['newer', 'older']);
  });

  it('retrySend puts a failed send back to pending with attempts reset', async () => {
    mail.send
      .mockRejectedValueOnce(new Error('boom'))
      .mockRejectedValueOnce(new Error('boom again'));
    await mount();

    await act(async () => {
      await ctx.enqueue({
        kind: MAIL_SEND_KIND,
        payload: sendPayload(),
        maxAttempts: 1,
        retainOnFailure: true,
      });
    });
    await flush();

    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(ctx.sends[0].status).toBe('failed');
    const id = ctx.sends[0].id;

    await act(async () => {
      await ctx.retrySend(id);
    });
    await flush();

    expect(mail.send).toHaveBeenCalledTimes(2);
    expect(ctx.sends).toHaveLength(1);
    expect(ctx.sends[0]).toMatchObject({ id, status: 'failed', lastError: 'boom again' });
    expect(ctx.status.failed).toBe(1);
    // attempts was reset: a second failure leaves it at 1, not 2.
    expect(await outboxRows()).toMatchObject([{ id, attempts: 1 }]);
  });

  it('discardSend removes the row and empties sends', async () => {
    mail.send.mockRejectedValue(new Error('boom'));
    await mount();

    await act(async () => {
      await ctx.enqueue({
        kind: MAIL_SEND_KIND,
        payload: sendPayload({ savedDraftId: 'draft-9' }),
        maxAttempts: 1,
        retainOnFailure: true,
      });
    });
    await flush();
    const id = ctx.sends[0].id;

    await act(async () => {
      await ctx.discardSend(id);
    });
    await flush();

    expect(ctx.sends).toHaveLength(0);
    expect(ctx.queuedDraftIds.size).toBe(0);
    expect(ctx.status.failed).toBe(0);
    expect(await outboxRows()).toHaveLength(0);
  });

  it('discardSend refuses a send the runner already has out, and says so', async () => {
    let release!: () => void;
    mail.send.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = () => resolve();
        }),
    );
    await mount();

    await act(async () => {
      await ctx.enqueue({
        kind: MAIL_SEND_KIND,
        payload: sendPayload({ savedDraftId: 'draft-in-flight' }),
        maxAttempts: 1,
        retainOnFailure: true,
      });
    });
    await flush();

    const id = ctx.sends[0].id;
    expect(ctx.sends[0].status).toBe('running');

    await act(async () => {
      await expect(ctx.discardSend(id)).rejects.toBeInstanceOf(SendInFlightError);
    });
    await flush();

    // The row is untouched, so the runner's own markDone still lands on it.
    expect(await outboxRows()).toMatchObject([{ id, status: 'running' }]);

    await act(async () => {
      release();
    });
    await flush();

    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(mail.discardDraft).toHaveBeenCalledWith('draft-in-flight');
    expect(await outboxRows()).toHaveLength(0);
    expect(ctx.sends).toHaveLength(0);
  });

  it('an interrupted send is stranded as failed on the next mount, not re-sent', async () => {
    // A send left `running` by a tab that died mid-request: this is exactly
    // what the old recoverRunning handed straight back to the runner.
    const db = new OfflineDB(`offline-mail-${userId}`);
    await db.open();
    await db.outbox.add({
      id: 'crashed',
      kind: MAIL_SEND_KIND,
      payload: sendPayload({ savedDraftId: 'draft-crashed' }),
      status: 'running',
      attempts: 0,
      maxAttempts: 1,
      createdAt: Date.now() - 10_000,
      scheduledAt: Date.now() - 5_000,
      retainOnFailure: true,
    });
    db.close();

    await mount();
    await advance(60_000);

    expect(mail.send).not.toHaveBeenCalled();
    expect(mail.sendWithFiles).not.toHaveBeenCalled();
    expect(ctx.sends).toHaveLength(1);
    expect(ctx.sends[0]).toMatchObject({
      id: 'crashed',
      status: 'failed',
      lastError: INTERRUPTED_UNKNOWN_OUTCOME,
    });
    expect(ctx.status).toMatchObject({ pending: 0, failed: 1 });
    expect(await outboxRows()).toMatchObject([{ id: 'crashed', status: 'failed' }]);
  });

  it('an interrupted mail.move is re-run on the next mount, as before', async () => {
    const db = new OfflineDB(`offline-mail-${userId}`);
    await db.open();
    await db.outbox.add({
      id: 'orphan-move',
      kind: 'mail.move',
      payload: { messageId: 'm-7', folderId: 'f-3' },
      status: 'running',
      attempts: 0,
      maxAttempts: 5,
      createdAt: Date.now() - 10_000,
      scheduledAt: Date.now() - 5_000,
    });
    db.close();

    await mount();
    await flush();

    expect(mail.moveMessage).toHaveBeenCalledWith('m-7', 'f-3');
    expect(await outboxRows()).toHaveLength(0);
    expect(ctx.status).toMatchObject({ pending: 0, failed: 0 });
  });

  it('keeps a queued op its failure callback across repeated reconciles', async () => {
    // The pruner runs on every tick. An op still sitting in its undo window
    // has a row, so it must survive every one of them — pruning it would
    // leave the user with the silence this whole finding is about.
    mail.send.mockRejectedValue(new Error('boom'));
    await mount();

    const onFailed = vi.fn();
    await act(async () => {
      await ctx.enqueue({
        kind: MAIL_SEND_KIND,
        payload: sendPayload(),
        maxAttempts: 1,
        retainOnFailure: true,
        notBefore: Date.now() + 5_000,
        onFailed,
      });
    });
    await flush();

    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        window.dispatchEvent(new Event('online'));
      });
      await flush();
    }
    expect(onFailed).not.toHaveBeenCalled();

    await advance(6_000);

    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(onFailed.mock.calls[0][0]).toBe('boom');
  });

  it('reports an idle queue and refuses to enqueue when no user is signed in', async () => {
    hoisted.auth.user = null;
    await mount();

    expect(ctx.status).toMatchObject({ pending: 0, failed: 0, online: true });
    expect(ctx.sends).toHaveLength(0);
    expect(ctx.queuedDraftIds.size).toBe(0);
    await expect(ctx.enqueue({ kind: 'mail.move', payload: {} })).rejects.toThrow(
      'Offline outbox is unavailable: no authenticated user.',
    );
    await expect(ctx.retrySend('gone')).resolves.toBeUndefined();
    await expect(ctx.discardSend('gone')).resolves.toBeUndefined();

    // Without a stack the cache is inert rather than throwing.
    await expect(ctx.mail.setFolderPage('INBOX', { items: [] })).resolves.toBeUndefined();
    await expect(ctx.mail.getFolderPage('INBOX')).resolves.toBeUndefined();
    await expect(ctx.mail.setMessage('m-1', {})).resolves.toBeUndefined();
    await expect(ctx.mail.getMessage('m-1')).resolves.toBeUndefined();
  });
});

describe('OfflineProvider handler dispatch', () => {
  const cases: Array<[string, unknown, string, unknown[]]> = [
    ['mail.delete', { messageId: 'm-1' }, 'delete', ['m-1']],
    ['mail.markRead', { messageId: 'm-2', read: true }, 'markRead', ['m-2', true]],
    ['mail.bulkDelete', { messageIds: ['a', 'b'] }, 'bulkDelete', [['a', 'b']]],
    ['mail.bulkMove', { messageIds: ['a'], folderId: 'f-9' }, 'bulkMove', [['a'], 'f-9']],
    ['mail.bulkMarkRead', { messageIds: ['a'], read: false }, 'bulkMarkRead', [['a'], false]],
  ];

  it.each(cases)('runs %s against the matching api call', async (kind, payload, method, args) => {
    await mount();

    await act(async () => {
      await ctx.enqueue({ kind, payload });
    });
    await flush();

    expect(mail[method]).toHaveBeenCalledWith(...args);
    expect(ctx.status).toMatchObject({ pending: 0, failed: 0 });
    expect(ctx.sends).toHaveLength(0);
    expect(await outboxRows()).toHaveLength(0);
  });
});

describe('pruneDeadOpIds', () => {
  it('drops every registry entry whose op has no row left, and keeps the live one', () => {
    const noop = () => {};
    const callbacks = new Map([
      ['delivered', noop],
      ['still-queued', noop],
      ['discarded', noop],
    ]);
    const handled = new Set(['delivered', 'still-queued', 'discarded']);

    pruneDeadOpIds(
      ['delivered', 'still-queued', 'discarded'],
      new Set(['still-queued']),
      callbacks,
      handled,
    );

    expect([...callbacks.keys()]).toEqual(['still-queued']);
    expect([...handled]).toEqual(['still-queued']);
  });

  it('never touches an id outside the candidate list, however dead it looks', () => {
    // The contract the caller depends on: candidates are snapshotted BEFORE
    // the queue is read, so an op registered while that read was in flight
    // has no row in the snapshot and must survive anyway. Pruning it would
    // throw away the one failure report that op will ever get.
    const callbacks = new Map([['registered-mid-scan', () => {}]]);
    const handled = new Set(['registered-mid-scan']);

    pruneDeadOpIds([], new Set(), callbacks, handled);

    expect([...callbacks.keys()]).toEqual(['registered-mid-scan']);
    expect([...handled]).toEqual(['registered-mid-scan']);
  });
});

describe('OfflineProvider mail cache', () => {
  it('reads back what it stored, and misses return undefined', async () => {
    await mount();

    await act(async () => {
      await ctx.mail.setFolderPage('INBOX', { items: ['m-1'] });
      await ctx.mail.setMessage('m-1', { subject: 'Budget' });
    });

    await expect(ctx.mail.getFolderPage('INBOX')).resolves.toEqual({ items: ['m-1'] });
    await expect(ctx.mail.getMessage('m-1')).resolves.toEqual({ subject: 'Budget' });
    await expect(ctx.mail.getFolderPage('Sent')).resolves.toBeUndefined();
    await expect(ctx.mail.getMessage('m-2')).resolves.toBeUndefined();
  });
});
