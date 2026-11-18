import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { SecretCrypto } from '../common/crypto/secret-crypto';
import { ConnectorRegistry } from '../provider/connector/connector.registry';
import { ConnectorDefinition, ConnectorField } from '../provider/connector/connector.types';
import { ZimbraConnector } from '../provider/connector/definitions/zimbra.connector';
import { AdminInstitutionsService } from './admin-institutions.service';

const CAPS = {
  signatures: true, identities: true, serverPrefs: true, changePassword: true, twoFactor: true,
  structuredSearch: true, galSearch: true, freeBusy: true, attachmentUpload: true, inviteReply: true,
};

/**
 * Test-only connector that declares a secret field. Neither real connector
 * does today (Gmail is a non-goal), but the secrets column and its keep/clear/
 * presence rules are spec requirements pinned here.
 */
class SecretStubConnector implements ConnectorDefinition {
  key = 'stub';
  label = 'Stub';
  description = 'test';
  capabilities: any = CAPS;
  fields: ConnectorField[] = [
    { key: 'host', label: 'Host', type: 'host' as const, required: true },
    { key: 'clientSecret', label: 'Client secret', type: 'password' as const, required: false, secret: true },
  ];
  lastSecrets: Record<string, string> | undefined;
  provider(): any { return {}; }
  normalize(c: Record<string, unknown>) { return { ...c }; }
  validate(c: Record<string, unknown>) { return c.host ? [] : [{ field: 'host', message: 'Host is required.' }]; }
  async testConnection(_c: any, secrets: Record<string, string>, probe: { email: string; password: string }) {
    this.lastSecrets = secrets;
    // Hostile: a careless connector echoes the probe password back in its message.
    return { ok: false, latencyMs: 5, message: `rejected ${probe.email} / ${probe.password}` };
  }
  available(): { ok: true } | { ok: false; reason: string } { return { ok: true as const }; }
}

class UnavailableConnector extends SecretStubConnector {
  key = 'down';
  constructor() {
    super();
    Object.defineProperty(this, 'capabilities', { get() { throw new Error('no provider'); } });
  }
  available() { return { ok: false as const, reason: 'MAIL_CRED_KEY is not set.' }; }
}

function makePrisma() {
  const institutions = new Map<string, any>();
  const users: any[] = [];
  const sessions: any[] = [];
  const health: any[] = [];
  const matchInst = (r: any, where: any) =>
    Object.entries(where).every(([k, v]) => {
      if (k === 'NOT') return !matchInst(r, v);
      return r[k] === v;
    });
  const prisma: any = {
    institutions, users, sessions, health,
    institution: {
      findUnique: jest.fn(async ({ where }: any) => institutions.get(where.id) ?? null),
      findFirst: jest.fn(async ({ where }: any) => [...institutions.values()].find((r) => matchInst(r, where)) ?? null),
      findMany: jest.fn(async () => [...institutions.values()].sort((a, b) => a.position - b.position)),
      create: jest.fn(async ({ data }: any) => {
        const row = { enabled: true, position: 0, ewsDomain: null, emailDomain: null, secrets: null,
          capabilityOverrides: {}, policy: {}, lastHealthOk: null, lastHealthAt: null, ...data };
        institutions.set(data.id, row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = { ...institutions.get(where.id), ...data };
        institutions.set(where.id, row);
        return row;
      }),
    },
    user: {
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = users.filter((u) => u.institutionId === where.institutionId);
        hit.forEach((u) => Object.assign(u, data));
        return { count: hit.length };
      }),
    },
    session: {
      count: jest.fn(async ({ where }: any) => {
        const ids = new Set(users.filter((u) => u.institutionId === where.user.institutionId).map((u) => u.id));
        return sessions.filter((x) => ids.has(x.userId) && x.expiresAt > where.expiresAt.gt).length;
      }),
      deleteMany: jest.fn(async ({ where }: any) => {
        const ids = new Set(users.filter((u) => u.institutionId === where.user.institutionId).map((u) => u.id));
        const keep = sessions.filter((s) => !ids.has(s.userId));
        const count = sessions.length - keep.length;
        sessions.splice(0, sessions.length, ...keep);
        return { count };
      }),
    },
    $queryRaw: jest.fn(async () => {
      const byInst = new Map<string, number>();
      for (const sess of sessions) {
        if (!(sess.expiresAt > new Date())) continue;
        const inst = users.find((u) => u.id === sess.userId)?.institutionId;
        if (inst) byInst.set(inst, (byInst.get(inst) ?? 0) + 1);
      }
      return [...byInst].map(([institutionId, n]) => ({ institutionId, n }));
    }),
    connectorHealth: {
      create: jest.fn(async ({ data }: any) => { const r = { id: `h${health.length}`, checkedAt: new Date(), ...data }; health.push(r); return r; }),
      findMany: jest.fn(async ({ where }: any) => health.filter((h) => !where || h.institutionId === where.institutionId).reverse()),
    },
    auditLog: { findMany: jest.fn(async ({ where }: any) => auditRows.filter((r) => !where?.adminUserId || r.adminUserId !== null)) },
    $transaction: jest.fn(async (ops: Promise<any>[]) => Promise.all(ops)),
  };
  const auditRows: any[] = [];
  prisma.auditRows = auditRows;
  return prisma;
}

const admin = { id: 'adm1', email: 'it@risa.gov.rw' };
const probe = { email: 'a@risa.gov.rw', password: 'hunter2' };

function make() {
  const prisma = makePrisma();
  const audit = { record: jest.fn(async () => undefined) } as any;
  const stub = new SecretStubConnector();
  const zimbraPost = jest.fn(async () => ({ status: 401, data: {} }));
  const zimbra = new ZimbraConnector({ capabilities: CAPS } as any, zimbraPost as any);
  const registry = new ConnectorRegistry([zimbra, stub, new UnavailableConnector()]);
  const crypto = new SecretCrypto('test-key');
  const service = new AdminInstitutionsService(prisma, registry, audit, crypto);
  const row = (id: string) => prisma.institutions.get(id);
  const decryptSecrets = (r: any) => (r.secrets ? JSON.parse(crypto.decrypt(r.secrets)) : {});
  const risa = {
    id: 'risa', label: 'RISA', provider: 'zimbra', emailDomain: 'risa.gov.rw',
    config: { host: 'mail.risa.gov.rw' }, testPassed: true,
  };
  const gmailish = { id: 'gmailish', label: 'Gmailish', provider: 'stub', emailDomain: 'g.example.com',
    config: { host: 'g.example.com' }, testPassed: true };
  return { prisma, audit, service, row, decryptSecrets, risa, gmailish, crypto, stub, zimbraPost };
}

describe('Review focus: cases a real administrator hits', () => {
  it('treats an emailDomain differing only by case or whitespace as a duplicate (409 naming the institution)', async () => {
    const { service, risa } = make();
    await service.create(admin, risa);
    const err = await service
      .create(admin, { ...risa, id: 'risa2', label: 'RISA 2', emailDomain: '  RISA.GOV.RW ', config: { host: 'x.example.com' } })
      .catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.message).toMatch(/already used by RISA/);
  });

  it('stores the normalized emailDomain', async () => {
    const { service, risa, row } = make();
    await service.create(admin, { ...risa, emailDomain: '  RISA.GOV.RW ' });
    expect(row('risa').emailDomain).toBe('risa.gov.rw');
  });

  it('never stores the probe password in the audit row, the health message or the result', async () => {
    const { service, audit, prisma, risa, gmailish } = make();
    const res = await service.test(admin, { provider: 'stub', config: { host: 'bad.host' } }, probe);
    expect(res.message).not.toContain('hunter2');
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain('hunter2');

    await service.create(admin, gmailish);
    const h = await service.checkHealth(admin, 'gmailish', probe);
    expect(h.message).not.toContain('hunter2');
    expect(JSON.stringify(prisma.health)).not.toContain('hunter2');
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain('hunter2');

    await service.create(admin, risa);
    await service.checkHealth(admin, 'risa', probe);
    expect(JSON.stringify(prisma.health)).not.toContain('hunter2');
  });

  it('keeps a stored secret when its field is omitted, and clears it only on an explicit null', async () => {
    const { service, gmailish, row, decryptSecrets } = make();
    await service.create(admin, { ...gmailish, secrets: { clientSecret: 's3cret' } });
    await service.update(admin, 'gmailish', { label: 'Renamed' });
    expect(decryptSecrets(row('gmailish')).clientSecret).toBe('s3cret');
    await service.update(admin, 'gmailish', { secrets: {} });
    expect(decryptSecrets(row('gmailish')).clientSecret).toBe('s3cret');
    await service.update(admin, 'gmailish', { secrets: { clientSecret: null }, saveWithoutTesting: true });
    expect(decryptSecrets(row('gmailish')).clientSecret).toBeUndefined();
    expect(row('gmailish').secrets).toBeNull();
  });

  it('never returns a secret value, only the set keys', async () => {
    const { service, gmailish } = make();
    const created = await service.create(admin, { ...gmailish, secrets: { clientSecret: 's3cret' } });
    expect(created.secretsSet).toEqual(['clientSecret']);
    expect(JSON.stringify(created)).not.toContain('s3cret');
    const detail = await service.findOne('gmailish');
    expect(detail.secretsSet).toEqual(['clientSecret']);
    expect(JSON.stringify(detail)).not.toContain('s3cret');
    const list = await service.list();
    expect(JSON.stringify(list)).not.toContain('s3cret');
    // and the stored blob is ciphertext
    expect(JSON.stringify((service as any).prisma.institutions.get('gmailish'))).not.toContain('s3cret');
  });

  it('keeps secret values out of the audit metadata, driven by the field schema', async () => {
    const { service, audit, gmailish } = make();
    await service.create(admin, { ...gmailish, secrets: { clientSecret: 's3cret' } });
    await service.update(admin, 'gmailish', { secrets: { clientSecret: 's3cret-two' }, label: 'New', saveWithoutTesting: true });
    const text = JSON.stringify(audit.record.mock.calls);
    expect(text).not.toContain('s3cret');
    const upd = audit.record.mock.calls.find((c: any[]) => c[0] === 'INSTITUTION_UPDATED');
    expect(upd[1].metadata.changes.label).toEqual({ from: 'Gmailish', to: 'New' });
    expect(upd[1].metadata.secretsChanged).toBe(true);
  });

  it('hands the stored (decrypted) secrets to the connector when re-testing, never to a response', async () => {
    const { service, gmailish, stub } = make();
    await service.create(admin, { ...gmailish, secrets: { clientSecret: 's3cret' } });
    const h = await service.checkHealth(admin, 'gmailish', probe);
    expect(stub.lastSecrets).toEqual({ clientSecret: 's3cret' });
    expect(JSON.stringify(h)).not.toContain('s3cret');
  });
});

describe('create', () => {
  it('requires a passing test', async () => {
    const { service, risa } = make();
    await expect(service.create(admin, { ...risa, testPassed: false })).rejects.toThrow(/test the connection/i);
  });

  it('normalizes then validates through the registry, returning { field, message } errors as a 400', async () => {
    const { service, risa, prisma } = make();
    const err: BadRequestException = await service.create(admin, { ...risa, config: { host: '' } }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err.getResponse() as any).errors[0]).toEqual(expect.objectContaining({ field: 'host', message: expect.any(String) }));
    expect(prisma.institutions.size).toBe(0);
  });

  it('writes the normalized config and the legacy host column in lockstep', async () => {
    const { service, risa, row } = make();
    await service.create(admin, { ...risa, config: { host: 'HTTPS://Mail.RISA.gov.rw/' } });
    expect(row('risa').config.host).toBe('mail.risa.gov.rw');
    expect(row('risa').host).toBe('mail.risa.gov.rw');
    expect(row('risa').createdByAdminId).toBe('adm1');
  });

  it('rejects a duplicate id and an unavailable or unknown provider', async () => {
    const { service, risa } = make();
    await service.create(admin, risa);
    await expect(service.create(admin, { ...risa, emailDomain: 'other.gov.rw' })).rejects.toBeInstanceOf(ConflictException);
    await expect(service.create(admin, { ...risa, id: 'x1', emailDomain: null, provider: 'down' })).rejects.toThrow(/MAIL_CRED_KEY/);
    await expect(service.create(admin, { ...risa, id: 'x2', emailDomain: null, provider: 'nope' })).rejects.toThrow(BadRequestException);
  });

  it('rejects a secret value smuggled through config or an undeclared secret key', async () => {
    const { service, gmailish } = make();
    await expect(service.create(admin, { ...gmailish, config: { host: 'h.example.com', clientSecret: 'leak' } })).rejects.toThrow(BadRequestException);
    await expect(service.create(admin, { ...gmailish, secrets: { notAField: 'v' } })).rejects.toThrow(BadRequestException);
  });

  it('records an INSTITUTION_CREATED audit row with the admin and the institution', async () => {
    const { service, risa, audit } = make();
    await service.create({ ...admin, ip: '9.9.9.9' }, risa);
    expect(audit.record).toHaveBeenCalledWith('INSTITUTION_CREATED', expect.objectContaining({
      adminUserId: 'adm1', resource: 'institution', resourceId: 'risa', ip: '9.9.9.9',
    }));
  });
});

describe('update', () => {
  it('refuses a change to id or provider after create', async () => {
    const { service, risa } = make();
    await service.create(admin, risa);
    await expect(service.update(admin, 'risa', { provider: 'ews' } as any)).rejects.toThrow(/cannot be changed/i);
    await expect(service.update(admin, 'risa', { id: 'other' } as any)).rejects.toThrow(/cannot be changed/i);
  });

  it('requires a passing test for a config change, and allows an explicit override', async () => {
    const { service, risa } = make();
    await service.create(admin, risa);
    await expect(service.update(admin, 'risa', { config: { host: 'new.host' }, testPassed: false })).rejects.toThrow(/test the connection/i);
    await expect(service.update(admin, 'risa', { config: { host: 'new.host' } })).rejects.toThrow(/test the connection/i);
    await expect(service.update(admin, 'risa', { config: { host: 'new.host' }, saveWithoutTesting: true })).resolves.toBeTruthy();
    await expect(service.update(admin, 'risa', { config: { host: 'tested.host' }, testPassed: true })).resolves.toBeTruthy();
  });

  it('needs no test when the config is unchanged (label, domain, capability edits)', async () => {
    const { service, risa } = make();
    await service.create(admin, risa);
    await expect(service.update(admin, 'risa', { label: 'RISA HQ', config: { host: 'mail.risa.gov.rw' } })).resolves.toMatchObject({ label: 'RISA HQ' });
  });

  it('does not require a test when the institution is disabled', async () => {
    const { service, risa } = make();
    await service.create(admin, risa);
    await service.setEnabled(admin, 'risa', false);
    await expect(service.update(admin, 'risa', { config: { host: 'new.host' } })).resolves.toBeTruthy();
  });

  it('merges a partial config over the stored one and keeps the legacy host in lockstep', async () => {
    const { service, risa, row } = make();
    await service.create(admin, risa);
    await service.update(admin, 'risa', { config: { timeoutMs: 5000 }, saveWithoutTesting: true });
    expect(row('risa').config).toMatchObject({ host: 'mail.risa.gov.rw', timeoutMs: 5000 });
    await service.update(admin, 'risa', { config: { host: 'mail2.risa.gov.rw' }, saveWithoutTesting: true });
    expect(row('risa').host).toBe('mail2.risa.gov.rw');
    expect(row('risa').updatedByAdminId).toBe('adm1');
  });

  it('applies the same emailDomain normalization and uniqueness on update, but not against itself', async () => {
    const { service, risa, gmailish } = make();
    await service.create(admin, risa);
    await service.create(admin, gmailish);
    await expect(service.update(admin, 'gmailish', { emailDomain: ' RISA.gov.rw' })).rejects.toThrow(/already used by RISA/);
    await expect(service.update(admin, 'risa', { emailDomain: 'RISA.gov.rw ' })).resolves.toBeTruthy();
  });

  it('404s for an unknown institution', async () => {
    const { service } = make();
    await expect(service.update(admin, 'nope', { label: 'x' })).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.findOne('nope')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects a capability override for a capability the connector does not declare', async () => {
    const { service, risa } = make();
    await service.create(admin, risa);
    await expect(service.update(admin, 'risa', { capabilityOverrides: { teleport: false } as any })).rejects.toThrow(BadRequestException);
    await expect(service.update(admin, 'risa', { capabilityOverrides: { galSearch: false } })).resolves.toMatchObject({ capabilityOverrides: { galSearch: false } });
  });
});

describe('setEnabled', () => {
  async function seeded() {
    const m = make();
    await m.service.create(admin, m.risa);
    await m.service.create(admin, { ...m.gmailish });
    m.prisma.users.push(
      { id: 'u1', institutionId: 'risa', authToken: 't', csrfToken: 'c' },
      { id: 'u2', institutionId: 'risa', authToken: 't', csrfToken: 'c' },
      { id: 'u3', institutionId: 'gmailish', authToken: 't', csrfToken: 'c' },
    );
    m.prisma.sessions.push(
      { id: 's1', userId: 'u1', expiresAt: new Date(Date.now() + 3600_000) }, { id: 's2', userId: 'u2', expiresAt: new Date(Date.now() + 3600_000) },
      { id: 's3', userId: 'u3', expiresAt: new Date(Date.now() + 3600_000) }, { id: 's4', userId: 'u3', expiresAt: new Date(Date.now() + 3600_000) }, { id: 's5', userId: 'u3', expiresAt: new Date(Date.now() + 3600_000) },
    );
    return m;
  }

  it('disabling revokes sessions and reports the count; editing does not', async () => {
    const { service, prisma } = await seeded();
    const r = await service.setEnabled(admin, 'risa', false);
    expect(r).toEqual({ enabled: false, revokedSessions: 2 });
    expect(prisma.sessions.filter((s: any) => ['u1', 'u2'].includes(s.userId))).toHaveLength(0);
    expect(prisma.users.find((u: any) => u.id === 'u1')).toMatchObject({ authToken: null, csrfToken: null });
    expect(prisma.users.find((u: any) => u.id === 'u3')).toMatchObject({ authToken: 't' });

    await service.update(admin, 'gmailish', { label: 'Gmailish HQ', saveWithoutTesting: true });
    expect(prisma.sessions.filter((s: any) => s.userId === 'u3')).toHaveLength(3);
    expect(prisma.users.find((u: any) => u.id === 'u3')).toMatchObject({ authToken: 't', csrfToken: 'c' });
  });

  it('does the revocation and the flag flip in one transaction', async () => {
    const { service, prisma } = await seeded();
    await service.setEnabled(admin, 'risa', false);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect((prisma.$transaction.mock.calls[0][0] as any[]).length).toBe(4);
  });

  it('enabling revokes nothing and is audited', async () => {
    const { service, audit, prisma } = await seeded();
    await service.setEnabled(admin, 'risa', false);
    prisma.sessions.push({ id: 's9', userId: 'u1', expiresAt: new Date(Date.now() + 3600_000) });
    expect(await service.setEnabled(admin, 'risa', true)).toEqual({ enabled: true, revokedSessions: 0 });
    expect(prisma.sessions.map((x: any) => x.id)).toContain('s9');
    expect(audit.record).toHaveBeenCalledWith('INSTITUTION_DISABLED', expect.objectContaining({ resourceId: 'risa', metadata: { revokedSessions: 2 } }));
    expect(audit.record).toHaveBeenCalledWith('INSTITUTION_ENABLED', expect.objectContaining({ resourceId: 'risa' }));
  });

  it('404s for an unknown institution', async () => {
    const { service } = make();
    await expect(service.setEnabled(admin, 'nope', false)).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('activeSessions on the read paths', () => {
  const future = new Date(Date.now() + 3600_000);
  const past = new Date(Date.now() - 3600_000);

  async function seeded() {
    const m = make();
    await m.service.create(admin, m.risa);
    await m.service.create(admin, m.gmailish);
    await m.service.create(admin, { ...m.gmailish, id: 'idle', emailDomain: 'idle.example.com' });
    await m.service.create(admin, { ...m.gmailish, id: 'stale', emailDomain: 'stale.example.com' });
    m.prisma.users.push(
      { id: 'u1', institutionId: 'risa' }, { id: 'u2', institutionId: 'risa' },
      { id: 'u3', institutionId: 'gmailish' }, { id: 'u4', institutionId: 'stale' },
    );
    m.prisma.sessions.push(
      { id: 's1', userId: 'u1', expiresAt: future }, { id: 's2', userId: 'u2', expiresAt: future },
      { id: 's3', userId: 'u2', expiresAt: past },
      { id: 's4', userId: 'u3', expiresAt: future },
      { id: 's5', userId: 'u4', expiresAt: past },
    );
    return m;
  }

  it('the list carries a live count per institution from ONE grouped query', async () => {
    const { service, prisma } = await seeded();
    prisma.$queryRaw.mockClear();
    prisma.session.count.mockClear();
    const list = await service.list();
    const n = (id: string) => list.find((r: any) => r.id === id)!.activeSessions;
    expect(n('risa')).toBe(2);
    expect(n('gmailish')).toBe(1);
    expect(n('idle')).toBe(0); // no sessions at all
    expect(n('stale')).toBe(0); // expired sessions only
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(prisma.session.count).not.toHaveBeenCalled();
  });

  it('the detail carries the same count, excluding expired sessions', async () => {
    const { service } = await seeded();
    expect((await service.findOne('risa')).activeSessions).toBe(2);
    expect((await service.findOne('idle')).activeSessions).toBe(0);
    expect((await service.findOne('stale')).activeSessions).toBe(0);
  });

  it('create and update responses carry it too', async () => {
    const { service } = await seeded();
    expect((await service.update(admin, 'risa', { label: 'RISA HQ' })).activeSessions).toBe(2);
    expect(await service.setEnabled(admin, 'risa', false)).toEqual({ enabled: false, revokedSessions: 2 });
    expect((await service.findOne('risa')).activeSessions).toBe(0);
  });
});

describe('warning count and revoked count agree', () => {
  it('revokedSessions equals the activeSessions warned with (live only), while expired rows are still deleted', async () => {
    const { service, prisma, risa } = make();
    await service.create(admin, risa);
    prisma.users.push({ id: 'u1', institutionId: 'risa' }, { id: 'u2', institutionId: 'risa' });
    const future = new Date(Date.now() + 3600_000);
    const past = new Date(Date.now() - 3600_000);
    prisma.sessions.push(
      { id: 's1', userId: 'u1', expiresAt: future }, { id: 's2', userId: 'u2', expiresAt: future },
      { id: 's3', userId: 'u1', expiresAt: past }, { id: 's4', userId: 'u2', expiresAt: past },
      { id: 's5', userId: 'u2', expiresAt: past },
    );
    const warned = (await service.findOne('risa')).activeSessions;
    const { revokedSessions } = await service.setEnabled(admin, 'risa', false);
    expect(warned).toBe(2);
    expect(revokedSessions).toBe(2);
    expect(prisma.sessions).toHaveLength(0); // the three expired rows are cleaned up too
  });
});

describe('update edge cases', () => {
  it('a rename that echoes the full config is not refused when the connector is unavailable', async () => {
    const { service, prisma, risa } = make();
    await service.create(admin, risa);
    // Same stored institution, but its connector is now unavailable.
    prisma.institutions.set('down1', { ...prisma.institutions.get('risa'), id: 'down1', provider: 'down', emailDomain: null });
    const out = await service.update(admin, 'down1', { label: 'Renamed', config: { host: 'mail.risa.gov.rw' } });
    expect(out.label).toBe('Renamed');
    // A real connection change still needs the connector.
    await expect(service.update(admin, 'down1', { config: { host: 'other.host' }, saveWithoutTesting: true }))
      .rejects.toThrow(/MAIL_CRED_KEY/);
  });

  it('maps a concurrent emailDomain P2002 on update to a 409, not a 500', async () => {
    const { service, prisma, risa } = make();
    await service.create(admin, risa);
    const { Prisma } = jest.requireActual('@prisma/client');
    prisma.institution.update.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' }),
    );
    await expect(service.update(admin, 'risa', { label: 'x' })).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('connectors, health and audit', () => {
  it('lists every connector, available or not, with what the form renderer needs', async () => {
    const { service } = make();
    const list = service.connectors();
    expect(list.map((c) => c.key).sort()).toEqual(['down', 'stub', 'zimbra']);
    const down = list.find((c) => c.key === 'down')!;
    expect(down.available).toEqual({ ok: false, reason: 'MAIL_CRED_KEY is not set.' });
    expect(down.capabilities).toBeDefined();
    const z = list.find((c) => c.key === 'zimbra')!;
    expect(z).toEqual(expect.objectContaining({ label: 'Zimbra', description: expect.any(String), fields: expect.any(Array), available: { ok: true } }));
    expect(z.capabilities.galSearch).toBe(true);
  });

  it('persists a health row and updates the institution summary on a re-test', async () => {
    const { service, risa, prisma, row } = make();
    await service.create(admin, risa);
    const res = await service.checkHealth(admin, 'risa', probe);
    expect(res.ok).toBe(false);
    expect(prisma.health).toHaveLength(1);
    expect(prisma.health[0]).toMatchObject({ institutionId: 'risa', ok: false, checkedByAdminId: 'adm1' });
    expect(row('risa').lastHealthOk).toBe(false);
    expect(await service.healthHistory('risa')).toHaveLength(1);
  });

  it('the pre-save test persists nothing and fails field errors as a 400', async () => {
    const { service, prisma } = make();
    await service.test(admin, { provider: 'zimbra', config: { host: 'mail.risa.gov.rw' } }, probe);
    expect(prisma.health).toHaveLength(0);
    await expect(service.test(admin, { provider: 'zimbra', config: { host: '' } }, probe)).rejects.toThrow(BadRequestException);
  });

  it('turns a throwing connector into a failed result without leaking the error text', async () => {
    const { service, stub } = make();
    stub.testConnection = async (_c, _s, p) => { throw new Error(`boom ${p.password}`); };
    const res = await service.test(admin, { provider: 'stub', config: { host: 'h' } }, probe);
    expect(res.ok).toBe(false);
    expect(res.message).not.toContain('hunter2');
    expect(res.message).not.toContain('boom');
  });

  it('returns only admin-authored audit rows', async () => {
    const { service, prisma } = make();
    prisma.auditRows.push(
      { id: '1', action: 'LOGIN_SUCCESS', userId: 'user_1', adminUserId: null, createdAt: new Date() },
      { id: '2', action: 'INSTITUTION_CREATED', userId: null, adminUserId: 'adm1', createdAt: new Date() },
    );
    const rows = await service.auditLog();
    expect(prisma.auditLog.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { adminUserId: { not: null } } }));
    expect(rows.map((r: any) => r.id)).toEqual(['2']);
  });
});

describe('final review fixes', () => {
  class NtlmishConnector extends SecretStubConnector {
    key = 'ntlmish';
    fields: ConnectorField[] = [
      { key: 'host', label: 'Host', type: 'host' as const, required: true },
      { key: 'ntlmDomain', label: 'Domain', type: 'text' as const, required: false },
    ];
    legacyColumns(c: Record<string, unknown>) {
      return { host: `legacy:${String(c.host)}`, ewsDomain: String(c.ntlmDomain) };
    }
  }
  /** Same shape as NtlmishConnector but key 'ews' and NO declaration. */
  class UndeclaredEws extends SecretStubConnector {
    key = 'ews';
    fields: ConnectorField[] = [
      { key: 'host', label: 'Host', type: 'host' as const, required: true },
      { key: 'ntlmDomain', label: 'Domain', type: 'text' as const, required: false },
    ];
  }
  const build = (...defs: ConnectorDefinition[]) => {
    const prisma = makePrisma();
    const audit = { record: jest.fn(async () => undefined) } as any;
    const service = new AdminInstitutionsService(prisma, new ConnectorRegistry(defs), audit, new SecretCrypto('k'));
    return { prisma, audit, service };
  };

  it('fills the legacy columns from the connector\'s own declaration, whatever its key', async () => {
    const { prisma, service } = build(new NtlmishConnector());
    await service.create(admin, {
      id: 'n1', label: 'N', provider: 'ntlmish', emailDomain: 'n.example.com',
      config: { host: 'h', ntlmDomain: 'DOM' }, testPassed: true,
    });
    expect(prisma.institutions.get('n1')).toMatchObject({ host: 'legacy:h', ewsDomain: 'DOM' });
    await service.update(admin, 'n1', { config: { ntlmDomain: 'DOM2' }, saveWithoutTesting: true });
    expect(prisma.institutions.get('n1')).toMatchObject({ host: 'legacy:h', ewsDomain: 'DOM2' });
  });

  it('does not special-case the key "ews": with no declaration, host comes from config and ewsDomain is null', async () => {
    const { prisma, service } = build(new UndeclaredEws());
    await service.create(admin, {
      id: 'e1', label: 'E', provider: 'ews', emailDomain: 'e.example.com',
      config: { host: 'h', ntlmDomain: 'DOM' }, testPassed: true,
    });
    expect(prisma.institutions.get('e1')).toMatchObject({ host: 'h', ewsDomain: null });
  });

  it('never returns the reserved policy column', async () => {
    const { service, risa, row } = make();
    const created = await service.create(admin, risa);
    row('risa').policy = { timeoutMs: 1 };
    expect(created).not.toHaveProperty('policy');
    expect(await service.findOne('risa')).not.toHaveProperty('policy');
  });

  it('audits whether a save was backed by a reported test or an override', async () => {
    const { service, audit, risa } = make();
    const meta = (action: string, n = 0) =>
      audit.record.mock.calls.filter((c: any[]) => c[0] === action)[n][1].metadata;
    await service.create(admin, risa);
    expect(meta('INSTITUTION_CREATED').testBacking).toBe('client_reported_pass');

    await service.update(admin, 'risa', { config: { host: 'a.host' }, testPassed: true });
    await service.update(admin, 'risa', { config: { host: 'b.host' }, saveWithoutTesting: true });
    await service.update(admin, 'risa', { label: 'Renamed' });
    expect([0, 1, 2].map((i) => meta('INSTITUTION_UPDATED', i).testBacking)).toEqual([
      'client_reported_pass', 'overridden', 'not_required',
    ]);
  });
});
