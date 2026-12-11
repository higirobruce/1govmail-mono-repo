import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, prefetch: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/api', () => ({ api: { mail: { getFolders: vi.fn(async () => []) } } }));
// Mutable so each test can hand the sidebar a different queue. Hoisted because
// vi.mock's factory runs before module-level `let`s are initialised.
const offline = vi.hoisted(() => ({
  current: {
    status: { online: true, pending: 0, failed: 0 },
    sends: [] as Array<{ id: string; status: string; payload: unknown; createdAt: number }>,
    queuedDraftIds: new Set<string>(),
  },
}));
vi.mock('@/lib/offline/provider', () => ({
  useOffline: () => offline.current,
}));
vi.mock('@/stores/auth.store', () => {
  const state = {
    user: { email: 'me@risa.gov.rw', displayName: 'Me' },
    isAuthenticated: true,
    logout: vi.fn(),
  };
  return { useAuthStore: (sel?: any) => (sel ? sel(state) : state) };
});
vi.mock('@/hooks/useResizable', () => ({
  useResizable: () => ({ width: 220, dragging: false, startDrag: vi.fn(), reset: vi.fn() }),
}));

import Sidebar from './Sidebar';
import { OUTBOX_VIEW_ID } from '@/lib/mail/outboxView';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useUIStore } from '@/stores/ui.store';
import { useTodayStore } from '@/stores/today.store';

function renderSidebar(props: Partial<React.ComponentProps<typeof Sidebar>> = {}) {
  return render(
    <TooltipProvider>
      <Sidebar onFolderSelect={() => {}} {...props} />
    </TooltipProvider>,
  );
}

// jsdom has no matchMedia — pretend we're a phone (below the tablet band).
beforeEach(() => {
  offline.current = {
    status: { online: true, pending: 0, failed: 0 },
    sends: [],
    queuedDraftIds: new Set<string>(),
  };
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    onchange: null,
    dispatchEvent: vi.fn(),
  })) as any;
});

describe('Sidebar in the mobile sheet (forceExpanded)', () => {
  it('renders expanded even when the device has a persisted collapsed state', () => {
    useUIStore.setState({ sidebarCollapsed: true });
    const { container } = renderSidebar({ forceExpanded: true });
    expect(container.querySelector('[data-collapsed="true"]')).toBeNull();
    // Labels are visible in expanded mode.
    expect(screen.getByText('Compose')).toBeTruthy();
  });

  it('hides the desktop collapse toggle and resize handle in the sheet', () => {
    useUIStore.setState({ sidebarCollapsed: false });
    renderSidebar({ forceExpanded: true });
    expect(screen.queryByLabelText('Collapse sidebar')).toBeNull();
    expect(screen.queryByLabelText('Resize sidebar')).toBeNull();
  });

  it('still collapses to the icon rail on desktop without forceExpanded', () => {
    useUIStore.setState({ sidebarCollapsed: true });
    const { container } = renderSidebar();
    expect(container.querySelector('[data-collapsed="true"]')).toBeTruthy();
  });
});

describe('Sidebar My Day entry', () => {
  const prefs = (mode: any) => ({ todayMode: mode, todayIntroSeenAt: 'T', todayLastShownDate: null, timeZone: null });

  it('navigates to /today in tab mode (the default)', () => {
    push.mockClear();
    useTodayStore.setState({ prefs: prefs('tab'), modalOpen: false });
    renderSidebar({ forceExpanded: true });
    fireEvent.click(screen.getByText('My Day'));
    expect(push).toHaveBeenCalledWith('/today');
    expect(useTodayStore.getState().modalOpen).toBe(false);
  });

  it('navigates to /today when no preference has loaded yet', () => {
    push.mockClear();
    useTodayStore.setState({ prefs: null, modalOpen: false });
    renderSidebar({ forceExpanded: true });
    fireEvent.click(screen.getByText('My Day'));
    expect(push).toHaveBeenCalledWith('/today');
  });

  it('opens the modal instead of navigating in modal mode', () => {
    push.mockClear();
    useTodayStore.setState({ prefs: prefs('modal'), modalOpen: false });
    renderSidebar({ forceExpanded: true });
    fireEvent.click(screen.getByText('My Day'));
    expect(push).not.toHaveBeenCalled();
    expect(useTodayStore.getState().modalOpen).toBe(true);
  });
});

describe('Outbox entry', () => {
  function queuedSend(id: string, status: 'pending' | 'running' | 'failed') {
    return {
      id,
      status,
      createdAt: Date.now(),
      payload: {
        message: { to: ['someone@risa.gov.rw'], subject: 'Hi', body: '<p>Hi</p>' },
        attachments: [],
        savedDraftId: null,
        compose: { mode: 'new' as const },
      },
    };
  }

  // The folder fetch resolves on a microtask; flushing it inside act() keeps
  // these tests from adding new act() warnings to the file.
  async function renderWithQueue(props: Partial<React.ComponentProps<typeof Sidebar>> = {}) {
    useUIStore.setState({ sidebarCollapsed: false });
    await act(async () => {
      renderSidebar({ forceExpanded: true, ...props });
    });
  }

  function outboxRow(): HTMLElement {
    return screen.getByRole('button', { name: /Outbox/ });
  }

  it('hides Outbox when nothing is queued', async () => {
    await renderWithQueue();
    expect(screen.queryByText('Outbox')).toBeNull();
  });

  it('shows Outbox with a failed count once a send has failed', async () => {
    offline.current.sends = [queuedSend('s1', 'failed'), queuedSend('s2', 'pending')];
    offline.current.status = { online: true, pending: 1, failed: 1 };
    await renderWithQueue();

    expect(screen.getByText('Outbox')).toBeTruthy();
    // One of the two rows failed: the badge counts failures, not the queue.
    // Two badges render — the expanded one and the icon-rail one.
    const badges = within(outboxRow()).getAllByText('1');
    expect(badges.length).toBeGreaterThan(0);
    for (const badge of badges) {
      expect(badge.className).toContain('destructive');
      // Not the neutral unread tone the folder rows use.
      expect(badge.className).not.toContain('bg-muted');
      expect(badge.className).not.toContain('text-primary');
    }
  });

  it('shows Outbox without a count while a send is merely in flight', async () => {
    offline.current.sends = [queuedSend('s1', 'pending')];
    offline.current.status = { online: true, pending: 1, failed: 0 };
    await renderWithQueue();

    expect(screen.getByText('Outbox')).toBeTruthy();
    expect(within(outboxRow()).queryByText('0')).toBeNull();
    expect(within(outboxRow()).queryByText('1')).toBeNull();
  });

  it('renders between Drafts and Archive, not at the end of the folder list', async () => {
    // The row's position is what keeps it OUT of the SYSTEM_FOLDERS map, which
    // is what stops `synced?.id ?? sf.id` turning the sentinel into a folder id.
    offline.current.sends = [queuedSend('s1', 'failed')];
    await renderWithQueue();

    const names = ['Inbox', 'Sent', 'Drafts', 'Outbox', 'Archive', 'Spam', 'Trash'];
    const rendered = screen
      .getAllByRole('button')
      .map((b) => names.find((n) => (b.textContent ?? '').startsWith(n)))
      .filter((n): n is string => Boolean(n));
    expect(rendered).toEqual(names);
  });

  it('selects the Outbox sentinel rather than a folder id', async () => {
    offline.current.sends = [queuedSend('s1', 'failed')];
    const onFolderSelect = vi.fn();
    await renderWithQueue({ onFolderSelect });

    fireEvent.click(outboxRow());

    expect(onFolderSelect).toHaveBeenCalledTimes(1);
    expect(onFolderSelect).toHaveBeenCalledWith('__outbox__');
    expect(onFolderSelect).toHaveBeenCalledWith(OUTBOX_VIEW_ID);
  });
});
