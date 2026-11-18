import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent, within } from '@testing-library/react';
import { OrgDigest } from './OrgDigest';
import { api } from '@/lib/api';

vi.mock('@/lib/api', () => ({
  api: { org: { digest: vi.fn() } },
}));
const digest = api.org.digest as unknown as ReturnType<typeof vi.fn>;

const sections = [
  { heading: 'Readiness', body: 'A review happened.', itemRefs: ['meeting:e1'] },
  { heading: 'Procurement', body: 'A plan was filed.', itemRefs: ['document:d1'] },
];

const payload = (over: Partial<any> = {}) => ({
  window: 'week',
  institutionId: 'risa',
  narrative: sections,
  ahead: [{
    kind: 'meeting', id: 'e1', title: 'Network readiness review',
    at: '2026-10-08T09:00:00.000Z', participantCount: 12, href: '/calendar?event=e1',
  }],
  concluded: [{
    kind: 'document', id: 'd1', title: 'Q4 procurement plan',
    at: '2026-10-02T10:00:00.000Z', participantCount: 3, href: '/docs?open=d1',
  }],
  ...over,
});

describe('OrgDigest', () => {
  beforeEach(() => { digest.mockReset(); digest.mockResolvedValue(payload()); });
  afterEach(() => cleanup());

  it('shows the narrative and both lanes, meetings lane first', async () => {
    render(<OrgDigest />);
    expect(await screen.findByText('Readiness')).toBeInTheDocument();
    expect(screen.getByText('A review happened.')).toBeInTheDocument();
    expect(screen.getByText('Procurement')).toBeInTheDocument();
    expect(screen.getByText('A plan was filed.')).toBeInTheDocument();

    // "Ahead" must lead "Concluded" in the DOM — meetings-first is a deliberate
    // editorial order, not something the client is allowed to re-sort away.
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(['Ahead', 'Concluded']);

    // Each item must land in its own lane, not the other one. (Items cited by
    // the narrative sections also appear there, so these checks are scoped to
    // the lane sections specifically rather than asserting a single DOM match.)
    const aheadHeading = screen.getByRole('heading', { name: 'Ahead' });
    const concludedHeading = screen.getByRole('heading', { name: 'Concluded' });
    const aheadSection = aheadHeading.closest('section')!;
    const concludedSection = concludedHeading.closest('section')!;
    expect(within(aheadSection).getByText('Network readiness review')).toBeInTheDocument();
    expect(within(aheadSection).queryByText('Q4 procurement plan')).not.toBeInTheDocument();
    expect(within(concludedSection).getByText('Q4 procurement plan')).toBeInTheDocument();
    expect(within(concludedSection).queryByText('Network readiness review')).not.toBeInTheDocument();
  });

  it('renders a heading and paragraph per section, in order', async () => {
    digest.mockResolvedValue(payload({ narrative: sections }));
    render(<OrgDigest />);
    await screen.findByText('Readiness');
    const headings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(headings).toEqual(['Readiness', 'Procurement']);
    expect(screen.getByText('A review happened.')).toBeInTheDocument();
  });

  it('links each cited item using the href from its own item, not the model', async () => {
    digest.mockResolvedValue(payload({
      narrative: [{ heading: 'Readiness', body: 'Body.', itemRefs: ['meeting:e1'] }],
      ahead: [{ kind: 'meeting', id: 'e1', title: 'Network readiness review',
                at: '2026-10-08T09:00:00.000Z', participantCount: 12, href: '/calendar?event=mine' }],
      concluded: [],
    }));
    render(<OrgDigest />);
    // This item also appears in the "Ahead" lane below — the lane is the
    // comprehensive chronological listing, separate from the narrative
    // section's own citation list — so scope to the narrative section to
    // assert its own link rather than requiring a single page-wide match.
    const narrativeSection = (await screen.findByText('Readiness')).closest('section')!;
    const link = within(narrativeSection).getByRole('link', { name: /Network readiness review/ });
    expect(link).toHaveAttribute('href', '/calendar?event=mine');
  });

  it('renders a cited item with no href as plain text, not a link', async () => {
    digest.mockResolvedValue(payload({
      narrative: [{ heading: 'H', body: 'Body.', itemRefs: ['document:d1'] }],
      ahead: [],
      concluded: [{ kind: 'document', id: 'd1', title: 'Q4 procurement plan',
                    at: '2026-10-02T10:00:00.000Z', participantCount: 3 }],
    }));
    render(<OrgDigest />);
    // Same item also appears in the "Concluded" lane below; scope to the
    // narrative section to check its own citation rendering specifically.
    const narrativeSection = (await screen.findByText('H')).closest('section')!;
    // Assert on the DOM directly rather than the accessibility role: an <a>
    // only picks up the implicit link role when its href is non-empty, so
    // `queryByRole('link', ...)` would also pass for the live-defect case of
    // `<a href={it.href ?? ''}>` (an empty-href anchor that reloads the page
    // on click). Querying for any anchor element at all closes that gap.
    expect(within(narrativeSection).getByText('Q4 procurement plan')).toBeInTheDocument();
    expect(narrativeSection.querySelector('a')).toBeNull();
  });

  // The heading and body are model output. They must never become markup.
  it('renders model-supplied markup as inert text', async () => {
    digest.mockResolvedValue(payload({
      narrative: [{ heading: '<img src=x onerror=alert(1)>', body: '<a href="http://evil">click</a>',
                    itemRefs: ['meeting:e1'] }],
    }));
    const { container } = render(<OrgDigest />);
    await screen.findByText('<img src=x onerror=alert(1)>');
    expect(container.querySelector('img')).toBeNull();
    expect(screen.queryByRole('link', { name: 'click' })).toBeNull();
  });

  // Spec §7: a colleague's title is untrusted too, not just model output.
  it('renders an item title containing markup as inert text', async () => {
    digest.mockResolvedValue(payload({
      narrative: [{ heading: 'H', body: 'Body.', itemRefs: ['document:d1'] }],
      ahead: [],
      concluded: [{ kind: 'document', id: 'd1', title: '<script>alert(1)</script>Plan',
                    at: '2026-10-02T10:00:00.000Z', participantCount: 0 }],
    }));
    const { container } = render(<OrgDigest />);
    // The title also appears in the "Concluded" lane below (same untrusted
    // string, rendered the same safe way in both places), so assert there is
    // no <script> tag anywhere rather than requiring a single text match.
    expect((await screen.findAllByText('<script>alert(1)</script>Plan')).length).toBeGreaterThan(0);
    expect(container.querySelector('script')).toBeNull();
  });

  it('ignores a ref that matches no item', async () => {
    digest.mockResolvedValue(payload({
      narrative: [{ heading: 'H', body: 'Body.', itemRefs: ['meeting:e1', 'document:ghost'] }],
    }));
    render(<OrgDigest />);
    // Scope to the narrative section: the matched item also appears in the
    // "Ahead" lane below, and a test that only checked the ghost ref's
    // absence would still pass if the component bailed out and rendered no
    // citations at all for a section containing any unknown ref.
    const narrativeSection = (await screen.findByText('H')).closest('section')!;
    expect(within(narrativeSection).getByText('Network readiness review')).toBeInTheDocument();
    expect(screen.queryByText(/ghost/)).toBeNull();
  });

  it('defaults to the week window and can switch', async () => {
    render(<OrgDigest />);
    await waitFor(() => expect(digest).toHaveBeenCalledWith('week'));
    fireEvent.click(screen.getByRole('button', { name: /today/i }));
    await waitFor(() => expect(digest).toHaveBeenCalledWith('day'));
  });

  it('renders the lists when there is no narrative, and renders no narrative section', async () => {
    digest.mockResolvedValue(payload({ narrative: null }));
    render(<OrgDigest />);
    expect(await screen.findByText('Network readiness review')).toBeInTheDocument();
    expect(screen.getByText('Q4 procurement plan')).toBeInTheDocument();
    // A missing narrative is normal, not an error — but it must actually be
    // absent, not just untested for presence.
    expect(screen.queryByRole('heading', { level: 3 })).not.toBeInTheDocument();
  });

  it('says so, kindly, when the institution has nothing to show', async () => {
    digest.mockResolvedValue(payload({ narrative: null, ahead: [], concluded: [] }));
    render(<OrgDigest />);
    expect(await screen.findByText(/nothing shared yet/i)).toBeInTheDocument();
    // The empty state must actually be empty: no stray lane headings or
    // leftover items from the fixture should render alongside the message.
    expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument();
    expect(screen.queryByText('Network readiness review')).not.toBeInTheDocument();
    expect(screen.queryByText('Q4 procurement plan')).not.toBeInTheDocument();
  });

  it('shows a distinct error state when the request rejects, not the empty-state copy', async () => {
    digest.mockReset();
    digest.mockRejectedValue(new Error('network down'));
    render(<OrgDigest />);
    expect(await screen.findByText(/couldn.t load/i)).toBeInTheDocument();
    // The failure must be visually/textually distinct from "quiet institution" —
    // a test that only checks the error copy appeared would pass even if the
    // empty-state copy also rendered alongside it.
    expect(screen.queryByText(/nothing shared yet/i)).not.toBeInTheDocument();
  });

  it('clears a stale narrative when a later request fails', async () => {
    render(<OrgDigest />);
    expect(await screen.findByText('Readiness')).toBeInTheDocument();

    digest.mockRejectedValueOnce(new Error('network down'));
    fireEvent.click(screen.getByRole('button', { name: /today/i }));

    expect(await screen.findByText(/couldn.t load/i)).toBeInTheDocument();
    expect(screen.queryByText('Readiness')).not.toBeInTheDocument();
  });

  it('retries with the currently selected window when the user clicks Try again', async () => {
    digest.mockReset();
    digest.mockRejectedValueOnce(new Error('network down'));
    digest.mockResolvedValue(payload());
    render(<OrgDigest />);
    await screen.findByText(/couldn.t load/i);

    fireEvent.click(screen.getByRole('button', { name: /try again/i }));

    // Must re-call with the window that was active when retry was pressed
    // (the default, 'week'), not an empty/undefined argument.
    await waitFor(() => expect(digest).toHaveBeenLastCalledWith('week'));
    expect(await screen.findByText('Readiness')).toBeInTheDocument();
  });
});
