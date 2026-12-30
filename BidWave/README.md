# 🔨 BidWave — Real-Time Auction Engine

Full-stack real-time auction platform with transaction-safe bidding, proxy (auto) bidding, Stripe payments and a full automated test suite.

## Stack
- **Frontend:** React 18, Vite, Tailwind CSS, Socket.io Client
- **Backend:** Node.js, Express, Socket.io, JWT, bcrypt
- **Database:** PostgreSQL (row-level locking)
- **Payments:** Stripe Checkout + Webhooks
- **Security:** Helmet, Rate Limiting, 2FA, Audit Logging

## Quick Start

### 1. Database
```bash
psql -U postgres -c "CREATE DATABASE bidwave;"
psql -U postgres -d bidwave -f backend/schema.sql
# Already have a database from an older version? Make the demo logins work with:
# psql -U postgres -d bidwave -f backend/fix_demo_users.sql
```

### 2. Backend
```bash
cd backend
cp .env.example .env   # fill in your values (use long random JWT secrets)
npm install
npm run dev
```

### 3. Frontend
```bash
cd frontend
npm install
npm run dev
```

### 4. Access
- Frontend: http://localhost:5173
- Backend:  http://localhost:5000

## Demo Accounts
(Local development only — delete these seed users before deploying anywhere public.)
| Role   | Email                  | Password |
|--------|------------------------|----------|
| Admin  | admin@bidwave.com      | admin123 |
| Seller | seller@demo.com        | demo123  |
| Bidder | bidder@demo.com        | demo123  |

## Auction Workflow
1. Seller creates auction → status: `pending_approval`
2. Admin reviews in Admin Panel → Approves or Rejects
3. On approval → status: `active`, seller notified
4. Bidders place real-time bids
5. Auction closes automatically → winner determined
6. Winner pays via Stripe → status: `sold`

## Key Features
- Real-time bidding (Socket.io rooms)
- PostgreSQL FOR UPDATE row-level locking (concurrent bid safety)
- JWT access + refresh token rotation with theft detection
- bcrypt password hashing + account lockout
- TOTP 2FA (Google Authenticator): turn it on under *Security (2FA)* in the user menu; login then needs the 6-digit code
- Admin approval workflow for auctions
- Image upload for auction items
- Proxy (auto) bidding: set a maximum and the server bids one increment above the competition, never above your maximum
- Stripe payment + webhook confirmation
- Full audit logging
- Rate limiting + security headers

## Testing

All tests use a **separate database** (the name must end in `_test`) and never touch your real data. Needs Node 20.19+ (22 recommended).

```bash
# one-time setup
psql -U postgres -c "CREATE DATABASE bidwave_test;"
psql -U postgres -d bidwave_test -f backend/schema.sql

# backend: logins, permissions, bidding, concurrency, auto-bids, Buy Now, closing, payments (fake Stripe),
# sockets, uploads, time zones, sessions, startup checks, two servers sharing Redis
cd backend && npm test        # about 2 minutes (two tests wait for the once-a-minute auction closer)

# frontend: token refresh logic + the real React pages rendered in a simulated browser
cd frontend && npm test
```
The Redis tests start their own temporary `redis-server`; they are skipped automatically if Redis is not installed.

### Load tests (numbers for your own machine)
Start the server with rate limits relaxed (ignored when `NODE_ENV=production`), then run a script in a second terminal:
```bash
LOAD_TEST=true npm start                    # PowerShell: $env:LOAD_TEST="true"; npm start
npm run load-test                           # 100 concurrent bidders (or: node scripts/load-bids.js 200 5)
npm run live-test                           # live updates to 500 viewers (or: node scripts/load-live.js 1000)
```
`load-bids` checks after every round that there are no double bids, the saved price equals the highest bid, bid counts match, and exactly one bid is active. `load-live` reports how long a new bid takes to reach every connected viewer.

## Upgrading an existing database
Made your database from an older `schema.sql`? Run these once, in this order:
```bash
psql -U postgres -d bidwave -f backend/migrate_timestamptz.sql   # real time zones for every date column
psql -U postgres -d bidwave -f backend/schema_updates.sql        # per-device sessions table
psql -U postgres -d bidwave -f backend/fix_demo_users.sql        # demo logins that match this README (optional)
```
Everyone is signed out once (sessions moved to a new table). Check `SHOW TIME ZONE;` before the first script: existing date values are read in that zone.

## Deploying
- Set `NODE_ENV=production`. The server **refuses to start** if the JWT secrets are missing, shorter than 32 characters, still the example text, or identical, or if `FRONTEND_URL` is missing.
- `TRUST_PROXY=true` when behind nginx, Render, Heroku and similar, otherwise all visitors share one rate limit.
- Several server instances: set `REDIS_URL`. Rate limits and live updates are then shared; the auction closer is safe to run on every instance.
- Remove the demo users. Health checks: `GET /api/health` (checks the database, never rate limited).
- Stripe: point the webhook at `/api/payments/webhook` and set `STRIPE_WEBHOOK_SECRET`.

## Known limitations
- Access and refresh tokens live in `localStorage`; an XSS flaw would expose them. Moving the refresh token to an `HttpOnly` cookie is the next step, but it depends on how the frontend and API are hosted (same site or not) and should be tested in a real browser.
- No anti-sniping (late bids do not extend the end time) and no email verification on signup. Both change the rules of the product, so they are left as decisions for you.
- Emails are sent with SMTP from inside the request that triggers them; very large volumes would need a queue.
