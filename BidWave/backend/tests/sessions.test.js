const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const h = require("./helpers");

let srv, api;
before(async () => { srv = await h.startServer({ port: 5150 }); api = h.client(srv.base); });
after(async () => { await srv.stop(); await h.pool.end(); });

const login = (u, agent = "TestBrowser") => api.post("/api/auth/login",
  { body: { email: u.email, password: h.PASSWORD }, headers: { "User-Agent": agent } });
const refresh = (token) => api.post("/api/auth/refresh", { body: { refreshToken: token } });
const count = async (id) => (await h.pool.query("SELECT count(*)::int n FROM refresh_sessions WHERE user_id = $1", [id])).rows[0].n;

test("signing in on a second device does NOT sign out the first", async () => {
  const u = await h.makeUser();
  const laptop = await login(u, "Laptop"); await h.sleep(1100);
  const phone  = await login(u, "Phone");
  assert.equal(await count(u.id), 2);
  assert.equal((await refresh(laptop.body.refreshToken)).status, 200);
  assert.equal((await refresh(phone.body.refreshToken)).status, 200);
});

test("each device keeps rotating its own token independently", async () => {
  const u = await h.makeUser();
  let a = (await login(u)).body.refreshToken; await h.sleep(1100);
  let b = (await login(u)).body.refreshToken;
  for (let i = 0; i < 3; i++) {
    await h.sleep(1100);
    const ra = await refresh(a); const rb = await refresh(b);
    assert.equal(ra.status, 200); assert.equal(rb.status, 200);
    a = ra.body.refreshToken; b = rb.body.refreshToken;
  }
  assert.equal(await count(u.id), 2);
});

test("a stolen, reused token ends only that device's session, not the others", async () => {
  const u = await h.makeUser();
  const laptop = await login(u); await h.sleep(1100);
  const phone  = await login(u); await h.sleep(1100);
  const moved = await refresh(laptop.body.refreshToken);        // laptop moves on to a new token
  assert.equal(moved.status, 200);
  const thief = await refresh(laptop.body.refreshToken);        // the old one is replayed
  assert.equal(thief.status, 403);
  assert.match(thief.body.error, /reuse/i);
  assert.equal((await refresh(moved.body.refreshToken)).status, 403);   // laptop session is gone
  assert.equal((await refresh(phone.body.refreshToken)).status, 200);   // phone is untouched
});

test("logout signs out this device only", async () => {
  const u = await h.makeUser();
  const laptop = await login(u); await h.sleep(1100); const phone = await login(u);
  assert.equal((await api.post("/api/auth/logout", { token: laptop.body.accessToken, body: { refreshToken: laptop.body.refreshToken } })).status, 200);
  assert.equal((await refresh(laptop.body.refreshToken)).status, 403);
  assert.equal((await refresh(phone.body.refreshToken)).status, 200);
});

test("'sign out everywhere' ends every session", async () => {
  const u = await h.makeUser();
  const a = await login(u); await h.sleep(1100); const b = await login(u);
  assert.equal((await api.post("/api/auth/logout-all", { token: a.body.accessToken })).status, 200);
  assert.equal((await refresh(a.body.refreshToken)).status, 403);
  assert.equal((await refresh(b.body.refreshToken)).status, 403);
  assert.equal(await count(u.id), 0);
});

test("the device list shows my devices and I can sign one out; never someone else's", async () => {
  const u = await h.makeUser(), other = await h.makeUser();
  const a = await login(u, "Laptop"); await h.sleep(1100); const b = await login(u, "Phone");
  const o = await login(other, "Stranger");
  const list = await api.get("/api/auth/sessions", { token: a.body.accessToken });
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.map(s => s.user_agent).sort(), ["Laptop", "Phone"]);
  assert.ok(!JSON.stringify(list.body).includes("token"));
  const strangerSession = (await api.get("/api/auth/sessions", { token: o.body.accessToken })).body[0].id;
  assert.equal((await api.del(`/api/auth/sessions/${strangerSession}`, { token: a.body.accessToken })).status, 404);
  const phoneId = list.body.find(s => s.user_agent === "Phone").id;
  assert.equal((await api.del(`/api/auth/sessions/${phoneId}`, { token: a.body.accessToken })).status, 200);
  assert.equal((await refresh(b.body.refreshToken)).status, 403);
  assert.equal((await refresh(a.body.refreshToken)).status, 200);
  assert.equal((await api.del("/api/auth/sessions/abc", { token: a.body.accessToken })).status, 400);
});

test("at most 10 devices at once: the least recently used is signed out", async () => {
  const u = await h.makeUser(); const tokens = [];
  for (let i = 0; i < 12; i++) { tokens.push((await login(u)).body.refreshToken); await h.sleep(1050); }
  assert.equal(await count(u.id), 10);
  assert.equal((await refresh(tokens[0])).status, 403);
  assert.equal((await refresh(tokens[11])).status, 200);
});

test("an expired session row is cleaned up on the next login", async () => {
  const u = await h.makeUser(); await login(u);
  await h.pool.query("UPDATE refresh_sessions SET expires_at = NOW() - INTERVAL '1 day' WHERE user_id = $1", [u.id]);
  await h.sleep(1100); await login(u);
  assert.equal(await count(u.id), 1);
});

test("suspending a user ends all their sessions at once", async () => {
  const admin = await h.makeUser("admin"); const u = await h.makeUser();
  const a = await login(u); await h.sleep(1100); const b = await login(u);
  assert.equal((await api.put(`/api/admin/users/${u.id}/status`, { token: admin.token, body: { isActive: false } })).status, 200);
  assert.equal(await count(u.id), 0);
  assert.equal((await refresh(a.body.refreshToken)).status, 403);
  assert.equal((await refresh(b.body.refreshToken)).status, 403);
});

test("a database problem during refresh gives 500 and keeps the session (it does NOT say 'invalid token')", async () => {
  const u = await h.makeUser(); const s = await login(u);
  await h.pool.query(`CREATE OR REPLACE FUNCTION test_fail_refresh() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'simulated outage'; END; $$ LANGUAGE plpgsql`);
  await h.pool.query("CREATE TRIGGER test_fail_refresh BEFORE UPDATE ON refresh_sessions FOR EACH ROW EXECUTE FUNCTION test_fail_refresh()");
  let r;
  try { r = await refresh(s.body.refreshToken); }
  finally { await h.pool.query("DROP TRIGGER test_fail_refresh ON refresh_sessions"); await h.pool.query("DROP FUNCTION test_fail_refresh()"); }
  assert.equal(r.status, 500);
  await h.sleep(1100);
  assert.equal((await refresh(s.body.refreshToken)).status, 200);   // the very same token still works afterwards
});

test("garbage, empty and non-string refresh tokens are rejected cleanly", async () => {
  assert.equal((await refresh("not-a-token")).status, 403);
  assert.equal((await api.post("/api/auth/refresh", { body: {} })).status, 401);
  assert.equal((await api.post("/api/auth/refresh", { body: { refreshToken: { $ne: 1 } } })).status, 401);
  assert.equal((await api.post("/api/auth/refresh", { body: { refreshToken: 12345 } })).status, 401);
});

test("refresh tokens are unique even when created in the same second", async () => {
  const u = await h.makeUser();
  const logins = await Promise.all(Array.from({ length: 6 }, () => login(u)));
  assert.equal(new Set(logins.map(l => l.body.refreshToken)).size, 6);
  const refreshed = await Promise.all(logins.map(l => refresh(l.body.refreshToken)));
  assert.ok(refreshed.every(r => r.status === 200), refreshed.map(r => r.status).join());
  assert.equal(new Set(refreshed.map(r => r.body.refreshToken)).size, 6);
});
