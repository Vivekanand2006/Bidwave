const jwt  = require("jsonwebtoken");
const pool = require("../db");
const safeError = require("../utils/safeError");

const readToken = (req) => {
  const header = req.headers["authorization"];
  return header && header.split(" ")[1]; // Bearer <token>
};

// ── Verify JWT access token ───────────────────────────────
const verifyToken = async (req, res, next) => {
  const token = readToken(req);
  if (!token) {
    return res.status(401).json({ error: "Access denied. No token provided." });
  }

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch (err) {
    if (err.name === "TokenExpiredError") {
      return res.status(401).json({ error: "Token expired.", code: "TOKEN_EXPIRED" });
    }
    return res.status(403).json({ error: "Invalid token." });
  }

  try {
    // Check the user still exists and is active, and use the role stored in the
    // database, not the one inside the token (a demoted admin loses access at once).
    const result = await pool.query(
      "SELECT id, role, is_active FROM users WHERE id = $1",
      [decoded.id]
    );
    if (!result.rows.length || !result.rows[0].is_active) {
      return res.status(401).json({ error: "Account not found or deactivated.", code: "ACCOUNT_DISABLED" });
    }
    req.user = { id: result.rows[0].id, role: result.rows[0].role };
    next();
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
};

// ── Like verifyToken, but anonymous visitors are allowed through ──
verifyToken.optional = async (req, res, next) => {
  const token = readToken(req);
  req.user = null;
  if (!token) return next();
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const result = await pool.query("SELECT id, role, is_active FROM users WHERE id = $1", [decoded.id]);
    if (result.rows.length && result.rows[0].is_active) {
      req.user = { id: result.rows[0].id, role: result.rows[0].role };
    }
  } catch { /* treat a bad token as anonymous */ }
  next();
};

module.exports = verifyToken;
