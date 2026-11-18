import axios from 'axios';
import { ZimbraService } from './zimbra.service';
import { ResolvedConnector } from '../provider/connector/connector.types';

const caps = new ZimbraService().capabilities;
const connector = (explicit?: ResolvedConnector['explicit']): ResolvedConnector => ({
  key: 'zimbra', config: {}, capabilities: caps, explicit,
  policy: { timeoutMs: 30000, retries: 0, tlsRejectUnauthorized: true },
});
const session = (c?: ResolvedConnector) => ({ host: 'mail.risa.gov.rw', email: 'a@risa.gov.rw', authToken: 't', connector: c });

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
});
