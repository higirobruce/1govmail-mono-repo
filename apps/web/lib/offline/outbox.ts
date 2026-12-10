import type { OfflineDB, OutboxOp, OutboxStatus } from './db';
import { uuid } from '../uuid';

export interface EnqueueOptions {
  maxAttempts?: number;
  idempotencyKey?: string;
  /** Absolute ms. Becomes scheduledAt. Defaults to now(). */
  notBefore?: number;
  /** When true, reconcile() leaves the row in place after it fails. */
  retainOnFailure?: boolean;
}

/** An op the user should be told about: everything except a first attempt
 *  that has not come due yet (the compose undo window). An op waiting on
 *  retry backoff has attempts > 0 and stays visible. */
export function isUserVisible(op: OutboxOp, now: number): boolean {
  return !(op.attempts === 0 && op.scheduledAt > now);
}

/**
 * An op that must never be run a second time on its own.
 *
 * `mail.send` is the only one today: the server has no idempotency key, so a
 * re-run is a real second delivery, and two copies to a minister is a worse
 * failure than zero. Such an op is enqueued with `maxAttempts: 1` (nothing may
 * retry it automatically) and `retainOnFailure` (its row survives so the user
 * can decide by hand). Either marker alone is enough to earn the protection —
 * a caller that sets one and forgets the other still gets at-most-once.
 *
 * The six idempotent handlers (mail.move / delete / markRead and their bulk
 * forms) set neither, so they are untouched by anything keyed on this.
 */
export function isAtMostOnce(op: Pick<OutboxOp, 'maxAttempts' | 'retainOnFailure'>): boolean {
  return op.maxAttempts <= 1 || op.retainOnFailure === true;
}

/**
 * What a crashed at-most-once op is left saying. The outcome is genuinely
 * unknown — the request may well have reached the server before the tab died —
 * so this must not read as "it failed". The user decides whether to retry.
 */
export const INTERRUPTED_UNKNOWN_OUTCOME =
  'Interrupted — we could not confirm this was sent. Check Sent before retrying.';

/**
 * Thrown when a discard is refused because the runner already has the request
 * in flight. Callers must tell the user: silently swallowing it is how someone
 * comes to believe a message was cancelled while it was being delivered.
 */
export class SendInFlightError extends Error {
  constructor() {
    super('This message is already being sent and can no longer be cancelled.');
    this.name = 'SendInFlightError';
  }
}

export interface OutboxDeps {
  now?: () => number;
  randomId?: () => string;
  random?: () => number;
}

export interface ListFilter {
  status?: OutboxStatus;
  kind?: string;
}

const DEFAULT_MAX_ATTEMPTS = 5;
const BASE_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 5 * 60 * 1_000;

export class Outbox {
  private readonly now: () => number;
  private readonly randomId: () => string;
  private readonly random: () => number;

  constructor(private readonly db: OfflineDB, deps: OutboxDeps = {}) {
    this.now = deps.now ?? Date.now;
    this.randomId = deps.randomId ?? uuid;
    this.random = deps.random ?? Math.random;
  }

  async enqueue(kind: string, payload: unknown, opts: EnqueueOptions = {}): Promise<string> {
    const maxAttempts = opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    const idempotencyKey = opts.idempotencyKey;

    if (idempotencyKey) {
      const existing = await this.db.outbox
        .where('idempotencyKey')
        .equals(idempotencyKey)
        .filter((op) => op.status !== 'failed')
        .first();
      if (existing) return existing.id;
    }

    const ts = this.now();
    const op: OutboxOp = {
      id: this.randomId(),
      kind,
      payload,
      status: 'pending',
      attempts: 0,
      maxAttempts,
      createdAt: ts,
      scheduledAt: opts.notBefore ?? ts,
      idempotencyKey,
      retainOnFailure: opts.retainOnFailure,
    };
    await this.db.outbox.add(op);
    return op.id;
  }

  async peekReady(limit = 10): Promise<OutboxOp[]> {
    const now = this.now();
    return this.db.outbox
      .where('[status+scheduledAt]')
      .between(['pending', 0], ['pending', now], true, true)
      .limit(limit)
      .toArray();
  }

  /**
   * Claim an op for this runner. Returns the number of rows Dexie matched, NOT
   * the number it changed: measured on Dexie 4.4.2, pending->running returns 1
   * and running->running also returns 1, so only a MISSING row returns 0. This
   * is an existence check, not a claim check — it catches the row the user
   * discarded or undid, and it does NOT detect another tab that already has
   * the row running. The caller MUST treat 0 as "not mine to run": running it
   * anyway is how an undone send still gets delivered. Cross-tab exclusion
   * would need a compare-and-swap that refuses anything not 'pending'.
   */
  async markRunning(id: string): Promise<number> {
    return this.db.outbox.update(id, { status: 'running' });
  }

  async markDone(id: string): Promise<void> {
    await this.db.outbox.delete(id);
  }

  /**
   * Delete an op at the user's request (Outbox > Discard, Outbox > Edit, or
   * Undo). Refuses a row the runner has already claimed: deleting it there
   * would not stop the in-flight request, it would only make the runner's
   * markDone/markFailed silent no-ops, so the user would be told the message
   * was cancelled while it was being delivered.
   *
   * Read and delete share one transaction, so a claim from another tab cannot
   * land between them. Returns false only when the row is running; an already
   * absent row counts as discarded, since nothing is queued either way.
   */
  async discard(id: string): Promise<boolean> {
    return this.db.transaction('rw', this.db.outbox, async () => {
      const op = await this.db.outbox.get(id);
      if (!op) return true;
      if (op.status === 'running') return false;
      await this.db.outbox.delete(id);
      return true;
    });
  }

  async markFailed(id: string, error: unknown): Promise<void> {
    const op = await this.db.outbox.get(id);
    if (!op) return;

    const message = error instanceof Error ? error.message : String(error);
    const attempts = op.attempts + 1;

    if (attempts >= op.maxAttempts) {
      await this.db.outbox.update(id, {
        status: 'failed',
        attempts,
        lastError: message,
      });
      return;
    }

    const exp = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** op.attempts);
    const jitter = Math.floor(this.random() * BASE_BACKOFF_MS);
    await this.db.outbox.update(id, {
      status: 'pending',
      attempts,
      lastError: message,
      scheduledAt: this.now() + exp + jitter,
    });
  }

  /** Put a failed op back in the queue by hand. Resetting attempts is
   *  required: with maxAttempts 1 a retry would otherwise fail instantly.
   *  Only a failed op is touched: resetting a running or pending one would let
   *  the runner claim it again and deliver it twice. The read and write share
   *  a transaction so another tab cannot slip in between them. */
  async retry(id: string): Promise<void> {
    await this.db.transaction('rw', this.db.outbox, async () => {
      const op = await this.db.outbox.get(id);
      if (!op || op.status !== 'failed') return;
      await this.db.outbox.update(id, {
        status: 'pending',
        attempts: 0,
        scheduledAt: this.now(),
        lastError: undefined,
      });
    });
  }

  async get(id: string): Promise<OutboxOp | undefined> {
    return this.db.outbox.get(id);
  }

  async nextScheduledAt(): Promise<number | undefined> {
    const next = await this.db.outbox
      .where('[status+scheduledAt]')
      .between(['pending', 0], ['pending', Number.MAX_SAFE_INTEGER], true, true)
      .first();
    return next?.scheduledAt;
  }

  /**
   * Adopt the rows a previous page load left mid-flight. Called on every
   * Runner.start(), which means every mount and every new tab.
   *
   * An idempotent op goes back to `pending` and is simply run again — that is
   * the whole point of the queue. An at-most-once op MUST NOT: its scheduledAt
   * is already past, so peekReady would hand it straight back to the runner,
   * and with attempts untouched maxAttempts never bites. Reloading the page
   * while "Sending…" was on screen delivered the message twice.
   *
   * So it is recovered to `failed` instead, carrying an error that says the
   * outcome is UNKNOWN rather than that the send failed. attempts is moved off
   * zero so the row is user-visible immediately (isUserVisible) and so nothing
   * mistakes it for a fresh op still inside its undo window.
   *
   * Returns the number of rows recovered, of either kind.
   */
  async recoverRunning(): Promise<number> {
    return this.db.transaction('rw', this.db.outbox, async () => {
      const running = await this.db.outbox
        .where('[status+scheduledAt]')
        .between(['running', 0], ['running', Number.MAX_SAFE_INTEGER], true, true)
        .toArray();

      for (const op of running) {
        if (isAtMostOnce(op)) {
          await this.db.outbox.update(op.id, {
            status: 'failed',
            attempts: Math.max(op.attempts, 1),
            lastError: INTERRUPTED_UNKNOWN_OUTCOME,
          });
        } else {
          await this.db.outbox.update(op.id, { status: 'pending' });
        }
      }
      return running.length;
    });
  }

  async list(filter: ListFilter = {}): Promise<OutboxOp[]> {
    let coll = this.db.outbox.toCollection();
    if (filter.status) coll = coll.filter((op) => op.status === filter.status);
    if (filter.kind) coll = coll.filter((op) => op.kind === filter.kind);
    return coll.toArray();
  }

  async clear(): Promise<void> {
    await this.db.outbox.clear();
  }
}
