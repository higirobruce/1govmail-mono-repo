# Deploy checklist: mail connector admin (2026-11-18)

Run by a human, once per VM, in order. Do `10.10.94.154` completely, then `10.10.94.155`.

**Stop rule: if step 7 (normal user login) fails on `.154`, stop. Do not proceed to `.155`.** Roll `.154` back first. If step 7 fails on `.155`, `.155` must be rolled back too (it is not left running the new build because `.154` passed).

| VM | Layout |
|----|--------|
| `10.10.94.154` | host systemd (api + web) |
| `10.10.94.155` | docker TLS edge (https-portal + nginx) fronting host systemd; domain-bound `test1.risa.gov.rw` |

On both VMs the app lives at `/opt/govmail/{api,web}`; the API env file is `/opt/govmail/api.env` (mode 600). Services (systemd, all enabled): `govmail-postgres`, `govmail-api`, `govmail-web`. Commands run from `/opt/govmail/api` unless stated otherwise. **There is no `psql` client on either VM** (embedded PostgreSQL 16.4).

> **SSH gotcha for `10.10.94.154`.** Its sshd accepts your public key, but if your local key has a passphrase and is not in the agent, plain `sshpass ssh` **hangs forever** at "Server accepts key". An open port 22 plus a hang does not mean the VPN is down. **Always pass `-o PubkeyAuthentication=no` on `ssh` and `scp` to `.154`.** Both VMs are reached over the FortiClient VPN, whose "Disconnected" status is not reliable: probe port 22 instead (`nc -vz 10.10.94.154 22`).

## Release notes (read before deploying)

- **Exchange timeout becomes bounded.** An Exchange institution saved through the admin screen now stores `timeoutMs: 30000`. EWS previously had **no** timeout, so calls that were unbounded, notably large attachment uploads and downloads, become bounded at 30 seconds once an administrator saves that institution. Zimbra is unaffected (its declared default is 15000, matching what it already used). If you expect very large attachment transfers on Exchange, **raise the timeout on that institution after onboarding it.**
- **This release touches the live login path for every user** (shared request builders, connection policy on the transports). That is why step 7 is the most important check.
- **Check history is not monitoring.** A row is recorded only when an administrator runs a test on a saved institution. Nothing polls in the background.

## Per VM

### 0. Preconditions: the build is on the box, and the data is what the migration expects

These VMs are offline; the new build must already have been shipped by the usual offline ship process (see the VM deployment notes). Confirm, on this VM:

```sh
cd /opt/govmail/api
ls prisma/migrations/20261118090000_connector_admin/migration.sql
ls dist/src/scripts/admin-create.js
```

Both must exist. **If either is missing, stop: the build was not shipped.** Also confirm the new web build is in place (`ls -ld /opt/govmail/web` and that its modification time is from this ship).

Then check the institution provider values **on this VM** (each VM has its own database, so the data differs). The migration's backfill fills `config` only for `zimbra` and `ews` rows; any other value leaves an empty config. Read-only, using the API's own `pg` driver:

```sh
cd /opt/govmail/api
set -a; . /opt/govmail/api.env; set +a
node -e 'const {Client}=require("pg");const c=new Client({connectionString:process.env.DATABASE_URL});c.connect().then(()=>c.query("SELECT DISTINCT \"provider\" FROM \"institutions\"")).then(r=>{console.log(r.rows);return c.end()})'
```

Expected: only `zimbra` and/or `ews`. **If anything else appears, stop and ask before continuing.**

### 1. Apply the migration

**Never run `prisma migrate dev`**: it offers to drop hand-created indexes that are not in `schema.prisma` (`attachment_embeddings_embedding_hnsw`, `documents_orgVisible_idx`), which is destructive.

**Do not use `prisma db execute --file`.** It is not supported in this Prisma version and silently applies nothing, so it looks like success.

```sh
cd /opt/govmail/api
set -a; . /opt/govmail/api.env; set +a
npx prisma migrate deploy
npx prisma migrate status
```

`migrate deploy` applies pending migrations from the committed `migrations/` directory with no drift detection, so it will not offer to drop the hand-created indexes.

**Success looks like:** `migrate deploy` lists `20261118090000_connector_admin` under "The following migration(s) have been applied" and ends with "All migrations have been successfully applied." `migrate status` ends with "Database schema is up to date!". Any error, or "No pending migrations" when you expected this one, means stop and investigate.

*Local development only (a machine that has `psql`):* `psql "$DATABASE_URL" -1 -f prisma/migrations/20261118090000_connector_admin/migration.sql`, then `npx prisma migrate resolve --applied 20261118090000_connector_admin`, then `npx prisma generate`.

### 2. Set `MAIL_CRED_KEY`

Required. **Without it the Exchange connector reports itself unavailable and is greyed out in the admin screen.** A Zimbra-only box still boots and works, but no Exchange institution can be onboarded. Do not skip this, and do not reuse `JWT_SECRET`.

If `/opt/govmail/api.env` already has a `MAIL_CRED_KEY=` line (Exchange mailboxes in use), **leave it unchanged**: changing it makes already-stored Exchange credentials unreadable. Skip to the check below.

Otherwise append a fresh key without it ever appearing on screen or in shell history (the key is generated and written inside one command):

```sh
printf 'MAIL_CRED_KEY=%s\n' "$(openssl rand -hex 32)" | sudo tee -a /opt/govmail/api.env > /dev/null
sudo chmod 600 /opt/govmail/api.env
```

Check it took, and that it is distinct from `JWT_SECRET`:

```sh
grep -c '^MAIL_CRED_KEY=' /opt/govmail/api.env     # must print 1
a=$(grep '^MAIL_CRED_KEY=' /opt/govmail/api.env | cut -d= -f2-)
b=$(grep '^JWT_SECRET=' /opt/govmail/api.env | cut -d= -f2-)
[ -n "$a" ] && [ "$a" != "$b" ] && echo "distinct" || echo "PROBLEM: empty or equal to JWT_SECRET"
```

Must print `1` then `distinct`. (If the `grep -c` prints 2, you have a duplicate line: remove one.) Step 5 gives the observable proof that the API picked it up.

### 3. Restart the API and web (brief downtime)

This restarts **both** services, so users see a short outage.

```sh
sudo systemctl restart govmail-api govmail-web
sudo systemctl status govmail-api govmail-web --no-pager
journalctl -u govmail-api -n 50 --no-pager
```

**Success looks like:** both `active (running)` and no boot error in the log.

### 4. Create the first administrator

Use real credentials, at least 12 characters. **Never reuse a test password.** The password is passed in argv, so it is visible in `ps` and shell history. Start the command line with a **leading space** (so a shell with `HISTCONTROL=ignorespace` skips it), and **rotate the password after first sign-in** regardless; do not rely on `history -c`.

```sh
cd /opt/govmail/api
set -a; . /opt/govmail/api.env; set +a
 node dist/src/scripts/admin-create.js <email> <password>
```

(The env must be sourced: without `DATABASE_URL` the script exits with "DATABASE_URL is not set." and a fresh shell has none.)

**Success looks like:** it prints `Administrator ready: <email>` and exits 0. Re-running with the same email updates that administrator rather than creating a second.

### 5. Sign in at `/admin`

- `.154`: `http://10.10.94.154/admin`
- `.155`: `https://test1.risa.gov.rw/admin` (the docker TLS edge serves this; the app behind it is host systemd).

For `.155`, first confirm the edge actually serves `/admin` through the domain, from your machine on the VPN:

```sh
curl -sS -o /dev/null -w '%{http_code}\n' https://test1.risa.gov.rw/admin
```

Expect `200` (or a redirect to the admin login). A `502`/`504` means the edge cannot reach the host app: check `govmail-web` is running, then the docker edge containers. A certificate or connection error means the domain or edge is the problem, not this release.

Sign in, then confirm:

- The existing institutions (RISA and MINAFFET) are listed, and opening each shows its backfilled config (host, and NetBIOS domain for Exchange).
- **Exchange is available, not greyed out.** On "New institution", the Exchange option is selectable. If it is greyed with a reason, `MAIL_CRED_KEY` did not take effect: recheck step 2 and that step 3 restarted the API.

### 6. Run connection tests

**What records a history row.** Only a test run from the **detail page of a saved institution, with its connection settings unchanged**, records a row in "Check history". Click **Test connection** there. A test run from the unsaved "New institution" form, or after you have edited connection settings, persists nothing and adds no row. Do not read a missing row after those as a bug.

> **WARNING: account lockout.** Zimbra and Active Directory lockout policies can disable a real person's account after a few failed attempts. For the wrong-password check, use a **designated test mailbox only, never a real user's**, and make **exactly one** wrong attempt.

The test mailbox is designated by the institution's mail administrator (RISA IT for RISA, the MINAFFET mail administrator for MINAFFET), not chosen by whoever runs this checklist; if the institution has none, ask them to create one, and if they cannot, skip the wrong-password half (step 6b) rather than using a real person's mailbox, and record that it was skipped.

a. Open RISA. Enter a **designated test mailbox** with its correct password and click **Test connection**. Expect success, a latency, and a new row in "Check history" (Passed).

b. Click **Test connection** once more with the same mailbox and a **long, distinctive wrong password** (for example `WRONG-PROBE-9f3k2-zebra-quartz-7731`). Exactly one attempt. The returned message **must not contain that password**, and **neither must the new Failed row in "Check history"**: that row is stored and displayed, so it is the likelier leak. The scrub is proven in tests only against a hostile stub; the real Zimbra and EWS messages have never been checked against a live server, so this is the first real proof. If either shows any part of the password, stop, do not use the screen further, and report it.

### 7. Confirm a normal user login still works

The most important check. In a private window, sign in to the **main app** (not `/admin`) as an ordinary user of RISA, and confirm the inbox loads. Repeat with a MINAFFET (Exchange) user if one is available. **If either fails, roll back (below) before doing anything else, and do not proceed to the other VM.**

## Rollback

The migration is purely additive (new tables and nullable or defaulted columns), so rolling back the application code leaves the schema harmless; no down-migration is needed.

1. Ship the previous build back using the same offline ship process used to deliver this one (the previous `api` and `web` trees into `/opt/govmail/{api,web}`).
2. Restart: `sudo systemctl restart govmail-api govmail-web`, then check status as in step 3.
3. Re-run step 7 to confirm normal login is restored.
4. Optionally remove the administrator account (no `psql` on the VMs, so use the `pg` driver):

   ```sh
   cd /opt/govmail/api
   set -a; . /opt/govmail/api.env; set +a
   node -e 'const {Client}=require("pg");const c=new Client({connectionString:process.env.DATABASE_URL});c.connect().then(()=>c.query("DELETE FROM admin_users WHERE email=$1",[process.argv[1]])).then(r=>{console.log("deleted",r.rowCount);return c.end()})' '<email>'
   ```

   Expect `deleted 1`. Leaving it is harmless: the admin tables are unused by the old code.
