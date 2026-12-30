const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { execFile } = require("child_process");
const h = require("./helpers");
const { closeExpiredAuctions } = require("../utils/auctionCloser");

let seller;
before(async () => { seller = await h.makeUser("seller"); });
after(async () => { await h.pool.end(); });

// An auction that already has bids and has just expired
async function expiredAuction({ bids = [], reserve = null } = {}) {
  const a = await h.makeAuction(seller.id, { reserve, ends: "1 day" });
  const bidders = [];
  for (const amount of bids) {
    const u = await h.makeUser(); bidders.push(u);
    await h.pool.query("INSERT INTO bids (auction_id, bidder_id, amount) VALUES ($1,$2,$3)", [a.id, u.id, amount]);
    await h.pool.query("UPDATE auctions SET current_price = $1, total_bids = total_bids + 1 WHERE id = $2", [amount, a.id]);
  }
  await h.pool.query("UPDATE auctions SET end_time = NOW() - INTERVAL '2 minutes' WHERE id = $1", [a.id]);
  return { a, bidders };
}
const closed = (id) => h.dbAuction(id);
const payments = async (id) => (await h.pool.query("SELECT * FROM payments WHERE auction_id = $1", [id])).rows;

test("the highest bidder wins, gets a payment record and a notification", async () => {
  const { a, bidders } = await expiredAuction({ bids: [1010, 1020, 1500] });
  await closeExpiredAuctions(null);
  const row = await closed(a.id);
  assert.equal(row.status, "closed");
  assert.equal(row.winner_id, bidders[2].id);
  const pay = await payments(a.id);
  assert.equal(pay.length, 1);
  assert.equal(Number(pay[0].amount), 1500);
  assert.equal(pay[0].status, "pending");
  const n = await h.pool.query("SELECT * FROM notifications WHERE user_id = $1 AND type = 'auction_won'", [bidders[2].id]);
  assert.equal(n.rows.length, 1);
  const statuses = (await h.dbBids(a.id)).map(b => b.status);
  assert.deepEqual(statuses, ["outbid", "outbid", "won"]);
});

test("reserve price NOT met: no winner, no payment (₹9,000 vs ₹10,000 reserve)", async () => {
  const { a } = await expiredAuction({ bids: [9000], reserve: 10000 });
  await closeExpiredAuctions(null);
  const row = await closed(a.id);
  assert.equal(row.status, "closed");
  assert.equal(row.winner_id, null);
  assert.equal((await payments(a.id)).length, 0);
});

test("reserve price met exactly: the bidder wins", async () => {
  const { a, bidders } = await expiredAuction({ bids: [10000], reserve: 10000 });
  await closeExpiredAuctions(null);
  assert.equal((await closed(a.id)).winner_id, bidders[0].id);
});

test("reserve compared as numbers, not text (99 vs reserve 100000)", async () => {
  const { a } = await expiredAuction({ bids: [99], reserve: 100000 });
  await closeExpiredAuctions(null);
  assert.equal((await closed(a.id)).winner_id, null);
});

test("no bids: the auction closes without a winner", async () => {
  const { a } = await expiredAuction({ bids: [] });
  await closeExpiredAuctions(null);
  const row = await closed(a.id);
  assert.equal(row.status, "closed"); assert.equal(row.winner_id, null);
  assert.equal((await payments(a.id)).length, 0);
});

test("an auction that has not ended yet is left alone", async () => {
  const a = await h.makeAuction(seller.id, { ends: "1 hour" });
  await closeExpiredAuctions(null);
  assert.equal((await closed(a.id)).status, "active");
});

test("pending and cancelled auctions are never closed", async () => {
  const p = await h.makeAuction(seller.id, { status: "pending_approval", ends: "-1 hour" });
  const c = await h.makeAuction(seller.id, { status: "cancelled", ends: "-1 hour" });
  await closeExpiredAuctions(null);
  assert.equal((await closed(p.id)).status, "pending_approval");
  assert.equal((await closed(c.id)).status, "cancelled");
});

test("running the closer twice does not create a second payment or notification", async () => {
  const { a, bidders } = await expiredAuction({ bids: [1010] });
  await closeExpiredAuctions(null); await closeExpiredAuctions(null);
  assert.equal((await payments(a.id)).length, 1);
  const n = await h.pool.query("SELECT 1 FROM notifications WHERE user_id = $1 AND type = 'auction_won'", [bidders[0].id]);
  assert.equal(n.rows.length, 1);
});

test("an auction with a very long title still closes (notification title is trimmed)", async () => {
  const { a, bidders } = await expiredAuction({ bids: [1010] });
  await h.pool.query("UPDATE auctions SET title = $1 WHERE id = $2", ["T".repeat(250), a.id]);
  await closeExpiredAuctions(null);
  const row = await closed(a.id);
  assert.equal(row.status, "closed");
  assert.equal(row.winner_id, bidders[0].id);
});

test("one failing auction does not stop the others from closing", async () => {
  const good1 = await expiredAuction({ bids: [1010] });
  const bad   = await expiredAuction({ bids: [1010] });
  const good2 = await expiredAuction({ bids: [1010] });
  // Make closing fail for ONE auction only, using a temporary database trigger
  await h.pool.query(`CREATE OR REPLACE FUNCTION test_fail_close() RETURNS trigger AS $$
    BEGIN IF NEW.auction_id = ${bad.a.id} THEN RAISE EXCEPTION 'simulated failure'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
  await h.pool.query("CREATE TRIGGER test_fail_close BEFORE INSERT ON payments FOR EACH ROW EXECUTE FUNCTION test_fail_close()");
  try {
    await closeExpiredAuctions(null);
  } finally {
    await h.pool.query("DROP TRIGGER test_fail_close ON payments");
    await h.pool.query("DROP FUNCTION test_fail_close()");
  }
  assert.equal((await closed(good1.a.id)).status, "closed");
  assert.equal((await closed(good2.a.id)).status, "closed");
  const failed = await closed(bad.a.id);
  assert.equal(failed.status, "active");               // rolled back completely, retried next minute
  assert.equal(failed.winner_id, null);
  assert.equal((await payments(bad.a.id)).length, 0);
  await closeExpiredAuctions(null);                    // next run (trigger gone) closes it
  assert.equal((await closed(bad.a.id)).status, "closed");
});

test("two servers closing at the same time never close an auction twice", async () => {
  const batch = [];
  for (let i = 0; i < 12; i++) batch.push(await expiredAuction({ bids: [1010, 1020] }));
  const otherProcess = () => new Promise((resolve, reject) => {
  const script = `
    const pool = require("./db");
    const { closeExpiredAuctions } = require("./utils/auctionCloser");

    closeExpiredAuctions(null)
      .then(async results => {
        console.log("CLOSER_RESULT=" + results.length);
        await pool.end();
      })
      .catch(async err => {
        console.error("CLOSER_ERROR:", err.stack || err);
        await pool.end().catch(() => {});
        process.exitCode = 1;
      });
  `;

  execFile(
    process.execPath,
    ["-e", script],
    { cwd: h.ROOT, env: { ...process.env }, timeout: 30000 },
    (err, stdout, stderr) => {
      if (err) {
        return reject(new Error(
          "Second server failed:\n" + stderr + "\n" + stdout
        ));
      }

      const match = stdout.match(/CLOSER_RESULT=(\d+)/);

      if (!match) {
        return reject(new Error(
          "Could not read closer result:\n" + stdout + "\n" + stderr
        ));
      }

      resolve(Number(match[1]));
    }
  );
});
  const [mine, theirs] = await Promise.all([closeExpiredAuctions(null).then(r => r.length), otherProcess()]);
  for (const { a } of batch) {
    assert.equal((await payments(a.id)).length, 1, `auction ${a.id} payment rows`);
    assert.equal((await closed(a.id)).status, "closed");
  }
  assert.ok(mine + theirs >= 12, `closed ${mine} + ${theirs}`);
});

test("a bid being placed at the moment of closing is never lost or double counted", async () => {
  const srv = await h.startServer({ port: 5105 });
  try {
    const api = h.client(srv.base);
    const { a, bidders } = await expiredAuction({ bids: [1010] });
    await h.pool.query("UPDATE auctions SET end_time = NOW() + INTERVAL '1 hour' WHERE id = $1", [a.id]);
    const late = await h.makeUser();
    // fire a bid and the closer together, then expire the auction
    const bidding = api.post("/api/bids", { token: late.token, body: { auctionId: a.id, amount: 1020 } });
    await bidding;
    await h.pool.query("UPDATE auctions SET end_time = NOW() - INTERVAL '1 minute' WHERE id = $1", [a.id]);
    await closeExpiredAuctions(null);
    const row = await closed(a.id);
    assert.equal(row.winner_id, late.id);
    const tooLate = await api.post("/api/bids", { token: bidders[0].token, body: { auctionId: a.id, amount: 5000 } });
    assert.equal(tooLate.status, 400);
  } finally { await srv.stop(); }
});
