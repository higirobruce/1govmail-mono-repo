import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent, waitFor, act } from '@testing-library/react';
import { toast } from 'sonner';
import type { QueuedSend } from '@/lib/offline/provider';
import { SendInFlightError } from '@/lib/offline/outbox';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
const retrySend = vi.fn();
const discardSend = vi.fn();
let sends: QueuedSend[] = [];

vi.mock('@/lib/offline/provider', () => ({
  useOffline: () => ({ sends, retrySend, discardSend }),
}));

import OutboxList, { OUTBOX_VIEW_ID } from './OutboxList';

function make(over: Partial<QueuedSend> & { id: string }, to = ['a@x.gov.rw'], subject = 'Hello'): QueuedSend {
  return {
    status: 'failed',
    lastError: 'Session expired — sign in and retry',
    createdAt: Date.now() - 60_000,
    payload: {
      message: { to, subject, body: '<p>hi</p>' },
      attachments: [],
      savedDraftId: null,
      compose: { mode: 'new' },
    },
    ...over,
  };
}

/** Capture a button's React onClick while it is still mounted. Calling it after
 *  the row has left simulates a click already in flight when the queue changed;
 *  fireEvent on a detached node never reaches React, so it could not fail. */
function captureHandler(btn: HTMLElement): () => unknown {
  const key = Object.keys(btn).find((k) => k.startsWith('__reactProps'))!;
  return (btn as any)[key].onClick;
}

beforeEach(() => {
  vi.mocked(toast.error).mockClear();
  retrySend.mockReset().mockResolvedValue(undefined);
  discardSend.mockReset().mockResolvedValue(undefined);
  sends = [];
});

describe('OutboxList', () => {
  it('exports a sentinel that is not a folder id', () => {
    expect(OUTBOX_VIEW_ID).toBe('__outbox__');
  });

  // Order is the provider's guarantee (it sorts createdAt descending); the list
  // renders `sends` as given, so this pins rendering order, not sorting.
  it('renders one row per queued send in the order given, naming the addressee', () => {
    sends = [
      make({ id: 'new' }, ['alice@x.gov.rw', 'bob@x.gov.rw'], 'Newest subject'),
      make({ id: 'old' }, ['carol@x.gov.rw'], 'Oldest subject'),
    ];
    render(<OutboxList onEdit={vi.fn()} />);
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText(/alice@x\.gov\.rw, bob@x\.gov\.rw/)).toBeTruthy();
    expect(within(rows[0]).getByText('Newest subject')).toBeTruthy();
    expect(within(rows[1]).getByText(/carol@x\.gov\.rw/)).toBeTruthy();
  });

  it('shows the failure reason on a failed row', () => {
    sends = [make({ id: '1' })];
    render(<OutboxList onEdit={vi.fn()} />);
    expect(screen.getByText('Session expired — sign in and retry')).toBeTruthy();
  });

  it('labels a due-but-unsent row as sending rather than failed', () => {
    sends = [make({ id: '1', status: 'pending', lastError: undefined }), make({ id: '2', status: 'running', lastError: undefined })];
    render(<OutboxList onEdit={vi.fn()} />);
    expect(screen.getAllByText('Sending…')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
  });

  it('Retry calls retrySend with the op id, on failed rows only', async () => {
    sends = [make({ id: 'p', status: 'pending', lastError: undefined }), make({ id: 'f' })];
    render(<OutboxList onEdit={vi.fn()} />);
    const retries = screen.getAllByRole('button', { name: /retry/i });
    expect(retries).toHaveLength(1);
    fireEvent.click(retries[0]);
    expect(retrySend).toHaveBeenCalledWith('f');
    await waitFor(() => expect((retries[0] as HTMLButtonElement).disabled).toBe(false));
  });

  it('Retry on a row that has just vanished does nothing', async () => {
    sends = [make({ id: 'f' }), make({ id: 'keep' })];
    const { rerender } = render(<OutboxList onEdit={vi.fn()} />);
    const stale = captureHandler(screen.getAllByRole('button', { name: /retry/i })[0]);
    sends = [make({ id: 'keep' })];
    rerender(<OutboxList onEdit={vi.fn()} />);
    await act(async () => { await stale(); });
    expect(retrySend).not.toHaveBeenCalled();
  });

  it('re-enables Retry after a no-op retry instead of claiming progress', async () => {
    sends = [make({ id: 'f' })];
    render(<OutboxList onEdit={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    await waitFor(() => expect((screen.getByRole('button', { name: /retry/i }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByText('Session expired — sign in and retry')).toBeTruthy();
  });

  it('Discard calls discardSend with the op id', async () => {
    sends = [make({ id: 'x' })];
    render(<OutboxList onEdit={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /discard/i }));
    await waitFor(() => expect(discardSend).toHaveBeenCalledWith('x'));
  });

  it('Edit hands the payload to onEdit and discards the op', async () => {
    sends = [make({ id: 'e' }, ['z@x.gov.rw'], 'Fix me')];
    const onEdit = vi.fn();
    render(<OutboxList onEdit={onEdit} />);
    fireEvent.click(screen.getByRole('button', { name: /edit/i }));
    await waitFor(() => expect(onEdit).toHaveBeenCalledWith(sends[0].payload));
    expect(discardSend).toHaveBeenCalledWith(sends[0].id);
  });

  it('Edit does not hand over, and says so, when the discard fails', async () => {
    sends = [make({ id: 'e' })];
    discardSend.mockRejectedValue(new Error('db locked'));
    const onEdit = vi.fn();
    render(<OutboxList onEdit={onEdit} />);
    fireEvent.click(screen.getByRole('button', { name: /edit/i }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not open this for editing', expect.anything()));
    expect(onEdit).not.toHaveBeenCalled();
  });

  it('Edit hands over only after the discard has settled', async () => {
    sends = [make({ id: 'e' })];
    let release!: () => void;
    discardSend.mockReturnValue(new Promise<void>((r) => { release = r; }));
    const onEdit = vi.fn();
    render(<OutboxList onEdit={onEdit} />);
    fireEvent.click(screen.getByRole('button', { name: /edit/i }));
    await act(async () => { await Promise.resolve(); });
    expect(discardSend).toHaveBeenCalledWith('e');
    expect(onEdit).not.toHaveBeenCalled();
    await act(async () => { release(); });
    await waitFor(() => expect(onEdit).toHaveBeenCalledWith(sends[0].payload));
  });

  it('Edit on a row that has just vanished does nothing', async () => {
    sends = [make({ id: 'e' }), make({ id: 'keep' })];
    const onEdit = vi.fn();
    const { rerender } = render(<OutboxList onEdit={onEdit} />);
    const staleBtn = screen.getAllByRole('button', { name: /edit/i })[0];
    const stale = captureHandler(staleBtn);
    sends = [make({ id: 'keep' })];
    rerender(<OutboxList onEdit={onEdit} />);
    expect(staleBtn.isConnected).toBe(false);
    await act(async () => { await stale(); });
    expect(discardSend).not.toHaveBeenCalled();
    expect(onEdit).not.toHaveBeenCalled();
  });

  it('a repeat Edit while the first is in flight opens one copy only', async () => {
    sends = [make({ id: 'e' })];
    let release!: () => void;
    discardSend.mockReturnValue(new Promise<void>((r) => { release = r; }));
    const onEdit = vi.fn();
    render(<OutboxList onEdit={onEdit} />);
    const btn = screen.getByRole('button', { name: /edit/i });
    const props = Object.keys(btn).find((k) => k.startsWith('__reactProps'))!;
    // Two invocations before any re-render, as a fast double-click produces.
    const handler = (btn as any)[props].onClick;
    await act(async () => { handler(); handler(); });
    fireEvent.click(btn);
    await act(async () => { release(); });
    await waitFor(() => expect(onEdit).toHaveBeenCalled());
    expect(discardSend).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it('a repeat Retry in the same tick calls retrySend once', async () => {
    sends = [make({ id: 'f' })];
    let release!: () => void;
    retrySend.mockReturnValue(new Promise<void>((r) => { release = r; }));
    render(<OutboxList onEdit={vi.fn()} />);
    const handler = captureHandler(screen.getByRole('button', { name: /retry/i }));
    await act(async () => { handler(); handler(); });
    await act(async () => { release(); });
    expect(retrySend).toHaveBeenCalledTimes(1);
    expect(retrySend).toHaveBeenCalledWith('f');
  });

  it('Discard says so when it fails', async () => {
    sends = [make({ id: 'x' })];
    discardSend.mockRejectedValue(new Error('db locked'));
    render(<OutboxList onEdit={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /discard/i }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not discard this message', expect.anything()));
  });

  it('offers neither Edit nor Discard on a row the runner has claimed, and says why', () => {
    sends = [make({ id: 'r', status: 'running', lastError: undefined })];
    render(<OutboxList onEdit={vi.fn()} />);

    const editBtn = screen.getByRole('button', { name: /edit/i }) as HTMLButtonElement;
    const discardBtn = screen.getByRole('button', { name: /discard/i }) as HTMLButtonElement;
    expect(editBtn.disabled).toBe(true);
    expect(discardBtn.disabled).toBe(true);
    expect(screen.getByText('Too late to edit or discard — this one is on its way.')).toBeTruthy();
  });

  it('a click already in flight against a running row reaches neither discardSend nor onEdit', async () => {
    // The dead button is not the whole guard: a click captured while the row
    // was still pending must be dropped once the runner has claimed it.
    sends = [make({ id: 'r', status: 'pending', lastError: undefined })];
    const onEdit = vi.fn();
    const { rerender } = render(<OutboxList onEdit={onEdit} />);
    const staleEdit = captureHandler(screen.getByRole('button', { name: /edit/i }));
    const staleDiscard = captureHandler(screen.getByRole('button', { name: /discard/i }));

    sends = [make({ id: 'r', status: 'running', lastError: undefined })];
    rerender(<OutboxList onEdit={onEdit} />);

    await act(async () => { await staleEdit(); });
    await act(async () => { await staleDiscard(); });

    expect(discardSend).not.toHaveBeenCalled();
    expect(onEdit).not.toHaveBeenCalled();
  });

  it('a refusal from the queue is reported as in-flight, not as a failed discard', async () => {
    // Another tab claimed the row: this tab's own UI still shows it as failed,
    // so only the queue's refusal can tell the user what happened.
    sends = [make({ id: 'x' })];
    discardSend.mockRejectedValue(new SendInFlightError());
    render(<OutboxList onEdit={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /discard/i }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('This message is already being sent', {
        description: 'It is too late to cancel. Check Sent to see whether it went out.',
      }),
    );
    expect(toast.error).not.toHaveBeenCalledWith(
      'Could not discard this message',
      expect.anything(),
    );
  });

  it('Edit reports a queue refusal as in-flight and hands nothing over', async () => {
    sends = [make({ id: 'e' })];
    discardSend.mockRejectedValue(new SendInFlightError());
    const onEdit = vi.fn();
    render(<OutboxList onEdit={onEdit} />);

    fireEvent.click(screen.getByRole('button', { name: /edit/i }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('This message is already being sent', {
        description: 'It is too late to cancel. Check Sent to see whether it went out.',
      }),
    );
    expect(onEdit).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalledWith(
      'Could not open this for editing',
      expect.anything(),
    );
  });

  it('falls back to a plain line when a failed row has no error text', () => {
    sends = [make({ id: '1', lastError: '' })];
    render(<OutboxList onEdit={vi.fn()} />);
    expect(screen.getByText('Send failed')).toBeTruthy();
  });

  it('renders an empty state when there is nothing queued', () => {
    render(<OutboxList onEdit={vi.fn()} />);
    expect(screen.getByText(/messages you send that are waiting or failed appear here/i)).toBeTruthy();
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });

  it('offers no checkbox, star or context menu', () => {
    sends = [make({ id: '1' })];
    const { container } = render(<OutboxList onEdit={vi.fn()} />);
    expect(container.querySelector('input[type=checkbox]')).toBeNull();
    expect(container.querySelector('[role=checkbox]')).toBeNull();
    expect(screen.queryByRole('button', { name: /star/i })).toBeNull();
    expect(container.querySelector('[draggable]')).toBeNull();
  });
});
