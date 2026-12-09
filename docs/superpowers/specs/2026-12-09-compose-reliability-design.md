# Design: compose reliability — validation, Outbox, and the AI split

Date: 2026-12-09
Status: approved 2026-12-09
Revision: 2 — rewritten after a builder check found three claims in revision 1
that the code does not support. Those corrections are marked **[r1 was wrong]**.

## Intent

Three reported compose bugs, two of which share a cause.

1. Sending with no subject fails *after* the compose panel has already closed.
2. A send that fails has nowhere to go — the message is lost.
3. The AI panel in compose feels congested.

(1) and (2) are one bug seen twice. `handleSend`
(`apps/web/components/mail/ComposeModal.tsx:946`) runs in this order:

```
validate recipients -> close panel -> discard draft -> wait 5s -> send -> toast on failure
```

Every failure therefore arrives after the UI has thrown the message away; the
payload only ever lived in a closure. The server is not wrong —
`send-message.dto.ts:38` has `@IsNotEmpty` on subject and its 400 is correct, it
just arrives too late. **Fixing the subject check alone leaves the hole**: a
dropped VPN or a Zimbra timeout loses the message identically.

**The why:** on a government mail system, a message the user believes they sent
and which silently did not send is worse than an error. Nothing the user typed
should stop existing until it is either sent or durably stored.

## Goals

- Sending without a subject is impossible, and the user learns this **while the
  composer is still open**, next to the field at fault.
- A failed send is recoverable: it lands in an Outbox with the reason, and can be
  retried, edited or discarded.
- The draft is not destroyed until the send actually succeeds.
- The AI suggestion and the draft are readable at the same time, **including in
  a reply inside a thread**, which is where the problem was measured.

## Non-goals

- Server-side send queue. The Outbox stays client-side; cross-device visibility
  is out of scope.
- Changing what the AI produces. Layout only.
- Offline composing as a feature. Queued sends will happen to work offline, but
  that is a consequence, not a goal.

## Anti-goals

- **A send delivered twice.** Two copies to a minister is a distinct failure from
  zero copies, and worse than a send the user must retry by hand.
- **An Outbox that is a toast with extra steps.** If the text cannot be
  recovered and sent, it has not solved the problem.
- **A draft column narrower than today.** Widening is in service of the split; a
  split that makes writing worse is a regression.
- **Auto-resizing the user's panels at compose time.** The four drag seams are
  deliberate. Compose must not move a seam while the user is writing.

## Constraints (verified against the code)

- **The provider is the source of truth.** Zimbra and EWS have no Outbox.
  `/Outbox` is local and must never be synced to or expected from the provider.
- `SENT_LIKE_FOLDER_PATHS` already contains `/Outbox`
  (`packages/shared/src/types/mail.ts:96`), so list rows there already name the
  addressee. Reuse it.
- **The offline stack exists and is mounted**: `lib/offline/outbox.ts`
  (IndexedDB via Dexie — idempotency keys, attempts/maxAttempts, backoff with
  jitter), `runner.ts` (handler registry), `provider.tsx` (mounted in
  `app/(app)/layout.tsx`, registering `mail.move`, `mail.delete`,
  `mail.markRead` and three bulk ops). The Sidebar renders a pending/failed pill
  from `useOffline().status`. **No `mail.send` handler exists and compose never
  enqueues.**
- **[r1 was wrong] Failed ops do not persist.** `provider.tsx:132-143`
  (`reconcile`) iterates `status: 'failed'` ops, calls `onFailed`, then
  `await stack.outbox.markDone(op.id)` in a `finally` — and `markDone`
  **deletes the row**. Nothing ever remains in `failed`. Revision 1's Outbox
  assumed these rows stick around; they do not. See D4.
- **[r1 was wrong] Enqueue cannot be delayed.** `Outbox.enqueue` sets
  `scheduledAt = now`, `EnqueueOptions` has only `maxAttempts` and
  `idempotencyKey`, and `provider.enqueue` calls `stack.runner.notify()`
  immediately. Revision 1's "enqueue, then a 5s window to cancel" would send at
  once. See D2.
- **There is no request idempotency in the API.** Nothing in `apps/api/src`
  implements it, so a retried send is a genuine second delivery. See D3.
- **`api.ts` hijacks every 401.** `apps/web/lib/api.ts:80-88` clears
  `localStorage.auth`, three caches, and calls `window.location.replace('/login')`.
  A background retry would log the user out and navigate away. See D7.
- **The inline composer's width is user-controlled.** It is `relative w-full`
  inside the thread pane: viewport − sidebar − `mailList`
  (`useResizable` key `mailList`, default 370, min 280, max 560). A user can
  swing it 280px on a fixed viewport, so media queries are the wrong tool.
- Tailwind v4 is in use, so `@container` is available; no container queries
  exist in the codebase yet.

## Approaches

**Send flow.** *A — minimal patch* (subject check, keep the optimistic close,
catch into the Outbox): smallest diff, but the message stays un-durable during
the undo window and every future error path must remember to catch.
*B — persist before closing* **(chosen)**: validate, enqueue, then close, so "a
send is never lost" follows from the ordering rather than from catch blocks.
*C — server-side queue*: rejected by the user.

**Outbox scope.** Client-side, reusing the IndexedDB queue **(chosen)**.
Accepted trade: per-browser. A failed send is not visible from another device,
will not retry with every tab closed, and is lost if site data is cleared.

**AI layout.** Measured in the running app (reply composer, 1440×900): editor
140px tall, AI panel 157px tall and 323px rendered (declared `sm:w-[340px]`),
overlapping the 698px editor by 282px — 40% of its width.
*1 — split the composer* **(chosen)**; *2 — bottom sheet* (becomes the
narrow-container fallback, see D8); *3 — inline diff*, rejected for now as it
needs a TipTap decoration layer. Worth revisiting.

## Decisions

### D1 — Send ordering

```
validate (recipients + subject)
  | invalid -> stay open, inline error at the field, nothing queued
  v
enqueue 'mail.send'  with notBefore = now + 5s   (IndexedDB)
  v
close the panel            <- safe: the message is durable
  v
undo toast (5s) = delete the queued op, reopen the composer with the payload
  v
runner sends when due
  success -> discard the saved draft; message appears in /Sent
  failure -> status 'failed', retained, surfaced in /Outbox   (no retry — D3)
```

The saved draft is discarded **only on success**. Today it is discarded at
`ComposeModal.tsx:967`; that line moves into the handler's success path.

### D2 — The undo window needs a delay in the Outbox **[r1 was wrong]**

`enqueue` gains an optional `notBefore` (absolute ms). `Outbox.enqueue` uses it
for `scheduledAt` instead of `now`, so `peekReady` — which already filters
`['pending', 0]…['pending', now]` — will not pick the op up until it is due. No
change to the runner.

Consequence to handle: a not-yet-due send would otherwise count in
`status.pending` and make the sidebar pill and `/Outbox` appear during *every*
normal send. **Not-yet-due ops are excluded from the pending count and from the
`/Outbox` view.** Only ops that are due, running, or failed are user-visible.

*My call, not the user's:* `notBefore` is added to the shared Outbox rather than
a send-only mechanism, because `scheduledAt` already exists and this is the
smaller change.

### D3 — Sends are at-most-once. No automatic retry. **(user's call)**

There is no idempotency key in the API, so a retried send after a timeout is a
real second delivery. `mail.send` is enqueued with **`maxAttempts: 1`**: the
first failure sets `status: 'failed'` with `lastError`, and the message waits in
`/Outbox` for a retry the user chooses.

This deletes revision 1's transient/permanent classification as a *retry*
mechanism — nothing is retried automatically, so nothing needs classifying to
prevent it. The status code is still carried through so `/Outbox` can show a
useful reason ("No subject" reads better than "Request failed"). The builder
should carry the status rather than pattern-matching message strings.

The six existing handlers keep their current backoff behaviour. This decision is
about sends only.

### D4 — Failed sends must be retained **[r1 was wrong]**

Because `reconcile` deletes every failed op, retention is opt-in per op:
`OutboxOp` gains `retainOnFailure?: boolean`, set by `mail.send` alone.
`reconcile` skips its `markDone` for those ops (it still fires `onFailed` once —
the existing `handledFailedIds` guard already prevents repeats).

*My call, not the user's:* scoping retention to sends rather than making it
global. A global change would alter six working handlers — a failed `mail.move`
currently rolls back optimistically and vanishes; it would start leaving a
permanent row and inflating the sidebar pill. Not this change's business.

### D5 — Validation is shared, not duplicated

One helper used by `handleSend` and `handleScheduledSend`. The rule matches the
server: subject non-empty after trim. Blocking, with an inline error at the
Subject field, matching how `to.length === 0` behaves today at line 947. No
"send anyway" override — the server's `@IsNotEmpty` would reject it, so offering
the choice would be a lie.

### D6 — `/Outbox` is a virtual folder, not a folder id

- Added to `SYSTEM_FOLDERS` (`Sidebar.tsx:105`), **shown only when the queue has
  a due or failed op**. An Outbox that is always visible and always empty is
  noise.
- Badge shows the failed count, styled as a problem, not a neutral count.
- Never requested from the provider; never part of folder sync.
- **It is not routed through `activeFolderId`.** `SYSTEM_FOLDERS` entries resolve
  to synced provider ids (`synced?.id ?? sf.id`, `Sidebar.tsx:492`) and
  `mail/page.tsx:106` keys `useInfiniteQuery(['messages', activeFolderId])`
  straight onto `api.mail.getMessages(...)`. A fake `'outbox'` id would fire a
  provider fetch. `/Outbox` is its own view, reading IndexedDB.
- Rows are `OutboxOp`s adapted into `Message` shape (synthetic id, `createdAt`
  as the date, always read, no thread). Selection, swipe actions and the row
  menu are **disabled** there — they act on provider ids that do not exist.
- Each row offers **Retry**, **Edit** and **Discard**. *Edit* reopens the
  composer with the payload and deletes the queued op.

*My call, not the user's:* a separate view rather than special-casing the mail
list, and disabling row affordances rather than making them no-ops.

### D7 — Queued sends must not trigger the global 401 redirect

The `mail.send` handler calls the API through a path that does **not** run the
`window.location.replace('/login')` branch in `api.ts:80`. A 401 marks the op
failed with "Session expired — sign in and retry" and leaves it in `/Outbox`.
The offline DB is keyed `offline-mail-${userId}`, so the op survives the
eventual logout and is there when the same user signs back in.

*My call, not the user's.* Without it, a queued send retried after token expiry
would log the user out from a background task and navigate away mid-view.

### D8 — The split is container-driven, at a 760px threshold **(user's call)**

The composer splits on **its own container width** via `@container`, not a media
query, because the inline composer's width depends on where the user dragged the
`mailList` seam.

- Container ≥ **760px**: split — draft `1fr`, AI panel **320px**, 12px gap.
- Container < 760px: the panel stacks **below** the draft.

This makes approach 2 the graceful degradation of approach 1, and lets the
existing `sm:absolute` overlay branch (line 1395) be **deleted** rather than
extended — the phone bottom-sheet becomes the narrow-container treatment.

The `@container` is declared on the **composer body wrapper**, inside the modal
padding, so the threshold measures the space the split actually gets.

### D9 — Widths **(user's call)**

**Floating modal** — currently a flat `sm:w-[680px]` at every width ≥640px
(lines 1060–1061):

| Viewport | Modal width | Draft column when split |
|---|---|---|
| < 640px | full-screen sheet (unchanged) | stacked |
| ≥ 640px | 680px (unchanged) | stacked |
| ≥ 1024px | 920px | ~560px |
| ≥ 1440px | 1040px | ~680px |

Capped `max-w-[calc(100vw-2rem)]`.

**Message list default narrows 370 → 300** (`mail/page.tsx:80`), so the thread
pane reaches ~779px at a 1440 viewport and inline replies clear the 760
threshold. Draft column lands near 423px (~60 characters) — tighter than ideal,
accepted to deliver the split where the problem was measured.

> **Implementation note the builder must not miss.** `useResizable` persists
> width in `ui.store`, so an existing user keeps 370 and will **not** see the
> split until they double-click the seam to reset. Changing the default only
> affects fresh state. If this should apply to existing users, it needs a
> one-time migration of the stored value — flagged, not decided.

**The inline composer is not otherwise widened.** It cannot be without moving a
seam the user set.

### D10 — AI entry points

Four currently sit above one composer: `Summarize`, `Draft doc`, `Ask` in the
thread header plus `AI` in the toolbar. `Summarize`, `Ask` and `Draft doc` act
on the **thread** and stay there. The composer keeps exactly one: the toolbar
`AI` button.

The intent pills (Auto / Acknowledge / Accept / Decline / Ask for info) and
length pills (Brief / Standard / Detailed) move **behind a control in the panel
header**. Eight controls above a two-line suggestion is the densest part of the
screen and the default path never touches them.

### D11 — One draft, not two

Between enqueue and success a message would exist both as a provider row in
`/Drafts` and a local row in `/Outbox`, and the user could open the draft and
press Send again — the duplicate D3 exists to prevent.

The `mail.send` payload carries `savedDraftId`. While a send is queued or failed
for that id, the `/Drafts` row is **suppressed from the list**. *Edit* in
`/Outbox` reattaches to the same `savedDraftId` rather than creating a second
draft; autosave at `ComposeModal.tsx:626` already writes to that id.

*My call, not the user's.*

## What's left to the builder

- Exact `MailSendPayload` shape, beside the existing `MailMovePayload` etc.
- Whether `File` attachments survive a reload inside IndexedDB. `File` is
  structured-cloneable in principle — **verify, do not assume**. If it does not
  hold, sends with attachments must be refused from the queue rather than
  silently losing the files.
- The undo toast's copy ("Sending in 5 seconds…" is still roughly true, but
  "Undo" now cancels rather than delays).
- Whether `/Outbox` lives at its own route or as a mode of the mail page.
- Test coverage: the weak-test rule applies — assert the **arguments** the
  enqueue and the handler receive, not merely that they were called.

## Verification

- Empty subject: panel stays open, inline error, nothing enqueued.
- Send against a stopped API: lands in `/Outbox` with the reason; the draft
  still exists; `/Drafts` does not also show it.
- `/Outbox` is absent from the sidebar when the queue is empty, and does **not**
  appear during the 5s undo window of a normal send.
- A failed send is still in `/Outbox` after a page reload. (This is the one
  revision 1 would have failed.)
- A failed send is **not** retried automatically — exactly one attempt.
- Measure, as the current state was measured: at container 900px the panel sits
  beside the draft with zero overlap; at 600px it stacks. Confirm the inline
  reply splits at a 1440 viewport once `mailList` is at 300.
