import { describe, it, expect } from 'vitest';
import { OfflineDB } from './db';
import type { OutboxOp } from './db';
import type { MailSendPayload } from './mailSend';

describe('attachments through the outbox table', () => {
  it('a File does NOT survive a write/read cycle through the outbox table (so attachments are not queued)', async () => {
    const db = new OfflineDB(`att-${crypto.randomUUID()}`);
    await db.open();
    const file = new File([new Uint8Array([1, 2, 3])], 'memo.pdf', { type: 'application/pdf' });
    const id = 'op-att-1';
    const op: OutboxOp = {
      id,
      kind: 'mail.send',
      payload: { message: {}, attachments: [file] } as unknown as MailSendPayload,
      status: 'pending',
      attempts: 0,
      maxAttempts: 5,
      createdAt: 1,
      scheduledAt: 1,
    };
    await db.outbox.add(op);
    const back = (await db.outbox.get(id))!.payload as MailSendPayload;
    db.close();

    // Experiment result (Task 7): the File does NOT survive. It comes back as
    // `{}` - no name, no bytes - which is why ComposeModal sends attachments
    // inline and never enqueues them. This pins that decision: if it ever
    // starts round-tripping (new fake-indexeddb, or Chrome confirmed in Task
    // 12), revisit the inline branch in handleSend rather than just flipping this.
    expect(back.attachments).toHaveLength(1);
    expect(back.attachments[0]).not.toBeInstanceOf(File);
    expect((back.attachments[0] as { name?: string }).name).toBeUndefined();
  });
});
