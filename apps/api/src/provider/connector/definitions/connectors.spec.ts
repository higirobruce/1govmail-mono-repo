import { ZimbraConnector } from './zimbra.connector';
import { EwsConnector } from './ews.connector';
import { MemoryConnector } from './memory.connector';

const probe = { email: 'a@risa.gov.rw', password: 'hunter2' };
const caps = { structuredSearch: true } as any;

const GET_FOLDER_OK = `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>
<m:GetFolderResponse xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
<m:ResponseMessages><m:GetFolderResponseMessage ResponseClass="Success"><m:ResponseCode>NoError</m:ResponseCode>
<m:Folders><t:Folder><t:DisplayName>Inbox</t:DisplayName></t:Folder></m:Folders></m:GetFolderResponseMessage></m:ResponseMessages>
</m:GetFolderResponse></s:Body></s:Envelope>`;

function failing(code: string | undefined, extra: Record<string, unknown> = {}) {
  return Object.assign(new Error(`boom ${probe.password}`), { code, ...extra });
}

describe('ZimbraConnector', () => {
  const cfg = { host: 'mail.risa.gov.rw', tlsRejectUnauthorized: true, timeoutMs: 1000 };
  const build = (post: jest.Mock) => new ZimbraConnector({ capabilities: caps } as any, post);

  it('declares the exact field keys and defaults', () => {
    const z = build(jest.fn());
    expect(z.key).toBe('zimbra');
    expect(z.fields.map((f) => [f.key, f.type, f.required, f.default])).toEqual([
      ['host', 'host', true, undefined],
      ['tlsRejectUnauthorized', 'boolean', false, true],
      ['timeoutMs', 'number', false, 15000],
    ]);
  });

  it('normalizes a host by stripping scheme, path, whitespace and case', () => {
    const z = build(jest.fn());
    expect(z.normalize({ host: '  HTTPS://Mail.RISA.gov.rw/  ' }).host).toBe('mail.risa.gov.rw');
    expect(z.normalize({ host: 'mail.risa.gov.rw:8443' }).host).toBe('mail.risa.gov.rw:8443');
    // an explicit plain-http host keeps working, so its scheme is preserved
    expect(z.normalize({ host: 'http://Mail.Lab:8080/' }).host).toBe('http://mail.lab:8080');
  });

  it('fills defaults on normalize', () => {
    const n = build(jest.fn()).normalize({ host: 'a.b' });
    expect(n).toMatchObject({ tlsRejectUnauthorized: true, timeoutMs: 15000 });
  });

  it('rejects a missing host by key', () => {
    expect(build(jest.fn()).validate({})).toEqual([{ field: 'host', message: expect.any(String) }]);
    expect(build(jest.fn()).validate({ host: 'mail.risa.gov.rw' })).toEqual([]);
  });

  it('maps each failure class to a distinguishable message', async () => {
    const msg = async (err: unknown) => {
      const z = build(jest.fn().mockRejectedValue(err));
      return (await z.testConnection(cfg, {}, probe)).message;
    };
    const unreachable = await msg(failing('ENOTFOUND'));
    const cert = await msg(failing('CERT_HAS_EXPIRED'));
    const creds = await msg(failing(undefined, { response: { status: 500, data: { Body: { Fault: { Detail: { Error: { Code: 'account.AUTH_FAILED' } } } } } } }));
    expect(unreachable).toMatch(/could not be reached/i);
    expect(cert).toMatch(/certificate/i);
    expect(creds).toMatch(/password|credential/i);
    expect(new Set([unreachable, cert, creds]).size).toBe(3);
    expect(await msg(failing('ECONNREFUSED'))).toMatch(/could not be reached/i);
    expect(await msg(failing('DEPTH_ZERO_SELF_SIGNED_CERT'))).toMatch(/certificate/i);
    expect(await msg(failing('UNABLE_TO_VERIFY_LEAF_SIGNATURE'))).toMatch(/certificate/i);
    expect(await msg(failing(undefined, { response: { status: 401 } }))).toMatch(/password|credential/i);
  });

  it('reports ok with a latency on success and never echoes the probe password', async () => {
    const post = jest.fn().mockResolvedValue({ status: 200, data: { Body: { AuthResponse: { authToken: [{ _content: 'tok' }] } } } });
    const r = await build(post).testConnection(cfg, {}, probe);
    expect(r.ok).toBe(true);
    expect(r.latencyMs).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(r)).not.toContain('hunter2');
    expect(post.mock.calls[0][0]).toBe('https://mail.risa.gov.rw/service/soap');
  });

  it('never echoes the password on failure either', async () => {
    const r = await build(jest.fn().mockRejectedValue(failing('ENOTFOUND'))).testConnection(cfg, {}, probe);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain('hunter2');
  });

  it('is always available', () => {
    expect(build(jest.fn()).available()).toEqual({ ok: true });
  });
});

describe('EwsConnector', () => {
  const cfg = { host: 'webmail.minaffet.gov.rw', ntlmDomain: 'MINAFFET', ewsPath: '/EWS/Exchange.asmx', tlsRejectUnauthorized: true, timeoutMs: 1000 };
  type Cb = (err: any, res?: any) => void;
  const poster = (impl: (opts: any, cb: Cb) => void) => jest.fn(impl);
  const build = (post: jest.Mock) => new EwsConnector({ capabilities: caps } as any, post as any);
  const savedKey = process.env.MAIL_CRED_KEY;
  afterEach(() => {
    if (savedKey === undefined) delete process.env.MAIL_CRED_KEY;
    else process.env.MAIL_CRED_KEY = savedKey;
  });

  it('declares the exact field keys and defaults', () => {
    const e = build(poster(() => undefined));
    expect(e.key).toBe('ews');
    expect(e.fields.map((f) => [f.key, f.required, f.default])).toEqual([
      ['host', true, undefined],
      ['ntlmDomain', true, undefined],
      ['ewsPath', false, '/EWS/Exchange.asmx'],
      ['tlsRejectUnauthorized', false, true],
      ['timeoutMs', false, 30000],
    ]);
    expect(e.fields.find((f) => f.key === 'ntlmDomain')!.help).toBe(
      'The NetBIOS domain (e.g. MINAFFET), not the DNS domain',
    );
  });

  it('rejects a missing required field by key', () => {
    expect(build(poster(() => undefined)).validate({ host: 'webmail.minaffet.gov.rw' }))
      .toEqual([{ field: 'ntlmDomain', message: expect.stringMatching(/NetBIOS/i) }]);
  });

  it('rejects a DNS-style domain in ntlmDomain', () => {
    const errs = build(poster(() => undefined)).validate({ host: 'x.y', ntlmDomain: 'minaffet.gov.rw' });
    expect(errs).toEqual([{ field: 'ntlmDomain', message: expect.stringMatching(/NetBIOS/i) }]);
  });

  it('normalizes host and fills defaults', () => {
    const n = build(poster(() => undefined)).normalize({ host: ' HTTPS://Webmail.MinAffet.gov.rw/ ', ntlmDomain: ' MINAFFET ' });
    expect(n).toMatchObject({ host: 'webmail.minaffet.gov.rw', ntlmDomain: 'MINAFFET', ewsPath: '/EWS/Exchange.asmx', tlsRejectUnauthorized: true, timeoutMs: 30000 });
  });

  it('maps each failure class to a distinguishable message', async () => {
    const msg = async (impl: (opts: any, cb: Cb) => void) =>
      (await build(poster(impl)).testConnection(cfg, {}, probe)).message;
    const unreachable = await msg((_o, cb) => cb(failing('ENOTFOUND')));
    const cert = await msg((_o, cb) => cb(failing('CERT_HAS_EXPIRED')));
    const domain = await msg((_o, cb) => cb(null, { statusCode: 401, body: '', headers: { 'www-authenticate': 'NTLM' } }));
    const creds = await msg((_o, cb) => cb(null, { statusCode: 401, body: '', headers: {} }));
    expect(unreachable).toMatch(/could not be reached/i);
    expect(cert).toMatch(/certificate/i);
    expect(domain).toMatch(/NetBIOS|domain/i);
    expect(creds).toMatch(/password|credential/i);
    expect(new Set([unreachable, cert, domain, creds]).size).toBe(4);
    expect(creds).not.toMatch(/NetBIOS/i);
  });

  it('sends DOMAIN credentials over a throwaway agent that is destroyed afterwards', async () => {
    let agent: any;
    const post = poster((opts, cb) => {
      agent = opts.agent;
      expect(opts.domain).toBe('MINAFFET');
      expect(opts.username).toBe('a');
      expect(opts.url).toBe('https://webmail.minaffet.gov.rw/EWS/Exchange.asmx');
      expect(opts.agent.options.rejectUnauthorized).toBe(true);
      const destroy = jest.spyOn(opts.agent, 'destroy');
      cb(null, { statusCode: 200, body: GET_FOLDER_OK, headers: {} });
      agent.__destroy = destroy;
    });
    const r = await build(post).testConnection(cfg, {}, probe);
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r)).not.toContain('hunter2');
    expect(agent.__destroy).toHaveBeenCalled();
  });

  it('does not report success for a 2xx that is not an Exchange SOAP response', async () => {
    const bodies = [
      '<html><body>Please sign in to the guest network</body></html>',
      '',
      '<ok/>',
      'not xml at all',
      '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body/></s:Envelope>',
    ];
    for (const body of bodies) {
      const r = await build(poster((_o, cb) => cb(null, { statusCode: 200, body, headers: {} }))).testConnection(cfg, {}, probe);
      expect(r.ok).toBe(false);
      expect(r.message).not.toMatch(/Connected and signed in/);
      expect(r.message).toMatch(/Exchange Web Services/);
    }
  });

  it('still reports a 200 SOAP error body as a failure, and a Warning response as success', async () => {
    const err = GET_FOLDER_OK.replace('Success', 'Error').replace('NoError', 'ErrorAccessDenied');
    const warn = GET_FOLDER_OK.replace('Success', 'Warning');
    expect((await build(poster((_o, cb) => cb(null, { statusCode: 200, body: err, headers: {} }))).testConnection(cfg, {}, probe)).ok).toBe(false);
    expect((await build(poster((_o, cb) => cb(null, { statusCode: 200, body: warn, headers: {} }))).testConnection(cfg, {}, probe)).ok).toBe(true);
  });

  it('honours tlsRejectUnauthorized=false on the probe agent', async () => {
    const post = poster((opts, cb) => {
      expect(opts.agent.options.rejectUnauthorized).toBe(false);
      cb(null, { statusCode: 200, body: GET_FOLDER_OK, headers: {} });
    });
    expect((await build(post).testConnection({ ...cfg, tlsRejectUnauthorized: false }, {}, probe)).ok).toBe(true);
  });

  it('is unavailable without MAIL_CRED_KEY, available with it', () => {
    delete process.env.MAIL_CRED_KEY;
    const e = build(poster(() => undefined));
    expect(e.available()).toEqual({ ok: false, reason: expect.stringMatching(/MAIL_CRED_KEY/) });
    process.env.MAIL_CRED_KEY = 'k';
    expect(e.available()).toEqual({ ok: true });
  });
});

describe('ZimbraConnector availability and MemoryConnector', () => {
  afterEach(() => { delete process.env.MAIL_PROVIDER_MEMORY; });

  it('Zimbra is always available', () => {
    delete process.env.MAIL_CRED_KEY;
    expect(new ZimbraConnector({} as any).available()).toEqual({ ok: true });
  });

  it('Memory carries the MAIL_PROVIDER_MEMORY gate', () => {
    const m = new MemoryConnector({ capabilities: caps } as any);
    expect(m.available()).toEqual({ ok: false, reason: expect.stringMatching(/not supported on this server/i) });
    process.env.MAIL_PROVIDER_MEMORY = 'true';
    expect(m.available()).toEqual({ ok: true });
    expect(m.fields).toEqual([]);
  });
});
