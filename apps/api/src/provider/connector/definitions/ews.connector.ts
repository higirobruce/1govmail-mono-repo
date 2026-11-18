import * as https from 'https';
import { BadRequestException } from '@nestjs/common';
import { EwsService } from '../../../ews/ews.service';
import { deriveNtlmUsername } from '../../../ews/ews-login';
import { getFolderEnvelope } from '../../../ews/ews-envelopes';
import { NtlmPoster, inspectEwsXml, isEwsGetFolderSuccess, splitNtlmUsername } from '../../../ews/ews-transport';
import { MailProvider } from '../../mail-provider.interface';
import { MailProviderCapabilities } from '../../provider-types';
import { ConnectorDefinition, ConnectorField, FieldError, HealthResult } from '../connector.types';
import {
  BAD_CREDENTIALS_MESSAGE, DEFAULT_TIMEOUT_MS, baseUrl, classifyNetworkError, hostWithScheme,
  parseHost, timeoutError, tlsMessage, toBool, toTimeout, unreachableMessage, validateHost,
  validateTimeout,
} from './probe-support';

// httpntlm ships no types; same untyped require as EwsTransport.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const httpntlm = require('httpntlm') as { post: NtlmPoster };

const DEFAULT_EWS_PATH = '/EWS/Exchange.asmx';

export class EwsConnector implements ConnectorDefinition {
  readonly key = 'ews';
  readonly label = 'Microsoft Exchange (EWS)';
  readonly description = 'Exchange Web Services over NTLM.';
  readonly fields: ConnectorField[] = [
    { key: 'host', label: 'Server host', type: 'host', required: true, placeholder: 'webmail.example.gov.rw' },
    { key: 'ntlmDomain', label: 'NTLM domain', type: 'text', required: true, placeholder: 'MINAFFET',
      help: 'The NetBIOS domain (e.g. MINAFFET), not the DNS domain' },
    { key: 'ewsPath', label: 'EWS path', type: 'text', required: false, default: DEFAULT_EWS_PATH },
    { key: 'tlsRejectUnauthorized', label: 'Verify TLS certificate', type: 'boolean', required: false, default: true },
    { key: 'timeoutMs', label: 'Timeout (ms)', type: 'number', required: false, default: DEFAULT_TIMEOUT_MS },
  ];

  /** `ews` is null on a deployment without MAIL_CRED_KEY (see EwsModule). */
  constructor(
    private readonly ews: EwsService | null,
    private readonly ntlmPost: NtlmPoster = httpntlm.post,
  ) {}

  get capabilities(): MailProviderCapabilities {
    return this.ews!.capabilities;
  }

  provider(): MailProvider {
    if (!this.ews) {
      throw new BadRequestException(this.unavailableReason());
    }
    return this.ews;
  }

  private unavailableReason(): string {
    return 'Mail provider "ews" is not supported on this server: MAIL_CRED_KEY is not set, so Exchange mailbox credentials cannot be stored.';
  }

  /** The NTLM domain also lives in the legacy `ewsDomain` column read at login. */
  legacyColumns(config: Record<string, unknown>): { host: string; ewsDomain: string | null } {
    return {
      host: String(config.host ?? ''),
      ewsDomain: typeof config.ntlmDomain === 'string' ? config.ntlmDomain : null,
    };
  }

  normalize(config: Record<string, unknown>): Record<string, unknown> {
    const parsed = parseHost(config.host);
    const explicitPath = typeof config.ewsPath === 'string' ? config.ewsPath.trim() : '';
    // A pasted full endpoint URL keeps working: its path becomes ewsPath.
    const path = explicitPath || parsed.path || DEFAULT_EWS_PATH;
    return {
      ...config,
      host: hostWithScheme(parsed),
      ntlmDomain: typeof config.ntlmDomain === 'string' ? config.ntlmDomain.trim() : config.ntlmDomain,
      ewsPath: path.startsWith('/') ? path : `/${path}`,
      tlsRejectUnauthorized: toBool(config.tlsRejectUnauthorized, true),
      timeoutMs: toTimeout(config.timeoutMs),
    };
  }

  validate(config: Record<string, unknown>): FieldError[] {
    const errors = validateHost(config);
    const domain = typeof config.ntlmDomain === 'string' ? config.ntlmDomain.trim() : '';
    if (!domain) {
      errors.push({ field: 'ntlmDomain', message: 'The NetBIOS domain is required (e.g. MINAFFET), not the DNS domain.' });
    } else if (domain.includes('.')) {
      errors.push({ field: 'ntlmDomain', message: `"${domain}" looks like a DNS domain. Enter the NetBIOS domain instead (e.g. MINAFFET).` });
    }
    return [...errors, ...validateTimeout(config)];
  }

  async testConnection(
    config: Record<string, unknown>,
    _secrets: Record<string, string>,
    probe: { email: string; password: string },
  ): Promise<HealthResult> {
    const c = this.normalize(config) as {
      host: string; ntlmDomain: string; ewsPath: string; tlsRejectUnauthorized: boolean; timeoutMs: number;
    };
    const started = Date.now();
    const done = (ok: boolean, message: string): HealthResult => ({
      ok, latencyMs: Date.now() - started, message,
    });
    const login = deriveNtlmUsername(probe.email, c.ntlmDomain);
    const { domain, username } = splitNtlmUsername(login);

    // Throwaway agent, never stored: EwsTransport caches an authenticated
    // agent per mailbox, and a probe must not leave one for a session to reuse.
    const agent = new https.Agent({ keepAlive: false, rejectUnauthorized: c.tlsRejectUnauthorized });
    let timer: NodeJS.Timeout | undefined;
    try {
      const res = await new Promise<{ statusCode: number; body: string; headers?: Record<string, string> }>(
        (resolve, reject) => {
          timer = setTimeout(() => reject(timeoutError()), c.timeoutMs);
          this.ntlmPost(
            {
              url: baseUrl(c.host) + c.ewsPath,
              username,
              password: probe.password,
              domain,
              workstation: '',
              body: getFolderEnvelope('inbox'),
              headers: { 'Content-Type': 'text/xml; charset=utf-8' },
              agent,
            },
            (err, response) => (err ? reject(err) : resolve(response as any)),
          );
        },
      );

      if (res.statusCode >= 200 && res.statusCode < 300) {
        const fault = inspectEwsXml(res.body);
        if (fault) {
          return done(false, `Signed in, but Exchange reported an error (${fault.responseCode ?? 'SOAP fault'}).`);
        }
        // A 2xx is not proof of Exchange: a captive portal or login page
        // answers 200 too. Only a real GetFolder SOAP response counts.
        return isEwsGetFolderSuccess(res.body)
          ? done(true, 'Connected and signed in to Exchange.')
          : done(false, `${c.host} answered, but not with an Exchange Web Services response. Check the host and EWS path (${c.ewsPath}); a proxy or sign-in page may be in the way.`);
      }
      if (res.statusCode === 401) {
        // Header names arrive lowercased from node's http parser.
        const challenge = Object.entries(res.headers ?? {}).some(
          ([k, v]) => k.toLowerCase() === 'www-authenticate' && /ntlm|negotiate/i.test(String(v)),
        );
        return challenge
          ? done(false, `Exchange refused the NTLM handshake. The NetBIOS domain "${c.ntlmDomain}" is the most likely cause (it must be the short domain name, not the DNS domain); if it is correct, re-check the password.`)
          : done(false, BAD_CREDENTIALS_MESSAGE);
      }
      return done(false, `${c.host} answered with HTTP ${res.statusCode}. Check the host and EWS path (${c.ewsPath}).`);
    } catch (err) {
      const net = classifyNetworkError(err);
      if (net === 'tls') return done(false, tlsMessage(c.host));
      if (net === 'unreachable') return done(false, unreachableMessage(c.host));
      if (/www-authenticate/i.test(String((err as any)?.message))) {
        return done(false, `${c.host} did not offer NTLM authentication at ${c.ewsPath}. Check the host and EWS path.`);
      }
      return done(false, `The test sign-in failed for an unexpected reason (${(err as any)?.code ?? 'unknown error'}).`);
    } finally {
      if (timer) clearTimeout(timer);
      agent.destroy();
    }
  }

  available(): { ok: true } | { ok: false; reason: string } {
    // Checked at call time so a Zimbra-only build boots, and so an
    // administrator cannot create an Exchange institution nobody can log into.
    if (!process.env.MAIL_CRED_KEY || !this.ews) return { ok: false, reason: this.unavailableReason() };
    return { ok: true };
  }
}
