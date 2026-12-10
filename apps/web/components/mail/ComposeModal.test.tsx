import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { EnqueueArgs } from '@/lib/offline/provider';
import type { MailSendPayload } from '@/lib/offline/mailSend';

/** The shape ComposeModal passes to `toast.message` for the undo affordance. */
interface UndoToastOptions {
  duration?: number;
  action: { label: string; onClick: () => void };
}

/** Just enough of TipTap's options to reach the ⌘+Enter keydown handler. */
interface CapturedEditorOptions {
  editorProps: {
    handleKeyDown: (view: unknown, event: Partial<KeyboardEvent> & { preventDefault: () => void }) => boolean;
  };
}

// Opt-in stateful editor. Off by default so the existing tests keep the cheap
// `null` stub; on, it mirrors TipTap's immediatelyRender:false — null for the
// first render, an instance that actually HOLDS content from the second.
const editorStub = vi.hoisted(() => ({ deferred: false, html: '<p></p>' }));

const { enqueueSpy, discardSendSpy, toastMessageSpy, toastErrorSpy, editorOptions } = vi.hoisted(() => ({
  enqueueSpy: vi.fn<(args: EnqueueArgs<MailSendPayload>) => Promise<string>>(async () => 'op-1'),
  discardSendSpy: vi.fn<(id: string) => Promise<void>>(async () => {}),
  toastMessageSpy: vi.fn<(message: string, options: UndoToastOptions) => string>(() => 'toast-1'),
  toastErrorSpy: vi.fn(),
  // Latest options TipTap was configured with — the ⌘+Enter path runs through
  // these, and it is the one send path the Send button's `disabled` never gates.
  editorOptions: { current: null as CapturedEditorOptions | null },
}));

vi.mock('@tiptap/react', async () => {
  const React = await import('react');
  const makeEditor = () => {
    const chain: unknown = new Proxy({}, {
      get: (_t, prop) => (prop === 'run' ? () => true : () => chain),
    });
    return {
      get isEmpty() { return editorStub.html === '' || editorStub.html === '<p></p>'; },
      commands: {
        setContent: (html: string) => { editorStub.html = html; return true; },
        focus: () => true,
        insertContent: () => true,
      },
      chain: () => chain,
      isActive: () => false,
      getAttributes: () => ({}),
      getHTML: () => editorStub.html,
      getText: () => editorStub.html.replace(/<[^>]*>/g, ''),
      state: {
        doc: { content: { size: 1 }, descendants: () => {}, textBetween: () => '' },
        selection: { from: 0, to: 0 },
      },
    };
  };
  return {
    useEditor: (options: CapturedEditorOptions) => {
      editorOptions.current = options;
      // Hooks are unconditional so the order never changes between modes.
      const [ready, setReady] = React.useState(false);
      const instance = React.useRef<ReturnType<typeof makeEditor> | null>(null);
      if (!instance.current) instance.current = makeEditor();
      React.useEffect(() => { setReady(true); }, []);
      return editorStub.deferred && ready ? instance.current : null;
    },
    EditorContent: () => <div data-testid="editor" />,
  };
});
vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: toastErrorSpy,
    info: vi.fn(),
    message: toastMessageSpy,
    dismiss: vi.fn(),
  },
}));
vi.mock('@/lib/docExport', () => ({ generateDocPdfBlob: vi.fn() }));
vi.mock('@/lib/ai/tasks', async (orig) => ({
  ...(await orig<typeof import('@/lib/ai/tasks')>()),
  suggestReply: vi.fn(async () => 'A suggested reply'),
}));
vi.mock('./DocPickerDialog', () => ({ DocPickerDialog: () => null }));
// The real picker is a popover + calendar; the schedule tests only care that
// a value reaches `scheduleDateTime`.
vi.mock('@/components/ui/date-time-picker', () => ({
  DateTimePicker: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <input aria-label="Schedule at" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));
vi.mock('@/lib/api', () => ({
  api: {
    settings: { get: vi.fn(async () => ({})) },
    mail: {
      getTemplates: vi.fn(async () => []),
      send: vi.fn(async () => ({})),
      sendWithFiles: vi.fn(async () => ({})),
      saveDraft: vi.fn(async () => ({ zimbraId: 'd-1' })),
      discardDraft: vi.fn(async () => ({})),
      scheduleMessage: vi.fn(async () => ({})),
    },
  },
}));
vi.mock('@/lib/offline/provider', () => ({
  useOffline: () => ({
    enqueue: enqueueSpy,
    discardSend: discardSendSpy,
    retrySend: vi.fn(),
    mail: {},
    sends: [],
    queuedDraftIds: new Set<string>(),
    status: { online: true, pending: 0, failed: 0 },
  }),
}));
vi.mock('@/stores/auth.store', () => {
  const state = {
    user: { email: 'me@risa.gov.rw', displayName: 'Me' },
    isAuthenticated: true,
  };
  return { useAuthStore: (sel?: any) => (sel ? sel(state) : state) };
});

import ComposeModal, { UNDO_WINDOW_MS } from './ComposeModal';
import { useAIStore } from '@/stores/ai.store';
import { api } from '@/lib/api';
import { suggestReply } from '@/lib/ai/tasks';

type ComposeProps = React.ComponentProps<typeof ComposeModal>;

function renderComposeWith(props: Partial<ComposeProps> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ComposeModal open mode="new" onClose={() => {}} {...props} />
    </QueryClientProvider>,
  );
}

function renderCompose() {
  return renderComposeWith();
}

const sendButton = () => screen.getByRole('button', { name: 'Send' });
const subjectInput = () => screen.getByPlaceholderText('Subject');

async function clickSend() {
  await act(async () => {
    fireEvent.click(sendButton());
  });
}

/** The ⌘+Enter send path, which never passes through the Send button. */
async function pressCmdEnter() {
  await act(async () => {
    editorOptions.current!.editorProps.handleKeyDown(null, {
      metaKey: true,
      key: 'Enter',
      preventDefault: () => {},
    });
  });
}

/** React's own onClick for a button, so a test can fire it twice in one tick
 *  the way a fast double-click does — before any re-render, and so before
 *  `disabled` has had a chance to land. `disabled` is never the guard. */
function captureHandler(btn: HTMLElement): () => unknown {
  const key = Object.keys(btn).find((k) => k.startsWith('__reactProps'))!;
  return (btn as unknown as Record<string, { onClick: () => unknown }>)[key].onClick;
}

/** A promise the test resolves by hand, to hold `enqueue` mid-flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.clearAllMocks();
  editorStub.deferred = false;
  editorStub.html = '<p></p>';
  useAIStore.setState({ enabled: true });
});

describe('ComposeModal on phone widths', () => {
  it('is a full-screen sheet below sm (floating card only from sm up)', () => {
    const { container } = renderCompose();
    const root = container.querySelector('.fixed.z-50') as HTMLElement;
    expect(root.className).toContain('inset-0');
    expect(root.className).toContain('sm:inset-auto');
    expect(root.className).toContain('rounded-none');
    expect(root.className).toContain('sm:rounded-2xl');
  });

  it('hides the From row and the keyboard hint below sm', () => {
    renderCompose();
    const fromRow = screen.getByText('From').parentElement as HTMLElement;
    expect(fromRow.className).toContain('hidden');
    expect(fromRow.className).toContain('sm:flex');
    const hint = screen.getByText(/Enter to send/);
    expect(hint.className).toContain('hidden');
    expect(hint.className).toContain('sm:block');
  });

  it('hides font family/size, colour and strikethrough from the toolbar below sm', () => {
    renderCompose();
    expect((screen.getByTitle('Font family') as HTMLElement).className).toContain('hidden');
    expect((screen.getByTitle('Font size') as HTMLElement).className).toContain('hidden');
    expect((screen.getByTitle('Text colour') as HTMLElement).className).toContain('hidden');
    expect((screen.getByTitle('Strikethrough') as HTMLElement).className).toContain('hidden');
    for (const kept of ['Bold (⌘B)', 'Italic (⌘I)', 'Attach file']) {
      expect((screen.getByTitle(kept) as HTMLElement).className).not.toContain('hidden');
    }
  });

  it('stacks the AI panel under the draft instead of pinning it to the viewport', () => {
    const { container } = renderCompose();
    const aside = container.querySelector('aside') as HTMLElement;
    expect(aside).toBeTruthy();
    // D8's narrow case is normal flow — a second grid row under the draft. A
    // viewport-pinned sheet inside the body scroller would scroll away from it.
    expect(aside.className).not.toMatch(POSITIONED_OUT_OF_FLOW);
    expect(aside.className).not.toContain('inset-x-0');
    const grid = aside.parentElement as HTMLElement;
    expect(grid.className.split(/\s+/)).toContain('grid-cols-1');
    expect(grid.children[1]).toBe(aside);
  });

  it('hides the minimise control below sm', () => {
    renderCompose();
    const minimise = screen.getByTitle('Minimise');
    expect(minimise.className).toContain('hidden');
    expect(minimise.className).toContain('sm:inline-flex');
  });
});

/** Matches a Tailwind out-of-flow positioning utility, with or without a variant
 *  prefix (`absolute`, `@[760px]:fixed`, `sm:sticky`). Used to prove the AI panel
 *  stays in the grid's flow — `translate`/`opacity` alone must do the hiding. */
const POSITIONED_OUT_OF_FLOW = /(^|[\s:])(fixed|absolute|sticky)(\s|$)/;

/** jsdom ships no stylesheet, so a bare `toContain('hidden')` only proves a
 *  spelling. Injecting the two display utilities under test lets the closed/open
 *  states be asserted on *computed* display — a fact about the layout, which the
 *  previous `@[760px]:absolute` parking (still `display:block`) would fail. */
function withDisplayUtilities() {
  const style = document.createElement('style');
  style.textContent = '.hidden{display:none}.flex{display:flex}.grid{display:grid}';
  document.head.appendChild(style);
  return () => style.remove();
}

describe('ComposeModal container split', () => {
  const aside = (c: HTMLElement) => c.querySelector('aside') as HTMLElement;

  it('declares a container on the composer body', () => {
    const { container } = renderCompose();
    const host = container.querySelector('.\\@container') as HTMLElement;
    expect(host).toBeTruthy();
    // the query host sits inside the modal padding and holds the toolbar
    expect(host.className).toContain('px-5');
    expect(host.contains(aside(container))).toBe(true);
  });

  it('keeps the draft and the AI panel as grid siblings, draft first', () => {
    const { container } = renderCompose();
    const grid = aside(container).parentElement as HTMLElement;
    // whole tokens: `toContain('grid')` alone is satisfied by `grid-cols-1`
    const classes = grid.className.split(/\s+/);
    expect(classes).toContain('grid');
    expect(classes).toContain('grid-cols-1');
    // draft column first, aside second
    expect(grid.children.length).toBe(2);
    expect(grid.children[1]).toBe(aside(container));
    expect(grid.children[0].querySelector('.ProseMirror, [data-testid], select')).toBeTruthy();
  });

  it('no longer positions the AI panel as an overlay over the editor', () => {
    const { container } = renderCompose();
    const cls = aside(container).className;
    expect(cls).not.toContain('sm:absolute');
    expect(cls).not.toContain('sm:w-[340px]');
    expect(cls).not.toContain('sm:max-h-[60vh]');
  });

  it('never positions the AI panel out of the flow of its query container', () => {
    // `container-type` does not establish a containing block for fixed descendants
    // in any engine, so a `fixed` sheet in here would pin to the viewport while the
    // body scrolls under it. Normal flow is the only correct answer at both widths.
    const { container } = renderCompose();
    expect(aside(container).className).not.toMatch(POSITIONED_OUT_OF_FLOW);
  });

  it('gives the closed panel no layout footprint — no column, no row, no height', () => {
    const restore = withDisplayUtilities();
    try {
      const { container } = renderCompose();
      const a = aside(container);
      const grid = a.parentElement as HTMLElement;
      // display:none: contributes no grid row, no height and no scrollable extent.
      expect(getComputedStyle(a).display).toBe('none');
      // …and the grid never reserves the 320px column while the panel is closed.
      expect(getComputedStyle(grid).display).toBe('grid');
      expect(grid.className.split(/\s+/)).toContain('grid-cols-1');
      expect(grid.className).not.toContain('@[760px]:grid-cols-[1fr_320px]');
      // Hiding is not faked by parking it off-canvas, which still costs scroll extent.
      expect(a.className).not.toMatch(POSITIONED_OUT_OF_FLOW);
    } finally {
      restore();
    }
  });

  it('takes the closed panel out of the tab order and the a11y tree', () => {
    const { container } = renderCompose();
    const a = aside(container);
    expect(a.hasAttribute('inert')).toBe(true);
    expect(a.getAttribute('aria-hidden')).toBe('true');
    // The controls exist in the DOM, so `inert` is what keeps them unreachable.
    expect(a.querySelector('button[aria-label="Close"]')).toBeTruthy();
  });

  it('open panel yields two columns (320px, 12px gap) and sits in the flow', async () => {
    editorStub.deferred = true; // the auto-suggest needs a live editor
    const { container } = renderComposeWith({
      mode: 'reply',
      originalMessage: { id: 'm', subject: 's', fromEmail: 'a@risa.gov.rw', fromName: 'A',
        toRecipients: [], ccRecipients: [], bccRecipients: [], receivedAt: '2026-12-01T09:00:00.000Z',
        bodyHtml: '<p>x</p>' } as any,
      autoSuggestReply: true,
    });
    const restore = withDisplayUtilities();
    try {
      await waitFor(() => expect(aside(container).getAttribute('aria-hidden')).toBe('false'));
      const a = aside(container);
      const grid = a.parentElement as HTMLElement;
      expect(grid.className).toContain('@[760px]:grid-cols-[1fr_320px]');
      // split on whitespace: `toContain('gap-3')` would also pass on `@[760px]:gap-3`
      expect(grid.className.split(/\s+/)).toContain('gap-3');
      // It is laid out, interactive and reachable — the mirror of the closed state.
      expect(getComputedStyle(a).display).toBe('flex');
      expect(a.hasAttribute('inert')).toBe(false);
      expect(a.className).toContain('@[760px]:max-h-none');
      expect(a.className).not.toMatch(POSITIONED_OUT_OF_FLOW);
      expect(a.className).not.toContain('pointer-events-none');
    } finally {
      restore();
    }
  });

  it('keeps the enter/exit transition across the display change', () => {
    const { container } = renderCompose();
    const a = aside(container);
    expect(a.getAttribute('aria-hidden')).toBe('true');
    // `display` is a discrete property: without allow-discrete the exit would snap.
    expect(a.className).toContain('transition-discrete');
    expect(a.className).toContain('translate-x-[120%]');
    expect(a.className).toContain('opacity-0');
    expect(a.className).toContain('pointer-events-none');
  });
});

describe('ComposeModal attachment capability', () => {
  it('offers both attach controls by default (absent flag means supported)', async () => {
    renderCompose();
    expect(screen.getByTitle('Attach file')).toBeTruthy();
    expect(screen.getByTitle('Attach document')).toBeTruthy();
  });

  it('removes both attach controls once the server says attachmentUpload is off', async () => {
    (api.settings.get as any).mockResolvedValueOnce({ capabilities: { attachmentUpload: false } });
    renderCompose();
    await waitFor(() => expect(screen.queryByTitle('Attach file')).toBeNull());
    expect(screen.queryByTitle('Attach document')).toBeNull();
  });
});

describe('ComposeModal send validation', () => {
  it('refuses to send with no subject, keeps the panel open and queues nothing', async () => {
    const onClose = vi.fn();
    renderComposeWith({ initialTo: ['a@b.c'], initialSubject: '', onClose });

    await clickSend();

    expect(screen.getByText('Please add a subject')).toBeInTheDocument();
    expect(enqueueSpy).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('marks the Subject input invalid when the subject is missing', async () => {
    renderComposeWith({ initialTo: ['a@b.c'], initialSubject: '' });
    expect(subjectInput()).toHaveAttribute('aria-invalid', 'false');

    await clickSend();
    expect(subjectInput()).toHaveAttribute('aria-invalid', 'true');

    fireEvent.change(subjectInput(), { target: { value: 'Budget' } });
    expect(subjectInput()).toHaveAttribute('aria-invalid', 'false');
  });

  it('refuses a whitespace-only subject', async () => {
    renderComposeWith({ initialTo: ['a@b.c'], initialSubject: '' });
    fireEvent.change(subjectInput(), { target: { value: '   ' } });

    await clickSend();

    expect(screen.getByText('Please add a subject')).toBeInTheDocument();
    expect(enqueueSpy).not.toHaveBeenCalled();
  });

  it('clears the invalid subject when a template supplies one', async () => {
    vi.mocked(api.mail.getTemplates).mockResolvedValueOnce([
      { id: 't1', name: 'Memo', subject: 'Quarterly memo', body: '<p>Body</p>' },
    ]);
    renderComposeWith({ initialTo: ['a@b.c'], initialSubject: '' });

    await clickSend();
    expect(subjectInput()).toHaveAttribute('aria-invalid', 'true');

    fireEvent.mouseDown(await screen.findByTitle('Insert template'));
    fireEvent.mouseDown(await screen.findByText('Memo'));

    expect(subjectInput()).toHaveAttribute('aria-invalid', 'false');
    expect(screen.queryByText('Please add a subject')).toBeNull();
  });

  it('handleScheduledSend applies the same validation', async () => {
    renderComposeWith({ initialTo: ['a@b.c'], initialSubject: '' });
    fireEvent.click(screen.getByTitle('Schedule send'));
    const future = new Date(Date.now() + 86_400_000);
    const local = `${future.getFullYear()}-${String(future.getMonth() + 1).padStart(2, '0')}-${String(future.getDate()).padStart(2, '0')}T10:00`;
    fireEvent.change(screen.getByLabelText('Schedule at'), { target: { value: local } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    });

    expect(screen.getByText('Please add a subject')).toBeInTheDocument();
    expect(api.mail.scheduleMessage).not.toHaveBeenCalled();
  });

  it('schedules once however many times Schedule is clicked', async () => {
    // Same class as the double-click bug already fixed for handleSend: the
    // request is awaited while the panel stays mounted, so two clicks used to
    // schedule two messages and the server honoured both.
    const pending = deferred<unknown>();
    vi.mocked(api.mail.scheduleMessage).mockReturnValueOnce(pending.promise as never);
    renderComposeWith({ initialTo: ['a@b.c'], initialSubject: 'Budget' });
    fireEvent.click(screen.getByTitle('Schedule send'));
    const future = new Date(Date.now() + 86_400_000);
    const local = `${future.getFullYear()}-${String(future.getMonth() + 1).padStart(2, '0')}-${String(future.getDate()).padStart(2, '0')}T10:00`;
    fireEvent.change(screen.getByLabelText('Schedule at'), { target: { value: local } });

    // `disabled` is not the guard — it only lands on the NEXT render, and a
    // fast double-click puts both invocations in one tick before that. Call
    // React's own onClick twice, which is what the browser does.
    const scheduleBtn = () => screen.getByRole('button', { name: 'Schedule' });
    const onClick = captureHandler(scheduleBtn());
    await act(async () => { onClick(); onClick(); });

    expect(api.mail.scheduleMessage).toHaveBeenCalledTimes(1);
    expect(scheduleBtn()).toBeDisabled();
    expect(vi.mocked(api.mail.scheduleMessage).mock.calls[0][0]).toMatchObject({
      to: ['a@b.c'],
      subject: 'Budget',
      sendAt: new Date(local).toISOString(),
    });

    await act(async () => { pending.resolve({}); await pending.promise; });
  });

  it('re-enables Schedule when the request is refused, so the message is not stranded', async () => {
    vi.mocked(api.mail.scheduleMessage).mockRejectedValueOnce(new Error('Zimbra said no'));
    const onClose = vi.fn();
    renderComposeWith({ initialTo: ['a@b.c'], initialSubject: 'Budget', onClose });
    fireEvent.click(screen.getByTitle('Schedule send'));
    const future = new Date(Date.now() + 86_400_000);
    const local = `${future.getFullYear()}-${String(future.getMonth() + 1).padStart(2, '0')}-${String(future.getDate()).padStart(2, '0')}T10:00`;
    fireEvent.change(screen.getByLabelText('Schedule at'), { target: { value: local } });

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Schedule' })); });

    expect(screen.getByRole('button', { name: 'Schedule' })).not.toBeDisabled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText('Zimbra said no')).toBeInTheDocument();

    // And a second attempt is allowed through, rather than blocked by a
    // guard that never came back down.
    vi.mocked(api.mail.scheduleMessage).mockResolvedValueOnce({} as never);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Schedule' })); });
    expect(api.mail.scheduleMessage).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenCalled();
  });
});

describe('ComposeModal queues the send', () => {
  it('enqueues the exact message payload, then closes', async () => {
    const onClose = vi.fn();
    const onSent = vi.fn();
    renderComposeWith({ initialTo: ['a@b.c'], initialSubject: 'Budget', onClose, onSent });

    await clickSend();

    expect(enqueueSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'mail.send',
        maxAttempts: 1,
        retainOnFailure: true,
        payload: expect.objectContaining({
          message: expect.objectContaining({ to: ['a@b.c'], subject: 'Budget' }),
          savedDraftId: null,
          attachments: [],
          compose: { mode: 'new' },
        }),
      }),
    );
    expect(onSent).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('schedules the send for UNDO_WINDOW_MS in the future', async () => {
    // A frozen clock, so notBefore is an exact value rather than a window.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T08:00:00.000Z'));
    try {
      renderComposeWith({ initialTo: ['a@b.c'], initialSubject: 'Budget' });
      await clickSend();

      expect(enqueueSpy).toHaveBeenCalledTimes(1);
      expect(enqueueSpy.mock.calls[0][0]).toMatchObject({
        notBefore: Date.now() + UNDO_WINDOW_MS,
      });
      expect(UNDO_WINDOW_MS).toBe(5_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never calls api.mail.send directly from the component', async () => {
    renderComposeWith({ initialTo: ['a@b.c'], initialSubject: 'Budget' });

    await clickSend();

    expect(enqueueSpy).toHaveBeenCalledTimes(1);
    expect(api.mail.send).not.toHaveBeenCalled();
    expect(api.mail.sendWithFiles).not.toHaveBeenCalled();
  });

  it('does not discard the draft at send time', async () => {
    renderComposeWith({
      initialTo: ['a@b.c'],
      initialSubject: 'Budget',
      initialDraftZimbraId: 'd-1',
    });

    await clickSend();

    expect(api.mail.discardDraft).not.toHaveBeenCalled();
    expect(enqueueSpy.mock.calls[0][0].payload.savedDraftId).toBe('d-1');
  });

  it('gives two sends from the same draft different idempotency keys', async () => {
    const first = renderComposeWith({
      initialTo: ['a@b.c'],
      initialSubject: 'Budget',
      initialDraftZimbraId: 'd-1',
    });
    await clickSend();
    first.unmount();

    renderComposeWith({
      initialTo: ['a@b.c'],
      initialSubject: 'Budget',
      initialDraftZimbraId: 'd-1',
    });
    await clickSend();

    expect(enqueueSpy).toHaveBeenCalledTimes(2);
    const keyA = enqueueSpy.mock.calls[0][0].idempotencyKey;
    const keyB = enqueueSpy.mock.calls[1][0].idempotencyKey;
    expect(keyA).toBeTruthy();
    expect(keyA).not.toBe(keyB);
  });

  it('hands the queue a failure report that outlives the closed composer', async () => {
    // Every other queued op passes an onFailed with a toast; a failed send
    // used to pass none, so the user saw "Sending in 5 seconds…" and then
    // silence. The callback lives in the provider's ref map and can only
    // fire after the panel has gone, so it must close over nothing that
    // dies with it.
    const view = renderComposeWith({
      initialTo: ['pm@gov.rw', 'ps@gov.rw'],
      initialSubject: 'Budget',
    });
    await clickSend();

    const onFailed = enqueueSpy.mock.calls[0][0].onFailed;
    expect(onFailed).toBeTypeOf('function');

    view.unmount();
    toastErrorSpy.mockClear();
    onFailed!('Session expired — sign in and retry', { id: 'op-1' } as never);

    expect(toastErrorSpy).toHaveBeenCalledWith('Not sent to pm@gov.rw, ps@gov.rw', {
      description:
        'Session expired — sign in and retry. It is waiting in your Outbox — retry, edit or discard it there.',
    });
  });

  it('a restored composer shows its attachments and re-queues the same files', async () => {
    // The File survived IndexedDB (measured in Chrome 158); the restore just
    // never read it, and the open-effect then reset the list to empty. The
    // composer came back looking complete with the file gone.
    const memo = new File(['%PDF-1.7 budget'], 'budget-memo.pdf', { type: 'application/pdf' });
    renderComposeWith({
      initialTo: ['pm@gov.rw'],
      initialSubject: 'Budget memo',
      initialBodyIsFinal: true,
      initialAttachments: [memo],
    });

    expect(screen.getByText('budget-memo.pdf')).toBeInTheDocument();

    // The button counts them: "Send (+1)", not "Send".
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send (+1)' }));
    });

    const queued = enqueueSpy.mock.calls[0][0].payload.attachments;
    expect(queued).toHaveLength(1);
    expect(queued[0]).toBe(memo);
    expect(queued[0].name).toBe('budget-memo.pdf');
  });

  it('a restored forward keeps its forwarded parts and the message they belong to', async () => {
    // No originalMessage: the Outbox reopened this long after the reader
    // moved on. The mid has to come from the payload, and reading
    // originalMessage!.id here used to throw.
    renderComposeWith({
      mode: 'forward',
      originalMessage: null,
      initialTo: ['ps@gov.rw'],
      initialSubject: 'Fwd: Tender',
      initialBodyIsFinal: true,
      initialForwarded: {
        mid: 'msg-original-77',
        parts: [{ id: '2', filename: 'tender.pdf', mimeType: 'application/pdf', size: 2048 }],
      },
    });

    expect(screen.getByText('tender.pdf')).toBeInTheDocument();

    await clickSend();

    const sent = enqueueSpy.mock.calls[0][0].payload;
    expect(sent.message.forwardedAttachments).toEqual([{ mid: 'msg-original-77', part: '2' }]);
    // And it survives a SECOND round trip, so undo-edit-undo does not lose it.
    expect(sent.forwarded).toEqual({
      mid: 'msg-original-77',
      parts: [{ id: '2', filename: 'tender.pdf', mimeType: 'application/pdf', size: 2048 }],
    });
  });

  it('carries a forward opened from a message, mid and all, into the payload', async () => {
    renderComposeWith({
      mode: 'forward',
      // Complete and uncast on purpose. A partial stub cast `as never` type-checks
      // fine and then throws inside buildHtmlBody, which reads toRecipients to
      // build the "---------- Forwarded message ---------" header.
      originalMessage: {
        id: 'msg-live-9',
        subject: 'Tender',
        fromEmail: 'clerk@gov.rw',
        fromName: 'Clerk',
        toRecipients: [{ email: 'me@risa.gov.rw' }],
        ccRecipients: [],
        bodyHtml: '<p>the tender</p>',
        bodyText: 'the tender',
        receivedAt: '2026-12-01T09:00:00.000Z',
        attachments: [{ id: '2', filename: 'tender.pdf', mimeType: 'application/pdf', size: 2048 }],
      },
    });

    // No initialTo here: supplying one marks the caller as having addressed
    // the message, which skips the branch that seeds forwardedAttachments
    // from the original. So the recipient is typed, as a user would.
    const toInput = screen.getByPlaceholderText('recipients@example.com');
    await act(async () => {
      fireEvent.change(toInput, { target: { value: 'ps@gov.rw' } });
      fireEvent.keyDown(toInput, { key: 'Enter' });
    });
    await clickSend();

    const sent = enqueueSpy.mock.calls[0][0].payload;
    expect(sent.message.forwardedAttachments).toEqual([{ mid: 'msg-live-9', part: '2' }]);
    expect(sent.forwarded).toEqual({
      mid: 'msg-live-9',
      parts: [{ id: '2', filename: 'tender.pdf', mimeType: 'application/pdf', size: 2048 }],
    });
  });

  it('only closes once the enqueue has resolved', async () => {
    const pending = deferred<string>();
    enqueueSpy.mockReturnValueOnce(pending.promise);
    const onClose = vi.fn();
    renderComposeWith({ initialTo: ['a@b.c'], initialSubject: 'Budget', onClose });

    await clickSend();
    expect(enqueueSpy).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      pending.resolve('op-1');
      await pending.promise;
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('enqueues once however many times the send is fired', async () => {
    const pending = deferred<string>();
    enqueueSpy.mockReturnValueOnce(pending.promise);
    renderComposeWith({ initialTo: ['a@b.c'], initialSubject: 'Budget' });

    await clickSend();
    expect(sendButton()).toBeDisabled();

    // ⌘+Enter bypasses `disabled` entirely, so the guard cannot live there.
    await pressCmdEnter();
    await clickSend();

    expect(enqueueSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve('op-1');
      await pending.promise;
    });
    expect(sendButton()).not.toBeDisabled();
  });

  it('frees the Send button again when the queue refuses the send', async () => {
    enqueueSpy.mockRejectedValueOnce(new Error('Offline outbox is unavailable'));
    renderComposeWith({ initialTo: ['a@b.c'], initialSubject: 'Budget' });

    await clickSend();

    expect(sendButton()).not.toBeDisabled();
    await clickSend();
    expect(enqueueSpy).toHaveBeenCalledTimes(2);
  });

  it('keeps the panel open when the queue refuses the send', async () => {
    enqueueSpy.mockRejectedValueOnce(new Error('Offline outbox is unavailable'));
    const onClose = vi.fn();
    renderComposeWith({ initialTo: ['a@b.c'], initialSubject: 'Budget', onClose });

    await clickSend();

    expect(screen.getByText('Offline outbox is unavailable')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Undo discards the queued op and hands the payload back', async () => {
    enqueueSpy.mockResolvedValueOnce('op-42');
    const onRestoreQueued = vi.fn();
    renderComposeWith({ initialTo: ['a@b.c'], initialSubject: 'Budget', onRestoreQueued });

    await clickSend();

    const [text, opts] = toastMessageSpy.mock.calls[0];
    expect(text).toBe('Sending in 5 seconds…');
    expect(opts.action.label).toBe('Undo');

    await act(async () => {
      opts.action.onClick();
    });

    expect(discardSendSpy).toHaveBeenCalledWith('op-42');
    expect(onRestoreQueued).toHaveBeenCalledWith(enqueueSpy.mock.calls[0][0].payload);
    // The runner may already have started it; nothing re-sends from here.
    expect(api.mail.send).not.toHaveBeenCalled();
  });

  // ── Restoring a queued send ───────────────────────────────────────────────
  // A restored send is already fully formed: its recipients, its "Re:" subject
  // and its quoted body were all computed when it was first sent. Nothing here
  // may be recomputed from whatever message happens to be open behind it.
  const messageC = {
    id: 'msg-C',
    subject: 'Procurement schedule',
    fromEmail: 'c@risa.gov.rw',
    fromName: 'Person C',
    toRecipients: [{ email: 'me@risa.gov.rw' }],
    ccRecipients: [],
    bccRecipients: [],
    receivedAt: '2026-12-01T09:00:00.000Z',
    bodyHtml: '<p>C body</p>',
  } as unknown as NonNullable<ComposeProps['originalMessage']>;

  const restoredReply = {
    mode: 'reply' as const,
    originalMessage: messageC,
    initialTo: ['b@risa.gov.rw'],
    initialCc: ['cc-b@risa.gov.rw'],
    initialSubject: 'Re: Budget ceiling',
    initialBody: '<p>my text</p><div>On Mon, B wrote:</div><blockquote>B body</blockquote>',
    initialReplyToId: 'msg-B',
    initialBodyIsFinal: true,
  };

  it('restores a queued reply to its own recipients, not the message that is open', async () => {
    renderComposeWith(restoredReply);

    // What the user sees is the message they wrote, addressed as they addressed it.
    expect((subjectInput() as HTMLInputElement).value).toBe('Re: Budget ceiling');
    expect(screen.getByText('b@risa.gov.rw')).toBeInTheDocument();
    expect(screen.queryByText('c@risa.gov.rw')).toBeNull();

    // And what is queued carries the same, down to the thread it belongs to.
    await clickSend();
    const sent = enqueueSpy.mock.calls[0][0].payload.message;
    expect(sent.to).toEqual(['b@risa.gov.rw']);
    expect(sent.cc).toEqual(['cc-b@risa.gov.rw']);
    expect(sent.subject).toBe('Re: Budget ceiling');
    expect(sent.replyToId).toBe('msg-B');
  });

  it('does not quote the original a second time into a restored body', async () => {
    renderComposeWith(restoredReply);

    await clickSend();
    const sent = enqueueSpy.mock.calls[0][0].payload.message;
    expect(sent.body).not.toContain('wrote:');
    expect(sent.body).not.toContain('<blockquote');
  });

  it('still derives recipients from the original when the caller supplies none', async () => {
    // The inline reply in ThreadView: no To/Cc/Subject inputs of its own, so it
    // keeps deriving them from the message being answered — but its restored
    // body is final all the same.
    renderComposeWith({
      mode: 'reply',
      originalMessage: messageC,
      initialBody: '<p>my text</p><div>On Mon, C wrote:</div><blockquote>C body</blockquote>',
      initialBodyIsFinal: true,
    });

    await clickSend();
    const sent = enqueueSpy.mock.calls[0][0].payload.message;
    expect(sent.to).toEqual(['c@risa.gov.rw']);
    expect(sent.subject).toBe('Re: Procurement schedule');
    expect(sent.replyToId).toBe('msg-C');
    expect(sent.body).not.toContain('wrote:');
  });

  it('puts a restored body into an editor that appears after the first render', async () => {
    // The thread's inline composer MOUNTS on restore, so TipTap hands back null
    // for the first render and the open-effect's setContent lands on nothing.
    // The restored text must survive that, or Undo delivers an empty message.
    editorStub.deferred = true;
    renderComposeWith(restoredReply);
    await act(async () => {});

    await clickSend();
    const sent = enqueueSpy.mock.calls[0][0].payload.message;
    expect(sent.body).toContain('my text');
    // Exactly what was restored: nothing dropped, nothing quoted on top.
    expect(sent.body).toBe(restoredReply.initialBody);
  });

  it('still quotes the original on an ordinary reply', async () => {
    renderComposeWith({ mode: 'reply', originalMessage: messageC });

    await clickSend();
    const sent = enqueueSpy.mock.calls[0][0].payload.message;
    expect(sent.to).toEqual(['c@risa.gov.rw']);
    expect(sent.replyToId).toBe('msg-C');
    expect(sent.body).toContain('wrote:');
    expect(sent.body).toContain('<blockquote');
  });

  it('says so, and hands nothing back, when the Undo itself fails', async () => {
    discardSendSpy.mockRejectedValueOnce(new Error('Dexie is gone'));
    const onRestoreQueued = vi.fn();
    renderComposeWith({ initialTo: ['a@b.c'], initialSubject: 'Budget', onRestoreQueued });

    await clickSend();
    const [, opts] = toastMessageSpy.mock.calls[0];
    await act(async () => {
      opts.action.onClick();
    });

    expect(toastErrorSpy).toHaveBeenCalledWith('Could not cancel the send');
    // The send is still queued — a composer here would risk a second copy.
    expect(onRestoreQueued).not.toHaveBeenCalled();
  });
});

afterEach(() => {
  vi.useRealTimers();
});

const tokens = (el: Element) => el.className.split(/\s+/);

describe('ComposeModal width ladder', () => {
  it('widens the floating modal on laptop and desktop viewports', () => {
    const { container } = renderCompose();
    const t = tokens(container.querySelector('.fixed.z-50') as HTMLElement);
    expect(t).toContain('sm:w-[680px]');
    expect(t).toContain('lg:w-[920px]');
    expect(t).toContain('[@media(min-width:1440px)]:w-[1040px]');
    expect(t).toContain('max-w-[calc(100vw-2rem)]');
  });

  it('keeps the minimised pill at 680px', () => {
    const { container } = renderCompose();
    fireEvent.click(screen.getByTitle('Minimise'));
    const t = tokens(container.querySelector('.fixed.z-50') as HTMLElement);
    expect(t).toContain('sm:w-[680px]');
    expect(t).not.toContain('lg:w-[920px]');
    expect(t).not.toContain('[@media(min-width:1440px)]:w-[1040px]');
  });
});

describe('ComposeModal AI options disclosure', () => {
  function renderSuggest() {
    editorStub.deferred = true;
    return renderComposeWith({
      mode: 'reply',
      originalMessage: { id: 'm', subject: 's', fromEmail: 'a@risa.gov.rw', fromName: 'A',
        toRecipients: [], ccRecipients: [], bccRecipients: [], receivedAt: '2026-12-01T09:00:00.000Z',
        bodyHtml: '<p>x</p>' } as any,
      autoSuggestReply: true,
    });
  }
  const toggle = () => screen.getByRole('button', { name: /options/i });

  it('hides the intent and length pills behind a single control by default', async () => {
    renderSuggest();
    await waitFor(() => expect(toggle()).toBeTruthy());
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Acknowledge')).toBeNull();
    expect(screen.queryByText('Brief')).toBeNull();
  });

  it('reveals the pills when that control is pressed, and hides them again', async () => {
    renderSuggest();
    await waitFor(() => expect(toggle()).toBeTruthy());
    fireEvent.click(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Acknowledge')).toBeTruthy();
    expect(screen.getByText('Brief')).toBeTruthy();
    fireEvent.click(toggle());
    expect(screen.queryByText('Acknowledge')).toBeNull();
  });

  it('still runs a suggestion when an intent pill is chosen after revealing', async () => {
    renderSuggest();
    await waitFor(() => expect(toggle()).toBeTruthy());
    await waitFor(() => expect(suggestReply).toHaveBeenCalled());
    vi.mocked(suggestReply).mockClear();
    fireEvent.click(toggle());
    await act(async () => { fireEvent.click(screen.getByText('Decline')); });
    await waitFor(() => expect(suggestReply).toHaveBeenCalledTimes(1));
    expect(vi.mocked(suggestReply).mock.calls[0][2]).toMatchObject({ intent: 'decline', length: 'standard' });
  });
});
