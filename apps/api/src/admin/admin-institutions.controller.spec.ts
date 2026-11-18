import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { PrismaService } from '../prisma/prisma.service';
import { AdminInstitutionsController } from './admin-institutions.controller';
import { AdminInstitutionsService } from './admin-institutions.service';
import { AdminGuard } from './admin.guard';
import { AdminJwtStrategy } from './strategies/admin-jwt.strategy';

describe('AdminInstitutionsController (HTTP, real AdminGuard + strategy)', () => {
  let app: INestApplication;
  let jwt: JwtService;
  const service = {
    connectors: jest.fn(() => []),
    list: jest.fn(async () => []),
    create: jest.fn(async (_a: any, dto: any) => ({ id: dto.id })),
    update: jest.fn(async () => ({})),
    findOne: jest.fn(async () => ({})),
    setEnabled: jest.fn(async () => ({ enabled: false, revokedSessions: 0 })),
    test: jest.fn(async () => ({ ok: true, latencyMs: 1, message: 'ok' })),
    checkHealth: jest.fn(async () => ({ ok: true, latencyMs: 1, message: 'ok' })),
    healthHistory: jest.fn(async () => []),
    auditLog: jest.fn(async () => []),
  };
  const prisma = {
    adminSession: { findUnique: jest.fn(), update: jest.fn() },
    adminUser: { findUnique: jest.fn() },
  };

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      imports: [PassportModule, JwtModule.register({ secret: 'test-secret' })],
      controllers: [AdminInstitutionsController],
      providers: [
        AdminGuard,
        AdminJwtStrategy,
        { provide: ConfigService, useValue: { get: () => 'test-secret' } },
        { provide: PrismaService, useValue: prisma },
        { provide: AdminInstitutionsService, useValue: service },
      ],
    }).compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
    jwt = mod.get(JwtService);
  });
  afterAll(() => app.close());

  const token = () => jwt.sign({ sub: 'admin:adm1', email: 'it@risa.gov.rw', aud: 'admin' });
  function liveSession() {
    prisma.adminSession.findUnique.mockResolvedValue({
      id: 'as1', adminUserId: 'adm1', expiresAt: new Date(Date.now() + 60_000), lastSeenAt: new Date(),
    });
    prisma.adminUser.findUnique.mockResolvedValue({ id: 'adm1', email: 'it@risa.gov.rw', isActive: true });
  }
  beforeEach(() => { jest.clearAllMocks(); liveSession(); });

  it('rejects every route without a token', async () => {
    for (const [method, path] of [
      ['get', '/admin/connectors'], ['get', '/admin/institutions'], ['post', '/admin/institutions'],
      ['post', '/admin/institutions/test'], ['get', '/admin/institutions/risa'], ['patch', '/admin/institutions/risa'],
      ['post', '/admin/institutions/risa/enabled'], ['post', '/admin/institutions/risa/health'],
      ['get', '/admin/institutions/risa/health'], ['get', '/admin/audit'],
    ] as const) {
      await (request(app.getHttpServer()) as any)[method](path).expect(401);
    }
    expect(service.auditLog).not.toHaveBeenCalled();
  });

  it('rejects a mailbox-user token (no admin audience)', async () => {
    const userToken = jwt.sign({ sub: 'user_1', email: 'a@risa.gov.rw' });
    await request(app.getHttpServer()).get('/admin/institutions').set('Authorization', `Bearer ${userToken}`).expect(401);
  });

  it('populates req.admin at runtime: the service sees the guard-authenticated principal, not the body', async () => {
    await request(app.getHttpServer())
      .post('/admin/institutions/risa/enabled')
      .set('Authorization', `Bearer ${token()}`)
      .send({ enabled: false })
      .expect(200, { enabled: false, revokedSessions: 0 });
    expect(service.setEnabled).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'adm1', email: 'it@risa.gov.rw' }), 'risa', false,
    );
    const p = (service.setEnabled.mock.calls[0] as any[])[0];
    expect(p).not.toHaveProperty('token');
  });

  it('strips id and provider from a PATCH body so they can never be applied', async () => {
    await request(app.getHttpServer())
      .patch('/admin/institutions/risa')
      .set('Authorization', `Bearer ${token()}`)
      .send({ label: 'New', id: 'hijack', provider: 'ews' })
      .expect(200);
    const dto = (service.update.mock.calls[0] as any[])[2];
    expect(dto).toEqual({ label: 'New' });
  });

  it('validates the create body (id pattern, lowercased + trimmed emailDomain)', async () => {
    const auth = { Authorization: `Bearer ${token()}` };
    await request(app.getHttpServer()).post('/admin/institutions').set(auth)
      .send({ id: 'Bad Id', label: 'x', provider: 'zimbra', config: {}, testPassed: true }).expect(400);
    await request(app.getHttpServer()).post('/admin/institutions').set(auth)
      .send({ id: 'risa', label: 'RISA', provider: 'zimbra', emailDomain: '  RISA.GOV.RW ', config: { host: 'h' }, testPassed: true })
      .expect(201);
    expect((service.create.mock.calls[0] as any[])[1].emailDomain).toBe('risa.gov.rw');
  });

  it('rejects a test request with a missing or malformed probe as a 400', async () => {
    const auth = { Authorization: `Bearer ${token()}` };
    const base = { provider: 'zimbra', config: { host: 'h' } };
    await request(app.getHttpServer()).post('/admin/institutions/test').set(auth).send(base).expect(400);
    await request(app.getHttpServer()).post('/admin/institutions/test').set(auth).send({ ...base, probe: 'x' }).expect(400);
    await request(app.getHttpServer()).post('/admin/institutions/test').set(auth)
      .send({ ...base, probe: { email: 'nope', password: '' } }).expect(400);
    expect(service.test).not.toHaveBeenCalled();
  });

  it('routes POST /institutions/test to the probe, not to an :id route', async () => {
    await request(app.getHttpServer()).post('/admin/institutions/test').set('Authorization', `Bearer ${token()}`)
      .send({ provider: 'zimbra', config: { host: 'h' }, probe: { email: 'a@risa.gov.rw', password: 'pw' } })
      .expect(200, { ok: true, latencyMs: 1, message: 'ok' });
    expect(service.test).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'adm1' }),
      expect.objectContaining({ provider: 'zimbra' }),
      { email: 'a@risa.gov.rw', password: 'pw' },
    );
    expect(service.findOne).not.toHaveBeenCalled();
  });
});
