const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { io } = require("socket.io-client");
const h = require("./helpers");

let srv, api, seller;
const sockets = [];
before(async () => { srv = await h.startServer({ port: 5110 }); api = h.client(srv.base); seller = await h.makeUser("seller"); });
after(async () => { sockets.forEach(s => s.close()); await srv.stop(); await h.pool.end(); });

const bid  = (u, id, amount)    => api.post("/api/bids", { token: u.token, body: { auctionId: id, amount } });
const auto = (u, id, maxAmount) => api.post("/api/bids/auto", { token: u.token, body: { auctionId: id, maxAmount } });
const buy  = (u, id)            => api.post("/api/bids/buy-now", { token: u.token, body: { auctionId: id } });
const withBuyNow = async (price, o = {}) => {
  const a = await h.makeAuction(seller.id, o);
  await h.pool.query("UPDATE auctions SET buy_now_price = $1 WHERE id = $2", [price, a.id]);
  return a;
};
const payments = async (id) => (await h.pool.query("SELECT * FROM payments WHERE auction_id = $1", [id])).rows;
const collect = (s, name) => { const got = []; s.on(name, d => got.push(d)); return got; };
const connect = (token) => new Promise((res, rej) => {
  const s = io(srv.base, { transports: ["websocket"], reconnection: false, auth: { token: token || "" } });
  sockets.push(s); s.on("connect", () => res(s)); s.on("connect_error", rej);
});

// ── Creating auctions with a Buy Now price ───────────────
const create = (over) => api.post("/api/auctions", { token: seller.token, body: {
  title: "Lamp", startPrice: 500, bidIncrement: 10, endTime: new Date(Date.now() + 86400000).toISOString(), ...over } });

test("Buy Now price must be higher than the start price and the reserve price", async () => {
  assert.equal((await create({ buyNowPrice: 500 })).status, 400);
  assert.equal((await create({ buyNowPrice: 400 })).status, 400);
  assert.equal((await create({ reservePrice: 800, buyNowPrice: 700 })).status, 400);
  const ok = await create({ reservePrice: 800, buyNowPrice: 900 });
  assert.equal(ok.status, 201);
  assert.equal(Number(ok.body.buy_now_price), 900);
});

test("empty optional fields from the form are accepted (what the page really sends)", async () => {
  const r = await create({ description: "", categoryId: "", reservePrice: "", buyNowPrice: "", bidIncrement: "1" });
  assert.equal(r.status, 201);
});

// ── Buying ───────────────────────────────────────────────
test("Buy Now wins the auction on the spot and creates the payment", async () => {
  const a = await withBuyNow(2000); const b = await h.makeUser();
  const r = await buy(b, a.id);
  assert.equal(r.status, 201);
  const row = await h.dbAuction(a.id);
  assert.equal(row.status, "closed");                       // no waiting for the once-a-minute job
  assert.equal(row.winner_id, b.id);
  assert.equal(Number(row.current_price), 2000);
  const pay = await payments(a.id);
  assert.equal(pay.length, 1); assert.equal(Number(pay[0].amount), 2000); assert.equal(pay[0].status, "pending");
});

test("after a Buy Now nobody can bid or buy again", async () => {
  const a = await withBuyNow(2000); const [x, y] = [await h.makeUser(), await h.makeUser()];
  await buy(x, a.id);
  assert.equal((await bid(y, a.id, 2100)).status, 400);
  assert.equal((await buy(y, a.id)).status, 400);
  assert.equal((await h.dbBids(a.id)).length, 1);
});

test("a normal bid at or above the Buy Now price is refused and points to Buy Now", async () => {
  const a = await withBuyNow(1500); const b = await h.makeUser();
  const r = await bid(b, a.id, 1500);
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Buy Now/);
  assert.equal((await bid(b, a.id, 9000)).status, 400);
  assert.equal((await bid(b, a.id, 1490)).status, 201);
});

test("Buy Now needs a Buy Now price, a login, the right role, and not your own auction", async () => {
  const plain = await h.makeAuction(seller.id); const b = await h.makeUser();
  assert.equal((await buy(b, plain.id)).status, 400);
  const a = await withBuyNow(2000);
  assert.equal((await api.post("/api/bids/buy-now", { body: { auctionId: a.id } })).status, 401);
  assert.equal((await buy(seller, a.id)).status, 403);
  const admin = await h.makeUser("admin"); const own = await withBuyNow(2000); await h.pool.query("UPDATE auctions SET seller_id = $1 WHERE id = $2", [admin.id, own.id]);
  assert.equal((await buy(admin, own.id)).status, 400);
  assert.equal((await buy(b, 99999999)).status, 404);
  assert.equal((await buy(b, "abc")).status, 400);
});

test("Buy Now is refused on ended, cancelled and pending auctions", async () => {
  const b = await h.makeUser();
  for (const o of [{ ends: "-1 minute" }, { status: "cancelled" }, { status: "pending_approval" }]) {
    const a = await withBuyNow(2000, o);
    assert.equal((await buy(b, a.id)).status, 400, JSON.stringify(o));
  }
});

test("Buy Now outbids the leader, who is told live; viewers see the sale and the closing", async () => {
  const a = await withBuyNow(2000); const [leader, buyer] = [await h.makeUser(), await h.makeUser()];
  await bid(leader, a.id, 1010);
  const viewer = await connect(), sl = await connect(leader.token);
  const bids = collect(viewer, "new_bid"), closed = collect(viewer, "auction_closed"), alerts = collect(sl, "outbid_alert");
  viewer.emit("join_auction", a.id); sl.emit("join_user_room"); await h.sleep(200);
  await buy(buyer, a.id); await h.sleep(500);
  assert.equal(bids.length, 1); assert.equal(bids[0].amount, 2000); assert.equal(bids[0].isBuyNow, true);
  assert.equal(closed.length, 1); assert.equal(closed[0].winnerId, buyer.id);
  assert.equal(alerts.length, 1); assert.equal(alerts[0].newHighBid, 2000);
});

test("20 people press Buy Now at once: exactly one gets it, one payment, one winning bid", async () => {
  const a = await withBuyNow(2000); const users = await Promise.all(Array.from({ length: 20 }, () => h.makeUser()));
  const results = await Promise.all(users.map(u => buy(u, a.id)));
  assert.equal(results.filter(r => r.status === 201).length, 1);
  assert.ok(results.every(r => r.status === 201 || r.status === 400));
  assert.equal((await payments(a.id)).length, 1);
  const bids = await h.dbBids(a.id);
  assert.equal(bids.length, 1);
  assert.equal((await h.dbAuction(a.id)).winner_id, bids[0].bidder_id);
});

test("Buy Now racing against normal bids always leaves a consistent auction", async () => {
  for (let round = 0; round < 4; round++) {
    const a = await withBuyNow(1500); const users = await Promise.all(Array.from({ length: 12 }, () => h.makeUser()));
    const jobs = users.map((u, i) => i === 5 ? buy(u, a.id) : bid(u, a.id, 1010 + 10 * i));
    const results = await Promise.all(jobs);
    const row = await h.dbAuction(a.id); const bids = await h.dbBids(a.id);
    const bought = results[5].status === 201;
    assert.equal(row.total_bids, bids.length);
    assert.equal(bids.filter(b => b.status !== "outbid" && b.status !== "won" && b.status !== "active").length, 0);
    if (bought) {
      assert.equal(row.status, "closed"); assert.equal(Number(row.current_price), 1500); assert.equal(row.winner_id, users[5].id);
      assert.equal((await payments(a.id)).length, 1);
      const sorted = bids.map(b => Number(b.amount));
      assert.equal(Math.max(...sorted), 1500);
      assert.equal(sorted.filter(v => v >= 1500).length, 1);   // only the Buy Now bid is at the cap
    } else {
      assert.equal(row.status, "active");
      assert.ok(Number(row.current_price) < 1500);
    }
  }
});

// ── Automatic bids and the cap ───────────────────────────
test("an auto-bid never pushes the price above the Buy Now price", async () => {
  const a = await withBuyNow(1100); const [x, y] = [await h.makeUser(), await h.makeUser()];
  await auto(y, a.id, 50000);
  for (let amt = 1020; amt < 1100; amt += 20) await bid(x, a.id, amt);
  const prices = (await h.dbBids(a.id)).map(b => Number(b.amount));
  assert.ok(Math.max(...prices) <= 1100, prices.join());
});

test("two auto-bids that reach the Buy Now price end the auction at that price; the earlier one wins", async () => {
  const a = await withBuyNow(2000); const [y, z] = [await h.makeUser(), await h.makeUser()];
  await auto(y, a.id, 5000); await auto(z, a.id, 5000);
  const row = await h.dbAuction(a.id);
  assert.equal(row.status, "closed");
  assert.equal(row.winner_id, y.id);
  assert.equal(Number(row.current_price), 2000);
  assert.equal((await payments(a.id)).length, 1);
});

test("an auto-bid acts at the Buy Now price even when one more increment would be above it", async () => {
  const a = await withBuyNow(1000, { start: 900, inc: 100 }); const y = await h.makeUser();
  await auto(y, a.id, 3000);                               // next valid bid would be 1000 = the cap
  const row = await h.dbAuction(a.id);
  assert.equal(row.status, "closed"); assert.equal(row.winner_id, y.id); assert.equal(Number(row.current_price), 1000);
});

test("a manual bid above the maximum of an auto-bid still works below the cap", async () => {
  const a = await withBuyNow(5000); const [x, y] = [await h.makeUser(), await h.makeUser()];
  await auto(y, a.id, 1100);
  assert.equal((await bid(x, a.id, 1200)).body.leading, true);
  assert.equal((await h.dbAuction(a.id)).status, "active");
});

// ── Sorting and clock ───────────────────────────────────
test("the Home page sort options start with the right end of the list", async () => {
  const mk = async (bids, ageMin) => {
    const a = await h.makeAuction(seller.id, { title: "SORTTEST" });
    await h.pool.query("UPDATE auctions SET total_bids = $1, created_at = NOW() - ($2 || ' minutes')::interval WHERE id = $3", [bids, String(ageMin), a.id]);
    return a;
  };
  const old = await mk(1, 500), mid = await mk(50, 300), fresh = await mk(10, 1);
  const get = async (sort) => (await api.get(`/api/auctions?sort=${sort}&limit=50&search=SORTTEST`)).body.auctions.map(a => a.id);
  const newest = await get("created_at"), most = await get("total_bids");
  assert.ok(newest.indexOf(fresh.id) < newest.indexOf(old.id), "Newest should list the newest first");
  assert.ok(most.indexOf(mid.id) < most.indexOf(old.id), "Most bids should list the biggest first");
  const asc = (await api.get("/api/auctions?sort=total_bids&order=ASC&limit=50&search=SORTTEST")).body.auctions.map(a => a.id);
  assert.ok(asc.indexOf(old.id) < asc.indexOf(mid.id), "an explicit order is still respected");
});

test("auction details include the server clock so countdowns do not depend on the visitor's device", async () => {
  const a = await h.makeAuction(seller.id);
  const r = await api.get(`/api/auctions/${a.id}`);
  assert.ok(Math.abs(new Date(r.body.server_time) - Date.now()) < 5000);
  const v = await connect(); const st = collect(v, "auction_state");
  v.emit("join_auction", a.id); await h.sleep(300);
  assert.ok(st[0].server_time);
});

test("an auction whose end time passed while waiting for approval cannot be approved", async () => {
  const admin = await h.makeUser("admin");
  const stale = await h.makeAuction(seller.id, { status: "pending_approval", ends: "-1 hour" });
  const r = await api.put(`/api/admin/auctions/${stale.id}/approve`, { token: admin.token, body: {} });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /end time/i);
  assert.equal((await h.dbAuction(stale.id)).status, "pending_approval");
  const fresh = await h.makeAuction(seller.id, { status: "pending_approval" });
  assert.equal((await api.put(`/api/admin/auctions/${fresh.id}/approve`, { token: admin.token, body: {} })).status, 200);
});

test("end times without a time zone are refused (the server must not guess)", async () => {
  const soon = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 19);   // e.g. 2026-12-22T10:30:00
  assert.equal((await create({ endTime: soon })).status, 400);
  assert.equal((await create({ endTime: soon + "+05:30" })).status, 201);
  assert.equal((await create({ endTime: soon + "Z" })).status, 201);
  assert.equal((await create({ endTime: new Date(Date.now() + 400 * 86400000).toISOString() })).status, 400);
});

test("create validation: long titles, bad category, bad image links", async () => {
  assert.equal((await create({ title: "T".repeat(201) })).status, 400);
  assert.equal((await create({ categoryId: 99999 })).status, 400);
  assert.equal((await create({ imageUrl: "javascript:alert(1)" })).status, 400);
  assert.equal((await create({ imageUrl: "/uploads/abc.png" })).status, 201);
  assert.equal((await create({ imageUrl: "https://example.com/a.jpg" })).status, 201);
});
