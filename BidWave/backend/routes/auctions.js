const express     = require("express");
const router      = express.Router();
const { body, validationResult } = require("express-validator");
const pool        = require("../db");
const verifyToken = require("../middleware/auth");
const requireRole = require("../middleware/roles");
const auditLog    = require("../utils/auditLog");
const parseId     = require("../utils/parseId");
const safeError   = require("../utils/safeError");

const PUBLIC_STATUSES = ["active", "closed", "sold"];   // everything else is private to the seller and admins
const MAX_AMOUNT = 1_000_000_000;

// ── STATIC ROUTES FIRST (before /:id) ────────────────────

// GET /api/auctions/categories/all
router.get("/categories/all", async (req, res) => {
  try {
    const result = await pool.query("SELECT * FROM categories ORDER BY name ASC");
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: safeError(err) }); }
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
  } catch (err) { res.status(500).json({ error: safeError(err) }); }
});

// GET /api/auctions
router.get("/", async (req, res) => {
  const { search, category, status = "active", sort = "end_time", order } = req.query;
  if (!PUBLIC_STATUSES.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${PUBLIC_STATUSES.join(", ")}` });
  }
  const page   = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit  = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 12));
  const offset = (page - 1) * limit;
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
  // "Newest" and "Most bids" must start with the biggest value, "Ending soon" and "Lowest price" with the smallest
  const defaultOrder = { end_time: "ASC", current_price: "ASC", total_bids: "DESC", created_at: "DESC" }[sortColumn];
  const sortOrder  = order === "DESC" || order === "ASC" ? order : defaultOrder;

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
    `, [...params, limit, offset]);

    res.json({
      auctions: result.rows,
      pagination: {
        total: parseInt(countRes.rows[0].count),
        page, limit,
        totalPages: Math.ceil(countRes.rows[0].count / limit),
      }
    });
  } catch (err) { res.status(500).json({ error: safeError(err) }); }
});

// GET /api/auctions/:id
router.get("/:id", verifyToken.optional, async (req, res) => {
  const auctionId = parseId(req.params.id);
  if (!auctionId) return res.status(400).json({ error: "Invalid auction ID." });

  try {

    const result = await pool.query(`
      SELECT a.*, u.name AS seller_name, u.avatar_url AS seller_avatar,
        c.name AS category_name, c.slug AS category_slug
      FROM auctions a
      JOIN users u ON u.id = a.seller_id
      LEFT JOIN categories c ON c.id = a.category_id
      WHERE a.id = $1
    `, [auctionId]);

    if (!result.rows.length) return res.status(404).json({ error: "Auction not found." });

    // Drafts, pending and cancelled listings are visible only to their seller and admins
    const a = result.rows[0];
    const isPublic = PUBLIC_STATUSES.includes(a.status);
    const isOwner  = req.user && (req.user.id === a.seller_id || req.user.role === "admin");
    if (!isPublic && !isOwner) return res.status(404).json({ error: "Auction not found." });

    pool.query("UPDATE auctions SET total_views = total_views + 1 WHERE id = $1", [auctionId]).catch(() => {});

    const bidsResult = await pool.query(`
      SELECT b.id, b.amount, b.placed_at, b.is_auto_bid, b.status, u.name AS bidder_name
      FROM bids b JOIN users u ON u.id = b.bidder_id
      WHERE b.auction_id = $1
      ORDER BY b.amount DESC LIMIT 20
    `, [auctionId]);

    res.json({ auction: result.rows[0], bids: bidsResult.rows, server_time: new Date().toISOString() });
  } catch (err) { res.status(500).json({ error: safeError(err) }); }
});

// POST /api/auctions — new auctions go to pending_approval
// A blank form field ("" / missing / null) means "not given". The number 0 is a real value and must be checked.
const given = (v) => v !== undefined && v !== null && String(v).trim() !== "";
const HAS_TIMEZONE = /(Z|[+-]\d{2}:?\d{2})$/i;
const MAX_DURATION_MS = 365 * 24 * 3600 * 1000;

router.post("/", verifyToken, requireRole("seller","admin"), [
  body("title").trim().notEmpty().withMessage("Title is required").bail()
    .isLength({ max: 200 }).withMessage("Title must be 200 characters or fewer"),
  body("description").optional({ values: "falsy" }).isLength({ max: 5000 }).withMessage("Description must be 5000 characters or fewer"),
  body("categoryId").if(given).isInt({ min: 1 }).withMessage("Invalid category"),
  body("imageUrl").optional({ values: "falsy" }).matches(/^(https?:\/\/|\/uploads\/)/i).withMessage("Image must be an uploaded file or an http(s) link"),
  body("startPrice").isFloat({ min: 1, max: MAX_AMOUNT }).withMessage("Start price must be between 1 and 1,000,000,000"),
  body("bidIncrement").if(given).isFloat({ min: 0.01, max: MAX_AMOUNT }).withMessage("Bid increment must be greater than 0"),
  body("reservePrice").if(given).isFloat({ min: 1, max: MAX_AMOUNT }).withMessage("Invalid reserve price"),
  body("buyNowPrice").if(given).isFloat({ min: 1, max: MAX_AMOUNT }).withMessage("Invalid Buy Now price"),
  body("endTime").isISO8601().withMessage("Valid end time required").bail()
    .custom(v => HAS_TIMEZONE.test(String(v).trim())).withMessage("End time must include a time zone (for example 2026-12-31T18:00:00Z)"),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    // "error" is what the app shows; "errors" keeps the full detail for API users
    return res.status(400).json({ error: errors.array()[0].msg, errors: errors.array() });
  }

  const { title, description, imageUrl, categoryId, startPrice, reservePrice, bidIncrement, buyNowPrice, endTime } = req.body;
  const start = parseFloat(startPrice);
  const increment = given(bidIncrement) ? parseFloat(bidIncrement) : 1;
  const reserve = given(reservePrice) ? parseFloat(reservePrice) : null;
  const buyNow  = given(buyNowPrice) ? parseFloat(buyNowPrice) : null;
  const ends = new Date(endTime);

  if (ends <= new Date()) {
    return res.status(400).json({ error: "End time must be in the future." });
  }
  if (ends - Date.now() > MAX_DURATION_MS) {
    return res.status(400).json({ error: "An auction cannot run for more than one year." });
  }
  if (reserve !== null && reserve < start) {
    return res.status(400).json({ error: "Reserve price cannot be lower than the start price." });
  }
  if (buyNow !== null && buyNow <= Math.max(start, reserve || 0)) {
    return res.status(400).json({ error: "Buy Now price must be higher than the start price and the reserve price." });
  }

  try {
    // The start time is always "now": bidding opens when an admin approves the listing
    const result = await pool.query(`
      INSERT INTO auctions
        (seller_id, category_id, title, description, image_url,
         start_price, current_price, reserve_price, bid_increment,
         buy_now_price, start_time, end_time, status)
      VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,NOW(),$10,'pending_approval')
      RETURNING *
    `, [
      req.user.id, categoryId || null, title, description || null, imageUrl || null,
      start, reserve, increment, buyNow, ends,
    ]);

    await auditLog(req.user.id, "AUCTION_CREATED", { title, startPrice }, req, "auction", result.rows[0].id);
    res.status(201).json(result.rows[0]);
  } catch (err) {
    if (err.code === "23503") return res.status(400).json({ error: "That category does not exist." });
    res.status(500).json({ error: safeError(err) });
  }
});

// PUT /api/auctions/:id
// Locks the auction first, so a bid arriving at the same moment cannot slip in
// between the "no bids yet" check and the change.
async function changeAuction(req, res, { bidsError, apply, audit }) {
  const auctionId = parseId(req.params.id);
  if (!auctionId) return res.status(400).json({ error: "Invalid auction ID." });

  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const found = await client.query("SELECT * FROM auctions WHERE id = $1 FOR UPDATE", [auctionId]);
    const auction = found.rows[0];
    if (!auction) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Auction not found." }); }
    if (auction.seller_id !== req.user.id && req.user.role !== "admin") {
      await client.query("ROLLBACK"); return res.status(403).json({ error: "Not authorized." });
    }
    if (auction.total_bids > 0) { await client.query("ROLLBACK"); return res.status(400).json({ error: bidsError }); }

    const out = await apply(client, auction);
    if (out.error) { await client.query("ROLLBACK"); return res.status(400).json({ error: out.error }); }
    await client.query("COMMIT");
    auditLog(req.user.id, audit, { auctionId }, req);
    res.json(out.body);
  } catch (err) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    res.status(500).json({ error: safeError(err) });
  } finally {
    if (client) client.release();
  }
}

router.put("/:id", verifyToken, requireRole("seller","admin"), (req, res) =>
  changeAuction(req, res, {
    bidsError: "Cannot edit auction with existing bids.",
    audit: "AUCTION_EDITED",
    apply: async (client, auction) => {
      const { title, description, imageUrl, endTime } = req.body;
      if (endTime && !(new Date(endTime) > new Date())) return { error: "End time must be in the future." };
      const r = await client.query(`
        UPDATE auctions
        SET title       = COALESCE($1, title),
            description = COALESCE($2, description),
            image_url   = COALESCE($3, image_url),
            end_time    = COALESCE($4, end_time)
        WHERE id = $5 RETURNING *
      `, [title || null, description || null, imageUrl || null, endTime ? new Date(endTime) : null, auction.id]);
      return { body: r.rows[0] };
    },
  }));

// DELETE /api/auctions/:id
router.delete("/:id", verifyToken, requireRole("seller","admin"), (req, res) =>
  changeAuction(req, res, {
    bidsError: "Cannot cancel auction with existing bids.",
    audit: "AUCTION_CANCELLED",
    apply: async (client, auction) => {
      await client.query("UPDATE auctions SET status = 'cancelled' WHERE id = $1", [auction.id]);
      return { body: { message: "Auction cancelled." } };
    },
  }));

module.exports = router;
