require("dotenv").config();
const jwt = require("jsonwebtoken");
const pool = require("./db");

const URL = process.env.TEST_URL || `http://localhost:${process.env.PORT || 5000}`;
const REQUESTS = 20;

(async () => {
  try {
    if (!process.env.JWT_SECRET) throw new Error("JWT_SECRET is missing from .env");

    const run = Date.now();
    const createUser = async (role, email) => {
      const result = await pool.query(
        "INSERT INTO users (name, email, password, role) VALUES ($1, $2, 'test', $3) RETURNING id",
        [email, email, role]
      );
      return result.rows[0].id;
    };

    const sellerId = await createUser("seller", `race-seller-${run}@test.local`);
    const bidders = await Promise.all(
      Array.from({ length: REQUESTS }, (_, i) =>
        createUser("bidder", `race-bidder-${run}-${i}@test.local`)
      )
    );

    const auctionResult = await pool.query(
      `INSERT INTO auctions
         (seller_id, title, start_price, current_price, bid_increment, start_time, end_time, status)
       VALUES ($1, 'RACE TEST', 1000, 1000, 10, NOW(), NOW() + INTERVAL '1 day', 'active')
       RETURNING id`,
      [sellerId]
    );
    const auctionId = auctionResult.rows[0].id;

    const results = await Promise.all(bidders.map(async (id) => {
      const token = jwt.sign({ id, role: "bidder" }, process.env.JWT_SECRET, { expiresIn: "5m" });
      const response = await fetch(`${URL}/api/bids`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ auctionId, amount: 1010 }),
      });
      return { status: response.status, body: await response.json() };
    }));

    const accepted = results.filter((r) => r.status === 201).length;
    const rejected = results.filter((r) => r.status === 400).length;
    const other = results.filter((r) => r.status !== 201 && r.status !== 400);

    const state = await pool.query(
      `SELECT a.current_price, a.total_bids, COUNT(b.id)::int AS bid_rows
       FROM auctions a LEFT JOIN bids b ON b.auction_id = a.id
       WHERE a.id = $1 GROUP BY a.id`,
      [auctionId]
    );
    const row = state.rows[0];

    console.log({
      requests: REQUESTS,
      accepted,
      rejected,
      unexpectedResponses: other.map((r) => ({ status: r.status, body: r.body })),
      finalPrice: row.current_price,
      totalBids: row.total_bids,
      bidRows: row.bid_rows,
    });

    if (
      accepted !== 1 || rejected !== REQUESTS - 1 ||
      Number(row.current_price) !== 1010 ||
      Number(row.total_bids) !== 1 ||
      Number(row.bid_rows) !== 1 ||
      other.length
    ) {
      throw new Error("FAIL: concurrent bid results or database state were inconsistent");
    }

    console.log("PASS: exactly one simultaneous bid was accepted.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();