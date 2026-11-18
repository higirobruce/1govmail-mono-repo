import { ZimbraService } from '../../zimbra/zimbra.service';
import { EwsService } from '../../ews/ews.service';
import { MemoryMailProvider } from '../memory/memory-mail.provider';
import { MailProviderResolver } from '../mail-provider.resolver';
import { ConnectorRegistry } from './connector.registry';
import { ZimbraConnector } from './definitions/zimbra.connector';
import { EwsConnector } from './definitions/ews.connector';
import { MemoryConnector } from './definitions/memory.connector';

/**
 * Test-only wiring: the real connector definitions over whatever provider
 * instances (or stubs) a spec supplies. Production wiring is ProviderModule.
 */
export function testRegistry(
  zimbra: ZimbraService,
  memory?: MemoryMailProvider,
  ews?: EwsService,
): ConnectorRegistry {
  const defs = [new ZimbraConnector(zimbra)];
  if (memory) defs.push(new MemoryConnector(memory) as any);
  if (ews) defs.push(new EwsConnector(ews) as any);
  return new ConnectorRegistry(defs);
}

export function testResolver(
  zimbra: ZimbraService,
  memory?: MemoryMailProvider,
  ews?: EwsService,
): MailProviderResolver {
  return new MailProviderResolver(zimbra, memory, ews, testRegistry(zimbra, memory, ews));
}
