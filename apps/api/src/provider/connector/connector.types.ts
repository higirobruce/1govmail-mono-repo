import { MailProvider } from '../mail-provider.interface';
import { MailProviderCapabilities } from '../provider-types';

export type FieldType = 'text' | 'host' | 'password' | 'boolean' | 'number' | 'select';

export interface ConnectorField {
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  secret?: boolean;
  help?: string;
  placeholder?: string;
  options?: Array<{ value: string; label: string }>;
  default?: string | number | boolean;
}

export interface HealthResult {
  ok: boolean;
  latencyMs: number;
  message: string;
}

export interface FieldError {
  field: string;
  message: string;
}

/** A connector's stored configuration, resolved for use at request time. */
export interface ResolvedConnector {
  key: string;
  config: Record<string, unknown>;
  policy: { timeoutMs: number; retries: number; tlsRejectUnauthorized: boolean };
  capabilities: MailProviderCapabilities;
  /**
   * Only the policy values an administrator actually stored (in `policy` or
   * `config`). Transports apply THESE, not `policy`: an institution nobody has
   * configured keeps each transport's historical behaviour (e.g. Zimbra's 15 s
   * client timeout), so shipping this feature changes nothing until an
   * administrator saves a value.
   */
  explicit?: { timeoutMs?: number; tlsRejectUnauthorized?: boolean };
}

/**
 * Everything the server knows about one kind of mail backend. The registry is
 * the only place a connector is declared; adding one is one class plus one
 * provider entry in ProviderModule.
 */
export interface ConnectorDefinition {
  key: string;
  label: string;
  description: string;
  /** What this connector can do. Administrators may only narrow this. */
  capabilities: MailProviderCapabilities;
  fields: ConnectorField[];
  provider(): MailProvider;
  normalize(config: Record<string, unknown>): Record<string, unknown>;
  validate(config: Record<string, unknown>): FieldError[];
  testConnection(
    config: Record<string, unknown>,
    secrets: Record<string, string>,
    probe: { email: string; password: string },
  ): Promise<HealthResult>;
  /** Whether this build/environment can serve the connector right now. */
  available(): { ok: true } | { ok: false; reason: string };
}

/** DI token: an array of ConnectorDefinition. */
export const CONNECTOR_DEFINITIONS = Symbol('CONNECTOR_DEFINITIONS');
