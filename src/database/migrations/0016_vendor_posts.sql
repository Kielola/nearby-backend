-- Seller content: posts, likes and comments.
--
-- The social half of the marketplace. A post can point at a listing, but does
-- not have to — "new stock landed" is a post, not a listing.

CREATE TABLE IF NOT EXISTS "vendor_posts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "vendor_id" uuid NOT NULL REFERENCES "vendors"("id") ON DELETE cascade,
  "caption" text,
  "media_url" text,
  "media_type" text,
  "listing_id" uuid,
  "like_count" integer DEFAULT 0 NOT NULL,
  "comment_count" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "vendor_posts_feed_idx" ON "vendor_posts" ("vendor_id", "created_at");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "vendor_post_likes" (
  "post_id" uuid NOT NULL REFERENCES "vendor_posts"("id") ON DELETE cascade,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "vendor_post_likes_post_id_user_id_pk" PRIMARY KEY ("post_id", "user_id")
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "vendor_post_comments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "post_id" uuid NOT NULL REFERENCES "vendor_posts"("id") ON DELETE cascade,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "body" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "vendor_post_comments_paging_idx" ON "vendor_post_comments" ("post_id", "created_at");
