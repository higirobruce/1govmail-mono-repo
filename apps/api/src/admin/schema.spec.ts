import { Prisma } from '@prisma/client';

describe('connector admin schema', () => {
  it('exposes the admin and health models with their required fields', () => {
    const models = Prisma.dmmf.datamodel.models as readonly any[];
    const fields = (n: string) => {
      const m = models.find((x) => x.name === n);
      if (!m) throw new Error(`model ${n} not found`);
      return m.fields.map((f: any) => f.name);
    };

    expect(fields('AdminUser')).toEqual(expect.arrayContaining([
      'id', 'email', 'passwordHash', 'displayName', 'isActive', 'lastLoginAt',
    ]));
    expect(fields('AdminSession')).toEqual(expect.arrayContaining([
      'id', 'adminUserId', 'token', 'expiresAt', 'lastSeenAt',
    ]));
    expect(fields('ConnectorHealth')).toEqual(expect.arrayContaining([
      'id', 'institutionId', 'ok', 'latencyMs', 'message', 'checkedAt', 'checkedByAdminId',
    ]));
    expect(fields('Institution')).toEqual(expect.arrayContaining([
      'config', 'secrets', 'capabilityOverrides', 'policy', 'lastHealthOk', 'lastHealthAt',
    ]));
    expect(fields('AuditLog')).toEqual(expect.arrayContaining(['adminUserId']));
  });
});
