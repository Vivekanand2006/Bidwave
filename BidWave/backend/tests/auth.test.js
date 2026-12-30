const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const speakeasy = require("speakeasy");
const jwt = require("jsonwebtoken");
const h = require("./helpers");

let srv, api;
before(async () => { srv = await h.startServer({ port: 5101 }); api = h.client(srv.base); });
after(async () => { await srv.stop(); await h.pool.end(); });

const signup = (o = {}) => api.post("/api/auth/signup", { body: { name: "Tess", email: `s_${h.uid()}@test.local`, password: h.PASSWORD, ...o } });

test("signup creates an account and returns both tokens", async () => {
  const r = await signup();
  assert.equal(r.status, 201);
  assert.ok(r.body.accessToken && r.body.refreshToken);
  assert.equal(r.body.user.role, "bidder");
  assert.equal(r.body.user.password, undefined);
});

test("signup rejects short passwords, bad emails and admin role", async () => {
  assert.equal((await signup({ password: "short1" })).status, 400);
  assert.equal((await signup({ email: "not-an-email" })).status, 400);
  assert.equal((await signup({ role: "admin" })).status, 400);
});

test("signup with a duplicate email returns 409, even when sent at the same moment", async () => {
  const email = `dup_${h.uid()}@test.local`;
  const results = await Promise.all(Array.from({ length: 8 }, () => signup({ email })));
  const codes = results.map(r => r.status).sort();
  assert.equal(codes.filter(c => c === 201).length, 1);
  assert.ok(codes.filter(c => c === 409).length === 7, `got ${codes}`);
});

test("login works, and wrong passwords are rejected without saying which part was wrong", async () => {
  const u = await h.makeUser();
  const ok = await api.post("/api/auth/login", { body: { email: u.email, password: h.PASSWORD } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.user.refresh_token, undefined);
  assert.equal(ok.body.user.totp_secret, undefined);
  const bad = await api.post("/api/auth/login", { body: { email: u.email, password: "wrong-password" } });
  const none = await api.post("/api/auth/login", { body: { email: "nobody@test.local", password: "wrong-password" } });
  assert.equal(bad.status, 401);
  assert.equal(none.status, 401);
  assert.equal(none.body.error.split(".")[0], bad.body.error.split(".")[0]);
});

test("5 wrong passwords lock the account, even the right password is then refused", async () => {
  const u = await h.makeUser();
  for (let i = 0; i < 5; i++) await api.post("/api/auth/login", { body: { email: u.email, password: "nope-nope-1" } });
  const r = await api.post("/api/auth/login", { body: { email: u.email, password: h.PASSWORD } });
  assert.equal(r.status, 423);
});

test("after the lock expires the counter starts again from zero", async () => {
  const u = await h.makeUser();
  await h.pool.query("UPDATE users SET failed_attempts = 5, locked_until = NOW() - INTERVAL '1 minute' WHERE id = $1", [u.id]);
  const wrong = await api.post("/api/auth/login", { body: { email: u.email, password: "nope-nope-1" } });
  assert.equal(wrong.status, 401);                       // not instantly locked again
  assert.match(wrong.body.error, /4 attempt/);
  const ok = await api.post("/api/auth/login", { body: { email: u.email, password: h.PASSWORD } });
  assert.equal(ok.status, 200);
});

test("refresh tokens are stored hashed, never in plain text", async () => {
  const u = await h.makeUser();
  const r = await api.post("/api/auth/login", { body: { email: u.email, password: h.PASSWORD } });
  const stored = (await h.pool.query("SELECT token_hash FROM refresh_sessions WHERE user_id = $1", [u.id])).rows[0].token_hash;
  assert.notEqual(stored, r.body.refreshToken);
  assert.equal(stored, crypto.createHash("sha256").update(r.body.refreshToken).digest("hex"));
});

test("refresh rotates the token, and reusing an old one ends the session", async () => {
  const u = await h.makeUser();
  const login = await api.post("/api/auth/login", { body: { email: u.email, password: h.PASSWORD } });
  await h.sleep(1100); // JWTs are second-precise: make the next token different
  const first = await api.post("/api/auth/refresh", { body: { refreshToken: login.body.refreshToken } });
  assert.equal(first.status, 200);
  assert.notEqual(first.body.refreshToken, login.body.refreshToken);
  const replay = await api.post("/api/auth/refresh", { body: { refreshToken: login.body.refreshToken } });
  assert.equal(replay.status, 403);
  const afterTheft = await api.post("/api/auth/refresh", { body: { refreshToken: first.body.refreshToken } });
  assert.equal(afterTheft.status, 403);                  // the real session was ended too
});

test("an access token cannot be used as a refresh token (separate secrets)", async () => {
  const u = await h.makeUser();
  const login = await api.post("/api/auth/login", { body: { email: u.email, password: h.PASSWORD } });
  const r = await api.post("/api/auth/refresh", { body: { refreshToken: login.body.accessToken } });
  assert.equal(r.status, 403);
});

test("a suspended user cannot refresh and their access token stops working", async () => {
  const u = await h.makeUser();
  const login = await api.post("/api/auth/login", { body: { email: u.email, password: h.PASSWORD } });
  await h.pool.query("UPDATE users SET is_active = false WHERE id = $1", [u.id]);
  assert.equal((await api.post("/api/auth/refresh", { body: { refreshToken: login.body.refreshToken } })).status, 403);
  assert.equal((await api.get("/api/users/me", { token: login.body.accessToken })).status, 401);
});

test("logout ends the session, so its refresh token stops working", async () => {
  const u = await h.makeUser();
  const login = await api.post("/api/auth/login", { body: { email: u.email, password: h.PASSWORD } });
  assert.equal((await api.post("/api/auth/logout", { token: login.body.accessToken, body: { refreshToken: login.body.refreshToken } })).status, 200);
  assert.equal((await api.post("/api/auth/refresh", { body: { refreshToken: login.body.refreshToken } })).status, 403);
});

// ── Two-factor login (authenticator app) ─────────────────
async function userWith2FA() {
  const u = await h.makeUser();
  const setup = await api.post("/api/auth/2fa/setup", { token: u.token });
  assert.equal(setup.status, 200);
  const code = speakeasy.totp({ secret: setup.body.secret, encoding: "base32" });
  assert.equal((await api.post("/api/auth/2fa/verify", { token: u.token, body: { token: code } })).status, 200);
  return { ...u, secret: setup.body.secret };
}
const totp = (secret) => speakeasy.totp({ secret, encoding: "base32" });

test("with 2FA on, the password alone gives no tokens", async () => {
  const u = await userWith2FA();
  const r = await api.post("/api/auth/login", { body: { email: u.email, password: h.PASSWORD } });
  assert.equal(r.status, 200);
  assert.equal(r.body.requiresOTP, true);
  assert.ok(r.body.tempToken);
  assert.equal(r.body.accessToken, undefined);
  assert.equal(r.body.userId, undefined);
});

test("2FA: a correct authenticator code completes the login", async () => {
  const u = await userWith2FA();
  const step1 = await api.post("/api/auth/login", { body: { email: u.email, password: h.PASSWORD } });
  const r = await api.post("/api/auth/verify-otp", { body: { tempToken: step1.body.tempToken, otp: totp(u.secret) } });
  assert.equal(r.status, 200);
  assert.ok(r.body.accessToken);
  assert.equal(r.body.user.totp_secret, undefined);
});

test("2FA: the old userId-only request no longer works", async () => {
  const u = await userWith2FA();
  const r = await api.post("/api/auth/verify-otp", { body: { userId: u.id, otp: totp(u.secret) } });
  assert.equal(r.status, 400);
});

test("2FA: wrong codes lock the account after 5 tries (no unlimited guessing)", async () => {
  const u = await userWith2FA();
  const step1 = await api.post("/api/auth/login", { body: { email: u.email, password: h.PASSWORD } });
  let last;
  for (let i = 0; i < 5; i++) last = await api.post("/api/auth/verify-otp", { body: { tempToken: step1.body.tempToken, otp: "000000" } });
  assert.equal(last.status, 401);
  const after = await api.post("/api/auth/verify-otp", { body: { tempToken: step1.body.tempToken, otp: totp(u.secret) } });
  assert.equal(after.status, 423);                       // even the right code is refused while locked
});

test("2FA: tokens of the wrong kind or expired ones are rejected", async () => {
  const u = await userWith2FA();
  const code = totp(u.secret);
  const accessAsTemp = await api.post("/api/auth/verify-otp", { body: { tempToken: u.token, otp: code } });
  assert.equal(accessAsTemp.status, 401);
  const expired = jwt.sign({ id: u.id, purpose: "2fa" }, process.env.JWT_SECRET + ":2fa", { expiresIn: -10 });
  assert.equal((await api.post("/api/auth/verify-otp", { body: { tempToken: expired, otp: code } })).status, 401);
  const wrongPurpose = jwt.sign({ id: u.id, purpose: "other" }, process.env.JWT_SECRET + ":2fa", { expiresIn: "5m" });
  assert.equal((await api.post("/api/auth/verify-otp", { body: { tempToken: wrongPurpose, otp: code } })).status, 401);
});

test("the README demo accounts really work", async () => {
  for (const [email, password] of [["admin@bidwave.com", "admin123"], ["seller@demo.com", "demo123"], ["bidder@demo.com", "demo123"]]) {
    await h.pool.query("UPDATE users SET failed_attempts = 0, locked_until = NULL, two_fa_enabled = false WHERE email = $1", [email]);
    const r = await api.post("/api/auth/login", { body: { email, password } });
    assert.equal(r.status, 200, `${email} could not log in`);
  }
});

// ── Managing 2FA ─────────────────────────────────────────
test("2FA setup cannot be run again while it is on (it would lock the user out)", async () => {
  const u = await userWith2FA();
  const again = await api.post("/api/auth/2fa/setup", { token: u.token });
  assert.equal(again.status, 400);
  const step1 = await api.post("/api/auth/login", { body: { email: u.email, password: h.PASSWORD } });
  const r = await api.post("/api/auth/verify-otp", { body: { tempToken: step1.body.tempToken, otp: totp(u.secret) } });
  assert.equal(r.status, 200);                           // the original authenticator still works
});

test("2FA setup does not turn 2FA on by itself", async () => {
  const u = await h.makeUser();
  await api.post("/api/auth/2fa/setup", { token: u.token });
  const r = await api.post("/api/auth/login", { body: { email: u.email, password: h.PASSWORD } });
  assert.ok(r.body.accessToken, "login should still work until the first code is confirmed");
});

test("enabling 2FA with a wrong code fails, and guessing is limited to 5 tries", async () => {
  const u = await h.makeUser();
  await api.post("/api/auth/2fa/setup", { token: u.token });
  let last;
  for (let i = 0; i < 5; i++) last = await api.post("/api/auth/2fa/verify", { token: u.token, body: { token: "111111" } });
  assert.equal(last.status, 401);
  const locked = await api.post("/api/auth/2fa/verify", { token: u.token, body: { token: "222222" } });
  assert.equal(locked.status, 423);
});

test("2FA can be disabled only with the password and a valid code", async () => {
  const u = await userWith2FA();
  assert.equal((await api.post("/api/auth/2fa/disable", { token: u.token, body: { password: "wrong-pass-1", token: totp(u.secret) } })).status, 401);
  assert.equal((await api.post("/api/auth/2fa/disable", { token: u.token, body: { password: h.PASSWORD, token: "000000" } })).status, 401);
  assert.equal((await api.post("/api/auth/2fa/disable", { token: u.token, body: { password: h.PASSWORD } })).status, 400);
  const ok = await api.post("/api/auth/2fa/disable", { token: u.token, body: { password: h.PASSWORD, token: totp(u.secret) } });
  assert.equal(ok.status, 200);
  const login = await api.post("/api/auth/login", { body: { email: u.email, password: h.PASSWORD } });
  assert.ok(login.body.accessToken);                     // plain login again
  const row = (await h.pool.query("SELECT totp_secret, two_fa_enabled FROM users WHERE id = $1", [u.id])).rows[0];
  assert.equal(row.totp_secret, null); assert.equal(row.two_fa_enabled, false);
});

test("a stolen access token cannot disable 2FA without the password", async () => {
  const u = await userWith2FA();
  const r = await api.post("/api/auth/2fa/disable", { token: u.token, body: { token: totp(u.secret) } });
  assert.equal(r.status, 400);
  assert.equal((await h.pool.query("SELECT two_fa_enabled FROM users WHERE id = $1", [u.id])).rows[0].two_fa_enabled, true);
});

test("a deactivated account is reported with a clear code so the app can sign out", async () => {
  const u = await h.makeUser();
  await h.pool.query("UPDATE users SET is_active = false WHERE id = $1", [u.id]);
  const r = await api.get("/api/users/me", { token: u.token });
  assert.equal(r.status, 401);
  assert.equal(r.body.code, "ACCOUNT_DISABLED");
});
