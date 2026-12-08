import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, desc, eq, isNull, lt, sql, ilike, or, inArray } from 'drizzle-orm';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DRIZZLE } from '../database/database.module';
import * as schema from '../database/all-schema';
import { NotificationsService } from '../notifications/notifications.service';
import {
  CreateCommentDto,
  CreateListingDto,
  CreateReviewDto,
  ListCommentsDto,
  ListListingsDto,
  UpdateListingDto,
  UpsertVendorDto,
  CreatePostDto,
  ListPostsDto,
  PostCommentDto,
} from './market.dto';

/**
 * Marketplace.
 *
 * Two rules run through this file:
 *
 * 1. Nothing is charged. Prices are what the seller asks; there is no order,
 *    no escrow, no payout here. The buyer and seller talk and settle themselves.
 * 2. A distance is only ever computed from real coordinates. If either side is
 *    missing, `distanceKm` comes back null and the card says nothing — it does
 *    not fall back to a flattering "500m away".
 */

@Injectable()
export class MarketService {
  constructor(
    @Inject(DRIZZLE) private readonly db: PostgresJsDatabase<typeof schema>,
    private readonly notifications: NotificationsService,
  ) {}

  // ── vendors ──────────────────────────────────────────────────────────────

  async upsertVendor(userId: string, dto: UpsertVendorDto) {
    const [existing] = await this.db
      .select({ id: schema.vendors.id })
      .from(schema.vendors)
      .where(eq(schema.vendors.userId, userId))
      .limit(1);

    if (existing) {
      const [updated] = await this.db
        .update(schema.vendors)
        .set({
          displayName: dto.displayName,
          about: dto.about ?? null,
          avatarUrl: dto.avatarUrl ?? null,
          town: dto.town ?? null,
          latitude: dto.latitude ?? null,
          longitude: dto.longitude ?? null,
          // Only overwritten when supplied: a seller editing their shop from a
          // screen that does not show this field must not silently lose it.
          ...(dto.whatsappPhone ? { whatsappPhone: dto.whatsappPhone } : {}),
          updatedAt: new Date(),
        })
        .where(eq(schema.vendors.id, existing.id))
        .returning();
      return updated;
    }

    const [created] = await this.db
      .insert(schema.vendors)
      .values({
        userId,
        displayName: dto.displayName,
        about: dto.about ?? null,
        avatarUrl: dto.avatarUrl ?? null,
        town: dto.town ?? null,
        latitude: dto.latitude ?? null,
        longitude: dto.longitude ?? null,
        whatsappPhone: dto.whatsappPhone ?? null,
      })
      .returning();
    return created;
  }

  async getVendorForUser(userId: string) {
    const [vendor] = await this.db
      .select()
      .from(schema.vendors)
      .where(eq(schema.vendors.userId, userId))
      .limit(1);
    return vendor ?? null;
  }

  /** A seller profile with their live listings and the review aggregate. */
  async getVendorProfile(vendorId: string, viewerId?: string) {
    const [vendor] = await this.db
      .select()
      .from(schema.vendors)
      .where(eq(schema.vendors.id, vendorId))
      .limit(1);
    if (!vendor) throw new NotFoundException('Seller not found');

    const listings = await this.db
      .select()
      .from(schema.listings)
      .where(
        and(
          eq(schema.listings.vendorId, vendorId),
          eq(schema.listings.status, 'active'),
        ),
      )
      .orderBy(desc(schema.listings.createdAt))
      .limit(20);

    const reviews = await this.db
      .select({
        id: schema.vendorReviews.id,
        rating: schema.vendorReviews.rating,
        body: schema.vendorReviews.body,
        createdAt: schema.vendorReviews.createdAt,
        reviewerId: schema.vendorReviews.reviewerId,
        reviewerName: schema.users.displayName,
        reviewerAvatarUrl: schema.users.avatarUrl,
      })
      .from(schema.vendorReviews)
      .innerJoin(schema.users, eq(schema.users.id, schema.vendorReviews.reviewerId))
      .where(eq(schema.vendorReviews.vendorId, vendorId))
      .orderBy(desc(schema.vendorReviews.createdAt))
      .limit(20);

    let isFollowing = false;
    if (viewerId) {
      const [follow] = await this.db
        .select({ userId: schema.vendorFollows.userId })
        .from(schema.vendorFollows)
        .where(
          and(
            eq(schema.vendorFollows.vendorId, vendorId),
            eq(schema.vendorFollows.userId, viewerId),
          ),
        )
        .limit(1);
      isFollowing = Boolean(follow);
    }

    return {
      ...vendor,
      // Null rather than 0 when nobody has reviewed: "not rated yet" is not the
      // same statement as "rated zero".
      ratingAverage:
        vendor.ratingCount > 0
          ? Math.round((vendor.ratingSum / vendor.ratingCount) * 10) / 10
          : null,
      listings,
      reviews,
      isFollowing,
    };
  }

  async follow(vendorId: string, userId: string) {
    await this.db
      .insert(schema.vendorFollows)
      .values({ vendorId, userId })
      // Idempotent: following twice is not an error, it is the same state.
      .onConflictDoNothing();
    return { following: true };
  }

  async unfollow(vendorId: string, userId: string) {
    await this.db
      .delete(schema.vendorFollows)
      .where(
        and(
          eq(schema.vendorFollows.vendorId, vendorId),
          eq(schema.vendorFollows.userId, userId),
        ),
      );
    return { following: false };
  }

  // ── listings ─────────────────────────────────────────────────────────────

  private async requireVendor(userId: string) {
    const vendor = await this.getVendorForUser(userId);
    if (!vendor) {
      throw new BadRequestException(
        'Create a seller profile before posting a listing',
      );
    }
    return vendor;
  }

  async createListing(userId: string, dto: CreateListingDto) {
    const vendor = await this.requireVendor(userId);

    const [listing] = await this.db
      .insert(schema.listings)
      .values({
        vendorId: vendor.id,
        title: dto.title,
        description: dto.description ?? null,
        priceKobo: dto.priceKobo ?? null,
        isNegotiable: dto.isNegotiable ?? true,
        category: dto.category ?? null,
        condition: dto.condition ?? 'used',
        town: dto.town ?? vendor.town ?? null,
        // Falling back to the seller's own coordinates means distance works for
        // every listing, not only the ones where the seller remembered to set it.
        latitude: dto.latitude ?? vendor.latitude ?? null,
        longitude: dto.longitude ?? vendor.longitude ?? null,
      })
      .returning();

    if (dto.photos?.length) {
      await this.db.insert(schema.listingMedia).values(
        dto.photos.map((url, index) => ({
          listingId: listing.id,
          url,
          position: index,
        })),
      );
    }

    return this.getListing(listing.id, userId);
  }

  async updateListing(
    listingId: string,
    userId: string,
    dto: UpdateListingDto,
  ) {
    const vendor = await this.requireVendor(userId);
    const [listing] = await this.db
      .select({ vendorId: schema.listings.vendorId })
      .from(schema.listings)
      .where(eq(schema.listings.id, listingId))
      .limit(1);
    if (!listing) throw new NotFoundException('Listing not found');
    if (listing.vendorId !== vendor.id) {
      throw new ForbiddenException('You can only edit your own listings');
    }

    await this.db
      .update(schema.listings)
      .set({
        ...(dto.title !== undefined ? { title: dto.title } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description }
          : {}),
        ...(dto.priceKobo !== undefined ? { priceKobo: dto.priceKobo } : {}),
        ...(dto.isNegotiable !== undefined
          ? { isNegotiable: dto.isNegotiable }
          : {}),
        ...(dto.category !== undefined ? { category: dto.category } : {}),
        ...(dto.condition !== undefined ? { condition: dto.condition } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        updatedAt: new Date(),
      })
      .where(eq(schema.listings.id, listingId));

    if (dto.photos) {
      await this.db
        .delete(schema.listingMedia)
        .where(eq(schema.listingMedia.listingId, listingId));
      if (dto.photos.length) {
        await this.db.insert(schema.listingMedia).values(
          dto.photos.map((url, index) => ({
            listingId,
            url,
            position: index,
          })),
        );
      }
    }

    return this.getListing(listingId, userId);
  }

  /**
   * Browse.
   *
   * Distance is calculated in SQL from the caller's coordinates so that
   * `maxKm` filters correctly — filtering on the client would show a full page
   * of results and then hide half of them.
   */
  async listListings(dto: ListListingsDto, viewerId?: string) {
    const where = [
      eq(schema.listings.status, 'active'),
      eq(schema.vendors.userId, schema.vendors.userId), // no-op; keeps the join honest
    ];

    if (dto.mine) {
      // Scoped to the caller's own vendor row. Someone who has never sold
      // anything gets an empty page, not everyone else's listings.
      const [vendor] = viewerId
        ? await this.db
            .select({ id: schema.vendors.id })
            .from(schema.vendors)
            .where(eq(schema.vendors.userId, viewerId))
            .limit(1)
        : [];
      if (!vendor) return { listings: [], hasMore: false, nextCursor: null };

      where.shift();
      where.unshift(inArray(schema.listings.status, ['active', 'sold', 'hidden']));
      where.push(eq(schema.listings.vendorId, vendor.id));
    }

    if (dto.category) where.push(ilike(schema.listings.category, dto.category));
    if (dto.town) where.push(ilike(schema.listings.town, dto.town));
    if (dto.query) {
      where.push(
        or(
          ilike(schema.listings.title, `%${dto.query}%`),
          ilike(schema.listings.description, `%${dto.query}%`),
        )!,
      );
    }
    if (dto.before) where.push(lt(schema.listings.createdAt, new Date(dto.before)));

    const hasPoint = dto.lat !== undefined && dto.lng !== undefined;
    // Haversine, in kilometres. Only evaluated when both sides have real
    // coordinates; otherwise the column is null and the client shows nothing.
    const distanceExpr = hasPoint
      ? sql<number | null>`(
          6371 * acos(
            least(1, greatest(-1,
              cos(radians(${dto.lat})) * cos(radians(${schema.listings.latitude})) *
              cos(radians(${schema.listings.longitude}) - radians(${dto.lng})) +
              sin(radians(${dto.lat})) * sin(radians(${schema.listings.latitude}))
            ))
          )
        )`
      : sql<number | null>`null`;

    if (hasPoint && dto.maxKm) {
      where.push(sql`${distanceExpr} <= ${dto.maxKm}`);
    }

    const rows = await this.db
      .select({
        id: schema.listings.id,
        title: schema.listings.title,
        description: schema.listings.description,
        priceKobo: schema.listings.priceKobo,
        isNegotiable: schema.listings.isNegotiable,
        category: schema.listings.category,
        condition: schema.listings.condition,
        town: schema.listings.town,
        latitude: schema.listings.latitude,
        longitude: schema.listings.longitude,
        status: schema.listings.status,
        commentCount: schema.listings.commentCount,
        saveCount: schema.listings.saveCount,
        createdAt: schema.listings.createdAt,
        distanceKm: distanceExpr,
        vendorId: schema.vendors.id,
        vendorName: schema.vendors.displayName,
        vendorAvatarUrl: schema.vendors.avatarUrl,
        vendorIsVerified: schema.vendors.isVerified,
        vendorRatingCount: schema.vendors.ratingCount,
        vendorRatingSum: schema.vendors.ratingSum,
        coverUrl: sql<string | null>`(
          select url from listing_media
          where listing_media.listing_id = ${schema.listings.id}
          order by position asc limit 1
        )`,
      })
      .from(schema.listings)
      .innerJoin(schema.vendors, eq(schema.vendors.id, schema.listings.vendorId))
      .where(and(...where))
      .orderBy(desc(schema.listings.createdAt))
      .limit(dto.limit + 1);

    const hasMore = rows.length > dto.limit;
    const page = hasMore ? rows.slice(0, dto.limit) : rows;
    const nextCursor = hasMore ? page[page.length - 1].createdAt : null;

    return {
      listings: page.map((row) => ({
        ...row,
        // A rating only exists when there are reviews behind it.
        vendorRating:
          row.vendorRatingCount > 0
            ? Math.round((row.vendorRatingSum / row.vendorRatingCount) * 10) / 10
            : null,
      })),
      hasMore,
      nextCursor,
    };
  }

  async listSaved(userId: string) {
    const rows = await this.db
      .select({
        id: schema.listings.id,
        title: schema.listings.title,
        description: schema.listings.description,
        priceKobo: schema.listings.priceKobo,
        isNegotiable: schema.listings.isNegotiable,
        category: schema.listings.category,
        condition: schema.listings.condition,
        town: schema.listings.town,
        status: schema.listings.status,
        commentCount: schema.listings.commentCount,
        saveCount: schema.listings.saveCount,
        createdAt: schema.listings.createdAt,
        savedAt: schema.savedListings.createdAt,
        vendorId: schema.vendors.id,
        vendorName: schema.vendors.displayName,
        vendorAvatarUrl: schema.vendors.avatarUrl,
        vendorIsVerified: schema.vendors.isVerified,
        vendorRatingCount: schema.vendors.ratingCount,
        vendorRatingSum: schema.vendors.ratingSum,
        coverUrl: sql<string | null>`(
          select url from listing_media
          where listing_media.listing_id = ${schema.listings.id}
          order by position asc limit 1
        )`,
      })
      .from(schema.savedListings)
      .innerJoin(schema.listings, eq(schema.listings.id, schema.savedListings.listingId))
      .innerJoin(schema.vendors, eq(schema.vendors.id, schema.listings.vendorId))
      .where(
        and(eq(schema.savedListings.userId, userId), eq(schema.listings.status, 'active')),
      )
      // Most recently saved first — that is the order people remember.
      .orderBy(desc(schema.savedListings.createdAt))
      .limit(50);

    return {
      listings: rows.map((row) => ({
        ...row,
        // No coordinates are supplied here, so distance stays null rather than
        // being guessed from a town name.
        distanceKm: null,
        vendorRating:
          row.vendorRatingCount > 0
            ? Math.round((row.vendorRatingSum / row.vendorRatingCount) * 10) / 10
            : null,
      })),
      hasMore: false,
      nextCursor: null,
    };
  }

  async getListing(listingId: string, viewerId?: string) {
    const [listing] = await this.db
      .select({
        id: schema.listings.id,
        title: schema.listings.title,
        description: schema.listings.description,
        priceKobo: schema.listings.priceKobo,
        isNegotiable: schema.listings.isNegotiable,
        category: schema.listings.category,
        condition: schema.listings.condition,
        town: schema.listings.town,
        latitude: schema.listings.latitude,
        longitude: schema.listings.longitude,
        status: schema.listings.status,
        viewCount: schema.listings.viewCount,
        saveCount: schema.listings.saveCount,
        commentCount: schema.listings.commentCount,
        createdAt: schema.listings.createdAt,
        vendorId: schema.vendors.id,
        vendorUserId: schema.vendors.userId,
        vendorName: schema.vendors.displayName,
        vendorAbout: schema.vendors.about,
        vendorAvatarUrl: schema.vendors.avatarUrl,
        vendorTown: schema.vendors.town,
        vendorWhatsappPhone: schema.vendors.whatsappPhone,
        vendorIsVerified: schema.vendors.isVerified,
        vendorRatingCount: schema.vendors.ratingCount,
        vendorRatingSum: schema.vendors.ratingSum,
      })
      .from(schema.listings)
      .innerJoin(schema.vendors, eq(schema.vendors.id, schema.listings.vendorId))
      .where(eq(schema.listings.id, listingId))
      .limit(1);

    if (!listing) throw new NotFoundException('Listing not found');

    const photos = await this.db
      .select({ id: schema.listingMedia.id, url: schema.listingMedia.url })
      .from(schema.listingMedia)
      .where(eq(schema.listingMedia.listingId, listingId))
      .orderBy(schema.listingMedia.position);

    let isSaved = false;
    if (viewerId) {
      const [saved] = await this.db
        .select({ userId: schema.savedListings.userId })
        .from(schema.savedListings)
        .where(
          and(
            eq(schema.savedListings.listingId, listingId),
            eq(schema.savedListings.userId, viewerId),
          ),
        )
        .limit(1);
      isSaved = Boolean(saved);

      // View counting ignores the seller looking at their own advert.
      if (viewerId !== listing.vendorUserId) {
        await this.db
          .update(schema.listings)
          .set({ viewCount: sql`${schema.listings.viewCount} + 1` })
          .where(eq(schema.listings.id, listingId));
      }
    }

    return {
      ...listing,
      photos,
      isSaved,
      vendorRating:
        listing.vendorRatingCount > 0
          ? Math.round((listing.vendorRatingSum / listing.vendorRatingCount) * 10) / 10
          : null,
    };
  }

  async deleteListing(listingId: string, userId: string) {
    const vendor = await this.requireVendor(userId);
    const [listing] = await this.db
      .select({ vendorId: schema.listings.vendorId })
      .from(schema.listings)
      .where(eq(schema.listings.id, listingId))
      .limit(1);
    if (!listing) throw new NotFoundException('Listing not found');
    if (listing.vendorId !== vendor.id) {
      throw new ForbiddenException('You can only remove your own listings');
    }
    // Hidden rather than deleted: a buyer may hold a link to it, and hiding
    // keeps the reviews and comments intact for moderation.
    await this.db
      .update(schema.listings)
      .set({ status: 'hidden', updatedAt: new Date() })
      .where(eq(schema.listings.id, listingId));
    return { hidden: true };
  }

  async toggleSave(listingId: string, userId: string) {
    const [existing] = await this.db
      .select({ userId: schema.savedListings.userId })
      .from(schema.savedListings)
      .where(
        and(
          eq(schema.savedListings.listingId, listingId),
          eq(schema.savedListings.userId, userId),
        ),
      )
      .limit(1);

    if (existing) {
      await this.db
        .delete(schema.savedListings)
        .where(
          and(
            eq(schema.savedListings.listingId, listingId),
            eq(schema.savedListings.userId, userId),
          ),
        );
      await this.db
        .update(schema.listings)
        .set({ saveCount: sql`greatest(${schema.listings.saveCount} - 1, 0)` })
        .where(eq(schema.listings.id, listingId));
      return { saved: false };
    }

    await this.db.insert(schema.savedListings).values({ listingId, userId });
    await this.db
      .update(schema.listings)
      .set({ saveCount: sql`${schema.listings.saveCount} + 1` })
      .where(eq(schema.listings.id, listingId));
    return { saved: true };
  }

  // ── comments (the part Jiji does not have) ───────────────────────────────

  async addComment(listingId: string, userId: string, dto: CreateCommentDto) {
    const [listing] = await this.db
      .select({
        id: schema.listings.id,
        title: schema.listings.title,
        status: schema.listings.status,
        vendorUserId: schema.vendors.userId,
      })
      .from(schema.listings)
      .innerJoin(schema.vendors, eq(schema.vendors.id, schema.listings.vendorId))
      .where(eq(schema.listings.id, listingId))
      .limit(1);
    if (!listing) throw new NotFoundException('Listing not found');
    if (listing.status === 'hidden') {
      throw new BadRequestException('This listing is no longer available');
    }

    const [comment] = await this.db
      .insert(schema.listingComments)
      .values({ listingId, userId, body: dto.body })
      .returning();

    await this.db
      .update(schema.listings)
      .set({ commentCount: sql`${schema.listings.commentCount} + 1` })
      .where(eq(schema.listings.id, listingId));

    const [author] = await this.db
      .select({
        displayName: schema.users.displayName,
        avatarUrl: schema.users.avatarUrl,
      })
      .from(schema.users)
      .where(eq(schema.users.id, userId))
      .limit(1);

    // Never notify yourself: a seller replying in their own comment thread is
    // a conversation, not news.
    if (listing.vendorUserId !== userId) {
      void this.notifications
        .create(userId, {
          userId: listing.vendorUserId,
          type: 'market_comment',
          title: 'New comment on your listing',
          message: `${author?.displayName ?? 'Someone'} commented on "${listing.title}"`,
        })
        .catch(() => undefined);
    }

    return {
      ...comment,
      authorName: author?.displayName ?? 'Neighbor',
      authorAvatarUrl: author?.avatarUrl ?? null,
    };
  }

  async listComments(listingId: string, dto: ListCommentsDto) {
    const where = [
      eq(schema.listingComments.listingId, listingId),
      isNull(schema.listingComments.deletedAt),
    ];
    if (dto.before) {
      where.push(lt(schema.listingComments.createdAt, new Date(dto.before)));
    }

    const rows = await this.db
      .select({
        id: schema.listingComments.id,
        body: schema.listingComments.body,
        createdAt: schema.listingComments.createdAt,
        userId: schema.listingComments.userId,
        authorName: schema.users.displayName,
        authorAvatarUrl: schema.users.avatarUrl,
      })
      .from(schema.listingComments)
      .innerJoin(schema.users, eq(schema.users.id, schema.listingComments.userId))
      .where(and(...where))
      .orderBy(desc(schema.listingComments.createdAt))
      .limit(dto.limit + 1);

    const hasMore = rows.length > dto.limit;
    const page = hasMore ? rows.slice(0, dto.limit) : rows;
    return {
      comments: page,
      hasMore,
      nextCursor: hasMore ? page[page.length - 1].createdAt : null,
    };
  }

  async deleteComment(commentId: string, userId: string) {
    const [comment] = await this.db
      .select({ userId: schema.listingComments.userId, listingId: schema.listingComments.listingId })
      .from(schema.listingComments)
      .where(eq(schema.listingComments.id, commentId))
      .limit(1);
    if (!comment) throw new NotFoundException('Comment not found');
    if (comment.userId !== userId) {
      throw new ForbiddenException('You can only delete your own comments');
    }
    await this.db
      .update(schema.listingComments)
      .set({ deletedAt: new Date() })
      .where(eq(schema.listingComments.id, commentId));
    await this.db
      .update(schema.listings)
      .set({
        commentCount: sql`greatest(${schema.listings.commentCount} - 1, 0)`,
      })
      .where(eq(schema.listings.id, comment.listingId));
    return { deleted: true };
  }

  // ── reviews ──────────────────────────────────────────────────────────────

  async upsertReview(vendorId: string, reviewerId: string, dto: CreateReviewDto) {
    const [vendor] = await this.db
      .select({ userId: schema.vendors.userId })
      .from(schema.vendors)
      .where(eq(schema.vendors.id, vendorId))
      .limit(1);
    if (!vendor) throw new NotFoundException('Seller not found');
    if (vendor.userId === reviewerId) {
      throw new ForbiddenException('You cannot review yourself');
    }

    // Upsert on (vendor, reviewer): a second visit edits the first review
    // instead of inflating the average.
    await this.db
      .insert(schema.vendorReviews)
      .values({
        vendorId,
        reviewerId,
        rating: dto.rating,
        body: dto.body ?? null,
        listingId: dto.listingId ?? null,
      })
      .onConflictDoUpdate({
        target: [schema.vendorReviews.vendorId, schema.vendorReviews.reviewerId],
        set: {
          rating: dto.rating,
          body: dto.body ?? null,
          listingId: dto.listingId ?? null,
          updatedAt: new Date(),
        },
      });

    const [agg] = await this.db
      .select({
        sum: sql<number>`coalesce(sum(${schema.vendorReviews.rating}), 0)::int`,
        count: sql<number>`count(*)::int`,
      })
      .from(schema.vendorReviews)
      .where(eq(schema.vendorReviews.vendorId, vendorId));

    await this.db
      .update(schema.vendors)
      .set({ ratingSum: agg.sum, ratingCount: agg.count, updatedAt: new Date() })
      .where(eq(schema.vendors.id, vendorId));

    void this.notifications
      .create(reviewerId, {
        userId: vendor.userId,
        type: 'market_review',
        title: `You were rated ${dto.rating}/5`,
        message: dto.body?.trim()
          ? dto.body.trim().slice(0, 120)
          : 'Someone left you a review.',
      })
      .catch(() => undefined);

    return {
      ratingCount: agg.count,
      ratingAverage:
        agg.count > 0 ? Math.round((agg.sum / agg.count) * 10) / 10 : null,
    };
  }

  async listReviews(vendorId: string, limit = 20, offset = 0) {
    return this.db
      .select({
        id: schema.vendorReviews.id,
        rating: schema.vendorReviews.rating,
        body: schema.vendorReviews.body,
        createdAt: schema.vendorReviews.createdAt,
        reviewerId: schema.vendorReviews.reviewerId,
        reviewerName: schema.users.displayName,
        reviewerAvatarUrl: schema.users.avatarUrl,
      })
      .from(schema.vendorReviews)
      .innerJoin(schema.users, eq(schema.users.id, schema.vendorReviews.reviewerId))
      .where(eq(schema.vendorReviews.vendorId, vendorId))
      .orderBy(desc(schema.vendorReviews.createdAt))
      .limit(limit)
      .offset(offset);
  }

  // ── seller posts (the social half of the market) ──────────────────────────

  async createPost(userId: string, dto: CreatePostDto) {
    const vendor = await this.requireVendor(userId);

    // A post may reference a listing — but only one of this seller's own, or
    // they could pin someone else's stock to their own shopfront.
    if (dto.listingId) {
      const [listing] = await this.db
        .select({ vendorId: schema.listings.vendorId })
        .from(schema.listings)
        .where(eq(schema.listings.id, dto.listingId))
        .limit(1);
      if (!listing || listing.vendorId !== vendor.id) {
        throw new ForbiddenException('You can only link to your own listings');
      }
    }

    const [post] = await this.db
      .insert(schema.vendorPosts)
      .values({
        vendorId: vendor.id,
        caption: dto.caption ?? null,
        mediaUrl: dto.mediaUrl ?? null,
        mediaType: dto.mediaType ?? null,
        listingId: dto.listingId ?? null,
      })
      .returning();

    return post;
  }

  /**
   * The seller feed.
   *
   * `scope=following` is the "people I follow" feed — the reason following a
   * seller means anything. Paged newest-first with the same cursor approach as
   * the rest of the app.
   */
  async listPosts(userId: string, dto: ListPostsDto) {
    const where = [isNull(schema.vendorPosts.deletedAt)];

    if (dto.scope === 'vendor') {
      if (!dto.vendorId) {
        throw new BadRequestException('vendorId is required for scope=vendor');
      }
      where.push(eq(schema.vendorPosts.vendorId, dto.vendorId));
    } else if (dto.scope === 'following') {
      const follows = await this.db
        .select({ vendorId: schema.vendorFollows.vendorId })
        .from(schema.vendorFollows)
        .where(eq(schema.vendorFollows.userId, userId));
      // An empty follow list must return an empty feed, not the whole market.
      if (follows.length === 0) {
        return { posts: [], hasMore: false, nextCursor: null };
      }
      where.push(
        inArray(
          schema.vendorPosts.vendorId,
          follows.map((f) => f.vendorId),
        ),
      );
    }

    if (dto.before) {
      where.push(lt(schema.vendorPosts.createdAt, new Date(dto.before)));
    }

    const rows = await this.db
      .select({
        id: schema.vendorPosts.id,
        caption: schema.vendorPosts.caption,
        mediaUrl: schema.vendorPosts.mediaUrl,
        mediaType: schema.vendorPosts.mediaType,
        listingId: schema.vendorPosts.listingId,
        likeCount: schema.vendorPosts.likeCount,
        commentCount: schema.vendorPosts.commentCount,
        createdAt: schema.vendorPosts.createdAt,
        vendorId: schema.vendors.id,
        vendorName: schema.vendors.displayName,
        vendorAvatarUrl: schema.vendors.avatarUrl,
        vendorIsVerified: schema.vendors.isVerified,
        vendorRatingCount: schema.vendors.ratingCount,
        vendorRatingSum: schema.vendors.ratingSum,
      })
      .from(schema.vendorPosts)
      .innerJoin(schema.vendors, eq(schema.vendors.id, schema.vendorPosts.vendorId))
      .where(and(...where))
      .orderBy(desc(schema.vendorPosts.createdAt))
      .limit(dto.limit + 1);

    const hasMore = rows.length > dto.limit;
    const page = hasMore ? rows.slice(0, dto.limit) : rows;

    // Which of these the viewer already liked, in one query rather than one per
    // card.
    const likedIds = new Set<string>();
    if (page.length > 0) {
      const likes = await this.db
        .select({ postId: schema.vendorPostLikes.postId })
        .from(schema.vendorPostLikes)
        .where(
          and(
            eq(schema.vendorPostLikes.userId, userId),
            inArray(
              schema.vendorPostLikes.postId,
              page.map((p) => p.id),
            ),
          ),
        );
      likes.forEach((l) => likedIds.add(l.postId));
    }

    return {
      posts: page.map((post) => ({
        ...post,
        liked: likedIds.has(post.id),
        vendorRating:
          post.vendorRatingCount > 0
            ? Math.round((post.vendorRatingSum / post.vendorRatingCount) * 10) / 10
            : null,
      })),
      hasMore,
      nextCursor: hasMore ? page[page.length - 1].createdAt : null,
    };
  }

  async togglePostLike(postId: string, userId: string) {
    const [existing] = await this.db
      .select({ userId: schema.vendorPostLikes.userId })
      .from(schema.vendorPostLikes)
      .where(
        and(
          eq(schema.vendorPostLikes.postId, postId),
          eq(schema.vendorPostLikes.userId, userId),
        ),
      )
      .limit(1);

    if (existing) {
      await this.db
        .delete(schema.vendorPostLikes)
        .where(
          and(
            eq(schema.vendorPostLikes.postId, postId),
            eq(schema.vendorPostLikes.userId, userId),
          ),
        );
      await this.db
        .update(schema.vendorPosts)
        .set({ likeCount: sql`greatest(${schema.vendorPosts.likeCount} - 1, 0)` })
        .where(eq(schema.vendorPosts.id, postId));
      return { liked: false };
    }

    await this.db
      .insert(schema.vendorPostLikes)
      .values({ postId, userId })
      .onConflictDoNothing();
    await this.db
      .update(schema.vendorPosts)
      .set({ likeCount: sql`${schema.vendorPosts.likeCount} + 1` })
      .where(eq(schema.vendorPosts.id, postId));
    return { liked: true };
  }

  async addPostComment(postId: string, userId: string, dto: PostCommentDto) {
    const [post] = await this.db
      .select({ id: schema.vendorPosts.id, vendorUserId: schema.vendors.userId })
      .from(schema.vendorPosts)
      .innerJoin(schema.vendors, eq(schema.vendors.id, schema.vendorPosts.vendorId))
      .where(and(eq(schema.vendorPosts.id, postId), isNull(schema.vendorPosts.deletedAt)))
      .limit(1);
    if (!post) throw new NotFoundException('Post not found');

    const [comment] = await this.db
      .insert(schema.vendorPostComments)
      .values({ postId, userId, body: dto.body })
      .returning();

    await this.db
      .update(schema.vendorPosts)
      .set({ commentCount: sql`${schema.vendorPosts.commentCount} + 1` })
      .where(eq(schema.vendorPosts.id, postId));

    const [author] = await this.db
      .select({
        displayName: schema.users.displayName,
        avatarUrl: schema.users.avatarUrl,
      })
      .from(schema.users)
      .where(eq(schema.users.id, userId))
      .limit(1);

    if (post.vendorUserId !== userId) {
      void this.notifications
        .create(userId, {
          userId: post.vendorUserId,
          type: 'market_post_comment',
          title: 'New comment on your post',
          message: `${author?.displayName ?? 'Someone'} commented on your post`,
        })
        .catch(() => undefined);
    }

    return {
      ...comment,
      authorName: author?.displayName ?? 'Neighbor',
      authorAvatarUrl: author?.avatarUrl ?? null,
    };
  }

  async listPostComments(postId: string, limit = 20, offset = 0) {
    return this.db
      .select({
        id: schema.vendorPostComments.id,
        body: schema.vendorPostComments.body,
        createdAt: schema.vendorPostComments.createdAt,
        userId: schema.vendorPostComments.userId,
        authorName: schema.users.displayName,
        authorAvatarUrl: schema.users.avatarUrl,
      })
      .from(schema.vendorPostComments)
      .innerJoin(schema.users, eq(schema.users.id, schema.vendorPostComments.userId))
      .where(
        and(
          eq(schema.vendorPostComments.postId, postId),
          isNull(schema.vendorPostComments.deletedAt),
        ),
      )
      .orderBy(desc(schema.vendorPostComments.createdAt))
      .limit(limit)
      .offset(offset);
  }

  async deletePost(postId: string, userId: string) {
    const vendor = await this.requireVendor(userId);
    const [post] = await this.db
      .select({ vendorId: schema.vendorPosts.vendorId })
      .from(schema.vendorPosts)
      .where(eq(schema.vendorPosts.id, postId))
      .limit(1);
    if (!post) throw new NotFoundException('Post not found');
    if (post.vendorId !== vendor.id) {
      throw new ForbiddenException('You can only delete your own posts');
    }
    await this.db
      .update(schema.vendorPosts)
      .set({ deletedAt: new Date() })
      .where(eq(schema.vendorPosts.id, postId));
    return { deleted: true };
  }
}
