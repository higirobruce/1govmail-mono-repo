# Deploy checklist: mail connector admin (2026-11-18)

Run by a human, once per VM, in order. Do `10.10.94.154` completely, then `10.10.94.155`.

| VM | Layout |
|----|--------|
| `10.10.94.154` | host systemd (api + web) |
| `10.10.94.155` | docker TLS edge fronting host systemd; domain-bound `test1.risa.gov.rw` |

On the VMs the app lives at `/opt/govmail/{api,web}`; the API env file is `/opt/govmail/api.env` (mode 600). Commands run from `/opt/govmail/api` unless stated otherwise. Services (systemd, all enabled): `govmail-postgres`, `govmail-api`, `govmail-web`. On `.155` the app itself is host systemd, so the steps are identical; only the browser URL uses `https://test1.risa.gov.rw`.

> **SSH gotcha for `10.10.94.154`.** Its sshd accepts your public key, but if your local key has a passphrase and is not in the agent, plain `sshpass ssh` **hangs forever** at "Server accepts key". An open port 22 plus a hang does not mean the VPN is down. **Always pass `-o PubkeyAuthentication=no` on `ssh` and `scp` to `.154`.** Both VMs are reached over the FortiClient VPN, whose "Disconnected" status is not reliable: probe port 22 instead (`nc -vz 10.10.94.154 22`).

## Release note: Exchange timeout becomes bounded

An Exchange institution saved through the admin screen now stores `timeoutMs: 30000`. EWS previously had **no** timeout at all, so calls that were unbounded, notably large attachment uploads and downloads, become bounded at 30 seconds once an administrator saves that institution. Zimbra is unaffected (its declared default is 15000, matching what it already used). If you expect very large attachment transfers on Exchange, **raise the timeout on that institution after onboarding it.**

## Before you deploy (once)

1. **Check the institution provider values.** On either VM:

   There is no `psql` on the VMs, so use the API's own `pg` driver (read-only):

   ```sh
   cd /opt/govmail/api
   set -a; . /opt/govmail/api.env; set +a
   node -e 'const {Client}=require("pg");const c=new Client({connectionString:process.env.DATABASE_URL});c.connect().then(()=>c.query("SELECT DISTINCT \"provider\" FROM \"institutions\"")).then(r=>{console.log(r.rows);return c.end()})'
   ```

   (Locally with `psql`: `SELECT DISTINCT "provider" FROM "institutions";`.)

   The migration's backfill fills `config` only for `zimbra` and `ews` rows. Any other value leaves an empty config. Expect only `zimbra` and `ews`. **If anything else appears, stop and ask before continuing.**

2. **Know what the release touches.** It changes the shared request builders and connection policy (timeout, TLS) on the Zimbra and EWS transports, which every normal user login goes through. That is why step 7 is the most important check.

## Per VM

### 1. Apply the migration

**Never run `prisma migrate dev`**: it offers to drop hand-created indexes that are not in `schema.prisma` (`attachment_embeddings_embedding_hnsw`, `documents_orgVisible_idx`), which is destructive.

**Do not use `prisma db execute --file`.** It is not supported in this Prisma version and silently applies nothing, so it looks like success.

**There is no `psql` client on either VM** (they run an embedded PostgreSQL 16.4 without one), so the `psql` recipe below does not work there. On the VMs:

```sh
cd /opt/govmail/api
set -a; . /opt/govmail/api.env; set +a
npx prisma migrate deploy
npx prisma migrate status
```

`migrate deploy` applies pending migrations from the committed `migrations/` directory with no drift detection, so it will not offer to drop the hand-created indexes. `migrate status` should report the schema is up to date.

*Local development only (a machine that has `psql`):*

```sh
psql "$DATABASE_URL" -1 -f prisma/migrations/20261118090000_connector_admin/migration.sql
npx prisma migrate resolve --applied 20261118090000_connector_admin
npx prisma generate
```

### 2. Set `MAIL_CRED_KEY`

Required. Set it in `/opt/govmail/api.env` (keep mode 600) to a value **distinct from `JWT_SECRET`**:

```sh
openssl rand -hex 32
```

**Without it the Exchange connector reports itself unavailable and is greyed out in the admin screen.** A Zimbra-only box still boots and works, but no Exchange institution can be onboarded. Do not skip this, and do not reuse `JWT_SECRET`. Keep the value out of shell history and tickets.

If the box already has `MAIL_CRED_KEY` (Exchange mailboxes in use), leave it unchanged: changing it makes already-stored Exchange credentials unreadable.

### 3. Restart the API

```sh
sudo systemctl restart govmail-api govmail-web
sudo systemctl status govmail-api govmail-web --no-pager
```

Confirm both are `active (running)` and `journalctl -u govmail-api -n 50 --no-pager` shows no boot error.

### 4. Create the first administrator

```sh
cd /opt/govmail/api
node dist/src/scripts/admin-create.js <email> <password>
```

Use real credentials. **Never reuse a test password.** The password is passed in argv, so it is visible in `ps` and shell history. Either clear the shell history afterwards (`history -c`, and remove the line from `~/.bash_history`), or use a disposable password and rotate it after first sign-in.

### 5. Sign in at `/admin`

`http://10.10.94.154/admin` on `.154`; `https://test1.risa.gov.rw/admin` on `.155` (the `/admin` path on whatever origin serves the web app). Confirm the existing institutions (RISA and MINAFFET) are listed and that opening each shows its backfilled config (host, and NetBIOS domain for Exchange).

### 6. Run a connection test against RISA

Open RISA, use a **real** mailbox on that server, and run the connection test. It should report success with a latency and add a row to "Check history".

Then **deliberately run it again with a WRONG password** and read the returned message. **It must not contain the password you typed.** The scrub is proven in tests only against a hostile stub; the real Zimbra and EWS `testConnection` messages have never been checked against a live server, so this is the first real proof. If the message echoes the password, stop, do not use the screen further, and report it.

Do not save any event or test with real attendees as part of this smoke.

### 7. Confirm a normal user login still works

The most important check. In a private window, sign in to the **main app** (not `/admin`) as an ordinary user of RISA, and confirm the inbox loads. Repeat with a MINAFFET (Exchange) user if one is available. If either fails, roll back (below) before doing anything else.

## Rollback

The migration is purely additive (new tables and nullable or defaulted columns), so rolling back the application code to the previous build leaves the schema harmless; no down-migration is needed. Redeploy the previous build and restart the API. To undo only the admin account, delete that row from `admin_users`.
