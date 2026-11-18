import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AdminJwtStrategy } from './strategies/admin-jwt.strategy';
import { JwtStrategy } from '../auth/strategies/jwt.strategy';
import { AdminGuard } from './admin.guard';
import { PrismaService } from '../prisma/prisma.service';

const SECRET = 'test-secret';
const config = { get: () => SECRET } as unknown as ConfigService;
const jwt = new JwtService({ secret: SECRET });

function req(token: string) {
  return { headers: { authorization: `Bearer ${token}` } } as any;
}
function decode(token: string) {
  return jwt.decode(token) as any;
}

function makeStrategies() {
  const prisma = {
    session: { findUnique: jest.fn(), update: jest.fn() },
    adminSession: { findUnique: jest.fn(), update: jest.fn() },
    adminUser: { findUnique: jest.fn() },
  } as any;
  const p = prisma as unknown as PrismaService;
  return { prisma, adminStrategy: new AdminJwtStrategy(config, p), userStrategy: new JwtStrategy(config, p) };
}

// Runs the REAL passport-jwt pipeline (signature, expiry, audience) for a strategy,
// then reports whether it authenticated. This proves the boundary end to end and
// not just against validate() with hand-built payloads.
function authenticate(strategy: any, token: string): Promise<'success' | 'fail'> {
  return new Promise((resolve, reject) => {
    const s = Object.create(strategy);
    s.success = () => resolve('success');
    s.fail = () => resolve('fail');
    s.error = () => resolve('fail');
    s.pass = () => reject(new Error('pass'));
    s.authenticate(req(token));
  });
}

describe('token boundary between users and administrators', () => {
  it('rejects a user token on an admin route', async () => {
    const { adminStrategy, prisma } = makeStrategies();
    // Even if a Session row exists, and even if an admin_sessions row somehow matched.
    prisma.adminSession.findUnique.mockResolvedValue({
      id: 'as1', adminUserId: '1', expiresAt: new Date(Date.now() + 60_000), lastSeenAt: new Date(),
    });
    const userToken = jwt.sign({ sub: 'user_1', email: 'a@risa.gov.rw' }); // no aud
    await expect(adminStrategy.validate(req(userToken), decode(userToken))).rejects.toThrow(UnauthorizedException);
    expect(prisma.adminSession.findUnique).not.toHaveBeenCalled();
  });

  it('rejects an admin token on a user route', async () => {
    const { userStrategy, prisma } = makeStrategies();
    // Even if a Session row somehow matched the token.
    prisma.session.findUnique.mockResolvedValue({
      id: 's1', expiresAt: new Date(Date.now() + 60_000), lastSeenAt: new Date(),
    });
    const adminToken = jwt.sign({ sub: 'admin:1', email: 'it@risa.gov.rw', aud: 'admin' });
    await expect(userStrategy.validate(req(adminToken), decode(adminToken))).rejects.toThrow(UnauthorizedException);
    expect(prisma.session.findUnique).not.toHaveBeenCalled();
  });

  it('end to end: passport rejects a user token on the admin strategy (audience check)', async () => {
    const { adminStrategy } = makeStrategies();
    expect(await authenticate(adminStrategy, jwt.sign({ sub: 'user_1', email: 'a@risa.gov.rw' }))).toBe('fail');
    expect(await authenticate(adminStrategy, jwt.sign({ sub: 'admin:1', email: 'x', aud: 'other' }))).toBe('fail');
  });

  it('end to end: passport accepts a correctly signed admin token with a live admin session', async () => {
    const { adminStrategy, prisma } = makeStrategies();
    prisma.adminSession.findUnique.mockResolvedValue({
      id: 'as1', adminUserId: '1', expiresAt: new Date(Date.now() + 60_000), lastSeenAt: new Date(),
    });
    prisma.adminUser.findUnique.mockResolvedValue({ id: '1', email: 'it@risa.gov.rw', isActive: true });
    expect(await authenticate(adminStrategy, jwt.sign({ sub: 'admin:1', email: 'it@risa.gov.rw', aud: 'admin' }))).toBe('success');
  });

  it('rejects an admin token whose sub is not admin-prefixed, even with aud admin', async () => {
    const { adminStrategy } = makeStrategies();
    const t = jwt.sign({ sub: 'user_1', email: 'a@risa.gov.rw', aud: 'admin' });
    await expect(adminStrategy.validate(req(t), decode(t))).rejects.toThrow(UnauthorizedException);
  });

  it('rejects an admin token with no admin_sessions row, an expired row, or a deactivated admin', async () => {
    const { adminStrategy, prisma } = makeStrategies();
    const t = jwt.sign({ sub: 'admin:1', email: 'it@risa.gov.rw', aud: 'admin' });
    prisma.adminSession.findUnique.mockResolvedValue(null);
    await expect(adminStrategy.validate(req(t), decode(t))).rejects.toThrow(UnauthorizedException);

    prisma.adminSession.findUnique.mockResolvedValue({
      id: 'as1', adminUserId: '1', expiresAt: new Date(Date.now() - 1000), lastSeenAt: new Date(),
    });
    await expect(adminStrategy.validate(req(t), decode(t))).rejects.toThrow(UnauthorizedException);

    prisma.adminSession.findUnique.mockResolvedValue({
      id: 'as1', adminUserId: '1', expiresAt: new Date(Date.now() + 60_000), lastSeenAt: new Date(),
    });
    prisma.adminUser.findUnique.mockResolvedValue({ id: '1', email: 'it@risa.gov.rw', isActive: false });
    await expect(adminStrategy.validate(req(t), decode(t))).rejects.toThrow(UnauthorizedException);
  });

  it('rejects a session row that belongs to a different administrator than the token claims', async () => {
    const { adminStrategy, prisma } = makeStrategies();
    const t = jwt.sign({ sub: 'admin:1', email: 'it@risa.gov.rw', aud: 'admin' });
    prisma.adminSession.findUnique.mockResolvedValue({
      id: 'as1', adminUserId: '2', expiresAt: new Date(Date.now() + 60_000), lastSeenAt: new Date(),
    });
    await expect(adminStrategy.validate(req(t), decode(t))).rejects.toThrow(UnauthorizedException);
  });

  it('touches lastSeenAt only when stale, and swallows a failing write', async () => {
    const { adminStrategy, prisma } = makeStrategies();
    const t = jwt.sign({ sub: 'admin:1', email: 'it@risa.gov.rw', aud: 'admin' });
    prisma.adminUser.findUnique.mockResolvedValue({ id: '1', email: 'it@risa.gov.rw', isActive: true });
    prisma.adminSession.findUnique.mockResolvedValue({
      id: 'as1', adminUserId: '1', expiresAt: new Date(Date.now() + 60_000), lastSeenAt: new Date(),
    });
    await adminStrategy.validate(req(t), decode(t));
    expect(prisma.adminSession.update).not.toHaveBeenCalled();

    prisma.adminSession.findUnique.mockResolvedValue({
      id: 'as1', adminUserId: '1', expiresAt: new Date(Date.now() + 60_000), lastSeenAt: new Date(Date.now() - 61_000),
    });
    prisma.adminSession.update.mockRejectedValue(new Error('revoked concurrently'));
    await expect(adminStrategy.validate(req(t), decode(t))).resolves.toEqual(
      expect.objectContaining({ id: '1', email: 'it@risa.gov.rw', sessionId: 'as1' }),
    );
    expect(prisma.adminSession.update).toHaveBeenCalledWith({ where: { id: 'as1' }, data: { lastSeenAt: expect.any(Date) } });
  });
});

describe('AdminGuard', () => {
  it('uses the admin-jwt strategy and stores the principal on req.admin, not req.user', async () => {
    const guard = new AdminGuard();
    expect(await (guard as any).getAuthenticateOptions()).toEqual({ property: 'admin' });
  });
});
