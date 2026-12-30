// BidWave live-update test. Put in backend/ and run:
//   npm i -D socket.io-client@4
//   node scripts/load-live.js 500        (500 connected viewers, 20 bids)
// Start the server with LOAD_TEST=true. Local database only.
require("dotenv").config();
const jwt = require("jsonwebtoken");
const { io } = require("socket.io-client");
const pool = require("../db");

const URL = process.env.TEST_URL || `http://localhost:${process.env.PORT || 5000}`;
const N = Number(process.argv[2] || 500), BIDS = 20;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const user = async (email, role) => (await pool.query(
  `INSERT INTO users (name,email,password,role) VALUES ($1,$1,'x',$2)
   ON CONFLICT (email) DO UPDATE SET is_active = true RETURNING id`, [email, role])).rows[0].id;

(async () => {
  const seller = await user("liveseller@test.local", "seller");
  const bidder = await user("livebidder@test.local", "bidder");
  const token = jwt.sign({ id: bidder, role: "bidder" }, process.env.JWT_SECRET, { expiresIn: "1h" });
  const auctionId = (await pool.query(
    `INSERT INTO auctions (seller_id,title,start_price,current_price,bid_increment,start_time,end_time,status)
     VALUES ($1,'LIVE TEST',1000,1000,10,NOW(),NOW() + INTERVAL '1 day','active') RETURNING id`, [seller])).rows[0].id;

  let sentAt = 0, expected = 0;
  const times = [], sockets = [];
  for (let i = 0; i < N; i += 50) {
    await Promise.all(Array.from({ length: Math.min(50, N - i) }, () => new Promise((resolve, reject) => {
      const s = io(URL, { transports: ["websocket"], reconnection: false });
      sockets.push(s);
      const timer = setTimeout(() => reject(new Error("viewer could not join")), 20000);
      s.on("connect", () => s.emit("join_auction", auctionId));
      s.once("auction_state", () => { clearTimeout(timer); resolve(); });
      s.on("new_bid", d => { if (d.amount === expected) times.push(performance.now() - sentAt); });
    })));
  }
  await sleep(2000);

  for (let i = 1; i <= BIDS; i++) {
    expected = 1000 + 10 * i;
    sentAt = performance.now();
    const res = await fetch(`${URL}/api/bids`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ auctionId, amount: expected }),
    });
    if (res.status !== 201) throw new Error(`bid failed: ${res.status}`);
    await sleep(1000);
  }

  times.sort((a, b) => a - b);
  const pct = p => Math.round(times[Math.min(times.length - 1, Math.floor(times.length * p))]);
  console.log(`${N} viewers: ${times.length}/${N * BIDS} updates delivered, p50 ${pct(0.5)}ms, p95 ${pct(0.95)}ms, max ${pct(1)}ms`);
  sockets.forEach(s => s.close());
  await pool.end();
  process.exit(0);
})().catch(e => { console.error(e.message); process.exit(1); });
