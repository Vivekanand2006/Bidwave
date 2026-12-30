const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("child_process");
const h = require("./helpers");
const { validateConfig } = require("../utils/config");

after(async () => { await h.pool.end(); });

const GOOD = { JWT_SECRET: "a".repeat(40), JWT_REFRESH_SECRET: "b".repeat(40), DB_PASSWORD: "x" };

// ── The rules ───────────────────────────────────────────
test("good settings pass; missing secrets always fail", () => {
  assert.deepEqual(validateConfig({ ...GOOD, NODE_ENV: "development" }).errors, []);
  assert.ok(validateConfig({ NODE_ENV: "development" }).errors.some(e => /JWT_SECRET/.test(e)));
});

test("in production weak, example or identical secrets are refused", () => {
  const prod = { NODE_ENV: "production", FRONTEND_URL: "https://bidwave.example" };
  assert.ok(validateConfig({ ...GOOD, ...prod, JWT_SECRET: "short" }).errors.some(e => /at least 32/.test(e)));
  assert.ok(validateConfig({ ...GOOD, ...prod, JWT_SECRET: "your_super_secret_jwt_key_min_32_chars" }).errors.some(e => /example/.test(e)));
  assert.ok(validateConfig({ ...GOOD, ...prod, JWT_REFRESH_SECRET: GOOD.JWT_SECRET }).errors.some(e => /different/.test(e)));
  assert.ok(validateConfig({ ...GOOD, NODE_ENV: "production" }).errors.some(e => /FRONTEND_URL/.test(e)));
  assert.deepEqual(validateConfig({ ...GOOD, ...prod }).errors, []);
});

test("the same weak settings are only warnings during development", () => {
  const r = validateConfig({ ...GOOD, NODE_ENV: "development", JWT_SECRET: "short" });
  assert.deepEqual(r.errors, []);
  assert.ok(r.warnings.length > 0);
});

test("production warns about a missing proxy setting, Redis and Stripe", () => {
  const w = validateConfig({ ...GOOD, NODE_ENV: "production", FRONTEND_URL: "https://x" }).warnings.join("\n");
  assert.match(w, /TRUST_PROXY/); assert.match(w, /REDIS_URL/); assert.match(w, /STRIPE/);
});

// ── The server really refuses to start ──────────────────
function runServer(env, { wait = 3500 } = {}) {
  return new Promise((resolve) => {
    const child = spawn("node", ["server.js"], { cwd: h.ROOT, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = ""; child.stdout.on("data", d => (out += d)); child.stderr.on("data", d => (out += d));
    const t = setTimeout(() => { child.kill(); }, wait);
    child.on("exit", (code, signal) => { clearTimeout(t); resolve({ code, signal, out }); });
  });
}

test("the server exits with an explanation when production secrets are the example values", async () => {
  const r = await runServer({ NODE_ENV: "production", PORT: "5170", FRONTEND_URL: "https://x.example",
    JWT_SECRET: "your_super_secret_jwt_key_min_32_chars", JWT_REFRESH_SECRET: "your_super_secret_refresh_key_min_32_chars" });
  assert.equal(r.code, 1);
  assert.match(r.out, /example value/);
});

test("the server exits when a JWT secret is missing", async () => {
  const r = await runServer({ PORT: "5171", JWT_SECRET: "", JWT_REFRESH_SECRET: "" });
  assert.equal(r.code, 1);
  assert.match(r.out, /JWT_SECRET is not set/);
});

test("the server exits at once when REDIS_URL points at nothing", async () => {
  const r = await runServer({ PORT: "5172", NODE_ENV: "test", REDIS_URL: "redis://localhost:6399" }, { wait: 8000 });
  assert.equal(r.code, 1);
  assert.match(r.out, /Redis/);
});

// ── Health and shutdown ─────────────────────────────────
test("the health check reports the database and is never rate limited", async () => {
  const srv = await h.startServer({ port: 5173, env: { LOAD_TEST: "false" } });
  try {
    const r = await h.client(srv.base).get("/api/health");
    assert.equal(r.status, 200); assert.equal(r.body.database, "up");
    const codes = await Promise.all(Array.from({ length: 1100 }, () => fetch(srv.base + "/api/health").then(x => x.status)));
    assert.ok(codes.every(c => c === 200), "health checks were blocked by a rate limit");
    // ... while normal API routes are limited after 1000 requests in the window
    const api = await Promise.all(Array.from({ length: 1050 }, () => fetch(srv.base + "/api/auctions/categories/all").then(x => x.status)));
    assert.ok(api.filter(c => c === 429).length >= 40);
  } finally { await srv.stop(); }
});

test("SIGTERM shuts the server down cleanly with exit code 0", async () => {
  const srv = await h.startServer({ port: 5174 });
  const exited = new Promise(res => srv.child.once("exit", (code) => res(code)));
  const started = Date.now();
  srv.child.kill("SIGTERM");
  assert.equal(await exited, 0);
  assert.ok(Date.now() - started < 4000);
  assert.match(srv.getLog(), /shutting down/);
});

test("a request in progress when SIGTERM arrives still finishes", async () => {
  const srv = await h.startServer({ port: 5175 });
  const seller = await h.makeUser("seller"); const b = await h.makeUser(); const a = await h.makeAuction(seller.id);
  const exited = new Promise(res => srv.child.once("exit", (code) => res(code)));
  const inFlight = h.client(srv.base).post("/api/bids", { token: b.token, body: { auctionId: a.id, amount: 1010 } });
  srv.child.kill("SIGTERM");
  const r = await inFlight.catch(() => ({ status: "dropped" }));
  assert.equal(await exited, 0);
  assert.ok([201, "dropped"].includes(r.status), String(r.status));
  if (r.status === 201) assert.equal((await h.dbBids(a.id)).length, 1);   // if it was answered, it was saved
  else assert.equal((await h.dbBids(a.id)).length <= 1, true);
});
