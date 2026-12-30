const jwt  = require("jsonwebtoken");
const pool = require("../db");

const MAX_EVENTS_PER_WINDOW = 30;     // per socket
const WINDOW_MS             = 10_000;
const MAX_AUCTION_ROOMS     = 20;     // auctions one connection may watch at once

const toAuctionId = (v) => {
  // only real numbers or plain digit strings: no arrays, booleans, objects
  if (!(typeof v === "number" || (typeof v === "string" && /^\d{1,10}$/.test(v)))) return null;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n < 2_147_483_647 ? n : null;
};

module.exports = (io) => {
  // ── Auth middleware for socket connections ──────────────
  // The token is checked when the connection opens (and again on every reconnect,
  // because the client sends the latest token each time).
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    if (!token) {
      socket.user = null; // anonymous viewers may watch, but get no private alerts
      return next();
    }
    try {
      socket.user = jwt.verify(token, process.env.JWT_SECRET);
    } catch {
      socket.user = null;
    }
    next();
  });

  io.on("connection", (socket) => {
    // ── Simple flood protection: too many events and the extras are ignored ──
    let windowStart = Date.now(), count = 0;
    const allowed = () => {
      const now = Date.now();
      if (now - windowStart > WINDOW_MS) { windowStart = now; count = 0; }
      return ++count <= MAX_EVENTS_PER_WINDOW;
    };
    const auctionRooms = () => [...socket.rooms].filter(r => r.startsWith("auction_")).length;
    // fetchSockets asks every server instance, so the count is right with several servers too
    const viewersOf = async (id) => (await io.in(`auction_${id}`).fetchSockets()).length;

    // ── Join auction room ──────────────────────────────────
    socket.on("join_auction", async (rawId) => {
      const auctionId = toAuctionId(rawId);
      if (!auctionId || !allowed()) return;
      if (!socket.rooms.has(`auction_${auctionId}`) && auctionRooms() >= MAX_AUCTION_ROOMS) return;

      socket.join(`auction_${auctionId}`);
      io.to(`auction_${auctionId}`).emit("viewers_update", { auctionId, viewers: await viewersOf(auctionId) });

      // Send the current state to the newly joined viewer
      try {
        const result = await pool.query(
          "SELECT id, current_price, total_bids, end_time, status FROM auctions WHERE id = $1",
          [auctionId]
        );
        if (result.rows.length) socket.emit("auction_state", { ...result.rows[0], server_time: new Date().toISOString() });
      } catch (err) {
        console.error("Socket join_auction error:", err.message);
      }
    });

    // ── Leave auction room ─────────────────────────────────
    socket.on("leave_auction", async (rawId) => {
      const auctionId = toAuctionId(rawId);
      if (!auctionId || !allowed()) return;
      socket.leave(`auction_${auctionId}`);
      io.to(`auction_${auctionId}`).emit("viewers_update", { auctionId, viewers: await viewersOf(auctionId) });
    });

    // ── Personal room for private notifications ────────────
    // The user id comes from the verified token, never from the client,
    // and an expired token no longer qualifies.
    socket.on("join_user_room", () => {
      if (!allowed()) return;
      const u = socket.user;
      if (u?.id && u.exp * 1000 > Date.now()) socket.join(`user_${u.id}`);
    });
  });
};
