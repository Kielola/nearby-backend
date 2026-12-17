/**
 * PASTE THE WHOLE CONNECTION STRING
 * =================================
 *
 *   npm run db:uri                  reads ./aiven-uri.txt
 *   npm run db:uri -- "<uri>"       takes the string as an argument
 *
 * Why this exists: a hidden password prompt depends on the terminal handing
 * pasted text to the program, and cmd.exe does not always do that — the prompt
 * ends up with six characters when the password has twenty-four. A file does
 * not have that problem: Notepad pastes reliably, every time.
 *
 * So: copy the "Service URI" from Aiven into a text file, save it in the
 * backend folder as aiven-uri.txt, and run this. It cleans the string, writes
 * .env, and proves the connection.
 */
import 'dotenv/config';
import { existsSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { sanitizeDatabaseUrl } from './database-url';
import { ENV_PATH, writeDatabaseUrl, testConnection, explainAuthFailure } from './env-file';

function fromFile(): { text: string; from: string } | null {
  if (!existsSync('.')) return null;
  const candidates = readdirSync('.')
    .filter((f) => /^aiven-uri.*\.txt$/i.test(f) || /^aiven-uri$/i.test(f))
    .sort();

  for (const name of candidates) {
    const body = readFileSync(name, 'utf8');
    const line = body
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.includes('://'));
    if (line) return { text: line, from: name };
  }
  return null;
}

async function main() {
  const arg = process.argv.slice(2).join(' ').trim();

  // Order matters: an argument is the most explicit thing a user can give.
  const source = arg
    ? { text: arg, from: 'command line' }
    : fromFile();

  if (!source) {
    console.error('\n✗ No connection string found.\n');
    console.error('  Either put it on the command line:');
    console.error('    npm run db:uri -- "postgres://avnadmin:...@host:24806/defaultdb?sslmode=require"');
    console.error('\n  or save it as aiven-uri.txt in this folder');
    console.error(`  (${process.cwd()}) and run "npm run db:uri" again.\n`);
    process.exit(1);
  }

  let cleaned = source.text
    .replace(/\uFEFF/g, '')        // Notepad's byte-order mark
    .trim()
    .replace(/^["']|["']$/g, '')
    .trim();

  if (!cleaned.includes('://')) {
    console.error('\n✗ That does not look like a connection string (no "://").\n');
    console.error('  In Aiven: Overview → Connection information → Service URI.\n');
    process.exit(1);
  }

  // Whichever form it arrives in, one sanitised URL comes out.
  let url: string;
  try {
    url = sanitizeDatabaseUrl(cleaned);
  } catch (err) {
    console.error('\n✗ Could not parse it:', err instanceof Error ? err.message : err, '\n');
    process.exit(1);
  }

  const u = new URL(url);
  console.log('\nUse connection string');
  console.log(`  source : ${source.from}`);
  console.log(`  target : ${u.hostname}${u.port ? ':' + u.port : ''}/${u.pathname.slice(1)} as ${decodeURIComponent(u.username)}`);
  console.log(`  password read: ${u.password.length} characters (encoded)`);

  if (u.password.length < 8) {
    console.log(
      '\n! That password is very short. Aiven generates around 24 characters.\n' +
        '  If you expected a longer one, the copy did not land — try again.\n',
    );
  }

  const { was } = writeDatabaseUrl(url);
  console.log(
    `\n✓ .env written — ${ENV_PATH}` +
      (was > 1 ? ` (had ${was} DATABASE_URL lines, now 1)` : ''),
  );

  process.stdout.write('  connecting... ');
  const result = await testConnection(url);
  if (result.ok) {
    console.log('OK');
    console.log(`  server : ${result.version}`);
    console.log('\n✓ Credentials work. Next: npm run db:migrate\n');
    return;
  }

  console.log('FAILED');
  console.log(`\n✗ ${explainAuthFailure(result.error)}\n`);
  process.exit(1);
}

main().catch((err) => {
  console.error('\n✗', err instanceof Error ? err.message : err, '\n');
  process.exit(1);
});
