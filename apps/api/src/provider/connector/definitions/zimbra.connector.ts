import * as https from 'https';
import axios from 'axios';
import { ZimbraService } from '../../../zimbra/zimbra.service';
import { MailProvider } from '../../mail-provider.interface';
import { MailProviderCapabilities } from '../../provider-types';
import { ConnectorDefinition, ConnectorField, FieldError, HealthResult } from '../connector.types';
import {
  BAD_CREDENTIALS_MESSAGE, DEFAULT_TIMEOUT_MS, baseUrl, classifyNetworkError, hostWithScheme,
  parseHost, tlsMessage, toBool, toTimeout, unreachableMessage, validateHost, validateTimeout,
} from './probe-support';

export interface ZimbraProbeRequest {
  url: string;
  body: unknown;
  httpsAgent: https.Agent;
  timeoutMs: number;
}
/** Resolves with `{ status, data }`; rejects with an axios-shaped error. */
export type ZimbraPost = (url: string, body: unknown, opts: Omit<ZimbraProbeRequest, 'url' | 'body'>) => Promise<{ status: number; data: any }>;

const defaultPost: ZimbraPost = (url, body, opts) =>
  axios.post(url, body, {
    httpsAgent: opts.httpsAgent,
    timeout: opts.timeoutMs,
    headers: { 'Content-Type': 'application/json' },
    // Every status is a result we classify ourselves, not an exception.
    validateStatus: () => true,
  });

const AUTH_FAULTS = ['AUTH_FAILED', 'NO_SUCH_ACCOUNT', 'AUTH_REQUIRED', 'ACCOUNT_INACTIVE'];

export class ZimbraConnector implements ConnectorDefinition {
  readonly key = 'zimbra';
  readonly label = 'Zimbra';
  readonly description = 'Zimbra Collaboration Suite over its SOAP API.';
  readonly fields: ConnectorField[] = [
    { key: 'host', label: 'Server host', type: 'host', required: true, placeholder: 'mail.example.gov.rw',
      help: 'Host name, optionally with a port (e.g. mail.example.gov.rw:8443).' },
    { key: 'tlsRejectUnauthorized', label: 'Verify TLS certificate', type: 'boolean', required: false, default: true,
      help: 'Turn off only for a lab server with a self-signed certificate.' },
    { key: 'timeoutMs', label: 'Timeout (ms)', type: 'number', required: false, default: DEFAULT_TIMEOUT_MS },
  ];

  constructor(
    private readonly zimbra: ZimbraService,
    private readonly post: ZimbraPost = defaultPost,
  ) {}

  get capabilities(): MailProviderCapabilities {
    return this.zimbra.capabilities;
  }

  provider(): MailProvider {
    return this.zimbra;
  }

  normalize(config: Record<string, unknown>): Record<string, unknown> {
    return {
      ...config,
      host: hostWithScheme(parseHost(config.host)),
      tlsRejectUnauthorized: toBool(config.tlsRejectUnauthorized, true),
      timeoutMs: toTimeout(config.timeoutMs),
    };
  }

  validate(config: Record<string, unknown>): FieldError[] {
    return [...validateHost(config), ...validateTimeout(config)];
  }

  async testConnection(
    config: Record<string, unknown>,
    _secrets: Record<string, string>,
    probe: { email: string; password: string },
  ): Promise<HealthResult> {
    const c = this.normalize(config) as { host: string; tlsRejectUnauthorized: boolean; timeoutMs: number };
    const started = Date.now();
    const done = (ok: boolean, message: string): HealthResult => ({
      ok, latencyMs: Date.now() - started, message,
    });
    // Throwaway agent: nothing authenticated is left behind for a session.
    const httpsAgent = new https.Agent({ keepAlive: false, rejectUnauthorized: c.tlsRejectUnauthorized });
    try {
      const res = await this.post(
        `${baseUrl(c.host)}/service/soap`,
        {
          Header: { context: { _jsns: 'urn:zimbra', userAgent: { name: 'ZimbraClient' } } },
          Body: {
            AuthRequest: {
              _jsns: 'urn:zimbraAccount',
              account: { by: 'name', _content: probe.email },
              password: { _content: probe.password },
            },
          },
        },
        { httpsAgent, timeoutMs: c.timeoutMs },
      );
      if (res.status >= 200 && res.status < 300 && res.data?.Body?.AuthResponse) {
        return done(true, 'Connected and signed in to Zimbra.');
      }
      return done(false, this.statusMessage(c.host, res.status, res.data));
    } catch (err) {
      const net = classifyNetworkError(err);
      if (net === 'tls') return done(false, tlsMessage(c.host));
      if (net === 'unreachable') return done(false, unreachableMessage(c.host));
      const response = (err as any)?.response;
      if (response) return done(false, this.statusMessage(c.host, response.status, response.data));
      return done(false, `The test sign-in failed for an unexpected reason (${(err as any)?.code ?? 'unknown error'}).`);
    } finally {
      httpsAgent.destroy();
    }
  }

  private statusMessage(host: string, status: number, data: any): string {
    const code: string = data?.Body?.Fault?.Detail?.Error?.Code ?? '';
    if (status === 401 || AUTH_FAULTS.some((f) => code.includes(f))) return BAD_CREDENTIALS_MESSAGE;
    return `${host} answered with HTTP ${status} and did not look like a Zimbra server${code ? ` (${code})` : ''}. Check the host and port.`;
  }

  available(): { ok: true } {
    return { ok: true };
  }
}
