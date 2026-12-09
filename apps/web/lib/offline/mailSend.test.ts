import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { OutboxOp } from './db';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ApiError: actual.ApiError,
    api: {
      mail: {
        send: vi.fn(),
        sendWithFiles: vi.fn(),
        discardDraft: vi.fn(),
      },
    },
  };
});

import { api, ApiError } from '@/lib/api';
import { mailSendHandler, MAIL_SEND_KIND, type MailSendPayload } from './mailSend';

const mail = api.mail as unknown as {
  send: ReturnType<typeof vi.fn>;
  sendWithFiles: ReturnType<typeof vi.fn>;
  discardDraft: ReturnType<typeof vi.fn>;
};

const op = {} as OutboxOp;

function makePayload(over: Partial<MailSendPayload> = {}): MailSendPayload {
  return {
    message: { to: ['a@x.rw'], cc: ['c@x.rw'], subject: 'Hello', body: '<p>hi</p>' },
    attachments: [],
    savedDraftId: null,
    compose: { mode: 'new' },
    ...over,
  };
}

describe('mailSendHandler', () => {
  beforeEach(() => {
    mail.send.mockReset().mockResolvedValue({});
    mail.sendWithFiles.mockReset().mockResolvedValue({});
    mail.discardDraft.mockReset().mockResolvedValue({});
  });

  it('uses the mail.send kind', () => {
    expect(MAIL_SEND_KIND).toBe('mail.send');
  });

  it('sends via api.mail.send with noAuthRedirect and the exact message object', async () => {
    const payload = makePayload();
    await mailSendHandler(payload, op);
    expect(mail.send).toHaveBeenCalledWith(payload.message, { noAuthRedirect: true });
    expect(mail.sendWithFiles).not.toHaveBeenCalled();
  });

  it('uses sendWithFiles when attachments are present, passing the File list', async () => {
    const payload = makePayload({ attachments: [new File(['x'], 'a.txt')] });
    await mailSendHandler(payload, op);
    expect(mail.sendWithFiles).toHaveBeenCalledWith(payload.message, payload.attachments, {
      noAuthRedirect: true,
    });
    expect(mail.send).not.toHaveBeenCalled();
  });

  it('discards the saved draft only after the send resolves', async () => {
    const order: string[] = [];
    mail.send.mockImplementation(async () => {
      order.push('send');
    });
    mail.discardDraft.mockImplementation(async () => {
      order.push('discard');
    });
    await mailSendHandler(makePayload({ savedDraftId: 'draft-1' }), op);
    expect(mail.discardDraft).toHaveBeenCalledWith('draft-1');
    expect(order).toEqual(['send', 'discard']);
  });

  it('does not call discardDraft when savedDraftId is null', async () => {
    await mailSendHandler(makePayload({ savedDraftId: null }), op);
    expect(mail.discardDraft).not.toHaveBeenCalled();
  });

  it('does not discard the draft when the send rejects', async () => {
    mail.send.mockRejectedValue(new Error('boom'));
    await expect(mailSendHandler(makePayload({ savedDraftId: 'draft-1' }), op)).rejects.toThrow('boom');
    expect(mail.discardDraft).not.toHaveBeenCalled();
  });

  it('does not discard the draft when sendWithFiles rejects', async () => {
    mail.sendWithFiles.mockRejectedValue(new Error('boom'));
    const payload = makePayload({ savedDraftId: 'draft-1', attachments: [new File(['x'], 'a.txt')] });
    await expect(mailSendHandler(payload, op)).rejects.toThrow('boom');
    expect(mail.discardDraft).not.toHaveBeenCalled();
  });

  it('still resolves when discardDraft fails', async () => {
    mail.discardDraft.mockRejectedValue(new Error('discard failed'));
    await expect(mailSendHandler(makePayload({ savedDraftId: 'draft-1' }), op)).resolves.toBeUndefined();
    expect(mail.discardDraft).toHaveBeenCalledWith('draft-1');
  });

  it('rewrites a 401 ApiError into a sign-in instruction', async () => {
    mail.send.mockRejectedValue(new ApiError('Unauthorized', 401));
    await expect(mailSendHandler(makePayload(), op)).rejects.toThrow('Session expired — sign in and retry');
  });

  it('passes a non-401 error message through unchanged', async () => {
    mail.send.mockRejectedValue(new ApiError('subject must not be empty', 400));
    await expect(mailSendHandler(makePayload(), op)).rejects.toThrow('subject must not be empty');
  });
});
