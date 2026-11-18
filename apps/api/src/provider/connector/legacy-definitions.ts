import { MailProvider } from '../mail-provider.interface';
import { ConnectorDefinition } from './connector.types';

/**
 * TRANSITIONAL. Minimal definitions that wrap the three existing provider
 * instances so the registry-backed resolver behaves exactly as the old switch
 * did. Task 4 replaces these with the real ZimbraConnector / EwsConnector /
 * MemoryConnector classes in `./definitions/` and deletes this file.
 */
export function legacyDefinitions(
  zimbra: MailProvider,
  memory?: MailProvider,
  ews?: MailProvider,
): ConnectorDefinition[] {
  const wrap = (
    key: string,
    p: MailProvider,
    available: ConnectorDefinition['available'] = () => ({ ok: true }),
  ): ConnectorDefinition => ({
    key,
    label: key,
    description: key,
    capabilities: p.capabilities,
    fields: [],
    provider: () => p,
    normalize: (c) => c,
    validate: () => [],
    testConnection: async () => ({ ok: false, latencyMs: 0, message: 'not supported' }),
    available,
  });
  const defs = [wrap('zimbra', zimbra)];
  if (memory) {
    defs.push(
      // Gated on MAIL_PROVIDER_MEMORY: off, memory is refused exactly like an
      // unregistered provider, so a build without the flag never exposes it.
      wrap('memory', memory, () =>
        process.env.MAIL_PROVIDER_MEMORY === 'true'
          ? { ok: true }
          : { ok: false, reason: 'Mail provider "memory" is not supported on this server yet.' },
      ),
    );
  }
  if (ews) defs.push(wrap('ews', ews));
  return defs;
}
