import { describe, it, expect } from 'vitest';
import { File as NodeFile } from 'node:buffer';
import { OfflineDB } from './db';
import type { OutboxOp } from './db';
import type { MailSendPayload } from './mailSend';

describe('attachments through the outbox table', () => {
  // Do NOT build the File with the global `File` here. Under jsdom that is
  // jsdom's userland class, whose bytes live in private state; fake-indexeddb
  // clones via Node's structuredClone, which has no serializer for it and
  // degrades it to `{}` (no name, no bytes). A test written the obvious way
  // therefore reports a false failure - it cost Task 7 a wrong turn. Node's
  // native File goes through the identical path and round-trips correctly.
  // Chrome's native File into real IndexedDB is measured, not assumed:
  // Chrome 158, 2026-12-10, write -> close -> reopen fresh (as a reload
  // would) -> read gave {isFile:true, isBlob:true, ctor:"File",
  // name:"memo.pdf", type:"application/pdf", size:5, bytes:[1,2,3,4,5]}.
  // This test guards the plumbing; that measurement covers the browser.
  it('a File survives a write/read cycle through the outbox table', async () => {
    const db = new OfflineDB(`att-${crypto.randomUUID()}`);
    await db.open();
    const file = new NodeFile([new Uint8Array([1, 2, 3])], 'memo.pdf', { type: 'application/pdf' });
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
    const back = (await db.outbox.get(id))!.payload as unknown as { attachments: NodeFile[] };
    db.close();

    expect(back.attachments).toHaveLength(1);
    expect(back.attachments[0]).toBeInstanceOf(NodeFile);
    expect(back.attachments[0].name).toBe('memo.pdf');
    expect(back.attachments[0].type).toBe('application/pdf');
    expect(back.attachments[0].size).toBe(3);
    expect(new Uint8Array(await back.attachments[0].arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });
});
