// @vitest-environment node
// Pure fs/regex over the page source — no DOM, and node gives import.meta.url a
// file:// scheme so the path resolves from THIS file rather than the cwd.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

/**
 * A source-level contract, not a behavioural test.
 *
 * The invariant is: every path that can open a message reads ONE suppressed
 * list. It was broken once already — the lists rendered by MailList were
 * draft-suppressed while j/k navigation walked the raw `messages`/`searchResults`
 * arrays, so the keyboard would happily open a draft whose send was already
 * queued and let the user send it a second time. That is the duplicate delivery
 * the whole Outbox design exists to prevent.
 *
 * mail/page.tsx is ~1,950 lines with a dozen stores, queries and panels and has
 * no render harness, so there is no way to assert this by driving the page.
 * Asserting it against the source is worth more than asserting nothing: it fails
 * loudly the moment the two are derived separately again.
 */
const src = readFileSync(fileURLToPath(new URL('./page.tsx', import.meta.url)), 'utf8');

/**
 * The whole right-hand side of `const <name> = …;` — scanned to the semicolon
 * at bracket depth 0, so a multi-statement useMemo body is captured in full
 * rather than truncated at its first statement.
 */
function declarationOf(name: string): string | undefined {
  const prefix = `const ${name} = `;
  const start = src.indexOf(prefix);
  if (start === -1) return undefined;
  const from = start + prefix.length;
  let depth = 0;
  let i = from;
  for (; i < src.length; i++) {
    const c = src[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ';' && depth === 0) break;
  }
  return src.slice(from, i).replace(/\s+/g, ' ').trim();
}

describe('mail page — one list of rows the user can reach', () => {
  it('derives keyboard navigation from the suppressed lists, not the raw ones', () => {
    expect(declarationOf('displayedMessages')).toBe(
      'isSearchMode ? visibleSearchResults : triageFilteredMessages',
    );
  });

  it('renders that same list in every MailList, so navigation cannot diverge', () => {
    expect(src.match(/messages=\{[^}]+\}/g)).toEqual([
      'messages={displayedMessages}',
      'messages={displayedMessages}',
    ]);
  });

  it('suppresses queued drafts in both of the lists it chooses between', () => {
    expect(declarationOf('visibleSearchResults')).toContain('suppressQueuedDrafts(searchResults)');
    expect(declarationOf('triageFilteredMessages')).toContain('suppressQueuedDrafts(messages)');
  });
});
