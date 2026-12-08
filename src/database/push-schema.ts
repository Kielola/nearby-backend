import { pgTable, uuid, text, timestamp, index } from 'drizzle-orm/pg-core';
import { users } from './schema';

/**
 * One row per device that has agreed to receive push.
 *
 * The token is the identity. A phone that re-registers after an app update
 * updates its existing row rather than adding a second one — otherwise every
 * deploy would send the same notification twice to the same person.
 */
export const deviceTokens = pgTable(
  'device_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    token: text('token').notNull().unique(),
    platform: text('platform').notNull().default('web'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userIdx: index('device_tokens_user_idx').on(table.userId),
  }),
);
