# Deploy checklist: mail connector admin (2026-11-18)

Run by a human, once per VM, in order. Do `10.10.94.154` completely, then `10.10.94.155`.

| VM | Layout |
|----|--------|
| `10.10.94.154` | host systemd (api + web) |
| `10.10.94.155` | docker TLS edge fronting host systemd; domain-bound `test1.risa.gov.rw` |

Commands below run from the API directory on the VM (`apps/api` of the deployed tree) unless stated otherwise. On `.155` the app itself is host systemd, so the steps are identical; only the browser URL uses `https://test1.risa.gov.rw`.

## Before you deploy (once)

1. **Check the institution provider values.** On either VM:

   ```sh
   psql "$DATABASE_URL" -c 'SELECT DISTINCT "provider" FROM "institutions";'
   ```

   The migration's backfill fills `config` only for `zimbra` and `ews` rows. Any other value leaves an empty config. Expect only `zimbra` and `ews`. **If anything else appears, stop and ask before continuing.**

2. **Know what the release touches.** It changes the shared request builders and connection policy (timeout, TLS) on the Zimbra and EWS transports, which every normal user login goes through. That is why step 7 is the most important check.

## Per VM

### 1. Apply the migration

Migrations here are hand-authored. **Never run `prisma migrate dev`**: it offers to drop hand-created indexes that are not in `schema.prisma` (`attachment_embeddings_embedding_hnsw`, `documents_orgVisible_idx`), which is destructive.

**Do not use `prisma db execute --file`.** It is not supported in this Prisma version and silently applies nothing, so it looks like success.

```sh
psql "$DATABASE_URL" -1 -f prisma/migrations/20261118090000_connector_admin/migration.sql
npx prisma migrate resolve --applied 20261118090000_connector_admin
npx prisma generate
```

`-1` runs the file in one transaction, so a failure leaves nothing half-applied. Check it:

```sh
psql "$DATABASE_URL" -c '\d connector_health'
npx prisma migrate status
```

### 2. Set `MAIL_CRED_KEY`

Required. Set it in the API's environment file to a value **distinct from `JWT_SECRET`**:

```sh
openssl rand -hex 32
```

**Without it the Exchange connector reports itself unavailable and is greyed out in the admin screen.** A Zimbra-only box still boots and works, but no Exchange institution can be onboarded. Do not skip this, and do not reuse `JWT_SECRET`. Keep the value out of shell history and tickets.

If the box already has `MAIL_CRED_KEY` (Exchange mailboxes in use), leave it unchanged: changing it makes already-stored Exchange credentials unreadable.

### 3. Restart the API

```sh
sudo systemctl restart <api-service-name>
sudo systemctl status <api-service-name> --no-pager
```

Find the unit name with `systemctl list-units --type=service | grep -i -E '1gov|mail|api'` (the name is not recorded in this repo, so confirm it rather than guess). Confirm it is `active (running)` and the log shows no boot error.

### 4. Create the first administrator

```sh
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
