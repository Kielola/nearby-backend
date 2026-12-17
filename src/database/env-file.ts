/**
 * Helpers shared by `db:password` and `db:uri`.
 *
 * Both scripts end the same way: one correct DATABASE_URL line written into
 * .env, then a real connection to prove it. Keeping that here means the two
 * front doors cannot drift apart.
 */
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import postgres from 'postgres';

export const ENV_PATH = resolve(process.cwd(), '.env');

/** Writes DATABASE_URL into .env, collapsing duplicates into one line. */
export function writeDatabaseUrl(nextUrl: string): { was: number } {
  const text = existsSync(ENV_PATH) ? readFileSync(ENV_PATH, 'utf8') : '';
  const crlf = text.includes('\r\n');
  const lines = text.split(/\r?\n/);
  const was = lines.filter((l) => /^\s*DATABASE_URL\s*=/.test(l)).length;

  const out: string[] = [];
  let wrote = false;
  for (const line of lines) {
    if (/^\s*DATABASE_URL\s*=/.test(line)) {
      if (!wrote) {
        out.push(`DATABASE_URL=${nextUrl}`);
        wrote = true;
      }
      continue;
    }
    out.push(line);
  }
  if (!wrote) out.push(`DATABASE_URL=${nextUrl}`);

  writeFileSync(ENV_PATH, out.join(crlf ? '\r\n' : '\n'), 'utf8');
  return { was };
}

/** Opens one connection, runs `select version()`, closes. */
export async function testConnection(
  url: string,
): Promise<{ ok: true; version: string } | { ok: false; error: string }> {
  const sql = postgres(url, { max: 1, connect_timeout: 45 });
  try {
    const rows = await sql<{ v: string }[]>`select version() as v`;
    await sql.end({ timeout: 5 });
    return { ok: true, version: rows[0].v.split(' ').slice(0, 2).join(' ') };
  } catch (err) {
    await sql.end({ timeout: 5 }).catch(() => undefined);
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** One short line explaining a rejected password, or the raw error. */
export function explainAuthFailure(error: string): string {
  if (error.includes('password authentication failed')) {
    return (
      'The string reached Aiven intact, but Aiven rejected it.\n' +
      '  Reset the avnadmin password in the console and paste the NEW one —\n' +
      '  a reset takes a few seconds to apply.'
    );
  }
  return error;
}
