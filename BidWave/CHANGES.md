# What changed and why

Every fix has an automated test (`cd backend && npm test`, `cd frontend && npm test`).
Tests were also run against the ORIGINAL code: most of the new ones fail there, which is how they were checked.

## A. Bugs that broke the product
| Problem | Fix |
|---|---|
| **Server crashed at ~60 simultaneous successful bids** (connection pool jammed; error thrown outside `try`). | Audit log no longer waits while a connection is held; connect moved inside `try`; same everywhere. |
| **Stripe payments never completed** (`xss()` rewrote the raw webhook body). | Webhook skips sanitising; safe against repeated deliveries; answers 500 on failure so Stripe retries. |
| **Reserve price ignored** (prices arrive as text: `"9000.00" < "10000.00"` is false). | Compared as numbers. |
| **Auto-bid wrong** (one step at a time, stopped after 25 rounds, did nothing when set while someone else led). | Proper proxy bidding engine, same transaction and lock. |
| **Create Auction form unusable**: an input lost focus after every key press (component defined inside the page). | Component moved out. |
| **Live updates never worked in the dev setup** (Vite only forwarded `/api`, not the socket). | Proxy for `/socket.io` and `/uploads`. |
| **Auctions ended at the wrong moment when the database and Node used different time zones** (a 1-hour auction counted as over; or ran 8 hours extra). | Every date column is `timestamptz`; migration script included and rehearsed on an old database. |
| End time typed in the form was read in the *server's* time zone. | Browser sends an exact moment; server refuses times without a zone. |
| Admin Panel and image upload called `http://localhost:5000` directly and never refreshed an expired token (admin actions failed after 15 minutes). | Use the shared client. |
| "Newest" and "Most bids" sorted the wrong way round. | Sensible default order per sort. |
| **Buy Now price was collected and shown but nothing could use it.** | Working Buy Now: ends the auction instantly in one transaction; nobody pays above it; auto-bids are capped. |
| Auctions with long titles could never close; winner never got the live "you won" message; closing-without-winner was silent. | Fixed. |
| Demo logins did not work; email links pointed to pages that do not exist; payment page claimed success without checking; dashboard counts wrong (watchlist always 0). | Fixed. |
| Countdown trusted the visitor's clock. | Uses the server clock. |

## B. Security
Refunds admin-only and locked against double refunds · role read from the database every request · 2FA with authenticator app (attempt limits, disable needs password + code, setup cannot lock you out) · refresh tokens hashed and **unique per session** · uploads content-checked and served sandboxed · error details hidden in production · socket event flood limit, id validation, expired-token check · private/pending auctions hidden · strict id validation everywhere · input validation on auction fields · HTML escaped in emails · admin cannot suspend or demote self · production refuses to start with weak or example secrets · database statement and idle-transaction timeouts.

## C. Previously "known limitations", now fixed
| Limitation | Fix |
|---|---|
| One refresh token per user (second device signed out the first). | Per-device sessions (max 10), device list, sign out one/all devices; a stolen token ends only its own session. |
| A database hiccup during refresh was reported as "invalid token" and logged users out. | 500 on server errors; the app only signs out on a real 401/403. |
| Rate limits and live updates only worked on one server. | Optional Redis (`REDIS_URL`), tested with two real servers; fails open if Redis dies. |
| Time zones (see A). | Fixed. |

## D. Dependencies
`npm audit`: backend 11 → **0**, frontend 16 → **0** (including 2 critical, 2 high). Upgraded Vite 5→8, React Router 6→7, nodemailer, node-cron, express-rate-limit; removed unused `uuid` and `nodemon` (`node --watch`).

## E. Operations
Startup configuration checks · `/api/health` · graceful shutdown (SIGTERM) · unhandled errors logged instead of crashing · load scripts moved to `scripts/`.

## Not changed (your decision)
Tokens in `localStorage`; anti-sniping; email verification on signup. See README "Known limitations".
