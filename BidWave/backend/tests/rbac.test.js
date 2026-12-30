const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const h = require("./helpers");

let srv, api;
before(async () => { srv = await h.startServer({ port: 5102 }); api = h.client(srv.base); });
after(async () => { await srv.stop(); await h.pool.end(); });

test("protected routes reject requests with no token (401)", async () => {
  for (const [m, u] of [["get", "/api/users/me"], ["get", "/api/bids/my"], ["get", "/api/admin/dashboard"], ["post", "/api/bids"], ["post", "/api/payments/checkout"]]) {
    assert.equal((await api[m](u)).status, 401, `${m} ${u}`);
  }
});

test("a tampered or wrongly signed token is rejected (403)", async () => {
  const u = await h.makeUser();
  const forged = jwt.sign({ id: u.id, role: "admin" }, "attacker-guessed-secret", { expiresIn: "1h" });
  assert.equal((await api.get("/api/admin/dashboard", { token: forged })).status, 403);
  const [head, payload, sig] = u.token.split(".");
  const evil = Buffer.from(JSON.stringify({ id: u.id, role: "admin" })).toString("base64url");
  assert.equal((await api.get("/api/admin/dashboard", { token: `${head}.${evil}.${sig}` })).status, 403);
});

test("an expired access token returns TOKEN_EXPIRED", async () => {
  const u = await h.makeUser();
  const old = jwt.sign({ id: u.id, role: u.role }, process.env.JWT_SECRET, { expiresIn: -5 });
  const r = await api.get("/api/users/me", { token: old });
  assert.equal(r.status, 401);
  assert.equal(r.body.code, "TOKEN_EXPIRED");
});

test("a bidder cannot use admin or seller routes (403)", async () => {
  const b = await h.makeUser("bidder");
  for (const [m, u] of [["get", "/api/admin/dashboard"], ["get", "/api/admin/users"], ["get", "/api/users/all"], ["get", "/api/admin/audit-logs"], ["post", "/api/auctions"], ["get", "/api/auctions/seller/my"]]) {
    assert.equal((await api[m](u, { token: b.token })).status, 403, `${m} ${u}`);
  }
});

test("a seller cannot place bids (403)", async () => {
  const s = await h.makeUser("seller");
  const a = await h.makeAuction((await h.makeUser("seller")).id);
  assert.equal((await api.post("/api/bids", { token: s.token, body: { auctionId: a.id, amount: 5000 } })).status, 403);
});

test("only an admin can refund; the check uses the role in the database", async () => {
  const b = await h.makeUser("bidder");
  assert.equal((await api.post("/api/payments/refund", { token: b.token, body: { paymentId: 1 } })).status, 403);
});

test("a demoted admin loses admin access immediately, not when the token expires", async () => {
  const admin = await h.makeUser("admin");
  assert.equal((await api.get("/api/admin/dashboard", { token: admin.token })).status, 200);
  await h.pool.query("UPDATE users SET role = 'bidder' WHERE id = $1", [admin.id]);
  assert.equal((await api.get("/api/admin/dashboard", { token: admin.token })).status, 403);
});

test("a promoted user gets the new role immediately as well", async () => {
  const u = await h.makeUser("bidder");
  await h.pool.query("UPDATE users SET role = 'admin' WHERE id = $1", [u.id]);
  assert.equal((await api.get("/api/admin/dashboard", { token: u.token })).status, 200);
});

test("a deactivated account is blocked on the very next request", async () => {
  const u = await h.makeUser("bidder");
  assert.equal((await api.get("/api/users/me", { token: u.token })).status, 200);
  await h.pool.query("UPDATE users SET is_active = false WHERE id = $1", [u.id]);
  assert.equal((await api.get("/api/users/me", { token: u.token })).status, 401);
});

test("an admin cannot suspend or demote their own account", async () => {
  const admin = await h.makeUser("admin");
  assert.equal((await api.put(`/api/admin/users/${admin.id}/status`, { token: admin.token, body: { isActive: false } })).status, 400);
  assert.equal((await api.put(`/api/admin/users/${admin.id}/role`, { token: admin.token, body: { role: "bidder" } })).status, 400);
});

test("suspending a user also ends their session", async () => {
  const admin = await h.makeUser("admin");
  const u = await h.makeUser("bidder");
  const login = await api.post("/api/auth/login", { body: { email: u.email, password: h.PASSWORD } });
  const r = await api.put(`/api/admin/users/${u.id}/status`, { token: admin.token, body: { isActive: false } });
  assert.equal(r.status, 200);
  const sessions = await h.pool.query("SELECT 1 FROM refresh_sessions WHERE user_id = $1", [u.id]);
  assert.equal(sessions.rows.length, 0);
  assert.equal((await api.get("/api/users/me", { token: login.body.accessToken })).status, 401);
});

test("admin status input must be a real boolean and a real user id", async () => {
  const admin = await h.makeUser("admin");
  assert.equal((await api.put("/api/admin/users/abc/status", { token: admin.token, body: { isActive: false } })).status, 400);
  assert.equal((await api.put("/api/admin/users/1/status", { token: admin.token, body: { isActive: "maybe" } })).status, 400);
});
