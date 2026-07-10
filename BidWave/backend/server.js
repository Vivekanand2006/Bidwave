const express    = require("express");
const http       = require("http");
const cors       = require("cors");
const helmet     = require("helmet");
const xss        = require("xss-clean");
const hpp        = require("hpp");
const rateLimit  = require("express-rate-limit");
const { Server } = require("socket.io");
const path       = require("path");
require("dotenv").config();

const app    = express();
const server = http.createServer(app);

// ── Socket.io ─────────────────────────────────────────────
const io = new Server(server, {
  cors: {
    origin:  process.env.FRONTEND_URL || "http://localhost:5173",
    methods: ["GET", "POST"],
  },
});
app.set("io", io);

// ── Security ──────────────────────────────────────────────
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({
  origin:      process.env.FRONTEND_URL || "http://localhost:5173",
  credentials: true,
  methods:     ["GET", "POST", "PUT", "DELETE", "PATCH"],
}));

// ── Serve uploaded images statically ─────────────────────
app.use("/uploads", express.static(path.join(__dirname, "uploads")));

// ── Body parsing ──────────────────────────────────────────
app.use("/api/payments/webhook", express.raw({ type: "application/json" }));
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

// ── Sanitization ──────────────────────────────────────────
app.use(xss());
app.use(hpp());

// ── Rate limiters ─────────────────────────────────────────
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max:      1000,
  message:  { error: "Too many requests. Please try again later." },
  standardHeaders: true,
  legacyHeaders:   false,
});
app.use("/api/", globalLimiter);

const bidLimiter = rateLimit({
  windowMs: 60 * 1000,
  max:      30,
  message:  { error: "Too many bids placed. Please slow down." },
});
app.use("/api/bids", bidLimiter);

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max:      50,
  message:  { error: "Too many login attempts. Try again later." },
});
app.use("/api/auth/login",  authLimiter);
app.use("/api/auth/signup", authLimiter);

// ── Routes ────────────────────────────────────────────────
app.use("/api/auth",      require("./routes/auth"));
app.use("/api/auctions",  require("./routes/auctions"));
app.use("/api/bids",      require("./routes/bids"));
app.use("/api/payments",  require("./routes/payments"));
app.use("/api/users",     require("./routes/users"));
app.use("/api/admin",     require("./routes/admin"));
app.use("/api/upload",    require("./routes/upload"));

// ── Socket.io ─────────────────────────────────────────────
require("./sockets/bidSocket")(io);

// ── Auction closer cron ───────────────────────────────────
require("./utils/auctionCloser")(io);

// ── Health check ──────────────────────────────────────────
app.get("/", (req, res) => {
  res.json({ message: "🔨 BidWave API is running!", version: "1.0.0", status: "healthy" });
});

// ── Global error handler ──────────────────────────────────
app.use((err, req, res, next) => {
  console.error("❌ Error:", err.message);
  res.status(err.status || 500).json({
    error: process.env.NODE_ENV === "production" ? "Something went wrong." : err.message,
  });
});

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
  console.log(`🚀 BidWave server on http://localhost:${PORT}`);
  console.log(`🔌 Socket.io ready`);
});
