import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
// Resolved from the vitest root (apps/web) — jsdom has no file-scheme import.meta.url.
const src = readFileSync(resolve(process.cwd(), 'app/(app)/mail/page.tsx'), 'utf8');

function declarationOf(name: string): string | undefined {
  return src
    .match(new RegExp(`const ${name} = ([^;]+);`))?.[1]
    .replace(/\s+/g, ' ')
    .trim();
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
