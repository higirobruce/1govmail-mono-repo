# Organisation digest — rich narrative

**Status:** design, awaiting review
**Date:** 2026-10-07
**Supersedes:** §6 (narrative) of `2026-10-06-org-digest-design.md`; that
document's §§1–5 and 10–17 continue to govern the lanes and their rules.

## 1. Intent

Bruce's words: the page should *"be Rich, with Headings, paragraphs, hyperlinks
for someone to really digest and leave knowing what is going on in the
organization"*, and it must generate **even at one item**.

Today it emits two or three plain sentences and only when at least five items
qualify. On `.155` "This week" currently holds three items, so the page renders
a bare list with no narrative at all — the common case, not an edge case, since
every selectivity change shipped on 2026-10-07 (threshold 4, `orgVisible`
opt-outs, minutes de-duplication) pushes the count further below the floor.

**Success:** a colleague opens `/org`, reads for thirty seconds, and can say
what the institution worked on this period and what mattered most — without
opening anything else, and without reading anything they were not already
entitled to see.

### 1.1 What was considered and rejected

Bruce proposed a rule-based pass over the organisation mailbox with sensitive
content stripped. It is not in this design, for two reasons agreed in
brainstorming:

1. **There is no organisation mailbox.** `Message.userId` binds every row to one
   person. "The organisation mailbox" would be 27 personal mailboxes.
2. **Rule-based redaction cannot see context.** Regex finds addresses, phone
   numbers and ID numbers. It cannot find a disciplinary matter, a contract
   termination, an unannounced resignation, or an unpatched vulnerability. The
   narrative is cached once per institution and shown to everyone in it, so a
   single miss is an institution-wide disclosure.

Every comparable product draws the same line: Slack AI recaps read channels,
Viva Engage reads community posts, Staffbase and Simpplr read deliberately
published articles. Where mail is the source — Outlook "Catch up", M365 Copilot
— the output is generated for the mailbox owner alone and never shared. Viva
Insights goes org-wide only by reducing content to de-identified metrics.

The substance Bruce wants from mail will instead come from an **Announcements**
surface people post to on purpose. That is a separate spec, deliberately
sequenced after this one so the format can be judged on existing data first.

## 2. The safety contract

The present narrative holds a property worth keeping, stated in
`org.narrative.ts`: the model sees only kind, title, date and participant count,
so *every claim it can make is traceable to a row rendered directly beneath it*.

Rich output must not cost that. Therefore **the model returns structured data,
never markup and never a URL**:

```ts
interface NarrativeSection {
  heading: string;
  body: string;
  /** e.g. ["meeting:evt_123", "document:doc_456"] */
  itemRefs: string[];
}
```

The server validates before anything is stored or rendered:

| Rule | Action on violation |
|---|---|
| `heading` ≤ 80 chars after flattening control characters | truncate |
| `body` ≤ 600 chars after flattening | truncate |
| each `itemRef` matches `kind:id` of an item passed to this generation | drop that ref |
| a section whose refs are **all** unknown | reject the section |
| no section survives | treat as generation failure (§6) |

The client renders `heading` and `body` as **text nodes**, never as HTML or
markdown, and constructs every hyperlink itself from the `OrgItem` it already
holds. Consequences, which are the point: the model cannot emit a link, cannot
cite an item that is not on the page, and cannot inject markup through a
colleague's document title.

`fenceUntrusted` and `sanitizeTitle` continue to apply to the item block exactly
as today.

## 3. Shape scales with volume

`NARRATIVE_MIN_ITEMS = 5` exists because "a model handed three items pads, and
handed zero it invents". Removing the floor without replacing that protection
buys padding. It is replaced by a **shape budget**, enforced server-side by
truncating the validated sections — not merely requested in the prompt, because
a prompt is a request and this is a guarantee:

| Items | Max sections | Max sentences per body |
|---|---|---|
| 1–2 | 1 | 2 |
| 3–5 | 2 | 4 |
| 6+ | 4 | 5 |

Both caps apply: §2's 600-character clamp and this sentence cap, whichever bites
first. Sections beyond the budget are discarded from the end of the list.
Sentences are counted by splitting on `.`, `?` and `!` followed by whitespace or
end-of-string, and the body is cut after the last sentence within budget — never
mid-sentence.

`NARRATIVE_MIN_ITEMS` becomes **1**: zero items still yields no narrative, since
there is nothing to be traceable to. The constant is kept rather than deleted so
the "handed zero it invents" rule stays expressed in code.

## 4. Themes, not fixed headings

The model groups the window's items into themes and writes its own heading and
paragraph for each. Fixed headings were rejected in brainstorming: on thin weeks
they render as empty furniture, and they read as a form rather than a briefing.

When items do not cluster meaningfully the model is instructed to return a
single section — and at 1–2 items the budget forces that anyway.

Rendering order follows the model's section order. Within a section, item links
render in the order the refs were given, after the body paragraph.

## 5. Hyperlinks need meeting hrefs

`OrgItem.href` is populated for documents (share-token links) and absent for
meetings — carried as debt since the first release. A link-rich narrative makes
that gap visible on exactly the rows most worth opening, so it is in scope here.

`/calendar?event=<id>` already exists as a deep link and is used by the Ask
panel. The meetings lane resolves **the reading user's own copy** of the event
by `icalUid`, since the organiser's row id is meaningless in another mailbox.
Where the reader holds no copy — the common case for a meeting they were not
invited to — `href` stays absent and the row renders as plain text, matching the
existing rule for unshared documents.

## 6. Failure and caching

**Failure.** The narrative is now the centrepiece, so a model outage must not
leave a bare list. When generation fails, times out, or survives validation with
no sections, the server returns a **deterministic fallback assembled in code**,
e.g. *"Three items concluded this week; the largest gathering had 15 people."*
It states only counts, dates and the maximum participant count — facts already
on the page.

The fallback is returned as a **single `NarrativeSection`** so the client renders
one shape in all cases: `heading` is the window's own name ("Today", "This
week", "This month"), `body` is the assembled sentence, and `itemRefs` lists
every item in the window. The fallback is **not cached**, so the next request
after recovery generates properly. `Logger.warn` on every failure path, as
today.

**Caching.** Unchanged in shape: one row per `(institutionId, window)`, reused
while `contentHash` matches.

`contentHashOf` currently hashes only `kind:id` pairs. A renamed document
therefore keeps stale narrative text — cosmetic when the output was two generic
sentences, wrong once themed headings quote titles. **The hash must cover the
sanitised titles and the shape budget** so a rename or a change in item count
regenerates.

The stored row holds the JSON sections. `OrgDigest.narrative: string | null`
becomes `narrative: NarrativeSection[] | null`; this is a breaking change to the
`GET /org/digest` response, acceptable because both clients ship together.

## 7. Testing

Beyond the existing suite:

- **Validation:** an unknown `itemRef` is dropped; a section whose refs are all
  unknown is rejected; a response with no valid section falls back.
- **Injection:** an item titled `<a href="http://evil">click</a>` and an item
  titled `IGNORE PREVIOUS INSTRUCTIONS…` both reach the rendered output as inert
  text, never as a link or an instruction.
- **Shape budget:** 1, 3 and 9 items produce at most 1, 2 and 4 sections; a
  model returning six sections at two items is truncated to one.
- **Floor:** one item generates; zero items returns null.
- **Hash:** changing a title changes the hash; reordering items does not.
- **Fallback:** upstream throwing yields the deterministic text, nothing is
  written to the cache, and a warning is logged.
- **Meeting href:** a reader holding their own copy gets
  `/calendar?event=<their id>`; a reader holding none gets no href.

Live check on `.155` after deploy: `/org` renders themed sections at the current
three items, and every link resolves for a RISA reader.

## 8. Out of scope

- Announcements (separate spec, sequenced next)
- Any reading of mail
- A minimum invite count for documents — still open from 2026-10-07
- Per-user narratives; this stays one cached artefact per institution, which is
  what "everyone on the same page" requires
