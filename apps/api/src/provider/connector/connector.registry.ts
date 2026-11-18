import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { MailProviderCapabilities } from '../provider-types';
import { CONNECTOR_DEFINITIONS, ConnectorDefinition } from './connector.types';

@Injectable()
export class ConnectorRegistry {
  private readonly byKey = new Map<string, ConnectorDefinition>();

  constructor(@Inject(CONNECTOR_DEFINITIONS) definitions: ConnectorDefinition[]) {
    for (const d of definitions) this.byKey.set(d.key, d);
  }

  /** Every registered definition, available or not. */
  all(): ConnectorDefinition[] {
    return [...this.byKey.values()];
  }

  get(key: string): ConnectorDefinition | undefined {
    return this.byKey.get(key);
  }

  /**
   * The definition for `key`, or a 400. An unknown key keeps the exact message
   * the resolver has always thrown (AuthService re-wraps it so the internal key
   * never reaches a login error); an unavailable one states its own reason.
   */
  require(key: string): ConnectorDefinition {
    const def = this.byKey.get(key);
    if (!def) {
      throw new BadRequestException(`Mail provider "${key}" is not supported on this server yet.`);
    }
    const availability = def.available();
    if (!availability.ok) throw new BadRequestException(availability.reason);
    return def;
  }

  /**
   * One-directional merge: an administrator can disable what a connector
   * claims, never enable what it cannot do.
   */
  effectiveCapabilities(
    key: string,
    overrides: Partial<MailProviderCapabilities>,
  ): MailProviderCapabilities {
    const declared = this.require(key).capabilities;
    const out = { ...declared };
    for (const k of Object.keys(declared) as Array<keyof MailProviderCapabilities>) {
      out[k] = declared[k] && (overrides[k] ?? true);
    }
    return out;
  }
}
