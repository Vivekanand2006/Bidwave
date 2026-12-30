const express     = require("express");
const router      = express.Router();
const pool        = require("../db");
const verifyToken = require("../middleware/auth");
const requireRole = require("../middleware/roles");
const auditLog    = require("../utils/auditLog");
const { sendOutbidEmail } = require("../utils/mailer");
const parseId     = require("../utils/parseId");
const safeError   = require("../utils/safeError");
const { resolveAutoBids, outbidNotices, round2 } = require("../utils/proxyBid");
const { finalizeAuction, announce } = require("../utils/auctionCloser");

const MAX_AMOUNT = 1_000_000_000; // far below the NUMERIC(12,2) limit

// ══════════════════════════════════════════════════════════
// POST /api/bids — the core feature
// One transaction per bid. SELECT ... FOR UPDATE on the auction row makes
// bids on the same auction run one at a time, so two people can never both
// win the same price, and the highest bid is always the saved price.
// ══════════════════════════════════════════════════════════
router.post("/", verifyToken, requireRole("bidder", "admin"), async (req, res) => {
  const auctionId = parseId(req.body.auctionId);
  const bidAmount = round2(Number(req.body.amount));

  if (!auctionId || !req.body.amount) {
    return res.status(400).json({ error: "auctionId and amount are required." });
  }
  if (!Number.isFinite(bidAmount) || bidAmount <= 0 || bidAmount > MAX_AMOUNT) {
    return res.status(400).json({ error: "Invalid bid amount." });
  }

  let client;
  // Socket events and emails are collected here and sent only AFTER the commit,
  // so clients never see a bid that was later rolled back.
  const events = [];
  const emailJobs = [];

  try {
    client = await pool.connect(); // inside try, so a pool timeout returns 500 instead of crashing
    await client.query("BEGIN");

    // Lock the auction row: every bid on this auction now runs one at a time
    const auctionResult = await client.query("SELECT * FROM auctions WHERE id = $1 FOR UPDATE", [auctionId]);
    if (!auctionResult.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Auction not found." });
    }
    const auction = auctionResult.rows[0];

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

    if (auction.buy_now_price !== null && bidAmount >= Number(auction.buy_now_price)) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        error: `Bids must stay below the Buy Now price of ₹${Number(auction.buy_now_price).toLocaleString("en-IN")}. Use Buy Now to win this auction instantly.`,
        buyNowPrice: Number(auction.buy_now_price),
      });
    }
    const minBid = round2(Number(auction.current_price) + Number(auction.bid_increment));
    if (bidAmount < minBid) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        error: `Bid must be at least ₹${minBid.toLocaleString("en-IN")}.`,
        minBid,
      });
    }

    // Who is ahead right now (before this bid)?
    const prev = await client.query(`
      SELECT bidder_id, amount FROM bids
      WHERE auction_id = $1 AND status = 'active' ORDER BY amount DESC LIMIT 1
    `, [auctionId]);
    const previousLeader = prev.rows[0] || null;

    if (previousLeader) {
      await client.query("UPDATE bids SET status = 'outbid' WHERE auction_id = $1 AND status = 'active'", [auctionId]);
    }

    const bidResult = await client.query(`
      INSERT INTO bids (auction_id, bidder_id, amount, ip_address)
      VALUES ($1, $2, $3, $4) RETURNING *
    `, [auctionId, req.user.id, bidAmount, req.ip]);

    await client.query(
      "UPDATE auctions SET current_price = $1, total_bids = total_bids + 1 WHERE id = $2",
      [bidAmount, auctionId]
    );

    const bidderName = (await client.query("SELECT name FROM users WHERE id = $1", [req.user.id])).rows[0]?.name || "Anonymous";

    events.push({
      room: `auction_${auctionId}`, event: "new_bid",
      data: {
        auctionId, bidId: bidResult.rows[0].id, bidderName,
        amount: bidAmount, currentPrice: bidAmount,
        totalBids: auction.total_bids + 1, timestamp: bidResult.rows[0].placed_at,
      },
    });

    // ── Automatic bids react inside the same transaction ──
    const auto = await resolveAutoBids(client, {
      ...auction, current_price: bidAmount, total_bids: auction.total_bids + 1,
    });
    for (const b of auto.inserted) {
      events.push({
        room: `auction_${auctionId}`, event: "new_bid",
        data: {
          auctionId, bidId: b.id, bidderName: b.bidderName, amount: b.amount,
          currentPrice: b.amount, isAutoBid: true,
          totalBids: auction.total_bids + 1 + auto.inserted.indexOf(b) + 1, timestamp: b.placedAt,
        },
      });
    }

    const finalLeader = auto.inserted.length ? auto.leaderId : req.user.id;
    const finalPrice  = auto.price;
    const notices = await outbidNotices(
      client, auction,
      [previousLeader?.bidder_id, req.user.id, auto.inserted.length ? auto.rivalId : null],
      finalLeader, finalPrice,
      { [previousLeader?.bidder_id]: previousLeader?.amount, [req.user.id]: bidAmount }
    );
    for (const n of notices) {
      events.push({ room: `user_${n.userId}`, event: "outbid_alert",
        data: { auctionId, auctionTitle: n.auctionTitle, yourBid: n.yourBid, newHighBid: finalPrice } });
      emailJobs.push(() => sendOutbidEmail(n.email, n.name, n.auctionTitle, finalPrice, auctionId));
    }

    // Automatic bids reached the Buy Now price: the auction ends now, in this same transaction
    let closing = null;
    if (auto.reachedBuyNow && auto.inserted.length) {
      await client.query("UPDATE auctions SET end_time = NOW() - INTERVAL '1 second' WHERE id = $1", [auctionId]);
      closing = await finalizeAuction(client, auction);
    }

    await client.query("COMMIT");

    // ── Only now tell the world ──
    const io = req.app.get("io");
    if (io) for (const e of events) io.to(e.room).emit(e.event, e.data);
    for (const job of emailJobs) job().catch(console.error);
    if (closing) announce(closing, io);

    // Not awaited: auditLog needs its own pooled connection, and awaiting it while
    // still holding 'client' would exhaust the pool under load.
    auditLog(req.user.id, "BID_PLACED", { auctionId, amount: bidAmount }, req, "bid", bidResult.rows[0].id);

    res.status(201).json({
      bid: bidResult.rows[0],
      currentPrice: finalPrice,
      leading: finalLeader === req.user.id,
      message: finalLeader === req.user.id
        ? "Bid placed successfully!"
        : "Bid placed, but an automatic bid is currently higher.",
    });

  } catch (err) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    res.status(500).json({ error: safeError(err) });
  } finally {
    if (client) client.release();
  }
});

// ══════════════════════════════════════════════════════════
// POST /api/bids/auto
// Set a maximum. The server bids for you, one increment above the
// competition, and acts immediately if someone else is ahead.
// ══════════════════════════════════════════════════════════
router.post("/auto", verifyToken, requireRole("bidder", "admin"), async (req, res) => {
  const auctionId = parseId(req.body.auctionId);
  const maxAmount = round2(Number(req.body.maxAmount));
  if (!auctionId || !req.body.maxAmount) {
    return res.status(400).json({ error: "auctionId and maxAmount are required." });
  }
  if (!Number.isFinite(maxAmount) || maxAmount <= 0 || maxAmount > MAX_AMOUNT) {
    return res.status(400).json({ error: "Invalid maximum amount." });
  }

  let client;
  const events = [];
  const emailJobs = [];
  try {
    client = await pool.connect();
    await client.query("BEGIN");

    const found = await client.query("SELECT * FROM auctions WHERE id = $1 FOR UPDATE", [auctionId]);
    const auction = found.rows[0];
    if (!auction || auction.status !== "active") {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Active auction not found." });
    }
    if (new Date(auction.end_time) < new Date()) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "This auction has ended." });
    }
    if (auction.seller_id === req.user.id) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "You cannot bid on your own auction." });
    }
    const minBid = round2(Number(auction.current_price) + Number(auction.bid_increment));
    if (maxAmount < minBid) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: `Max amount must be at least ₹${minBid.toLocaleString("en-IN")}.`, minBid });
    }

    const prev = await client.query(`
      SELECT bidder_id, amount FROM bids
      WHERE auction_id = $1 AND status = 'active' ORDER BY amount DESC LIMIT 1
    `, [auctionId]);
    const previousLeader = prev.rows[0] || null;

    const saved = await client.query(`
      INSERT INTO auto_bids (auction_id, bidder_id, max_amount)
      VALUES ($1, $2, $3)
      ON CONFLICT (auction_id, bidder_id)
      DO UPDATE SET max_amount = $3, is_active = true
      RETURNING *
    `, [auctionId, req.user.id, maxAmount]);

    const auto = await resolveAutoBids(client, auction);
    auto.inserted.forEach((b, i) => events.push({
      room: `auction_${auctionId}`, event: "new_bid",
      data: { auctionId, bidId: b.id, bidderName: b.bidderName, amount: b.amount, currentPrice: b.amount,
              isAutoBid: true, totalBids: Number(auction.total_bids) + i + 1, timestamp: b.placedAt },
    }));

    if (auto.inserted.length) {
      const notices = await outbidNotices(
        client, auction, [previousLeader?.bidder_id, auto.rivalId], auto.leaderId, auto.price,
        { [previousLeader?.bidder_id]: previousLeader?.amount }
      );
      for (const n of notices) {
        events.push({ room: `user_${n.userId}`, event: "outbid_alert",
          data: { auctionId, auctionTitle: n.auctionTitle, yourBid: n.yourBid, newHighBid: auto.price } });
        emailJobs.push(() => sendOutbidEmail(n.email, n.name, n.auctionTitle, auto.price, auctionId));
      }
    }

    let closing = null;
    if (auto.reachedBuyNow && auto.inserted.length) {
      await client.query("UPDATE auctions SET end_time = NOW() - INTERVAL '1 second' WHERE id = $1", [auctionId]);
      closing = await finalizeAuction(client, auction);
    }

    await client.query("COMMIT");

    const io = req.app.get("io");
    if (io) for (const e of events) io.to(e.room).emit(e.event, e.data);
    for (const job of emailJobs) job().catch(console.error);
    if (closing) announce(closing, io);
    auditLog(req.user.id, "AUTO_BID_SET", { auctionId, maxAmount }, req);

    res.json({ ...saved.rows[0], currentPrice: auto.price, leading: auto.leaderId === req.user.id || !auto.inserted.length && previousLeader?.bidder_id === req.user.id });
  } catch (err) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    res.status(500).json({ error: safeError(err) });
  } finally {
    if (client) client.release();
  }
});

// ══════════════════════════════════════════════════════════
// POST /api/bids/buy-now
// Pay the Buy Now price and win straight away. Same lock as a normal bid,
// so it can never clash with someone bidding at the same moment.
// ══════════════════════════════════════════════════════════
router.post("/buy-now", verifyToken, requireRole("bidder", "admin"), async (req, res) => {
  const auctionId = parseId(req.body.auctionId);
  if (!auctionId) return res.status(400).json({ error: "auctionId is required." });

  let client;
  const events = [];
  const emailJobs = [];
  try {
    client = await pool.connect();
    await client.query("BEGIN");

    const found = await client.query("SELECT * FROM auctions WHERE id = $1 FOR UPDATE", [auctionId]);
    const auction = found.rows[0];
    const fail = async (status, error) => { await client.query("ROLLBACK"); return res.status(status).json({ error }); };

    if (!auction) return fail(404, "Auction not found.");
    if (auction.status !== "active") return fail(400, "This auction is no longer active.");
    if (new Date(auction.end_time) < new Date()) return fail(400, "This auction has ended.");
    if (auction.seller_id === req.user.id) return fail(400, "You cannot buy your own auction.");
    if (auction.buy_now_price === null) return fail(400, "This auction has no Buy Now price.");
    const price = Number(auction.buy_now_price);
    if (Number(auction.current_price) >= price) return fail(400, "Buy Now is no longer available: bidding has reached that price.");

    const prev = (await client.query(`
      SELECT bidder_id, amount FROM bids WHERE auction_id = $1 AND status = 'active' ORDER BY amount DESC LIMIT 1
    `, [auctionId])).rows[0] || null;

    await client.query("UPDATE bids SET status = 'outbid' WHERE auction_id = $1 AND status = 'active'", [auctionId]);
    const bid = (await client.query(`
      INSERT INTO bids (auction_id, bidder_id, amount, ip_address) VALUES ($1, $2, $3, $4) RETURNING *
    `, [auctionId, req.user.id, price, req.ip])).rows[0];
    await client.query(`
      UPDATE auctions SET current_price = $1, total_bids = total_bids + 1, end_time = NOW() - INTERVAL '1 second' WHERE id = $2
    `, [price, auctionId]);
    // End the auction in this same transaction: names the winner, creates the payment
    const closing = await finalizeAuction(client, auction);

    const name = (await client.query("SELECT name FROM users WHERE id = $1", [req.user.id])).rows[0]?.name || "Anonymous";
    events.push({ room: `auction_${auctionId}`, event: "new_bid", data: {
      auctionId, bidId: bid.id, bidderName: name, amount: price, currentPrice: price,
      totalBids: auction.total_bids + 1, timestamp: bid.placed_at, isBuyNow: true } });

    const notices = await outbidNotices(client, auction, [prev?.bidder_id], req.user.id, price, { [prev?.bidder_id]: prev?.amount });
    for (const n of notices) {
      events.push({ room: `user_${n.userId}`, event: "outbid_alert",
        data: { auctionId, auctionTitle: n.auctionTitle, yourBid: n.yourBid, newHighBid: price } });
      emailJobs.push(() => sendOutbidEmail(n.email, n.name, n.auctionTitle, price, auctionId));
    }

    await client.query("COMMIT");

    const io = req.app.get("io");
    if (io) for (const e of events) io.to(e.room).emit(e.event, e.data);
    for (const job of emailJobs) job().catch(console.error);
    announce(closing, io);                      // tells viewers and the winner
    auditLog(req.user.id, "BUY_NOW", { auctionId, amount: price }, req, "bid", bid.id);

    res.status(201).json({ bid, currentPrice: price, message: "You bought this item! Complete the payment from Won Auctions." });
  } catch (err) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    res.status(500).json({ error: safeError(err) });
  } finally {
    if (client) client.release();
  }
});

// ══════════════════════════════════════════════════════════
// GET /api/bids/auction/:auctionId
// ══════════════════════════════════════════════════════════
router.get("/auction/:auctionId", async (req, res) => {
  const auctionId = parseId(req.params.auctionId);
  if (!auctionId) return res.status(400).json({ error: "Invalid auction ID." });
  try {
    const result = await pool.query(`
      SELECT b.id, b.amount, b.placed_at, b.status, b.is_auto_bid, u.name AS bidder_name
      FROM   bids  b JOIN users u ON u.id = b.bidder_id
      WHERE  b.auction_id = $1
      ORDER  BY b.amount DESC
    `, [auctionId]);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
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
    res.status(500).json({ error: safeError(err) });
  }
});

module.exports = router;
