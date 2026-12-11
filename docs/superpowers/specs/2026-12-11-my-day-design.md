# My Day — Design

**Date:** 2026-12-11
**Status:** Draft design, pending review and implementation plan
**Audience:** General staff (not executive-only)

## Purpose

One screen that answers "what does my day look like?" by combining the things the product already knows about the user: today's meetings, mail that needs action, tasks due, commitments (what I owe / what I'm waiting on) and docs that need attention. Every row links to its source and offers one inline action.

## Decisions (settled with the user)

- **First run:** My Day opens as a huge modal the first time the user ever sees it.
- **User choice:** the modal offers a choice to remember — *Always show as a modal* or *Show as a tab (default)*. The choice is stored per user (follows them across devices) and changeable later in Settings.
- **Default view is a tab** (`/today`) in the main navigation, alongside Mail, Calendar and Tasks.
- **Mail source:** existing `MessageCard` rows only. No new extraction is triggered; the card worker backfills as it already does.

## Defaults I chose (flag any you disagree with)

- **Deterministic first, AI optional.** v1 has no model calls. The page works with AI off. An AI headline is a later phase, using the `narrative.fallback.ts` pattern (template fallback).
- **Computed on load**, no scheduler snapshot in v1.
- **"Today" uses the user's time zone**, sent by the client as an IANA name on every request (`?tz=Africa/Kigali`), with the stored value as fallback. No server-time assumption.
- **Per-user data only.**
- **Coverage is always disclosed** ("Showing 8 of 23 mails needing action"), never silently truncated.

## Behaviour: modal vs tab

| State | On login / app open | Nav tab |
|---|---|---|
| `todayIntroSeenAt = null` (first time) | Huge modal opens, with the mode choice | Present |
| `todayMode = 'tab'` (default) | Nothing opens | Present, `/today` |
| `todayMode = 'modal'` | Modal opens once per day (first app open after local midnight) | Present as a "My Day" button that reopens the modal |

- First-time modal footer: **[ Show as a tab (recommended) ]  [ Always open as a modal ]**. Either choice stamps `todayIntroSeenAt` and saves `todayMode`. Dismissing with Esc or X counts as seen and keeps the `tab` default.
- Choosing "tab" from the first-run modal navigates to `/today`.
- In modal mode, the daily auto-open is tracked by `todayLastShownDate` (local date string) so it opens at most once per day; reopening manually is always possible.
- The modal and the tab render the **same `<MyDayView>` component**; only the container differs. This keeps the two modes from drifting.
- The modal is near full-screen (about 90vw x 90vh, max-width 1400px), traps focus, closes on Esc, and is full-screen on mobile.

## Layout

```
┌─ Greeting + date · "3 meetings · 4 need a reply · 2 tasks due" ──────────┐
├─ Timeline (left, wide) ─────────┬─ Needs you (right) ────────────────────┤
│ 09:00 Standup · Join            │ Mail needing action   (cards)          │
│ 11:30 Budget review · minutes ▸ │ Tasks: overdue / due today / reminders │
│ ── free 13:00–15:00 ──          │ I owe · Waiting on  (commitments)      │
│ 15:00 1:1                       │ Docs: commented / shared / edited      │
└─────────────────────────────────┴────────────────────────────────────────┘
```

Each section has a count, a collapse toggle, an empty state ("Nothing due today") and a "View all" link into the relevant app (Mail, Tasks, Docs).

## Architecture

### 1. Data

No existing tables change. One schema addition on `User`:

```prisma
todayMode          String?   // 'tab' | 'modal'; null = never chosen (treated as 'tab')
todayIntroSeenAt   DateTime? // null = show the first-time modal
todayLastShownDate String?   // 'YYYY-MM-DD' in user's tz; gates the daily auto-open in modal mode
timeZone           String?   // IANA name, last seen from the client
```

Stored server-side (not localStorage) so the preference follows the user across web and desktop. Zimbra server prefs are not used because the feature must work for every provider.

### 2. API — new `TodayModule`

`GET /today?tz=<IANA>&date=<YYYY-MM-DD>` (JWT-guarded, `date` defaults to today in `tz`). Runs the queries below in parallel and returns one payload:

```ts
{
  date, tz, generatedAt,
  events:      [{ id, title, startAt, endAt, allDay, location, minutesDocId? }],
  mail:        [{ messageId, conversationId, from, subject, gist, asksOfMe, deadlines,
                  importance, reasons: string[], score }],
  tasks:       { overdue: [], today: [], reminders: [] },
  commitments: { owe: [], waiting: [], resolveHints: [] },
  docs:        [{ id, title, reason: 'commented'|'shared'|'edited'|'favorite', at }],
  coverage:    { mail: { shown, total }, docs: { shown, total } }
}
```

`PATCH /today/prefs` `{ mode?, introSeen?, lastShownDate?, tz? }` updates the four `User` fields.

Source queries:

- **events** — `CalendarService.getEvents` for the user's local day (a provider read-through that also refreshes the `CalendarEvent` cache; the table alone would be empty for users who never opened the calendar). All-day events included; joined to `MeetingMinutes` by `icalUid` + start for the minutes link.
- **mail** — `MessageCard` where `failed = false`, joined to `Message`, excluding snoozed (`SnoozedMessage`), muted (`MutedConversation`) and sender-rule-filtered mail. Candidates: `importance = 'high'` OR non-empty `asksOfMe` OR a deadline within 48h, from roughly the last 7 days and not yet replied to.
- **tasks** — `Task` not `DONE`: `dueDate < start of day` (overdue), within today (today), or `reminderAt` within today.
- **commitments** — `Commitment` with `status = 'open'`, split by `type`; `suggestResolve = true` rows surfaced separately as "reply received — review".
- **docs** — `Document` with new `DocComment`s since the user last opened it, `DocumentInvite` accepted or created in the last 3 days, or recently edited by the user (last 24h). Favorites are a low-priority filler.

### 3. Mail scoring (explainable)

Additive score, highest first, capped at 10 shown:

| Signal | Points |
|---|---|
| `importance = 'high'` | +3 |
| Non-empty `asksOfMe` | +3 |
| Deadline within 48h (parsed from `deadlines[]`) | +2 |
| Unread | +1 |
| Starred | +1 |
| Sender is in the user's contacts | +1 |

`reasons[]` is built from the signals that fired ("asks you to approve", "deadline Fri", "high importance") and shown on each row so the ranking is never a black box. Deadline text is fuzzy; unparsed deadlines are shown but do not score.

### 4. Web

- New route `apps/web/app/(app)/today/page.tsx` rendering `<MyDayView>`.
- New `components/today/` with `MyDayView`, `MyDayModal`, section components, and `TodayTimeline`.
- New `stores/today.store.ts` (data, prefs, modal open state).
- `MyDayModal` is mounted once in `(app)/layout.tsx` and decides whether to auto-open from the prefs table above.
- Sidebar gets a "My Day" entry (tab mode: navigates to `/today`; modal mode: opens the modal).
- Settings gets a "My Day" row: **Show as: Tab / Modal**.
- Inline actions: Join / Open minutes (events), Open / Reply (mail), Mark done / Snooze to tomorrow (tasks), Promote to task / Dismiss (commitments), Open (docs). Reuses existing endpoints; `/today` itself is read-only.

## Edge cases

- **Empty day:** friendly empty state with shortcuts to Compose and New task.
- **Provider without calendar data:** the timeline section shows "Calendar not available" rather than looking like a free day. Needs verification for the EWS provider (open item).
- **Cards not yet extracted:** mail section shows coverage honestly ("Analysis in progress for N recent mails"), not an empty list.
- **Timezone change / travel:** stored `timeZone` updates from the client on each load.
- **AI disabled:** unaffected, because the cards already exist or they don't.
- **Prompt-injection:** card text is model output derived from external mail. It is rendered as plain text, never as HTML.

## Testing

- API: unit tests for the scoring function, the day-boundary logic across time zones (including DST-free Africa/Kigali and a DST zone), and exclusion rules (snoozed, muted, done). Controller tests for auth and `tz` validation.
- Web (vitest): modal auto-open decision table (first time / tab / modal same day / modal next day), choice persistence, section empty states.
- Playwright: first login shows the modal, choosing "tab" lands on `/today`, and a reload does not reopen it.

## Phasing

- **v1:** everything above, deterministic.
- **v2:** AI headline with template fallback, meeting-prep card (linked mail, docs and minutes for the next meeting), docs section refinements.
- **v3:** morning snapshot plus notification, drag a task into a free slot, end-of-day "carry over" prompt.

## Open items

1. EWS smoke check of the events section: deferred, required before release (see plan Task 12).
2. "Replied to" = a `/Sent` message in the same conversation newer than the card's message. Decided: cheap, ship it.
3. Existing users see the first-time modal once after upgrade. Decided.
