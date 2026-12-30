const express     = require("express");
const router      = express.Router();
const pool        = require("../db");
const verifyToken = require("../middleware/auth");
const requireRole = require("../middleware/roles");
const auditLog    = require("../utils/auditLog");
const parseId     = require("../utils/parseId");
const safeError   = require("../utils/safeError");

// All admin routes require admin role
router.use(verifyToken, requireRole("admin"));

// Every id in a URL must be a real database id before any route runs
router.param("id", (req, res, next, value) =>
  parseId(value) ? next() : res.status(400).json({ error: "Invalid id." }));

// ══════════════════════════════════════════════════════════
// GET /api/admin/dashboard
// Complete admin overview stats
// ══════════════════════════════════════════════════════════
router.get("/dashboard", async (req, res) => {
  try {
    const [users, auctions, bids, payments, pending] = await Promise.all([
      pool.query("SELECT COUNT(*) FROM users WHERE role != 'admin'"),
      pool.query("SELECT COUNT(*) FROM auctions WHERE status = 'active'"),
      pool.query("SELECT COUNT(*) FROM bids"),
      pool.query("SELECT COALESCE(SUM(amount),0) AS total FROM payments WHERE status = 'paid'"),
      pool.query("SELECT COUNT(*) FROM auctions WHERE status = 'pending_approval'"),
    ]);

    // Recent activity
    const recentBids = await pool.query(`
      SELECT b.amount, b.placed_at, u.name AS bidder, a.title AS auction
      FROM bids b
      JOIN users u ON u.id = b.bidder_id
      JOIN auctions a ON a.id = b.auction_id
      ORDER BY b.placed_at DESC LIMIT 5
    `);

    const recentUsers = await pool.query(`
      SELECT id, name, email, role, created_at
      FROM users WHERE role != 'admin'
      ORDER BY created_at DESC LIMIT 5
    `);

    res.json({
      stats: {
        totalUsers:       parseInt(users.rows[0].count),
        activeAuctions:   parseInt(auctions.rows[0].count),
        totalBids:        parseInt(bids.rows[0].count),
        totalRevenue:     parseFloat(payments.rows[0].total),
        pendingApprovals: parseInt(pending.rows[0].count),
      },
      recentBids:  recentBids.rows,
      recentUsers: recentUsers.rows,
    });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// GET /api/admin/users
// All users with full details
// ══════════════════════════════════════════════════════════
router.get("/users", async (req, res) => {
  const { search, role } = req.query;
  const page  = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const offset = (page - 1) * limit;
  const params = [];
  const conditions = ["role != 'admin'"];

  if (search) {
    params.push(`%${search}%`);
    conditions.push(`(name ILIKE $${params.length} OR email ILIKE $${params.length})`);
  }
  if (role) {
    params.push(role);
    conditions.push(`role = $${params.length}`);
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  try {
    const count  = await pool.query(`SELECT COUNT(*) FROM users ${where}`, params);
    const result = await pool.query(
      `SELECT id, name, email, role, phone, is_active, is_verified,
              two_fa_enabled, created_at,
              (SELECT COUNT(*) FROM bids WHERE bidder_id = users.id) AS total_bids,
              (SELECT COUNT(*) FROM auctions WHERE seller_id = users.id) AS total_auctions
       FROM users ${where}
       ORDER BY created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    res.json({ users: result.rows, total: parseInt(count.rows[0].count) });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// PUT /api/admin/users/:id/status
// Suspend or activate user
// ══════════════════════════════════════════════════════════
router.put("/users/:id/status", async (req, res) => {
  const { isActive } = req.body;
  const targetId = parseId(req.params.id);
  if (!targetId || typeof isActive !== "boolean") {
    return res.status(400).json({ error: "A valid user id and isActive (true/false) are required." });
  }
  if (targetId === req.user.id) {
    return res.status(400).json({ error: "You cannot change your own account status." });
  }
  try {
    // Suspending a user also ends their session (their refresh token is removed)
    await pool.query("UPDATE users SET is_active = $1 WHERE id = $2", [isActive, targetId]);
    if (!isActive) await pool.query("DELETE FROM refresh_sessions WHERE user_id = $1", [targetId]);
    await auditLog(req.user.id, isActive ? "USER_ACTIVATED" : "USER_SUSPENDED",
      { targetUserId: req.params.id }, req);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// PUT /api/admin/users/:id/role
// Change user role
// ══════════════════════════════════════════════════════════
router.put("/users/:id/role", async (req, res) => {
  const { role } = req.body;
  if (!["bidder","seller","admin"].includes(role)) {
    return res.status(400).json({ error: "Invalid role." });
  }
  if (!parseId(req.params.id)) return res.status(400).json({ error: "Invalid user id." });
  if (parseId(req.params.id) === req.user.id) {
    return res.status(400).json({ error: "You cannot change your own role." });
  }
  try {
    await pool.query("UPDATE users SET role = $1 WHERE id = $2", [role, req.params.id]);
    await auditLog(req.user.id, "USER_ROLE_CHANGED", { targetUserId: req.params.id, role }, req);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// GET /api/admin/auctions/pending
// Auctions waiting for admin approval
// ══════════════════════════════════════════════════════════
router.get("/auctions/pending", async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT a.*, u.name AS seller_name, u.email AS seller_email,
             c.name AS category_name
      FROM   auctions a
      JOIN   users u ON u.id = a.seller_id
      LEFT JOIN categories c ON c.id = a.category_id
      WHERE  a.status = 'pending_approval'
      ORDER  BY a.created_at ASC
    `);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// GET /api/admin/auctions/all
// All auctions with full details
// ══════════════════════════════════════════════════════════
router.get("/auctions/all", async (req, res) => {
  const { status } = req.query;
  const page  = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const offset = (page - 1) * limit;
  const params = [];
  let where = "";

  if (status) {
    params.push(status);
    where = `WHERE a.status = $1`;
  }

  try {
    const result = await pool.query(`
      SELECT a.*, u.name AS seller_name, c.name AS category_name,
             (SELECT COUNT(*) FROM bids b WHERE b.auction_id = a.id) AS bid_count
      FROM   auctions a
      JOIN   users u ON u.id = a.seller_id
      LEFT JOIN categories c ON c.id = a.category_id
      ${where}
      ORDER  BY a.created_at DESC
      LIMIT  $${params.length + 1} OFFSET $${params.length + 2}
    `, [...params, limit, offset]);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// PUT /api/admin/auctions/:id/approve
// Approve a pending auction — makes it live
// ══════════════════════════════════════════════════════════
router.put("/auctions/:id/approve", async (req, res) => {
  const { note } = req.body;
  try {
    const result = await pool.query(`
      UPDATE auctions
      SET status      = 'active',
          admin_note  = $1,
          approved_by = $2,
          approved_at = NOW()
      WHERE id = $3 AND status = 'pending_approval' AND end_time > NOW()
      RETURNING *
    `, [note || null, req.user.id, req.params.id]);

    if (!result.rows.length) {
      const exists = await pool.query("SELECT status, end_time FROM auctions WHERE id = $1", [req.params.id]);
      if (exists.rows[0]?.status === "pending_approval") {
        return res.status(400).json({ error: "This auction's end time has already passed. Reject it and ask the seller to create it again." });
      }
      return res.status(404).json({ error: "Auction not found or not pending." });
    }

    const auction = result.rows[0];

    // Notify seller
    await pool.query(`
      INSERT INTO notifications (user_id, type, title, message, data)
      VALUES ($1, 'auction_approved', $2, $3, $4)
    `, [
      auction.seller_id,
      "Your auction is now live! 🎉",
      `"${auction.title}" has been approved and is now accepting bids.`,
      JSON.stringify({ auction_id: auction.id }),
    ]);

    await auditLog(req.user.id, "AUCTION_APPROVED", { auctionId: req.params.id }, req);
    res.json({ success: true, auction });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// PUT /api/admin/auctions/:id/reject
// Reject a pending auction with reason
// ══════════════════════════════════════════════════════════
router.put("/auctions/:id/reject", async (req, res) => {
  const { reason } = req.body;
  if (!reason) return res.status(400).json({ error: "Rejection reason is required." });

  try {
    const result = await pool.query(`
      UPDATE auctions
      SET status     = 'cancelled',
          admin_note = $1
      WHERE id = $2 AND status = 'pending_approval'
      RETURNING *
    `, [reason, req.params.id]);

    if (!result.rows.length) {
      return res.status(404).json({ error: "Auction not found or not pending." });
    }

    const auction = result.rows[0];

    // Notify seller with rejection reason
    await pool.query(`
      INSERT INTO notifications (user_id, type, title, message, data)
      VALUES ($1, 'auction_rejected', $2, $3, $4)
    `, [
      auction.seller_id,
      "Auction not approved",
      `Your auction "${auction.title}" was not approved. Reason: ${reason}`,
      JSON.stringify({ auction_id: auction.id, reason }),
    ]);

    await auditLog(req.user.id, "AUCTION_REJECTED", { auctionId: req.params.id, reason }, req);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// DELETE /api/admin/auctions/:id
// Force delete any auction (admin power)
// ══════════════════════════════════════════════════════════
router.delete("/auctions/:id", async (req, res) => {
  try {
    await pool.query("UPDATE auctions SET status = 'cancelled' WHERE id = $1", [req.params.id]);
    await auditLog(req.user.id, "AUCTION_FORCE_CANCELLED", { auctionId: req.params.id }, req);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// GET /api/admin/payments/all
// All payments overview
// ══════════════════════════════════════════════════════════
router.get("/payments/all", async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT p.*, a.title AS auction_title,
             u.name AS winner_name, u.email AS winner_email
      FROM   payments p
      JOIN   auctions a ON a.id = p.auction_id
      JOIN   users    u ON u.id = p.winner_id
      ORDER  BY p.created_at DESC
      LIMIT  50
    `);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// GET /api/admin/audit-logs
// Recent audit logs
// ══════════════════════════════════════════════════════════
router.get("/audit-logs", async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT al.*, u.name AS user_name, u.email AS user_email
      FROM   audit_logs al
      LEFT JOIN users u ON u.id = al.user_id
      ORDER  BY al.created_at DESC
      LIMIT  100
    `);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

module.exports = router;
