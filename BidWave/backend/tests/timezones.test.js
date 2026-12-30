const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const h = require("./helpers");

after(async () => { await h.pool.end(); });

// The database session zone and the Node zone are set DIFFERENTLY on purpose.
// Before the columns became TIMESTAMPTZ, an auction ending in one hour was treated as already
// over (or as lasting many extra hours) whenever the two zones did not match.
for (const dbZone of ["UTC", "Pacific/Kiritimati", "America/Los_Angeles", "Asia/Kolkata"]) {
  test(`an auction ending in 1 hour behaves correctly when the database zone is ${dbZone} and Node is UTC`, async () => {
    const srv = await h.startServer({ port: 5140 + ["UTC", "Pacific/Kiritimati", "America/Los_Angeles", "Asia/Kolkata"].indexOf(dbZone),
      env: { PGOPTIONS: `-c timezone=${dbZone}`, TZ: "UTC" } });
    try {
      const api = h.client(srv.base);
      const seller = await h.makeUser("seller"), admin = await h.makeUser("admin"), bidder = await h.makeUser();
      const ends = new Date(Date.now() + 3600e3);
      const c = await api.post("/api/auctions", { token: seller.token, body: { title: "tz", startPrice: 100, bidIncrement: 10, endTime: ends.toISOString() } });
      assert.equal(c.status, 201);
      assert.equal(new Date(c.body.end_time).getTime(), ends.getTime(), "the saved end time is the same instant");
      assert.equal((await api.put(`/api/admin/auctions/${c.body.id}/approve`, { token: admin.token, body: {} })).status, 200);
      assert.equal((await api.post("/api/bids", { token: bidder.token, body: { auctionId: c.body.id, amount: 110 } })).status, 201);
      // the closer must NOT close it early ...
      const { closeExpiredAuctions } = require("../utils/auctionCloser");
      await closeExpiredAuctions(null);
      assert.equal((await h.dbAuction(c.body.id)).status, "active");
      // ... and must close it once the real end time has passed
      await h.pool.query("UPDATE auctions SET end_time = NOW() - INTERVAL '1 minute' WHERE id = $1", [c.body.id]);
      await closeExpiredAuctions(null);
      assert.equal((await h.dbAuction(c.body.id)).status, "closed");
    } finally { await srv.stop(); }
  });
}

test("every date column in the database is a real point in time (timestamptz)", async () => {
  const r = await h.pool.query("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND data_type = 'timestamp without time zone'");
  assert.deepEqual(r.rows, []);
});
