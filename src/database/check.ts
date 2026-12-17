/**
 * DATABASE CONNECTION DOCTOR
 * ==========================
 *
 *   npm run db:check
 *
 * Checks DATABASE_URL end to end and tells you what is wrong in plain
 * language — before you deploy, not after. Written because the first
 * hour with a new managed database is usually spent guessing which of
 * five things is broken.
 *
 * Exits 0 if the database is ready for the app, 1 otherwise.
 */
import 'dotenv/config';
import net from 'net';
import tls from 'tls';
import { createHash } from 'crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'fs';
import { resolve } from 'path';
import postgres from 'postgres';
import {
  sanitizeDatabaseUrl,
  readDeclaredSslMode,
  describeSslDecision,
  isRemoteHost,
  diagnoseDatabaseUrl,
  normaliseDatabaseUrl,
} from './database-url';

type Check = { ok: boolean; label: string; detail?: string };

const checks: Check[] = [];
const add = (ok: boolean, label: string, detail?: string) =>
  checks.push({ ok, label, detail });

/** Never print the password — logs and screenshots leak. */
function describe(url: string) {
  try {
    const u = new URL(url);
    return `${u.hostname}${u.port ? ':' + u.port : ''}/${u.pathname.slice(1) || '(default)'} as ${u.username}`;
  } catch {
    return '(unparseable URL)';
  }
}

function friendlyError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const m = msg.toLowerCase();

  if (m.includes('unrecognized configuration parameter')) {
    return (
      `${msg}\n` +
      `      → Something in DATABASE_URL is a client-side option the driver\n` +
      `        cannot send. This is what "channel_binding=require" from the\n` +
      `        Neon dashboard used to do; it is now stripped automatically,\n` +
      `        so if you still see this, check for OTHER unusual ?params=.`
    );
  }
  if (m.includes('password authentication failed') || m.includes('authentication failed')) {
    return (
      `${msg}\n` +
      `      → The server answered, so host and port are right; it rejected the\n` +
      `        password. Re-copy the password from your provider's console\n` +
      `        (Aiven: Overview → Connection information → Service URI). Do not\n` +
      `        retype it. If it contains @ : / ? # or %, it must be percent-encoded\n` +
      `        inside the URL, and a fresh Aiven password avoids the problem.\n` +
      `        Note: a password you just reset can take a few seconds to apply.`
    );
  }
  if (m.includes('does not exist') && m.includes('database')) {
    return (
      `${msg}\n` +
      `      → The database name at the end of the URL is wrong. Aiven's default\n` +
      `        is "defaultdb"; Neon's is "neondb".`
    );
  }
  if (m.includes('enotfound') || m.includes('getaddrinfo')) {
    return (
      `${msg}\n` +
      `      → The hostname is wrong or has a typo. Copy it from your provider's\n` +
      `        console, don't retype it. Aiven hosts end in .aivencloud.com and\n` +
      `        the port is NOT 5432 — use the port shown next to the host.`
    );
  }
  if (m.includes('connect_timeout') || m.includes('connect timeout')) {
    return (
      `${msg}\n` +
      `      → A TIMEOUT, not a rejection: the address is right, the server just\n` +
      `        did not finish connecting in time. Free-tier databases power down\n` +
      `        when idle and can take 30–60 s to wake. Run this check again — if\n` +
      `        the second run passes, nothing is wrong with your configuration.`
    );
  }
  if (m.includes('etimedout') || m.includes('timeout') || m.includes('econnrefused')) {
    return (
      `${msg}\n` +
      `      → Nothing answered. If this is a hosted database (Aiven, Neon,\n` +
      `        Supabase):\n` +
      `        check the service is RUNNING, and that the host is the direct one —\n` +
      `        not a pooler you copied while the service was still waking up.\n` +
      `        If it is your own machine: is Postgres actually running?`
    );
  }
  if (m.includes('ssl') || m.includes('tls') || m.includes('self-signed')) {
    return (
      `${msg}\n` +
      `      → TLS problem. Two causes: the URL may need ?sslmode=require, or the\n` +
      `        server may not offer TLS at all. The Encryption line below says which.`
    );
  }
  return msg;
}

// ───────────────────────────────────────────────────────────────────────────
// TLS PROBE
//
// Why this exists: `pg_stat_ssl` reports the TLS state of the connection *as
// Postgres sees it*. Through a connection pooler — Neon's hosts contain
// "-pooler" — that is the pooler→Postgres leg on the provider's private
// network, NOT your client→pooler leg. Verified: a client connection that
// completed a real TLS handshake (AES-256-GCM) still reported
// `pg_stat_ssl.ssl = false`.
//
// So we measure from OUR side of the wire instead: open a socket to the same
// host and port, send the PostgreSQL SSLRequest, and see what the server says.
// That is exactly the first thing postgres.js does when it connects.
// ───────────────────────────────────────────────────────────────────────────

type TlsProbe = {
  supportsSsl: boolean | null;
  handshake: 'ok' | 'refused' | 'error' | 'timeout';
  cipher?: string;
  error?: string;
};

async function probeTls(host: string, port: number, timeoutMs = 10_000): Promise<TlsProbe> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (r: TlsProbe) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        /* already gone */
      }
      resolve(r);
    };

    let socket: net.Socket = net.connect({ host, port }) as net.Socket;

    socket.setTimeout(timeoutMs, () =>
      finish({ supportsSsl: null, handshake: 'timeout', error: `no response within ${timeoutMs / 1000}s` }),
    );
    socket.on('error', (e: Error) =>
      finish({ supportsSsl: null, handshake: 'error', error: e.message }),
    );

    socket.once('connect', () => {
      // PostgreSQL SSLRequest: int32 length (8), int32 code (80877103).
      const request = Buffer.alloc(8);
      request.writeInt32BE(8, 0);
      request.writeInt32BE(80877103, 4);
      socket.write(request);

      socket.once('data', (data: Buffer) => {
        const reply = String.fromCharCode(data[0]);

        if (reply !== 'S') {
          // 'N' means the server will not do TLS on this connection.
          return finish({
            supportsSsl: false,
            handshake: 'refused',
            error: 'server answered "N" to the SSL request',
          });
        }

        // The server offers TLS. Complete a real handshake on the same socket
        // so we report a verified fact rather than an inference.
        const secure = tls.connect({
          socket,
          // Same posture postgres.js uses for sslmode=require: the server's
          // certificate chain is not validated. We are testing whether TLS is
          // *available and used*, not who the certificate belongs to.
          rejectUnauthorized: false,
          servername: net.isIP(host) ? undefined : host,
        });
        secure.setTimeout(timeoutMs, () =>
          finish({ supportsSsl: true, handshake: 'timeout', error: 'handshake timed out' }),
        );
        secure.once('secureConnect', () => {
          let cipher: string | undefined;
          try {
            cipher = secure.getCipher()?.name;
          } catch {
            /* not fatal */
          }
          socket = secure as unknown as net.Socket;
          finish({ supportsSsl: true, handshake: 'ok', cipher });
        });
        secure.once('error', (e: Error) =>
          finish({ supportsSsl: true, handshake: 'error', error: e.message }),
        );
      });
    });
  });
}

/** Modes where the driver will insist on TLS and fail rather than downgrade. */
const TLS_ENFORCING_MODES = new Set(['require', 'prefer', 'allow', 'verify-ca', 'verify-full']);

// ───────────────────────────────────────────────────────────────────────────
// ENV PROVENANCE
//
// A rejected password is usually not a wrong password — it is the right
// password in the wrong place. Three ways that happens, all silent:
//
//   1. Notepad "Save as" with the Text Documents filter writes .env.txt. The
//      app keeps reading the old .env and your edit appears to do nothing.
//   2. A second DATABASE_URL line pasted below the first. dotenv keeps the
//      LAST one, so an edit made above another line can look ignored too.
//   3. A trailing space or a stray quote, invisible in the editor.
//
// Reporting these next to the connection error stops the error pointing you at
// the provider's console when the problem is a file on your own disk.
// ───────────────────────────────────────────────────────────────────────────
function diagnoseEnv(): void {
  const envPath = resolve(process.cwd(), '.env');

  if (!existsSync(envPath)) {
    add(false, 'Env file', `no .env in ${process.cwd()} — DATABASE_URL came from somewhere else`);
    return;
  }

  const text = readFileSync(envPath, 'utf8');
  const stamp = statSync(envPath).mtime.toISOString().replace('T', ' ').slice(0, 19);

  const lookalikes = readdirSync(process.cwd()).filter(
    (f) => f.startsWith('.env') && f !== '.env',
  );
  add(
    lookalikes.length === 0,
    'Env file',
    lookalikes.length === 0
      ? `.env loaded, last modified ${stamp}`
      : `.env loaded (${stamp}), but these are IGNORED: ${lookalikes.join(', ')}` +
          ' — if you saved your edit into one of them, move it into .env',
  );

  const urlLines = text.split(/\r?\n/).filter((l) => /^\s*DATABASE_URL\s*=/.test(l));
  add(
    urlLines.length <= 1,
    'DATABASE_URL lines',
    urlLines.length <= 1
      ? `${urlLines.length} line`
      : `${urlLines.length} lines — dotenv keeps only the LAST, the rest are ignored`,
  );

  const raw = process.env.DATABASE_URL ?? '';
  try {
    const u = new URL(raw.trim());
    const pw = u.password;
    const fingerprint = createHash('sha256').update(pw).digest('hex').slice(0, 8);
    const odd = pw.replace(/[A-Za-z0-9]/g, '');
    add(
      pw.length > 0,
      'Password read',
      `${pw.length} chars, sha256 ${fingerprint}` +
        (odd ? `, contains ${JSON.stringify(odd)}` : ', alphanumeric only') +
        ' — compare the length with the password in the console',
    );
    if (/[<>"]/.test(raw) || raw !== raw.trim()) {
      add(false, 'Value hygiene', 'DATABASE_URL has quotes or surrounding whitespace');
    }
  } catch {
    // diagnoseDatabaseUrl already explains a URL that will not parse.
  }
}

async function main() {
  const raw = process.env.DATABASE_URL;

  if (!raw) {
    console.error('\n✗ DATABASE_URL is not set.\n');
    console.error('  Put it in a .env file in the backend folder:');
    console.error('    DATABASE_URL="postgresql://user:pw@host/db?sslmode=require"\n');
    process.exit(1);
  }

  console.log('\nDatabase check');
  // Show the NORMALISED value: a dashboard-pasted string may carry surrounding
  // quotes, and printing "(unparseable URL)" for a value we can in fact use
  // would be misleading.
  console.log('  target :', describe(normaliseDatabaseUrl(raw).value));

  diagnoseEnv();

  // ── 0. Is the value even a URL? ────────────────────────────────────────
  // Checked first so a malformed value is reported clearly instead of
  // surfacing as a generic connection failure.
  const urlProblem = diagnoseDatabaseUrl(raw);
  if (urlProblem) {
    console.error('\nDatabase check\n  target : (could not parse)\n');
    console.error('  ✗ ' + urlProblem.replace(/\n/g, '\n    '));
    console.error();
    process.exit(1);
  }

  // ── 1. Parse and clean the URL ─────────────────────────────────────────
  let url: string;
  try {
    const before = readDeclaredSslMode(raw);
    const decision = describeSslDecision(raw);
    url = sanitizeDatabaseUrl(raw);
    const after = readDeclaredSslMode(url);

    const declaredDesc = before.value === null ? 'not set' : `${before.key}=${before.value}`;
    add(true, 'SSL setting in URL', declaredDesc);

    const notes: string[] = [];
    if (raw.includes('channel_binding')) notes.push('channel_binding stripped (safe)');
    if (before.value !== after.value) {
      notes.push(`changed to ${after.key}=${after.value} to protect a remote connection`);
    } else if (decision.remote && after.value === 'disable') {
      notes.push('sslmode=disable honoured — this connection will NOT be encrypted');
    }
    add(true, 'Connection string parsed', notes.length ? notes.join('; ') : undefined);
  } catch (err) {
    add(false, 'Connection string parsed', friendlyError(err));
    report();
    return;
  }

  let hostname = '';
  let port = 5432;
  try {
    const parsed = new URL(url);
    hostname = parsed.hostname;
    port = Number(parsed.port) || 5432;
  } catch {
    /* handled below by the connection attempt */
  }

  const pooled = /-pooler/i.test(hostname);
  const remote = hostname ? isRemoteHost(hostname) : true;
  const sslModeRaw = readDeclaredSslMode(url).value ?? '';
  const sslMode = sslModeRaw.trim().toLowerCase();

  // Probe TLS BEFORE connecting. If the connection then fails, we already know
  // whether TLS was the cause, instead of reporting a generic network error.
  const tlsBlocked = remote && sslMode !== 'disable';
  const probe = tlsBlocked ? await probeTls(hostname, port) : null;

  let sql;
  try {
    // 45s, not 15s. A free-tier managed database powers down when idle
    // (Aiven's free plan does exactly this) and the first connection has to
    // wait for it to start. 15s refused a service that was simply waking up —
    // the following `db:migrate` on the same URL succeeded a minute later,
    // which is the proof that the URL was never the problem.
    sql = postgres(url, { max: 1, connect_timeout: 45 });
  } catch (err) {
    add(false, 'Driver initialised', friendlyError(err));
    report();
    return;
  }

  // ── 2. Connect ─────────────────────────────────────────────────────────
  //
  // Twice, not once. The first attempt on an idle free-tier service can time
  // out while the provider starts the compute up; the second, seconds later,
  // succeeds against the same URL. Reporting that as a configuration error sent
  // a real person hunting for a bad connection string that was never bad — the
  // `db:migrate` they ran immediately afterwards connected fine.
  let connected = null as null | { version: string; db: string; usr: string };
  let connectError: unknown = null;

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const [row] = await sql`
        select version() as version,
               current_database() as db,
               current_user as usr
      `;
      connected = row as { version: string; db: string; usr: string };
      connectError = null;
      break;
    } catch (err) {
      connectError = err;
      if (attempt === 1) {
        // Give the service a moment to finish waking, then try once more on a
        // fresh client — a timed-out socket is not reusable.
        await sql.end({ timeout: 1 });
        await new Promise((resolve) => setTimeout(resolve, 3000));
        sql = postgres(url, { max: 1, connect_timeout: 45 });
      }
    }
  }

  if (connected) {
    add(true, 'Connected', `${connected.db} as ${connected.usr}`);
    add(true, 'Server version', String(connected.version).split(' ').slice(0, 2).join(' '));
  } else {
    const err = connectError;
    add(false, 'Connected', friendlyError(err));
    if (probe && probe.supportsSsl === false) {
      add(
        false,
        'Cause',
        `this server does not offer TLS at all (it answered "N" to the SSL ` +
          `request),\n        but the URL asks for sslmode=${sslMode || 'require'}. That is why the\n` +
          `        connection failed. Either the server genuinely has no TLS, or you are\n` +
          `        pointing at the wrong port.`,
      );
    }
    report();
    await sql.end({ timeout: 1 });
    return;
  }

  // ── 3. Encryption — measured from OUR side, not the server's ───────────
  if (!remote) {
    add(true, 'Encryption', 'local/private database — TLS is not required here');
  } else if (sslMode === 'disable') {
    add(
      false,
      'Encryption',
      'TLS is switched OFF by ?sslmode=disable.\n' +
        "        Your database password and every query result — including your\n" +
        "        users' coordinates — cross the internet in cleartext.\n" +
        '        FIX: remove sslmode=disable from DATABASE_URL.',
    );
  } else if (probe && probe.handshake === 'ok') {
    add(
      true,
      'Encryption — TLS verified',
      `completed a real handshake with ${hostname}${probe.cipher ? ` (${probe.cipher})` : ''}`,
    );
  } else if (probe && probe.supportsSsl === false) {
    add(
      false,
      'Encryption',
      `the server refused TLS, so sslmode=${sslMode || 'require'} cannot be honoured.\n` +
        '        postgres.js will fail the connection rather than fall back to\n' +
        '        plaintext — but check the hostname and the provider status.',
    );
  } else if (probe) {
    add(
      false,
      'Encryption',
      `could not complete a TLS handshake (${probe.handshake}): ${probe.error}\n` +
        `        sslmode=${sslMode || 'require'} means the connection will FAIL rather\n` +
        '        than silently downgrade — but this needs investigating before\n' +
        '        you deploy.',
    );
  }

  // ── 3b. Cross-check with pg_stat_ssl, and explain the pooler caveat ────
  try {
    const [row] = await sql`
      select (select ssl from pg_stat_ssl where pid = pg_backend_pid()) as ssl
    `;
    if (row.ssl === false && pooled) {
      // Expected through a pooler: this reports the pooler→Postgres leg.
      add(
        true,
        'pg_stat_ssl cross-check',
        'reports unencrypted, which is EXPECTED through a "-pooler" host:\n' +
          '        it reflects the pooler→Postgres leg inside the provider\'s own\n' +
          '        network, not your connection. Your leg is measured above.',
      );
    } else if (row.ssl === false && !pooled && remote) {
      add(
        false,
        'pg_stat_ssl cross-check',
        'reports the connection as UNENCRYPTED, and this host is not pooled.\n' +
          '        Re-check the Encryption line above.',
      );
    } else if (row.ssl === false && !remote) {
      // Local Postgres usually has TLS off. That is fine and already reported.
      // Saying nothing here is deliberate: a local database is not a problem.
    } else if (row.ssl === true) {
      add(true, 'pg_stat_ssl cross-check', 'server confirms an encrypted connection');
    }
  } catch {
    /* non-fatal: some restricted roles cannot read pg_stat_ssl */
  }

  // ── 4. Distance maths needs no extension ───────────────────────────────
  //
  // This used to check for PostGIS, because the schema had a generated
  // geography column and the radar used ST_DWithin. Both are gone: Aiven's free
  // plan pins PostgreSQL 18, Aiven does not publish PostGIS for 18, and the radar
  // now computes haversine over latitude/longitude instead. So there is nothing
  // to check here any more — and a doctor that demands an extension the code no
  // longer uses would send the next person chasing the wrong problem.
  //
  // What IS worth confirming is that the columns the maths reads are present.

  // ── 5. Did the migrations land? ────────────────────────────────────────
  try {
    const tables = await sql<{ tablename: string }[]>`
      select tablename from pg_tables where schemaname = 'public' order by 1
    `;
    const names = tables.map((t) => t.tablename).filter((t) => t !== 'spatial_ref_sys');
    // The complete set a clean `npm run db:migrate` creates.
    const expected = [
      'conversation_participants',
      'conversations',
      'friend_requests',
      'highlights',
      'meetup_ratings',
      'meetups',
      'messages',
      'notifications',
      'posts',
      'reports',
      'users',
    ];
    const missing = expected.filter((e) => !names.includes(e));
    const extra = names.filter((n) => !expected.includes(n));

    if (missing.length === 0) {
      add(
        true,
        'Schema',
        `${names.length} tables, all expected ones present` +
          (extra.length
            ? `\n        — ${extra.length} table(s) the migrations did NOT create: ${extra.join(', ')}\n` +
              `          (playing_with_neon is Neon's demo table from their onboarding\n` +
              `          onboarding snippet — safe to DROP. Others are usually a Neon\n` +
              `          feature you enabled, or leftovers from an earlier attempt.)`
            : ''),
      );
    } else if (names.length === 0) {
      add(false, 'Schema', 'EMPTY — migrations have not run yet. Run: npm run db:migrate');
    } else {
      add(false, 'Schema', `missing: ${missing.join(', ')} — re-run: npm run db:migrate`);
    }

    if (names.includes('users')) {
      const cols = await sql<{ column_name: string }[]>`
        select column_name from information_schema.columns
        where table_name = 'users' and column_name in ('latitude', 'longitude')
      `;
      const have = cols.map((c) => c.column_name).sort();
      add(
        have.length === 2,
        'Radar columns',
        have.length === 2 ? 'users.latitude + users.longitude' : `only ${have.join(', ') || 'none'} — re-run migrations`,
      );

      const idx = await sql<{ indexname: string }[]>`
        select indexname from pg_indexes
        where schemaname = 'public' and tablename = 'users' and indexname = 'users_coords_idx'
      `;
      add(
        idx.length > 0,
        'Radar index',
        idx.length ? 'users_coords_idx' : 'MISSING — the radar still works, just slower',
      );
    }

    const [{ count: users }] = await sql<{ count: string }[]>`
      select count(*)::text as count from users
    `.catch(() => [{ count: '0' }]);
    if (users !== '0') console.log(`  users  : ${users} rows already in there`);
  } catch (err) {
    add(false, 'Schema', friendlyError(err));
  }

  await sql.end({ timeout: 1 });
  report();
}

function report() {
  console.log();
  for (const c of checks) {
    console.log(`  ${c.ok ? '✓' : '✗'} ${c.label}${c.detail ? ' — ' + c.detail : ''}`);
  }
  const failed = checks.filter((c) => !c.ok);
  console.log();
  if (failed.length === 0) {
    console.log('  ALL GOOD — the backend can use this database.\n');
    process.exit(0);
  }
  console.log(`  ${failed.length} problem(s) above need fixing before deploying.\n`);
  process.exit(1);
}

main().catch((err) => {
  console.error('\nUnexpected failure:', friendlyError(err), '\n');
  process.exit(1);
});
