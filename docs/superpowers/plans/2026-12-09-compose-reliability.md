# Compose Reliability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A message the user sends either reaches the server or is still sitting somewhere they can see it — never neither; and the AI suggestion is readable beside the draft instead of on top of it.

**Architecture:** `handleSend` stops being optimistic. It validates, writes the payload into the existing IndexedDB outbox with a 5-second `notBefore`, and only then closes the panel; the runner sends when due, discards the draft on success, and retains the op on failure for a new `/Outbox` view. Layout work is separate and independent: the AI `<aside>` moves out of the editor's `relative` wrapper into a `@container`-driven two-column grid.

**Tech Stack:** Next.js 16 / React, Dexie (IndexedDB), TanStack Query, Zustand, Tailwind v4 (`@container`), TipTap v3, Vitest + Testing Library + `fake-indexeddb`.

**Spec:** `docs/superpowers/specs/2026-12-09-compose-reliability-design.md`

## Global Constraints

- Sends are **at-most-once**. `mail.send` is enqueued with `maxAttempts: 1`. Nothing retries a send automatically — there is no idempotency key in `apps/api`, so a retry is a real second delivery. (D3)
- The six existing handlers (`mail.move`, `mail.delete`, `mail.markRead`, `mail.bulkDelete`, `mail.bulkMove`, `mail.bulkMarkRead`) keep their current backoff and their current disappear-on-failure behaviour. Nothing in this plan changes them. (D4)
- `/Outbox` is local. It is never requested from the provider, never part of folder sync, and never routed through `activeFolderId`. (D6)
- Subject validation rule, matching `apps/api/src/mail/dto/send-message.dto.ts:38`: **non-empty after `.trim()`**. No "send anyway" override. (D5)
- The split threshold is **760px of container width**; split columns are draft `1fr` / AI `320px` with a `12px` gap. (D8)
- Modal widths: `sm:w-[680px]`, `lg:w-[920px]`, `[@media(min-width:1440px)]:w-[1040px]`, capped `max-w-[calc(100vw-2rem)]`. Below `sm` the full-screen sheet is unchanged. (D9)
- `mailList` `defaultWidth` becomes **300** (from 370). Existing users keep their persisted 370 until they reset the seam; no migration is in scope. (D9)
- Queued sends must not trigger the global 401 redirect in `apps/web/lib/api.ts:80-88`. (D7)
- Test style: assert the **arguments** passed to `enqueue` and to the API, not merely that they were called.

## Review Focus

Five failure modes the design implies that no task's main test would otherwise exercise. Each has a test assigned to the task that owns the code.

1. **Whitespace-only subject** (`"   "`) must be rejected exactly like an empty one — the server trims, so a space-only subject fails server-side after the panel closes, which is the bug being fixed. → Task 5.
2. **Two sends inside one 5-second window.** `Outbox.enqueue` dedupes on `idempotencyKey`; keying it on `savedDraftId` would silently collapse the second message into the first. The key must be fresh per send. → Task 6.
3. **Undo raced against the runner.** At the moment the op comes due, Undo may land after `markRunning`. Cancelling a running op must not resurrect it, and must not produce a second send. → Task 6.
4. **`savedDraftId` is `null`** (the user never pressed Save draft). The success path must not call `discardDraft(null)`. → Task 4.
5. **Tab closed during the undo window.** The op is left `pending` with `scheduledAt` in the past; on next load the runner must pick it up and send rather than leaving it stranded. → Task 1.

---

### Task 1: `notBefore`, retention and retry in the Outbox

**Files:**
- Modify: `apps/web/lib/offline/db.ts` (the `OutboxOp` interface)
- Modify: `apps/web/lib/offline/outbox.ts`
- Test: `apps/web/lib/offline/outbox.test.ts` (extend)

**Interfaces:**
- Consumes: nothing.
- Produces:
  ```ts
  // db.ts — added to OutboxOp. NOT indexed, so no Dexie version bump.
  retainOnFailure?: boolean;

  // outbox.ts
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
  export function isUserVisible(op: OutboxOp, now: number): boolean;

  /** Put a failed op back in the queue by hand: status 'pending',
   *  attempts 0, scheduledAt now, lastError cleared. Resetting attempts is
   *  required — with maxAttempts 1 a retry would otherwise fail instantly. */
  async retry(id: string): Promise<void>;
  ```

- [ ] **Step 1: Write the failing tests** in `apps/web/lib/offline/outbox.test.ts`, following the existing `fixedClock` / `counterId` harness in that file.

```ts
it('enqueue honours notBefore as scheduledAt', ...)
  // clock at 1_000_000; enqueue with notBefore: 1_005_000
  // expect(op.createdAt).toBe(1_000_000)
  // expect(op.scheduledAt).toBe(1_005_000)

it('peekReady does not return an op before notBefore, and does after', ...)
  // at 1_000_000 -> []
  // clock.set(1_005_000) -> [that op]

it('enqueue stores retainOnFailure when asked and leaves it undefined otherwise', ...)

it('retry resets a failed op to pending with attempts 0 and no lastError', ...)
  // enqueue maxAttempts 1, markFailed -> status 'failed', attempts 1
  // clock.advance(60_000); retry(id)
  // expect(op).toMatchObject({ status: 'pending', attempts: 0, scheduledAt: <now> })
  // expect(op.lastError).toBeUndefined()

it('isUserVisible hides an undue first attempt but shows one waiting on backoff', ...)
  // { attempts: 0, scheduledAt: now + 5_000 } -> false
  // { attempts: 1, scheduledAt: now + 5_000 } -> true
  // { attempts: 0, scheduledAt: now }         -> true

// Review Focus 5 — tab closed during the undo window.
it('a past-due pending op is returned by peekReady after a fresh Outbox is constructed over the same db', ...)
  // enqueue with notBefore now + 5_000; construct a NEW Outbox on the same db
  // with a clock at now + 60_000; expect peekReady() to contain it.
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd apps/web && npx vitest run lib/offline/outbox.test.ts`
Expected: FAIL — `notBefore` ignored, `retry` / `isUserVisible` not exported.

- [ ] **Step 3: Implement in `apps/web/lib/offline/outbox.ts` and `db.ts`**

`enqueue` sets `scheduledAt: opts.notBefore ?? ts` and carries `retainOnFailure` onto the op. `retry` and `isUserVisible` as specified above. Leave `markFailed`, `markDone` and `peekReady` untouched — `peekReady`'s existing `['pending', 0]…['pending', now]` range already excludes a future `scheduledAt`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd apps/web && npx vitest run lib/offline/outbox.test.ts`
Expected: PASS, including every pre-existing test in the file.

- [ ] **Step 5: Commit**

```bash
git add apps/web/lib/offline/db.ts apps/web/lib/offline/outbox.ts apps/web/lib/offline/outbox.test.ts
git commit -m "feat(offline): scheduled enqueue, failure retention and manual retry"
```

---

### Task 2: An API path that does not hijack 401

**Files:**
- Modify: `apps/web/lib/api.ts` (`request` at :32, the `!res.ok` branch at :75-92, `mail.send` at :429, `mail.sendWithFiles` at :434)
- Test: `apps/web/lib/api.test.ts` (create)

**Interfaces:**
- Consumes: nothing.
- Produces:
  ```ts
  export class ApiError extends Error {
    readonly status: number;
    constructor(message: string, status: number);
  }

  // request(): options gain
  noAuthRedirect?: boolean;

  // Both send functions gain a trailing options argument.
  send(payload: any, opts?: { noAuthRedirect?: boolean }): Promise<any>;
  sendWithFiles(payload: any, files: File[], opts?: { noAuthRedirect?: boolean }): Promise<any>;
  ```

- [ ] **Step 1: Write the failing tests** in `apps/web/lib/api.test.ts`. Stub `globalThis.fetch`; seed `localStorage.auth` with `{"state":{"token":"t"}}`. jsdom forbids assigning `window.location`, so assert the redirect by spying on `window.location.replace` via `Object.defineProperty(window, 'location', { value: { replace: vi.fn() }, writable: true })` in `beforeEach`.

```ts
it('throws ApiError carrying the HTTP status', ...)
  // fetch -> 400 { message: 'subject must not be empty' }
  // await expect(api.mail.send({})).rejects.toMatchObject({
  //   name: 'ApiError', status: 400, message: 'subject must not be empty' })

it('still clears auth and redirects on a 401 by default', ...)
  // expect(localStorage.getItem('auth')).toBeNull()
  // expect(window.location.replace).toHaveBeenCalledWith('/login')

it('with noAuthRedirect, a 401 neither clears auth nor redirects', ...)
  // await expect(api.mail.send({}, { noAuthRedirect: true }))
  //   .rejects.toMatchObject({ status: 401 })
  // expect(localStorage.getItem('auth')).not.toBeNull()
  // expect(window.location.replace).not.toHaveBeenCalled()

it('sendWithFiles honours noAuthRedirect on its own 401 branch', ...)
  // sendWithFiles has a SECOND, duplicated 401 branch at api.ts:446 — it must
  // be gated too, or a queued send WITH attachments still logs the user out.
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd apps/web && npx vitest run lib/api.test.ts`
Expected: FAIL — `ApiError` not exported; `send` takes one argument.

- [ ] **Step 3: Implement in `apps/web/lib/api.ts`**

Export `ApiError`. In `request`'s `!res.ok` branch, gate the auth-clearing/redirect block on `!noAuthRedirect` and throw `new ApiError(message, res.status)` in both the 401 and the general case. Apply the same gate to the duplicated 401 branch inside `sendWithFiles`. Thread the option through `mail.send` and `mail.sendWithFiles`.

`ApiError extends Error`, so existing callers reading `err.message` are unaffected.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd apps/web && npx vitest run lib/api.test.ts && npx tsc --noEmit`
Expected: PASS, tsc clean.

- [ ] **Step 5: Commit**

```bash
git add apps/web/lib/api.ts apps/web/lib/api.test.ts
git commit -m "feat(api): typed ApiError and an opt-out from the global 401 redirect"
```

---

### Task 3: The `mail.send` payload and handler

**Files:**
- Create: `apps/web/lib/offline/mailSend.ts`
- Test: `apps/web/lib/offline/mailSend.test.ts`

**Interfaces:**
- Consumes: `ApiError`, `api.mail.send`, `api.mail.sendWithFiles`, `api.mail.discardDraft` (Task 2).
- Produces:
  ```ts
  export const MAIL_SEND_KIND = 'mail.send';

  export interface MailSendMessage {
    to: string[];
    cc?: string[];
    bcc?: string[];
    subject: string;
    body: string;
    replyToId?: string;
    replyType?: 'r' | 'w';
    forwardedAttachments?: Array<{ mid: string; part: string }>;
  }

  export interface MailSendPayload {
    /** Exactly the object handleSend builds today, verbatim. */
    message: MailSendMessage;
    attachments: File[];
    /** Discarded only on success. Null when the user never saved a draft. */
    savedDraftId: string | null;
    /** Restores a composer on Undo or on Outbox > Edit. */
    compose: { mode: 'new' | 'reply' | 'replyAll' | 'forward'; originalMessageId: string | null };
  }

  export const mailSendHandler: Handler<MailSendPayload>;
  ```

- [ ] **Step 1: Write the failing tests** in `apps/web/lib/offline/mailSend.test.ts`. Mock `@/lib/api` with `vi.mock`.

```ts
it('sends via api.mail.send with noAuthRedirect and the exact message object', ...)
  // expect(api.mail.send).toHaveBeenCalledWith(payload.message, { noAuthRedirect: true })
  // expect(api.mail.sendWithFiles).not.toHaveBeenCalled()

it('uses sendWithFiles when attachments are present, passing the File list', ...)
  // expect(api.mail.sendWithFiles).toHaveBeenCalledWith(
  //   payload.message, payload.attachments, { noAuthRedirect: true })

it('discards the saved draft only after the send resolves', ...)
  // expect(api.mail.discardDraft).toHaveBeenCalledWith('draft-1')

// Review Focus 4
it('does not call discardDraft when savedDraftId is null', ...)

it('does not discard the draft when the send rejects', ...)
  // api.mail.send rejects -> await expect(handler(...)).rejects.toThrow()
  // expect(api.mail.discardDraft).not.toHaveBeenCalled()

it('still resolves when discardDraft fails', ...)
  // a draft that cannot be discarded must not turn a delivered message into a
  // failed one — that would show the user an Outbox row for a sent message.

it('rewrites a 401 ApiError into a sign-in instruction', ...)
  // api.mail.send rejects with new ApiError('Unauthorized', 401)
  // await expect(handler(...)).rejects.toThrow('Session expired — sign in and retry')

it('passes a non-401 error message through unchanged', ...)
  // ApiError('subject must not be empty', 400) -> rejects.toThrow('subject must not be empty')
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd apps/web && npx vitest run lib/offline/mailSend.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `apps/web/lib/offline/mailSend.ts`**

The handler branches on `attachments.length`, awaits the send, then `if (p.savedDraftId) await api.mail.discardDraft(p.savedDraftId).catch(() => {})`. Catch the send error and rethrow `new Error('Session expired — sign in and retry')` when it is an `ApiError` with `status === 401`; otherwise rethrow as-is so `markFailed` records the server's own wording.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd apps/web && npx vitest run lib/offline/mailSend.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/lib/offline/mailSend.ts apps/web/lib/offline/mailSend.test.ts
git commit -m "feat(offline): mail.send payload shape and queue handler"
```

---

### Task 4: Wire sends into the offline provider

**Files:**
- Modify: `apps/web/lib/offline/provider.tsx` (`HANDLERS` :72-91, `reconcile` :116-157, `enqueue` :204-220, `OfflineContextValue` :41-45)
- Test: `apps/web/lib/offline/provider.test.tsx` (create)

**Interfaces:**
- Consumes: `isUserVisible`, `Outbox.retry` (Task 1); `MAIL_SEND_KIND`, `MailSendPayload`, `mailSendHandler` (Task 3).
- Produces:
  ```ts
  // EnqueueArgs gains, mirroring EnqueueOptions:
  notBefore?: number;
  retainOnFailure?: boolean;

  export interface QueuedSend {
    id: string;
    payload: MailSendPayload;
    status: OutboxStatus;
    lastError?: string;
    createdAt: number;
  }

  // OfflineContextValue gains:
  /** Visible mail.send ops, newest first. Excludes undue first attempts. */
  sends: QueuedSend[];
  /** zimbraIds of drafts with a queued or failed send — suppressed from /Drafts. */
  queuedDraftIds: Set<string>;
  retrySend(id: string): Promise<void>;
  discardSend(id: string): Promise<void>;
  ```

- [ ] **Step 1: Write the failing tests** in `apps/web/lib/offline/provider.test.tsx`. Render a probe component inside `<OfflineProvider>`, mock `@/lib/api` and `@/stores/auth.store` (user id `u1`) as `Sidebar.test.tsx` does, and drive the clock with `vi.useFakeTimers()`.

```ts
it('an enqueued send is absent from status.pending and from sends until notBefore', ...)
  // enqueue MAIL_SEND_KIND with notBefore: Date.now() + 5_000
  // immediately: status.pending === 0 and sends.length === 0

it('a failed send is retained and reported in sends and status.failed', ...)
  // api.mail.send rejects; advance past notBefore and flush
  // expect(sends).toHaveLength(1)
  // expect(sends[0]).toMatchObject({ status: 'failed', lastError: 'boom' })
  // expect(status.failed).toBe(1)

it('the retained row survives a second reconcile', ...)
  // the revision-1 bug: reconcile's finally used to markDone every failed op.
  // trigger reconcile again; expect sends to still have length 1.

it('a failed mail.move is still discarded, as before', ...)
  // enqueue 'mail.move' with no retainOnFailure; after it fails, the row is
  // gone and status.failed returns to 0.

it('queuedDraftIds contains the savedDraftId of a queued send and drops it once sent', ...)

it('retrySend puts a failed send back to pending with attempts reset', ...)
  // after retry, api.mail.send is called a SECOND time (exactly twice total)

it('discardSend removes the row and empties sends', ...)
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd apps/web && npx vitest run lib/offline/provider.test.tsx`
Expected: FAIL — `sends`, `retrySend`, `discardSend` are not on the context.

- [ ] **Step 3: Implement in `apps/web/lib/offline/provider.tsx`**

- Add `[MAIL_SEND_KIND]: mailSendHandler as Handler` to `HANDLERS`.
- `enqueue` forwards `notBefore` and `retainOnFailure` to `outbox.enqueue`.
- In `reconcile`'s failed loop, when `op.retainOnFailure` is true: fire `onFailed` as now, but **skip** `stack.outbox.markDone(op.id)` and **keep** the id in `handledFailedIds` so the callback does not re-fire on the next reconcile.
- Count `pending` as `pending.filter((op) => isUserVisible(op, Date.now())).length`.
- Build `sends` from `outbox.list({ kind: MAIL_SEND_KIND })`, filtered by `isUserVisible`, sorted `createdAt` descending; hold it in state alongside `status` so it refreshes on the same `reconcile` tick.
- `queuedDraftIds` derives from `sends` — the non-null `payload.savedDraftId`s.
- `retrySend(id)` calls `outbox.retry(id)`, removes the id from `handledFailedIds`, then `runner.notify()` and `reconcile()`. `discardSend(id)` calls `outbox.markDone(id)` then `reconcile()`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd apps/web && npx vitest run lib/offline/`
Expected: PASS — including `runner.test.ts` and `outbox.test.ts` unchanged.

- [ ] **Step 5: Check the coverage gate**

Run: `cd apps/web && npx vitest run --coverage`
Expected: `lib/offline/**` stays at or above its configured thresholds (85 lines / 85 functions / 80 branches / 85 statements in `vitest.config.ts`). Add tests for any new uncovered branch rather than lowering the threshold.

- [ ] **Step 6: Commit**

```bash
git add apps/web/lib/offline/provider.tsx apps/web/lib/offline/provider.test.tsx
git commit -m "feat(offline): register mail.send, retain failed sends, expose the queue"
```

---

### Task 5: Shared compose validation

**Files:**
- Create: `apps/web/lib/mail/validateCompose.ts`
- Test: `apps/web/lib/mail/validateCompose.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  ```ts
  export type ComposeField = 'to' | 'subject';
  export interface ComposeValidationError { field: ComposeField; message: string; }

  /** Null when the draft may be sent. Recipients are checked before the
   *  subject, so the first thing the user is told is the first thing missing. */
  export function validateCompose(draft: { to: string[]; subject: string }): ComposeValidationError | null;
  ```

  Exact copy, which the tests assert verbatim:
  - `{ field: 'to', message: 'Please add at least one recipient' }` — unchanged from `ComposeModal.tsx:947`.
  - `{ field: 'subject', message: 'Please add a subject' }`.

- [ ] **Step 1: Write the failing tests**

```ts
it('accepts a draft with a recipient and a subject', ...)        // -> null
it('rejects an empty recipient list before checking the subject', ...)
  // { to: [], subject: '' } -> field 'to'
it('rejects an empty subject', ...)                               // field 'subject'
// Review Focus 1
it('rejects a whitespace-only subject', ...)
  // { to: ['a@b.c'], subject: '   ' } -> field 'subject'
  // and '\t\n ' likewise — the server trims, so these fail server-side today
it('accepts a subject with leading and trailing spaces around real text', ...)
  // '  Budget  ' -> null
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd apps/web && npx vitest run lib/mail/validateCompose.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `validateCompose` in `apps/web/lib/mail/validateCompose.ts`**

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd apps/web && npx vitest run lib/mail/validateCompose.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/lib/mail/validateCompose.ts apps/web/lib/mail/validateCompose.test.ts
git commit -m "feat(mail): one compose validation rule, matching the send DTO"
```

---

### Task 6: Rewire `handleSend` — validate, queue, then close

**Files:**
- Modify: `apps/web/components/mail/ComposeModal.tsx` (`handleSend` :946-996, `handleScheduledSend` :999-1024, the Subject `Input` :1119, the footer error line :1594, `ComposeModalProps` :93-117)
- Test: `apps/web/components/mail/ComposeModal.test.tsx` (extend)

**Interfaces:**
- Consumes: `validateCompose` (Task 5); `useOffline().enqueue`, `EnqueueArgs.notBefore`, `EnqueueArgs.retainOnFailure` (Task 4); `MAIL_SEND_KIND`, `MailSendPayload` (Task 3).
- Produces:
  ```ts
  // ComposeModalProps gains:
  /** Called when a queued send is cancelled during the undo window, or when
   *  an Outbox row is edited. The host reopens a composer from the payload.
   *  Omitted: the op is still cancelled and the draft stays in /Drafts. */
  onRestoreQueued?: (payload: MailSendPayload) => void;

  // module constant
  export const UNDO_WINDOW_MS = 5_000;
  ```

**New `handleSend` order** (replacing the whole body):

```
validateCompose({ to, subject })
  | error -> setError(message); setInvalidField(field); return   (nothing queued, panel open)
  v
build `payload: MailSendPayload` from the SAME expression that builds `payload` today
  v
await enqueue({ kind: MAIL_SEND_KIND, payload,
                idempotencyKey: uuid(),          // fresh per send — see Review Focus 2
                maxAttempts: 1,
                retainOnFailure: true,
                notBefore: Date.now() + UNDO_WINDOW_MS })
  v
onSent?.(); onClose();                            // safe: the payload is durable
  v
toast.message('Sending in 5 seconds…', { action: { label: 'Undo', onClick: cancel } })
```

`cancel` calls `discardSend(id)` and then `onRestoreQueued?.(payload)`. The `undoCancelledRef` / `undoTimerRef` refs and the `setTimeout` that used to carry the send are **deleted** — the runner owns the timing now. The `api.mail.discardDraft(savedDraftId)` call at line 967 is **deleted**; Task 3's handler owns it.

- [ ] **Step 1: Write the failing tests** in `apps/web/components/mail/ComposeModal.test.tsx`

The existing harness mocks `@/lib/api` without the offline provider. Add `vi.mock('@/lib/offline/provider', () => ({ useOffline: () => ({ enqueue: enqueueSpy, discardSend: vi.fn(), sends: [], queuedDraftIds: new Set(), status: { online: true, pending: 0, failed: 0 } }) }))`, and extend the `@/lib/api` mock with `mail.send`, `mail.saveDraft`, `mail.discardDraft`. Keep `renderCompose` and add a variant taking props.

```ts
it('refuses to send with no subject, keeps the panel open and queues nothing', ...)
  // fill To, leave Subject empty, click Send
  // expect(screen.getByText('Please add a subject')).toBeInTheDocument()
  // expect(enqueueSpy).not.toHaveBeenCalled()
  // expect(onClose).not.toHaveBeenCalled()

it('marks the Subject input invalid when the subject is missing', ...)
  // expect(screen.getByPlaceholderText('Subject')).toHaveAttribute('aria-invalid', 'true')
  // and that it clears once a subject is typed

// Review Focus 1
it('refuses a whitespace-only subject', ...)   // type '   ' into Subject

it('enqueues the exact message payload, then closes', ...)
  // assert the ARGUMENT, not just the call:
  // expect(enqueueSpy).toHaveBeenCalledWith(expect.objectContaining({
  //   kind: 'mail.send', maxAttempts: 1, retainOnFailure: true,
  //   payload: expect.objectContaining({
  //     message: expect.objectContaining({ to: ['a@b.c'], subject: 'Budget' }),
  //     savedDraftId: null,
  //   }),
  // }))
  // expect(onClose).toHaveBeenCalled()

it('schedules the send for UNDO_WINDOW_MS in the future', ...)
  // with vi.setSystemTime, assert notBefore === now + 5_000

it('never calls api.mail.send directly from the component', ...)
  // expect(api.mail.send).not.toHaveBeenCalled()

it('does not discard the draft at send time', ...)
  // open with initialDraftZimbraId='d-1', send
  // expect(api.mail.discardDraft).not.toHaveBeenCalled()
  // and payload.savedDraftId === 'd-1'

// Review Focus 2
it('gives two sends from the same draft different idempotency keys', ...)
  // send, reopen, send again with the same initialDraftZimbraId
  // expect(enqueueSpy.mock.calls[0][0].idempotencyKey)
  //   .not.toBe(enqueueSpy.mock.calls[1][0].idempotencyKey)

// Review Focus 3
it('Undo discards the queued op and hands the payload back', ...)
  // invoke the toast action; expect discardSend called with the enqueue's
  // returned id, and onRestoreQueued called with the same payload object.

it('handleScheduledSend applies the same validation', ...)
  // pick a future date with no subject -> 'Please add a subject',
  // api.mail.scheduleMessage not called
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd apps/web && npx vitest run components/mail/ComposeModal.test.tsx`
Expected: FAIL — subject sends today; `enqueue` is never called.

- [ ] **Step 3: Implement the rewire in `apps/web/components/mail/ComposeModal.tsx`**

Add `const [invalidField, setInvalidField] = useState<ComposeField | null>(null)`, cleared in the `onChange` of the offending field. Pass `aria-invalid={invalidField === 'subject'}` to the Subject `Input` at :1119 and keep the existing footer `error` paragraph at :1594 as the message surface. Apply `validateCompose` at the top of both `handleSend` and `handleScheduledSend`, replacing the current `to.length === 0` checks.

**Toast copy.** Keep `'Sending in 5 seconds…'` — it is still accurate, and the
runner now genuinely waits that long rather than the component faking it. The
`Undo` action now *cancels* a queued send rather than *delaying* an imminent
one; the label stays `Undo` because that is what it does from the user's side.
The footer hint at `:1596` ("5s undo window") stays as it is.

Review Focus 3 — Undo after the op went `running`: `discardSend` resolves to `markDone`, which deletes the row. If the runner already started it, the in-flight request completes and `markDone` on an absent row is a no-op in Dexie, so no second send occurs and nothing is resurrected. Do not add cancellation beyond this; the test asserts `api.mail.send` is called at most once.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd apps/web && npx vitest run components/mail/ && npx tsc --noEmit`
Expected: PASS, tsc clean.

- [ ] **Step 5: Commit**

```bash
git add apps/web/components/mail/ComposeModal.tsx apps/web/components/mail/ComposeModal.test.tsx
git commit -m "fix(compose): validate and queue before the panel closes"
```

---

### Task 7: Attachments in the queue — verify, then decide

**Files:**
- Test: `apps/web/lib/offline/attachmentRoundTrip.test.ts` (create)
- Modify (only if the round-trip fails): `apps/web/components/mail/ComposeModal.tsx`, `apps/web/lib/offline/mailSend.ts`

**Interfaces:**
- Consumes: `OfflineDB` (Task 1), `MailSendPayload` (Task 3).
- Produces: nothing new if the round-trip holds.

The design flags this explicitly: *"`File` is structured-cloneable in principle — verify, do not assume. If it does not hold, sends with attachments must be refused from the queue rather than silently losing the files."* This task resolves that, and it is the one place the plan leaves a branch — gated on an empirical result, not on taste.

- [ ] **Step 1: Write the round-trip test**

```ts
it('a File survives a write/read cycle through the outbox table', async () => {
  const db = new OfflineDB(`att-${crypto.randomUUID()}`);
  await db.open();
  const file = new File([new Uint8Array([1, 2, 3])], 'memo.pdf', { type: 'application/pdf' });
  await db.outbox.add({ /* …a minimal OutboxOp with payload.attachments: [file] */ });
  const back = (await db.outbox.get(id))!.payload as MailSendPayload;
  expect(back.attachments[0]).toBeInstanceOf(File);
  expect(back.attachments[0].name).toBe('memo.pdf');
  expect(back.attachments[0].type).toBe('application/pdf');
  expect(new Uint8Array(await back.attachments[0].arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
});
```

- [ ] **Step 2: Run it**

Run: `cd apps/web && npx vitest run lib/offline/attachmentRoundTrip.test.ts`

- [ ] **Step 3: Confirm the same holds in a real browser**

`fake-indexeddb` is not Chrome. Open the app, attach a small file, send against a stopped API, reload, and inspect the op in DevTools > Application > IndexedDB > `offline-mail-<userId>` > `outbox`. Record the result in the commit message.

- [ ] **Step 4a: If the round-trip holds — no code change.** Keep the test as a regression guard and go to Step 5.

- [ ] **Step 4b: If it does not hold — refuse attachments from the queue.** In `handleSend`, when `attachments.length > 0`, send inline (`await api.mail.sendWithFiles(...)` with the panel still open and a spinner) instead of enqueueing, so the files are never written to IndexedDB. A failure then surfaces as an inline error in the open composer — worse than the Outbox, but it does not lose the files. Add a test asserting `enqueue` is not called when attachments are present.

- [ ] **Step 5: Commit**

```bash
git add apps/web/lib/offline/attachmentRoundTrip.test.ts
git commit -m "test(offline): File attachments survive the outbox round-trip"
```

---

### Task 8: The `/Outbox` view

**Files:**
- Create: `apps/web/components/mail/OutboxList.tsx`
- Test: `apps/web/components/mail/OutboxList.test.tsx`

**Interfaces:**
- Consumes: `QueuedSend`, `useOffline().sends`, `retrySend`, `discardSend` (Task 4); `MailSendPayload` (Task 3).
- Produces:
  ```ts
  /** The sentinel the sidebar and the mail page agree on. Deliberately not a
   *  folder id: it must never reach api.mail.getMessages. */
  export const OUTBOX_VIEW_ID = '__outbox__';

  export default function OutboxList(props: {
    onEdit: (payload: MailSendPayload) => void;
  }): JSX.Element;
  ```

A dedicated component rather than `MailList` with disabled props: every row affordance in `MailList` (selection, swipe, context menu, star) acts on a provider message id that does not exist for a queued op.

- [ ] **Step 1: Write the failing tests** in `apps/web/components/mail/OutboxList.test.tsx`, mocking `@/lib/offline/provider`.

```ts
it('shows one row per queued send, newest first, naming the addressee', ...)
  // the row leads with payload.message.to, per SENT_LIKE_FOLDER_PATHS

it('shows the failure reason on a failed row', ...)
  // screen.getByText('Session expired — sign in and retry')

it('labels a due-but-unsent row as sending rather than failed', ...)

it('Retry calls retrySend with the op id', ...)
it('Discard calls discardSend with the op id', ...)
it('Edit hands the payload to onEdit and discards the op', ...)
  // expect(onEdit).toHaveBeenCalledWith(sends[0].payload)
  // expect(discardSend).toHaveBeenCalledWith(sends[0].id)

it('renders an empty state when there is nothing queued', ...)

it('offers no checkbox, star or context menu', ...)
  // expect(container.querySelector('input[type=checkbox]')).toBeNull()
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd apps/web && npx vitest run components/mail/OutboxList.test.tsx`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `OutboxList`**

Rows read `useOffline().sends`. Each shows: the addressee list, the subject, the relative time from `createdAt`, a status line (`lastError` when failed, "Sending…" otherwise), and three buttons — **Retry** (failed only), **Edit**, **Discard**. Match the visual language of `MailList`'s rows; do not import `MailRow`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd apps/web && npx vitest run components/mail/OutboxList.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/components/mail/OutboxList.tsx apps/web/components/mail/OutboxList.test.tsx
git commit -m "feat(mail): an Outbox view for queued and failed sends"
```

---

### Task 9: Sidebar entry, routing, and draft suppression

**Files:**
- Modify: `apps/web/components/layout/Sidebar.tsx` (`SYSTEM_FOLDERS` :105, `systemFolders` :492, the system-folder map :628)
- Modify: `apps/web/app/(app)/mail/page.tsx` (`activeFolderId` :88, `triageFilteredMessages` :275, the two `onFolderSelect` props :1428 and :1443, the `MailList` render :1674, `ComposeModal` :1832)
- Modify: `apps/web/components/mail/ThreadView.tsx` (`inlineComposer` :441-455)
- Test: `apps/web/components/layout/Sidebar.test.tsx` (extend)

**Interfaces:**
- Consumes: `OUTBOX_VIEW_ID`, `OutboxList` (Task 8); `useOffline().sends`, `queuedDraftIds` (Task 4); `onRestoreQueued` (Task 6).
- Produces: nothing for later tasks.

- [ ] **Step 1: Write the failing tests** in `apps/web/components/layout/Sidebar.test.tsx`. The file's `useOffline` mock currently returns only `status` — extend it with `sends` and `queuedDraftIds`.

```ts
it('hides Outbox when nothing is queued', ...)
  // expect(screen.queryByText('Outbox')).toBeNull()

it('shows Outbox with a failed count once a send has failed', ...)
  // sends: [{ status: 'failed', ... }] -> getByText('Outbox'), badge '1'

it('shows Outbox without a count while a send is merely in flight', ...)
  // sends: [{ status: 'pending' }] -> visible, no failure badge

it('selects the Outbox sentinel rather than a folder id', ...)
  // click -> expect(onFolderSelect).toHaveBeenCalledWith('__outbox__')
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd apps/web && npx vitest run components/layout/Sidebar.test.tsx`
Expected: FAIL — no Outbox row.

- [ ] **Step 3: Implement**

**Sidebar:** render the Outbox `NavItem` immediately after Drafts, outside the `SYSTEM_FOLDERS.map` so it never picks up the `synced?.id ?? sf.id` resolution at :492 — that line is exactly what would turn the sentinel into a provider id. Gate it on `sends.length > 0`. Badge = the failed count, styled with the destructive tone rather than the neutral unread tone; omit the badge when the count is 0. Use `Send`/`Clock`-family iconography consistent with the existing rows.

**Mail page:**
- Add `const [outboxOpen, setOutboxOpen] = useState(false)`.
- Both `onFolderSelect` handlers (:1428, :1443) become: `if (id === OUTBOX_VIEW_ID) { setOutboxOpen(true); return; } setOutboxOpen(false); setActiveFolderId(id);` — `activeFolderId` is never set to the sentinel, so `useInfiniteQuery(['messages', activeFolderId])` never fires for it.
- Pass `activeFolderId={outboxOpen ? OUTBOX_VIEW_ID : activeFolderId}` to both `Sidebar`s so the row highlights.
- Render `<OutboxList onEdit={restoreQueued} />` in place of the `MailList` block when `outboxOpen`.
- `triageFilteredMessages` additionally filters out rows whose `zimbraId` is in `queuedDraftIds` (D11).
- Add `const restoreQueued = (payload: MailSendPayload) => { setComposeDraftProps({ zimbraId: payload.savedDraftId ?? '', to: payload.message.to, cc: payload.message.cc ?? [], bcc: payload.message.bcc ?? [], subject: payload.message.subject, body: payload.message.body }); setComposeMode(payload.compose.mode); setOutboxOpen(false); setComposeOpen(true); }` and pass it as `onRestoreQueued` to `ComposeModal` at :1832 and as `onEdit` to `OutboxList`.

**ThreadView:** pass `onRestoreQueued={(p) => setInlineReply({ mode: inlineReply.mode, target: inlineReply.target, initialBody: p.message.body })}` to the inline `ComposeModal` at :445. The inline composer has no To/Cc/Subject inputs, so only the body is restored there; that is the existing shape of the inline reply, not a new limitation.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd apps/web && npx vitest run && npx tsc --noEmit`
Expected: PASS across the whole web suite, tsc clean.

- [ ] **Step 5: Commit**

```bash
git add apps/web/components/layout/Sidebar.tsx apps/web/components/layout/Sidebar.test.tsx "apps/web/app/(app)/mail/page.tsx" apps/web/components/mail/ThreadView.tsx
git commit -m "feat(mail): Outbox in the sidebar, its own view, and no duplicate draft"
```

---

### Task 10: Split the composer on its container

**Files:**
- Modify: `apps/web/components/mail/ComposeModal.tsx` (the body wrapper :1154-1155, the editor wrapper :1378-1385, the AI `<aside>` :1386-1397, its closing at :1551-1553)
- Test: `apps/web/components/mail/ComposeModal.test.tsx` (extend)

**Interfaces:**
- Consumes: nothing.
- Produces: nothing.

jsdom does not compute container queries, so these tests assert the **class contract** — which is how `ComposeModal.test.tsx` already tests the phone sheet at :44-52. The real threshold is verified by measurement in Task 12.

- [ ] **Step 1: Write the failing tests**

```ts
it('declares a container on the composer body', ...)
  // the wrapper carries '@container'

it('lays the draft and the AI panel out as two columns above 760px', ...)
  // the grid carries '@[760px]:grid-cols-[1fr_320px]' and 'gap-3'

it('no longer positions the AI panel as an overlay over the editor', ...)
  // the aside's className contains neither 'sm:absolute' nor 'sm:w-[340px]'

it('keeps the phone bottom sheet as the narrow-container treatment', ...)
  // the aside still carries 'fixed inset-x-0 bottom-0' below the threshold
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd apps/web && npx vitest run components/mail/ComposeModal.test.tsx`
Expected: FAIL — `sm:absolute` is still present.

- [ ] **Step 3: Implement**

Put `@container` on the inner body wrapper at :1155 (`px-5 py-4 flex flex-col`), inside the modal padding, so the query measures the space the split actually receives. Turn that wrapper's content area into `grid grid-cols-1 @[760px]:grid-cols-[1fr_320px] gap-3`, with the toolbar/editor/quote column first and the `<aside>` second. **Move the `<aside>` out of the editor's `relative` wrapper at :1379** — it is a grid sibling now, not an overlay.

Delete `'sm:absolute sm:top-2 sm:right-2 sm:bottom-auto sm:inset-x-auto sm:w-[340px] sm:max-h-[60vh] sm:rounded-b-xl'` from the aside's class list and replace it with the container-query form: the bottom-sheet classes stay as the default, and `@[760px]:` variants return it to the flow (`@[760px]:static @[760px]:max-h-none @[760px]:rounded-xl`). Keep the `translate-x-[120%]` / `opacity-0` hidden state and the `aria-hidden={!rewriteOpen}` binding exactly as they are.

Tailwind v4 provides `@container` and `@[760px]:` without a plugin; no config change is needed.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd apps/web && npx vitest run components/mail/ComposeModal.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/components/mail/ComposeModal.tsx apps/web/components/mail/ComposeModal.test.tsx
git commit -m "feat(compose): the AI panel sits beside the draft, not on top of it"
```

---

### Task 11: Widths, and one control instead of eight

**Files:**
- Modify: `apps/web/components/mail/ComposeModal.tsx` (modal classes :1060-1061, the intent and length pill groups :1430-1492)
- Modify: `apps/web/app/(app)/mail/page.tsx:80` (`defaultWidth: 370` → `300`)
- Test: `apps/web/components/mail/ComposeModal.test.tsx` (extend)

**Interfaces:**
- Consumes: nothing.
- Produces: nothing.

- [ ] **Step 1: Write the failing tests**

```ts
it('widens the floating modal on laptop and desktop viewports', ...)
  // root.className contains 'sm:w-[680px]', 'lg:w-[920px]',
  // '[@media(min-width:1440px)]:w-[1040px]' and 'max-w-[calc(100vw-2rem)]'

it('keeps the full-screen sheet below sm', ...)   // existing test must still pass

it('hides the intent and length pills behind a single control by default', ...)
  // with aiAction 'suggest': queryByText('Acknowledge') is null,
  // and a control named /options/i is present

it('reveals the pills when that control is pressed', ...)
  // click -> getByText('Acknowledge'), getByText('Brief')

it('still runs a suggestion when an intent pill is chosen after revealing', ...)
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd apps/web && npx vitest run components/mail/ComposeModal.test.tsx`
Expected: FAIL — flat 680px; pills always rendered.

- [ ] **Step 3: Implement**

Replace the two `sm:w-[680px]` occurrences at :1060 and :1061 with the width ladder above. Apply it to the non-minimised branch; the minimised pill at :1060 keeps `sm:w-[680px]` — a collapsed title bar gains nothing from 1040px.

Add `const [aiOptionsOpen, setAiOptionsOpen] = useState(false)` and wrap the "Respond with" and "Length" groups (:1430-1492) in `{aiOptionsOpen && (…)}`, with a small toggle in the panel header row at :1403 beside the title. Leave `replyIntent` / `replyLength` state and the `handleSuggestReply` calls untouched — only their visibility changes.

Change `defaultWidth: 370` to `300` at `apps/web/app/(app)/mail/page.tsx:80`.

> **Note for whoever reviews this live.** `useResizable` reads `ui.store`'s persisted `panelWidths['mailList']` and only falls back to `defaultWidth`. An existing user — including the reviewer — keeps 370 and will **not** see inline replies split until they double-click the seam to reset it. Applying the new default to existing users needs a one-time migration of the stored value; the design flagged that and left it undecided, and it is deliberately not in this plan.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd apps/web && npx vitest run && npx tsc --noEmit`
Expected: PASS across the whole web suite, tsc clean.

- [ ] **Step 5: Commit**

```bash
git add apps/web/components/mail/ComposeModal.tsx apps/web/components/mail/ComposeModal.test.tsx "apps/web/app/(app)/mail/page.tsx"
git commit -m "feat(compose): room for the split, and fewer controls above the suggestion"
```

---

### Task 12: Live verification

**Files:** none — this task changes no code. Any defect it finds goes back to the owning task.

**Interfaces:**
- Consumes: everything above.
- Produces: a verification record for the commit log.

The design's own verification list, run against the real app. `apps/api` needs `npx prisma generate` before its first start; the web port must match `FRONTEND_URL` or every call fails CORS (port 3000 is usually the eproc project).

- [ ] **Step 1: Start the stack**

```bash
cd apps/api && npx prisma generate && FRONTEND_URL=http://localhost:3005 npx nest start
cd apps/web && npx next dev -p 3005
```

- [ ] **Step 2: Walk the checklist, recording each outcome**

- [ ] Empty subject → panel stays open, inline error at Subject, nothing enqueued (check IndexedDB).
- [ ] Whitespace-only subject → same.
- [ ] Send with the API stopped → the row appears in `/Outbox` with the reason; the draft still exists; `/Drafts` does **not** also show it.
- [ ] `/Outbox` is absent from the sidebar when the queue is empty, and does **not** appear during the 5s window of a normal send.
- [ ] A failed send is still in `/Outbox` after a full page reload. *(This is the one revision 1 of the design would have failed.)*
- [ ] A failed send is **not** retried automatically — exactly one `POST /mail/send` in the network tab.
- [ ] Retry on an `/Outbox` row sends once; Edit reopens the composer with the text and removes the row; Discard removes it.
- [ ] Undo inside the 5s window reopens the composer and sends nothing.

- [ ] **Step 3: Measure the layout, the way the current state was measured**

At a 1440×900 viewport, with the AI panel open, read the rendered widths from DevTools:
- [ ] Composer container ≥ 900px → the panel sits beside the draft with **zero overlap** (compare the aside's and the editor's bounding rects).
- [ ] Composer container ≈ 600px → the panel stacks below the draft.
- [ ] After resetting the `mailList` seam (double-click) so it takes the new 300 default, an **inline reply inside a thread** splits — this is the case the original 282px overlap was measured in.

- [ ] **Step 4: Record the result**

```bash
git commit --allow-empty -m "verify(compose): live checklist and layout measurements"
```

(Paste the measured numbers into the commit body, as the design did for the current state.)
