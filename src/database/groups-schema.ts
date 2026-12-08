import {
  pgTable,
  pgEnum,
  uuid,
  text,
  timestamp,
  boolean,
  integer,
  primaryKey,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { users } from './schema';

/**
 * Area and interest groups.
 *
 * Deliberately no member limit anywhere in this file: the whole point of the
 * feature is that a group can grow to a town without hitting a wall. There is
 * no `max_members` column to bump and no capacity check in the service.
 */

export const groupKindEnum = pgEnum('group_kind', ['town', 'interest', 'custom']);

export const groupRoleEnum = pgEnum('group_role', ['owner', 'admin', 'member']);

export const groups = pgTable(
  'groups',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    // Used in shareable links (/g/<slug>) and as the human handle. Unique so a
    // shared link can never resolve to two different groups.
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    description: text('description'),

    kind: groupKindEnum('kind').notNull().default('custom'),

    // Filled for the auto-created town and interest groups; free-form groups
    // can leave both empty. Kept as plain text rather than a foreign key
    // because towns are a list in the client, not a table.
    town: text('town'),
    interest: text('interest'),

    coverUrl: text('cover_url'),

    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),

    // Official groups are the ones we seed per town and per interest. They are
    // still ordinary groups; the flag only controls "you cannot delete this".
    isOfficial: boolean('is_official').notNull().default(false),

    // Denormalised so the list screen does not need a count(*) per row. Kept
    // accurate by the service on join/leave, and repaired by
    // `recountMembers` if it ever drifts.
    memberCount: integer('member_count').notNull().default(0),

    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),

    // Soft delete. A deleted group keeps its messages so reports can still be
    // investigated, but disappears from lists and refuses new messages.
    archivedAt: timestamp('archived_at', { withTimezone: true }),
  },
  (table) => ({
    slugIdx: uniqueIndex('groups_slug_uq').on(table.slug),
    townIdx: index('groups_town_idx').on(table.town),
    interestIdx: index('groups_interest_idx').on(table.interest),
  }),
);

export const groupMembers = pgTable(
  'group_members',
  {
    groupId: uuid('group_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: groupRoleEnum('role').notNull().default('member'),

    joinedAt: timestamp('joined_at', { withTimezone: true })
      .notNull()
      .defaultNow(),

    // Same watermark approach as direct conversations: everything after this
    // (not sent by me) counts as unread.
    lastReadAt: timestamp('last_read_at', { withTimezone: true }),

    // Per-group mute. Null means "not muted"; a timestamp keeps this useful for
    // "mute for 8 hours" as well as "mute forever" (far-future date).
    mutedUntil: timestamp('muted_until', { withTimezone: true }),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.groupId, table.userId] }),
    userIdx: index('group_members_user_idx').on(table.userId),
  }),
);

export const groupMessages = pgTable(
  'group_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'cascade' }),
    senderId: uuid('sender_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    body: text('body'),
    mediaUrl: text('media_url'),
    mediaType: text('media_type'),

    // Reply targets are nullable and NOT a foreign key on purpose: a deleted
    // parent must not cascade-delete the replies people already read.
    replyToMessageId: uuid('reply_to_message_id'),

    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    editedAt: timestamp('edited_at', { withTimezone: true }),

    // Soft delete so a moderated message can be removed from view without
    // destroying the evidence a report points at.
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => ({
    // Paging is "newest first, then older than cursor", so the index has to be
    // (group, created_at DESC). Without this, page 2 of a busy group does a
    // full scan of that group's history.
    pagingIdx: index('group_messages_paging_idx').on(
      table.groupId,
      table.createdAt,
    ),
  }),
);

export const groupInvites = pgTable(
  'group_invites',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'cascade' }),

    // The token in the shared link. Separate from the group slug so an invite
    // can be revoked without breaking the group's own URL.
    token: text('token').notNull(),

    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),

    // Both limits optional: an invite with neither set is "anyone with the
    // link, forever", which is what a public group link should be.
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    maxUses: integer('max_uses'),
    uses: integer('uses').notNull().default(0),

    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    tokenIdx: uniqueIndex('group_invites_token_uq').on(table.token),
  }),
);

export const groupReports = pgTable(
  'group_reports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'cascade' }),

    // Exactly one of messageId / reportedUserId is set: either a specific
    // message was reported, or the person was.
    messageId: uuid('message_id'),
    reportedUserId: uuid('reported_user_id'),

    reporterId: uuid('reporter_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    reason: text('reason').notNull(),
    details: text('details'),

    status: text('status').notNull().default('open'),

    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  },
  (table) => ({
    groupIdx: index('group_reports_group_idx').on(table.groupId),
    statusIdx: index('group_reports_status_idx').on(table.status),
  }),
);
