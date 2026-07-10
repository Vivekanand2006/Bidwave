const express     = require("express");
const router      = express.Router();
const { body, validationResult } = require("express-validator");
const pool        = require("../db");
const verifyToken = require("../middleware/auth");
const requireRole = require("../middleware/roles");
const auditLog    = require("../utils/auditLog");

// ── STATIC ROUTES FIRST (before /:id) ────────────────────

// GET /api/auctions/categories/all
router.get("/categories/all", async (req, res) => {
  try {
    const result = await pool.query("SELECT * FROM categories ORDER BY name ASC");
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/auctions/seller/my
router.get("/seller/my", verifyToken, requireRole("seller","admin"), async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT a.*, c.name AS category_name,
        (SELECT COUNT(*) FROM bids b WHERE b.auction_id = a.id) AS bid_count
      FROM auctions a
      LEFT JOIN categories c ON c.id = a.category_id
      WHERE a.seller_id = $1
      ORDER BY a.created_at DESC
    `, [req.user.id]);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/auctions
router.get("/", async (req, res) => {
  const { search, category, status = "active", sort = "end_time", order = "ASC", page = 1, limit = 12 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(limit);
  const params = [];
  const conditions = [];

  params.push(status);
  conditions.push(`a.status = $${params.length}`);

  if (search) {
    params.push(`%${search}%`);
    conditions.push(`(a.title ILIKE $${params.length} OR a.description ILIKE $${params.length})`);
  }
  if (category) {
    params.push(category);
    conditions.push(`c.slug = $${params.length}`);
  }

  const where      = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const sortColumn = ["end_time","current_price","total_bids","created_at"].includes(sort) ? sort : "end_time";
  const sortOrder  = order === "DESC" ? "DESC" : "ASC";

  try {
    const countRes = await pool.query(
      `SELECT COUNT(*) FROM auctions a LEFT JOIN categories c ON c.id = a.category_id ${where}`, params
    );
    const result = await pool.query(`
      SELECT a.*, u.name AS seller_name, c.name AS category_name, c.slug AS category_slug,
        (SELECT COUNT(*) FROM bids b WHERE b.auction_id = a.id) AS bid_count
      FROM auctions a
      JOIN users u ON u.id = a.seller_id
      LEFT JOIN categories c ON c.id = a.category_id
      ${where}
      ORDER BY a.${sortColumn} ${sortOrder}
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}
    `, [...params, parseInt(limit), offset]);

    res.json({
      auctions: result.rows,
      pagination: {
        total: parseInt(countRes.rows[0].count),
        page: parseInt(page), limit: parseInt(limit),
        totalPages: Math.ceil(countRes.rows[0].count / limit),
      }
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/auctions/:id
router.get("/:id", async (req, res) => {
  const auctionId = parseInt(req.params.id);
  if (isNaN(auctionId)) return res.status(400).json({ error: "Invalid auction ID." });

  try {
    await pool.query("UPDATE auctions SET total_views = total_views + 1 WHERE id = $1", [auctionId]);

    const result = await pool.query(`
      SELECT a.*, u.name AS seller_name, u.avatar_url AS seller_avatar,
        c.name AS category_name, c.slug AS category_slug
      FROM auctions a
      JOIN users u ON u.id = a.seller_id
      LEFT JOIN categories c ON c.id = a.category_id
      WHERE a.id = $1
    `, [auctionId]);

    if (!result.rows.length) return res.status(404).json({ error: "Auction not found." });

    const bidsResult = await pool.query(`
      SELECT b.id, b.amount, b.placed_at, b.is_auto_bid, b.status, u.name AS bidder_name
      FROM bids b JOIN users u ON u.id = b.bidder_id
      WHERE b.auction_id = $1
      ORDER BY b.amount DESC LIMIT 20
    `, [auctionId]);

    res.json({ auction: result.rows[0], bids: bidsResult.rows });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/auctions — new auctions go to pending_approval
router.post("/", verifyToken, requireRole("seller","admin"), [
  body("title").trim().notEmpty().withMessage("Title is required"),
  body("startPrice").isFloat({ min: 1 }).withMessage("Start price must be at least 1"),
  body("endTime").isISO8601().withMessage("Valid end time required"),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

  const { title, description, imageUrl, categoryId, startPrice, reservePrice, bidIncrement = 1, buyNowPrice, startTime, endTime } = req.body;

  if (new Date(endTime) <= new Date()) {
    return res.status(400).json({ error: "End time must be in the future." });
  }

  try {
    const result = await pool.query(`
      INSERT INTO auctions
        (seller_id, category_id, title, description, image_url,
         start_price, current_price, reserve_price, bid_increment,
         buy_now_price, start_time, end_time, status)
      VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$10,$11,'pending_approval')
      RETURNING *
    `, [
      req.user.id, categoryId || null, title, description || null, imageUrl || null,
      parseFloat(startPrice),
      reservePrice  ? parseFloat(reservePrice)  : null,
      parseFloat(bidIncrement),
      buyNowPrice   ? parseFloat(buyNowPrice)   : null,
      startTime     ? new Date(startTime)       : new Date(),
      new Date(endTime),
    ]);

    await auditLog(req.user.id, "AUCTION_CREATED", { title, startPrice }, req, "auction", result.rows[0].id);
    res.status(201).json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// PUT /api/auctions/:id
router.put("/:id", verifyToken, requireRole("seller","admin"), async (req, res) => {
  const auctionId = parseInt(req.params.id);
  if (isNaN(auctionId)) return res.status(400).json({ error: "Invalid auction ID." });

  try {
    const auction = await pool.query("SELECT * FROM auctions WHERE id = $1", [auctionId]);
    if (!auction.rows.length) return res.status(404).json({ error: "Auction not found." });
    if (auction.rows[0].seller_id !== req.user.id && req.user.role !== "admin") {
      return res.status(403).json({ error: "Not authorized." });
    }
    if (auction.rows[0].total_bids > 0) {
      return res.status(400).json({ error: "Cannot edit auction with existing bids." });
    }

    const { title, description, imageUrl, endTime } = req.body;
    const result = await pool.query(`
      UPDATE auctions
      SET title       = COALESCE($1, title),
          description = COALESCE($2, description),
          image_url   = COALESCE($3, image_url),
          end_time    = COALESCE($4, end_time)
      WHERE id = $5 RETURNING *
    `, [title || null, description || null, imageUrl || null, endTime ? new Date(endTime) : null, auctionId]);

    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// DELETE /api/auctions/:id
router.delete("/:id", verifyToken, requireRole("seller","admin"), async (req, res) => {
  const auctionId = parseInt(req.params.id);
  if (isNaN(auctionId)) return res.status(400).json({ error: "Invalid auction ID." });

  try {
    const auction = await pool.query("SELECT * FROM auctions WHERE id = $1", [auctionId]);
    if (!auction.rows.length) return res.status(404).json({ error: "Auction not found." });
    if (auction.rows[0].seller_id !== req.user.id && req.user.role !== "admin") {
      return res.status(403).json({ error: "Not authorized." });
    }
    if (auction.rows[0].total_bids > 0) {
      return res.status(400).json({ error: "Cannot cancel auction with existing bids." });
    }
    await pool.query("UPDATE auctions SET status = 'cancelled' WHERE id = $1", [auctionId]);
    await auditLog(req.user.id, "AUCTION_CANCELLED", { auctionId }, req);
    res.json({ message: "Auction cancelled." });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
