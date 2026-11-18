import axios from 'axios';
import { ZIMBRA_DEFAULT_TIMEOUT_MS, ZimbraService } from './zimbra.service';
import { ZimbraConnector } from '../provider/connector/definitions/zimbra.connector';
import { ResolvedConnector } from '../provider/connector/connector.types';

const caps = new ZimbraService().capabilities;
const connector = (explicit?: ResolvedConnector['explicit']): ResolvedConnector => ({
  key: 'zimbra', config: {}, capabilities: caps, explicit,
});
const session = (c?: ResolvedConnector) => ({ host: 'mail.risa.gov.rw', email: 'a@risa.gov.rw', authToken: 't', connector: c });

describe('Zimbra declared timeout default', () => {
  it('is 15000: what the client really uses, so saving an untouched form field is a no-op', () => {
    const def = new ZimbraConnector(new ZimbraService());
    expect(ZIMBRA_DEFAULT_TIMEOUT_MS).toBe(15000);
    expect(def.fields.find((f) => f.key === 'timeoutMs')!.default).toBe(15000);
    expect(def.normalize({ host: 'mail.risa.gov.rw' }).timeoutMs).toBe(15000);
  });
});

describe('Zimbra client honours the institution policy', () => {
  let create: jest.SpyInstance;
  beforeEach(() => {
    // A client whose post fails fast: we only inspect how it was built.
    create = jest.spyOn(axios, 'create').mockReturnValue({
      post: jest.fn().mockRejectedValue(new Error('stop')),
      interceptors: { request: { use: jest.fn() }, response: { use: jest.fn() } },
    } as any);
  });
  afterEach(() => create.mockRestore());

  const build = async (c?: ResolvedConnector) => {
    await new ZimbraService().getFolders(session(c) as any).catch(() => undefined);
    return create.mock.calls[0][0];
  };

  it('keeps today\'s behaviour with no connector, or one nobody configured', async () => {
    for (const c of [undefined, connector(), connector({})]) {
      create.mockClear();
      const cfg = await build(c);
      expect(cfg.timeout).toBe(15000);
      expect(cfg.httpsAgent).toBeUndefined();
    }
  });

  it('passes an administrator\'s timeout to the client', async () => {
    expect((await build(connector({ timeoutMs: 5000 }))).timeout).toBe(5000);
  });

  it('uses a non-verifying agent only when TLS verification was explicitly turned off', async () => {
    const cfg = await build(connector({ tlsRejectUnauthorized: false }));
    expect(cfg.httpsAgent.options.rejectUnauthorized).toBe(false);
    create.mockClear();
    expect((await build(connector({ tlsRejectUnauthorized: true }))).httpsAgent).toBeUndefined();
  });

  it('applies the login-leg connector to authenticate as well', async () => {
    await new ZimbraService()
      .authenticate('mail.risa.gov.rw', 'a@risa.gov.rw', 'pw', { connector: connector({ timeoutMs: 7000 }) })
      .catch(() => undefined);
    expect(create.mock.calls[0][0].timeout).toBe(7000);
  });

  it('applies the policy to the two-factor leg too (TLS off and timeout)', async () => {
    await new ZimbraService()
      .verifyTwoFactor('mail.risa.gov.rw', 'a@risa.gov.rw', 'pre', '123456', {
        explicit: { tlsRejectUnauthorized: false, timeoutMs: 6000 },
      })
      .catch(() => undefined);
    const cfg = create.mock.calls[0][0];
    expect(cfg.httpsAgent.options.rejectUnauthorized).toBe(false);
    expect(cfg.timeout).toBe(6000);
  });

  it('leaves the two-factor leg on today\'s defaults when no policy was carried', async () => {
    await new ZimbraService()
      .verifyTwoFactor('mail.risa.gov.rw', 'a@risa.gov.rw', 'pre', '123456')
      .catch(() => undefined);
    const cfg = create.mock.calls[0][0];
    expect(cfg.timeout).toBe(15000);
    expect(cfg.httpsAgent).toBeUndefined();
  });
});
