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
ALTER TABLE auctions ADD COLUMN IF NOT EXISTS approved_at TIMESTAMP;
ALTER TABLE auctions ADD COLUMN IF NOT EXISTS image_urls  TEXT[]; -- multiple images

-- Update default status to pending_approval for new auctions
-- (existing auctions stay as-is)

-- Add image table for uploaded images
CREATE TABLE IF NOT EXISTS auction_images (
  id          SERIAL PRIMARY KEY,
  auction_id  INTEGER NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
  url         TEXT    NOT NULL,
  is_primary  BOOLEAN DEFAULT false,
  created_at  TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_auction_images ON auction_images(auction_id);

-- Update categories to include item count
-- (computed via query, no schema change needed)

RAISE NOTICE 'Schema updates applied successfully!';
