import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { MailProviderCapabilities } from '../provider-types';
import { ConnectorRegistry } from './connector.registry';
import { ResolvedConnector } from './connector.types';

/** How often the cache re-reads the institutions table. This is also the bound
 *  on how long the OTHER process serves a stale value after an admin save: there
 *  is no cross-process bus, so convergence is by the clock. */
export const CONNECTOR_CACHE_TTL_MS = 30_000;

const ALL_CAPABILITIES_ON: MailProviderCapabilities = {
  signatures: true, identities: true, serverPrefs: true, changePassword: true, twoFactor: true,
  structuredSearch: true, galSearch: true, freeBusy: true, attachmentUpload: true, inviteReply: true,
};

const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

interface InstitutionRow {
  id: string;
  provider: string;
  config: unknown;
  capabilityOverrides: unknown;
}

interface Source {
  prisma: Pick<PrismaService, 'institution'>;
  registry: ConnectorRegistry;
}

/**
 * Per-institution connector configuration, readable SYNCHRONOUSLY.
 *
 * `buildMailSession` is sync and runs on every request, so it cannot await a
 * database read, and `forUser()` cannot take an institution argument without
 * touching every feature service. The answer is this module-level map: filled
 * asynchronously (boot + every 30 s), read synchronously.
 *
 * INVARIANT: a miss is never an error. A deleted institution, a null
 * institutionId, an empty config, a database outage, an unknown provider — all
 * resolve to the connector's declared defaults via `defaultsFor`. A login must
 * not depend on the admin screen ever having been used.
 */
export class ConnectorCacheStore {
  private readonly logger = new Logger('ConnectorCache');
  private map = new Map<string, ResolvedConnector>();
  /** Bumped by invalidate(); lets an in-flight refresh notice its read is stale. */
  private epochs = new Map<string, number>();
  private source?: Source;

  /** Called once at boot by ConnectorCacheRefresher. Until then defaults serve. */
  bind(source: Source): void {
    this.source = source;
  }

  get(institutionId: string | null | undefined): ResolvedConnector | undefined {
    return institutionId ? this.map.get(institutionId) : undefined;
  }

  set(institutionId: string, connector: ResolvedConnector): void {
    this.map.set(institutionId, connector);
  }

  /** Test seam. */
  clear(): void {
    this.map = new Map();
    this.epochs = new Map();
    this.source = undefined;
  }

  /**
   * Mark one institution's entry stale and reload it in the background. The OLD
   * entry keeps serving until the reload replaces it: for capabilities the
   * alternative (declared defaults, everything on) would re-enable something an
   * administrator just switched off, so a briefly stale override beats none.
   * The epoch bump stops any refresh already in flight from writing back a
   * pre-save read. A failed reload is retried once, then logged at error level;
   * the next scheduled refresh tries again.
   */
  invalidate(institutionId: string): void {
    this.epochs.set(institutionId, (this.epochs.get(institutionId) ?? 0) + 1);
    if (!this.source) return;
    void this.reload(institutionId)
      .catch(() => this.reload(institutionId))
      .catch((err) =>
        this.logger.error(
          `Reload of "${institutionId}" failed twice; serving the previous value until the next refresh: ${err?.message}`,
        ),
      );
  }

  async reload(institutionId: string): Promise<void> {
    if (!this.source) return;
    const epoch = this.epochs.get(institutionId) ?? 0;
    const row = await this.source.prisma.institution.findUnique({ where: { id: institutionId } });
    if ((this.epochs.get(institutionId) ?? 0) !== epoch) return; // invalidated again mid-read
    const resolved = row && row.enabled ? this.resolveRow(row) : undefined;
    if (resolved) this.map.set(institutionId, resolved);
    else this.map.delete(institutionId); // gone or disabled: nothing to enforce
  }

  /** Replace the map wholesale from the database. A failed read keeps what we have. */
  async refresh(): Promise<void> {
    if (!this.source) return;
    const started = new Map(this.epochs);
    const rows = await this.source.prisma.institution.findMany({ where: { enabled: true } });
    const next = new Map<string, ResolvedConnector>();
    for (const row of rows) {
      // An entry invalidated while we were reading holds a pre-save value; leave
      // it out and let that institution's own reload fill it.
      if ((this.epochs.get(row.id) ?? 0) !== (started.get(row.id) ?? 0)) {
        const current = this.map.get(row.id);
        if (current) next.set(row.id, current);
        continue;
      }
      const resolved = this.resolveRow(row);
      if (resolved) next.set(row.id, resolved);
    }
    this.map = next;
  }

  /** The connector's declared defaults for a provider key. Never throws. */
  defaultsFor(providerKey: string): ResolvedConnector {
    let config: Record<string, unknown> = {};
    let capabilities = { ...ALL_CAPABILITIES_ON };
    try {
      const def = this.source?.registry.get(providerKey);
      if (def) {
        config = this.fieldDefaults(def.fields);
        capabilities = { ...def.capabilities };
      }
    } catch {
      // An unavailable connector has no provider to ask; the provider itself governs.
    }
    return { key: providerKey, config, capabilities };
  }

  private fieldDefaults(fields: Array<{ key: string; default?: unknown }>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const f of fields) if (f.default !== undefined) out[f.key] = f.default;
    return out;
  }

  /** undefined when the row cannot be resolved (unknown or unavailable provider). */
  private resolveRow(row: InstitutionRow): ResolvedConnector | undefined {
    if (!this.source) return undefined;
    try {
      const def = this.source.registry.get(row.provider);
      if (!def) return undefined;
      const config = { ...this.fieldDefaults(def.fields), ...asRecord(row.config) };
      // Only a real boolean is an override; effectiveCapabilities can then only
      // narrow. The result is coerced to strict booleans so a stray stored
      // value (0, "", null) can never leave a capability falsy-but-not-false.
      const overrides: Partial<MailProviderCapabilities> = {};
      for (const [k, v] of Object.entries(asRecord(row.capabilityOverrides))) {
        if (typeof v === 'boolean') (overrides as Record<string, boolean>)[k] = v;
      }
      const effective = this.source.registry.effectiveCapabilities(row.provider, overrides);
      const capabilities = Object.fromEntries(
        Object.entries(effective).map(([k, v]) => [k, v === true]),
      ) as unknown as MailProviderCapabilities;
      // Connection policy travels in `config`, through the connector's
      // declared fields. `Institution.policy` is reserved and is NOT read.
      const storedConfig = asRecord(row.config);
      const explicit: NonNullable<ResolvedConnector['explicit']> = {};
      const t = storedConfig.timeoutMs;
      if (typeof t === 'number' && Number.isFinite(t) && t > 0) explicit.timeoutMs = t;
      const tls = storedConfig.tlsRejectUnauthorized;
      if (typeof tls === 'boolean') explicit.tlsRejectUnauthorized = tls;
      return { key: row.provider, config, capabilities, explicit };
    } catch {
      return undefined;
    }
  }
}

export const connectorCache = new ConnectorCacheStore();

/** Wires the module-level cache to Prisma and the registry, and keeps it fresh. */
@Injectable()
export class ConnectorCacheRefresher implements OnModuleInit {
  private readonly logger = new Logger(ConnectorCacheRefresher.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ConnectorRegistry,
  ) {}

  async onModuleInit(): Promise<void> {
    connectorCache.bind({ prisma: this.prisma, registry: this.registry });
    // A failed first read leaves NO overrides enforced until the next tick, so
    // it is an error, not a warning.
    await this.run(
      (m) => this.logger.error(`${m} — capability overrides are NOT enforced until a refresh succeeds`),
    );
  }

  @Interval(CONNECTOR_CACHE_TTL_MS)
  async refresh(): Promise<void> {
    await this.run((m) => this.logger.warn(m));
  }

  private async run(log: (message: string) => void): Promise<void> {
    try {
      await connectorCache.refresh();
    } catch (err: any) {
      log(`Connector cache refresh failed; keeping the last values: ${err?.message}`);
    }
  }
}
