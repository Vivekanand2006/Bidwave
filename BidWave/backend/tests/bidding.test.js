const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const h = require("./helpers");

let srv, api, seller;
before(async () => { srv = await h.startServer({ port: 5103 }); api = h.client(srv.base); seller = await h.makeUser("seller"); });
after(async () => { await srv.stop(); await h.pool.end(); });

const bid = (user, auctionId, amount) => api.post("/api/bids", { token: user.token, body: { auctionId, amount } });
const makeBidders = (n) => Promise.all(Array.from({ length: n }, () => h.makeUser("bidder")));

test("a valid bid is saved and raises the price", async () => {
  const a = await h.makeAuction(seller.id); const b = await h.makeUser();
  const r = await bid(b, a.id, 1010);
  assert.equal(r.status, 201);
  const row = await h.dbAuction(a.id);
  assert.equal(Number(row.current_price), 1010);
  assert.equal(row.total_bids, 1);
});

test("a bid below the minimum (price + increment) is rejected", async () => {
  const a = await h.makeAuction(seller.id); const b = await h.makeUser();
  const r = await bid(b, a.id, 1009);
  assert.equal(r.status, 400);
  assert.equal(r.body.minBid, 1010);
  assert.equal((await h.dbBids(a.id)).length, 0);
});

test("invalid amounts are rejected: zero, negative, text, infinity, absurdly large", async () => {
  const a = await h.makeAuction(seller.id); const b = await h.makeUser();
  for (const amount of [0, -50, "abc", "1e999", 1e12, null]) {
    const r = await bid(b, a.id, amount);
    assert.equal(r.status, 400, `amount ${amount} gave ${r.status}`);
  }
  assert.equal((await bid(b, "abc", 5000)).status, 400);
  assert.equal((await h.dbBids(a.id)).length, 0);
});

test("you cannot bid on your own auction", async () => {
  const s = await h.makeUser("admin"); // admins may bid, but not on their own listing
  const a = await h.makeAuction(s.id);
  assert.equal((await bid(s, a.id, 5000)).status, 400);
});

test("bids on ended, pending and cancelled auctions are rejected", async () => {
  const b = await h.makeUser();
  const ended = await h.makeAuction(seller.id, { ends: "-1 minute" });
  const pending = await h.makeAuction(seller.id, { status: "pending_approval" });
  const cancelled = await h.makeAuction(seller.id, { status: "cancelled" });
  for (const a of [ended, pending, cancelled]) assert.equal((await bid(b, a.id, 9000)).status, 400);
  assert.equal((await bid(b, 99999999, 9000)).status, 404);
});

test("the previous leader is marked outbid, only one bid is active", async () => {
  const a = await h.makeAuction(seller.id); const [x, y] = await makeBidders(2);
  await bid(x, a.id, 1010); await bid(y, a.id, 1020);
  const rows = await h.dbBids(a.id);
  assert.deepEqual(rows.map(r => r.status), ["outbid", "active"]);
});

test("decimal increments do not drift (0.1 + 0.2 style errors)", async () => {
  const a = await h.makeAuction(seller.id, { start: 100, inc: 0.1 }); const [x, y] = await makeBidders(2);
  assert.equal((await bid(x, a.id, 100.1)).status, 201);
  assert.equal((await bid(y, a.id, 100.2)).status, 201);
  assert.equal((await bid(x, a.id, 100.3)).status, 201);
  assert.equal(Number((await h.dbAuction(a.id)).current_price), 100.3);
});

// ── Concurrency: the core promise of the project ─────────
async function checkInvariants(auctionId, start, inc, results) {
  const bids = await h.dbBids(auctionId);
  const a = await h.dbAuction(auctionId);
  const amounts = bids.map(b => Number(b.amount));
  assert.equal(new Set(amounts).size, amounts.length, "duplicate bid amounts (double bid)");
  assert.ok(amounts.every((v, i) => v >= (i ? amounts[i - 1] : start) + inc), "a bid below the minimum was accepted");
  assert.equal(Number(a.current_price), Math.max(start, ...amounts), "price is not the highest bid");
  assert.equal(a.total_bids, bids.length, "total_bids does not match saved bids");
  assert.equal(bids.filter(b => b.status === "active").length, bids.length ? 1 : 0, "not exactly one active bid");
  assert.equal(results.filter(r => r.status === 201).length, bids.length, "success responses do not match saved bids");
  const errors = results
  .filter(r => r.status >= 500)
  .map(r => ({
    status: r.status,
    error: r.body?.error ?? r.body
  }));

assert.ok(
  results.every(r => r.status === 201 || r.status === 400),
  "Unexpected server responses: " + JSON.stringify(errors)
);
}

test("100 people bid the SAME amount at once: exactly one wins, no double bid", async () => {
  const a = await h.makeAuction(seller.id); const users = await makeBidders(100);
  const results = await Promise.all(users.map(u => bid(u, a.id, 1010)));
  assert.equal(results.filter(r => r.status === 201).length, 1);
  await checkInvariants(a.id, 1000, 10, results);
});

test("100 people bid DIFFERENT amounts at once: the saved price is the highest accepted bid", async () => {
  const a = await h.makeAuction(seller.id); const users = await makeBidders(100);
  const amounts = users.map((_, i) => 1000 + 10 * (i + 1)).sort(() => Math.random() - 0.5);
  const results = await Promise.all(users.map((u, i) => bid(u, a.id, amounts[i])));
  await checkInvariants(a.id, 1000, 10, results);
});

test("100 successful bids on 100 different auctions at once all succeed (pool-deadlock regression)", async () => {
  const users = await makeBidders(100);
  const auctions = await Promise.all(users.map(() => h.makeAuction(seller.id)));
  const results = await Promise.all(users.map((u, i) => bid(u, auctions[i].id, 1010)));
console.error("SERVER LOG:\n", srv.getLog());
  assert.equal(results.filter(r => r.status === 201).length, 100, `statuses: ${[...new Set(results.map(r => r.status))]}`);
  assert.ok(srv.alive(), "server crashed");
  const saved = (await h.pool.query("SELECT COUNT(*)::int n FROM bids WHERE auction_id = ANY($1)", [auctions.map(a => a.id)])).rows[0].n;
  assert.equal(saved, 100);
});

test("the server stays alive and keeps serving after the load", async () => {
  assert.ok(srv.alive());
  assert.equal((await api.get("/")).status, 200);
});

test("bidding is rate limited per IP (31st bid in a minute gets 429) when limits are on", async () => {
  const strict = await h.startServer({ port: 5113, env: { LOAD_TEST: "false" } });
  try {
    const c = h.client(strict.base); const b = await h.makeUser(); const a = await h.makeAuction(seller.id);
    const codes = [];
    for (let i = 0; i < 32; i++) codes.push((await c.post("/api/bids", { token: b.token, body: { auctionId: a.id, amount: 1010 + i * 10 } })).status);
    assert.equal(codes.filter(c => c === 429).length, 2);
    assert.equal(codes.indexOf(429), 30);
  } finally { await strict.stop(); }
});
