# 🔨 BidWave — Real-Time Auction Engine

Production-grade full-stack auction platform.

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
```

### 2. Backend
```bash
cd backend
cp .env.example .env   # fill in your values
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
- TOTP 2FA (Google Authenticator)
- Admin approval workflow for auctions
- Image upload for auction items
- Auto-bid engine
- Stripe payment + webhook confirmation
- Full audit logging
- Rate limiting + security headers
