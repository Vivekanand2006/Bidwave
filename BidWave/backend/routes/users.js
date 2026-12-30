const express     = require("express");
const router      = express.Router();
const pool        = require("../db");
const verifyToken = require("../middleware/auth");
const requireRole = require("../middleware/roles");
const auditLog    = require("../utils/auditLog");
const parseId     = require("../utils/parseId");
const safeError   = require("../utils/safeError");

// Every id in a URL must be a real database id before any route runs
router.param("id", (req, res, next, value) =>
  parseId(value) ? next() : res.status(400).json({ error: "Invalid id." }));
router.param("auctionId", (req, res, next, value) =>
  parseId(value) ? next() : res.status(400).json({ error: "Invalid auctionId." }));

// ══════════════════════════════════════════════════════════
// GET /api/users/me
// ══════════════════════════════════════════════════════════
router.get("/me", verifyToken, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, name, email, role, phone, avatar_url,
              two_fa_enabled, is_verified, is_active,
              stripe_customer_id, created_at
       FROM users WHERE id = $1`,
      [req.user.id]
    );
    if (!result.rows.length) return res.status(404).json({ error: "User not found." });
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// PUT /api/users/me
// Update profile
// ══════════════════════════════════════════════════════════
router.put("/me", verifyToken, async (req, res) => {
  const { name, phone, avatarUrl } = req.body;
  try {
    const result = await pool.query(
      `UPDATE users SET
         name       = COALESCE($1, name),
         phone      = COALESCE($2, phone),
         avatar_url = COALESCE($3, avatar_url)
       WHERE id = $4
       RETURNING id, name, email, role, phone, avatar_url`,
      [name || null, phone || null, avatarUrl || null, req.user.id]
    );
    await auditLog(req.user.id, "PROFILE_UPDATE", { name, phone }, req);
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// GET /api/users/watchlist
// ══════════════════════════════════════════════════════════
router.get("/watchlist", verifyToken, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT a.*, w.added_at, c.name AS category_name
       FROM   watchlist  w
       JOIN   auctions   a ON a.id = w.auction_id
       LEFT JOIN categories c ON c.id = a.category_id
       WHERE  w.user_id = $1
       ORDER  BY w.added_at DESC`,
      [req.user.id]
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// POST /api/users/watchlist/:auctionId
// ══════════════════════════════════════════════════════════
router.post("/watchlist/:auctionId", verifyToken, async (req, res) => {
  if (!parseId(req.params.auctionId)) return res.status(400).json({ error: "Invalid auction ID." });
  try {
    await pool.query(
      `INSERT INTO watchlist (user_id, auction_id)
       VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [req.user.id, req.params.auctionId]
    );
    res.json({ message: "Added to watchlist." });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// DELETE /api/users/watchlist/:auctionId
// ══════════════════════════════════════════════════════════
router.delete("/watchlist/:auctionId", verifyToken, async (req, res) => {
  if (!parseId(req.params.auctionId)) return res.status(400).json({ error: "Invalid auction ID." });
  try {
    await pool.query(
      "DELETE FROM watchlist WHERE user_id = $1 AND auction_id = $2",
      [req.user.id, req.params.auctionId]
    );
    res.json({ message: "Removed from watchlist." });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// GET /api/users/won
// Auctions won by current user
// ══════════════════════════════════════════════════════════
router.get("/won", verifyToken, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT a.*, p.status AS payment_status, p.paid_at,
              c.name AS category_name
       FROM   auctions a
       LEFT JOIN payments p ON p.auction_id = a.id AND p.winner_id = $1
       LEFT JOIN categories c ON c.id = a.category_id
       WHERE  a.winner_id = $1
       ORDER  BY a.end_time DESC`,
      [req.user.id]
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// GET /api/users/notifications
// ══════════════════════════════════════════════════════════
router.get("/notifications", verifyToken, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM notifications
       WHERE user_id = $1
       ORDER BY created_at DESC LIMIT 30`,
      [req.user.id]
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// PUT /api/users/notifications/:id/read
// ══════════════════════════════════════════════════════════
router.put("/notifications/:id/read", verifyToken, async (req, res) => {
  if (!parseId(req.params.id)) return res.status(400).json({ error: "Invalid notification ID." });
  try {
    await pool.query(
      "UPDATE notifications SET is_read = true WHERE id = $1 AND user_id = $2",
      [req.params.id, req.user.id]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// GET /api/users/all  (admin only)
// ══════════════════════════════════════════════════════════
router.get("/all", verifyToken, requireRole("admin"), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, name, email, role, phone, is_active,
              is_verified, two_fa_enabled, created_at
       FROM users ORDER BY created_at DESC`
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// PUT /api/users/:id/status  (admin only)
// ══════════════════════════════════════════════════════════
router.put("/:id/status", verifyToken, requireRole("admin"), async (req, res) => {
  const { isActive } = req.body;
  try {
    await pool.query(
      "UPDATE users SET is_active = $1 WHERE id = $2",
      [isActive, req.params.id]
    );
    await auditLog(req.user.id, "USER_STATUS_CHANGED", { userId: req.params.id, isActive }, req);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

module.exports = router;
