import { MailProvider } from '../../mail-provider.interface';
import { MailProviderCapabilities } from '../../provider-types';
import { MemoryMailProvider } from '../../memory/memory-mail.provider';
import { ConnectorDefinition, ConnectorField, FieldError, HealthResult } from '../connector.types';

/** In-process demo backend. Off unless MAIL_PROVIDER_MEMORY=true. */
export class MemoryConnector implements ConnectorDefinition {
  readonly key = 'memory';
  readonly label = 'Demo (in memory)';
  readonly description = 'Seeded in-process demo mailboxes. Never for production.';
  readonly fields: ConnectorField[] = [];

  constructor(private readonly memory: MemoryMailProvider) {}

  get capabilities(): MailProviderCapabilities {
    return this.memory.capabilities;
  }

  provider(): MailProvider {
    return this.memory;
  }

  normalize(config: Record<string, unknown>): Record<string, unknown> {
    return config;
  }

  validate(): FieldError[] {
    return [];
  }

  async testConnection(): Promise<HealthResult> {
    return { ok: true, latencyMs: 0, message: 'The in-memory demo backend is always reachable.' };
  }

  available(): { ok: true } | { ok: false; reason: string } {
    // Same external behaviour as the old resolver gate: off, memory is refused
    // exactly like an unregistered provider.
    return process.env.MAIL_PROVIDER_MEMORY === 'true'
      ? { ok: true }
      : { ok: false, reason: 'Mail provider "memory" is not supported on this server yet.' };
  }
}
