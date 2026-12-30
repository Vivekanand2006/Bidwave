const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { io } = require("socket.io-client");
const jwt = require("jsonwebtoken");
const h = require("./helpers");

let srv, api, seller;
const sockets = [];
before(async () => { srv = await h.startServer({ port: 5107 }); api = h.client(srv.base); seller = await h.makeUser("seller"); });
after(async () => { sockets.forEach(s => s.close()); await srv.stop(); await h.pool.end(); });

function connect(token) {
  const s = io(srv.base, { transports: ["websocket"], reconnection: false, auth: { token: token || "" } });
  sockets.push(s);
  return new Promise((res, rej) => { s.on("connect", () => res(s)); s.on("connect_error", rej); });
}
// Collect every event of a given name
const collect = (s, name) => { const got = []; s.on(name, d => got.push(d)); return got; };
const bid  = (u, id, amount) => api.post("/api/bids", { token: u.token, body: { auctionId: id, amount } });
const auto = (u, id, maxAmount) => api.post("/api/bids/auto", { token: u.token, body: { auctionId: id, maxAmount } });

test("viewers of an auction get new bids live; viewers of another auction do not", async () => {
  const a1 = await h.makeAuction(seller.id), a2 = await h.makeAuction(seller.id); const b = await h.makeUser();
  const v1 = await connect(), v2 = await connect();
  const got1 = collect(v1, "new_bid"), got2 = collect(v2, "new_bid");
  v1.emit("join_auction", a1.id); v2.emit("join_auction", a2.id);
  await h.sleep(300);
  await bid(b, a1.id, 1010);
  await h.sleep(300);
  assert.equal(got1.length, 1);
  assert.equal(got1[0].amount, 1010);
  assert.equal(got2.length, 0);
});

test("a new viewer immediately receives the current auction state", async () => {
  const a = await h.makeAuction(seller.id); const b = await h.makeUser();
  await bid(b, a.id, 1010);
  const v = await connect();
  const states = collect(v, "auction_state");
  v.emit("join_auction", a.id);
  await h.sleep(300);
  assert.equal(states.length, 1);
  assert.equal(Number(states[0].current_price), 1010);
  assert.equal(states[0].total_bids, 1);
});

test("the viewer count goes up and down", async () => {
  const a = await h.makeAuction(seller.id);
  const v1 = await connect(), v2 = await connect();
  const counts = collect(v1, "viewers_update");
  v1.emit("join_auction", a.id); await h.sleep(150);
  v2.emit("join_auction", a.id); await h.sleep(150);
  v2.emit("leave_auction", a.id); await h.sleep(150);
  assert.deepEqual(counts.map(c => c.viewers), [1, 2, 1]);
});

test("only the previous leader gets the private outbid alert", async () => {
  const a = await h.makeAuction(seller.id); const [x, y, bystander] = [await h.makeUser(), await h.makeUser(), await h.makeUser()];
  const sx = await connect(x.token), sb = await connect(bystander.token);
  const ax = collect(sx, "outbid_alert"), ab = collect(sb, "outbid_alert");
  sx.emit("join_user_room"); sb.emit("join_user_room"); await h.sleep(200);
  await bid(x, a.id, 1010);
  await bid(y, a.id, 1020);
  await h.sleep(300);
  assert.equal(ax.length, 1);
  assert.equal(ax[0].newHighBid, 1020);
  assert.equal(ab.length, 0);
});

test("an automatic bid also produces live events and an alert for the person it outbids", async () => {
  const a = await h.makeAuction(seller.id); const [x, y] = [await h.makeUser(), await h.makeUser()];
  const viewer = await connect(), sx = await connect(x.token);
  const bids = collect(viewer, "new_bid"), alerts = collect(sx, "outbid_alert");
  viewer.emit("join_auction", a.id); sx.emit("join_user_room"); await h.sleep(200);
  await auto(y, a.id, 5000);               // y opens at 1010
  await bid(x, a.id, 1020);                // y's auto-bid answers at 1030
  await h.sleep(400);
  assert.deepEqual(bids.map(b => b.amount), [1010, 1020, 1030]);
  assert.equal(bids[2].isAutoBid, true);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].newHighBid, 1030);
});

test("a rejected bid sends nothing to viewers", async () => {
  const a = await h.makeAuction(seller.id); const b = await h.makeUser();
  const v = await connect(); const got = collect(v, "new_bid");
  v.emit("join_auction", a.id); await h.sleep(200);
  await bid(b, a.id, 5);                   // below the minimum
  await h.sleep(300);
  assert.equal(got.length, 0);
});

test("anonymous visitors cannot join anyone's private room", async () => {
  const a = await h.makeAuction(seller.id); const [x, y] = [await h.makeUser(), await h.makeUser()];
  const spy = await connect();
  const stolen = collect(spy, "outbid_alert");
  spy.emit("join_user_room");
  spy.emit("join_user_room", x.id);                                  // trying to name someone else's room
  await h.sleep(200);
  await bid(x, a.id, 1010); await bid(y, a.id, 1020);
  await h.sleep(300);
  assert.equal(stolen.length, 0);
});

test("a logged-in user cannot ask for another user's room either", async () => {
  const a = await h.makeAuction(seller.id); const [x, y, spyUser] = [await h.makeUser(), await h.makeUser(), await h.makeUser()];
  const spy = await connect(spyUser.token); const stolen = collect(spy, "outbid_alert");
  spy.emit("join_user_room", x.id); spy.emit("join_user_room", { id: x.id }); spy.emit("join_room", `user_${x.id}`);
  await h.sleep(200);
  await bid(x, a.id, 1010); await bid(y, a.id, 1020);
  await h.sleep(300);
  assert.equal(stolen.length, 0);
});

test("a forged or expired token is treated as anonymous", async () => {
  const a = await h.makeAuction(seller.id); const [x, y] = [await h.makeUser(), await h.makeUser()];
  const forged  = jwt.sign({ id: x.id, role: "bidder" }, "wrong-secret", { expiresIn: "1h" });
  const expired = jwt.sign({ id: x.id, role: "bidder" }, process.env.JWT_SECRET, { expiresIn: -10 });
  const s1 = await connect(forged), s2 = await connect(expired);
  const g1 = collect(s1, "outbid_alert"), g2 = collect(s2, "outbid_alert");
  s1.emit("join_user_room"); s2.emit("join_user_room"); await h.sleep(200);
  await bid(x, a.id, 1010); await bid(y, a.id, 1020); await h.sleep(300);
  assert.equal(g1.length + g2.length, 0);
});

test("a token that expires while connected can no longer join a private room", async () => {
  const a = await h.makeAuction(seller.id); const [x, y] = [await h.makeUser(), await h.makeUser()];
  const shortLived = jwt.sign({ id: x.id, role: "bidder" }, process.env.JWT_SECRET, { expiresIn: 2 });
  const s = await connect(shortLived); const got = collect(s, "outbid_alert");
  await h.sleep(2600);
  s.emit("join_user_room"); await h.sleep(200);
  await bid(x, a.id, 1010); await bid(y, a.id, 1020); await h.sleep(300);
  assert.equal(got.length, 0);
});

test("a reconnecting client with a new token gets its private room again", async () => {
  const a = await h.makeAuction(seller.id); const [x, y] = [await h.makeUser(), await h.makeUser()];
  const first = await connect(x.token); first.close();
  const second = await connect(x.token); const got = collect(second, "outbid_alert");
  second.emit("join_user_room"); await h.sleep(200);
  await bid(x, a.id, 1010); await bid(y, a.id, 1020); await h.sleep(300);
  assert.equal(got.length, 1);
});

test("invalid auction ids are ignored (no crash, no reply)", async () => {
  const v = await connect(); const states = collect(v, "auction_state");
  for (const bad of ["abc", -1, 0, 1.5, "1; DROP TABLE auctions", 99999999999, null, undefined, {}, [1]]) v.emit("join_auction", bad);
  await h.sleep(400);
  assert.equal(states.length, 0);
  assert.ok(srv.alive());
});

test("flooding the server with join events is cut off (30 per 10 seconds)", async () => {
  const a = await h.makeAuction(seller.id);
  const v = await connect(); const states = collect(v, "auction_state");
  for (let i = 0; i < 300; i++) v.emit("join_auction", a.id);
  await h.sleep(1500);
  assert.ok(states.length <= 30, `processed ${states.length} of 300`);
  assert.ok(states.length >= 1);
});

test("one connection can watch at most 20 auctions", async () => {
  const ids = []; for (let i = 0; i < 25; i++) ids.push((await h.makeAuction(seller.id)).id);
  const v = await connect(); const states = collect(v, "auction_state");
  for (const id of ids) v.emit("join_auction", id);
  await h.sleep(1200);
  assert.equal(states.length, 20);
});

test("when an auction closes, viewers hear about it and the winner gets a private message", { timeout: 130000 }, async () => {
  const a = await h.makeAuction(seller.id); const w = await h.makeUser();
  await bid(w, a.id, 1010);
  await h.pool.query("UPDATE auctions SET end_time = NOW() - INTERVAL '1 minute' WHERE id = $1", [a.id]);
  const viewer = await connect(), winner = await connect(w.token);
  const closedEv = collect(viewer, "auction_closed"), wonEv = collect(winner, "auction_won");
  viewer.emit("join_auction", a.id); winner.emit("join_user_room");
  // the scheduler runs once a minute
  for (let i = 0; i < 125 && !(closedEv.length && wonEv.length); i++) await h.sleep(1000);
  assert.equal(closedEv.length, 1);
  assert.equal(closedEv[0].winnerId, w.id);
  assert.equal(wonEv.length, 1);
  assert.equal(Number(wonEv[0].amount), 1010);
});
