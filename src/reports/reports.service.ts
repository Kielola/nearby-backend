import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, count, countDistinct, desc, eq, inArray } from 'drizzle-orm';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DRIZZLE } from '../database/database.module';
import * as schema from '../database/all-schema';
import type { CreateReportDto, ListReportsDto, ResolveReportDto } from './reports.dto';

// Matches the threshold the old frontend enforced client-side (reportsCount >= 10
// hid a user from radar) — now a real server-side ban.
const AUTO_BAN_REPORT_THRESHOLD = 10;

@Injectable()
export class ReportsService {
  constructor(@Inject(DRIZZLE) private readonly db: PostgresJsDatabase<typeof schema>) {}

  /**
   * Who owns the thing being reported.
   *
   * A listing belongs to its vendor, a post to the seller who wrote it, a group
   * message to its sender. Resolving this on the server is what makes the
   * auto-ban threshold honest: a client cannot report a listing *and* claim it
   * was posted by somebody else.
   */
  private async resolveOwner(
    targetType: string,
    targetId: string,
  ): Promise<{ ownerUserId: string | null; exists: boolean }> {
    if (targetType === 'user') {
      const [user] = await this.db
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(eq(schema.users.id, targetId))
        .limit(1);
      return { ownerUserId: user?.id ?? null, exists: Boolean(user) };
    }

    if (targetType === 'listing') {
      const [row] = await this.db
        .select({ owner: schema.vendors.userId })
        .from(schema.listings)
        .innerJoin(schema.vendors, eq(schema.vendors.id, schema.listings.vendorId))
        .where(eq(schema.listings.id, targetId))
        .limit(1);
      return { ownerUserId: row?.owner ?? null, exists: Boolean(row) };
    }

    if (targetType === 'post') {
      const [row] = await this.db
        .select({ owner: schema.vendorPosts.vendorId })
        .from(schema.vendorPosts)
        .where(eq(schema.vendorPosts.id, targetId))
        .limit(1);
      if (!row) return { ownerUserId: null, exists: false };
      const [vendor] = await this.db
        .select({ owner: schema.vendors.userId })
        .from(schema.vendors)
        .where(eq(schema.vendors.id, row.owner))
        .limit(1);
      return { ownerUserId: vendor?.owner ?? null, exists: Boolean(vendor) };
    }

    const [row] = await this.db
      .select({ owner: schema.groupMessages.senderId })
      .from(schema.groupMessages)
      .where(eq(schema.groupMessages.id, targetId))
      .limit(1);
    return { ownerUserId: row?.owner ?? null, exists: Boolean(row) };
  }

  async create(reporterId: string, dto: CreateReportDto) {
    const { ownerUserId, exists } = await this.resolveOwner(dto.targetType, dto.targetId);
    if (!exists) throw new NotFoundException('That is no longer here');

    if (!ownerUserId) {
      throw new BadRequestException('That report cannot be filed');
    }
    if (reporterId === ownerUserId) {
      throw new BadRequestException("Can't report yourself");
    }

    const [existing] = await this.db
      .select({ id: schema.reports.id })
      .from(schema.reports)
      .where(
        and(
          eq(schema.reports.reporterId, reporterId),
          eq(schema.reports.targetType, dto.targetType),
          eq(schema.reports.targetId, dto.targetId),
        ),
      )
      .limit(1);
    if (existing) throw new ConflictException('You have already reported this');

    const [report] = await this.db
      .insert(schema.reports)
      .values({
        reporterId,
        reportedUserId: ownerUserId,
        targetType: dto.targetType,
        targetId: dto.targetId,
        reason: dto.reason,
      })
      .returning();

    // The threshold counts *people*, not reports of one item: ten people each
    // reporting a different listing by the same seller is still ten people
    // saying that seller is a problem.
    const [{ value: reportCount }] = await this.db
      .select({ value: countDistinct(schema.reports.reporterId) })
      .from(schema.reports)
      .where(eq(schema.reports.reportedUserId, ownerUserId));

    let banned = false;
    if (reportCount >= AUTO_BAN_REPORT_THRESHOLD) {
      await this.db
        .update(schema.users)
        .set({ banned: true })
        .where(eq(schema.users.id, ownerUserId));
      banned = true;
    }

    return { report, reportCount, banned };
  }

  /** The moderation queue. Open first, oldest first — the person waiting longest. */
  async list(dto: ListReportsDto) {
    const where =
      dto.status === 'all' ? undefined : eq(schema.reports.status, dto.status);

    const rows = await this.db
      .select({
        id: schema.reports.id,
        targetType: schema.reports.targetType,
        targetId: schema.reports.targetId,
        reason: schema.reports.reason,
        status: schema.reports.status,
        createdAt: schema.reports.createdAt,
        resolvedAt: schema.reports.resolvedAt,
        resolutionNote: schema.reports.resolutionNote,
        reporterId: schema.reports.reporterId,
        ownerUserId: schema.reports.reportedUserId,
      })
      .from(schema.reports)
      .where(where)
      .orderBy(
        dto.status === 'open'
          ? schema.reports.createdAt
          : desc(schema.reports.createdAt),
      )
      .limit(dto.limit);

    if (rows.length === 0) return { reports: [] };

    // Names and previews in one round trip each, not one per row.
    const userIds = Array.from(
      new Set(rows.flatMap((r) => [r.reporterId, r.ownerUserId]).filter(Boolean) as string[]),
    );
    const people = await this.db
      .select({
        id: schema.users.id,
        displayName: schema.users.displayName,
        banned: schema.users.banned,
      })
      .from(schema.users)
      .where(inArray(schema.users.id, userIds));
    const byId = new Map(people.map((p) => [p.id, p]));

    const listingIds = rows.filter((r) => r.targetType === 'listing').map((r) => r.targetId!);
    const postIds = rows.filter((r) => r.targetType === 'post').map((r) => r.targetId!);
    const messageIds = rows
      .filter((r) => r.targetType === 'group_message')
      .map((r) => r.targetId!);

    const [listings, posts, messages] = await Promise.all([
      listingIds.length
        ? this.db
            .select({ id: schema.listings.id, title: schema.listings.title })
            .from(schema.listings)
            .where(inArray(schema.listings.id, listingIds))
        : Promise.resolve([]),
      postIds.length
        ? this.db
            .select({ id: schema.vendorPosts.id, body: schema.vendorPosts.caption })
            .from(schema.vendorPosts)
            .where(inArray(schema.vendorPosts.id, postIds))
        : Promise.resolve([]),
      messageIds.length
        ? this.db
            .select({ id: schema.groupMessages.id, body: schema.groupMessages.body })
            .from(schema.groupMessages)
            .where(inArray(schema.groupMessages.id, messageIds))
        : Promise.resolve([]),
    ]);

    const previews = new Map<string, string | null>([
      ...listings.map((l) => [l.id, l.title] as [string, string | null]),
      ...posts.map((p) => [p.id, p.body] as [string, string | null]),
      ...messages.map((m) => [m.id, m.body] as [string, string | null]),
    ]);

    return {
      reports: rows.map((row) => ({
        ...row,
        reporterName: byId.get(row.reporterId)?.displayName ?? 'Unknown',
        targetName: byId.get(row.ownerUserId)?.displayName ?? 'Unknown',
        targetIsBanned: byId.get(row.ownerUserId)?.banned ?? false,
        // Null when the reported thing has since been deleted. The report is
        // still the record of what happened.
        targetPreview: row.targetType === 'user' ? null : (previews.get(row.targetId!) ?? null),
      })),
    };
  }

  async resolve(reportId: string, adminId: string, dto: ResolveReportDto) {
    const [report] = await this.db
      .select()
      .from(schema.reports)
      .where(eq(schema.reports.id, reportId))
      .limit(1);
    if (!report) throw new NotFoundException('Report not found');

    const [updated] = await this.db
      .update(schema.reports)
      .set({
        status: dto.action,
        resolvedAt: new Date(),
        resolvedBy: adminId,
        resolutionNote: dto.note ?? null,
      })
      .where(eq(schema.reports.id, reportId))
      .returning();

    if (dto.banTarget) {
      await this.db
        .update(schema.users)
        .set({ banned: true })
        .where(eq(schema.users.id, report.reportedUserId));
    }

    return { report: updated, banned: dto.banTarget };
  }

  /** The numbers the admin header shows. */
  async overview() {
    const [[open], [all], [users], [vendors], [listings]] = await Promise.all([
      this.db.select({ value: count() }).from(schema.reports).where(eq(schema.reports.status, 'open')),
      this.db.select({ value: count() }).from(schema.reports),
      this.db.select({ value: count() }).from(schema.users),
      this.db.select({ value: count() }).from(schema.vendors),
      this.db.select({ value: count() }).from(schema.listings),
    ]);

    return {
      openReports: Number(open?.value ?? 0),
      totalReports: Number(all?.value ?? 0),
      users: Number(users?.value ?? 0),
      vendors: Number(vendors?.value ?? 0),
      listings: Number(listings?.value ?? 0),
    };
  }
}
