# Mail Connector Administration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A platform administrator can onboard, test, configure and disable a ministry's mail server (Zimbra or Exchange) from a screen in the web app, with no migration and no deploy.

**Architecture:** One `ConnectorDefinition` per backend declares everything variable about it — field schema, capability matrix, validation, health check — and `ConnectorRegistry` becomes the single place that knows the provider list, with `MailProviderResolver.forUser()` reimplemented over it at an unchanged signature. `Institution` grows `config`/`secrets`/`capabilityOverrides`/`policy`, and a synchronous module-level cache carries the resolved connector into `buildMailSession` so no feature service changes. Administrators are a separate identity (`AdminUser`/`AdminSession`, `aud: 'admin'` tokens) because a fresh install has no institutions and therefore no mailbox to sign in with.

**Tech Stack:** NestJS 11, Prisma 7 + PostgreSQL, Jest (api); Next.js 16 App Router, Zustand, Vitest (web). No new runtime dependencies — scrypt and AES-256-GCM come from `node:crypto`.

**Spec:** `docs/superpowers/specs/2026-11-18-mail-connector-admin-design.md`

## Global Constraints

- **No new native dependencies.** The VMs build offline. Password hashing is `scrypt` from `node:crypto`; no bcrypt, no argon2.
- **Prisma 7 + PostgreSQL. Migrations are hand-authored on this repo — never run `prisma migrate dev`.** The dev DB carries permanent drift from hand-created indexes absent from `schema.prisma` (verified in Task 1: `attachment_embeddings_embedding_hnsw` and `documents_orgVisible_idx`), and `migrate dev` offers to drop them. The verified Prisma 7 recipe:
  ```bash
  cd apps/api
  npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script > /tmp/m.sql
  # strip every DROP INDEX line naming an index not in schema.prisma, then:
  psql "$DATABASE_URL" -1 -f prisma/migrations/<dir>/migration.sql
  npx prisma migrate resolve --applied <dir>    # AFTER applying, never before
  npx prisma generate
  ```
  `prisma db execute --file` is **not supported** in this Prisma version — it silently applies nothing. Raw SQL needs double-quoted camelCase identifiers and `ILIKE` for case-insensitive match.
- **`provider` is never renamed.** It stays the connector key on both `Institution` and `User`.
- **`Institution.id` and `Institution.provider` are immutable after create.**
- **Secrets never leave the server.** No secret value appears in an API response, a log line, an audit metadata diff, or a rendered form. Presence flags only.
- **Probe credentials are never persisted.** Used for one authenticate call, then discarded.
- **Capability merge is one-directional:** `effective[k] = definition.capabilities[k] && (overrides[k] ?? true)`.
- **Admin sessions last 8 hours**; admin tokens carry `aud: 'admin'`.
- **Test commands:** api `pnpm --filter api test -- <path>`; web `pnpm --filter web test -- <path>`.
- **Branch:** `ft-hyperscale`. Commit after every task.

## Review Focus

Five things the spec implies, that no task's happy path exercises, and that would bite a real administrator. Each has its test assigned to the task that owns the code.

1. **An institution with empty `config`** (a row the backfill missed, or a user whose `institutionId` is null) must fall back to connector defaults, never throw — a login must not depend on the admin screen having been used. → Task 7.
2. **`emailDomain` collision differing only by case or whitespace** (`"RISA.GOV.RW "` vs `risa.gov.rw`) must be caught as a duplicate, not create a second row that shadows the first at login. → Task 6.
3. **An admin token used against `/mail`, and a user token against `/admin`** must both 401. This is the whole security boundary. → Task 5.
4. **Probe credentials must not appear in the audit row, the error message, or the log line when a connection test fails.** The failure path is where secrets leak. → Task 6.
5. **A secret field left blank on edit keeps its stored value**; only an explicit clear removes it. Blanking a password field by accident must not silently wipe an OAuth secret. → Task 6.

---

## File Structure

**Create (api):**
- `apps/api/src/common/crypto/secret-crypto.ts` — `SecretCrypto` (AES-256-GCM), moved from ews
- `apps/api/src/common/crypto/password.ts` — scrypt hash/verify
- `apps/api/src/provider/connector/connector.types.ts` — `ConnectorField`, `ConnectorDefinition`, `ResolvedConnector`, `HealthResult`
- `apps/api/src/provider/connector/connector.registry.ts` — `ConnectorRegistry`
- `apps/api/src/provider/connector/connector.cache.ts` — module-level sync cache
- `apps/api/src/provider/connector/definitions/zimbra.connector.ts`
- `apps/api/src/provider/connector/definitions/ews.connector.ts`
- `apps/api/src/provider/connector/definitions/memory.connector.ts`
- `apps/api/src/admin/admin.module.ts`, `admin-auth.service.ts`, `admin-auth.controller.ts`, `admin-institutions.service.ts`, `admin-institutions.controller.ts`, `admin.guard.ts`, `strategies/admin-jwt.strategy.ts`, `dto/*.ts`
- `apps/api/src/scripts/admin-create.ts`

**Create (web):**
- `apps/web/app/(admin)/admin/login/page.tsx`
- `apps/web/app/(admin)/admin/page.tsx`
- `apps/web/app/(admin)/admin/institutions/new/page.tsx`
- `apps/web/app/(admin)/admin/institutions/[id]/page.tsx`
- `apps/web/lib/adminApi.ts`, `apps/web/lib/stores/adminAuth.ts`
- `apps/web/components/admin/ConnectorForm.tsx`, `ConnectionTestPanel.tsx`, `CapabilityToggles.tsx`, `HealthBadge.tsx`

**Modify (api):**
- `apps/api/prisma/schema.prisma`
- `apps/api/src/ews/ews-crypto.ts` (becomes a thin subclass)
- `apps/api/src/provider/mail-provider.resolver.ts`, `mail-session.ts`, `provider-types.ts`, `provider.module.ts`
- `apps/api/src/auth/institution.registry.ts` (MEMORY_ROW gains new fields)
- `apps/api/src/common/audit/audit.service.ts` (union + `adminUserId`)
- `apps/api/src/app.module.ts` (register AdminModule)
- `apps/api/src/mail/mail.service.ts`, `contacts.service.ts`, `calendar.service.ts`, `settings/settings.service.ts` (capability gates)

---

## Execution Waves

Tasks within a wave have no shared files and run in parallel.

- **Wave 1:** Task 1
- **Wave 2:** Task 2 · Task 3 · Task 8
- **Wave 3:** Task 4 · Task 5
- **Wave 4:** Task 6 · Task 7
- **Wave 5:** Task 9
- **Wave 6:** Task 10

---

### Task 1: Schema, migration, backfill

**Files:**
- Modify: `apps/api/prisma/schema.prisma`
- Create: `apps/api/prisma/migrations/<timestamp>_connector_admin/migration.sql` (generated)
- Test: `apps/api/src/admin/schema.spec.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: Prisma models `AdminUser`, `AdminSession`, `ConnectorHealth`; `Institution.config`, `.secrets`, `.capabilityOverrides`, `.policy`, `.lastHealthOk`, `.lastHealthAt`, `.createdByAdminId`, `.updatedByAdminId`; `AuditLog.adminUserId`.

- [ ] **Step 1: Write the failing test**

```ts
// apps/api/src/admin/schema.spec.ts
import { PrismaClient } from '@prisma/client';

describe('connector admin schema', () => {
  it('exposes the admin and health models with their required fields', () => {
    const dmmf = (PrismaClient as any).dmmf ?? require('@prisma/client').Prisma.dmmf;
    const model = (n: string) => dmmf.datamodel.models.find((m: any) => m.name === n);
    const fields = (n: string) => model(n).fields.map((f: any) => f.name);

    expect(fields('AdminUser')).toEqual(expect.arrayContaining([
      'id', 'email', 'passwordHash', 'displayName', 'isActive', 'lastLoginAt',
    ]));
    expect(fields('AdminSession')).toEqual(expect.arrayContaining([
      'id', 'adminUserId', 'token', 'expiresAt', 'lastSeenAt',
    ]));
    expect(fields('ConnectorHealth')).toEqual(expect.arrayContaining([
      'id', 'institutionId', 'ok', 'latencyMs', 'message', 'checkedAt', 'checkedByAdminId',
    ]));
    expect(fields('Institution')).toEqual(expect.arrayContaining([
      'config', 'secrets', 'capabilityOverrides', 'policy', 'lastHealthOk', 'lastHealthAt',
    ]));
    expect(fields('AuditLog')).toEqual(expect.arrayContaining(['adminUserId']));
  });
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `pnpm --filter api test -- src/admin/schema.spec.ts`
Expected: FAIL — `AdminUser` model not found.

- [ ] **Step 3: Add the models and columns to `schema.prisma`**

`AdminUser`: `id String @id @default(cuid())`, `email String @unique`, `passwordHash String`, `displayName String?`, `isActive Boolean @default(true)`, `lastLoginAt DateTime?`, timestamps, relations to `AdminSession[]`, `AuditLog[]`, `ConnectorHealth[]`, `@@map("admin_users")`.

`AdminSession`: `id`, `adminUserId` → `AdminUser` `onDelete: Cascade`, `token String @unique`, `expiresAt DateTime`, `lastSeenAt DateTime @default(now())`, `ip String?`, `userAgent String?`, `@@index([adminUserId])`, `@@map("admin_sessions")`.

`ConnectorHealth`: `id`, `institutionId` → `Institution` `onDelete: Cascade`, `ok Boolean`, `latencyMs Int`, `message String`, `checkedAt DateTime @default(now())`, `checkedByAdminId String?` → `AdminUser` `onDelete: SetNull`, `@@index([institutionId, checkedAt])`, `@@map("connector_health")`.

`Institution` gains: `config Json @default("{}")`, `secrets String?`, `capabilityOverrides Json @default("{}")`, `policy Json @default("{}")`, `lastHealthOk Boolean?`, `lastHealthAt DateTime?`, `createdByAdminId String?`, `updatedByAdminId String?`, `health ConnectorHealth[]`.

`AuditLog` gains: `adminUserId String?` with relation to `AdminUser` `onDelete: SetNull`, plus `@@index([adminUserId, createdAt])`.

- [ ] **Step 4: Hand-author the migration**

Generate the DDL without touching the database, into a new migration directory named `<YYYYMMDDHHMMSS>_connector_admin`:

```bash
cd apps/api
npx prisma migrate diff --from-schema-datasource prisma/schema.prisma \
  --to-schema-datamodel prisma/schema.prisma --script > /tmp/connector_admin.sql
```

Review the output and **delete any `DROP INDEX` line touching an `*_hnsw_idx`** — those are the spurious drift the repo documents. Then append the backfill, so no row needs a manual follow-up:

```sql
UPDATE "institutions" SET "config" = jsonb_build_object('host', "host")
  WHERE "provider" = 'zimbra';
UPDATE "institutions" SET "config" = jsonb_build_object(
    'host', "host", 'ntlmDomain', COALESCE("ewsDomain", ''), 'ewsPath', '/EWS/Exchange.asmx')
  WHERE "provider" = 'ews';
```

- [ ] **Step 5: Apply it, record it, and verify the backfill**

```bash
cd apps/api
npx prisma db execute --file prisma/migrations/<dir>/migration.sql --schema prisma/schema.prisma
npx prisma migrate resolve --applied <dir>
npx prisma generate
```

Then confirm: every existing `institutions` row's `config` carries a non-empty `host`, and both `*_hnsw_idx` indexes still exist.

- [ ] **Step 6: Run the test and watch it pass**

Run: `pnpm --filter api test -- src/admin/schema.spec.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add apps/api/prisma apps/api/src/admin/schema.spec.ts
git commit -m "feat(db): admin identity, connector config and health schema"
```

---

### Task 2: SecretCrypto and scrypt password hashing

**Files:**
- Create: `apps/api/src/common/crypto/secret-crypto.ts`, `apps/api/src/common/crypto/password.ts`
- Modify: `apps/api/src/ews/ews-crypto.ts`
- Test: `apps/api/src/common/crypto/password.spec.ts`, `apps/api/src/common/crypto/secret-crypto.spec.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `class SecretCrypto { constructor(rawKey?: string); encrypt(plaintext: string): string; decrypt(blob: string): string }`
  - `hashPassword(plain: string): string` → `scrypt$16384$8$1$<salt-b64>$<hash-b64>`
  - `verifyPassword(plain: string, stored: string): boolean`
  - `class EwsCrypto extends SecretCrypto` — unchanged behaviour and error message.

- [ ] **Step 1: Write the failing tests**

```ts
// apps/api/src/common/crypto/password.spec.ts
import { hashPassword, verifyPassword } from './password';

it('round-trips a password and rejects a wrong one', () => {
  const stored = hashPassword('correct horse battery');
  expect(stored).toMatch(/^scrypt\$16384\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
  expect(verifyPassword('correct horse battery', stored)).toBe(true);
  expect(verifyPassword('wrong', stored)).toBe(false);
});

it('salts, so the same password hashes differently each time', () => {
  expect(hashPassword('same')).not.toEqual(hashPassword('same'));
});

it('returns false rather than throwing on a malformed stored hash', () => {
  for (const bad of ['', 'not-a-hash', 'scrypt$16384$8$1$onlyfourparts']) {
    expect(verifyPassword('x', bad)).toBe(false);
  }
});
```

```ts
// apps/api/src/common/crypto/secret-crypto.spec.ts
import { SecretCrypto } from './secret-crypto';
import { EwsCrypto } from '../../ews/ews-crypto';

const KEY = 'a'.repeat(64);

it('round-trips and refuses to construct without a key', () => {
  const c = new SecretCrypto(KEY);
  expect(c.decrypt(c.encrypt('{"username":"u"}'))).toBe('{"username":"u"}');
  expect(() => new SecretCrypto(undefined)).toThrow(/MAIL_CRED_KEY/);
});

it('EwsCrypto still decrypts what SecretCrypto encrypted', () => {
  expect(new EwsCrypto(KEY).decrypt(new SecretCrypto(KEY).encrypt('x'))).toBe('x');
});
```

- [ ] **Step 2: Run them and watch them fail**

Run: `pnpm --filter api test -- src/common/crypto`
Expected: FAIL — module not found.

- [ ] **Step 3: Move the crypto class and write the password helpers**

Move the body of `apps/api/src/ews/ews-crypto.ts` into `secret-crypto.ts`, renaming the class to `SecretCrypto` and keeping the `MAIL_CRED_KEY` error text verbatim. Replace `ews-crypto.ts` with `export class EwsCrypto extends SecretCrypto {}` plus its existing import surface, so no EWS file or spec changes.

`password.ts` uses `randomBytes(16)`, `scryptSync(plain, salt, 64, { N: 16384, r: 8, p: 1 })`, and `timingSafeEqual` on equal-length buffers. `verifyPassword` parses the parameters out of the stored string (so they can be raised later without invalidating old hashes) and returns `false` for any parse failure.

- [ ] **Step 4: Run the new tests plus the existing EWS crypto suite**

Run: `pnpm --filter api test -- src/common/crypto src/ews/ews-crypto.spec.ts`
Expected: PASS, including every pre-existing `ews-crypto.spec.ts` case.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/common/crypto apps/api/src/ews/ews-crypto.ts
git commit -m "feat(api): shared SecretCrypto and scrypt password hashing"
```

---

### Task 3: Connector contract and registry

**Files:**
- Create: `apps/api/src/provider/connector/connector.types.ts`, `connector.registry.ts`
- Modify: `apps/api/src/provider/mail-provider.resolver.ts`, `apps/api/src/provider/provider-types.ts`, `apps/api/src/provider/provider.module.ts`
- Test: `apps/api/src/provider/connector/connector.registry.spec.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:

```ts
// connector.types.ts
export type FieldType = 'text' | 'host' | 'password' | 'boolean' | 'number' | 'select';
export interface ConnectorField {
  key: string; label: string; type: FieldType; required: boolean;
  secret?: boolean; help?: string; placeholder?: string;
  options?: Array<{ value: string; label: string }>;
  default?: string | number | boolean;
}
export interface HealthResult { ok: boolean; latencyMs: number; message: string }
export interface FieldError { field: string; message: string }
export interface ResolvedConnector {
  key: string;
  config: Record<string, unknown>;
  policy: { timeoutMs: number; retries: number; tlsRejectUnauthorized: boolean };
  capabilities: MailProviderCapabilities;
}
export interface ConnectorDefinition {
  key: string; label: string; description: string;
  capabilities: MailProviderCapabilities;
  fields: ConnectorField[];
  provider(): MailProvider;
  normalize(config: Record<string, unknown>): Record<string, unknown>;
  validate(config: Record<string, unknown>): FieldError[];
  testConnection(
    config: Record<string, unknown>, secrets: Record<string, string>,
    probe: { email: string; password: string },
  ): Promise<HealthResult>;
  available(): { ok: true } | { ok: false; reason: string };
}
```

```ts
// connector.registry.ts
class ConnectorRegistry {
  all(): ConnectorDefinition[];                    // every registered definition
  get(key: string): ConnectorDefinition | undefined;
  require(key: string): ConnectorDefinition;       // throws BadRequestException when missing or unavailable
  effectiveCapabilities(key: string, overrides: Partial<MailProviderCapabilities>): MailProviderCapabilities;
}
```

`MailProviderCapabilities` in `provider-types.ts` gains five keys: `structuredSearch`, `galSearch`, `freeBusy`, `attachmentUpload`, `inviteReply`, all `boolean`.

- [ ] **Step 1: Write the failing tests**

```ts
// connector.registry.spec.ts
it('resolves a registered connector and refuses an unknown one with the resolver message', () => {
  expect(registry.require('zimbra').key).toBe('zimbra');
  expect(() => registry.require('pigeon')).toThrow(/not supported on this server yet/);
});

it('refuses an unavailable connector with its stated reason', () => {
  // ews definition stubbed available() === { ok: false, reason: 'missing MAIL_CRED_KEY' }
  expect(() => registry.require('ews')).toThrow(/MAIL_CRED_KEY/);
});

it('merges capabilities one-directionally — an override can disable, never enable', () => {
  // zimbra declares structuredSearch: true, twoFactor: true; ews declares structuredSearch: false
  expect(registry.effectiveCapabilities('zimbra', { structuredSearch: false }).structuredSearch).toBe(false);
  expect(registry.effectiveCapabilities('ews', { structuredSearch: true }).structuredSearch).toBe(false);
  expect(registry.effectiveCapabilities('zimbra', {}).twoFactor).toBe(true);
});

it('forUser still returns the same provider instances and the same error', () => {
  expect(resolver.forUser({ provider: 'zimbra' } as any)).toBe(zimbraService);
  expect(resolver.forUser({ provider: 'ews' } as any)).toBe(ewsService);
  expect(() => resolver.forUser({ provider: 'nope' } as any)).toThrow(/not supported on this server yet/);
});
```

- [ ] **Step 2: Run them and watch them fail**

Run: `pnpm --filter api test -- src/provider/connector`
Expected: FAIL — module not found.

- [ ] **Step 3: Add the five capability keys to `MailProviderCapabilities`**

Set them on the existing Zimbra and EWS capability literals from what each backend actually does today: Zimbra all five `true`; EWS `structuredSearch: true`, `galSearch: true`, `freeBusy: true`, `attachmentUpload: true`, `inviteReply: true` — EWS's real gaps stay the existing `serverPrefs`/`signatures`/`identities` flags. Memory: `structuredSearch: true`, the rest `false`.

- [ ] **Step 4: Implement `connector.types.ts` and `ConnectorRegistry`**

`ConnectorRegistry` takes the definitions through DI as an injected array (`CONNECTOR_DEFINITIONS` token) so a new connector is one provider entry in `ProviderModule`. `require()` throws `BadRequestException` with the exact existing message `Mail provider "<key>" is not supported on this server yet.` when unknown, and with the definition's `reason` when unavailable.

- [ ] **Step 5: Reimplement `MailProviderResolver.forUser` over the registry**

`forUser(user)` becomes `this.registry.require(user.provider).provider()`. Signature, return type and thrown message are unchanged. `evictSession()` and `zimbra()` stay as they are — transport lifecycle and a Zimbra-only escape hatch, not part of the connector contract.

- [ ] **Step 6: Run the provider suite**

Run: `pnpm --filter api test -- src/provider`
Expected: PASS, including the pre-existing `mail-provider.resolver.spec.ts` cases unchanged.

- [ ] **Step 7: Commit**

```bash
git add apps/api/src/provider
git commit -m "feat(api): connector registry becomes the single provider declaration"
```

---

### Task 4: Zimbra and Exchange connector definitions

**Files:**
- Create: `apps/api/src/provider/connector/definitions/zimbra.connector.ts`, `ews.connector.ts`, `memory.connector.ts`
- Test: `apps/api/src/provider/connector/definitions/connectors.spec.ts`

**Interfaces:**
- Consumes: `ConnectorDefinition`, `ConnectorField`, `HealthResult` from Task 3.
- Produces: `ZimbraConnector`, `EwsConnector`, `MemoryConnector` — injectable classes implementing `ConnectorDefinition`, registered under `CONNECTOR_DEFINITIONS`.

Field schemas, fixed by the spec:

- **Zimbra** — `host` (host, required), `tlsRejectUnauthorized` (boolean, default `true`), `timeoutMs` (number, default `30000`).
- **Exchange** — `host` (host, required), `ntlmDomain` (text, required, help: *"The NetBIOS domain (e.g. MINAFFET), not the DNS domain"*), `ewsPath` (text, default `/EWS/Exchange.asmx`), `tlsRejectUnauthorized` (boolean, default `true`), `timeoutMs` (number, default `30000`).

- [ ] **Step 1: Write the failing tests**

```ts
it('normalizes a host by stripping scheme, path, whitespace and case', () => {
  expect(zimbra.normalize({ host: '  HTTPS://Mail.RISA.gov.rw/  ' }).host).toBe('mail.risa.gov.rw');
});

it('rejects a missing required field by key', () => {
  expect(ews.validate({ host: 'webmail.minaffet.gov.rw' }))
    .toEqual([{ field: 'ntlmDomain', message: expect.stringMatching(/NetBIOS/i) }]);
});

it('maps each failure class to a distinguishable message', async () => {
  // transport stubbed to throw each error in turn
  expect((await zimbra.testConnection(cfg, {}, probe)).message).toMatch(/could not be reached/i);   // ENOTFOUND
  expect((await zimbra.testConnection(cfg, {}, probe)).message).toMatch(/certificate/i);            // CERT_HAS_EXPIRED
  expect((await ews.testConnection(cfg, {}, probe)).message).toMatch(/NetBIOS|domain/i);            // 401 with NTLM challenge
  expect((await zimbra.testConnection(cfg, {}, probe)).message).toMatch(/password|credential/i);    // auth failure
});

it('reports ok with a latency on success and never echoes the probe password', async () => {
  const r = await zimbra.testConnection(cfg, {}, { email: 'a@risa.gov.rw', password: 'hunter2' });
  expect(r.ok).toBe(true);
  expect(r.latencyMs).toBeGreaterThanOrEqual(0);
  expect(JSON.stringify(r)).not.toContain('hunter2');
});

it('Exchange is unavailable without MAIL_CRED_KEY, Zimbra is always available', () => {
  delete process.env.MAIL_CRED_KEY;
  expect(ews.available()).toEqual({ ok: false, reason: expect.stringMatching(/MAIL_CRED_KEY/) });
  expect(zimbra.available()).toEqual({ ok: true });
});
```

- [ ] **Step 2: Run them and watch them fail**

Run: `pnpm --filter api test -- src/provider/connector/definitions`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the three definitions**

`testConnection` calls the definition's own provider `authenticate(host, probe.email, probe.password, { ntlmDomain })` inside a timer, and maps the thrown error to a message by inspecting `err.code` (`ENOTFOUND`/`ECONNREFUSED`/`ETIMEDOUT`), TLS codes (`CERT_*`, `DEPTH_ZERO_SELF_SIGNED_CERT`, `UNABLE_TO_VERIFY_LEAF_SIGNATURE`), HTTP status, and — for EWS only — a 401 that carried a `WWW-Authenticate: NTLM` challenge, which means the credentials reached the server and the domain is the likely culprit. Build a throwaway `https.Agent` for the probe and discard it afterwards: `EwsTransport` caches an authenticated agent per mailbox email, and a probe must never leave an authenticated socket for a real session to reuse.

`MemoryConnector.available()` returns `{ ok: false, reason: 'MAIL_PROVIDER_MEMORY is not enabled' }` unless the env flag is `'true'` — this is where the old env gate moves.

- [ ] **Step 4: Register them in `ProviderModule` under `CONNECTOR_DEFINITIONS`**

- [ ] **Step 5: Run the connector and provider suites**

Run: `pnpm --filter api test -- src/provider`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/provider/connector
git commit -m "feat(api): Zimbra and Exchange connector definitions with live connection testing"
```

---

### Task 5: Administrator identity

**Files:**
- Create: `apps/api/src/admin/admin.module.ts`, `admin-auth.service.ts`, `admin-auth.controller.ts`, `admin.guard.ts`, `strategies/admin-jwt.strategy.ts`, `dto/admin-login.dto.ts`, `apps/api/src/scripts/admin-create.ts`
- Modify: `apps/api/src/auth/strategies/jwt.strategy.ts`, `apps/api/src/app.module.ts`, `apps/api/package.json`
- Test: `apps/api/src/admin/admin-auth.service.spec.ts`, `apps/api/src/admin/admin.guard.spec.ts`

**Interfaces:**
- Consumes: `hashPassword`, `verifyPassword` (Task 2); `AdminUser`, `AdminSession` (Task 1).
- Produces:
  - `AdminAuthService.login(dto, ctx): Promise<{ token: string; admin: { id, email, displayName } }>`
  - `AdminAuthService.logout(token): Promise<void>`
  - `AdminGuard` — populates `req.admin = { id, email }`
  - Routes `POST /admin/auth/login`, `POST /admin/auth/logout`, `GET /admin/auth/me`

- [ ] **Step 1: Write the failing tests — the boundary first**

```ts
// admin.guard.spec.ts — Review Focus #3
it('rejects a user token on an admin route', async () => {
  const userToken = jwt.sign({ sub: 'user_1', email: 'a@risa.gov.rw' });   // no aud
  await expect(adminStrategy.validate(req(userToken), decode(userToken))).rejects.toThrow(UnauthorizedException);
});

it('rejects an admin token on a user route', async () => {
  const adminToken = jwt.sign({ sub: 'admin:1', email: 'it@risa.gov.rw', aud: 'admin' });
  await expect(userStrategy.validate(req(adminToken), decode(adminToken))).rejects.toThrow(UnauthorizedException);
});
```

```ts
// admin-auth.service.spec.ts
it('issues an 8-hour session for correct credentials and records the audit row', async () => {
  const r = await service.login({ email: 'it@risa.gov.rw', password: 'pw' }, {});
  expect(r.token).toBeTruthy();
  const session = await prisma.adminSession.findFirst();
  expect(session.expiresAt.getTime() - Date.now()).toBeGreaterThan(7.9 * 3600_000);
  expect(session.expiresAt.getTime() - Date.now()).toBeLessThan(8.1 * 3600_000);
  expect(audit.record).toHaveBeenCalledWith('ADMIN_LOGIN_SUCCESS', expect.objectContaining({ adminUserId: expect.any(String) }));
});

it('refuses a wrong password, an unknown email and an inactive admin identically', async () => {
  for (const creds of [wrongPassword, unknownEmail, inactiveAdmin]) {
    await expect(service.login(creds, {})).rejects.toThrow('Invalid email or password.');
  }
});

it('never writes the submitted password into the failure audit row', async () => {
  await service.login({ email: 'it@risa.gov.rw', password: 'hunter2' }, {}).catch(() => {});
  expect(JSON.stringify(audit.record.mock.calls)).not.toContain('hunter2');
});
```

- [ ] **Step 2: Run them and watch them fail**

Run: `pnpm --filter api test -- src/admin`
Expected: FAIL — module not found.

- [ ] **Step 3: Add the audit union members and the `adminUserId` context field**

In `audit.service.ts`, extend `AuditAction` with `INSTITUTION_CREATED | INSTITUTION_UPDATED | INSTITUTION_ENABLED | INSTITUTION_DISABLED | INSTITUTION_TESTED | ADMIN_LOGIN_SUCCESS | ADMIN_LOGIN_FAILURE | ADMIN_LOGOUT`, and add `adminUserId?: string | null` to `AuditContext`, written through to the new column.

- [ ] **Step 4: Implement `AdminJwtStrategy`, `AdminGuard`, `AdminAuthService`, `AdminAuthController`**

Tokens are signed with the existing `JWT_SECRET` but carry `aud: 'admin'` and `sub: 'admin:<id>'`; `AdminJwtStrategy` passes `audience: 'admin'` to passport-jwt and additionally verifies the `admin_sessions` row, mirroring `JwtStrategy`'s session check including the throttled `lastSeenAt` write. Add the matching negative check to `JwtStrategy`: reject any payload carrying `aud === 'admin'`.

All three failure modes return the same `'Invalid email or password.'` so the endpoint cannot be used to enumerate administrators. Apply the project's existing throttle decorator to the login route.

- [ ] **Step 5: Write `admin-create.ts` and wire the npm script**

Reads email, password and optional display name from argv, hashes with `hashPassword`, upserts the `AdminUser`, prints the email it created. It must run on the VMs where only production dependencies are installed, so it is compiled into `dist/` and invoked as `node dist/src/scripts/admin-create.js <email> <password>`. Add `"admin:create": "ts-node src/scripts/admin-create.ts"` to `apps/api/package.json` for local use.

- [ ] **Step 6: Register `AdminModule` in `app.module.ts`, run the suite**

Run: `pnpm --filter api test -- src/admin src/auth`
Expected: PASS, including every pre-existing auth spec.

- [ ] **Step 7: Commit**

```bash
git add apps/api/src/admin apps/api/src/scripts apps/api/src/auth apps/api/src/common/audit apps/api/package.json apps/api/src/app.module.ts
git commit -m "feat(api): platform administrator identity, separate from mailbox login"
```

---

### Task 6: Admin institutions API

**Files:**
- Create: `apps/api/src/admin/admin-institutions.service.ts`, `admin-institutions.controller.ts`, `dto/create-institution.dto.ts`, `dto/update-institution.dto.ts`, `dto/test-connection.dto.ts`
- Modify: `apps/api/src/admin/admin.module.ts`
- Test: `apps/api/src/admin/admin-institutions.service.spec.ts`

**Interfaces:**
- Consumes: `ConnectorRegistry` (Task 3), definitions (Task 4), `AdminGuard` (Task 5), `SecretCrypto` (Task 2).
- Produces these routes, all behind `AdminGuard`:

```
GET    /admin/connectors                → ConnectorSummary[]  { key, label, description, fields, capabilities, available }
GET    /admin/institutions              → InstitutionSummary[]
POST   /admin/institutions              → InstitutionDetail
GET    /admin/institutions/:id          → InstitutionDetail
PATCH  /admin/institutions/:id          → InstitutionDetail
POST   /admin/institutions/:id/enabled  → { enabled, revokedSessions }
POST   /admin/institutions/test         → HealthResult
POST   /admin/institutions/:id/health   → HealthResult
GET    /admin/institutions/:id/health   → ConnectorHealth[]
GET    /admin/audit                     → AuditRow[]
```

`InstitutionDetail` carries `secretsSet: string[]` — the keys that have a stored value — and never a secret value.

- [ ] **Step 1: Write the failing tests, Review Focus cases first**

```ts
// Review Focus #2
it('treats an emailDomain differing only by case or whitespace as a duplicate', async () => {
  await service.create(admin, { id: 'risa', label: 'RISA', provider: 'zimbra', emailDomain: 'risa.gov.rw', config: { host: 'mail.risa.gov.rw' } });
  await expect(service.create(admin, { id: 'risa2', label: 'RISA 2', provider: 'zimbra', emailDomain: '  RISA.GOV.RW ', config: { host: 'x' } }))
    .rejects.toThrow(/already used by RISA/);
});

// Review Focus #4
it('never stores the probe password in the audit row or the health message', async () => {
  await service.test(admin, { provider: 'zimbra', config: { host: 'bad.host' } }, { email: 'a@risa.gov.rw', password: 'hunter2' });
  expect(JSON.stringify(audit.record.mock.calls)).not.toContain('hunter2');
  const rows = await prisma.connectorHealth.findMany();
  expect(JSON.stringify(rows)).not.toContain('hunter2');
});

// Review Focus #5
it('keeps a stored secret when its field is omitted, and clears it only on an explicit null', async () => {
  const created = await service.create(admin, { ...gmailish, secrets: { clientSecret: 's3cret' } });
  await service.update(admin, created.id, { label: 'Renamed' });
  expect(decryptSecrets(await row(created.id)).clientSecret).toBe('s3cret');
  await service.update(admin, created.id, { secrets: { clientSecret: null } });
  expect(decryptSecrets(await row(created.id)).clientSecret).toBeUndefined();
});

it('never returns a secret value, only the set keys', async () => {
  const detail = await service.findOne(created.id);
  expect(detail.secretsSet).toEqual(['clientSecret']);
  expect(JSON.stringify(detail)).not.toContain('s3cret');
});

it('refuses a change to id or provider after create', async () => {
  await expect(service.update(admin, 'risa', { provider: 'ews' } as any)).rejects.toThrow(/cannot be changed/i);
});

it('requires a passing test to create, and allows an override on update', async () => {
  await expect(service.create(admin, { ...valid, testPassed: false })).rejects.toThrow(/test the connection/i);
  await expect(service.update(admin, 'risa', { config: { host: 'new.host' }, testPassed: false })).rejects.toThrow(/test the connection/i);
  await expect(service.update(admin, 'risa', { config: { host: 'new.host' }, saveWithoutTesting: true })).resolves.toBeTruthy();
});

it('disabling revokes sessions and reports the count; editing does not', async () => {
  const r = await service.setEnabled(admin, 'risa', false);
  expect(r.revokedSessions).toBe(2);
  expect(await prisma.session.count({ where: { user: { institutionId: 'risa' } } })).toBe(0);
  expect(await prisma.user.findFirst({ where: { institutionId: 'risa' } })).toMatchObject({ authToken: null });

  await service.update(admin, 'minaffet', { label: 'MINAFFET HQ', saveWithoutTesting: true });
  expect(await prisma.session.count({ where: { user: { institutionId: 'minaffet' } } })).toBe(3);
});

it('returns only admin-authored audit rows', async () => {
  await prisma.auditLog.create({ data: { action: 'LOGIN_SUCCESS', userId: 'user_1' } });
  const rows = await service.auditLog();
  expect(rows.every((r) => r.adminUserId !== null)).toBe(true);
});
```

- [ ] **Step 2: Run them and watch them fail**

Run: `pnpm --filter api test -- src/admin/admin-institutions.service.spec.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the DTOs with `class-validator`**

`CreateInstitutionDto` pins `id` to `@Matches(/^[a-z0-9][a-z0-9-]{1,38}$/)`, `emailDomain` lowercased and trimmed by a `@Transform`, `config` and `secrets` as records, plus `testPassed: boolean`. `UpdateInstitutionDto` omits `id` and `provider` entirely so a stray value is stripped rather than silently applied, and adds `saveWithoutTesting?: boolean`. A secret key sent as `null` clears it; a key omitted keeps it.

- [ ] **Step 4: Implement `AdminInstitutionsService`**

Writes go through the registry: `normalize()` then `validate()` before any persistence, with field errors returned as a 400 carrying `{ field, message }` so the form can place them. `emailDomain` uniqueness is checked on the normalized value and returns 409 naming the colliding institution's label. Secrets are merged against the stored blob, then encrypted with `SecretCrypto` as one JSON object. Every write records an audit row with `adminUserId`, the institution as resource, and a metadata diff built by excluding keys the field schema marks `secret: true` — the same declaration the form renders from.

`setEnabled(..., false)` deletes the institution's `Session` rows and nulls `authToken`/`csrfToken` on its users inside one transaction, returning the count it revoked. `update()` touches neither.

- [ ] **Step 5: Implement the controller and register it**

- [ ] **Step 6: Run the suite**

Run: `pnpm --filter api test -- src/admin`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add apps/api/src/admin
git commit -m "feat(api): admin institution CRUD, live testing and scoped audit"
```

---

### Task 7: Connector config reaches a live request

**Files:**
- Create: `apps/api/src/provider/connector/connector.cache.ts`
- Modify: `apps/api/src/provider/mail-session.ts`, `apps/api/src/auth/institution.registry.ts`, `apps/api/src/mail/mail.service.ts`, `apps/api/src/contacts/contacts.service.ts`, `apps/api/src/calendar/calendar.service.ts`, `apps/api/src/settings/settings.service.ts`, `apps/api/src/admin/admin-institutions.service.ts`
- Test: `apps/api/src/provider/connector/connector.cache.spec.ts`, `apps/api/src/provider/mail-session.spec.ts`

**Interfaces:**
- Consumes: `ResolvedConnector`, `ConnectorRegistry` (Task 3).
- Produces:
  - `connectorCache.get(institutionId: string | null): ResolvedConnector | undefined` — synchronous
  - `connectorCache.invalidate(institutionId: string): void`
  - `connectorCache.refresh(): Promise<void>` — called at boot and on a 30s interval
  - `MailSession` gains `connector?: ResolvedConnector`
  - `MailSessionUser` gains `institutionId`

- [ ] **Step 1: Write the failing tests, Review Focus #1 first**

```ts
// Review Focus #1
it('falls back to connector defaults when the institution is missing or its config is empty', () => {
  expect(buildMailSession({ ...user, institutionId: null }).connector.policy.timeoutMs).toBe(30000);
  cache.set('risa', { key: 'zimbra', config: {}, policy: defaults, capabilities: zimbraCaps });
  expect(() => buildMailSession({ ...user, institutionId: 'risa' })).not.toThrow();
});

it('serves a saved policy change within the TTL without a re-login', async () => {
  cache.set('risa', withTimeout(30000));
  cache.invalidate('risa');
  await cache.refresh();                       // prisma now returns timeoutMs 5000
  expect(buildMailSession(user).connector.policy.timeoutMs).toBe(5000);
});

it('refuses a capability the institution disabled, server-side', async () => {
  // capabilityOverrides: { freeBusy: false }
  await expect(calendarService.freeBusy(user, 'a@risa.gov.rw', 0, 1)).rejects.toThrow(CapabilityNotSupportedError);
});

it('falls back to text search instead of throwing when structuredSearch is off', async () => {
  // capabilityOverrides: { structuredSearch: false }
  await mailService.searchStructured(user, filter);
  expect(zimbraService.searchMessages).toHaveBeenCalled();
  expect(zimbraService.searchStructured).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: Run them and watch them fail**

Run: `pnpm --filter api test -- src/provider`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `connector.cache.ts`**

A module-level `Map<string, ResolvedConnector>` plus the stamped load time. `refresh()` reads every enabled institution, resolves each through `registry.effectiveCapabilities` and the definition's declared field defaults, and replaces the map wholesale. It is called once at module init and every 30 seconds by `@nestjs/schedule`, which the project already uses in `tasks.scheduler.ts`. `invalidate()` clears one entry immediately, so the saving process is correct at once and the other VM converges within the TTL.

- [ ] **Step 4: Thread `institutionId` into `MailSessionUser` and `buildMailSession`**

`buildMailSession` sets `connector` from `connectorCache.get(user.institutionId)`, falling back to the registry's declared defaults for that provider when the entry is absent. The function stays synchronous — nothing on the request path touches the database. Widen the two narrowed `select`s that feed a session (grep `provider: true`) to carry `institutionId`, exactly as the codebase already did for `provider`.

- [ ] **Step 5: Add `MEMORY_ROW`'s new fields in `institution.registry.ts`**

`config: { host: 'memory.local' }`, `secrets: null`, `capabilityOverrides: {}`, `policy: {}`, `lastHealthOk: null`, `lastHealthAt: null`, `createdByAdminId: null`, `updatedByAdminId: null` — the literal must satisfy the widened `Institution` type.

- [ ] **Step 6: Enforce capabilities in the four consuming services**

Each gated method reads `session.connector.capabilities` and throws `CapabilityNotSupportedError` when its flag is false — except `searchStructured`, which falls back to `searchMessages`. Call `connectorCache.invalidate()` from `AdminInstitutionsService` on every write.

- [ ] **Step 7: Run the whole api suite — this task touches shared code**

Run: `pnpm --filter api test`
Expected: PASS, with no pre-existing spec modified except for the widened selects.

- [ ] **Step 8: Commit**

```bash
git add apps/api/src
git commit -m "feat(api): per-institution config and capabilities reach live requests"
```

---

### Task 8: Web admin shell and login

**Files:**
- Create: `apps/web/app/(admin)/layout.tsx`, `app/(admin)/admin/login/page.tsx`, `lib/adminApi.ts`, `lib/stores/adminAuth.ts`
- Test: `apps/web/app/(admin)/admin/login/page.test.tsx`

**Interfaces:**
- Consumes: `POST /admin/auth/login`, `GET /admin/auth/me` (Task 5 — build against this contract; the API need not exist yet).
- Produces: `useAdminAuth()` Zustand store (`token`, `admin`, `login()`, `logout()`, `hydrated`) persisted under localStorage key `admin-auth`; `adminApi` object with namespaced methods (`adminApi.auth.*`, `adminApi.connectors.list`, `adminApi.institutions.*`), mirroring `apps/web/lib/api.ts`'s shape.

- [ ] **Step 1: Write the failing test**

```tsx
it('signs in and redirects to the institution list', async () => {
  adminApi.auth.login.mockResolvedValue({ token: 't', admin: { email: 'it@risa.gov.rw' } });
  render(<AdminLoginPage />);
  await user.type(screen.getByLabelText(/email/i), 'it@risa.gov.rw');
  await user.type(screen.getByLabelText(/password/i), 'pw');
  await user.click(screen.getByRole('button', { name: /sign in/i }));
  expect(push).toHaveBeenCalledWith('/admin');
});

it('shows the server message on a failed sign-in and keeps the email', async () => {
  adminApi.auth.login.mockRejectedValue(new Error('Invalid email or password.'));
  /* … */
  expect(await screen.findByText('Invalid email or password.')).toBeInTheDocument();
  expect(screen.getByLabelText(/email/i)).toHaveValue('it@risa.gov.rw');
});

it('does not read the user auth store', () => {
  expect(localStorage.getItem('auth')).toBeNull();
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `pnpm --filter web test -- "app/(admin)"`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the store, the API client and the login page**

The `(admin)` layout sets `export const dynamic = 'force-dynamic'` like `(app)` does, and deliberately renders none of the app shell — no mail sidebar, no `AskLauncher`, no `NotificationAlerts`. Use the project's existing hydration-guard pattern before any redirect, so a reload does not bounce a signed-in administrator to the login page.

- [ ] **Step 4: Run the test**

Run: `pnpm --filter web test -- "app/(admin)"`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add "apps/web/app/(admin)" apps/web/lib/adminApi.ts apps/web/lib/stores/adminAuth.ts
git commit -m "feat(web): admin route group, auth store and sign-in"
```

---

### Task 9: Institution list, form and detail

**Files:**
- Create: `apps/web/app/(admin)/admin/page.tsx`, `admin/institutions/new/page.tsx`, `admin/institutions/[id]/page.tsx`, `components/admin/ConnectorPicker.tsx`, `ConnectorForm.tsx`, `ConnectionTestPanel.tsx`, `CapabilityToggles.tsx`, `HealthBadge.tsx`
- Test: `apps/web/components/admin/ConnectorForm.test.tsx`, `apps/web/app/(admin)/admin/page.test.tsx`

**Interfaces:**
- Consumes: `adminApi` (Task 8); `GET /admin/connectors`, institution routes (Task 6).
- Produces: nothing downstream.

- [ ] **Step 1: Write the failing tests**

```tsx
it('renders a field per connector schema entry, with secrets as empty password inputs', () => {
  render(<ConnectorForm connector={exchangeSchema} value={{}} secretsSet={['clientSecret']} />);
  expect(screen.getByLabelText(/NetBIOS/i)).toBeInTheDocument();
  expect(screen.getByLabelText(/client secret/i)).toHaveValue('');
  expect(screen.getByText(/set/i)).toBeInTheDocument();
});

it('greys out an unavailable connector and states the reason', () => {
  render(<ConnectorPicker connectors={[{ key: 'ews', label: 'Exchange', available: { ok: false, reason: 'This server is missing MAIL_CRED_KEY' } }]} />);
  expect(screen.getByRole('radio', { name: /exchange/i })).toBeDisabled();
  expect(screen.getByText(/MAIL_CRED_KEY/)).toBeInTheDocument();
});

it('places a server field error next to its own field', async () => {
  adminApi.institutions.create.mockRejectedValue({ fieldErrors: [{ field: 'ntlmDomain', message: 'Required' }] });
  /* submit */
  expect(await screen.findByText('Required')).toBeInTheDocument();
});

it('blocks save until the connection test passes, and offers the override only when editing', async () => {
  render(<NewInstitutionPage />);
  expect(screen.getByRole('button', { name: /save/i })).toBeDisabled();
  expect(screen.queryByRole('button', { name: /save without testing/i })).not.toBeInTheDocument();
});

it('shows when health was last checked, not a bare tick', () => {
  render(<HealthBadge ok lastHealthAt={threeDaysAgo} />);
  expect(screen.getByText(/checked 3 days ago/i)).toBeInTheDocument();
});

it('warns with the live session count before disabling', async () => {
  await user.click(screen.getByRole('button', { name: /disable/i }));
  expect(await screen.findByText(/47 people are signed in/i)).toBeInTheDocument();
});
```

- [ ] **Step 2: Run them and watch them fail**

Run: `pnpm --filter web test -- components/admin "app/(admin)"`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the components and pages**

`ConnectorForm` maps `FieldType` to a control (`host`/`text` → text input, `password` → password input, `boolean` → switch, `number` → number input, `select` → select) and is the only place that knows about controls, so a new connector needs no frontend change. The id field is editable on create — prefilled by slugifying the label — and renders as plain read-only text on edit, not a disabled input. The connector is a fixed label on edit. Use the existing `useConfirmStore` callback pattern for the disable confirmation.

- [ ] **Step 4: Run the tests**

Run: `pnpm --filter web test -- components/admin "app/(admin)"`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add "apps/web/app/(admin)" apps/web/components/admin
git commit -m "feat(web): onboard a mail server from the admin screen"
```

---

### Task 10: Health history, deploy, live smoke

**Files:**
- Create: `apps/web/components/admin/HealthHistory.tsx`, `docs/deploy/2026-11-18-connector-admin.md`
- Modify: `apps/web/app/(admin)/admin/institutions/[id]/page.tsx`, `CHANGELOG.md`
- Test: `apps/web/components/admin/HealthHistory.test.tsx`

**Interfaces:**
- Consumes: `GET /admin/institutions/:id/health` (Task 6).

- [ ] **Step 1: Write the failing test**

```tsx
it('lists past checks newest first with their latency, and says so when there are none', () => {
  render(<HealthHistory rows={[]} />);
  expect(screen.getByText(/no checks recorded yet/i)).toBeInTheDocument();
  render(<HealthHistory rows={[older, newest]} />);
  expect(screen.getAllByRole('listitem')[0]).toHaveTextContent(newest.message);
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `pnpm --filter web test -- components/admin/HealthHistory.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement the panel and mount it on the detail page**

- [ ] **Step 4: Run the full suites on both apps**

Run: `pnpm --filter api test && pnpm --filter web test`
Expected: PASS.

- [ ] **Step 5: Write the deploy checklist**

`docs/deploy/2026-11-18-connector-admin.md` covers, for each of `10.10.94.154` and `10.10.94.155`: run the migration; **set `MAIL_CRED_KEY` to a value distinct from `JWT_SECRET`** (without it the Exchange connector reports itself unavailable); restart the API; create the first administrator with `node dist/src/scripts/admin-create.js <email> <password>`; sign in at `/admin`; confirm the existing RISA and MINAFFET rows appear with their backfilled config; run a connection test against RISA with a real mailbox; confirm a normal user login still works.

- [ ] **Step 6: Commit**

```bash
git add apps/web/components/admin docs/deploy CHANGELOG.md
git commit -m "feat(admin): connector health history and deploy checklist"
```

---

## Verification

Before claiming completion: `pnpm --filter api test && pnpm --filter web test` both pass, and the live smoke in Task 10's checklist has been run against at least one VM. Evidence before assertions.
