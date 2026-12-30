-- ═══════════════════════════════════════════════════════════
-- BidWave — Complete PostgreSQL Schema v2
-- Run: psql -U postgres -d bidwave -f schema.sql
-- ═══════════════════════════════════════════════════════════

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ── users ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
  id                  SERIAL PRIMARY KEY,
  name                VARCHAR(100)  NOT NULL,
  email               VARCHAR(255)  UNIQUE NOT NULL,
  password            VARCHAR(255)  NOT NULL,
  role                VARCHAR(20)   NOT NULL DEFAULT 'bidder'
                      CHECK (role IN ('bidder','seller','admin')),
  phone               VARCHAR(20),
  avatar_url          TEXT,
  totp_secret         VARCHAR(100),
  two_fa_enabled      BOOLEAN       DEFAULT false,
  failed_attempts     INTEGER       DEFAULT 0,
  locked_until        TIMESTAMPTZ,
  stripe_customer_id  VARCHAR(100),
  is_verified         BOOLEAN       DEFAULT false,
  is_active           BOOLEAN       DEFAULT true,
  otp                 VARCHAR(10),
  otp_expiry          TIMESTAMPTZ,
  created_at          TIMESTAMPTZ     DEFAULT NOW(),
  updated_at          TIMESTAMPTZ     DEFAULT NOW()
);

-- ── categories ────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS categories (
  id          SERIAL PRIMARY KEY,
  name        VARCHAR(100) NOT NULL UNIQUE,
  slug        VARCHAR(100) NOT NULL UNIQUE,
  description TEXT,
  created_at  TIMESTAMPTZ    DEFAULT NOW()
);

INSERT INTO categories (name, slug, description) VALUES
  ('Electronics',  'electronics',  'Phones, laptops, gadgets'),
  ('Art',          'art',          'Paintings, sculptures, prints'),
  ('Collectibles', 'collectibles', 'Rare items, memorabilia'),
  ('Vehicles',     'vehicles',     'Cars, bikes, parts'),
  ('Jewellery',    'jewellery',    'Rings, necklaces, watches'),
  ('Real Estate',  'real-estate',  'Land, apartments, commercial'),
  ('Other',        'other',        'Miscellaneous items')
ON CONFLICT DO NOTHING;

-- ── auctions ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS auctions (
  id              SERIAL PRIMARY KEY,
  seller_id       INTEGER        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category_id     INTEGER        REFERENCES categories(id),
  title           VARCHAR(255)   NOT NULL,
  description     TEXT,
  image_url       TEXT,
  start_price     NUMERIC(12,2)  NOT NULL CHECK (start_price > 0),
  reserve_price   NUMERIC(12,2),
  current_price   NUMERIC(12,2)  NOT NULL,
  bid_increment   NUMERIC(12,2)  DEFAULT 1.00,
  buy_now_price   NUMERIC(12,2),
  winner_id       INTEGER        REFERENCES users(id),
  winning_bid_id  INTEGER,
  start_time      TIMESTAMPTZ      NOT NULL,
  end_time        TIMESTAMPTZ      NOT NULL,
  status          VARCHAR(20)    NOT NULL DEFAULT 'pending_approval'
                  CHECK (status IN ('draft','pending_approval','active','closed','cancelled','sold')),
  admin_note      TEXT,
  approved_by     INTEGER        REFERENCES users(id),
  approved_at     TIMESTAMPTZ,
  total_bids      INTEGER        DEFAULT 0,
  total_views     INTEGER        DEFAULT 0,
  created_at      TIMESTAMPTZ      DEFAULT NOW(),
  updated_at      TIMESTAMPTZ      DEFAULT NOW()
);

-- ── bids ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS bids (
  id            SERIAL PRIMARY KEY,
  auction_id    INTEGER        NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
  bidder_id     INTEGER        NOT NULL REFERENCES users(id)    ON DELETE CASCADE,
  amount        NUMERIC(12,2)  NOT NULL CHECK (amount > 0),
  is_auto_bid   BOOLEAN        DEFAULT false,
  status        VARCHAR(20)    DEFAULT 'active'
                CHECK (status IN ('active','outbid','won','refunded')),
  ip_address    VARCHAR(50),
  placed_at     TIMESTAMPTZ      DEFAULT NOW()
);

ALTER TABLE auctions
  ADD CONSTRAINT fk_winning_bid
  FOREIGN KEY (winning_bid_id) REFERENCES bids(id)
  NOT VALID;

-- ── auto_bids ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS auto_bids (
  id            SERIAL PRIMARY KEY,
  auction_id    INTEGER        NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
  bidder_id     INTEGER        NOT NULL REFERENCES users(id)    ON DELETE CASCADE,
  max_amount    NUMERIC(12,2)  NOT NULL,
  is_active     BOOLEAN        DEFAULT true,
  created_at    TIMESTAMPTZ      DEFAULT NOW(),
  UNIQUE (auction_id, bidder_id)
);

-- ── payments ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS payments (
  id                  SERIAL PRIMARY KEY,
  auction_id          INTEGER        NOT NULL REFERENCES auctions(id),
  winner_id           INTEGER        NOT NULL REFERENCES users(id),
  amount              NUMERIC(12,2)  NOT NULL,
  stripe_session_id   VARCHAR(200),
  stripe_intent_id    VARCHAR(200),
  stripe_customer_id  VARCHAR(200),
  idempotency_key     VARCHAR(200)   UNIQUE,
  status              VARCHAR(20)    DEFAULT 'pending'
                      CHECK (status IN ('pending','paid','failed','refunded')),
  refunded            BOOLEAN        DEFAULT false,
  refund_id           VARCHAR(200),
  refund_reason       TEXT,
  paid_at             TIMESTAMPTZ,
  created_at          TIMESTAMPTZ      DEFAULT NOW()
);

-- ── watchlist ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS watchlist (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER   NOT NULL REFERENCES users(id)    ON DELETE CASCADE,
  auction_id  INTEGER   NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
  added_at    TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (user_id, auction_id)
);

-- ── notifications ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS notifications (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER       NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type        VARCHAR(50)   NOT NULL,
  title       VARCHAR(200)  NOT NULL,
  message     TEXT,
  data        JSONB,
  is_read     BOOLEAN       DEFAULT false,
  created_at  TIMESTAMPTZ     DEFAULT NOW()
);

-- ── audit_logs ────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS audit_logs (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER       REFERENCES users(id),
  action      VARCHAR(100)  NOT NULL,
  entity_type VARCHAR(50),
  entity_id   INTEGER,
  details     JSONB,
  ip_address  VARCHAR(50),
  user_agent  TEXT,
  created_at  TIMESTAMPTZ     DEFAULT NOW()
);

-- ── auction_images ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS auction_images (
  id          SERIAL PRIMARY KEY,
  auction_id  INTEGER NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
  url         TEXT    NOT NULL,
  is_primary  BOOLEAN DEFAULT false,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

-- ── Indexes ───────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_auctions_status      ON auctions(status);
CREATE INDEX IF NOT EXISTS idx_auctions_end_time    ON auctions(end_time);
CREATE INDEX IF NOT EXISTS idx_auctions_seller      ON auctions(seller_id);
CREATE INDEX IF NOT EXISTS idx_auctions_category    ON auctions(category_id);
CREATE INDEX IF NOT EXISTS idx_bids_auction         ON bids(auction_id);
CREATE INDEX IF NOT EXISTS idx_bids_bidder          ON bids(bidder_id);
CREATE INDEX IF NOT EXISTS idx_bids_auction_amount  ON bids(auction_id, amount DESC);
CREATE INDEX IF NOT EXISTS idx_payments_auction     ON payments(auction_id);
CREATE INDEX IF NOT EXISTS idx_payments_winner      ON payments(winner_id);
CREATE INDEX IF NOT EXISTS idx_watchlist_user       ON watchlist(user_id);
CREATE INDEX IF NOT EXISTS idx_notifications_user   ON notifications(user_id, is_read);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user      ON audit_logs(user_id);
CREATE INDEX IF NOT EXISTS idx_auction_images       ON auction_images(auction_id);

-- ── Triggers ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN NEW.updated_at = NOW(); RETURN NEW; END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trigger_users_updated_at    ON users;
DROP TRIGGER IF EXISTS trigger_auctions_updated_at ON auctions;

CREATE TRIGGER trigger_users_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

CREATE TRIGGER trigger_auctions_updated_at
  BEFORE UPDATE ON auctions
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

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

-- ── Admin seed user (password: admin123) ─────────────────
INSERT INTO users (name, email, password, role, is_verified, is_active)
VALUES (
  'BidWave Admin',
  'admin@bidwave.com',
  '$2a$10$lHq4oOaW/kDNYGUQMQjasu7KzfcQ7EQwy4iWyLKwnjWd68aq8o/4W',
  'admin', true, true
) ON CONFLICT (email) DO NOTHING;

-- ── Test seller seed (password: demo123) ─────────────────
INSERT INTO users (name, email, password, role, is_verified, is_active)
VALUES (
  'Test Seller',
  'seller@demo.com',
  '$2a$10$KHmUz5jKh0TYzgVu62gIseSZwX355RJTFo/Gi30Gs24ycEJIJSDmO',
  'seller', true, true
) ON CONFLICT (email) DO NOTHING;

-- ── Test bidder seed (password: demo123) ─────────────────
INSERT INTO users (name, email, password, role, is_verified, is_active)
VALUES (
  'Test Bidder',
  'bidder@demo.com',
  '$2a$10$KHmUz5jKh0TYzgVu62gIseSZwX355RJTFo/Gi30Gs24ycEJIJSDmO',
  'bidder', true, true
) ON CONFLICT (email) DO NOTHING;

-- ── Sample active auctions (approved by admin) ────────────
-- NOTE: image_url uses Wikimedia Commons — chosen specifically
-- because Unsplash's CDN blocks hotlinking from some networks/
-- proxies (returns 403), which was the reason images sometimes
-- failed to load. Wikimedia Commons is public domain / CC and
-- explicitly supports direct hotlinking from any origin.
INSERT INTO auctions (
  seller_id, category_id, title, description,
  start_price, current_price, bid_increment,
  start_time, end_time, status,
  image_url, total_bids, total_views
)
SELECT
  (SELECT id FROM users WHERE email = 'seller@demo.com'),
  c.id,
  a.title, a.item_description,
  a.price, a.price, a.inc,
  NOW(), NOW() + a.dur::INTERVAL,
  'active',
  a.img, 0, 0
FROM (VALUES
  ('Apple MacBook Pro M3 2024',
   'Brand new sealed MacBook Pro M3, 16GB RAM, 512GB SSD.',
   75000, 500, '3 days',
   'https://upload.wikimedia.org/wikipedia/commons/thumb/4/44/MacBook_Pro_2021.jpg/640px-MacBook_Pro_2021.jpg'),
  ('iPhone 15 Pro Max 256GB',
   'Natural Titanium, 6 months old, excellent condition with box.',
   70000, 200, '2 days',
   'https://upload.wikimedia.org/wikipedia/commons/thumb/d/d4/IPhone_15_Pro_Max.jpg/640px-IPhone_15_Pro_Max.jpg'),
  ('Sony PlayStation 5',
   'PS5 Disc Edition, 2 controllers, 3 games included.',
   35000, 500, '1 day',
   'https://upload.wikimedia.org/wikipedia/commons/thumb/3/3f/PlayStation_5_and_DualSense_with_transparent_background.png/640px-PlayStation_5_and_DualSense_with_transparent_background.png'),
  ('Original Oil Painting — Sunrise',
   'Hand painted original artwork, 24x36 inches, framed.',
   5000, 100, '5 days',
   'https://upload.wikimedia.org/wikipedia/commons/thumb/9/94/Claude_Monet%2C_Impression%2C_soleil_levant.jpg/640px-Claude_Monet%2C_Impression%2C_soleil_levant.jpg'),
  ('Royal Enfield Classic 350 2022',
   '8000km driven, single owner, all service records.',
   120000, 1000, '4 days',
   'https://upload.wikimedia.org/wikipedia/commons/thumb/0/0c/Royal_Enfield_Classic_350.jpg/640px-Royal_Enfield_Classic_350.jpg'),
  ('Rolex Submariner Watch',
   'Genuine Rolex, black dial, original papers and box included.',
   450000, 5000, '7 days',
   'https://upload.wikimedia.org/wikipedia/commons/thumb/7/7e/Rolex_Submariner_Date_116610LN.jpg/640px-Rolex_Submariner_Date_116610LN.jpg'),
  ('Samsung 65 inch QLED TV 2023',
   '4K QLED Smart TV, 1 year warranty remaining.',
   55000, 1000, '3 days',
   'https://upload.wikimedia.org/wikipedia/commons/thumb/4/47/Samsung_QLED_TV.jpg/640px-Samsung_QLED_TV.jpg'),
  ('Vintage Stamp Collection',
   'Rare Indian stamps from 1950s-1970s, 200+ stamps mint condition.',
   8000, 200, '6 days',
   'https://upload.wikimedia.org/wikipedia/commons/thumb/8/85/Indian_stamps.jpg/640px-Indian_stamps.jpg')
) AS a(title, item_description, price, inc, dur, img)
JOIN categories c ON c.slug = CASE
  WHEN a.title LIKE '%MacBook%' OR a.title LIKE '%iPhone%' OR a.title LIKE '%PlayStation%' OR a.title LIKE '%Samsung%' THEN 'electronics'
  WHEN a.title LIKE '%Painting%' THEN 'art'
  WHEN a.title LIKE '%Rolex%' THEN 'jewellery'
  WHEN a.title LIKE '%Enfield%' THEN 'vehicles'
  ELSE 'collectibles'
END
ON CONFLICT DO NOTHING;
