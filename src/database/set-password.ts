/**
 * SET THE DATABASE PASSWORD
 * =========================
 *
 *   npm run db:password                 hidden prompt
 *   npm run db:password -- "secret"     as an argument
 *
 * Prefer `npm run db:uri` if pasting into the prompt does not work: a hidden
 * prompt needs the terminal to forward pasted text, and cmd.exe does not always
 * do it — you can end up with six characters for a twenty-four character
 * password. This script warns when that has happened instead of silently
 * writing a truncated value into .env.
 *
 * What it does: takes the password alone, percent-encodes it, collapses
 * duplicate DATABASE_URL lines, writes .env, and tests the connection.
 */
import 'dotenv/config';
import { existsSync } from 'fs';
import { sanitizeDatabaseUrl, normaliseDatabaseUrl } from './database-url';
import {
  ENV_PATH,
  writeDatabaseUrl,
  testConnection,
  explainAuthFailure,
} from './env-file';

function askHidden(prompt: string): Promise<string> {
  return new Promise((done) => {
    process.stdout.write(prompt);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    let value = '';
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.removeListener('data', onData);
          process.stdout.write('\n');
          done(value);
          return;
        }
        if (ch === '\u0003') {
          process.stdout.write('\nCancelled.\n');
          process.exit(1);
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value) {
            value = value.slice(0, -1);
            process.stdout.write('\b \b');
          }
          continue;
        }
        // Bracketed-paste markers and other control sequences are not text.
        if (ch < ' ') continue;
        value += ch;
        process.stdout.write('*');
      }
    };
    stdin.on('data', onData);
  });
}

async function main() {
  if (!existsSync(ENV_PATH)) {
    console.error(`\n✗ No .env file at ${ENV_PATH}\n`);
    console.error('  Copy .env.example to .env first, then run this again.\n');
    process.exit(1);
  }

  const current = (process.env.DATABASE_URL ?? '').trim();
  if (!current) {
    console.error('\n✗ DATABASE_URL is empty in .env.\n');
    console.error('  Paste the whole Service URI instead:  npm run db:uri\n');
    process.exit(1);
  }

  let parsed: URL;
  try {
    parsed = new URL(normaliseDatabaseUrl(current).value);
  } catch {
    console.error('\n✗ DATABASE_URL is not a valid URL.\n');
    console.error('  Paste the whole Service URI instead:  npm run db:uri\n');
    process.exit(1);
  }

  const user = decodeURIComponent(parsed.username);

  console.log('\nSet database password');
  console.log(`  env file : ${ENV_PATH}`);
  console.log(
    `  target   : ${parsed.hostname}${parsed.port ? ':' + parsed.port : ''}/` +
      `${parsed.pathname.slice(1)} as ${user}`,
  );
  console.log(`  current  : password is ${parsed.password.length} characters`);

  let input = process.argv.slice(2).join(' ').trim();
  if (!input) {
    console.log('\n  Paste the password (or the whole Service URI). Nothing is echoed.');
    input = (await askHidden('  password: ')).trim();

    // A paste that does not arrive looks exactly like a wrong password: a few
    // characters, then "authentication failed" for ever. Catch it here.
    if (input.length > 0 && input.length < 12) {
      console.log(
        `\n  ! Only ${input.length} characters arrived. Aiven passwords are about 24.` +
          '\n    The terminal most likely dropped the paste.',
      );
      console.log('\n    Do this instead — it cannot lose characters:');
      console.log('      1. copy the Service URI from Aiven');
      console.log('      2. save it in aiven-uri.txt in this folder');
      console.log('      3. npm run db:uri\n');
      process.exit(1);
    }
  }

  input = input.replace(/^["']|["']$/g, '').trim();
  if (!input) {
    console.error('\n✗ Nothing entered.\n');
    process.exit(1);
  }

  let nextUrl: string;
  let shown: string;

  if (input.includes('://')) {
    nextUrl = sanitizeDatabaseUrl(input);
    shown = new URL(normaliseDatabaseUrl(input).value).password;
  } else {
    let password = input;
    if (password.startsWith(user + ':')) password = password.slice(user.length + 1);
    const encoded = encodeURIComponent(password);
    nextUrl = sanitizeDatabaseUrl(
      `${parsed.protocol}//${encodeURIComponent(user)}:${encoded}` +
        `@${parsed.host}${parsed.pathname}${parsed.search}`,
    );
    shown = encoded;
  }

  const { was } = writeDatabaseUrl(nextUrl);
  console.log(
    `\n✓ .env written — 1 DATABASE_URL line` +
      (was > 1 ? ` (was ${was})` : '') +
      `, password ${shown.length} chars once encoded`,
  );

  process.stdout.write('  connecting... ');
  const result = await testConnection(nextUrl);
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
