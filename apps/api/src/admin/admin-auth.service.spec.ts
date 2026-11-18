import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AdminAuthService, ADMIN_SESSION_TTL_MS } from './admin-auth.service';
import * as passwordModule from '../common/crypto/password';
import { hashPassword } from '../common/crypto/password';
import { AuditService } from '../common/audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';

const GENERIC = 'Invalid email or password.';

function make() {
  const hash = hashPassword('correct-horse');
  const active = { id: 'a1', email: 'it@risa.gov.rw', displayName: 'IT', passwordHash: hash, isActive: true };
  const prisma = {
    adminUser: { findUnique: jest.fn(), update: jest.fn() },
    adminSession: { create: jest.fn(), deleteMany: jest.fn() },
  } as any;
  const audit = { record: jest.fn() } as any;
  const jwt = new JwtService({ secret: 'test-secret' });
  const service = new AdminAuthService(prisma as PrismaService, jwt, audit as AuditService);
  return { service, prisma, audit, jwt, active };
}

describe('AdminAuthService.login', () => {
  it('issues an 8-hour session for correct credentials and records the audit row', async () => {
    const { service, prisma, audit, active, jwt } = make();
    prisma.adminUser.findUnique.mockResolvedValue(active);
    const r = await service.login({ email: 'IT@risa.gov.rw', password: 'correct-horse' }, { ip: '1.2.3.4' });

    expect(r.admin).toEqual({ id: 'a1', email: 'it@risa.gov.rw', displayName: 'IT' });
    const claims = jwt.verify(r.token, { audience: 'admin' }) as any;
    expect(claims.sub).toBe('admin:a1');
    expect(claims.aud).toBe('admin');
    // The JWT itself expires with the session, 8h.
    expect(claims.exp - claims.iat).toBe(8 * 3600);

    const data = prisma.adminSession.create.mock.calls[0][0].data;
    expect(data.token).toBe(r.token);
    expect(data.adminUserId).toBe('a1');
    const ttl = data.expiresAt.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(7.9 * 3600_000);
    expect(ttl).toBeLessThan(8.1 * 3600_000);
    expect(ADMIN_SESSION_TTL_MS).toBe(8 * 3600_000);

    expect(prisma.adminUser.findUnique).toHaveBeenCalledWith({ where: { email: 'it@risa.gov.rw' } });
    expect(audit.record).toHaveBeenCalledWith(
      'ADMIN_LOGIN_SUCCESS',
      expect.objectContaining({ adminUserId: 'a1', success: true }),
    );
  });

  it('refuses a wrong password, an unknown email and an inactive admin identically', async () => {
    const cases = [
      { email: 'it@risa.gov.rw', password: 'wrong', row: 'active' },
      { email: 'nobody@risa.gov.rw', password: 'correct-horse', row: null },
      { email: 'it@risa.gov.rw', password: 'correct-horse', row: 'inactive' },
    ];
    for (const c of cases) {
      const { service, prisma, active } = make();
      prisma.adminUser.findUnique.mockResolvedValue(
        c.row === 'active' ? active : c.row === 'inactive' ? { ...active, isActive: false } : null,
      );
      const err = await service.login({ email: c.email, password: c.password }, {}).catch((e) => e);
      expect(err).toBeInstanceOf(UnauthorizedException);
      expect(err.message).toBe(GENERIC);
      expect(err.getResponse()).toEqual(expect.objectContaining({ message: GENERIC }));
    }
  });

  it('creates no session on failure and records a failure audit row', async () => {
    const { service, prisma, audit } = make();
    prisma.adminUser.findUnique.mockResolvedValue(null);
    await service.login({ email: 'nobody@risa.gov.rw', password: 'x' }, {}).catch(() => {});
    expect(prisma.adminSession.create).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith('ADMIN_LOGIN_FAILURE', expect.objectContaining({ success: false }));
  });

  it('never writes the submitted password into any audit row', async () => {
    for (const row of ['active', null]) {
      const { service, prisma, audit, active } = make();
      prisma.adminUser.findUnique.mockResolvedValue(row ? active : null);
      await service.login({ email: 'it@risa.gov.rw', password: 'hunter2' }, {}).catch(() => {});
      expect(audit.record).toHaveBeenCalled();
      expect(JSON.stringify(audit.record.mock.calls)).not.toContain('hunter2');
    }
  });

  it('does not leak the password through the thrown error', async () => {
    const { service, prisma, active } = make();
    prisma.adminUser.findUnique.mockResolvedValue(active);
    const err = await service.login({ email: 'it@risa.gov.rw', password: 'hunter2' }, {}).catch((e) => e);
    expect(JSON.stringify(err.getResponse())).not.toContain('hunter2');
  });
});

describe('AdminAuthService.logout', () => {
  it('deletes the session row for the token and audits it', async () => {
    const { service, prisma, audit } = make();
    prisma.adminSession.deleteMany.mockResolvedValue({ count: 1 });
    await service.logout('the-token', { adminUserId: 'a1', email: 'it@risa.gov.rw' });
    expect(prisma.adminSession.deleteMany).toHaveBeenCalledWith({ where: { token: 'the-token' } });
    expect(audit.record).toHaveBeenCalledWith('ADMIN_LOGOUT', expect.objectContaining({ adminUserId: 'a1' }));
  });
});

describe('AdminAuthService.login timing', () => {
  it('runs a scrypt verification on every refusal path, including unknown and inactive accounts', async () => {
    const { service, prisma, active } = make();
    const spy = jest.spyOn(passwordModule, 'verifyPassword');
    try {
      prisma.adminUser.findUnique.mockResolvedValue(null);
      await expect(service.login({ email: 'ghost@risa.gov.rw', password: 'x' }, {})).rejects.toThrow(UnauthorizedException);
      prisma.adminUser.findUnique.mockResolvedValue({ ...active, isActive: false });
      await expect(service.login({ email: active.email, password: 'correct-horse' }, {})).rejects.toThrow(UnauthorizedException);
      prisma.adminUser.findUnique.mockResolvedValue(active);
      await expect(service.login({ email: active.email, password: 'wrong' }, {})).rejects.toThrow(UnauthorizedException);
      expect(spy).toHaveBeenCalledTimes(3);
      // The unknown/inactive branches verify against a real scrypt hash, not a short-circuit.
      expect(spy.mock.calls[0][1]).toMatch(/^scrypt\$/);
      expect(spy.mock.calls[1][1]).toMatch(/^scrypt\$/);
      expect(spy.mock.calls[1][1]).not.toBe(active.passwordHash);
    } finally {
      spy.mockRestore();
    }
  });
});
