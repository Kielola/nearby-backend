-- 0017 · moderation targets, admin flag, push tokens, vendor WhatsApp
--
-- Three things that belong together: a report needs to be able to point at
-- something other than a user, someone has to be able to act on it, and a
-- vendor needs a phone number a buyer can actually reach.

-- ── accounts ────────────────────────────────────────────────────────────────

-- 'user' | 'vendor'. Kept as text with a check, not an enum: adding a third
-- kind of account should not need a type migration on a live table.
ALTER TABLE users ADD COLUMN IF NOT EXISTS account_type text NOT NULL DEFAULT 'user';

DO $$ BEGIN
  ALTER TABLE users ADD CONSTRAINT users_account_type_chk
    CHECK (account_type IN ('user', 'vendor'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Set by us in SQL, never by a client. There is no self-service path to admin.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin boolean NOT NULL DEFAULT false;

-- ── vendors ─────────────────────────────────────────────────────────────────

-- Digits only, with the country code, e.g. 2348031234567. Stored normalised so
-- a wa.me link can be built without guessing, and so two sellers who typed
-- "0803..." and "+234 803..." are recognised as the same number.
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS whatsapp_phone text;

-- ── reports ─────────────────────────────────────────────────────────────────

ALTER TABLE reports ADD COLUMN IF NOT EXISTS target_type text NOT NULL DEFAULT 'user';
ALTER TABLE reports ADD COLUMN IF NOT EXISTS target_id uuid;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'open';
ALTER TABLE reports ADD COLUMN IF NOT EXISTS resolved_at timestamptz;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS resolved_by uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS resolution_note text;

DO $$ BEGIN
  ALTER TABLE reports ADD CONSTRAINT reports_target_type_chk
    CHECK (target_type IN ('user', 'listing', 'post', 'group_message'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE reports ADD CONSTRAINT reports_status_chk
    CHECK (status IN ('open', 'actioned', 'dismissed'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Existing rows were user reports; give them a target id so one shape covers all.
UPDATE reports SET target_id = reported_user_id WHERE target_id IS NULL;

-- The old unique(reporter, reported_user) stops a person reporting the same
-- listing twice only if the target is a user. Replace it with one keyed on the
-- actual target, and drop it by discovery rather than by a guessed name.
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'reports'::regclass
      AND contype = 'u'
      AND pg_get_constraintdef(oid) ILIKE '%reporter_id%'
      AND pg_get_constraintdef(oid) ILIKE '%reported_user_id%'
  LOOP
    EXECUTE format('ALTER TABLE reports DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS reports_reporter_target_uq
  ON reports (reporter_id, target_type, target_id);

CREATE INDEX IF NOT EXISTS reports_status_created_idx
  ON reports (status, created_at DESC);

-- ── push ────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS device_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- One row per device. The token is the identity: the same phone re-registering
  -- updates its row instead of accumulating duplicates that each get a push.
  token text NOT NULL UNIQUE,
  platform text NOT NULL DEFAULT 'web',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS device_tokens_user_idx ON device_tokens (user_id);
