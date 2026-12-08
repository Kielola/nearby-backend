-- Area and interest groups.
--
-- No member limit is encoded anywhere: there is no max_members column and no
-- capacity check. A group can grow to a whole town.

DO $$ BEGIN
  CREATE TYPE "public"."group_kind" AS ENUM ('town', 'interest', 'custom');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "public"."group_role" AS ENUM ('owner', 'admin', 'member');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "groups" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "description" text,
  "kind" "group_kind" DEFAULT 'custom' NOT NULL,
  "town" text,
  "interest" text,
  "cover_url" text,
  "created_by" uuid REFERENCES "users"("id") ON DELETE set null,
  "is_official" boolean DEFAULT false NOT NULL,
  "member_count" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "archived_at" timestamp with time zone
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "groups_slug_uq" ON "groups" ("slug");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "groups_town_idx" ON "groups" ("town");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "groups_interest_idx" ON "groups" ("interest");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "group_members" (
  "group_id" uuid NOT NULL REFERENCES "groups"("id") ON DELETE cascade,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "role" "group_role" DEFAULT 'member' NOT NULL,
  "joined_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_read_at" timestamp with time zone,
  "muted_until" timestamp with time zone,
  CONSTRAINT "group_members_group_id_user_id_pk" PRIMARY KEY ("group_id", "user_id")
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "group_members_user_idx" ON "group_members" ("user_id");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "group_messages" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "group_id" uuid NOT NULL REFERENCES "groups"("id") ON DELETE cascade,
  "sender_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "body" text,
  "media_url" text,
  "media_type" text,
  "reply_to_message_id" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "edited_at" timestamp with time zone,
  "deleted_at" timestamp with time zone
);--> statement-breakpoint

-- Paging is "newest first for this group", so the index has to lead with the
-- group and carry the timestamp.
CREATE INDEX IF NOT EXISTS "group_messages_paging_idx" ON "group_messages" ("group_id", "created_at");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "group_invites" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "group_id" uuid NOT NULL REFERENCES "groups"("id") ON DELETE cascade,
  "token" text NOT NULL,
  "created_by" uuid REFERENCES "users"("id") ON DELETE set null,
  "expires_at" timestamp with time zone,
  "max_uses" integer,
  "uses" integer DEFAULT 0 NOT NULL,
  "revoked_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "group_invites_token_uq" ON "group_invites" ("token");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "group_reports" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "group_id" uuid NOT NULL REFERENCES "groups"("id") ON DELETE cascade,
  "message_id" uuid,
  "reported_user_id" uuid,
  "reporter_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "reason" text NOT NULL,
  "details" text,
  "status" text DEFAULT 'open' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "resolved_at" timestamp with time zone
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "group_reports_group_idx" ON "group_reports" ("group_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "group_reports_status_idx" ON "group_reports" ("status");
