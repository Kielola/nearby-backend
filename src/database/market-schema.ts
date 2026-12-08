import {
  pgTable,
  pgEnum,
  uuid,
  text,
  timestamp,
  boolean,
  integer,
  doublePrecision,
  primaryKey,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { users } from './schema';

/**
 * Marketplace.
 *
 * Jiji's structure — a grid of listings, distance on every card, a seller you
 * can message — with two things added: sellers post content buyers can comment
 * on, and reviews are attached to the seller rather than invented per listing.
 *
 * No payments anywhere in here. Money columns describe a price the seller is
 * asking, nothing is charged, held or refunded by this app in v1.
 */

export const listingConditionEnum = pgEnum('listing_condition', ['new', 'used']);

export const listingStatusEnum = pgEnum('listing_status', [
  'active',
  'sold',
  'hidden',
]);

export const vendors = pgTable(
  'vendors',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    // One seller profile per account. A person can run one shop in v1; that
    // keeps "who do I message" unambiguous.
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    displayName: text('display_name').notNull(),
    about: text('about'),
    avatarUrl: text('avatar_url'),

    // Where the seller trades from. Listings inherit this unless they set their
    // own coordinates, so distance is always shown against something real.
    town: text('town'),
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),

    // Digits only with the country code (2348031234567). A buyer's "Message on
    // WhatsApp" button is built from this, so it is stored normalised rather
    // than however the seller happened to type it.
    whatsappPhone: text('whatsapp_phone'),

    // Set by us, never by the seller. "Verified" has to mean something.
    isVerified: boolean('is_verified').notNull().default(false),

    // Denormalised review aggregates. Recomputed in the service on every review
    // so a seller's rating cannot drift from the reviews that produced it.
    ratingSum: integer('rating_sum').notNull().default(0),
    ratingCount: integer('rating_count').notNull().default(0),

    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    userIdx: uniqueIndex('vendors_user_uq').on(table.userId),
  }),
);

export const listings = pgTable(
  'listings',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => vendors.id, { onDelete: 'cascade' }),

    title: text('title').notNull(),
    description: text('description'),

    // Kobo, integer. The app never divides by 100 until it is about to render,
    // so no price ever picks up a floating-point tail. Nullable because a
    // seller may want "DM for price" rather than typing a number they do not
    // mean.
    priceKobo: integer('price_kobo'),
    isNegotiable: boolean('is_negotiable').notNull().default(true),

    category: text('category'),
    condition: listingConditionEnum('condition').notNull().default('used'),

    // Location is per listing, copied from the vendor at creation and editable
    // per listing: someone may sell one thing at the shop and another at home.
    town: text('town'),
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),

    status: listingStatusEnum('status').notNull().default('active'),

    viewCount: integer('view_count').notNull().default(0),
    saveCount: integer('save_count').notNull().default(0),
    commentCount: integer('comment_count').notNull().default(0),

    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    // The browse query is "active listings, newest first", optionally narrowed
    // by category — so the index leads with status.
    browseIdx: index('listings_browse_idx').on(table.status, table.createdAt),
    vendorIdx: index('listings_vendor_idx').on(table.vendorId),
    categoryIdx: index('listings_category_idx').on(table.category),
  }),
);

export const listingMedia = pgTable(
  'listing_media',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => listings.id, { onDelete: 'cascade' }),

    // Cloudinary URL. Stored as returned; the client requests a transformed
    // width rather than us caching several sizes.
    url: text('url').notNull(),
    position: integer('position').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    listingIdx: index('listing_media_listing_idx').on(
      table.listingId,
      table.position,
    ),
  }),
);

export const listingComments = pgTable(
  'listing_comments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => listings.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    body: text('body').notNull(),

    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => ({
    pagingIdx: index('listing_comments_paging_idx').on(
      table.listingId,
      table.createdAt,
    ),
  }),
);

export const vendorReviews = pgTable(
  'vendor_reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => vendors.id, { onDelete: 'cascade' }),
    reviewerId: uuid('reviewer_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    // Optional pointer to what was bought. Kept nullable and non-cascading:
    // deleting a listing must not erase the seller's review history.
    listingId: uuid('listing_id'),

    rating: integer('rating').notNull(),
    body: text('body'),

    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    // One review per person per seller. Editing is allowed; stuffing the
    // average is not.
    reviewerUq: uniqueIndex('vendor_reviews_reviewer_uq').on(
      table.vendorId,
      table.reviewerId,
    ),
  }),
);

export const vendorFollows = pgTable(
  'vendor_follows',
  {
    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => vendors.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.vendorId, table.userId] }),
  }),
);

export const savedListings = pgTable(
  'saved_listings',
  {
    listingId: uuid('listing_id')
      .notNull()
      .references(() => listings.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.listingId, table.userId] }),
  }),
);

/**
 * Seller content.
 *
 * The half of the marketplace Jiji does not have: a seller posting something
 * that is not a listing — "new stock just landed" — and buyers commenting on
 * it. A post can point at a listing, but it does not have to.
 */
export const vendorPosts = pgTable(
  'vendor_posts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => vendors.id, { onDelete: 'cascade' }),

    caption: text('caption'),
    mediaUrl: text('media_url'),
    mediaType: text('media_type'),

    // Optional link to what the post is about.
    listingId: uuid('listing_id'),

    likeCount: integer('like_count').notNull().default(0),
    commentCount: integer('comment_count').notNull().default(0),

    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => ({
    feedIdx: index('vendor_posts_feed_idx').on(
      table.vendorId,
      table.createdAt,
    ),
  }),
);

export const vendorPostLikes = pgTable(
  'vendor_post_likes',
  {
    postId: uuid('post_id')
      .notNull()
      .references(() => vendorPosts.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.postId, table.userId] }),
  }),
);

export const vendorPostComments = pgTable(
  'vendor_post_comments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    postId: uuid('post_id')
      .notNull()
      .references(() => vendorPosts.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    body: text('body').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => ({
    pagingIdx: index('vendor_post_comments_paging_idx').on(
      table.postId,
      table.createdAt,
    ),
  }),
);
