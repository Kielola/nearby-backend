# Making the backend live

Everything needed to go from "a folder of code" to "an API the app can talk to".
Written for Windows `cmd.exe` — **one command per line**, no `\` continuations,
no `&&` chains.

The backend is NestJS + Postgres (Drizzle). It costs $0/month to run: Render free
web service, Aiven free Postgres, Firebase free tier, Cloudinary free tier.

---

## 0. What "working" means — three checks

Do not call it live until all three pass. Each has a command below.

| Check | Expected |
|---|---|
| `GET /health` | `200` with `{"status":"ok","service":"nearby-backend",...}` |
| `GET /health/db` | `200` with `{"status":"ok","database":"reachable"}` |
| The app can log in and load Groups | Messages appear; no CORS error in the browser console |

`/health` never touches the database. `/health/db` runs `select 1`. They are
separate because a database that is asleep (free tiers do sleep) must not make
the hosting platform think the API is dead and restart it in a loop.

---

## 1. What you need before starting

| Thing | Where it comes from | Needed? |
|---|---|---|
| Node 22+ | nodejs.org | yes |
| A Postgres URL | Aiven free plan — see `MIGRATE_NEON_TO_AIVEN.md` | yes |
| Firebase service account | Firebase console → Project settings → Service accounts → *Generate new private key* | yes |
| Cloudinary keys | Cloudinary dashboard | for image uploads |
| Gemini API key | Google AI Studio | for the AI endpoints |
| Render account | render.com (free, no card) | to host it |

The Firebase JSON file gives you three values:

- `project_id` → `FIREBASE_PROJECT_ID`
- `client_email` → `FIREBASE_CLIENT_EMAIL`
- `private_key` → `FIREBASE_PRIVATE_KEY`

The private key contains literal `\n` sequences. Keep them — the app converts
them to real newlines. Put the value in **double quotes** in `.env`, on one line.

---

## 2. Run it locally (10 minutes)

```
cd C:\Users\Ezekiel\Downloads\my projects\nearby-backend
npm install
copy .env.example .env
```

Now open `.env` in Notepad and set, at minimum:

```
PORT=3000
NODE_ENV=development
DATABASE_URL=postgres://avnadmin:PASSWORD@HOST:PORT/defaultdb?sslmode=require
FRONTEND_URL=http://localhost:5173
FIREBASE_PROJECT_ID=...
FIREBASE_CLIENT_EMAIL=...
FIREBASE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
```

Then, one line at a time:

```
npm run db:check
```

That is the connection doctor. It prints a tick or a cross per check and tells
you what is wrong in plain language — wrong password, service asleep, quotes
pasted into the URL, TLS disabled. **Do not continue until it is all ticks.**

```
npm run db:migrate
```

This creates or updates every table. Expected: it lists the migrations it ran and
then reports the schema as ready. If it says nothing was pending, the schema is
already up to date — that is also success.

```
npm run start:dev
```

Leave it running. In a second terminal:

```
curl http://localhost:3000/health
curl http://localhost:3000/health/db
```

Open `http://localhost:3000/docs` — Swagger lists every route the API serves.
If those three work, the backend is working.

### If the build ever says "Cannot find module './app.controller'"

That was a real bug in this repo, now fixed, but the cause is worth knowing:
`tsconfig.json` had `incremental: true` while `nest-cli.json` wipes `dist/` on
every build, so TypeScript trusted a cache file that lived outside `dist/` and
emitted only *some* files. A green build, a crash on start. Incremental is now
off.

---

**Password problems?** Do not hand-type it into the URL. Prefer
`npm run db:uri -- "<the whole Service URI>"` — a pasted URI cannot lose
characters the way a hidden prompt can. Or run
`npm run db:password`, paste the password alone, and the script encodes it,
collapses duplicate `DATABASE_URL` lines and tests the connection.

## 3. Deploy to Render

1. Push this repo to GitHub first (`Kielola/nearby-backend`).
2. Render → **New** → **Blueprint** → pick the repo. It reads `render.yaml`, so
   the build command, start command and health check path are already correct.
3. Paste the environment variables it asks for (`sync: false` ones). The values
   are the same ones that worked locally in `.env`.
4. Click deploy. Watch the log for `Nearby backend listening on port <PORT>`.

Region: check where your Aiven service actually is (Aiven console → service →
*Overview*) and put Render in the nearest region — `ohio` for AWS us-east-2,
`virginia` for us-east-1, `frankfurt` for eu-central-1. Every request does a
database round trip, so a mismatched pair costs ~200 ms on every single call.

### Environment variables

**Required:**

| Variable | Notes |
|---|---|
| `DATABASE_URL` | Aiven Service URI, pasted **unquoted** in the dashboard |
| `FRONTEND_URL` | Comma-separated allowed origins. In production the server **refuses to start** without it. No trailing slash. |
| `FIREBASE_PROJECT_ID` | from the service account JSON |
| `FIREBASE_CLIENT_EMAIL` | from the service account JSON |
| `FIREBASE_PRIVATE_KEY` | from the service account JSON, `\n` kept literally |

**Optional but expected:**

| Variable | Without it |
|---|---|
| `CLOUDINARY_CLOUD_NAME` / `_API_KEY` / `_API_SECRET` | photos fail to upload |
| `GEMINI_API_KEY` | `/ai/*` returns an error |
| `REDIS_URL` | presence falls back to in-memory — fine on one instance, resets on restart |
| `SENTRY_DSN` | no error tracking |
| `ADMIN_FIREBASE_UIDS` | nobody is an admin — the guard fails closed on purpose |
| `REFERRAL_APP_ORIGIN` | invite links are built from the wrong origin |

Do **not** set `NODE_ENV` in the Render dashboard. Render injects it at runtime;
setting it as an env var makes it apply at *build* time too, npm then skips
devDependencies, `@nestjs/cli` disappears, and the build dies with
`sh: 1: nest: not found`.

---

## 4. Point the frontend at it

In the frontend's build settings:

```
VITE_API_URL=https://your-service.onrender.com
```

No trailing slash. Then rebuild the frontend — Vite bakes this in at build time,
so changing it in a dashboard does nothing until the next build.

And on the backend, `FRONTEND_URL` must list the frontend's origin exactly
(`https://nearby.fashfos.com`), or every request fails CORS with a message the
browser reports as a generic network error.

---

## 5. Verify the deploy

From your machine:

```
curl https://your-service.onrender.com/health
curl https://your-service.onrender.com/health/db
curl -o NUL -w "%{http_code}" https://your-service.onrender.com/users/me
```

- first two: `200` and `"status":"ok"`
- third: `401` — that is correct. It means the auth guard is on and the service
  is not accidentally public.

Then in the app: sign in, open Groups (read), send a message (write), open Market
(listings + distance), post a comment, open `/admin` if you are an admin.

---

## 6. Free-tier reality, stated plainly

| Limit | What it means for Nearby | What to do |
|---|---|---|
| Render free sleeps after 15 min idle | First request after a quiet spell takes ~30–60 s | A free pinger (cron-job.org) every 10 min on `/health` keeps it warm |
| Aiven free: 1 GB RAM, 1 GB disk, 1 CPU, **20 connections**, no pooler | Enough for launch. Photos live in Cloudinary, so the disk holds text and rows | Keep the API at one instance. Watch the disk gauge in the Aiven console |
| Aiven free powers the service off after long inactivity | The database is asleep until it is started again | Point the same pinger at `/health/db` — a real query counts as activity |
| Aiven free does not let you choose cloud/region | You cannot "just put it in Ohio" | Create it, then read the region from the Overview and match Render to it |
| Render free instances | One instance only | Do not set `REDIS_URL` to a paid service to scale out yet; the in-memory presence store assumes one instance |

---

## 7. Troubleshooting, by the actual error text

| You see | It means | Fix |
|---|---|---|
| `Error: Cannot find module './app.controller'` | `dist/` was built incrementally and is incomplete | `rmdir /s /q dist` then `npm run build`. Incremental is now off so this should not recur |
| `sh: 1: nest: not found` on the host | `NODE_ENV` set in the dashboard made npm skip devDependencies | Delete `NODE_ENV` from env vars; Render sets it at runtime |
| `FRONTEND_URL must be set in production` | The CORS guard refused to boot | Set `FRONTEND_URL` to the frontend origin, no trailing slash |
| `TypeError: Invalid URL` on boot | `DATABASE_URL` was pasted with quotes, or with `DATABASE_URL=` in front of it | Paste the bare string only |
| `FATAL: unrecognized configuration parameter "channel_binding"` | Neon's console copy button adds a libpq-only parameter | The app strips it automatically; if you see it, you are on old code |
| `getaddrinfo ENOTFOUND` | Wrong host, or the Aiven service is powered off | Start the service in the Aiven console, re-copy the URI |
| `ECONNREFUSED` in `db:check` | Nothing is listening: local Postgres not running, or a pooler host that is asleep | Use the direct host; check the service state |
| `password authentication failed` | The password in the URL was rotated | Reset the user password in the Aiven console and re-copy |
| `Migration failed: type "geography" does not exist` | Old copy of the backend — the schema used to require PostGIS, which Aiven does not ship for PostgreSQL 18 | Update the backend files. Distance is computed in SQL now; the schema installs on any Postgres with no extensions |
| `db:check` says CONNECT_TIMEOUT but `db:migrate` connects | A free-tier service was waking up during the first probe | The doctor now retries once; if it still fails, the service is genuinely down |
| `write CONNECT_TIMEOUT undefined:undefined` | Timer expired before the server answered — not a bad URL | Run the check again after 30 s |
| Login works, every other call 401s | Frontend and backend are pointing at different Firebase projects | `VITE_FIREBASE_PROJECT_ID` must equal `FIREBASE_PROJECT_ID` |
| Browser: "blocked by CORS policy" | `FRONTEND_URL` does not match the origin exactly, including `www` and `https` | Fix the value; `http://localhost:5173` and `https://…` are different origins |
| `413 Payload Too Large` | Body over 12 MB (a base64 avatar) | Compress client-side; real uploads go to Cloudinary, not through the API |

---

## 8. Order of operations

If you are doing all of this for the first time, the sequence that avoids
backtracking:

1. Create the Aiven service.
2. Move the data (or start empty) — `MIGRATE_NEON_TO_AIVEN.md`.
3. `npm run db:check` locally against the Aiven URL.
4. `npm run db:migrate` locally against the Aiven URL.
5. `npm run start:dev`, confirm `/health` and `/health/db`.
6. Push to GitHub, create the Render blueprint, paste env vars.
7. Verify the deployed `/health`, `/health/db`, and a `401`.
8. Set `VITE_API_URL` in the frontend, rebuild, redeploy.
9. Sign in on a phone. Install the PWA. Send a group message.
10. Set a pinger on `/health/db` every 10 minutes.
