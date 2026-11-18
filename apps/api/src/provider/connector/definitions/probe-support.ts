import { FieldError } from '../connector.types';

/**
 * Shared pieces of the connector definitions: host normalization, the common
 * policy fields and the error classification every connection test uses.
 *
 * SECURITY: nothing here ever receives or returns a probe password. Error
 * classification reads only `err.code` and an HTTP status — never `err.message`
 * or `err.config`, both of which can carry the request body.
 */

export const DEFAULT_TIMEOUT_MS = 30000;
const MAX_TIMEOUT_MS = 120000;

export interface ParsedHost {
  /** `host[:port]`, lowercased. */
  host: string;
  /** `http://` only when the administrator asked for plain HTTP explicitly. */
  scheme: 'http://' | '';
  /** Any path after the host, without a trailing slash. '' when none. */
  path: string;
}

/**
 * Strip whitespace, scheme, path and case. An explicit `http://` is kept:
 * ZimbraService.buildClient and ewsEndpoint both honour it, so dropping it
 * would silently turn a working plain-HTTP lab host into an https one.
 */
export function parseHost(raw: unknown): ParsedHost {
  const text = typeof raw === 'string' ? raw.trim() : '';
  const m = /^(https?:\/\/)?([^/\s]*)(\/.*)?$/i.exec(text);
  if (!m) return { host: text.toLowerCase(), scheme: '', path: '' };
  const scheme = m[1]?.toLowerCase() === 'http://' ? 'http://' : '';
  const path = (m[3] ?? '').replace(/\/+$/, '');
  return { host: m[2].toLowerCase(), scheme, path };
}

export function hostWithScheme(p: ParsedHost): string {
  return `${p.scheme}${p.host}`;
}

/** The base URL a probe talks to: bare host means https, as at runtime. */
export function baseUrl(host: string): string {
  return /^https?:\/\//i.test(host) ? host.replace(/\/+$/, '') : `https://${host}`;
}

export function toBool(v: unknown, fallback: boolean): boolean {
  if (typeof v === 'boolean') return v;
  if (v === 'true') return true;
  if (v === 'false') return false;
  return fallback;
}

export function toTimeout(v: unknown, fallback: number = DEFAULT_TIMEOUT_MS): number {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : fallback;
}

export function validateHost(config: Record<string, unknown>): FieldError[] {
  const p = parseHost(config.host);
  if (!p.host) return [{ field: 'host', message: 'Host is required, e.g. mail.example.gov.rw' }];
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/.test(p.host)) {
    return [{ field: 'host', message: 'Host must be a hostname, optionally with a port' }];
  }
  return [];
}

export function validateTimeout(config: Record<string, unknown>): FieldError[] {
  if (config.timeoutMs === undefined || config.timeoutMs === null || config.timeoutMs === '') return [];
  const n = toTimeout(config.timeoutMs);
  if (n < 1000 || n > MAX_TIMEOUT_MS) {
    return [{ field: 'timeoutMs', message: `Timeout must be between 1000 and ${MAX_TIMEOUT_MS} milliseconds` }];
  }
  return [];
}

const TLS_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'HOSTNAME_MISMATCH',
]);

const NETWORK_CODES = new Set([
  'ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNABORTED', 'ECONNRESET',
  'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN', 'ESOCKETTIMEDOUT',
]);

export type NetworkFailure = 'tls' | 'unreachable';

/** Classify a transport-level failure from `err.code` alone, or null. */
export function classifyNetworkError(err: unknown): NetworkFailure | null {
  const code = (err as { code?: unknown })?.code;
  if (typeof code !== 'string') return null;
  if (code.startsWith('CERT_') || TLS_CODES.has(code)) return 'tls';
  if (NETWORK_CODES.has(code)) return 'unreachable';
  return null;
}

export function unreachableMessage(host: string): string {
  return `The server ${host} could not be reached. Check the host name, the port and that this server can route to it.`;
}

export function tlsMessage(host: string): string {
  return `The TLS certificate presented by ${host} was not accepted (expired, self-signed, untrusted issuer or wrong host name). Install the issuing CA on this server, or turn off certificate verification for a lab host.`;
}

export const BAD_CREDENTIALS_MESSAGE =
  'The server rejected the test email address or password. The host is reachable and the TLS handshake succeeded.';

/** Reject after `ms`, so a hung server cannot hold the admin request open. */
export function timeoutError(): Error {
  return Object.assign(new Error('probe timed out'), { code: 'ETIMEDOUT' });
}
