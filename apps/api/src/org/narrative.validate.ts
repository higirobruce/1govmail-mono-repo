import {
  MAX_BODY_CHARS, MAX_HEADING_CHARS, shapeBudget,
  type NarrativeSection, type OrgItem,
} from './org.types';

/** Models reliably wrap JSON in prose or a fence. Take the outermost braces
 *  rather than demanding a clean response we will not always get. */
function extractJson(raw: string): unknown {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
}

function flatten(s: string): string {
  return s.replace(/[\r\n\t\x00-\x1F\x7F]+/g, ' ').trim();
}

/** Cut after the last sentence within budget. Falls through to the character
 *  clamp when the text carries no terminator at all. */
function clampBody(body: string, maxSentences: number): string {
  const flat = flatten(body);
  const parts = flat.split(/(?<=[.?!])(?=\s|$)/).filter((p) => p.trim());
  const kept = parts.length > maxSentences
    ? parts.slice(0, maxSentences).join('').trim()
    : flat;
  return kept.length > MAX_BODY_CHARS ? kept.slice(0, MAX_BODY_CHARS) : kept;
}

/**
 * Turns one model response into sections safe to store and render.
 *
 * Every surviving `itemRef` matches an item the server supplied, so the client
 * can resolve each one to a row it already holds — the model can neither emit
 * a URL nor cite something that is not on the page.
 */
export function parseNarrativeSections(raw: string, items: OrgItem[]): NarrativeSection[] {
  const parsed = extractJson(raw) as { sections?: unknown } | null;
  if (!parsed || !Array.isArray(parsed.sections)) return [];

  const known = new Set(items.map((i) => `${i.kind}:${i.id}`));
  const { maxSections, maxSentences } = shapeBudget(items.length);
  const out: NarrativeSection[] = [];

  for (const candidate of parsed.sections) {
    if (out.length >= maxSections) break;
    if (!candidate || typeof candidate !== 'object') continue;

    const c = candidate as { heading?: unknown; body?: unknown; itemRefs?: unknown };
    if (typeof c.heading !== 'string' || typeof c.body !== 'string') continue;
    if (!Array.isArray(c.itemRefs)) continue;

    const refs: string[] = [];
    for (const r of c.itemRefs) {
      if (typeof r !== 'string' || !known.has(r) || refs.includes(r)) continue;
      refs.push(r);
    }
    // A section citing nothing we supplied is unanchored — exactly the
    // invented content the fence and the ref check exist to stop.
    if (refs.length === 0) continue;

    const heading = flatten(c.heading).slice(0, MAX_HEADING_CHARS);
    const body = clampBody(c.body, maxSentences);
    if (!heading || !body) continue;

    out.push({ heading, body, itemRefs: refs });
  }
  return out;
}
