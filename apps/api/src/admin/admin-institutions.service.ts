import {
  BadRequestException, ConflictException, Inject, Injectable, NotFoundException, Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../common/audit/audit.service';
import { SecretCrypto } from '../common/crypto/secret-crypto';
import { PrismaService } from '../prisma/prisma.service';
import { connectorCache } from '../provider/connector/connector.cache';
import { ConnectorRegistry } from '../provider/connector/connector.registry';
import {
  ConnectorDefinition, FieldError, HealthResult,
} from '../provider/connector/connector.types';
import { MailProviderCapabilities } from '../provider/provider-types';
import { CreateInstitutionDto } from './dto/create-institution.dto';
import { UpdateInstitutionDto } from './dto/update-institution.dto';

/** DI token for the (optional) at-rest encryptor; null when MAIL_CRED_KEY is unset. */
export const ADMIN_SECRET_CRYPTO = Symbol('ADMIN_SECRET_CRYPTO');

export interface AdminPrincipal {
  id: string;
  email: string;
  ip?: string | null;
}

export interface Probe {
  email: string;
  password: string;
}

const CAPABILITY_KEYS: Array<keyof MailProviderCapabilities> = [
  'signatures', 'identities', 'serverPrefs', 'changePassword', 'twoFactor',
  'structuredSearch', 'galSearch', 'freeBusy', 'attachmentUpload', 'inviteReply',
];

const DOMAIN_PATTERN = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;
const AUDIT_LIMIT = 200;
const HEALTH_LIMIT = 20;
const TEST_FIRST = 'Test the connection before saving. A configuration that has not signed in cannot be trusted to work.';

const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, val) =>
    val && typeof val === 'object' && !Array.isArray(val)
      ? Object.fromEntries(Object.entries(val as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : val);

@Injectable()
export class AdminInstitutionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ConnectorRegistry,
    private readonly audit: AuditService,
    @Optional() @Inject(ADMIN_SECRET_CRYPTO) private readonly crypto: SecretCrypto | null = null,
  ) {}

  // ─── Connectors ────────────────────────────────────────────────────────────

  /** Every definition, available or not: the UI greys out an unavailable one and shows why. */
  connectors() {
    return this.registry.all().map((d) => ({
      key: d.key,
      label: d.label,
      description: d.description,
      fields: d.fields,
      capabilities: this.declaredCapabilities(d),
      available: d.available(),
    }));
  }

  // ─── Reads ─────────────────────────────────────────────────────────────────

  async list() {
    const rows = await this.prisma.institution.findMany({ orderBy: [{ position: 'asc' }, { label: 'asc' }] });
    // One grouped query for every institution's live sessions: no N+1.
    const counts = await this.prisma.$queryRaw<Array<{ institutionId: string; n: number }>>(Prisma.sql`
      SELECT u."institutionId" AS "institutionId", COUNT(*)::int AS n
      FROM sessions s JOIN users u ON u.id = s."userId"
      WHERE s."expiresAt" > NOW() AND u."institutionId" IS NOT NULL
      GROUP BY u."institutionId"`);
    const byId = new Map(counts.map((c) => [c.institutionId, Number(c.n)]));
    return rows.map((r) => this.toSummary(r, byId.get(r.id) ?? 0));
  }

  async findOne(id: string) {
    return this.detail(await this.load(id));
  }

  /** Current (unexpired) sessions of one institution's users: what disabling would revoke. */
  private activeSessions(id: string): Promise<number> {
    return this.prisma.session.count({
      where: { expiresAt: { gt: new Date() }, user: { institutionId: id } },
    });
  }

  private async detail(row: any) {
    return this.toDetail(row, await this.activeSessions(row.id));
  }

  async healthHistory(id: string) {
    await this.load(id);
    return this.prisma.connectorHealth.findMany({
      where: { institutionId: id },
      orderBy: { checkedAt: 'desc' },
      take: HEALTH_LIMIT,
    });
  }

  /** Only rows an administrator authored. End-user login/password records stay out of this view. */
  async auditLog() {
    return this.prisma.auditLog.findMany({
      where: { adminUserId: { not: null } },
      orderBy: { createdAt: 'desc' },
      take: AUDIT_LIMIT,
      select: {
        id: true, action: true, adminUserId: true, email: true, resource: true, resourceId: true,
        success: true, metadata: true, createdAt: true,
      },
    });
  }

  // ─── Writes ────────────────────────────────────────────────────────────────

  async create(admin: AdminPrincipal, dto: CreateInstitutionDto) {
    if (await this.prisma.institution.findUnique({ where: { id: dto.id } })) {
      throw new ConflictException(`An institution with the id "${dto.id}" already exists.`);
    }
    const def = this.registry.require(dto.provider);
    const config = this.prepareConfig(def, dto.config ?? {});
    const emailDomain = await this.checkedDomain(dto.emailDomain, null);
    const secretValues = this.secretsForCreate(def, dto.secrets);
    const overrides = this.checkedOverrides(def, dto.capabilityOverrides ?? {});
    if (dto.testPassed !== true) throw new BadRequestException(TEST_FIRST);

    const position = dto.position ?? (await this.nextPosition());
    try {
      const row = await this.prisma.institution.create({
        data: {
          id: dto.id,
          label: dto.label.trim(),
          provider: def.key,
          emailDomain,
          position,
          ...this.legacyColumns(def, config),
          config: config as Prisma.InputJsonValue,
          secrets: this.seal(secretValues),
          capabilityOverrides: overrides as Prisma.InputJsonValue,
          createdByAdminId: admin.id,
          updatedByAdminId: admin.id,
        },
      });
      connectorCache.invalidate(dto.id);
      await this.record('INSTITUTION_CREATED', admin, dto.id, {
        provider: def.key,
        label: row.label,
        emailDomain,
        config: this.publicConfig(def, config),
        secretsChanged: Object.keys(secretValues).length > 0,
        // The server cannot verify the client's `testPassed`; record that the
        // save leaned on it so a later audit can tell it from a verified one.
        testBacking: 'client_reported_pass',
      });
      return await this.detail(row);
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException('An institution with that id or email domain already exists.');
      }
      throw err;
    }
  }

  async update(admin: AdminPrincipal, id: string, dto: UpdateInstitutionDto) {
    if ('id' in dto || 'provider' in dto) {
      throw new BadRequestException('An institution\'s id and provider cannot be changed after it is created.');
    }
    const row = await this.load(id);
    const def = this.registry.get(row.provider);
    if (!def) throw new BadRequestException(`Mail provider "${row.provider}" is not supported on this server.`);

    const before = this.snapshot(def, row);
    const data: Prisma.InstitutionUpdateInput = { updatedByAdminId: admin.id };
    let configChanged = false;

    if (dto.label !== undefined) data.label = dto.label.trim();
    if (dto.position !== undefined) data.position = dto.position;

    if (dto.emailDomain !== undefined) {
      data.emailDomain = await this.checkedDomain(dto.emailDomain, id);
    }

    if (dto.capabilityOverrides !== undefined) {
      data.capabilityOverrides = this.checkedOverrides(def, dto.capabilityOverrides) as Prisma.InputJsonValue;
    }

    if (dto.config !== undefined) {
      const merged = this.prepareConfig(def, { ...((row.config as Record<string, unknown>) ?? {}), ...dto.config });
      if (stable(merged) !== stable(row.config ?? {})) {
        // Only a real connection change needs a connector that is available now;
        // echoing the stored config alongside a rename must not be refused.
        this.registry.require(def.key);
        configChanged = true;
        data.config = merged as Prisma.InputJsonValue;
        Object.assign(data, this.legacyColumns(def, merged));
      }
    }

    let secretsChanged = false;
    if (dto.secrets !== undefined) {
      const stored = this.open(row.secrets);
      const next = this.mergeSecrets(def, stored, dto.secrets);
      if (stable(next) !== stable(stored)) {
        secretsChanged = true;
        data.secrets = this.seal(next);
      }
    }

    // An enabled institution whose connection settings changed must have been
    // tested (or the administrator must say so explicitly).
    const gateApplies = (configChanged || secretsChanged) && row.enabled;
    if (gateApplies && !dto.saveWithoutTesting && dto.testPassed !== true) {
      throw new BadRequestException(TEST_FIRST);
    }
    // What backed this save: no gate to pass; an explicit administrator
    // override; or a pass the client reported (the server cannot verify it).
    const testBacking = !gateApplies ? 'not_required' : dto.saveWithoutTesting ? 'overridden' : 'client_reported_pass';

    let saved;
    try {
      saved = await this.prisma.institution.update({ where: { id }, data });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException('That email domain is already used by another institution.');
      }
      throw err;
    }
    connectorCache.invalidate(id);
    const changes = this.diff(before, this.snapshot(def, saved));
    await this.record('INSTITUTION_UPDATED', admin, id, { changes, secretsChanged, testBacking });
    return this.detail(saved);
  }

  /**
   * Disabling revokes: the institution's sessions are deleted and its users'
   * tokens nulled in the SAME transaction as the flag flip. Editing never does.
   */
  async setEnabled(admin: AdminPrincipal, id: string, enabled: boolean) {
    await this.load(id);
    let revokedSessions = 0;
    if (enabled) {
      await this.prisma.institution.update({ where: { id }, data: { enabled: true, updatedByAdminId: admin.id } });
    } else {
      // Count the live sessions first (same population activeSessions reports),
      // then delete every row: expired ones are cleanup, not revocations.
      const [live] = await this.prisma.$transaction([
        this.prisma.session.count({ where: { expiresAt: { gt: new Date() }, user: { institutionId: id } } }),
        this.prisma.session.deleteMany({ where: { user: { institutionId: id } } }),
        this.prisma.user.updateMany({ where: { institutionId: id }, data: { authToken: null, csrfToken: null } }),
        this.prisma.institution.update({ where: { id }, data: { enabled: false, updatedByAdminId: admin.id } }),
      ]);
      revokedSessions = live;
    }
    connectorCache.invalidate(id);
    await this.record(enabled ? 'INSTITUTION_ENABLED' : 'INSTITUTION_DISABLED', admin, id,
      enabled ? undefined : { revokedSessions });
    return { enabled, revokedSessions };
  }

  // ─── Live tests ────────────────────────────────────────────────────────────

  /** Pre-save test of an unsaved configuration. Persists nothing. */
  async test(
    admin: AdminPrincipal,
    input: { provider: string; config: Record<string, unknown>; secrets?: Record<string, string> },
    probe: Probe,
  ): Promise<HealthResult> {
    const def = this.registry.require(input.provider);
    const config = this.prepareConfig(def, input.config ?? {});
    const secrets = this.secretsForCreate(def, input.secrets);
    const result = await this.probe(def, config, secrets, probe);
    await this.record('INSTITUTION_TESTED', admin, null, {
      provider: def.key, ok: result.ok, latencyMs: result.latencyMs, message: result.message,
    }, result.ok);
    return result;
  }

  /** Re-test a saved institution with the stored config and decrypted secrets; records the outcome. */
  async checkHealth(admin: AdminPrincipal, id: string, probe: Probe): Promise<HealthResult> {
    const row = await this.load(id);
    const def = this.registry.require(row.provider);
    const result = await this.probe(def, (row.config as Record<string, unknown>) ?? {}, this.open(row.secrets), probe);
    await this.prisma.$transaction([
      this.prisma.connectorHealth.create({
        data: {
          institutionId: id, ok: result.ok, latencyMs: result.latencyMs,
          message: result.message, checkedByAdminId: admin.id,
        },
      }),
      this.prisma.institution.update({ where: { id }, data: { lastHealthOk: result.ok, lastHealthAt: new Date() } }),
    ]);
    await this.record('INSTITUTION_TESTED', admin, id, {
      provider: def.key, ok: result.ok, latencyMs: result.latencyMs, message: result.message,
    }, result.ok);
    return result;
  }

  /**
   * One authenticate call. The probe password lives only in this stack frame:
   * it is scrubbed out of whatever the connector says before the message can
   * reach a response, a health row or an audit row, and a connector that
   * throws is reduced to a fixed sentence (never its error text).
   */
  private async probe(
    def: ConnectorDefinition,
    config: Record<string, unknown>,
    secrets: Record<string, string>,
    probe: Probe,
  ): Promise<HealthResult> {
    const started = Date.now();
    try {
      const r = await def.testConnection(config, secrets, { email: probe.email, password: probe.password });
      return { ok: !!r.ok, latencyMs: r.latencyMs, message: this.scrub(r.message, [probe.password, ...Object.values(secrets)]) };
    } catch {
      return { ok: false, latencyMs: Date.now() - started, message: 'The connection test failed unexpectedly.' };
    }
  }

  private scrub(message: string, values: string[]): string {
    let out = String(message ?? '');
    for (const v of values) if (v) out = out.split(v).join('[redacted]');
    return out;
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  private async load(id: string) {
    const row = await this.prisma.institution.findUnique({ where: { id } });
    if (!row) throw new NotFoundException(`Institution "${id}" was not found.`);
    return row;
  }

  private async nextPosition(): Promise<number> {
    const rows = await this.prisma.institution.findMany({ select: { position: true } });
    return rows.reduce((m, r) => Math.max(m, r.position), -1) + 1;
  }

  private fieldErrors(errors: FieldError[]): never {
    throw new BadRequestException({
      statusCode: 400,
      error: 'Bad Request',
      message: 'Some fields need attention.',
      errors,
    });
  }

  private secretKeys(def: ConnectorDefinition): string[] {
    return def.fields.filter((f) => f.secret).map((f) => f.key);
  }

  /** normalize() then validate(); secret values can never ride in config. */
  private prepareConfig(def: ConnectorDefinition, input: Record<string, unknown>): Record<string, unknown> {
    const secretKeys = this.secretKeys(def);
    const leaked = Object.keys(input).filter((k) => secretKeys.includes(k));
    if (leaked.length) {
      this.fieldErrors(leaked.map((field) => ({ field, message: 'This is a secret; send it in secrets, not config.' })));
    }
    const config = def.normalize(input);
    const errors = def.validate(config);
    if (errors.length) this.fieldErrors(errors);
    return config;
  }

  private publicConfig(def: ConnectorDefinition, config: Record<string, unknown>): Record<string, unknown> {
    const secretKeys = this.secretKeys(def);
    return Object.fromEntries(Object.entries(config).filter(([k]) => !secretKeys.includes(k)));
  }

  private async checkedDomain(raw: string | null | undefined, selfId: string | null): Promise<string | null> {
    const domain = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!domain) return null;
    if (!DOMAIN_PATTERN.test(domain)) {
      this.fieldErrors([{ field: 'emailDomain', message: 'Enter a domain such as risa.gov.rw.' }]);
    }
    const clash = await this.prisma.institution.findFirst({
      where: { emailDomain: domain, ...(selfId ? { NOT: { id: selfId } } : {}) },
    });
    if (clash) {
      throw new ConflictException(`The email domain "${domain}" is already used by ${clash.label}.`);
    }
    return domain;
  }

  private checkedOverrides(def: ConnectorDefinition, input: Record<string, boolean>): Record<string, boolean> {
    const known = new Set<string>(CAPABILITY_KEYS);
    const bad = Object.entries(input).filter(([k, v]) => !known.has(k) || typeof v !== 'boolean');
    if (bad.length) {
      this.fieldErrors(bad.map(([field]) => ({ field, message: 'Not a capability this connector can switch.' })));
    }
    return input;
  }

  private declaredCapabilities(def: ConnectorDefinition): MailProviderCapabilities {
    try {
      return def.capabilities;
    } catch {
      // An unavailable connector (Exchange without MAIL_CRED_KEY) has no provider to ask.
      return Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, false])) as unknown as MailProviderCapabilities;
    }
  }

  /** Legacy columns the login path still reads, kept in lockstep with config. */
  private legacyColumns(def: ConnectorDefinition, config: Record<string, unknown>) {
    // The connector declares its own mapping; absent that, the conventional
    // `host` field fills the host column and there is no NTLM domain.
    return def.legacyColumns?.(config) ?? { host: String(config.host ?? ''), ewsDomain: null };
  }

  // Secrets: one JSON object, encrypted as a unit.

  private requireCrypto(): SecretCrypto {
    if (!this.crypto) {
      throw new BadRequestException('Secrets cannot be stored on this server: MAIL_CRED_KEY is not set.');
    }
    return this.crypto;
  }

  private seal(secrets: Record<string, string>): string | null {
    return Object.keys(secrets).length ? this.requireCrypto().encrypt(JSON.stringify(secrets)) : null;
  }

  private open(blob: string | null): Record<string, string> {
    return blob ? JSON.parse(this.requireCrypto().decrypt(blob)) : {};
  }

  private secretsForCreate(def: ConnectorDefinition, input: Record<string, string> | undefined) {
    return this.mergeSecrets(def, {}, input ?? {});
  }

  /** Omitted/blank keeps, string sets, explicit null clears. Undeclared keys are a field error. */
  private mergeSecrets(
    def: ConnectorDefinition,
    stored: Record<string, string>,
    input: Record<string, string | null>,
  ): Record<string, string> {
    const allowed = this.secretKeys(def);
    const unknown = Object.keys(input).filter((k) => !allowed.includes(k));
    if (unknown.length) {
      this.fieldErrors(unknown.map((field) => ({ field, message: 'This connector has no such secret field.' })));
    }
    const next = { ...stored };
    for (const [k, v] of Object.entries(input)) {
      if (v === null) delete next[k];
      else if (typeof v === 'string' && v !== '') next[k] = v;
    }
    return next;
  }

  // Audit diff: built from the field schema, so a secret-flagged key can never appear.

  private snapshot(def: ConnectorDefinition, row: any): Record<string, unknown> {
    const out: Record<string, unknown> = {
      label: row.label,
      emailDomain: row.emailDomain,
      position: row.position,
      capabilityOverrides: row.capabilityOverrides ?? {},
    };
    for (const [k, v] of Object.entries(this.publicConfig(def, (row.config as Record<string, unknown>) ?? {}))) {
      out[`config.${k}`] = v;
    }
    return out;
  }

  private diff(before: Record<string, unknown>, after: Record<string, unknown>) {
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (stable(before[k]) !== stable(after[k])) changes[k] = { from: before[k] ?? null, to: after[k] ?? null };
    }
    return changes;
  }

  private record(
    action: Parameters<AuditService['record']>[0],
    admin: AdminPrincipal,
    resourceId: string | null,
    metadata?: Record<string, unknown>,
    success = true,
  ) {
    return this.audit.record(action, {
      adminUserId: admin.id,
      email: admin.email,
      ip: admin.ip ?? null,
      resource: 'institution',
      resourceId,
      success,
      metadata,
    });
  }

  // Responses

  private secretsSet(row: any): string[] {
    try {
      return Object.keys(this.open(row.secrets)).sort();
    } catch {
      return [];
    }
  }

  private toSummary(r: any, activeSessions: number) {
    return {
      id: r.id,
      label: r.label,
      provider: r.provider,
      emailDomain: r.emailDomain ?? null,
      enabled: r.enabled,
      position: r.position,
      lastHealthOk: r.lastHealthOk ?? null,
      lastHealthAt: r.lastHealthAt ?? null,
      activeSessions,
    };
  }

  private toDetail(r: any, activeSessions: number) {
    const def = this.registry.get(r.provider);
    const config = (r.config as Record<string, unknown>) ?? {};
    return {
      ...this.toSummary(r, activeSessions),
      config: def ? this.publicConfig(def, config) : config,
      capabilityOverrides: r.capabilityOverrides ?? {},
      secretsSet: this.secretsSet(r),
      createdByAdminId: r.createdByAdminId ?? null,
      updatedByAdminId: r.updatedByAdminId ?? null,
    };
  }
}
