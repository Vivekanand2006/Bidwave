const express     = require("express");
const router      = express.Router();
const pool        = require("../db");
const verifyToken = require("../middleware/auth");
const requireRole = require("../middleware/roles");
const auditLog    = require("../utils/auditLog");
const { sendOutbidEmail } = require("../utils/mailer");

// ══════════════════════════════════════════════════════════
// POST /api/bids
// Place a bid — THE CORE FEATURE
// Uses PostgreSQL row-level locking to prevent race conditions
//
// FIX: auto-bid processing now happens INSIDE the same
// connection/transaction as the manual bid, in a loop,
// instead of opening a brand new pool.connect() afterwards.
// This was the cause of connection pool exhaustion under
// multiple concurrent users (each bid was using 2 connections
// instead of 1, and a 20-connection pool was filling up fast).
// ══════════════════════════════════════════════════════════
router.post("/", verifyToken, requireRole("bidder", "admin"), async (req, res) => {
  const { auctionId, amount } = req.body;

  if (!auctionId || !amount) {
    return res.status(400).json({ error: "auctionId and amount are required." });
  }

  let bidAmount = parseFloat(amount);
  if (isNaN(bidAmount) || bidAmount <= 0) {
    return res.status(400).json({ error: "Invalid bid amount." });
  }

  const client = await pool.connect();
  // Collect events to emit AFTER commit — never emit Socket.io events
  // while still inside an open transaction (if it later rolls back,
  // clients would have seen a bid that never actually happened).
  const events = [];
  const emailJobs = [];

  try {
    await client.query("BEGIN");

    // ── Step 1: process the human bid ──────────────────────
    let auctionResult = await client.query(
      "SELECT * FROM auctions WHERE id = $1 FOR UPDATE",
      [auctionId]
    );

    if (!auctionResult.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Auction not found." });
    }

    let auction = auctionResult.rows[0];

    if (auction.status !== "active") {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "This auction is no longer active." });
    }
    if (new Date(auction.end_time) < new Date()) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "This auction has ended." });
    }
    if (auction.seller_id === req.user.id) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "You cannot bid on your own auction." });
    }

    const minBid = parseFloat(auction.current_price) + parseFloat(auction.bid_increment);
    if (bidAmount < minBid) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        error: `Bid must be at least ₹${minBid.toLocaleString("en-IN")}.`,
        minBid,
      });
    }

    // Mark previous highest bidder as outbid
    const prevHighestBid = await client.query(`
      SELECT b.*, u.email, u.name
      FROM   bids  b
      JOIN   users u ON u.id = b.bidder_id
      WHERE  b.auction_id = $1 AND b.status = 'active'
      ORDER  BY b.amount DESC LIMIT 1
    `, [auctionId]);

    if (prevHighestBid.rows.length) {
      await client.query("UPDATE bids SET status = 'outbid' WHERE id = $1", [prevHighestBid.rows[0].id]);
    }

    const bidResult = await client.query(`
      INSERT INTO bids (auction_id, bidder_id, amount, ip_address)
      VALUES ($1, $2, $3, $4) RETURNING *
    `, [auctionId, req.user.id, bidAmount, req.ip]);

    await client.query(
      "UPDATE auctions SET current_price = $1, total_bids = total_bids + 1 WHERE id = $2",
      [bidAmount, auctionId]
    );

    const bidderNameResult = await client.query("SELECT name FROM users WHERE id = $1", [req.user.id]);
    const bidderName = bidderNameResult.rows[0]?.name || "Anonymous";

    events.push({
      room: `auction_${auctionId}`,
      event: "new_bid",
      data: {
        auctionId, bidId: bidResult.rows[0].id, bidderName,
        amount: bidAmount, currentPrice: bidAmount,
        totalBids: auction.total_bids + 1, timestamp: bidResult.rows[0].placed_at,
      },
    });

    if (prevHighestBid.rows.length && prevHighestBid.rows[0].bidder_id !== req.user.id) {
      events.push({
        room: `user_${prevHighestBid.rows[0].bidder_id}`,
        event: "outbid_alert",
        data: {
          auctionId, auctionTitle: auction.title,
          yourBid: prevHighestBid.rows[0].amount, newHighBid: bidAmount,
        },
      });
      emailJobs.push(() => sendOutbidEmail(
        prevHighestBid.rows[0].email, prevHighestBid.rows[0].name, auction.title, bidAmount
      ));
    }

    let currentPrice  = bidAmount;
    let lastBidderId  = req.user.id;
    let totalBids     = auction.total_bids + 1;

    // ── Step 2: resolve auto-bids in a loop, SAME transaction ──
    // Runs in-process instead of a separate pool.connect() call.
    // Loop guards against infinite chains (max 25 iterations is
    // far more than any realistic auto-bid war needs).
    for (let i = 0; i < 25; i++) {
      const autoBidResult = await client.query(`
        SELECT ab.*, u.name, u.email
        FROM   auto_bids ab
        JOIN   users     u ON u.id = ab.bidder_id
        WHERE  ab.auction_id = $1
          AND  ab.bidder_id != $2
          AND  ab.is_active  = true
          AND  ab.max_amount > $3
        ORDER  BY ab.max_amount DESC LIMIT 1
      `, [auctionId, lastBidderId, currentPrice]);

      if (!autoBidResult.rows.length) break;

      const autoBid = autoBidResult.rows[0];

      // Re-read bid_increment fresh (already holding the lock from above)
      const incResult = await client.query("SELECT bid_increment FROM auctions WHERE id = $1", [auctionId]);
      const increment = parseFloat(incResult.rows[0].bid_increment);
      const newBidAmount = currentPrice + increment;

      if (newBidAmount > parseFloat(autoBid.max_amount)) break;

      await client.query(
        "UPDATE bids SET status = 'outbid' WHERE auction_id = $1 AND status = 'active'",
        [auctionId]
      );

      const autoBidInsert = await client.query(`
        INSERT INTO bids (auction_id, bidder_id, amount, is_auto_bid)
        VALUES ($1, $2, $3, true) RETURNING *
      `, [auctionId, autoBid.bidder_id, newBidAmount]);

      await client.query(
        "UPDATE auctions SET current_price = $1, total_bids = total_bids + 1 WHERE id = $2",
        [newBidAmount, auctionId]
      );

      events.push({
        room: `auction_${auctionId}`,
        event: "new_bid",
        data: {
          auctionId, bidId: autoBidInsert.rows[0].id, bidderName: autoBid.name,
          amount: newBidAmount, currentPrice: newBidAmount, isAutoBid: true,
          totalBids: totalBids + 1, timestamp: autoBidInsert.rows[0].placed_at,
        },
      });

      currentPrice = newBidAmount;
      lastBidderId = autoBid.bidder_id;
      totalBids    += 1;
    }

    await client.query("COMMIT");

    // ── Emit events only AFTER successful commit ──────────
    const io = req.app.get("io");
    if (io) {
      for (const e of events) io.to(e.room).emit(e.event, e.data);
    }
    for (const job of emailJobs) job().catch(console.error);

    await auditLog(req.user.id, "BID_PLACED", { auctionId, amount: bidAmount }, req, "bid", bidResult.rows[0].id);

    res.status(201).json({
      bid: bidResult.rows[0],
      currentPrice,
      message: "Bid placed successfully!",
    });

  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: err.message });
  } finally {
    client.release(); // ✅ Always released — exactly one connection per request now
  }
});

// ══════════════════════════════════════════════════════════
// POST /api/bids/auto
// ══════════════════════════════════════════════════════════
router.post("/auto", verifyToken, requireRole("bidder", "admin"), async (req, res) => {
  const { auctionId, maxAmount } = req.body;
  if (!auctionId || !maxAmount) {
    return res.status(400).json({ error: "auctionId and maxAmount are required." });
  }

  try {
    const auction = await pool.query(
      "SELECT * FROM auctions WHERE id = $1 AND status = 'active'",
      [auctionId]
    );
    if (!auction.rows.length) return res.status(404).json({ error: "Active auction not found." });
    if (parseFloat(maxAmount) <= parseFloat(auction.rows[0].current_price)) {
      return res.status(400).json({ error: "Max amount must be greater than current price." });
    }

    const result = await pool.query(`
      INSERT INTO auto_bids (auction_id, bidder_id, max_amount)
      VALUES ($1, $2, $3)
      ON CONFLICT (auction_id, bidder_id)
      DO UPDATE SET max_amount = $3, is_active = true
      RETURNING *
    `, [auctionId, req.user.id, parseFloat(maxAmount)]);

    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════
// GET /api/bids/auction/:auctionId
// ══════════════════════════════════════════════════════════
router.get("/auction/:auctionId", async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT b.id, b.amount, b.placed_at, b.status, b.is_auto_bid, u.name AS bidder_name
      FROM   bids  b JOIN users u ON u.id = b.bidder_id
      WHERE  b.auction_id = $1
      ORDER  BY b.amount DESC
    `, [req.params.auctionId]);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════
// GET /api/bids/my
// ══════════════════════════════════════════════════════════
router.get("/my", verifyToken, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT b.*, a.title AS auction_title, a.status AS auction_status,
             a.current_price, a.end_time
      FROM   bids     b JOIN auctions a ON a.id = b.auction_id
      WHERE  b.bidder_id = $1
      ORDER  BY b.placed_at DESC
    `, [req.user.id]);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
