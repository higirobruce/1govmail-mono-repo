# Org digest narrative — open follow-ups

Left open when the plan merged (2026-10-07, commits 0daefd1..09699f5).
The final review's merge verdict was: merge after two fixes, both applied.

## Important, from the final review — scheduled, not blocking

1. **A model outage paints the whole list twice.** The deterministic fallback
   cites *every* item, and the client renders every citation, so an outage on a
   38-item window renders 76 rows. Interacts with the duplication question below.
2. **An outage makes every /org load a 20s blocked request.** Floor 5->1 plus no
   negative cache, no in-flight de-duplication and a 20s inline model timeout means
   each reader waits the full timeout and holds a GPU slot while doing so.
3. **The contract bounds what can be *cited*, not what can be *asserted*.**
   orgVisible defaults true; promptCore.ts's own header records that fencing
   measurably fails on small local models; detectInjectionAttempt is never called
   on this path; and generatedAt is written but never read, so there is no TTL and
   a bad institution-wide generation cannot be revoked short of a DB delete.

## Product decision outstanding

Cited items currently render twice — once under their narrative theme, once in the
Ahead/Concluded lane. The approved mockup showed items under headings with no
separate lanes. Bruce's call.

## Deferred minors carried from the task reviews

- Task 1: minor (deferred): sentence regex splits on "Mr." style abbreviations — more aggressive truncation than a human expects, not a spec violation.
- Task 1: minor (deferred): extractJson takes outermost braces, so a model preamble containing a literal { or } makes JSON.parse fail → [] → fallback. Fails closed, never open; reviewer confirmed no input makes it succeed with wrong content.
- Task 1: minor (deferred): brief said "11 tests", actual 15 (it.each expansion) — brief arithmetic, not a defect.
- Task 2: minor (deferred): the "never includes a title" test passes trivially against almost any impl — narrow by design, not broader coverage.
- Task 2: minor (deferred): "gathering" is odd wording for a document item; fallback calls every item kind a gathering. Cosmetic, for final-review triage.
- Task 3: minor (deferred): sanitizeTitle clamps at 120 chars, so two titles identical for their first 120 chars still share a hash — pre-existing, predates this plan; a rename beyond char 120 would not regenerate. For final-review triage.
- Task 4: minor (deferred): corrupt-row warn lives only inside the catch, so rows parsing to "null"/"[]"/"{}"/"42" regenerate silently — one line to move it onto the fall-through.
- Task 4: minor (deferred): `parsed as NarrativeSection[]` is an unchecked cast; the model path is validated but the cache path trusts shape. Unreachable today.
- Task 4: minor (deferred): `toContain('1 item')` also matches "1 items", so it does not pin the fallback's singular.
- Task 4: minor (deferred): the refs assertion uses a single-item fixture, so it cannot distinguish "all refs" from "the first ref" (inherited from the brief).
- Task 4: minor (deferred): the self-heal is not asserted — nothing proves the stale prose row is overwritten, which is what stops the warn repeating forever.
- Task 4: minor (deferred): `response_format: {type:'json_object'}` exists in ChatRequestDto and is unused; would cut the fallback rate. Deliberate for now since extractJson tolerates prose-wrapped JSON.
- Task 4: minor (deferred): the throw path fires TWO warns ('generation failed' then 'produced no valid sections'), so a bare toHaveBeenCalled() would still pass if only the catch-block warn were deleted. The 'generation failed' line is not pinned in isolation.
- Task 4: minor (deferred): warn.mockRestore() is the last statement in each test body, not an afterEach — if the preceding expect throws, the global Logger.prototype spy leaks into later tests in the file and makes order significant exactly when the suite is already failing. Harden with afterEach(() => jest.restoreAllMocks()).
