-- Marketplace: sellers, listings, photos, comments and reviews.
--
-- No order, payment or payout tables exist here on purpose. v1 lets a buyer and
-- seller find each other and talk; money changes hands between them.

DO $$ BEGIN
  CREATE TYPE "public"."listing_condition" AS ENUM ('new', 'used');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "public"."listing_status" AS ENUM ('active', 'sold', 'hidden');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "vendors" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "display_name" text NOT NULL,
  "about" text,
  "avatar_url" text,
  "town" text,
  "latitude" double precision,
  "longitude" double precision,
  "is_verified" boolean DEFAULT false NOT NULL,
  "rating_sum" integer DEFAULT 0 NOT NULL,
  "rating_count" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "vendors_user_uq" ON "vendors" ("user_id");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "listings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "vendor_id" uuid NOT NULL REFERENCES "vendors"("id") ON DELETE cascade,
  "title" text NOT NULL,
  "description" text,
  "price_kobo" integer,
  "is_negotiable" boolean DEFAULT true NOT NULL,
  "category" text,
  "condition" "listing_condition" DEFAULT 'used' NOT NULL,
  "town" text,
  "latitude" double precision,
  "longitude" double precision,
  "status" "listing_status" DEFAULT 'active' NOT NULL,
  "view_count" integer DEFAULT 0 NOT NULL,
  "save_count" integer DEFAULT 0 NOT NULL,
  "comment_count" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "listings_browse_idx" ON "listings" ("status", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "listings_vendor_idx" ON "listings" ("vendor_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "listings_category_idx" ON "listings" ("category");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "listing_media" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "listing_id" uuid NOT NULL REFERENCES "listings"("id") ON DELETE cascade,
  "url" text NOT NULL,
  "position" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "listing_media_listing_idx" ON "listing_media" ("listing_id", "position");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "listing_comments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "listing_id" uuid NOT NULL REFERENCES "listings"("id") ON DELETE cascade,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "body" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "listing_comments_paging_idx" ON "listing_comments" ("listing_id", "created_at");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "vendor_reviews" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "vendor_id" uuid NOT NULL REFERENCES "vendors"("id") ON DELETE cascade,
  "reviewer_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "listing_id" uuid,
  "rating" integer NOT NULL,
  "body" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

-- One review per person per seller: editing is allowed, stacking the average
-- is not.
CREATE UNIQUE INDEX IF NOT EXISTS "vendor_reviews_reviewer_uq" ON "vendor_reviews" ("vendor_id", "reviewer_id");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "vendor_follows" (
  "vendor_id" uuid NOT NULL REFERENCES "vendors"("id") ON DELETE cascade,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "vendor_follows_vendor_id_user_id_pk" PRIMARY KEY ("vendor_id", "user_id")
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "saved_listings" (
  "listing_id" uuid NOT NULL REFERENCES "listings"("id") ON DELETE cascade,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "saved_listings_listing_id_user_id_pk" PRIMARY KEY ("listing_id", "user_id")
);
