const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const h = require("./helpers");

let srv, api, seller;
before(async () => { srv = await h.startServer({ port: 5104 }); api = h.client(srv.base); seller = await h.makeUser("seller"); });
after(async () => { await srv.stop(); await h.pool.end(); });

const bid  = (u, id, amount)    => api.post("/api/bids", { token: u.token, body: { auctionId: id, amount } });
const auto = (u, id, maxAmount) => api.post("/api/bids/auto", { token: u.token, body: { auctionId: id, maxAmount } });
const price = async (id) => Number((await h.dbAuction(id)).current_price);
const leader = async (id) => (await h.pool.query("SELECT bidder_id, amount FROM bids WHERE auction_id=$1 AND status='active'", [id])).rows;

async function sane(id, start = 1000) {
  const bids = await h.dbBids(id); const a = await h.dbAuction(id);
  const amounts = bids.map(b => Number(b.amount));
  assert.equal(new Set(amounts).size, amounts.length, "duplicate amounts " + amounts);
  assert.deepEqual([...amounts].sort((x, y) => x - y), amounts, "amounts not rising " + amounts);
  assert.equal(Number(a.current_price), Math.max(start, ...amounts));
  assert.equal(a.total_bids, bids.length);
  assert.equal(bids.filter(b => b.status === "active").length, bids.length ? 1 : 0);
}

test("an auto-bid on an empty auction opens at the minimum, then defends against a manual bid", async () => {
  const a = await h.makeAuction(seller.id); const [x, y] = [await h.makeUser(), await h.makeUser()];
  assert.equal((await auto(y, a.id, 5000)).status, 200);
  assert.equal(await price(a.id), 1010);                              // opens at the minimum bid
  const r = await bid(x, a.id, 1020);
  assert.equal(r.status, 201);
  assert.equal(r.body.leading, false);
  assert.equal(await price(a.id), 1030);                              // one increment above the manual bid
  assert.equal((await leader(a.id))[0].bidder_id, y.id);
  await sane(a.id);
});

test("the auto-bidder keeps answering until the manual bidder passes the maximum", async () => {
  const a = await h.makeAuction(seller.id); const [x, y] = [await h.makeUser(), await h.makeUser()];
  await auto(y, a.id, 1100);
  await bid(x, a.id, 1020); assert.equal(await price(a.id), 1030);
  await bid(x, a.id, 1090); assert.equal(await price(a.id), 1100);   // capped at the maximum
  assert.equal((await leader(a.id))[0].bidder_id, y.id);
  const r = await bid(x, a.id, 1110);                                // beats the maximum
  assert.equal(r.body.leading, true);
  assert.equal((await leader(a.id))[0].bidder_id, x.id);
  await sane(a.id);
});

test("two auto-bids: the higher maximum wins and pays one increment above the lower one", async () => {
  const a = await h.makeAuction(seller.id); const [x, y, z] = [await h.makeUser(), await h.makeUser(), await h.makeUser()];
  await auto(y, a.id, 5000); await auto(z, a.id, 8000);
  await bid(x, a.id, 1010);
  assert.equal(await price(a.id), 5010);                             // used to stop at 1,260 in the old code
  assert.equal((await leader(a.id))[0].bidder_id, z.id);
  await sane(a.id);
});

test("an auto-bid never spends more than its own maximum", async () => {
  const a = await h.makeAuction(seller.id); const [x, y] = [await h.makeUser(), await h.makeUser()];
  await auto(y, a.id, 1234);
  for (let amt = 1010; amt <= 1220; amt += 30) await bid(x, a.id, amt);
  const mine = (await h.dbBids(a.id)).filter(b => b.bidder_id === y.id).map(b => Number(b.amount));
  assert.ok(mine.length > 0 && Math.max(...mine) <= 1234, `y bid ${mine}`);
  await sane(a.id);
});

test("setting an auto-bid while someone else leads bids straight away", async () => {
  const a = await h.makeAuction(seller.id); const [x, y] = [await h.makeUser(), await h.makeUser()];
  await bid(x, a.id, 1010);
  const r = await auto(y, a.id, 3000);
  assert.equal(r.status, 200);
  assert.equal(await price(a.id), 1020);
  assert.equal((await leader(a.id))[0].bidder_id, y.id);
});

test("setting an auto-bid on an auction with no bids opens at the minimum bid", async () => {
  const a = await h.makeAuction(seller.id); const y = await h.makeUser();
  await auto(y, a.id, 3000);
  assert.equal(await price(a.id), 1010);
  assert.equal((await leader(a.id))[0].bidder_id, y.id);
});

test("equal maximums: the earlier auto-bid wins, at the shared maximum", async () => {
  const a = await h.makeAuction(seller.id); const [y, z] = [await h.makeUser(), await h.makeUser()];
  await auto(y, a.id, 2000); await auto(z, a.id, 2000);
  assert.equal(await price(a.id), 2000);
  assert.equal((await leader(a.id))[0].bidder_id, y.id);
  await sane(a.id);
});

test("an auto-bid below the minimum next bid is rejected", async () => {
  const a = await h.makeAuction(seller.id); const y = await h.makeUser();
  assert.equal((await auto(y, a.id, 1005)).status, 400);
});

test("the seller cannot set an auto-bid on their own auction", async () => {
  const admin = await h.makeUser("admin"); const a = await h.makeAuction(admin.id);
  assert.equal((await auto(admin, a.id, 9000)).status, 400);
});

test("auto-bids are rejected on ended auctions", async () => {
  const a = await h.makeAuction(seller.id, { ends: "-1 minute" }); const y = await h.makeUser();
  assert.equal((await auto(y, a.id, 9000)).status, 400);
});

test("auto-bids from many people at once leave consistent data", async () => {
  const a = await h.makeAuction(seller.id);
  const users = await Promise.all(Array.from({ length: 30 }, () => h.makeUser()));
  const maxes = users.map((_, i) => 2000 + 100 * i);
  const results = await Promise.all(users.map((u, i) => auto(u, a.id, maxes[i])));
  // Someone who registers after the price has passed their maximum is correctly turned away
  assert.ok(results.every(r => r.status === 200 || r.status === 400), results.map(r => r.status).join());
  const accepted = maxes.filter((_, i) => results[i].status === 200).sort((p, q) => q - p);
  await sane(a.id);
  assert.equal((await leader(a.id))[0].bidder_id, users[users.length - 1].id);   // highest maximum always wins
  assert.equal(await price(a.id), accepted[1] + 10);                              // second-highest accepted maximum + one increment
});

test("manual bids mixed with auto-bids, all at once, stay consistent", async () => {
  const a = await h.makeAuction(seller.id);
  const users = await Promise.all(Array.from({ length: 40 }, () => h.makeUser()));
  const jobs = users.map((u, i) => i % 2 ? auto(u, a.id, 1500 + 50 * i) : bid(u, a.id, 1010 + 10 * i));
  const results = await Promise.all(jobs);
  assert.ok(results.every(r => [200, 201, 400].includes(r.status)), results.map(r => r.status).join());
  await sane(a.id);
});
