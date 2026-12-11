import { JwtService } from '@nestjs/jwt';
import { Prisma } from '@prisma/client';
import { NotFoundException, BadRequestException } from '@nestjs/common';
import { AuthService } from './auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { ZimbraService } from '../zimbra/zimbra.service';
import { MailProviderResolver } from '../provider/mail-provider.resolver';
import { testResolver } from '../provider/connector/testing';
import { EwsService } from '../ews/ews.service';
import { AuditService } from '../common/audit/audit.service';
import { InstitutionRegistry } from './institution.registry';
import { connectorCache } from '../provider/connector/connector.cache';

// Rows shaped like Task 1's seed (see institution.registry.spec.ts), plus a
// 'legacy' row whose host matches what the pre-existing tests below already
// use as their zimbraHost, so the legacy resolveByHost path still resolves.
// 'other' carries a provider this build does not register, standing in for the
// "unsupported provider" gate now that ews is a real provider.
const institutionRows = [
  { id: 'risa', label: 'RISA', provider: 'zimbra', host: 'mail.risa.gov.rw:8443', ewsDomain: null, emailDomain: 'risa.gov.rw', enabled: true, position: 0 },
  { id: 'legacy', label: 'Legacy', provider: 'zimbra', host: 'mail.example.com', ewsDomain: null, emailDomain: 'example.com', enabled: true, position: 1 },
  { id: 'minaffet', label: 'MINAFFET', provider: 'ews', host: 'webmail.minaffet.gov.rw', ewsDomain: 'MINAFFET', emailDomain: 'minaffet.gov.rw', enabled: true, position: 2 },
  { id: 'other', label: 'Other', provider: 'imap', host: 'imap.example.com', ewsDomain: null, emailDomain: 'other.gov.rw', enabled: true, position: 3 },
];

function makeService() {
  const prisma = {
    user: { upsert: jest.fn(), update: jest.fn(), findUnique: jest.fn() },
    session: { create: jest.fn(), deleteMany: jest.fn(), findMany: jest.fn(), findFirst: jest.fn(), delete: jest.fn() },
  } as unknown as PrismaService;
  const zimbra = { authenticate: jest.fn(), verifyTwoFactor: jest.fn() } as unknown as ZimbraService;
  // EWS provider mock (Phase 3). `evictSession` backs the logout keep-alive
  // eviction; `authenticate` returns the ENCRYPTED credential blob a real
  // EwsService would, so the "no plaintext persisted" assertion is meaningful.
  const ews = {
    authenticate: jest.fn(),
    verifyTwoFactor: jest.fn(),
    evictSession: jest.fn(),
  } as unknown as EwsService;
  const jwt = { sign: jest.fn(() => 'signed.jwt.token'), verify: jest.fn() } as unknown as JwtService;
  const audit = { record: jest.fn() } as unknown as AuditService;
  const institutionRegistry = {
    list: jest.fn(),
    resolve: jest.fn(async (id: string) => institutionRows.find((r) => r.id === id) ?? null),
    resolveByHost: jest.fn(async (host: string) => institutionRows.find((r) => r.host === host) ?? null),
    resolveByEmail: jest.fn(async (email: string) => {
      const at = email.lastIndexOf('@');
      if (at < 0) return null;
      const domain = email.slice(at + 1).toLowerCase();
      return institutionRows.find((r) => r.emailDomain === domain) ?? null;
    }),
  } as unknown as InstitutionRegistry;
  // The REAL resolver over the zimbra + ews mocks: login/2FA/logout resolve
  // their provider through it, so the ews-login and eviction tests below
  // exercise the actual seam rather than a stub.
  const resolver = testResolver(zimbra, undefined, ews);
  const service = new AuthService(prisma, resolver, jwt, audit, institutionRegistry);
  return {
    service,
    prisma: prisma as any,
    zimbra: zimbra as any,
    ews: ews as any,
    jwt: jwt as any,
    audit: audit as any,
    institutionRegistry: institutionRegistry as any,
  };
}

// The EWS connector is available only with MAIL_CRED_KEY set.
const savedCredKey = process.env.MAIL_CRED_KEY;
beforeAll(() => { process.env.MAIL_CRED_KEY = 'test-key-auth-spec'; });
afterAll(() => {
  if (savedCredKey === undefined) delete process.env.MAIL_CRED_KEY;
  else process.env.MAIL_CRED_KEY = savedCredKey;
});

describe('AuthService.login', () => {
  it('persists a Session row tied to the issued token', async () => {
    const { service, prisma, zimbra } = makeService();
    zimbra.authenticate.mockResolvedValue({
      twoFactorRequired: false,
      authToken: 'zimbra-tok',
      csrfToken: 'csrf',
      lifetime: 3_600_000,
      displayName: 'Test User',
      redirectHost: undefined,
    });
    prisma.user.upsert.mockResolvedValue({
      id: 'u1', email: 'u1@example.com', displayName: 'Test User', zimbraHost: 'mail.example.com',
    });

    await service.login(
      { email: 'u1@example.com', password: 'pw', zimbraHost: 'mail.example.com' } as any,
      { ip: '10.0.0.1', userAgent: 'Vitest/1.0' },
    );

    expect(prisma.session.create).toHaveBeenCalledWith({
      data: {
        userId: 'u1',
        token: 'signed.jwt.token',
        expiresAt: expect.any(Date),
        userAgent: 'Vitest/1.0',
        ipAddress: '10.0.0.1',
      },
    });
  });

  it('does not fail login when a duplicate token collides on the unique Session.token constraint', async () => {
    const { service, prisma, zimbra } = makeService();
    zimbra.authenticate.mockResolvedValue({
      twoFactorRequired: false,
      authToken: 'zimbra-tok',
      csrfToken: 'csrf',
      lifetime: 3_600_000,
      displayName: 'Test User',
      redirectHost: undefined,
    });
    prisma.user.upsert.mockResolvedValue({
      id: 'u1', email: 'u1@example.com', displayName: 'Test User', zimbraHost: 'mail.example.com',
    });
    prisma.session.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed on the fields: (`token`)', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );

    await expect(
      service.login(
        { email: 'u1@example.com', password: 'pw', zimbraHost: 'mail.example.com' } as any,
        { ip: '10.0.0.1', userAgent: 'Vitest/1.0' },
      ),
    ).resolves.toEqual({
      accessToken: 'signed.jwt.token',
      user: {
        id: 'u1',
        email: 'u1@example.com',
        displayName: 'Test User',
        zimbraHost: 'mail.example.com',
      },
    });
  });
});

describe('AuthService.login lifetime guard', () => {
  it.each([
    ['omitted/zero', 0],
    ['NaN', Number.NaN],
    ['unreasonably small (5s)', 5_000],
    ['negative', -1000],
  ])('floors expiresAt to the 1h default when Zimbra lifetime is %s', async (_label, lifetime) => {
    const { service, prisma, zimbra } = makeService();
    zimbra.authenticate.mockResolvedValue({
      twoFactorRequired: false,
      authToken: 'zimbra-tok',
      csrfToken: 'csrf',
      lifetime,
      displayName: 'Test User',
      redirectHost: undefined,
    });
    prisma.user.upsert.mockResolvedValue({
      id: 'u1', email: 'u1@example.com', displayName: 'Test User', zimbraHost: 'mail.example.com',
    });

    const before = Date.now();
    await service.login({ email: 'u1@example.com', password: 'pw', zimbraHost: 'mail.example.com' } as any, {});
    const after = Date.now();

    const { expiresAt } = (prisma.session.create as jest.Mock).mock.calls[0][0].data;
    const ONE_HOUR_MS = 60 * 60 * 1000;
    // Should land roughly 1h from "now", never at-or-before "now" (which would
    // immediately fail JwtStrategy's expiresAt check on the very next request).
    expect(expiresAt.getTime()).toBeGreaterThan(before + ONE_HOUR_MS - 5_000);
    expect(expiresAt.getTime()).toBeLessThanOrEqual(after + ONE_HOUR_MS);
  });

  it('uses the real Zimbra lifetime when it is a sane value', async () => {
    const { service, prisma, zimbra } = makeService();
    const lifetime = 3_600_000; // 1h, matches Zimbra's typical response
    zimbra.authenticate.mockResolvedValue({
      twoFactorRequired: false,
      authToken: 'zimbra-tok',
      csrfToken: 'csrf',
      lifetime,
      displayName: 'Test User',
      redirectHost: undefined,
    });
    prisma.user.upsert.mockResolvedValue({
      id: 'u1', email: 'u1@example.com', displayName: 'Test User', zimbraHost: 'mail.example.com',
    });

    const before = Date.now();
    await service.login({ email: 'u1@example.com', password: 'pw', zimbraHost: 'mail.example.com' } as any, {});

    const { expiresAt } = (prisma.session.create as jest.Mock).mock.calls[0][0].data;
    expect(expiresAt.getTime()).toBeGreaterThanOrEqual(before + lifetime);
    expect(expiresAt.getTime()).toBeLessThan(before + lifetime + 5_000);
  });
});

describe('AuthService.login institution resolution', () => {
  it('login resolves institution server-side and stamps provider + institutionId', async () => {
    const { service, prisma, zimbra } = makeService();
    zimbra.authenticate.mockResolvedValue({
      twoFactorRequired: false,
      authToken: 'zimbra-tok',
      csrfToken: 'csrf',
      lifetime: 3_600_000,
      displayName: 'Test User',
      redirectHost: undefined,
    });
    prisma.user.upsert.mockResolvedValue({
      id: 'u1', email: 'u@risa.gov.rw', displayName: 'Test User', zimbraHost: 'mail.risa.gov.rw:8443',
    });

    const res = await service.login({ institution: 'risa', email: 'u@risa.gov.rw', password: 'pw' } as any);

    // 4th arg carries ntlmDomain (undefined for zimbra — accepted-and-ignored).
    expect(zimbra.authenticate).toHaveBeenCalledWith('mail.risa.gov.rw:8443', 'u@risa.gov.rw', 'pw', { ntlmDomain: undefined });
    expect(prisma.user.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ provider: 'zimbra', institutionId: 'risa' }),
      update: expect.objectContaining({ provider: 'zimbra', institutionId: 'risa' }),
    }));
    expect(res).toHaveProperty('accessToken');
  });

  it('rejects unknown or disabled institutions with 400', async () => {
    const { service } = makeService();
    await expect(service.login({ institution: 'nope', email: 'a@b', password: 'x' } as any))
      .rejects.toThrow(BadRequestException);
  });

  it('legacy zimbraHost still works when it matches a registry row', async () => {
    const { service, prisma, zimbra } = makeService();
    zimbra.authenticate.mockResolvedValue({
      twoFactorRequired: false,
      authToken: 'zimbra-tok',
      csrfToken: 'csrf',
      lifetime: 3_600_000,
      displayName: 'Test User',
      redirectHost: undefined,
    });
    prisma.user.upsert.mockResolvedValue({
      id: 'u1', email: 'u@risa.gov.rw', displayName: 'Test User', zimbraHost: 'mail.risa.gov.rw:8443',
    });

    await service.login({ zimbraHost: 'mail.risa.gov.rw:8443', email: 'u@risa.gov.rw', password: 'pw' } as any);

    expect(zimbra.authenticate).toHaveBeenCalledWith('mail.risa.gov.rw:8443', 'u@risa.gov.rw', 'pw', { ntlmDomain: undefined });
  });

  it('rejects a zimbraHost not present in the registry', async () => {
    const { service } = makeService();
    await expect(service.login({ zimbraHost: 'evil.example.com', email: 'a@b', password: 'x' } as any))
      .rejects.toThrow(BadRequestException);
  });

  it('derives the institution from the address domain when the client sends none', async () => {
    const { service, prisma, zimbra, institutionRegistry } = makeService();
    zimbra.authenticate.mockResolvedValue({
      twoFactorRequired: false,
      authToken: 'zimbra-tok',
      csrfToken: 'csrf',
      lifetime: 3_600_000,
      displayName: 'Test User',
      redirectHost: undefined,
    });
    prisma.user.upsert.mockResolvedValue({
      id: 'u1', email: 'xyz@risa.gov.rw', displayName: 'Test User', zimbraHost: 'mail.risa.gov.rw:8443',
    });

    // Exactly what the login form sends now that the dropdown is gone.
    const res = await service.login({ email: 'xyz@risa.gov.rw', password: 'pw' } as any);

    expect(institutionRegistry.resolveByEmail).toHaveBeenCalledWith('xyz@risa.gov.rw');
    expect(zimbra.authenticate).toHaveBeenCalledWith('mail.risa.gov.rw:8443', 'xyz@risa.gov.rw', 'pw', { ntlmDomain: undefined });
    expect(prisma.user.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ provider: 'zimbra', institutionId: 'risa' }),
    }));
    expect(res).toHaveProperty('accessToken');
  });

  it('routes an EWS address to its provider purely from the domain', async () => {
    const { service, prisma, ews } = makeService();
    ews.authenticate.mockResolvedValue({ twoFactorRequired: false, encryptedCredentials: 'blob', lifetime: 3_600_000, displayName: 'A' });
    prisma.user.upsert.mockResolvedValue({
      id: 'u2', email: 'ajs@minaffet.gov.rw', displayName: 'A', zimbraHost: 'webmail.minaffet.gov.rw',
    });

    await service.login({ email: 'ajs@minaffet.gov.rw', password: 'pw' } as any);

    // The NTLM domain still comes from the institution row, not from the address.
    expect(ews.authenticate).toHaveBeenCalledWith('webmail.minaffet.gov.rw', 'ajs@minaffet.gov.rw', 'pw', { ntlmDomain: 'MINAFFET' });
  });

  it('rejects an unregistered address domain and names the domain', async () => {
    const { service, zimbra } = makeService();

    await expect(service.login({ email: 'joe@minagri.gov.rw', password: 'x' } as any))
      .rejects.toThrow(BadRequestException);
    await expect(service.login({ email: 'joe@minagri.gov.rw', password: 'x' } as any))
      .rejects.toThrow(/minagri\.gov\.rw/);
    // Never reaches a mail server with an unroutable address.
    expect(zimbra.authenticate).not.toHaveBeenCalled();
  });

  it('does not tell the user to pick from a list that no longer exists', async () => {
    const { service } = makeService();
    await expect(service.login({ email: 'joe@gmail.com', password: 'x' } as any))
      .rejects.toThrow(/^(?!.*from the list).*$/s);
  });

  it('lets an explicit institution from an older client win over the domain', async () => {
    const { service, prisma, zimbra, institutionRegistry } = makeService();
    zimbra.authenticate.mockResolvedValue({
      twoFactorRequired: false,
      authToken: 'zimbra-tok',
      csrfToken: 'csrf',
      lifetime: 3_600_000,
      displayName: 'Test User',
      redirectHost: undefined,
    });
    prisma.user.upsert.mockResolvedValue({
      id: 'u1', email: 'u@example.com', displayName: 'Test User', zimbraHost: 'mail.example.com',
    });

    await service.login({ institution: 'risa', email: 'u@example.com', password: 'pw' } as any);

    expect(institutionRegistry.resolveByEmail).not.toHaveBeenCalled();
    expect(zimbra.authenticate).toHaveBeenCalledWith('mail.risa.gov.rw:8443', 'u@example.com', 'pw', { ntlmDomain: undefined });
  });

  it('rejects institutions whose provider this build does not register (400)', async () => {
    const { service, zimbra } = makeService();
    // The rejection is the MailProviderResolver refusing to resolve a provider
    // this build does not register — still a 400, still readable. ews is now
    // registered (Phase 3), so 'other' (provider: 'imap') stands in for the
    // unsupported case.
    await expect(service.login({ institution: 'other', email: 'a@other.gov.rw', password: 'x' } as any))
      .rejects.toThrow(BadRequestException);
    await expect(service.login({ institution: 'other', email: 'a@other.gov.rw', password: 'x' } as any))
      .rejects.toThrow(/not supported on this server/i);
    expect(zimbra.authenticate).not.toHaveBeenCalled();
  });
});

describe('AuthService.login — EWS credential storage (Phase 3)', () => {
  // Verify the ntlmDomain flow and the encrypted-at-rest guarantee with a
  // REAL EwsCrypto blob flowing through createSession unchanged.
  const KEY = 'test-mail-cred-key-auth-service-spec';
  const ORIGINAL_KEY = process.env.MAIL_CRED_KEY;
  beforeAll(() => { process.env.MAIL_CRED_KEY = KEY; });
  afterAll(() => {
    if (ORIGINAL_KEY === undefined) delete process.env.MAIL_CRED_KEY;
    else process.env.MAIL_CRED_KEY = ORIGINAL_KEY;
  });

  it('passes the institution ntlmDomain to authenticate and persists ONLY the encrypted blob', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { EwsCrypto } = require('../ews/ews-crypto');
    const crypto = new EwsCrypto(KEY);
    const PLAINTEXT_PW = 'super-secret-pw-123';
    const encryptedBlob = crypto.encrypt(
      JSON.stringify({ username: 'MINAFFET\\a', password: PLAINTEXT_PW }),
    );

    const { service, prisma, ews } = makeService();
    ews.authenticate.mockResolvedValue({
      twoFactorRequired: false,
      authToken: encryptedBlob,
      lifetime: 3_600_000,
      displayName: 'Test Minaffet',
    });
    prisma.user.upsert.mockResolvedValue({
      id: 'u-ews', email: 'a@minaffet.gov.rw', displayName: 'Test Minaffet', zimbraHost: 'webmail.minaffet.gov.rw',
    });

    await service.login({ institution: 'minaffet', email: 'a@minaffet.gov.rw', password: PLAINTEXT_PW } as any);

    // 4th arg carries the institution's ewsDomain as ntlmDomain.
    expect(ews.authenticate).toHaveBeenCalledWith(
      'webmail.minaffet.gov.rw',
      'a@minaffet.gov.rw',
      PLAINTEXT_PW,
      { ntlmDomain: 'MINAFFET' },
    );

    // createSession stored the encrypted blob unchanged.
    const upsertArg = (prisma.user.upsert as jest.Mock).mock.calls[0][0];
    expect(upsertArg.create.authToken).toBe(encryptedBlob);
    expect(upsertArg.update.authToken).toBe(encryptedBlob);
    expect(upsertArg.create).toEqual(expect.objectContaining({ provider: 'ews', institutionId: 'minaffet' }));

    // The persisted value is NOT the plaintext password, and decrypts back to
    // the credentials — proving no plaintext ever touched the DB.
    expect(upsertArg.create.authToken).not.toBe(PLAINTEXT_PW);
    expect(upsertArg.create.authToken).not.toContain(PLAINTEXT_PW);
    const decrypted = JSON.parse(crypto.decrypt(upsertArg.create.authToken));
    expect(decrypted.password).toBe(PLAINTEXT_PW);
    expect(decrypted.username).toBe('MINAFFET\\a');
  });

  it('still passes ntlmDomain (undefined) for a zimbra institution — accepted-and-ignored', async () => {
    const { service, prisma, zimbra } = makeService();
    zimbra.authenticate.mockResolvedValue({
      twoFactorRequired: false, authToken: 'zimbra-tok', csrfToken: 'csrf',
      lifetime: 3_600_000, displayName: 'Test User',
    });
    prisma.user.upsert.mockResolvedValue({
      id: 'u1', email: 'u@risa.gov.rw', displayName: 'Test User', zimbraHost: 'mail.risa.gov.rw:8443',
    });

    await service.login({ institution: 'risa', email: 'u@risa.gov.rw', password: 'pw' } as any);

    expect(zimbra.authenticate).toHaveBeenCalledWith(
      'mail.risa.gov.rw:8443', 'u@risa.gov.rw', 'pw', { ntlmDomain: undefined },
    );
  });
});

describe('AuthService.logout — EWS keep-alive eviction (Phase 3)', () => {
  it('evicts the transport keep-alive agent for an ews user on logout', async () => {
    const { service, prisma, ews } = makeService();
    prisma.session.deleteMany.mockResolvedValue({ count: 1 });
    prisma.user.update.mockResolvedValue({ email: 'a@minaffet.gov.rw', provider: 'ews' });

    await service.logout('u-ews', { ip: '10.0.0.1', userAgent: 'Vitest/1.0' });

    expect(prisma.user.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'u-ews' },
      data: { authToken: null, tokenExpiry: null },
    }));
    expect(ews.evictSession).toHaveBeenCalledWith('a@minaffet.gov.rw');
  });

  it('does not evict for a zimbra user (no keep-alive agent to drop)', async () => {
    const { service, prisma, ews } = makeService();
    prisma.session.deleteMany.mockResolvedValue({ count: 1 });
    prisma.user.update.mockResolvedValue({ email: 'u@risa.gov.rw', provider: 'zimbra' });

    await service.logout('u1', {});

    expect(ews.evictSession).not.toHaveBeenCalled();
  });
});

describe('AuthService.loginTwoFactor', () => {
  it('stamps provider + institutionId from the challenge token onto the upsert', async () => {
    const { service, prisma, zimbra, jwt } = makeService();
    jwt.verify.mockReturnValue({
      sub: 'zimbra:two-factor',
      email: 'u@risa.gov.rw',
      zimbraHost: 'mail.risa.gov.rw:8443',
      preAuthToken: 'pre-auth-tok',
      provider: 'zimbra',
      institutionId: 'risa',
    });
    zimbra.verifyTwoFactor.mockResolvedValue({
      twoFactorRequired: false,
      authToken: 'zimbra-tok',
      csrfToken: 'csrf',
      lifetime: 3_600_000,
      displayName: 'Test User',
      redirectHost: undefined,
    });
    prisma.user.upsert.mockResolvedValue({
      id: 'u1', email: 'u@risa.gov.rw', displayName: 'Test User', zimbraHost: 'mail.risa.gov.rw:8443',
    });

    const res = await service.loginTwoFactor('challenge-tok', '123456', { ip: '10.0.0.1', userAgent: 'Vitest/1.0' });

    expect(zimbra.verifyTwoFactor).toHaveBeenCalledWith(
      'mail.risa.gov.rw:8443', 'u@risa.gov.rw', 'pre-auth-tok', '123456',
      { explicit: undefined },
    );
    expect(prisma.user.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ provider: 'zimbra', institutionId: 'risa' }),
      update: expect.objectContaining({ provider: 'zimbra', institutionId: 'risa' }),
    }));
    expect(res).toHaveProperty('accessToken');
  });

  it('still issues a signed JWT and persists a Session row (pre-existing behavior unchanged)', async () => {
    const { service, prisma, zimbra, jwt } = makeService();
    jwt.verify.mockReturnValue({
      sub: 'zimbra:two-factor',
      email: 'u1@example.com',
      zimbraHost: 'mail.example.com',
      preAuthToken: 'pre-auth-tok',
      provider: 'zimbra',
      institutionId: 'legacy',
    });
    zimbra.verifyTwoFactor.mockResolvedValue({
      twoFactorRequired: false,
      authToken: 'zimbra-tok',
      csrfToken: 'csrf',
      lifetime: 3_600_000,
      displayName: 'Test User',
      redirectHost: undefined,
    });
    prisma.user.upsert.mockResolvedValue({
      id: 'u1', email: 'u1@example.com', displayName: 'Test User', zimbraHost: 'mail.example.com',
    });

    const res = await service.loginTwoFactor('challenge-tok', '123456', { ip: '10.0.0.1', userAgent: 'Vitest/1.0' });

    expect(jwt.sign).toHaveBeenCalledWith({ sub: 'u1', email: 'u1@example.com' });
    expect(prisma.session.create).toHaveBeenCalledWith({
      data: {
        userId: 'u1',
        token: 'signed.jwt.token',
        expiresAt: expect.any(Date),
        userAgent: 'Vitest/1.0',
        ipAddress: '10.0.0.1',
      },
    });
    expect(res).toEqual({
      accessToken: 'signed.jwt.token',
      user: {
        id: 'u1',
        email: 'u1@example.com',
        displayName: 'Test User',
        zimbraHost: 'mail.example.com',
      },
    });
  });
});

describe('AuthService sessions', () => {
  it('lists sessions ordered by lastSeenAt, flagging the current one', async () => {
    const { service, prisma } = makeService();
    prisma.session.findMany.mockResolvedValue([
      { id: 's1', userAgent: 'Chrome', ipAddress: '10.0.0.1', createdAt: new Date(), lastSeenAt: new Date() },
      { id: 's2', userAgent: 'Firefox', ipAddress: '10.0.0.2', createdAt: new Date(), lastSeenAt: new Date() },
    ]);

    const result = await service.getSessions('u1', 's2');

    expect(prisma.session.findMany).toHaveBeenCalledWith({
      where: { userId: 'u1', expiresAt: { gt: expect.any(Date) } },
      orderBy: { lastSeenAt: 'desc' },
    });
    expect(result.find((s: any) => s.id === 's2')?.isCurrent).toBe(true);
    expect(result.find((s: any) => s.id === 's1')?.isCurrent).toBe(false);
  });

  it('revokeSession deletes an owned session', async () => {
    const { service, prisma } = makeService();
    prisma.session.findFirst.mockResolvedValue({ id: 's1', userId: 'u1' });

    const result = await service.revokeSession('u1', 's1');

    expect(prisma.session.delete).toHaveBeenCalledWith({ where: { id: 's1' } });
    expect(result).toEqual({ success: true });
  });

  it('revokeSession throws NotFoundException for a session the user does not own', async () => {
    const { service, prisma } = makeService();
    prisma.session.findFirst.mockResolvedValue(null);

    await expect(service.revokeSession('u1', 'missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('revokeOtherSessions deletes every session except the current one', async () => {
    const { service, prisma } = makeService();
    prisma.session.deleteMany.mockResolvedValue({ count: 2 });

    const result = await service.revokeOtherSessions('u1', 's-current');

    expect(prisma.session.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1', id: { not: 's-current' } } });
    expect(result).toEqual({ success: true, revoked: 2 });
  });
});

describe('AuthService two-factor carries the connection policy', () => {
  afterEach(() => connectorCache.clear());

  const preAuth = { twoFactorRequired: true, authToken: 'pre', lifetime: 0 };

  it('puts the first leg\'s explicit policy (and nothing else) in the challenge token', async () => {
    const { service, zimbra, jwt } = makeService();
    connectorCache.set('risa', {
      key: 'zimbra', config: { password: 'secret' }, capabilities: {} as any,
      explicit: { timeoutMs: 9000, tlsRejectUnauthorized: false },
    });
    zimbra.authenticate.mockResolvedValue(preAuth);

    await service.login({ email: 'u@risa.gov.rw', password: 'pw', institution: 'risa' } as any, {});

    const claims = jwt.sign.mock.calls[0][0];
    expect(claims.connectorPolicy).toEqual({ timeoutMs: 9000, tlsRejectUnauthorized: false });
    expect(JSON.stringify(claims)).not.toContain('secret');
  });

  it('hands that policy to the second leg, so a TLS-off institution completes 2FA', async () => {
    const { service, prisma, zimbra, jwt } = makeService();
    jwt.verify.mockReturnValue({
      sub: 'zimbra:two-factor', email: 'u@risa.gov.rw', zimbraHost: 'mail.risa.gov.rw:8443',
      preAuthToken: 'pre', provider: 'zimbra', institutionId: 'risa',
      connectorPolicy: { tlsRejectUnauthorized: false },
    });
    zimbra.verifyTwoFactor.mockResolvedValue({ twoFactorRequired: false, authToken: 't', lifetime: 1 });
    prisma.user.upsert.mockResolvedValue({ id: 'u1', email: 'u@risa.gov.rw', displayName: 'U', zimbraHost: 'h' });

    await service.loginTwoFactor('tok', '123456', {});

    expect(zimbra.verifyTwoFactor).toHaveBeenCalledWith(
      'mail.risa.gov.rw:8443', 'u@risa.gov.rw', 'pre', '123456',
      { explicit: { tlsRejectUnauthorized: false } },
    );
  });
});

describe('AuthService.getProfile — My Day preferences', () => {
  it('returns nulls for a user who has never touched My Day', async () => {
    const { service, prisma } = makeService();
    prisma.user.findUnique.mockResolvedValue({
      id: 'u1', email: 'a@risa.gov.rw', displayName: 'A', zimbraHost: 'h',
    });
    const profile = await service.getProfile('u1');
    expect(profile).toMatchObject({
      todayMode: null, todayIntroSeenAt: null, todayLastShownDate: null, timeZone: null,
    });
  });

  it('returns the stored My Day preferences', async () => {
    const { service, prisma } = makeService();
    const seen = new Date('2026-12-11T08:00:00Z');
    prisma.user.findUnique.mockResolvedValue({
      id: 'u1', email: 'a@risa.gov.rw', displayName: 'A', zimbraHost: 'h',
      todayMode: 'modal', todayIntroSeenAt: seen, todayLastShownDate: '2026-12-11', timeZone: 'Africa/Kigali',
    });
    const profile = await service.getProfile('u1');
    expect(profile).toMatchObject({
      todayMode: 'modal', todayIntroSeenAt: seen, todayLastShownDate: '2026-12-11', timeZone: 'Africa/Kigali',
    });
  });
});
