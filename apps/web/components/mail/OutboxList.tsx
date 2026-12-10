'use client';

import { useRef, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { Loader2, AlertTriangle, Send } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { useOffline, type QueuedSend } from '@/lib/offline/provider';
import { SendInFlightError } from '@/lib/offline/outbox';
import type { MailSendPayload } from '@/lib/offline/mailSend';

// Re-exported so existing importers of this module keep working; the constant
// itself lives in lib/ so the sidebar can read it without pulling in this view.
export { OUTBOX_VIEW_ID } from '@/lib/mail/outboxView';

/** Why Edit and Discard are dead on a row the runner has claimed. A disabled
 *  button with no explanation reads as a bug; this says what is going on. */
const IN_FLIGHT_HINT = 'Too late to edit or discard — this one is on its way.';

/**
 * Queued and failed sends. A dedicated list rather than MailList: every MailList
 * row affordance (selection, swipe, context menu, star) acts on a provider
 * message id, and a queued send has none. Rows name the ADDRESSEE, like every
 * other sent-like folder (SENT_LIKE_FOLDER_PATHS).
 */
export default function OutboxList({ onEdit }: { onEdit: (payload: MailSendPayload) => void }) {
  const { sends, retrySend, discardSend } = useOffline();
  const [retrying, setRetrying] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Set<string>>(new Set());
  // Synchronous twin of `editing`: two clicks can land before a re-render.
  const editingIds = useRef<Set<string>>(new Set());

  // Latest ids, so a click on a row that has just left the queue is dropped
  // rather than sent to retrySend, which would silently no-op on a stale id.
  // A row the runner has claimed is deliberately NOT in here: its request is
  // already out, so neither editing nor discarding it is an honest offer.
  const liveIds = useRef<Set<string>>(new Set());
  liveIds.current = new Set(sends.filter((s) => s.status !== 'running').map((s) => s.id));

  // Synchronous twin of `retrying`, for the same reason as `editingIds`.
  const retryingIds = useRef<Set<string>>(new Set());

  const retry = async (id: string) => {
    if (!liveIds.current.has(id) || retryingIds.current.has(id)) return;
    retryingIds.current.add(id);
    setRetrying((prev) => new Set(prev).add(id));
    try {
      await retrySend(id);
    } catch {
      // The row keeps showing its own status; nothing local claims progress.
    } finally {
      retryingIds.current.delete(id);
      setRetrying((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  /** The one message for a discard that the queue refused because the request
   *  is already out. Shared by Discard and Edit, which both discard first. */
  const warnInFlight = () => {
    toast.error('This message is already being sent', {
      description: 'It is too late to cancel. Check Sent to see whether it went out.',
    });
  };

  const discard = async (id: string) => {
    if (!liveIds.current.has(id)) return;
    try {
      await discardSend(id);
    } catch (err) {
      if (err instanceof SendInFlightError) {
        warnInFlight();
        return;
      }
      toast.error('Could not discard this message', {
        description: 'The message is still in your Outbox.',
      });
    }
  };

  const edit = async (send: QueuedSend) => {
    // A queued op and an editable copy of the same message must never coexist,
    // or Send delivers it twice. Discard first; hand over only once it is gone,
    // and only once: a repeat click must not open a second editable copy.
    if (!liveIds.current.has(send.id) || editingIds.current.has(send.id)) return;
    editingIds.current.add(send.id);
    setEditing(new Set(editingIds.current));
    try {
      await discardSend(send.id);
    } catch (err) {
      if (err instanceof SendInFlightError) {
        warnInFlight();
      } else {
        toast.error('Could not open this for editing', {
          description: 'The message is still in your Outbox.',
        });
      }
      return;
    } finally {
      editingIds.current.delete(send.id);
      setEditing(new Set(editingIds.current));
    }
    onEdit(send.payload);
  };

  if (sends.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center">
        <Send className="h-8 w-8 text-ink-3" aria-hidden />
        <p className="text-body font-semibold text-foreground">Outbox is empty</p>
        <p className="text-ui text-ink-3">
          Messages you send that are waiting or failed appear here, so you can retry, edit or discard them.
        </p>
      </div>
    );
  }

  return (
    <ul className="flex flex-col gap-1 p-2" aria-label="Outbox">
      {sends.map((send) => {
        const failed = send.status === 'failed';
        // Claimed by the runner: the request is out and cannot be recalled.
        // Edit would hand back an editable copy of a message already on its
        // way, and Discard would report a cancellation that never happened.
        const inFlight = send.status === 'running';
        const { to, subject } = send.payload.message;
        return (
          <li key={send.id} className="rounded-2xl bg-muted/30 px-2.5 py-2.5">
            <div className="flex items-baseline justify-between gap-2 mb-0.5">
              <span className="text-body truncate text-foreground">
                <span className="text-ink-3 font-normal">To: </span>
                {to.join(', ')}
              </span>
              <span className="shrink-0 tabular-nums text-micro font-normal text-ink-3">
                {formatDistanceToNow(send.createdAt, { addSuffix: true })}
              </span>
            </div>
            <p className="text-ui truncate mb-1 text-foreground">{subject || '(no subject)'}</p>
            <p
              className={cn(
                'flex items-start gap-1.5 text-ui leading-snug',
                failed ? 'text-destructive' : 'text-ink-3',
              )}
            >
              {failed ? (
                <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" aria-hidden />
              ) : (
                <Loader2 className="h-3.5 w-3.5 mt-0.5 shrink-0 animate-spin" aria-hidden />
              )}
              <span>{failed ? send.lastError || 'Send failed' : 'Sending…'}</span>
            </p>
            <div className="flex items-center gap-1.5 mt-2">
              {failed && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={retrying.has(send.id)}
                  onClick={() => retry(send.id)}
                  aria-label={`Retry sending to ${to.join(', ')}`}
                >
                  Retry
                </Button>
              )}
              <Button
                size="xs"
                variant="outline"
                disabled={inFlight || editing.has(send.id)}
                title={inFlight ? IN_FLIGHT_HINT : undefined}
                onClick={() => edit(send)}
                aria-label={`Edit message to ${to.join(', ')}`}
              >
                Edit
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={inFlight}
                title={inFlight ? IN_FLIGHT_HINT : undefined}
                onClick={() => discard(send.id)}
                aria-label={`Discard message to ${to.join(', ')}`}
              >
                Discard
              </Button>
              {inFlight && (
                <span className="text-micro leading-snug text-ink-3">{IN_FLIGHT_HINT}</span>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
