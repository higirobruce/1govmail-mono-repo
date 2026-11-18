import axios from 'axios';
import { ZimbraService } from '../../../zimbra/zimbra.service';
import { EwsService } from '../../../ews/ews.service';
import { EwsTransport } from '../../../ews/ews-transport';
import { ZimbraConnector } from './zimbra.connector';
import { EwsConnector } from './ews.connector';

/**
 * The connection test must exercise exactly what a real login sends. These
 * drive the REAL login path (ZimbraService.authenticate / EwsService.authenticate
 * over the real EwsTransport) and the probe with the same inputs, and compare
 * the requests they build.
 */
describe('connection test parity with real login', () => {
  const email = 'jane.doe@minaffet.gov.rw';
  const password = 'p@ss-w0rd';

  it('Zimbra probe posts the same AuthRequest body as ZimbraService.authenticate', async () => {
    const realPost = jest.fn().mockResolvedValue({ data: {} });
    const create = jest.spyOn(axios, 'create').mockReturnValue({
      post: realPost, interceptors: { request: { use: jest.fn() }, response: { use: jest.fn() } },
    } as any);
    try {
      await new ZimbraService().authenticate('mail.risa.gov.rw', email, password).catch(() => undefined);
    } finally {
      create.mockRestore();
    }
    const probePost = jest.fn().mockResolvedValue({ status: 200, data: {} });
    await new ZimbraConnector({} as any, probePost).testConnection({ host: 'mail.risa.gov.rw' }, {}, { email, password });

    expect(realPost).toHaveBeenCalledTimes(1);
    expect(realPost.mock.calls[0][0]).toBe('/service/soap');
    expect(probePost.mock.calls[0][0]).toBe('https://mail.risa.gov.rw/service/soap');
    expect(probePost.mock.calls[0][1]).toEqual(realPost.mock.calls[0][1]);
  });

  it('EWS probe presents the same endpoint, identity and body as the real transport', async () => {
    const saved = process.env.MAIL_CRED_KEY;
    process.env.MAIL_CRED_KEY = 'parity-spec-key';
    try {
      const real: any[] = [];
      const realPoster = (o: any, cb: any) => {
        real.push(o);
        cb(null, { statusCode: 200, body: '<ok/>', headers: {} });
      };
      const svc = new EwsService(new EwsTransport(realPoster as any));
      await svc.authenticate('webmail.minaffet.gov.rw', email, password, { ntlmDomain: 'MINAFFET' }).catch(() => undefined);

      const probed: any[] = [];
      const probePoster = (o: any, cb: any) => {
        probed.push(o);
        cb(null, { statusCode: 200, body: '<ok/>', headers: {} });
      };
      await new EwsConnector({} as any, probePoster as any).testConnection(
        { host: 'webmail.minaffet.gov.rw', ntlmDomain: 'MINAFFET' }, {}, { email, password },
      );

      expect(real.length).toBeGreaterThan(0);
      const pick = (o: any) => ({ url: o.url, username: o.username, domain: o.domain, password: o.password, body: o.body, headers: o.headers });
      expect(pick(probed[0])).toEqual(pick(real[0]));
      expect(probed[0].domain).toBe('MINAFFET');
      expect(probed[0].username).toBe('jane.doe');
    } finally {
      if (saved === undefined) delete process.env.MAIL_CRED_KEY;
      else process.env.MAIL_CRED_KEY = saved;
    }
  });
});
