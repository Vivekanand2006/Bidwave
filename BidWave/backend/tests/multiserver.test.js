// Two real server processes sharing one real Redis, to prove live updates and rate limits work across servers.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("child_process");
const { io } = require("socket.io-client");
const h = require("./helpers");

let redisProc, A, B, apiA, apiB, seller;
const sockets = [];
const REDIS = "redis://localhost:6391";

const hasRedis = (() => { try { execFileSync("redis-server", ["--version"], { stdio: "ignore" }); return true; } catch { return false; } })();
const t = hasRedis ? test : test.skip;

before(async () => {
  if (!hasRedis) return;
  redisProc = spawn("redis-server", ["--port", "6391", "--save", "", "--appendonly", "no"], { stdio: "ignore" });
  await h.sleep(800);
  const env = { REDIS_URL: REDIS, LOAD_TEST: "false" };
  A = await h.startServer({ port: 5181, env }); B = await h.startServer({ port: 5182, env });
  apiA = h.client(A.base); apiB = h.client(B.base);
  seller = await h.makeUser("seller");
});
after(async () => {
  sockets.forEach(s => s.close());
  if (A) await A.stop(); if (B) await B.stop();
  if (redisProc) redisProc.kill();
  await h.pool.end();
});

const connect = (base, token) => new Promise((res, rej) => {
  const s = io(base, { transports: ["websocket"], reconnection: false, auth: { token: token || "" } });
  sockets.push(s); s.on("connect", () => res(s)); s.on("connect_error", rej);
});
const collect = (s, name) => { const got = []; s.on(name, d => got.push(d)); return got; };

t("both servers start and report that Redis is connected", () => {
  assert.match(A.getLog(), /Redis connected/); assert.match(B.getLog(), /Redis connected/);
});

t("a bid placed on server B reaches a viewer connected to server A", async () => {
  const a = await h.makeAuction(seller.id); const bidder = await h.makeUser();
  const viewer = await connect(A.base); const got = collect(viewer, "new_bid");
  viewer.emit("join_auction", a.id); await h.sleep(300);
  const r = await apiB.post("/api/bids", { token: bidder.token, body: { auctionId: a.id, amount: 1010 } });
  assert.equal(r.status, 201); await h.sleep(500);
  assert.equal(got.length, 1); assert.equal(got[0].amount, 1010);
});

t("a private outbid alert reaches the user on the OTHER server", async () => {
  const a = await h.makeAuction(seller.id); const [x, y] = [await h.makeUser(), await h.makeUser()];
  const sx = await connect(A.base, x.token); const alerts = collect(sx, "outbid_alert");
  sx.emit("join_user_room"); await h.sleep(300);
  await apiA.post("/api/bids", { token: x.token, body: { auctionId: a.id, amount: 1010 } });
  await apiB.post("/api/bids", { token: y.token, body: { auctionId: a.id, amount: 1020 } });
  await h.sleep(500);
  assert.equal(alerts.length, 1); assert.equal(alerts[0].newHighBid, 1020);
});

t("the viewer count adds up viewers from both servers", async () => {
  const a = await h.makeAuction(seller.id);
  const v1 = await connect(A.base), v2 = await connect(B.base);
  const counts = collect(v1, "viewers_update");
  v1.emit("join_auction", a.id); await h.sleep(300);
  v2.emit("join_auction", a.id); await h.sleep(500);
  assert.equal(counts[counts.length - 1].viewers, 2);
});

t("an auction closed by one server is announced to viewers on the other", { timeout: 130000 }, async () => {
  const a = await h.makeAuction(seller.id); const w = await h.makeUser();
  await apiA.post("/api/bids", { token: w.token, body: { auctionId: a.id, amount: 1010 } });
  await h.pool.query("UPDATE auctions SET end_time = NOW() - INTERVAL '1 minute' WHERE id = $1", [a.id]);
  const viewerA = await connect(A.base), viewerB = await connect(B.base);
  const gotA = collect(viewerA, "auction_closed"), gotB = collect(viewerB, "auction_closed");
  viewerA.emit("join_auction", a.id); viewerB.emit("join_auction", a.id);
  for (let i = 0; i < 125 && !(gotA.length && gotB.length); i++) await h.sleep(1000);
  assert.equal(gotA.length, 1); assert.equal(gotB.length, 1);      // exactly once each: the auction was closed once
  assert.equal((await h.pool.query("SELECT count(*)::int n FROM payments WHERE auction_id = $1", [a.id])).rows[0].n, 1);
});

t("the login limit is shared: 30 attempts on each server together exceed the limit of 50", async () => {
  const attempt = (api) => api.post("/api/auth/login", { body: { email: "nobody@test.local", password: "wrong-pass-1" } });
  const codes = [];
  for (let i = 0; i < 30; i++) { codes.push((await attempt(apiA)).status); codes.push((await attempt(apiB)).status); }
  assert.equal(codes.filter(c => c === 429).length, 10, "60 attempts, limit 50 → exactly 10 refused");
});

t("if Redis goes down the API keeps answering (rate limits fail open, nothing hangs)", async () => {
  redisProc.kill(); await h.sleep(800);
  const started = Date.now();
  const r = await apiA.get("/api/auctions/categories/all");
  assert.equal(r.status, 200);
  assert.ok(Date.now() - started < 3000, "request hung while Redis was down");
  assert.equal((await apiB.get("/api/health")).status, 200);
});
