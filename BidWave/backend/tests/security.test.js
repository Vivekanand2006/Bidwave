const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("child_process");
const h = require("./helpers");

let srv, api;
before(async () => { srv = await h.startServer({ port: 5109 }); api = h.client(srv.base); });
after(async () => { await srv.stop(); await h.pool.end(); });

test("security headers are set on API responses", async () => {
  const r = await api.get("/");
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.ok(r.headers.get("strict-transport-security"));
  assert.ok(r.headers.get("content-security-policy"));
  assert.equal(r.headers.get("x-powered-by"), null);
});

test("CORS only allows the configured frontend origin", async () => {
  const good = await fetch(srv.base + "/", { headers: { Origin: "http://localhost:5173" } });
  const evil = await fetch(srv.base + "/", { headers: { Origin: "https://evil.example" } });
  assert.equal(good.headers.get("access-control-allow-origin"), "http://localhost:5173");
  assert.notEqual(evil.headers.get("access-control-allow-origin"), "https://evil.example");
});

test("login input that looks like an injection is just a failed login", async () => {
  for (const email of ["admin@bidwave.com' OR '1'='1", "' OR 1=1 --"]) {
    const r = await api.post("/api/auth/login", { body: { email, password: "x" } });
    assert.ok([400, 401].includes(r.status), `${email} -> ${r.status}`);
  }
  const r = await api.post("/api/auth/login", { body: { email: { $ne: "" }, password: { $ne: "" } } });
  assert.ok([400, 401].includes(r.status));
});

test("script tags in user input are neutralised before they are stored", async () => {
  const email = `xss_${h.uid()}@test.local`;
  const r = await api.post("/api/auth/signup", { body: { name: "<script>alert(1)</script>Eve", email, password: h.PASSWORD } });
  assert.equal(r.status, 201);
  assert.ok(!r.body.user.name.includes("<script>"), r.body.user.name);
});

test("malformed JSON gets a 400, not a crash", async () => {
  const res = await fetch(srv.base + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{not json" });
  assert.equal(res.status, 400);
  assert.ok(srv.alive());
});

test("oversized request bodies are refused", async () => {
  const res = await fetch(srv.base + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "a@b.co", password: "x".repeat(300_000) }) });
  assert.equal(res.status, 413);
});

test("login attempts are rate limited per IP when limits are on", async () => {
  const strict = await h.startServer({ port: 5119, env: { LOAD_TEST: "false" } });
  try {
    const c = h.client(strict.base); const codes = [];
    for (let i = 0; i < 52; i++) codes.push((await c.post("/api/auth/login", { body: { email: "nobody@test.local", password: "wrong-pass-1" } })).status);
    assert.equal(codes.filter(x => x === 429).length, 2);
  } finally { await strict.stop(); }
});

test("in production, error details are never sent to the client", () => {
  const out = execFileSync("node", ["-e", `
    process.env.NODE_ENV = "production";
    const safeError = require("./utils/safeError");
    console.log(safeError(new Error('relation "users" does not exist at /srv/app/routes/auth.js:42')));`],
    { cwd: h.ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  assert.ok(!/relation|users|srv/.test(out), out);
});

test("secrets never appear in API responses", async () => {
  const u = await h.makeUser();
  const login = await api.post("/api/auth/login", { body: { email: u.email, password: h.PASSWORD } });
  const me = await api.get("/api/users/me", { token: login.body.accessToken });
  for (const body of [JSON.stringify(login.body.user), JSON.stringify(me.body)]) {
    assert.ok(!/password|refresh_token|totp_secret|\$2[aby]\$/.test(body), body);
  }
});
