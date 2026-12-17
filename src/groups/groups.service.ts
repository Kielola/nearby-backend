import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, desc, eq, isNull, lt, or, sql, ilike } from 'drizzle-orm';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DRIZZLE } from '../database/database.module';
import * as schema from '../database/all-schema';
import { NotificationsService } from '../notifications/notifications.service';
import {
  CreateGroupDto,
  ListGroupMessagesDto,
  ListGroupsDto,
  PostGroupMessageDto,
  ReportGroupContentDto,
} from './groups.dto';

/**
 * Groups: town, interest and user-created.
 *
 * There is no member cap in here and there is no code path that can impose one.
 * The only limits are per-request (page sizes, name length).
 */

const SLUG_FALLBACK = 'group';

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 48);
  return base.length >= 2 ? base : SLUG_FALLBACK;
}

@Injectable()
export class GroupsService {
  constructor(
    private readonly notifications: NotificationsService,
    @Inject(DRIZZLE) private readonly db: PostgresJsDatabase<typeof schema>,
  ) {}

  // ── creation ─────────────────────────────────────────────────────────────

  private async uniqueSlug(name: string): Promise<string> {
    const base = slugify(name);
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const candidate = attempt === 0 ? base : `${base}-${attempt + 1}`;
      const [taken] = await this.db
        .select({ id: schema.groups.id })
        .from(schema.groups)
        .where(eq(schema.groups.slug, candidate))
        .limit(1);
      if (!taken) return candidate;
    }
    // Extremely unlikely; keeps the unique constraint from ever throwing at the
    // user as a 500.
    return `${base}-${Date.now().toString(36)}`;
  }

  async createGroup(userId: string, dto: CreateGroupDto) {
    const slug = await this.uniqueSlug(dto.name);

    const [group] = await this.db
      .insert(schema.groups)
      .values({
        slug,
        name: dto.name,
        description: dto.description ?? null,
        kind: dto.kind ?? 'custom',
        town: dto.town ?? null,
        interest: dto.interest ?? null,
        coverUrl: dto.coverUrl ?? null,
        createdBy: userId,
        memberCount: 1,
      })
      .returning();

    await this.db.insert(schema.groupMembers).values({
      groupId: group.id,
      userId,
      role: 'owner',
    });

    return group;
  }

  /**
   * Creates the official town and interest groups if they do not exist yet.
   *
   * Idempotent by slug, so it can run on every boot. These are ordinary groups:
   * users can post in them, mute them, and report content in them.
   */
  async ensureDefaultGroups(towns: string[], interests: string[]) {
    const wanted = [
      ...towns.map((town) => ({
        name: `${town} Area`,
        slug: slugify(`${town} Area`),
        kind: 'town' as const,
        town,
        interest: null as string | null,
        description: `Everyone in ${town}. Meet-ups, news and neighbours.`,
      })),
      ...interests.map((interest) => ({
        name: interest,
        slug: slugify(interest),
        kind: 'interest' as const,
        town: null as string | null,
        interest,
        description: `People nearby who are into ${interest.toLowerCase()}.`,
      })),
    ];

    const created: string[] = [];
    for (const group of wanted) {
      const [existing] = await this.db
        .select({ id: schema.groups.id })
        .from(schema.groups)
        .where(eq(schema.groups.slug, group.slug))
        .limit(1);
      if (existing) continue;

      await this.db.insert(schema.groups).values({
        slug: group.slug,
        name: group.name,
        description: group.description,
        kind: group.kind,
        town: group.town,
        interest: group.interest,
        isOfficial: true,
        memberCount: 0,
      });
      created.push(group.slug);
    }
    return { created, totalWanted: wanted.length };
  }

  // ── reading ──────────────────────────────────────────────────────────────

  async listGroups(filters: ListGroupsDto) {
    const where = [isNull(schema.groups.archivedAt)];
    if (filters.town) {
      where.push(ilike(schema.groups.town, filters.town));
    }
    if (filters.interest) {
      where.push(ilike(schema.groups.interest, filters.interest));
    }
    if (filters.query) {
      where.push(
        or(
          ilike(schema.groups.name, `%${filters.query}%`),
          ilike(schema.groups.description, `%${filters.query}%`),
        )!,
      );
    }

    return this.db
      .select()
      .from(schema.groups)
      .where(and(...where))
      .orderBy(desc(schema.groups.memberCount), desc(schema.groups.createdAt))
      .limit(filters.limit)
      .offset(filters.offset);
  }

  async listMyGroups(userId: string) {
    return this.db
      .select({
        id: schema.groups.id,
        slug: schema.groups.slug,
        name: schema.groups.name,
        description: schema.groups.description,
        kind: schema.groups.kind,
        town: schema.groups.town,
        interest: schema.groups.interest,
        coverUrl: schema.groups.coverUrl,
        memberCount: schema.groups.memberCount,
        role: schema.groupMembers.role,
        lastReadAt: schema.groupMembers.lastReadAt,
        mutedUntil: schema.groupMembers.mutedUntil,
        joinedAt: schema.groupMembers.joinedAt,
      })
      .from(schema.groupMembers)
      .innerJoin(schema.groups, eq(schema.groups.id, schema.groupMembers.groupId))
      .where(
        and(
          eq(schema.groupMembers.userId, userId),
          isNull(schema.groups.archivedAt),
        ),
      )
      .orderBy(desc(schema.groups.memberCount));
  }

  async getGroupBySlug(slug: string, viewerId?: string) {
    const [group] = await this.db
      .select()
      .from(schema.groups)
      .where(eq(schema.groups.slug, slug))
      .limit(1);
    if (!group) throw new NotFoundException('Group not found');

    let membership: { role: string; mutedUntil: Date | null } | null = null;
    if (viewerId) {
      const [row] = await this.db
        .select({
          role: schema.groupMembers.role,
          mutedUntil: schema.groupMembers.mutedUntil,
        })
        .from(schema.groupMembers)
        .where(
          and(
            eq(schema.groupMembers.groupId, group.id),
            eq(schema.groupMembers.userId, viewerId),
          ),
        )
        .limit(1);
      membership = row ?? null;
    }

    return { ...group, myRole: membership?.role ?? null, mutedUntil: membership?.mutedUntil ?? null };
  }

  /** Used by the socket gateway, which has no HTTP context to throw into. */
  async isMember(groupId: string, userId: string): Promise<boolean> {
    try {
      await this.requireMembership(groupId, userId);
      return true;
    } catch {
      return false;
    }
  }

  private async requireMembership(groupId: string, userId: string) {
    const [member] = await this.db
      .select({ role: schema.groupMembers.role })
      .from(schema.groupMembers)
      .where(
        and(
          eq(schema.groupMembers.groupId, groupId),
          eq(schema.groupMembers.userId, userId),
        ),
      )
      .limit(1);
    if (!member) {
      throw new ForbiddenException('Join this group to see its messages');
    }
    return member;
  }

  async listMembers(groupId: string, viewerId: string, limit = 50, offset = 0) {
    await this.requireMembership(groupId, viewerId);
    return this.db
      .select({
        userId: schema.users.id,
        displayName: schema.users.displayName,
        avatarUrl: schema.users.avatarUrl,
        role: schema.groupMembers.role,
        joinedAt: schema.groupMembers.joinedAt,
      })
      .from(schema.groupMembers)
      .innerJoin(schema.users, eq(schema.users.id, schema.groupMembers.userId))
      .where(eq(schema.groupMembers.groupId, groupId))
      .orderBy(schema.groupMembers.joinedAt)
      .limit(limit)
      .offset(offset);
  }

  /**
   * One page of messages, newest first.
   *
   * Cursor is `before` (an ISO timestamp from the oldest message the client
   * already holds). The client prepends each page, so scrolling up stays cheap
   * no matter how long the group history is.
   */
  async listMessages(
    groupId: string,
    userId: string,
    { before, limit }: ListGroupMessagesDto,
  ) {
    await this.requireMembership(groupId, userId);

    const where = [
      eq(schema.groupMessages.groupId, groupId),
      isNull(schema.groupMessages.deletedAt),
    ];
    if (before) where.push(lt(schema.groupMessages.createdAt, new Date(before)));

    const rows = await this.db
      .select({
        id: schema.groupMessages.id,
        body: schema.groupMessages.body,
        mediaUrl: schema.groupMessages.mediaUrl,
        mediaType: schema.groupMessages.mediaType,
        replyToMessageId: schema.groupMessages.replyToMessageId,
        createdAt: schema.groupMessages.createdAt,
        editedAt: schema.groupMessages.editedAt,
        senderId: schema.groupMessages.senderId,
        senderName: schema.users.displayName,
        senderAvatarUrl: schema.users.avatarUrl,
      })
      .from(schema.groupMessages)
      .innerJoin(schema.users, eq(schema.users.id, schema.groupMessages.senderId))
      .where(and(...where))
      .orderBy(desc(schema.groupMessages.createdAt))
      .limit(limit + 1);

    // One extra row tells us whether another page exists without a second query.
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore ? page[page.length - 1].createdAt : null;

    return { messages: page, hasMore, nextCursor };
  }

  // ── membership ───────────────────────────────────────────────────────────

  async joinGroup(groupId: string, userId: string) {
    const [group] = await this.db
      .select({
        name: schema.groups.name,
        kind: schema.groups.kind,
        createdBy: schema.groups.createdBy,
      })
      .from(schema.groups)
      .where(eq(schema.groups.id, groupId))
      .limit(1);

    const [existing] = await this.db
      .select({ role: schema.groupMembers.role })
      .from(schema.groupMembers)
      .where(
        and(
          eq(schema.groupMembers.groupId, groupId),
          eq(schema.groupMembers.userId, userId),
        ),
      )
      .limit(1);
    if (existing) return { joined: false, role: existing.role };

    await this.db
      .insert(schema.groupMembers)
      .values({ groupId, userId, role: 'member' });

    await this.db
      .update(schema.groups)
      .set({ memberCount: sql`${schema.groups.memberCount} + 1` })
      .where(eq(schema.groups.id, groupId));

    // Only a person's own group notifies on a join. A town group with 400
    // members joining weekly would do nothing but train people to mute us.
    if (group?.kind === 'custom' && group.createdBy && group.createdBy !== userId) {
      const [joiner] = await this.db
        .select({ displayName: schema.users.displayName })
        .from(schema.users)
        .where(eq(schema.users.id, userId))
        .limit(1);

      void this.notifications
        .create(userId, {
          userId: group.createdBy,
          type: 'group_join',
          title: 'Someone joined your group',
          message: `${joiner?.displayName ?? 'Someone'} joined "${group.name}"`,
        })
        .catch(() => undefined);
    }

    return { joined: true, role: 'member' as const };
  }

  async joinByInviteToken(token: string, userId: string) {
    const [invite] = await this.db
      .select()
      .from(schema.groupInvites)
      .where(eq(schema.groupInvites.token, token))
      .limit(1);
    if (!invite) throw new NotFoundException('Invite link is not valid');
    if (invite.revokedAt) throw new BadRequestException('Invite link was revoked');
    if (invite.expiresAt && invite.expiresAt.getTime() < Date.now()) {
      throw new BadRequestException('Invite link has expired');
    }
    if (invite.maxUses !== null && invite.uses >= invite.maxUses) {
      throw new BadRequestException('Invite link has reached its limit');
    }

    const result = await this.joinGroup(invite.groupId, userId);

    // Only count a use when it actually admitted someone new, so re-opening
    // your own link does not burn the invite.
    if (result.joined) {
      await this.db
        .update(schema.groupInvites)
        .set({ uses: sql`${schema.groupInvites.uses} + 1` })
        .where(eq(schema.groupInvites.id, invite.id));
    }

    const [group] = await this.db
      .select({ slug: schema.groups.slug })
      .from(schema.groups)
      .where(eq(schema.groups.id, invite.groupId))
      .limit(1);

    return { ...result, groupSlug: group?.slug ?? null };
  }

  async leaveGroup(groupId: string, userId: string) {
    const member = await this.requireMembership(groupId, userId);

    if (member.role === 'owner') {
      const [{ owners }] = await this.db
        .select({ owners: sql<number>`count(*)::int` })
        .from(schema.groupMembers)
        .where(
          and(
            eq(schema.groupMembers.groupId, groupId),
            eq(schema.groupMembers.role, 'owner'),
          ),
        );
      if (owners <= 1) {
        throw new BadRequestException(
          'You are the only owner. Make someone else an owner first, or archive the group.',
        );
      }
    }

    await this.db
      .delete(schema.groupMembers)
      .where(
        and(
          eq(schema.groupMembers.groupId, groupId),
          eq(schema.groupMembers.userId, userId),
        ),
      );

    await this.db
      .update(schema.groups)
      .set({ memberCount: sql`greatest(${schema.groups.memberCount} - 1, 0)` })
      .where(eq(schema.groups.id, groupId));

    return { left: true };
  }

  async setMuted(groupId: string, userId: string, minutes: number | null) {
    await this.requireMembership(groupId, userId);
    const mutedUntil = minutes === null ? null : new Date(Date.now() + minutes * 60_000);
    await this.db
      .update(schema.groupMembers)
      .set({ mutedUntil })
      .where(
        and(
          eq(schema.groupMembers.groupId, groupId),
          eq(schema.groupMembers.userId, userId),
        ),
      );
    return { mutedUntil };
  }

  /**
   * Unread group messages for one user, as a per-group count plus a total.
   *
   * `last_read_at` has existed on group_members from the start (markRead
   * writes it) but nothing ever read it back, so the app had no way to show a
   * badge. The watermark is COALESCEd with `joined_at` — a member who has
   * never opened the room should not inherit the whole backlog as "unread".
   *
   * One query, not one per group: the Groups tab polls this.
   */
  async unreadSummary(userId: string) {
    const raw = await this.db.execute(sql`
      SELECT gm.group_id,
             COUNT(m.id)::int AS unread
      FROM group_members gm
      LEFT JOIN group_messages m
        ON m.group_id = gm.group_id
       AND m.deleted_at IS NULL
       AND m.sender_id <> gm.user_id
       AND m.created_at > COALESCE(gm.last_read_at, gm.joined_at)
      WHERE gm.user_id = ${userId}
      GROUP BY gm.group_id
    `);

    // db.execute() returns an array-like, not a plain array — same normalisation
    // the radar does. Typing it as an array would compile and then break at
    // runtime the moment the driver changes.
    const list = (Array.isArray(raw) ? raw : []) as {
      group_id: string;
      unread: number | string;
    }[];

    const groups = list.map((r) => ({
      groupId: r.group_id,
      unread: Number(r.unread) || 0,
    }));
    return { total: groups.reduce((n, g) => n + g.unread, 0), groups };
  }

  async markRead(groupId: string, userId: string) {
    await this.requireMembership(groupId, userId);
    await this.db
      .update(schema.groupMembers)
      .set({ lastReadAt: new Date() })
      .where(
        and(
          eq(schema.groupMembers.groupId, groupId),
          eq(schema.groupMembers.userId, userId),
        ),
      );
    return { read: true };
  }

  // ── moderation ───────────────────────────────────────────────────────────

  async removeMember(groupId: string, actorId: string, targetId: string) {
    const actor = await this.requireMembership(groupId, actorId);
    if (actor.role !== 'owner' && actor.role !== 'admin') {
      throw new ForbiddenException('Only owners and admins can remove members');
    }
    if (actorId === targetId) {
      throw new BadRequestException('Use leave instead of removing yourself');
    }

    const [target] = await this.db
      .select({ role: schema.groupMembers.role })
      .from(schema.groupMembers)
      .where(
        and(
          eq(schema.groupMembers.groupId, groupId),
          eq(schema.groupMembers.userId, targetId),
        ),
      )
      .limit(1);
    if (!target) throw new NotFoundException('That person is not in this group');
    if (target.role === 'owner') {
      throw new ForbiddenException('An owner cannot be removed');
    }

    await this.db
      .delete(schema.groupMembers)
      .where(
        and(
          eq(schema.groupMembers.groupId, groupId),
          eq(schema.groupMembers.userId, targetId),
        ),
      );
    await this.db
      .update(schema.groups)
      .set({ memberCount: sql`greatest(${schema.groups.memberCount} - 1, 0)` })
      .where(eq(schema.groups.id, groupId));

    return { removed: true };
  }

  async report(
    groupId: string,
    reporterId: string,
    dto: ReportGroupContentDto,
  ) {
    await this.requireMembership(groupId, reporterId);

    // A message report has to point at a message in this same group; otherwise
    // a moderator reading the report could be looking at the wrong thread.
    if (dto.messageId) {
      const [message] = await this.db
        .select({ id: schema.groupMessages.id })
        .from(schema.groupMessages)
        .where(
          and(
            eq(schema.groupMessages.id, dto.messageId),
            eq(schema.groupMessages.groupId, groupId),
          ),
        )
        .limit(1);
      if (!message) throw new NotFoundException('Message not found in this group');
    }

    const [report] = await this.db
      .insert(schema.groupReports)
      .values({
        groupId,
        messageId: dto.messageId ?? null,
        reportedUserId: dto.reportedUserId ?? null,
        reporterId,
        reason: dto.reason,
        details: dto.details ?? null,
      })
      .returning();

    return report;
  }

  // ── messages ─────────────────────────────────────────────────────────────

  async postMessage(
    groupId: string,
    senderId: string,
    dto: PostGroupMessageDto,
  ) {
    await this.requireMembership(groupId, senderId);

    const [group] = await this.db
      .select({ archivedAt: schema.groups.archivedAt })
      .from(schema.groups)
      .where(eq(schema.groups.id, groupId))
      .limit(1);
    if (!group) throw new NotFoundException('Group not found');
    if (group.archivedAt) {
      throw new BadRequestException('This group has been archived');
    }

    const [message] = await this.db
      .insert(schema.groupMessages)
      .values({
        groupId,
        senderId,
        body: dto.body ?? null,
        mediaUrl: dto.mediaUrl ?? null,
        mediaType: dto.mediaType ?? null,
        replyToMessageId: dto.replyToMessageId ?? null,
      })
      .returning();

    return message;
  }

  async deleteMessage(groupId: string, actorId: string, messageId: string) {
    const actor = await this.requireMembership(groupId, actorId);

    const [message] = await this.db
      .select({
        senderId: schema.groupMessages.senderId,
      })
      .from(schema.groupMessages)
      .where(
        and(
          eq(schema.groupMessages.id, messageId),
          eq(schema.groupMessages.groupId, groupId),
        ),
      )
      .limit(1);
    if (!message) throw new NotFoundException('Message not found');

    const isModerator = actor.role === 'owner' || actor.role === 'admin';
    if (message.senderId !== actorId && !isModerator) {
      throw new ForbiddenException('You can only delete your own messages');
    }

    await this.db
      .update(schema.groupMessages)
      .set({ deletedAt: new Date() })
      .where(eq(schema.groupMessages.id, messageId));

    return { deleted: true };
  }

  // ── invites ──────────────────────────────────────────────────────────────

  async createInvite(
    groupId: string,
    userId: string,
    expiresInHours?: number,
    maxUses?: number,
  ) {
    const member = await this.requireMembership(groupId, userId);
    if (member.role !== 'owner' && member.role !== 'admin') {
      throw new ForbiddenException('Only owners and admins can create invite links');
    }

    const token = crypto.randomUUID().replace(/-/g, '').slice(0, 22);
    const [invite] = await this.db
      .insert(schema.groupInvites)
      .values({
        groupId,
        token,
        createdBy: userId,
        expiresAt: expiresInHours
          ? new Date(Date.now() + expiresInHours * 3_600_000)
          : null,
        maxUses: maxUses ?? null,
      })
      .returning();

    return invite;
  }

  async revokeInvite(groupId: string, userId: string, inviteId: string) {
    const member = await this.requireMembership(groupId, userId);
    if (member.role !== 'owner' && member.role !== 'admin') {
      throw new ForbiddenException('Only owners and admins can revoke invite links');
    }
    await this.db
      .update(schema.groupInvites)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(schema.groupInvites.id, inviteId),
          eq(schema.groupInvites.groupId, groupId),
        ),
      );
    return { revoked: true };
  }

  // ── housekeeping ─────────────────────────────────────────────────────────

  /**
   * Recomputes member_count from the membership table.
   *
   * The counter is denormalised for list speed, which means it can drift if a
   * delete path is ever interrupted. This repairs it instead of leaving a group
   * advertising 5,000 members it does not have.
   */
  async recountMembers(groupId: string) {
    const [{ total }] = await this.db
      .select({ total: sql<number>`count(*)::int` })
      .from(schema.groupMembers)
      .where(eq(schema.groupMembers.groupId, groupId));
    await this.db
      .update(schema.groups)
      .set({ memberCount: total, updatedAt: new Date() })
      .where(eq(schema.groups.id, groupId));
    return { memberCount: total };
  }
}
