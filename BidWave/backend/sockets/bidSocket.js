const jwt  = require("jsonwebtoken");
const pool = require("../db");

module.exports = (io) => {
  // ── Auth middleware for socket connections ──────────────
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    if (!token) {
      // Allow anonymous viewers — just no bid permissions
      socket.user = null;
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
    console.log(`🔌 Socket connected: ${socket.id} (user: ${socket.user?.id || "anonymous"})`);

    // ── Join auction room ──────────────────────────────────
    // Every viewer of an auction joins a room named auction_<id>
    // All bid updates broadcast to this room
    socket.on("join_auction", async (auctionId) => {
      socket.join(`auction_${auctionId}`);

      // Track active viewers count
      const room    = io.sockets.adapter.rooms.get(`auction_${auctionId}`);
      const viewers = room ? room.size : 0;

      io.to(`auction_${auctionId}`).emit("viewers_update", { auctionId, viewers });

      // Send current auction state to newly joined user
      try {
        const result = await pool.query(
          "SELECT id, current_price, total_bids, end_time, status FROM auctions WHERE id = $1",
          [auctionId]
        );
        if (result.rows.length) {
          socket.emit("auction_state", result.rows[0]);
        }
      } catch (err) {
        console.error("Socket join_auction error:", err.message);
      }
    });

    // ── Leave auction room ─────────────────────────────────
    socket.on("leave_auction", (auctionId) => {
      socket.leave(`auction_${auctionId}`);
      const room    = io.sockets.adapter.rooms.get(`auction_${auctionId}`);
      const viewers = room ? room.size : 0;
      io.to(`auction_${auctionId}`).emit("viewers_update", { auctionId, viewers });
    });

    // ── Join personal room for private notifications ───────
    // Outbid alerts, won notifications sent to user_<id>
    socket.on("join_user_room", () => {
      if (socket.user?.id) {
        socket.join(`user_${socket.user.id}`);
      }
    });

    // ── Disconnect ─────────────────────────────────────────
    socket.on("disconnect", () => {
      console.log(`🔌 Socket disconnected: ${socket.id}`);
    });
  });
};
