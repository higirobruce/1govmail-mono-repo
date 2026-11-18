import { ZimbraService } from '../../zimbra/zimbra.service';
import { buildMailSession, MailSessionUser } from '../mail-session';
import { connectorCache } from './connector.cache';
import { testRegistry } from './testing';

const user: MailSessionUser = {
  zimbraHost: 'mail.risa.gov.rw', email: 'a@risa.gov.rw', authToken: 'tok', csrfToken: 'csrf',
  provider: 'zimbra', institutionId: 'risa',
};

function fakePrisma(rows: any[]) {
  const state = { rows };
  return {
    state,
    institution: {
      findMany: jest.fn(async () => state.rows.filter((r) => r.enabled)),
      findUnique: jest.fn(async ({ where }: any) => state.rows.find((r) => r.id === where.id) ?? null),
    },
  };
}

const row = (over: Record<string, unknown> = {}) => ({
  id: 'risa', provider: 'zimbra', enabled: true, config: { host: 'mail.risa.gov.rw' },
  capabilityOverrides: {}, policy: {}, ...over,
});

describe('connectorCache', () => {
  beforeEach(() => connectorCache.clear());
  afterAll(() => connectorCache.clear());

  // Review Focus #1: a login must not depend on the admin screen ever having been used.
  it('falls back to connector defaults when the institution is missing or its config is empty', async () => {
    // Unbound cache, null institutionId.
    expect(buildMailSession({ ...user, institutionId: null }).connector!.explicit).toBeUndefined();

    // Bound, but the institution is not in the cache at all.
    const prisma = fakePrisma([]);
    connectorCache.bind({ prisma: prisma as any, registry: testRegistry(new ZimbraService()) });
    await connectorCache.refresh();
    const missing = buildMailSession({ ...user, institutionId: 'deleted-row' }).connector!;
    // Zimbra's declared default is its real 15 s client timeout, not the probe's 30 s.
    expect(missing.config.timeoutMs).toBe(15000);
    expect(missing.explicit).toBeUndefined();
    expect(missing.capabilities.freeBusy).toBe(true);

    // An entry with an empty config.
    connectorCache.set('risa', {
      key: 'zimbra', config: {}, capabilities: missing.capabilities,
    });
    expect(() => buildMailSession(user)).not.toThrow();

    // Unknown provider key never throws either.
    expect(() => buildMailSession({ ...user, provider: 'carrier-pigeon', institutionId: 'nope' })).not.toThrow();
  });

  it('resolves an empty stored config to the connector\'s declared field defaults', async () => {
    const saved = process.env.MAIL_CRED_KEY;
    process.env.MAIL_CRED_KEY = 'a'.repeat(48); // EwsConnector.available() requires it
    try {
      await ewsDefaultsCase();
    } finally {
      if (saved === undefined) delete process.env.MAIL_CRED_KEY;
      else process.env.MAIL_CRED_KEY = saved;
    }
  });

  async function ewsDefaultsCase() {
    const prisma = fakePrisma([row({ id: 'ews1', provider: 'ews', config: {} })]);
    connectorCache.bind({
      prisma: prisma as any,
      registry: testRegistry(new ZimbraService(), undefined, { capabilities: new ZimbraService().capabilities } as any),
    });
    await connectorCache.refresh();
    expect(connectorCache.get('ews1')!.config).toMatchObject({ ewsPath: '/EWS/Exchange.asmx', timeoutMs: 30000 });
  }

  it('serves a saved policy change after invalidate + refresh, without a re-login', async () => {
    const prisma = fakePrisma([row({ config: { host: 'mail.risa.gov.rw', timeoutMs: 30000 } })]);
    connectorCache.bind({ prisma: prisma as any, registry: testRegistry(new ZimbraService()) });
    await connectorCache.refresh();
    expect(buildMailSession(user).connector!.explicit!.timeoutMs).toBe(30000);

    prisma.state.rows = [row({ config: { host: 'mail.risa.gov.rw', timeoutMs: 5000 } })];
    connectorCache.invalidate('risa');
    // Stale beats fail-open: the old entry serves until the reload lands.
    expect(connectorCache.get('risa')!.explicit!.timeoutMs).toBe(30000);
    await connectorCache.refresh();
    expect(buildMailSession(user).connector!.explicit!.timeoutMs).toBe(5000);
  });

  it('records as explicit only the policy values an administrator stored', async () => {
    const prisma = fakePrisma([
      row({ id: 'plain' }),
      row({ id: 'tuned', config: { host: 'h', timeoutMs: 5000, tlsRejectUnauthorized: false } }),
      row({ id: 'reservedPolicy', policy: { timeoutMs: 8000, tlsRejectUnauthorized: false } }),
    ]);
    connectorCache.bind({ prisma: prisma as any, registry: testRegistry(new ZimbraService()) });
    await connectorCache.refresh();
    expect(connectorCache.get('plain')!.explicit).toEqual({});
    expect(connectorCache.get('tuned')!.explicit).toEqual({ timeoutMs: 5000, tlsRejectUnauthorized: false });
    // The `policy` column is reserved: a value in it must never take effect.
    expect(connectorCache.get('reservedPolicy')!.explicit).toEqual({});
  });

  it('merges capability overrides one-directionally', async () => {
    const prisma = fakePrisma([row({ capabilityOverrides: { freeBusy: false } })]);
    connectorCache.bind({ prisma: prisma as any, registry: testRegistry(new ZimbraService()) });
    await connectorCache.refresh();
    const caps = buildMailSession(user).connector!.capabilities;
    expect(caps.freeBusy).toBe(false);
    expect(caps.inviteReply).toBe(true);
  });

  it('keeps the last good values when a refresh read fails', async () => {
    const prisma = fakePrisma([row({ config: { host: 'mail.risa.gov.rw', timeoutMs: 5000 } })]);
    connectorCache.bind({ prisma: prisma as any, registry: testRegistry(new ZimbraService()) });
    await connectorCache.refresh();
    prisma.institution.findMany.mockRejectedValueOnce(new Error('db down'));
    await expect(connectorCache.refresh()).rejects.toThrow('db down');
    expect(buildMailSession(user).connector!.explicit!.timeoutMs).toBe(5000);
  });

  it('does not let an in-flight refresh resurrect a value invalidated while it read', async () => {
    const prisma = fakePrisma([row({ config: { host: 'mail.risa.gov.rw', timeoutMs: 5000 } })]);
    connectorCache.bind({ prisma: prisma as any, registry: testRegistry(new ZimbraService()) });
    let release!: () => void;
    prisma.institution.findMany.mockImplementationOnce(async () => {
      const stale = [row({ config: { host: 'mail.risa.gov.rw', timeoutMs: 1111 } })];
      await new Promise<void>((r) => (release = r));
      return stale;
    });
    const inFlight = connectorCache.refresh();
    connectorCache.invalidate('risa'); // admin saves while the read is pending
    release();
    await inFlight;
    await new Promise((r) => setImmediate(r)); // let the invalidate's own reload land
    expect(connectorCache.get('risa')!.explicit!.timeoutMs).toBe(5000);
  });

  describe('stale beats fail-open (capability overrides)', () => {
    const off = () => buildMailSession(user).connector!.capabilities.freeBusy;

    it('keeps enforcing an override while an invalidated entry reloads', async () => {
      const prisma = fakePrisma([row({ capabilityOverrides: { freeBusy: false } })]);
      connectorCache.bind({ prisma: prisma as any, registry: testRegistry(new ZimbraService()) });
      await connectorCache.refresh();
      let release!: () => void;
      prisma.institution.findUnique.mockImplementationOnce(
        () => new Promise((r) => (release = () => r(row({ capabilityOverrides: { freeBusy: false, inviteReply: false } })))),
      );
      connectorCache.invalidate('risa');
      expect(off()).toBe(false); // reload still in flight
      release();
      await new Promise((r) => setImmediate(r));
      expect(buildMailSession(user).connector!.capabilities.inviteReply).toBe(false);
    });

    it('keeps the override when the reload fails, retrying once', async () => {
      const prisma = fakePrisma([row({ capabilityOverrides: { freeBusy: false } })]);
      connectorCache.bind({ prisma: prisma as any, registry: testRegistry(new ZimbraService()) });
      await connectorCache.refresh();
      const err = jest.spyOn((connectorCache as any).logger, 'error').mockImplementation(() => undefined);
      prisma.institution.findUnique.mockRejectedValue(new Error('db down'));
      connectorCache.invalidate('risa');
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      expect(prisma.institution.findUnique).toHaveBeenCalledTimes(2);
      expect(err).toHaveBeenCalled();
      expect(off()).toBe(false);
    });

    it('recovers when the retry succeeds', async () => {
      const prisma = fakePrisma([row({ capabilityOverrides: { freeBusy: false } })]);
      connectorCache.bind({ prisma: prisma as any, registry: testRegistry(new ZimbraService()) });
      await connectorCache.refresh();
      prisma.state.rows = [row({ capabilityOverrides: {} })];
      prisma.institution.findUnique.mockRejectedValueOnce(new Error('blip'));
      connectorCache.invalidate('risa');
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      expect(off()).toBe(true);
    });
  });

  it('only a real boolean override counts; a stored 0 or "false" never leaves a capability enabled-by-accident', async () => {
    const prisma = fakePrisma([row({ capabilityOverrides: { freeBusy: 0, galSearch: 'false', inviteReply: false } })]);
    connectorCache.bind({ prisma: prisma as any, registry: testRegistry(new ZimbraService()) });
    await connectorCache.refresh();
    const caps = buildMailSession(user).connector!.capabilities;
    expect(caps.inviteReply).toBe(false);
    for (const v of Object.values(caps)) expect(typeof v).toBe('boolean');
  });

  it('never serves a disabled institution\'s entry', async () => {
    const prisma = fakePrisma([row({ enabled: false })]);
    connectorCache.bind({ prisma: prisma as any, registry: testRegistry(new ZimbraService()) });
    await connectorCache.refresh();
    expect(connectorCache.get('risa')).toBeUndefined();
  });
});
