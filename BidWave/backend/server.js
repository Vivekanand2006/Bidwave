const express    = require("express");
const http       = require("http");
const cors       = require("cors");
const helmet     = require("helmet");
const xss        = require("xss-clean");
const hpp        = require("hpp");
const rateLimit  = require("express-rate-limit");
const { RedisStore }    = require("rate-limit-redis");
const { createAdapter } = require("@socket.io/redis-adapter");
const { Server } = require("socket.io");
const path       = require("path");
require("dotenv").config();

const { assertConfig } = require("./utils/config");
assertConfig();                              // stop right here if the settings are unsafe or incomplete

const pool = require("./db");
const { connectRedis } = require("./utils/redis");

const app    = express();
const server = http.createServer(app);

// Behind a reverse proxy (nginx, Render, Heroku) every request would otherwise
// appear to come from the proxy's IP, so rate limits would block everybody together.
if (process.env.TRUST_PROXY === "true") app.set("trust proxy", 1);

const FRONTEND = process.env.FRONTEND_URL || "http://localhost:5173";
// Only the load-test scripts may switch rate limits off, and never in production
const limitsOff = () => process.env.LOAD_TEST === "true" && process.env.NODE_ENV !== "production";

// ── Socket.io ─────────────────────────────────────────────
const io = new Server(server, { cors: { origin: FRONTEND, methods: ["GET", "POST"] } });
app.set("io", io);

// ── Security ──────────────────────────────────────────────
// This server returns JSON, not pages, so the strict default policy is safe.
app.use(helmet());
app.use(cors({
  origin:      FRONTEND,
  credentials: true,
  methods:     ["GET", "POST", "PUT", "DELETE", "PATCH"],
}));

// ── Serve uploaded images statically ─────────────────────
// Files are served inert: "sandbox" + default-src 'none' means a script hidden in an
// upload can never run, and browsers may not sniff it into another type.
app.use("/uploads", (req, res, next) => {
  res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self'; sandbox");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin"); // the frontend lives on another port
  next();
}, express.static(path.join(__dirname, "uploads")));

// ── Body parsing ──────────────────────────────────────────
app.use("/api/payments/webhook", express.raw({ type: "application/json" }));
app.use(express.json({ limit: "100kb" }));
app.use(express.urlencoded({ extended: true, limit: "100kb" }));

// ── Sanitization ──────────────────────────────────────────
// The Stripe webhook must stay untouched: its signature is calculated over the
// exact raw bytes, and xss() would turn the Buffer into a parsed object.
const sanitize = xss();
app.use((req, res, next) =>
  req.path === "/api/payments/webhook" ? next() : sanitize(req, res, next));
app.use(hpp());

// ── Health checks (before the rate limiters, so monitors are never blocked) ──
app.get("/", (req, res) => {
  res.json({ message: "🔨 BidWave API is running!", version: "1.0.0", status: "healthy" });
});
app.get("/api/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ status: "ok", database: "up" });
  } catch {
    res.status(503).json({ status: "degraded", database: "down" });
  }
});

// ── Routes, rate limits (built in start(), once Redis is known) ──
let redis = null;

function limiter(name, windowMs, max, message) {
  return rateLimit({
    skip: limitsOff,
    windowMs, limit: max,
    message: { error: message },
    standardHeaders: true,
    legacyHeaders:   false,
    // One server: counted in memory. Several servers: counted in Redis, so the limit is shared.
    store: redis ? new RedisStore({ sendCommand: (...args) => redis.sendCommand(args), prefix: `bw:rl:${name}:` }) : undefined,
    passOnStoreError: true,                 // if Redis is down, requests are allowed rather than refused
  });
}

async function start() {
  redis = await connectRedis();
  if (redis) {
    const sub = redis.duplicate();
    sub.on("error", (err) => console.error("❌ Redis (subscriber):", err.message));
    await sub.connect();
    io.adapter(createAdapter(redis, sub));  // live updates reach users connected to ANY server
  }

  app.use("/api/",                limiter("global", 15 * 60 * 1000, 1000, "Too many requests. Please try again later."));
  app.use("/api/bids",            limiter("bids",   60 * 1000,      30,   "Too many bids placed. Please slow down."));
  const authLimit = limiter("auth", 15 * 60 * 1000, 50, "Too many login attempts. Try again later.");
  app.use("/api/auth/login",      authLimit);
  app.use("/api/auth/signup",     authLimit);
  app.use("/api/auth/verify-otp", authLimit);

  app.use("/api/auth",      require("./routes/auth"));
  app.use("/api/auctions",  require("./routes/auctions"));
  app.use("/api/bids",      require("./routes/bids"));
  app.use("/api/payments",  require("./routes/payments"));
  app.use("/api/users",     require("./routes/users"));
  app.use("/api/admin",     require("./routes/admin"));
  app.use("/api/upload",    require("./routes/upload"));

  require("./sockets/bidSocket")(io);
  require("./utils/auctionCloser")(io);    // runs every minute (safe on several servers: rows are locked)

  // ── Global error handler ────────────────────────────────
  app.use((err, req, res, next) => {
    console.error("❌ Error:", err.message);
    res.status(err.status || 500).json({
      error: process.env.NODE_ENV === "production" && (err.status || 500) >= 500
        ? "Something went wrong." : err.message,
    });
  });

  const PORT = process.env.PORT || 5000;
  server.listen(PORT, () => {
    console.log(`🚀 BidWave server on http://localhost:${PORT}`);
    console.log(`🔌 Socket.io ready`);
  });
}

// ── Shut down cleanly (deploys, Ctrl+C): finish running requests, then close connections ──
let shuttingDown = false;
async function shutdown(signal, code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n${signal} received — shutting down…`);
  const force = setTimeout(() => { console.error("Forced exit after 10 s"); process.exit(1); }, 10000);
  force.unref();
  try {
    io.close();                                   // also stops accepting new HTTP connections
    await new Promise((resolve) => server.listening ? server.close(resolve) : resolve());
    await pool.end().catch(() => {});
    if (redis) await redis.quit().catch(() => {});
  } finally {
    process.exit(code);
  }
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT",  () => shutdown("SIGINT"));

// A stray rejected promise used to be able to kill the whole server; now it is logged
process.on("unhandledRejection", (reason) => console.error("❌ Unhandled rejection:", reason?.message || reason));
process.on("uncaughtException",  (err) => { console.error("❌ Uncaught exception:", err.stack || err.message); shutdown("uncaughtException", 1); });

start().catch((err) => { console.error("❌ Could not start:", err.message); process.exit(1); });
