import { api, ApiError } from '@/lib/api';
import type { Handler } from './runner';

export const MAIL_SEND_KIND = 'mail.send';

export interface MailSendMessage {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
  replyToId?: string;
  replyType?: 'r' | 'w';
  forwardedAttachments?: Array<{ mid: string; part: string }>;
}

export interface MailSendPayload {
  /** Exactly the object handleSend builds today, verbatim. */
  message: MailSendMessage;
  attachments: File[];
  /** Discarded only on success. Null when the user never saved a draft. */
  savedDraftId: string | null;
  /** Restores a composer on Undo or on Outbox > Edit. */
  compose: { mode: 'new' | 'reply' | 'replyAll' | 'forward' };
}

const SESSION_EXPIRED = 'Session expired — sign in and retry';

/**
 * Queue handler for mail.send. Register with maxAttempts: 1 — the server has
 * no idempotency key, so an automatic retry would be a real second delivery.
 */
export const mailSendHandler: Handler<MailSendPayload> = async (p) => {
  const opts = { noAuthRedirect: true };
  try {
    if (p.attachments.length > 0) {
      await api.mail.sendWithFiles(p.message, p.attachments, opts);
    } else {
      await api.mail.send(p.message, opts);
    }
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) throw new Error(SESSION_EXPIRED);
    throw err;
  }
  // Success only: a failed send leaves the draft as the user's other copy.
  // A discard failure must not turn a delivered message into a failed one.
  if (p.savedDraftId) await api.mail.discardDraft(p.savedDraftId).catch(() => {});
};
