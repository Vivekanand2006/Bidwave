const { Pool } = require("pg");
require("dotenv").config();

// ── Connection pool ───────────────────────────────────────
// IMPORTANT: max connections must be high enough to survive
// bursts. Each bid uses 1 connection for ~50-100ms.
// With max:20 and 2 connections per bid (main + auto-bid),
// only ~10 concurrent bidders could exhaust the pool and
// cause hangs/crashes under load. Raised to 50 and the
// auto-bid engine no longer opens a second connection
// (see routes/bids.js — it now reuses the same client).
const pool = new Pool({
  
  host:     process.env.DB_HOST     || "localhost",
  port:     process.env.DB_PORT     || 5432,
  database: process.env.DB_NAME     || "BidWave",
  user:     process.env.DB_USER     || "postgres",
  password: process.env.DB_PASSWORD,
  max:      50,                  // raised from 20
  idleTimeoutMillis:       30000,
  connectionTimeoutMillis: 5000, // raised from 2000 — fail clearly instead of hanging silently
  
});

pool.on("error", (err) => {
  // Without this handler, an idle client error can crash the whole process
  console.error("❌ Unexpected PG pool error:", err.message);
});

pool.connect((err, client, release) => {
  if (err) {
    console.error("❌ Database connection failed:", err.message);
  } else {
    console.log("✅ PostgreSQL connected — BidWave DB (pool max: 50)");
    release();
  }
});

module.exports = pool;
