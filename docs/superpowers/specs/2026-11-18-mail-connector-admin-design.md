# Mail connector administration — design

**Date:** 2026-11-18
**Status:** awaiting approval
**Budget:** 10 hours wall clock, parallel subagent execution

## Intent and why

Onboarding a new institution onto 1Gov Mail today means hand-writing a SQL
migration that inserts a row into `institutions`, then redeploying the API to
both VMs. Nothing about that row is secret or clever — it is a label, a
provider key, a host, an email domain — but shipping it costs a deploy, and the
person who knows the mail server details (IT) is not the person who can run a
migration.

This replaces that path with an administration screen. A platform administrator
signs in, picks a connector type, fills in the parameters that connector
declares, tests the connection live, and saves. Users from that email domain can
log in immediately, with no deploy.

Zimbra and Exchange are the two connectors that exist on day one because they
are the two backends the app already speaks. Gmail and others come later, and
the point of the connector registry is that adding one is a definition plus a
provider implementation — never a change to the admin screen, the admin API, or
the database schema.

## Goals

- A platform administrator can create, edit, enable, disable and test mail
  server integrations from a screen in the existing web app.
- Zimbra and Exchange (EWS) are fully configurable through that screen,
  including the parameters that are currently invisible: NTLM domain, TLS
  verification, timeouts.
- A connection is tested against the real server, with real credentials, before
  a save is accepted.
- An administrator can override a connector's capability matrix per institution
  (for example, turn structured search off for an Exchange version that chokes
  on it) and set connection policy (timeout, TLS verification).

  *Amended 2026-11-18 during implementation:* `retries` was dropped from the
  policy. Zimbra has no retry mechanism, and EWS has a single fixed
  `ErrorServerBusy` retry — wiring an admin-settable `retries` (default 0) to it
  would have **disabled** that retry. A field that silently degrades reliability
  is worse than no field. Only a policy value a transport genuinely honours is
  offered; the same rule is why `ewsPath` was wired into the transport rather
  than left decorative.
- *Amended 2026-11-18 (final review):* connection policy (timeout, TLS
  verification) travels in `config`, through the connector's declared fields,
  not in `Institution.policy`. The `policy` column is kept (additive, harmless)
  but is **reserved and unused**: no DTO writes it, nothing reads it, and the
  admin API no longer returns it. Anywhere this document says "policy" for
  timeout/TLS, read "connector config fields".
- Adding a new connector type is one `ConnectorDefinition` plus one
  `MailProvider` implementation, registered in one place.
- Existing institutions keep working with no manual intervention and no
  change to the user-facing login flow.

## Non-goals

- **Gmail, Microsoft Graph, IMAP.** The schema and the form renderer must
  accommodate OAuth-shaped connectors (client id, client secret, redirect URI,
  tenant), and the secrets column exists for them, but no Google or Graph code
  is written today.
- **User administration.** No user list, no quotas, no mailbox provisioning, no
  promoting or demoting users. The admin surface is about servers.
- **RBAC tiers.** One flat administrator role. No per-institution admins, no
  read-only auditors.
- **Replacing the `institutions` table.** It is extended in place. `provider`
  stays the connector key that `User.provider` and `MailProviderResolver`
  already branch on.
- **Self-service signup.** Administrators are created by a seeding command, not
  by a registration page.

## Anti-goals

Things that would make this a failure even if every acceptance test passes:

- **A user login path that an administrator can break by typing.** Saving a bad
  configuration must never take a working institution offline. A failed test
  must not be silently saved over a passing one.
- **Secrets that leak.** No secret value is ever returned by an API response,
  written to a log line, or rendered into the admin form. The form shows
  presence, not content.
- **Two places that know the provider list.** If adding Gmail means editing both
  a registry and a switch statement, the registry has failed at its only job.
- **An admin session that is also a mail session.** The administrator's token
  must not be usable against `/mail`, `/calendar` or any user endpoint, and a
  user's token must not reach `/admin`.

## Constraints

- **Ten hours.** Execution is parallel subagents against an ordered plan; the
  last items in that order are droppable without leaving anything half-wired.
- **Prisma 7 / PostgreSQL.** Migration via `cd apps/api && npx prisma migrate
  dev --name <name>`. Raw queries need double-quoted camelCase identifiers.
- **Existing data.** Every row in `institutions` must keep resolving after the
  migration. New columns are backfilled from existing ones, never left to a
  manual step.
- **No new native dependencies.** The VMs build offline; a native module means
  rebuilding against the target's OpenSSL. Everything here uses what is already
  installed or what `node:crypto` provides.
- **Encryption already exists.** `apps/api/src/ews/ews-crypto.ts` exports an
  `EwsCrypto` class with `encrypt(string)` / `decrypt(string)`, AES-256-GCM
  against `MAIL_CRED_KEY`, with no fallback key. Connector secrets reuse it
  rather than introducing a second key or scheme. The class moves to
  `apps/api/src/common/crypto/secret-crypto.ts` as `SecretCrypto`, with
  `EwsCrypto` left as a thin subclass re-export so no EWS code or spec changes.
- **Two deploy targets.** `10.10.94.154` (host systemd) and `10.10.94.155`
  (docker TLS edge fronting host systemd, domain-bound `test1.risa.gov.rw`).
  Anything requiring an nginx change on `.155` is out of budget, which is why
  the admin UI lives in the existing Next app rather than a second one.
- **The memory provider** stays gated on `MAIL_PROVIDER_MEMORY`. The gate moves
  into its connector definition; its behaviour does not change.

## Approaches

Three were considered, on the axis of where the connector contract lives.

**1 — Registry beside the resolver.** A `ConnectorRegistry` holds a definition
per provider (metadata, capability matrix, config field schema, secret fields,
validate, health check). `MailProviderResolver` keeps its existing switch
statement; the registry is purely the descriptive layer the admin screen reads.
Roughly six hours, leaving slack. Rejected: two places would declare the
provider list, which is precisely the drift the registry is supposed to end.

**2 — Registry owns the resolver.** The same definitions, but each one names its
`MailProvider` instance, and `forUser()` is implemented over the registry
instead of a switch. `forUser()`'s signature is unchanged, so no feature service
is touched. One place declares a connector. Roughly seven hours.

**3 — Option 2 plus the operational layer.** Adds connector health history,
per-institution capability overrides, and timeout/retry policy read from stored
configuration by the transports. Roughly ten hours with no slack.

**Chosen: 2, with 3's pieces staged in a deliberate order.** The health check
and capability overrides land early because they are what an administrator
actually uses while onboarding a server. Health *history* and policy wiring land
last, so that if an hour goes badly we drop a whole feature rather than ship a
half-wired one.

Bruce chose a separate platform-administrator table over a role column on
`User`, because a brand-new installation has no institutions and therefore no
mailbox an administrator could sign in with. That bootstrap case is the whole
reason the administrator's identity is independent of any mail server.

## Design

### Administrator identity

Two new tables, deliberately parallel to the existing `User`/`Session` pair
rather than clever:

```
AdminUser     id, email @unique, passwordHash, displayName, isActive,
              lastLoginAt, createdAt, updatedAt
AdminSession  id, adminUserId → AdminUser, token @unique, expiresAt,
              lastSeenAt, ip, userAgent
```

`passwordHash` uses **scrypt from `node:crypto`**, not bcrypt. There is no
bcrypt or argon2 in `apps/api/package.json` today, and both are native modules —
on the offline VMs, adding one means rebuilding `node_modules` against the
target's OpenSSL, which is exactly the class of problem that has bitten this
project before with Prisma. scrypt is built in, needs no install, and is a
correct password hash. Stored format is
`scrypt$<N>$<r>$<p>$<salt-b64>$<hash-b64>` with N=16384, r=8, p=1 and a 16-byte
random salt, compared with `timingSafeEqual`. The parameters live in the stored
string so they can be raised later without invalidating existing hashes.

The first administrator is created by a CLI seeding command reading email and
password from argv or prompt — not by a migration, so credentials never land in
git or in the migration history. It has to run **on** each VM, where only
production dependencies are installed and `ts-node` is a devDependency, so it
compiles into `dist/` and is invoked as `node dist/scripts/admin-create.js`.
A `pnpm --filter api admin:create` script wraps it for local use.

Admin tokens are JWTs signed with the existing `JWT_SECRET` but carrying
`aud: 'admin'` and `sub: 'admin:<id>'`. `AdminJwtStrategy` rejects any token
without that audience; `JwtStrategy` rejects any token that has it. That is what
keeps an administrator's token out of `/mail` and a user's token out of
`/admin`, and it is the one piece of this design that must have a direct test
in both directions.

Admin sessions expire in 8 hours — shorter than user sessions, because this
token can reconfigure the platform.

### Institution, extended

`provider` is **not renamed**. It is already the branch key in `User.provider`,
`MailProviderResolver.forUser()`, the login flow and several specs; renaming it
would be a large diff for no gain. It becomes the connector key.

New columns:

```
config              Json    @default("{}")   // connector-declared, non-secret
secrets             String?                  // AES-256-GCM blob of a JSON object
capabilityOverrides Json    @default("{}")   // partial MailProviderCapabilities
policy              Json    @default("{}")   // RESERVED, unused (see amendment)
lastHealthOk        Boolean?
lastHealthAt        DateTime?
createdByAdminId    String?
updatedByAdminId    String?
```

The migration backfills `config` from the existing columns so that no row
depends on a manual follow-up: a `zimbra` row gets `{"host": <host>}`, an `ews`
row gets `{"host": <host>, "ntlmDomain": <ewsDomain>}`. `host` and `ewsDomain`
stay as columns for this release and are written in lockstep with `config`,
because `InstitutionRegistry` and `AuthService` read them today; collapsing them
into `config` is a follow-up, not part of this work.

```
ConnectorHealth  id, institutionId → Institution, ok, latencyMs, message,
                 checkedAt, checkedByAdminId
                 @@index([institutionId, checkedAt])
```

### The connector registry

```ts
type FieldType = 'text' | 'host' | 'password' | 'boolean' | 'number' | 'select';

interface ConnectorField {
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  secret?: boolean;        // stored in `secrets`, never returned
  help?: string;
  placeholder?: string;
  options?: Array<{ value: string; label: string }>;
  default?: string | number | boolean;
}

interface ConnectorDefinition {
  key: string;                          // 'zimbra' | 'ews' | 'memory'
  label: string;                        // 'Zimbra'
  description: string;
  capabilities: MailProviderCapabilities;
  fields: ConnectorField[];
  /** The live MailProvider for this connector. */
  provider(): MailProvider;
  /** Canonicalize before storing: strip scheme, lowercase host, trim. */
  normalize(config: Record<string, unknown>): Record<string, unknown>;
  /** Field-level errors, empty when valid. */
  validate(config: Record<string, unknown>): Array<{ field: string; message: string }>;
  /** Live authenticate against the server with a probe mailbox. */
  testConnection(
    config: Record<string, unknown>,
    secrets: Record<string, string>,
    probe: { email: string; password: string },
  ): Promise<{ ok: boolean; latencyMs: number; message: string }>;
  /** Registration gate — memory's MAIL_PROVIDER_MEMORY check lives here. */
  available(): boolean;
}
```

`ConnectorRegistry` is a Nest provider holding the definitions.
`MailProviderResolver.forUser(user)` becomes a registry lookup that throws the
same `BadRequestException` with the same message when the key is unknown or the
definition is unavailable, so `AuthService`'s login-gate behaviour and its error
re-wrapping are unchanged. `evictSession` and `zimbra()` stay on the resolver —
they are transport lifecycle and Zimbra-only escape hatches respectively, not
part of the connector contract.

**Zimbra fields:** host (required), tlsRejectUnauthorized (boolean, default
true), timeoutMs (number, default 30000).
**Exchange fields:** host (required), ntlmDomain (text, required, help: the
NetBIOS domain, not the DNS one), ewsPath (text, default `/EWS/Exchange.asmx`),
tlsRejectUnauthorized, timeoutMs.

Capabilities are the definition's declared matrix merged with the institution's
`capabilityOverrides`, so an administrator can only ever turn something off that
the connector claims, never turn on something it cannot do. That merge direction
is a correctness requirement, not a preference.

### Institution identity and mutability

`Institution.id` has no `@default` and is user-visible and load-bearing: the
legacy login path still accepts it as `LoginDto.institution`, it is stamped into
`User.institutionId`, it rides inside the 2FA challenge token, and `'memory'` is
a hard-coded magic id in `InstitutionRegistry`. **My call:** the administrator
types a slug, pre-filled by slugifying the label, constrained to
`^[a-z0-9][a-z0-9-]{1,38}$`, checked for uniqueness on blur. It is **immutable
after create** — editing it would orphan every `User.institutionId` — and the
edit screen renders it as read-only text, not a disabled input, so it does not
look like something that failed to load.

**`provider` is also immutable after create.** Changing an institution from
`zimbra` to `ews` invalidates the whole `config` shape and leaves every existing
user carrying a `provider` column and an `authToken` written for the old
backend. `PATCH` rejects a `provider` change with a message telling the
administrator to create a new institution and disable the old one. The edit form
shows the connector as a fixed label.

### How configuration reaches a live request

This is the one piece of plumbing the registry needs beyond the admin screen,
and the design deliberately avoids two tempting shapes. `forUser()` does **not**
gain an institution argument — that would change ~20 call sites across
mail/calendar/tasks/settings and break the "no feature service is touched"
promise. And `buildMailSession` does **not** do a Prisma read per request — it
is the hottest path in the app.

Instead `ConnectorRegistry` holds an in-memory institution cache keyed by id,
with a **30-second TTL**, read by `buildMailSession` via `user.institutionId`
and merged into the `MailSession` as a `connector` field carrying the resolved
config and capability matrix (connection policy rides inside `config`). An admin save invalidates the local
process's entry immediately; the TTL is what bounds staleness on the *other* VM,
since there is no cross-process bus and building one is out of budget. So: a
changed timeout or TLS setting takes effect for already-signed-in users within
30 seconds, with no re-login. An institution missing from the cache (deleted
row, null `institutionId`) falls back to the connector's declared defaults
rather than failing the request.

### Session revocation

Disabling and editing are deliberately asymmetric, because they mean different
things:

- **Disabling revokes.** It deletes that institution's `Session` rows and clears
  `User.authToken` for its users. The screen shows the live-session count and
  requires confirmation first. Disable is the delete here, and a delete that
  leaves a ministry signed in is not a delete.
- **Editing does not revoke.** A host, label, domain or policy change leaves
  sessions alone; they pick up the new configuration through the cache above.
  An administrator fixing a typo must not log anyone out.

This resolves the tension the reviewer flagged between "never take a working
institution offline" and "disabling is the delete": the anti-goal is about
*accidental* breakage from editing, which is now impossible, while disabling is
an explicit, confirmed, counted action.

### Capabilities

The matrix today has five flags — `signatures`, `identities`, `serverPrefs`,
`changePassword`, `twoFactor`. This work adds five more covering every place the
two backends actually diverge: `structuredSearch`, `galSearch`, `freeBusy`,
`attachmentUpload`, `inviteReply`.

Two rules that are correctness requirements, not preferences:

1. **The merge is one-directional.** Effective capability =
   `definition.capabilities[k] && (overrides[k] ?? true)`. An administrator can
   only ever turn off something the connector claims, never turn on something it
   cannot do.
2. **Enforcement is server-side.** Hiding a control in the UI is not enforcement.
   A disabled capability makes the corresponding service method throw
   `CapabilityNotSupportedError` → 400, with one exception: `structuredSearch`
   **falls back** to `searchMessages` rather than erroring, because a search box
   that returns worse results beats a search box that returns an error.

`apps/web/app/(app)/settings/capabilities.ts` resolves an *absent* flag to
`true`, so every new key is on-by-default in a client that predates it. That is
the correct default for a rollout, but it means the server must be the gate —
see rule 2.

### Connection testing

`POST /admin/institutions/test` takes an unsaved configuration plus a probe
mailbox (email and password typed into the form) and calls the definition's
`testConnection`. The probe credentials are used for one authenticate call and
are never persisted, never logged, and never echoed back.

The response is `{ ok, latencyMs, message }` where `message` is mapped from the
provider error, because telling an administrator "it failed" is useless when the
likely cause is that they typed the DNS domain where the NetBIOS one goes. Four
messages are produced — unreachable host, TLS failure, NTLM domain, bad
credentials — but the last two are **not fully separable on Exchange**: a wrong
password returns the same NTLM challenge as a wrong domain. The honest message
names the domain as the most likely cause and then asks the administrator to
re-check the password. That is a provider limitation, not an implementation
shortcut. (Corrected 2026-11-18 during implementation; the original text
overclaimed four cleanly distinguishable classes.)

The probe deliberately does **not** call the provider's `authenticate()`. That
method drops `err.code` and the `WWW-Authenticate` challenge header, ignores the
configured TLS and timeout settings, and reuses `EwsTransport`'s cached
per-mailbox agent — so it cannot produce the diagnosis above. The probe runs its
own request over a throwaway agent instead, and the request builders are shared
with the real login path so the two can never silently diverge.

`testConnection` builds its own throwaway `https.Agent` and discards it
afterwards. `EwsTransport` caches an authenticated agent per mailbox email, and
a probe must never leave an authenticated socket behind for a real session to
reuse.

**Health is checked only when asked.** There is no background poller and no
saved probe mailbox — storing one would contradict the rule above. `lastHealthOk`
and `lastHealthAt` are written by the save-time test and the explicit re-check
button, and the list page renders "checked 3 days ago" rather than a bare green
tick, because a green tick for a server that died last week is worse than
showing nothing.

A save of an **existing, enabled** institution whose configuration changed
requires either a passing test in that session or an explicit "save without
testing" confirmation. Creating a new institution always requires a passing
test — a new row that nobody can log in through has no value.

### Admin API

All under `/admin`, all behind `AdminGuard`.

```
POST   /admin/auth/login              → token
POST   /admin/auth/logout
GET    /admin/auth/me
GET    /admin/connectors              → definitions, for form rendering
GET    /admin/institutions            → list, secrets as presence flags
POST   /admin/institutions
GET    /admin/institutions/:id
PATCH  /admin/institutions/:id
POST   /admin/institutions/:id/enabled
POST   /admin/institutions/test       → test an unsaved config
POST   /admin/institutions/:id/health → re-check a saved one
GET    /admin/institutions/:id/health → history
GET    /admin/audit                   → admin actions
```

There is no hard delete. Disabling is the delete, because `User` rows carry
`institutionId` and messages hang off users. Disabling an institution that has
live sessions returns the session count so the screen can warn before
confirming.

`emailDomain` is already `@unique`; a collision returns 409 with the colliding
institution's label rather than a Prisma error.

Every administrator write records an `AuditLog` row with a metadata diff that
**excludes secret fields by key** — the field schema says which keys are secret,
so the redaction is driven by the same declaration the form is.

`AuditLog.userId` is an FK to `users`, so an `AdminUser` id cannot go in it.
**My call:** the migration adds `adminUserId String?` with its own relation to
`admin_users`, and `AuditAction`'s closed union gains
`INSTITUTION_CREATED | INSTITUTION_UPDATED | INSTITUTION_ENABLED |
INSTITUTION_DISABLED | INSTITUTION_TESTED | ADMIN_LOGIN_SUCCESS |
ADMIN_LOGIN_FAILURE | ADMIN_LOGOUT`.

`GET /admin/audit` returns **only rows with a non-null `adminUserId`**. Handing
a servers-only administrator every end user's `LOGIN_SUCCESS`,
`LOGIN_FAILURE` and `PASSWORD_CHANGED` record would quietly contradict the "no
user administration" non-goal.

### Exchange availability

`MAIL_CRED_KEY` is optional today — `EwsModule`'s factory yields `null` without
it and a Zimbra-only box boots fine. It is **not currently set on either VM**,
so without handling this an administrator could create an Exchange institution
through the screen that nobody can ever log into, which would break this
document's headline promise for one of its two day-one connectors.

So `ConnectorDefinition.available()` is allowed to depend on DI state, not just
env: the Exchange definition returns false when the key is absent. An
unavailable connector still appears in the picker, greyed, with the reason
spelled out ("This server is missing MAIL_CRED_KEY — Exchange integrations
cannot be configured until it is set"), rather than vanishing, because a missing
option is a mystery and a disabled one with a reason is a work item.

**Setting `MAIL_CRED_KEY` on both VMs is an explicit step in the deploy
checklist**, not an assumption. It must be a distinct value from `JWT_SECRET`.

### Web

A new `(admin)` route group in the existing Next app:

```
app/(admin)/admin/login/page.tsx          sign in
app/(admin)/admin/page.tsx                institution list, health at a glance
app/(admin)/admin/institutions/new/page.tsx
app/(admin)/admin/institutions/[id]/page.tsx   edit, test, capabilities, policy
```

Its own Zustand `adminAuth` store under a distinct localStorage key, and its own
`lib/adminApi.ts` — the admin surface must not inherit the user `api` client's
token. It reuses the existing hydration-guard pattern and the shared `ui`
components, but not the app shell: no mail sidebar, no Ask launcher, no
notification alerts.

The form is rendered from the connector's field schema, so a new connector
produces a working form with no frontend change. Secret fields render as empty
password inputs labelled "set" or "not set"; leaving one blank on edit keeps the
stored value, and clearing it requires an explicit control.

### Order of work

Dependencies first, droppable last.

1. Schema, migration, backfill, admin seeding command.
2. In parallel: connector registry and resolver rewrite · admin auth and guards
   · web admin shell and login.
3. In parallel: Zimbra and Exchange definitions with `testConnection` · admin
   institution CRUD endpoints.
4. Dynamic form renderer, list page, detail page.
5. The institution cache in the registry, read by `buildMailSession`; capability
   overrides and policy enforced in the services and transports.
6. Health history table and its panel; deploy to both VMs (including
   `MAIL_CRED_KEY`), live smoke.

If the clock runs out, the health *history* table and panel are cut first — the
manual check and `lastHealthOk` survive, so the feature is whole, just without a
record of past checks. The capability enforcement in item 5 is cut second, and
only as a block: half-enforced capabilities are worse than none, because the UI
would promise a guarantee the server does not keep. Deploy is never cut.

## Left to the builder

- Exact visual treatment of the admin screens, within the existing design
  language. There is no mockup; match `settings/page.tsx`.
- Error copy wording, beyond the requirement that host, TLS, NTLM domain and
  credential failures be distinguishable.
- Whether the institution list paginates. It will hold tens of rows, not
  thousands.
- Test file placement, following the existing per-module `*.spec.ts` convention.
