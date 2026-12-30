// Shared test helpers. Tests ALWAYS use a separate database (name must end in _test)
// so they can never touch your real data.
require("dotenv").config();
process.env.DB_NAME = process.env.TEST_DB_NAME || "bidwave_test";
if (!/_test$/.test(process.env.DB_NAME)) throw new Error("Refusing to run tests on a database not ending in _test");
process.env.JWT_SECRET         = "test-jwt-secret-for-automated-tests-only-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-for-automated-tests-only-0123456789";
process.env.STRIPE_SECRET_KEY     = "sk_test_fake";
process.env.STRIPE_WEBHOOK_SECRET = "whsec_testsecret";
process.env.FRONTEND_URL          = "http://localhost:5173";

const { spawn } = require("child_process");
const path   = require("path");
const http   = require("http");
const jwt    = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const pool   = require("../db");

const ROOT = path.join(__dirname, "..");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let counter = 0;
const uid = () => `${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// ── Start the real server as a child process ─────────────
async function startServer({ port, env = {} } = {}) {
  const child = spawn("node", ["server.js"], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), NODE_ENV: "test", LOAD_TEST: "true", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", d => (log += d));
  child.stderr.on("data", d => (log += d));
  const base = `http://localhost:${port}`;
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(base + "/")).ok) break; } catch {}
    await sleep(250);
  }
  return {
    base, child, getLog: () => log,
    alive: () => child.exitCode === null,
    stop: async () => { child.kill(); await new Promise(r => child.once("exit", r)); },
  };
}

// ── Tiny HTTP client ─────────────────────────────────────
function client(base) {
  const call = async (method, url, { token, body, headers = {} } = {}) => {
    const res = await fetch(base + url, {
      method,
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, body: json, headers: res.headers };
  };
  return { get: (u, o) => call("GET", u, o), post: (u, o) => call("POST", u, o), put: (u, o) => call("PUT", u, o), del: (u, o) => call("DELETE", u, o) };
}

// ── Test data ────────────────────────────────────────────
const PASSWORD = "Passw0rd!x";
const FAST_HASH = bcrypt.hashSync(PASSWORD, 4);
const signAccess = (id, role) => jwt.sign({ id, role }, process.env.JWT_SECRET, { expiresIn: "15m" });

async function makeUser(role = "bidder", extra = {}) {
  const email = extra.email || `t_${uid()}@test.local`;
  const r = await pool.query(
    `INSERT INTO users (name, email, password, role) VALUES ($1,$2,$3,$4) RETURNING id, email, role`,
    [extra.name || `Test ${role}`, email, FAST_HASH, role]);
  const u = r.rows[0];
  return { ...u, token: signAccess(u.id, u.role) };
}

async function makeAuction(sellerId, o = {}) {
  const r = await pool.query(`
    INSERT INTO auctions (seller_id, title, start_price, current_price, bid_increment, reserve_price, start_time, end_time, status)
    VALUES ($1, $2, $3, $3, $4, $5, NOW() - INTERVAL '1 hour', NOW() + $6::interval, $7) RETURNING *`,
    [sellerId, o.title || "Test item", o.start ?? 1000, o.inc ?? 10, o.reserve ?? null, o.ends || "1 day", o.status || "active"]);
  return r.rows[0];
}

const dbAuction = async (id) => (await pool.query("SELECT * FROM auctions WHERE id = $1", [id])).rows[0];
const dbBids    = async (id) => (await pool.query("SELECT * FROM bids WHERE auction_id = $1 ORDER BY id", [id])).rows;

// ── A fake Stripe API (so payment code is tested without the internet) ──
function startFakeStripe(port) {
  const state = { customers: 0, sessions: 0, refunds: 0, replay: new Map() };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", d => (body += d));
    req.on("end", () => {
      const key = req.headers["idempotency-key"];
      const reply = (obj) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(obj)); };
      const replayOr = (make) => {            // same idempotency key => same answer, like real Stripe
        if (key && state.replay.has(key)) return reply(state.replay.get(key));
        const obj = make(); if (key) state.replay.set(key, obj); reply(obj);
      };
      if (req.url.startsWith("/v1/customers"))          replayOr(() => ({ id: `cus_fake_${++state.customers}`, object: "customer" }));
      else if (req.url.startsWith("/v1/checkout/sessions")) replayOr(() => { const n = ++state.sessions; return { id: `cs_fake_${n}`, object: "checkout.session", url: `https://checkout.fake/${n}` }; });
      else if (req.url.startsWith("/v1/refunds"))       replayOr(() => ({ id: `re_fake_${++state.refunds}`, object: "refund" }));
      else { res.statusCode = 404; reply({ error: { message: "not found in fake stripe" } }); }
    });
  });
  return new Promise(r => server.listen(port, () => r({ state, stop: () => new Promise(x => server.close(x)) })));
}

// ── Signed Stripe webhook payloads ──────────────────────
const stripeLib = require("stripe")("sk_test_fake");
function signedWebhook(event) {
  const payload = JSON.stringify(event);
  const header = stripeLib.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET });
  return { payload, header };
}
async function sendWebhook(base, event, { badSignature = false } = {}) {
  const { payload, header } = signedWebhook(event);
  const res = await fetch(base + "/api/payments/webhook", {
    method: "POST",
    headers: { "Content-Type": "application/json", "stripe-signature": badSignature ? header.replace(/v1=[0-9a-f]+/, "v1=deadbeef") : header },
    body: payload,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

module.exports = { pool, startServer, client, makeUser, makeAuction, dbAuction, dbBids, startFakeStripe, sendWebhook,
  signAccess, sleep, uid, PASSWORD, ROOT };
