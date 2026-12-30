// BidWave concurrency test. Run from the backend folder:
//   npm run load-test             (100 concurrent bidders, 5 rounds)
//   node scripts/load-bids.js 200 5   (200 bidders, 5 rounds)
// Start the server first with LOAD_TEST=true. Use a LOCAL database only:
// it creates test users and test auctions.
require("dotenv").config();
const jwt  = require("jsonwebtoken");
const pool = require("../db");

const URL    = process.env.TEST_URL || `http://localhost:${process.env.PORT || 5000}`;
const N      = Number(process.argv[2] || 100);
const ROUNDS = Number(process.argv[3] || 5);
const START = 1000, INC = 10;

async function setupUsers() {
  const ids = [];
  for (let i = 0; i < N; i++) {
    const r = await pool.query(
      `INSERT INTO users (name,email,password,role) VALUES ($1,$2,'x','bidder')
       ON CONFLICT (email) DO UPDATE SET is_active = true RETURNING id`,
      [`Load ${i}`, `load${i}@test.local`]);
    ids.push(r.rows[0].id);
  }
  return ids.map(id => jwt.sign({ id, role: "bidder" }, process.env.JWT_SECRET, { expiresIn: "1h" }));
}

async function newAuction() {
  const seller = await pool.query(
    `INSERT INTO users (name,email,password,role) VALUES ('Load Seller','loadseller@test.local','x','seller')
     ON CONFLICT (email) DO UPDATE SET is_active = true RETURNING id`);
  const a = await pool.query(
    `INSERT INTO auctions (seller_id,title,start_price,current_price,bid_increment,start_time,end_time,status)
     VALUES ($1,'LOAD TEST',$2,$2,$3,NOW(),NOW() + INTERVAL '1 day','active') RETURNING id`,
    [seller.rows[0].id, START, INC]);
  return a.rows[0].id;
}

async function bid(token, auctionId, amount) {
  const t = performance.now();
  try {
    const res = await fetch(`${URL}/api/bids`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ auctionId, amount }),
      signal: AbortSignal.timeout(20000),
    });
    await res.text();
    return { status: res.status, ms: performance.now() - t };
  } catch {
    return { status: "NETWORK_ERROR", ms: performance.now() - t };
  }
}

async function verify(auctionId, results, sameAmount) {
  const bids = (await pool.query("SELECT * FROM bids WHERE auction_id=$1 ORDER BY id", [auctionId])).rows;
  const a    = (await pool.query("SELECT * FROM auctions WHERE id=$1", [auctionId])).rows[0];
  const amounts  = bids.map(b => Number(b.amount));
  const accepted = results.filter(r => r.status === 201).length;
  const failures = [];
  const check = (ok, msg) => { if (!ok) failures.push(msg); };

  check(new Set(amounts).size === amounts.length, "duplicate bid amounts");
  check(amounts.every((v, i) => v >= (i ? amounts[i - 1] : START) + INC), "accepted a bid below the minimum");
  check(Number(a.current_price) === Math.max(START, ...amounts), "current_price is not the highest bid");
  check(a.total_bids === bids.length, `total_bids=${a.total_bids} but ${bids.length} rows`);
  check(bids.filter(b => b.status === "active").length === (bids.length ? 1 : 0), "not exactly one active bid");
  check(accepted === bids.length, `${accepted} success responses but ${bids.length} saved bids`);
  check(results.every(r => r.status === 201 || r.status === 400), "some requests got 429/500/network errors");
  if (sameAmount) check(accepted === 1, `${accepted} identical bids accepted (expected 1)`);
  return failures;
}

(async () => {
  const tokens = await setupUsers();
  let failedRounds = 0;
  const times = [];

  for (let round = 1; round <= ROUNDS; round++) {
    for (const scenario of ["same-amount", "mixed-amounts"]) {
      const same = scenario === "same-amount";
      const auctionId = await newAuction();
      const amounts = tokens.map((_, i) => START + INC * (same ? 1 : i + 1));
      if (!same) amounts.sort(() => Math.random() - 0.5);

      const results = await Promise.all(tokens.map((t, i) => bid(t, auctionId, amounts[i])));
      await new Promise(r => setTimeout(r, 500));

      const failures = await verify(auctionId, results, same);
      const count = {};
      results.forEach(r => (count[r.status] = (count[r.status] || 0) + 1));
      times.push(...results.map(r => r.ms));
      if (failures.length) failedRounds++;
      console.log(`round ${round} ${scenario.padEnd(13)} ${JSON.stringify(count)}  ${failures.length ? "FAIL: " + failures.join("; ") : "PASS"}`);
    }
  }

  // Different auctions, one valid bid each: every request should succeed.
  for (let round = 1; round <= ROUNDS; round++) {
    const auctions = [];
    for (let i = 0; i < N; i++) auctions.push(await newAuction());
    const results = await Promise.all(tokens.map((t, i) => bid(t, auctions[i], START + INC)));
    await new Promise(r => setTimeout(r, 1000));
    const saved = (await pool.query("SELECT COUNT(*)::int AS n FROM bids WHERE auction_id = ANY($1)", [auctions])).rows[0].n;
    const count = {};
    results.forEach(r => (count[r.status] = (count[r.status] || 0) + 1));
    times.push(...results.map(r => r.ms));
    const ok = count[201] === N && saved === N;
    if (!ok) failedRounds++;
    console.log(`round ${round} many-auctions ${JSON.stringify(count)}  ${ok ? "PASS" : `FAIL: expected ${N} successes, ${saved} bids saved`}`);
  }

  times.sort((a, b) => a - b);
  const pct = p => Math.round(times[Math.min(times.length - 1, Math.floor(times.length * p))]);
  console.log(`\n${N} concurrent bidders, ${times.length} requests, p50 ${pct(0.5)}ms, p95 ${pct(0.95)}ms`);
  console.log(failedRounds ? `${failedRounds} round(s) FAILED` : "ALL ROUNDS PASSED");
  await pool.end();
  process.exit(failedRounds ? 1 : 0);
})();
