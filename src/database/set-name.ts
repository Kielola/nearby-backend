/**
 * SET A USER'S DISPLAY NAME
 * =========================
 *
 *   npm run db:name                                   list accounts
 *   npm run db:name -- someone@mail.com "Ada Obi"     rename
 *
 * Why this exists: `display_name` is filled from the sign-in token the first
 * time an account touches the API. If that token carries no name — an email
 * sign-up, a phone sign-up, an account whose profile name lives only in the
 * old Firestore data — the row is created as "New User" and every profile
 * shows @new_user. Nothing in the app can repair it, and there is no psql on
 * the machine to run an UPDATE by hand.
 *
 * The handle shown in the UI (@…_) is derived from this same column, so one
 * correction fixes both the name and the handle.
 */
import 'dotenv/config';
import postgres from 'postgres';
import { sanitizeDatabaseUrl } from './database-url';

async function main() {
  const raw = process.env.DATABASE_URL;
  if (!raw) {
    console.error('\n✗ DATABASE_URL is not set in .env\n');
    process.exit(1);
  }
  const sql = postgres(sanitizeDatabaseUrl(raw), { max: 1, connect_timeout: 45 });

  try {
    const [target, name] = process.argv.slice(2);

    if (!target) {
      const rows = await sql<
        { display_name: string; email: string | null; firebase_uid: string; created_at: Date }[]
      >`
        select display_name, email, firebase_uid, created_at
        from users order by created_at
      `;
      console.log(`\n${rows.length} account(s):\n`);
      for (const r of rows) {
        console.log(`  ${r.display_name.padEnd(24)} ${r.email ?? '(no email)'}`);
      }
      console.log('\nRename one with:');
      console.log('  npm run db:name -- email@example.com "Real Name"\n');
      return;
    }

    if (!name || !name.trim()) {
      console.error('\n✗ Give the new name too:');
      console.error('    npm run db:name -- email@example.com "Real Name"\n');
      process.exit(1);
    }

    // Accept an email, a firebase uid, or the start of either.
    const rows = await sql<{ id: string; display_name: string; email: string | null }[]>`
      select id, display_name, email from users
      where email = ${target} or firebase_uid = ${target} or email ilike ${'%' + target + '%'}
    `;

    if (rows.length === 0) {
      console.error(`\n✗ No account matches "${target}".\n`);
      console.error('  Run "npm run db:name" with no arguments to list them.\n');
      process.exit(1);
    }
    if (rows.length > 1) {
      console.error(`\n✗ "${target}" matches ${rows.length} accounts — use the full email.\n`);
      rows.forEach((r) => console.error(`    ${r.display_name} — ${r.email}`));
      console.error();
      process.exit(1);
    }

    const [updated] = await sql<{ display_name: string }[]>`
      update users set display_name = ${name.trim()}, updated_at = now()
      where id = ${rows[0].id}
      returning display_name
    `;

    console.log(`\n✓ ${rows[0].email ?? '(no email)'}`);
    console.log(`  was : ${rows[0].display_name}`);
    console.log(`  now : ${updated.display_name}\n`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((err) => {
  console.error('\n✗', err instanceof Error ? err.message : err, '\n');
  process.exit(1);
});
