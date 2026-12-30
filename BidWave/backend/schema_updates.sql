-- ═══════════════════════════════════════════════════════════
-- BidWave Schema Updates — Run after initial schema.sql
-- ═══════════════════════════════════════════════════════════

-- Add pending_approval to auction status
ALTER TABLE auctions DROP CONSTRAINT IF EXISTS auctions_status_check;
ALTER TABLE auctions ADD CONSTRAINT auctions_status_check
  CHECK (status IN ('draft','pending_approval','active','closed','cancelled','sold'));

-- Add admin_note column for rejection reasons
ALTER TABLE auctions ADD COLUMN IF NOT EXISTS admin_note TEXT;
ALTER TABLE auctions ADD COLUMN IF NOT EXISTS approved_by INTEGER REFERENCES users(id);
ALTER TABLE auctions ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
ALTER TABLE auctions ADD COLUMN IF NOT EXISTS image_urls  TEXT[]; -- multiple images

-- Update default status to pending_approval for new auctions
-- (existing auctions stay as-is)

-- Add image table for uploaded images
CREATE TABLE IF NOT EXISTS auction_images (
  id          SERIAL PRIMARY KEY,
  auction_id  INTEGER NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
  url         TEXT    NOT NULL,
  is_primary  BOOLEAN DEFAULT false,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_auction_images ON auction_images(auction_id);

-- Update categories to include item count
-- (computed via query, no schema change needed)


-- ── Signed-in devices: one row per login, so several devices can be signed in at once ──
CREATE TABLE IF NOT EXISTS refresh_sessions (
  id           SERIAL PRIMARY KEY,
  user_id      INTEGER      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   VARCHAR(64)  NOT NULL UNIQUE,   -- SHA-256 of the current refresh token
  prev_hash    VARCHAR(64),                    -- the token it replaced (spots a stolen, reused token)
  user_agent   VARCHAR(255),
  created_at   TIMESTAMPTZ  DEFAULT NOW(),
  last_used_at TIMESTAMPTZ  DEFAULT NOW(),
  expires_at   TIMESTAMPTZ  NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_refresh_sessions_user ON refresh_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_refresh_sessions_prev ON refresh_sessions(prev_hash);

-- the old single-token column is no longer used
ALTER TABLE users DROP COLUMN IF EXISTS refresh_token;
