# Moving the database: Neon → Aiven

_For the Nearby backend (Postgres). Windows `cmd.exe` — one command per line._

**Aiven is a managed Postgres provider, the same category of product as Neon.**
It is not a Google service — Google's equivalent is **Cloud SQL**, and Azure's is
**Azure Database for PostgreSQL**. If someone asks "so we moved to Google?", the
answer is no: we moved to Aiven, who run Postgres for us on their own
infrastructure.

The backend only ever sees one thing: the `DATABASE_URL` environment variable.
Nothing in the code knows whether that points at Neon or Aiven, so this is a data
copy plus one env change. **No code changes.**

---

## 0. Why this is worth doing properly

Two things bite people who rush this:

1. **Neon's "Connect" button gives you a pooled host** (`...-pooler...`).
   `pg_dump` through that pooler can hang or time out. Always use the **direct**
   host.
2. **Postgres major versions must not go backwards.** `pg_dump` from 16 into a 15
   server fails with errors that do not mention versions at all.

Both are checked below before a single row moves.

---

## 1. Install the Postgres tools on Windows

You need `pg_dump`, `pg_restore` and `psql` — none ship with Windows.

1. Download the installer from **enterprisedb.com/downloads/postgres-postgresql-downloads**
2. Run it. You only need **Command Line Tools** (untick the server if you like).
3. It installs to `C:\Program Files\PostgreSQL\17\bin` (your version number may
   differ) and does **not** add it to your PATH.

Add it for the current window:

```
set "PATH=%PATH%;C:\Program Files\PostgreSQL\17\bin"
```

Confirm:

```
pg_dump --version
psql --version
```

Both must print a version. If they say "not recognized", the PATH line did not
run in this window — run it again in the same window you will use for everything
below. (A new `cmd` window forgets it; this is the single most common reason a
command "doesn't exist".)

**`pg_dump` and `pg_restore` must be the SAME major version as the server, or
newer.** They refuse to go the other way:

```
pg_dump: error: server version: 18.7; pg_dump version: 17.12
pg_dump: aborting because of server version mismatch
```

`psql` connects to anything, which is what makes this confusing: the version
check passes, `select version()` works, and the dump dies. So check the server
first (step 4) and match it. If the server is 18.x, install the **PostgreSQL 18**
client tools and put *that* bin directory on PATH:

```
set "PATH=%PATH%;C:\Program Files\PostgreSQL\18\bin"
pg_dump --version
```

> The same installer includes **pgAdmin**, which can do steps 4 and 5 with
> right-click → *Backup* / *Restore* in custom format. That works. The commands
> below are here because they are repeatable and you can see exactly what ran.

---

## 2. Neon console — copy the direct connection string

1. Sign in at **console.neon.tech**.
2. Pick the Nearby project.
3. **Connect** → select the branch and database (`neondb` or similar).
4. In the connection string, if the host contains `-pooler`, switch the toggle to
   the **direct** connection, or edit the host to remove `-pooler`.
5. Copy the whole string. It looks like:

```
postgresql://neondb_owner:PASSWORD@ep-cool-name-123456.us-east-2.aws.neon.tech/neondb?sslmode=require
```

While you are here, check the database size — it has to fit into Aiven's free 1 GB:

```
set "NEON_URL=postgresql://neondb_owner:PASSWORD@HOST/neondb?sslmode=require"
psql "%NEON_URL%" -c "select pg_size_pretty(pg_database_size(current_database())) as size;"
```

---

## 3. Aiven console — create the service

1. Sign in at **console.aiven.io** (no card required for the free plan).
2. **Create service** → **PostgreSQL** → plan **Free**.
3. **Note the version it gives you — you probably cannot choose it.**

   On the free plan the PostgreSQL major version and the cloud region are picked
   for you. That used to be a problem: the schema needed **PostGIS**, and Aiven
   does not publish the PostGIS family for PostgreSQL 18 (which is what the free
   plan hands out), so migrations died with:

   ```
   Migration failed: type "geography" does not exist
   ```

   **That dependency has been removed.** The geography column is gone and the
   radar computes distance with haversine over `latitude`/`longitude`, so the
   schema now installs on any Postgres with **no extensions at all** — verified
   against a Postgres with no extensions available: 18/18 migrations, 39 tables.

   If you are running an older copy of this repository and see that error, update
   the backend files rather than fighting the database.
4. Note the **Service state**: wait for `RUNNING`.
5. On the service page → **Overview** → **Connection information** → copy the
   **Service URI**:

```
postgres://avnadmin:PASSWORD@pg-xxxxxxx-nearby.aivencloud.com:12345/defaultdb?sslmode=require
```

Keep `?sslmode=require`. Aiven refuses unencrypted connections, and the backend
enforces TLS on any non-local host anyway.

**Read the region from this page and write it down.** The free plan does not let
you choose the cloud or region, so you cannot "just put it in Ohio" — you find
out where Aiven put it and then match Render to it (`ohio` = AWS us-east-2,
`virginia` = us-east-1, `frankfurt` = eu-central-1).

Free-plan limits that matter for Nearby ([Aiven docs](https://aiven.io/docs/products/postgresql/concepts/pg-free-tier)):

| Limit | Consequence |
|---|---|
| 1 GB disk | Plenty for launch: photos live in Cloudinary, so the database holds text and rows |
| 1 CPU, 1 GB RAM | Fine at our size |
| **20 connections max, no connection pooler** | Keep the API at one instance. The backend's pool defaults to 10 — under the cap, and two instances would not be |
| Powers off after long inactivity | A pinger on `/health/db` keeps it awake (see the final section of `DEPLOY.md`) |
| Cannot pick cloud/region | Match Render to wherever Aiven placed it |

Set the destination variable:

```
set "AIVEN_URL=postgres://avnadmin:PASSWORD@pg-xxxxxxx-nearby.aivencloud.com:12345/defaultdb?sslmode=require"
```

In `cmd`, wrap the value in quotes exactly as above (`set "NAME=value"`), or an
`&` inside a Neon URL will be read as a command separator.

---

## 3b. Does the Neon database actually contain our tables?

Ask this before dumping, because "connection works" and "there is something to
copy" are different questions, and an empty source produces a dump that restores
perfectly and leaves you with an empty app.

```
psql "%NEON_URL%" -c "select current_database(), current_schema(), current_user;"
psql "%NEON_URL%" -c "select table_schema, count(*) from information_schema.tables where table_schema not in ('pg_catalog','information_schema') group by 1 order by 1;"
```

- **A row per schema with real counts** → good, the tables are there. Note which
  schema they are in; if it is not `public`, the restore destination needs that
  schema too.
- **Zero rows** → you are connected to an empty database. Three usual reasons:

| Cause | How to confirm | What to do |
|---|---|---|
| Wrong branch (Neon keeps a branch per env) | Neon console → Branches; compare the host with the one in Render's `DATABASE_URL` | Re-copy the connection string from the branch the app really uses |
| Wrong database on the same branch | `\l` in `psql` | Pick the database name the app's URL ends in |
| The app was never migrated against it | Tables missing everywhere, database size ~7.5 MB (Neon's own overhead) | Nothing to migrate. Skip the dump and run `npm run db:migrate` against `%AIVEN_URL%` instead — see step 8 |

`pg_database_size` around 7.5 MB with no tables is the signature of a database
that has never held anything. That is not a problem, it just means the migration
is a fresh install rather than a copy.

---

**Password problems?** Do not hand-type it into the URL. Prefer
`npm run db:uri -- "<the whole Service URI>"` — a pasted URI cannot lose
characters the way a hidden prompt can. Or run
`npm run db:password`, paste the password alone, and the script encodes it,
collapses duplicate `DATABASE_URL` lines and tests the connection.

## 3c. If the source is empty — the fresh-install path

If step 3b returned zero rows, **there is no migration to perform**. Do not dump,
do not install a matching `pg_dump`, do not restore. Point the app at Aiven and
build the schema there:

```
cd C:\Users\Ezekiel\Downloads\my projects\nearby-backend
notepad .env
```

Set one line in `.env` (no quotes):

```
DATABASE_URL=postgres://avnadmin:PASSWORD@HOST:PORT/defaultdb?sslmode=require
```

Then, one command per line:

```
npm install
npm run db:check
npm run db:migrate
```

`db:check` must be all ticks before `db:migrate` is worth running. When the
migration finishes, expect it to report **18 migrations** and then the schema as
ready.

Prove it from the outside:

```
psql "%AIVEN_URL%" -c "select count(*) from information_schema.tables where table_schema = 'public';"
```

You are looking for roughly 40 — our 39 tables plus Drizzle's own migration
ledger. Then start the API and check that the write path is real:

```
npm run start:dev
curl http://localhost:3000/health/db
```

**What "empty" means for users:** nothing is lost. Firebase holds the accounts;
the backend's `findOrCreateByFirebaseUid` creates the Postgres row the first time
someone signs in against the new database. What does *not* survive is anything
that only ever lived in the old database — posts, listings, messages, reports. If
you believed that data existed, it did not, and this is the moment to know that
rather than discover it after launch.

---

## 4. Prove both ends before moving data

```
psql "%NEON_URL%" -c "select version();"
psql "%AIVEN_URL%" -c "select version();"
```

Compare the numbers (e.g. `PostgreSQL 16.3`). **Aiven must be the same or
newer.** If Aiven is older, delete the service and create it again on a newer
Postgres version — do not try to force the dump.

```
psql "%NEON_URL%" -c "select count(*) from users;"
psql "%AIVEN_URL%" -c "select 1;"
```

Both must answer. If the second one fails, stop here: nothing below will work.

**Then stop writes.** Put the app in maintenance (or simply do this outside
business hours and tell people). Anything written between the dump and the
restore is lost. For this database the window is a few minutes.

---

## 5. Dump Neon

```
cd C:\Users\Ezekiel\Downloads\my projects\nearby-backend
pg_dump "%NEON_URL%" --format=custom --no-owner --no-acl --verbose --file=nearby.dump
```

- `--no-owner --no-acl` matter: Neon's role (`neondb_owner`) does not exist on
  Aiven, and without these flags the restore fails trying to assign ownership to
  a role that is not there.
- `--format=custom` is compressed, restores in parallel, and can be inspected
  without restoring.

Check the dump before trusting it:

```
dir nearby.dump
pg_restore --list nearby.dump > dump-contents.txt
type dump-contents.txt | find /c "TABLE DATA"
```

That count should be in the dozens, not 0. If Nearby uses PostGIS (a generated
geography column), confirm the extension travelled:

```
findstr /I postgis dump-contents.txt
```

---

## 6. Restore into Aiven

```
pg_restore --dbname="%AIVEN_URL%" --no-owner --no-acl --clean --if-exists --jobs=4 --verbose nearby.dump
```

- `--clean --if-exists` drops existing objects first, so re-running after a
  failure is safe. On a brand-new Aiven service there is nothing to drop.
- `--jobs=4` parallelises; the free plan has one CPU, so `--jobs=2` is equally
  fine.
- **Some messages are expected and harmless**: `role "neondb_owner" does not
  exist`, `extension "postgis" already exists`, `schema public already exists`.
  What is *not* fine is `ERROR: relation "users" does not exist` for one of our
  own tables — that means the restore failed partway. Re-run it.

If `pg_restore` fails outright with an SSL error, the URL lost its
`?sslmode=require`. Re-copy the Service URI.

---

## 7. Prove the copy is complete

Row counts are the check that catches a half-finished restore. On Windows the
easy way is to have Postgres write the counts for you, then compare two files.

Save this as `counts.sql` in the backend folder:

```sql
select table_schema || '.' || table_name as table_name,
       (xpath('/row/cnt/text()',
              query_to_xml('select count(*) as cnt from ' ||
                           quote_ident(table_schema) || '.' || quote_ident(table_name),
                           false, true, '')))[1]::text::bigint as rows
from information_schema.tables
where table_schema = 'public'
  and table_type = 'BASE TABLE'
order by 1;
```

Then:

```
psql "%NEON_URL%" -A -t -F "|" -f counts.sql > neon_counts.txt
psql "%AIVEN_URL%" -A -t -F "|" -f counts.sql > aiven_counts.txt
fc neon_counts.txt aiven_counts.txt
```

`fc` printing `FC: no differences encountered` is the result you want. Any line
it shows is a table whose rows did not arrive.

Then check the things a row count cannot see:

```
psql "%AIVEN_URL%" -c "\dx"
psql "%AIVEN_URL%" -c "select schemaname, relname, n_live_tup from pg_stat_user_tables order by 1,2;"
```

- `\dx` lists extensions. PostGIS and `pgcrypto` (`gen_random_uuid()`) should be
  there. If not:

```
psql "%AIVEN_URL%" -c "create extension if not exists pgcrypto;"
psql "%AIVEN_URL%" -c "create extension if not exists postgis;"
```

Nearby's schema is UUID-keyed, so `serial` drift is unlikely. If you ever add a
table with a `serial` column, set its sequence to `max(id)` after the restore or
the next insert collides:

```sql
select setval('some_table_id_seq', (select max(id) from some_table));
```

---

## 8. Point the backend at Aiven

**Locally**, in `nearby-backend\.env`:

```
DATABASE_URL=postgres://avnadmin:PASSWORD@pg-xxxxxxx-nearby.aivencloud.com:12345/defaultdb?sslmode=require
```

No quotes around it in a `.env` file — dotenv strips them, but leaving them off
avoids the confusion when you later paste the same value into a dashboard, where
quotes become part of the string.

Run the connection doctor:

```
npm run db:check
```

It retries once on a timeout, because a free-tier service can take 30–60 seconds
to wake and a first-attempt timeout is not a misconfiguration. If the second
attempt also fails, the message says which layer is wrong.

Every line must be a tick. Then:

```
npm run db:migrate
```

The schema arrived in the dump, so this should report nothing pending. Confirm it
rather than assume it.

**In production**, on Render: update the `DATABASE_URL` environment variable, then
**redeploy** — not just restart. Some hosts cache env at build time. Never commit
the URL; it lives in `.env` locally (gitignored) and in the host's env store only.

---

## 9. Smoke test

```
curl https://your-service.onrender.com/health
curl https://your-service.onrender.com/health/db
```

- `/health` → `{"status":"ok",...}`
- `/health/db` → `{"status":"ok","database":"reachable","latencyMs":N}`

If `/health/db` returns `503`, the API is up and the database is not: wrong URL,
service powered off, or TLS stripped. `npm run db:check` with the same URL tells
you which.

Then in the app: log in, open Groups (messages load), open Market (listings with
distances), post a comment (write path), pull the admin queue.

---

## 10. Keep Neon for a week, then delete it

Do not delete Neon on migration day. A week of clean operation first.

1. Neon console → project → **Delete project**.
2. Remove the old connection string from Render's env vars and from any notes.
3. Rename the Render variable if you like — but only after the new one is proven.

---

## Gotchas specific to this project

| Thing | Why it bites | What to do |
|---|---|---|
| PostGIS | A `geography` column is generated from lat/lng | `create extension if not exists postgis;` then re-run the restore if it complained |
| **`type "geography" does not exist`** | You are on an old copy of the backend: earlier migrations required PostGIS, which Aiven does not ship for PG18 | Update the backend files. The current schema needs no extensions at all |
| `pgcrypto` / `gen_random_uuid()` | Every UUID default needs it | Built into PG13+; no extension required |
| Pooled Neon host | `pg_dump` hangs through `-pooler` | Use the direct host; delete `-pooler` from the hostname |
| Aiven free = 20 connections, no pooler | Two API instances would exhaust it | Stay on one instance; the backend pool is 10 |
| SSL | Aiven rejects plaintext | Keep `?sslmode=require` in the URL |
| `DATABASE_URL` in two places | Render **and** local `.env` | Change both, or your next local migration runs against the old database |
| Region not selectable on the free plan | You inherit Aiven's choice | Read it off the Overview, then set Render's region to match |
| Free plan powers off when idle | First query after a quiet night fails, then works | Pinger on `/health/db` every 10 minutes |
| `cmd` and `&` | `set VAR=...&channel_binding=...` splits the line | Always `set "VAR=value"` with quotes |
| `pg_dump` newer-server refusal | There is no override flag worth using | Install client tools matching the server's major version |
| Empty source database | Dump restores cleanly and the app has no tables | Check schemas first (step 3b); migrate fresh instead |

---

## One-liner (only when you already know what you are doing)

```
pg_dump "%NEON_URL%" -Fc --no-owner --no-acl -f nearby.dump
```

then

```
pg_restore -d "%AIVEN_URL%" --no-owner --no-acl --clean --if-exists --jobs=4 nearby.dump
```

then

```
psql "%AIVEN_URL%" -c "\dt"
```
