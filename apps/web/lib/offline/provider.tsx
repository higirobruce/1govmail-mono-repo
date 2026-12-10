'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/auth.store';
import { OfflineDB, type OutboxOp, type OutboxStatus } from './db';
import { Outbox, isUserVisible, SendInFlightError } from './outbox';
import { Runner, browserConnectivity, browserScheduler, type Handler } from './runner';
import { MailCache } from './mailCache';
import { MAIL_SEND_KIND, mailSendHandler, type MailSendPayload } from './mailSend';

export interface EnqueueArgs<P = unknown> {
  kind: string;
  payload: P;
  idempotencyKey?: string;
  maxAttempts?: number;
  /** Absolute ms before which the op must not run — the undo window. */
  notBefore?: number;
  /** Keep the row after it fails instead of discarding it. Sends only. */
  retainOnFailure?: boolean;
  onFailed?: (error: string, op: OutboxOp) => void;
}

export interface OfflineStatus {
  pending: number;
  failed: number;
  online: boolean;
}

export interface QueuedSend {
  id: string;
  payload: MailSendPayload;
  status: OutboxStatus;
  lastError?: string;
  createdAt: number;
}

export interface MailCacheRef {
  setFolderPage(folderId: string, data: unknown): Promise<void>;
  getFolderPage(folderId: string): Promise<unknown | undefined>;
  setMessage(id: string, data: unknown): Promise<void>;
  getMessage(id: string): Promise<unknown | undefined>;
}

interface OfflineContextValue {
  enqueue<P = unknown>(args: EnqueueArgs<P>): Promise<string>;
  mail: MailCacheRef;
  status: OfflineStatus;
  /** Visible mail.send ops, newest first. Excludes undue first attempts. */
  sends: QueuedSend[];
  /** zimbraIds of drafts with a queued or failed send — suppressed from /Drafts. */
  queuedDraftIds: Set<string>;
  retrySend(id: string): Promise<void>;
  /** Throws SendInFlightError when the runner already has the request out.
   *  Import that class from lib/offline/outbox, not from here: tests that
   *  stub this module out still need to recognise it. */
  discardSend(id: string): Promise<void>;
}

const OfflineContext = createContext<OfflineContextValue | null>(null);

interface MailMovePayload {
  messageId: string;
  folderId: string;
}
interface MailDeletePayload {
  messageId: string;
}
interface MailMarkReadPayload {
  messageId: string;
  read: boolean;
}
interface MailBulkDeletePayload {
  messageIds: string[];
}
interface MailBulkMovePayload {
  messageIds: string[];
  folderId: string;
}
interface MailBulkMarkReadPayload {
  messageIds: string[];
  read: boolean;
}

const HANDLERS: Record<string, Handler> = {
  'mail.move': (async (p: MailMovePayload) => {
    await api.mail.moveMessage(p.messageId, p.folderId);
  }) as Handler,
  'mail.delete': (async (p: MailDeletePayload) => {
    await api.mail.delete(p.messageId);
  }) as Handler,
  'mail.markRead': (async (p: MailMarkReadPayload) => {
    await api.mail.markRead(p.messageId, p.read);
  }) as Handler,
  'mail.bulkDelete': (async (p: MailBulkDeletePayload) => {
    await api.mail.bulkDelete(p.messageIds);
  }) as Handler,
  'mail.bulkMove': (async (p: MailBulkMovePayload) => {
    await api.mail.bulkMove(p.messageIds, p.folderId);
  }) as Handler,
  'mail.bulkMarkRead': (async (p: MailBulkMarkReadPayload) => {
    await api.mail.bulkMarkRead(p.messageIds, p.read);
  }) as Handler,
  [MAIL_SEND_KIND]: mailSendHandler as Handler,
};

/** A send row is identified by id; only these fields change what the UI draws. */
function sameSends(a: QueuedSend[], b: QueuedSend[]): boolean {
  if (a.length !== b.length) return false;
  return a.every(
    (op, i) => op.id === b[i].id && op.status === b[i].status && op.lastError === b[i].lastError,
  );
}

function sameDraftIds(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

/** Shared so an empty queue keeps a stable identity across reconciles. */
const NO_DRAFT_IDS: Set<string> = new Set();

/**
 * Forget the bookkeeping for ops that no longer have a row.
 *
 * Nothing removed an onFailed callback when its op SUCCEEDED — the runner
 * deletes the row without going near either ref. That was harmless while
 * sends passed no onFailed; now that they do, every delivered message would
 * leave a closure behind for the rest of a session.
 *
 * `candidates` must be snapshotted before the queue is read, so an op
 * registered while that read was in flight is never a candidate — pruning a
 * callback that has no row YET would lose the one failure report for it.
 *
 * Exported because the refs it prunes are private to the provider and a leak
 * has no other symptom to assert against.
 */
export function pruneDeadOpIds(
  candidates: Iterable<string>,
  liveIds: ReadonlySet<string>,
  ...registries: Array<{ delete(id: string): unknown }>
): void {
  for (const id of candidates) {
    if (liveIds.has(id)) continue;
    for (const registry of registries) registry.delete(id);
  }
}

interface Stack {
  db: OfflineDB;
  outbox: Outbox;
  runner: Runner;
  cache: MailCache;
}

const MESSAGE_CACHE_CAP = 200;

export function OfflineProvider({ children }: { children: ReactNode }) {
  const userId = useAuthStore((s) => s.user?.id);

  const [status, setStatus] = useState<OfflineStatus>({
    pending: 0,
    failed: 0,
    online: typeof navigator === 'undefined' ? true : navigator.onLine,
  });
  const [sends, setSends] = useState<QueuedSend[]>([]);
  const [queuedDraftIds, setQueuedDraftIds] = useState<Set<string>>(NO_DRAFT_IDS);

  const stackRef = useRef<Stack | null>(null);
  const onFailedById = useRef(new Map<string, (err: string, op: OutboxOp) => void>());
  const handledFailedIds = useRef(new Set<string>());
  const onChangeRef = useRef<() => void>(() => {});

  const reconcile = useCallback(async () => {
    // Snapshotted BEFORE the first await: an enqueue that registers its
    // callback while this scan is in flight must not be pruned by it. Only
    // ids already known when the scan began are candidates.
    const prunable = new Set([...onFailedById.current.keys(), ...handledFailedIds.current]);

    const stack = stackRef.current;
    if (!stack) {
      setStatus((prev) => {
        const online = browserConnectivity.isOnline();
        if (prev.pending === 0 && prev.failed === 0 && prev.online === online) return prev;
        return { pending: 0, failed: 0, online };
      });
      setSends((prev) => (prev.length === 0 ? prev : []));
      setQueuedDraftIds((prev) => (prev.size === 0 ? prev : NO_DRAFT_IDS));
      return;
    }

    // One scan. Outbox.list filters in JS, so a narrowed list costs the same,
    // and the send rows must include 'running' ops, which neither a pending
    // nor a failed list holds.
    const ops = await stack.outbox.list();

    // Rows that are gone, or certain to be: a failed op that did not ask to be
    // retained never survives a reconcile, whichever call ends up deleting it.
    const discardedIds = new Set<string>();

    for (const op of ops) {
      if (op.status !== 'failed') continue;
      if (!op.retainOnFailure) discardedIds.add(op.id);
      if (handledFailedIds.current.has(op.id)) continue;
      handledFailedIds.current.add(op.id);
      const cb = onFailedById.current.get(op.id);
      onFailedById.current.delete(op.id);
      try {
        cb?.(op.lastError ?? 'Unknown error', op);
      } finally {
        // A retained op keeps both its row and its id in handledFailedIds:
        // forgetting the id would re-fire onFailed on every later tick.
        if (!op.retainOnFailure) {
          await stack.outbox.markDone(op.id);
          handledFailedIds.current.delete(op.id);
        }
      }
    }

    const live = ops.filter((op) => !discardedIds.has(op.id));

    pruneDeadOpIds(
      prunable,
      new Set(live.map((op) => op.id)),
      onFailedById.current,
      handledFailedIds.current,
    );

    const sendOps = live.filter((op) => op.kind === MAIL_SEND_KIND);
    const now = Date.now();

    const nextSends = sendOps
      .filter((op) => isUserVisible(op, now))
      .sort((a, b) => b.createdAt - a.createdAt)
      .map<QueuedSend>((op) => ({
        id: op.id,
        payload: op.payload as MailSendPayload,
        status: op.status,
        lastError: op.lastError,
        createdAt: op.createdAt,
      }));
    setSends((prev) => (sameSends(prev, nextSends) ? prev : nextSends));

    // Every live send suppresses its draft, the undo window included: that
    // message is already on its way out, and /Drafts must not offer a second
    // copy to re-send. So this reads the unfiltered rows, not nextSends.
    const nextDraftIds = new Set(
      sendOps
        .map((op) => (op.payload as MailSendPayload).savedDraftId)
        .filter((draftId): draftId is string => Boolean(draftId)),
    );
    setQueuedDraftIds((prev) => (sameDraftIds(prev, nextDraftIds) ? prev : nextDraftIds));

    setStatus((prev) => {
      const online = browserConnectivity.isOnline();
      const next: OfflineStatus = {
        // An op still inside its undo window is not something to report yet.
        pending: live.filter((op) => op.status === 'pending' && isUserVisible(op, now)).length,
        failed: live.filter((op) => op.status === 'failed').length,
        online,
      };
      if (
        prev.pending === next.pending &&
        prev.failed === next.failed &&
        prev.online === next.online
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (!userId) {
      stackRef.current = null;
      onFailedById.current.clear();
      handledFailedIds.current.clear();
      void reconcile();
      return;
    }

    const db = new OfflineDB(`offline-mail-${userId}`);
    const outbox = new Outbox(db);
    const cache = new MailCache(db);
    const runner = new Runner(outbox, {
      connectivity: browserConnectivity,
      scheduler: browserScheduler,
      onChange: () => onChangeRef.current(),
    });
    for (const [kind, handler] of Object.entries(HANDLERS)) {
      runner.register(kind, handler);
    }
    stackRef.current = { db, outbox, runner, cache };

    let cancelled = false;
    const tick = () => {
      if (cancelled) return;
      void reconcile();
    };
    onChangeRef.current = tick;
    const unsub = browserConnectivity.subscribe(() => tick());

    void runner.start().then(() => {
      if (!cancelled) tick();
    });

    return () => {
      cancelled = true;
      onChangeRef.current = () => {};
      unsub();
      void runner.stop().then(() => db.close());
      if (stackRef.current?.runner === runner) {
        stackRef.current = null;
      }
    };
  }, [userId, reconcile]);

  const enqueue = useCallback(
    async <P,>(args: EnqueueArgs<P>) => {
      const stack = stackRef.current;
      if (!stack) {
        throw new Error('Offline outbox is unavailable: no authenticated user.');
      }
      const id = await stack.outbox.enqueue(args.kind, args.payload, {
        idempotencyKey: args.idempotencyKey,
        maxAttempts: args.maxAttempts,
        notBefore: args.notBefore,
        retainOnFailure: args.retainOnFailure,
      });
      if (args.onFailed) onFailedById.current.set(id, args.onFailed as never);
      stack.runner.notify();
      void reconcile();
      return id;
    },
    [reconcile],
  );

  const retrySend = useCallback(
    async (id: string) => {
      const stack = stackRef.current;
      if (!stack) return;
      await stack.outbox.retry(id);
      // The only cleanup a retained send ever gets. On the retry-then-succeed
      // path the runner deletes the row without touching any ref, so without
      // this the id would sit in the set for the rest of the session.
      handledFailedIds.current.delete(id);
      stack.runner.notify();
      await reconcile();
    },
    [reconcile],
  );

  const discardSend = useCallback(
    async (id: string) => {
      const stack = stackRef.current;
      if (!stack) return;
      // Refused on a claimed row: the request is already out, and deleting it
      // here would only silence the runner's own markDone/markFailed. The
      // caller has to say so rather than report a cancellation that did not
      // happen. A UI guard alone cannot cover this — a second tab sees none
      // of this tab's state, and the claim may be the other tab's.
      const discarded = await stack.outbox.discard(id);
      if (!discarded) throw new SendInFlightError();
      handledFailedIds.current.delete(id);
      onFailedById.current.delete(id);
      await reconcile();
    },
    [reconcile],
  );

  const mail = useMemo<MailCacheRef>(
    () => ({
      async setFolderPage(folderId, data) {
        const stack = stackRef.current;
        if (!stack) return;
        await stack.cache.setFolderPage(folderId, data);
      },
      async getFolderPage(folderId) {
        const stack = stackRef.current;
        if (!stack) return undefined;
        const row = await stack.cache.getFolderPage(folderId);
        return row?.data;
      },
      async setMessage(id, data) {
        const stack = stackRef.current;
        if (!stack) return;
        await stack.cache.setMessage(id, data);
        await stack.cache.evictOldMessages(MESSAGE_CACHE_CAP);
      },
      async getMessage(id) {
        const stack = stackRef.current;
        if (!stack) return undefined;
        const row = await stack.cache.getMessage(id);
        return row?.data;
      },
    }),
    [],
  );

  const value = useMemo<OfflineContextValue>(
    () => ({ enqueue, mail, status, sends, queuedDraftIds, retrySend, discardSend }),
    [enqueue, mail, status, sends, queuedDraftIds, retrySend, discardSend],
  );

  return <OfflineContext.Provider value={value}>{children}</OfflineContext.Provider>;
}

export function useOffline(): OfflineContextValue {
  const ctx = useContext(OfflineContext);
  if (!ctx) throw new Error('useOffline must be used inside <OfflineProvider>');
  return ctx;
}
