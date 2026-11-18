import { Module } from '@nestjs/common';
import { ZimbraModule } from '../zimbra/zimbra.module';
import { EwsModule } from '../ews/ews.module';
import { MailProviderResolver } from './mail-provider.resolver';
import { MemoryStore } from './memory/memory-store';
import { MemoryMailProvider } from './memory/memory-mail.provider';
import { ZimbraService } from '../zimbra/zimbra.service';
import { EwsService } from '../ews/ews.service';
import { ConnectorCacheRefresher } from './connector/connector.cache';
import { ConnectorRegistry } from './connector/connector.registry';
import { CONNECTOR_DEFINITIONS } from './connector/connector.types';
import { ZimbraConnector } from './connector/definitions/zimbra.connector';
import { EwsConnector } from './connector/definitions/ews.connector';
import { MemoryConnector } from './connector/definitions/memory.connector';

/**
 * The provider layer's Nest surface. Feature modules import THIS (not
 * ZimbraModule) and inject `MailProviderResolver`; the concrete
 * implementations stay behind it. A new backend adds its module to `imports`
 * here and one connector definition to `CONNECTOR_DEFINITIONS` below —
 * nothing else moves.
 *
 * The memory subtree (`MemoryStore` → `MemoryMailProvider`) depends on nothing
 * in the feature modules, so it adds no edge to the module graph — it is a
 * pair of plain providers built here. `MemoryStore` is a single shared
 * instance (all seeded demo mailboxes live in its Map for the process
 * lifetime); `MemoryMailProvider` wraps it and is injected into the resolver.
 * It is always provided, but the resolver only hands it out when
 * `MAIL_PROVIDER_MEMORY==='true'`.
 */
@Module({
  imports: [ZimbraModule, EwsModule],
  providers: [
    { provide: MemoryStore, useFactory: () => new MemoryStore() },
    {
      provide: MemoryMailProvider,
      useFactory: (store: MemoryStore) => new MemoryMailProvider(store),
      inject: [MemoryStore],
    },
    // THE place a connector is registered: one definition class per backend
    // (built by factory, like the providers, so optional collaborators such as
    // a null EwsService stay explicit). Adding Gmail later is one more entry.
    {
      provide: CONNECTOR_DEFINITIONS,
      useFactory: (z: ZimbraService, m: MemoryMailProvider, e: EwsService | null) => [
        new ZimbraConnector(z),
        new EwsConnector(e),
        new MemoryConnector(m),
      ],
      inject: [ZimbraService, MemoryMailProvider, EwsService],
    },
    ConnectorRegistry,
    ConnectorCacheRefresher,
    MailProviderResolver,
  ],
  exports: [MailProviderResolver, ConnectorRegistry],
})
export class ProviderModule {}
