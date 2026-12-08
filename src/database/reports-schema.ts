import { pgTable, uuid, text, timestamp, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { users } from './schema';

/**
 * A report can point at a user, a listing, a seller post or a group message.
 *
 * `reportedUserId` is kept and still filled for user reports, because the
 * automatic ban threshold counts reports *against a person*. `targetId` is the
 * general case: whatever row was reported, so the moderation queue can show the
 * actual thing rather than a link that may already be gone.
 *
 * There is no status enum: text with a check constraint in SQL means a new
 * state does not need a type migration on a live table.
 */
export const reports = pgTable(
  'reports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    reporterId: uuid('reporter_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    reportedUserId: uuid('reported_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    /** 'user' | 'listing' | 'post' | 'group_message' */
    targetType: text('target_type').notNull().default('user'),
    /** The id of whatever `targetType` names. */
    targetId: uuid('target_id'),

    reason: text('reason').notNull(),

    /** 'open' | 'actioned' | 'dismissed' */
    status: text('status').notNull().default('open'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolvedBy: uuid('resolved_by').references(() => users.id, { onDelete: 'set null' }),
    resolutionNote: text('resolution_note'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    // One report per reporter per target — stops a single bad actor from
    // inflating a report count by spamming the same complaint.
    uniqueReporterTarget: uniqueIndex('reports_reporter_target_uq').on(
      table.reporterId,
      table.targetType,
      table.targetId,
    ),
    statusIdx: index('reports_status_created_idx').on(table.status, table.createdAt),
  }),
);
