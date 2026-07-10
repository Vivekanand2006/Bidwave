const express    = require("express");
const router     = express.Router();
const bcrypt     = require("bcryptjs");
const jwt        = require("jsonwebtoken");
const speakeasy  = require("speakeasy");
const QRCode     = require("qrcode");
const { body, validationResult } = require("express-validator");
const pool       = require("../db");
const verifyToken = require("../middleware/auth");
const auditLog   = require("../utils/auditLog");
const { sendOTP } = require("../utils/mailer");

// ── Helper: generate tokens ───────────────────────────────
const generateTokens = (userId, role) => {
  const accessToken = jwt.sign(
    { id: userId, role },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || "15m" }
  );
  const refreshToken = jwt.sign(
    { id: userId, role },
    process.env.JWT_REFRESH_SECRET,
    { expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || "7d" }
  );
  return { accessToken, refreshToken };
};

// ══════════════════════════════════════════════════════════
// POST /api/auth/signup
// ══════════════════════════════════════════════════════════
router.post("/signup", [
  body("name").trim().notEmpty().withMessage("Name is required"),
  body("email").isEmail().normalizeEmail().withMessage("Valid email required"),
  body("password").isLength({ min: 6 }).withMessage("Password must be at least 6 characters"),
  body("role").optional().isIn(["bidder", "seller"]).withMessage("Role must be bidder or seller"),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ errors: errors.array() });
  }

  const { name, email, password, phone, role = "bidder" } = req.body;

  try {
    // Check email already exists
    const existing = await pool.query(
      "SELECT id FROM users WHERE email = $1", [email]
    );
    if (existing.rows.length) {
      return res.status(409).json({ error: "Email already registered." });
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(password, 10);

    // Insert user
    const result = await pool.query(`
      INSERT INTO users (name, email, password, phone, role)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING id, name, email, role, created_at
    `, [name, email, hashedPassword, phone || null, role]);

    const user = result.rows[0];

    // Generate tokens
    const { accessToken, refreshToken } = generateTokens(user.id, user.role);

    // Save refresh token
    await pool.query(
      "UPDATE users SET refresh_token = $1 WHERE id = $2",
      [refreshToken, user.id]
    );

    await auditLog(user.id, "SIGNUP", { email, role }, req);

    res.status(201).json({ accessToken, refreshToken, user });

  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════
// POST /api/auth/login
// ══════════════════════════════════════════════════════════
router.post("/login", [
  body("email").isEmail().normalizeEmail(),
  body("password").notEmpty(),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ error: "Invalid email or password." });
  }

  const { email, password } = req.body;

  try {
    const result = await pool.query(
      "SELECT * FROM users WHERE email = $1", [email]
    );
    if (!result.rows.length) {
      return res.status(401).json({ error: "Invalid email or password." });
    }

    const user = result.rows[0];

    // Check account locked
    if (user.locked_until && new Date(user.locked_until) > new Date()) {
      const minutes = Math.ceil((new Date(user.locked_until) - new Date()) / 60000);
      return res.status(423).json({
        error: `Account locked. Try again in ${minutes} minute(s).`
      });
    }

    // Check account active
    if (!user.is_active) {
      return res.status(403).json({ error: "Account has been deactivated." });
    }

    // Verify password
    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      const attempts = user.failed_attempts + 1;

      if (attempts >= 5) {
        const lockUntil = new Date(Date.now() + 30 * 60 * 1000);
        await pool.query(
          "UPDATE users SET failed_attempts = $1, locked_until = $2 WHERE id = $3",
          [attempts, lockUntil, user.id]
        );
        await auditLog(user.id, "ACCOUNT_LOCKED", { attempts }, req);
        return res.status(423).json({
          error: "Too many failed attempts. Account locked for 30 minutes."
        });
      }

      await pool.query(
        "UPDATE users SET failed_attempts = $1 WHERE id = $2",
        [attempts, user.id]
      );
      return res.status(401).json({
        error: `Invalid email or password. ${5 - attempts} attempt(s) remaining.`
      });
    }

    // If 2FA is enabled — send OTP, don't issue token yet
    if (user.two_fa_enabled) {
      const otp       = Math.floor(100000 + Math.random() * 900000).toString();
      const otpExpiry = new Date(Date.now() + 10 * 60 * 1000);

      await pool.query(
        "UPDATE users SET otp = $1, otp_expiry = $2, failed_attempts = 0, locked_until = NULL WHERE id = $3",
        [otp, otpExpiry, user.id]
      );

      // Send OTP email (non-blocking)
      sendOTP(user.email, otp, user.name).catch(console.error);

      return res.json({ requiresOTP: true, userId: user.id });
    }

    // Reset failed attempts on success
    await pool.query(
      "UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = $1",
      [user.id]
    );

    // Generate tokens
    const { accessToken, refreshToken } = generateTokens(user.id, user.role);
    await pool.query(
      "UPDATE users SET refresh_token = $1 WHERE id = $2",
      [refreshToken, user.id]
    );

    await auditLog(user.id, "LOGIN", { email }, req);

    const { password: _, refresh_token: __, otp: ___, ...safeUser } = user;
    res.json({ accessToken, refreshToken, user: safeUser });

  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════
// POST /api/auth/verify-otp
// ══════════════════════════════════════════════════════════
router.post("/verify-otp", async (req, res) => {
  const { userId, otp } = req.body;
  if (!userId || !otp) {
    return res.status(400).json({ error: "userId and otp are required." });
  }

  try {
    const result = await pool.query(
      "SELECT * FROM users WHERE id = $1 AND otp = $2 AND otp_expiry > NOW()",
      [userId, otp]
    );
    if (!result.rows.length) {
      return res.status(401).json({ error: "Invalid or expired OTP." });
    }

    const user = result.rows[0];

    // Clear OTP
    await pool.query(
      "UPDATE users SET otp = NULL, otp_expiry = NULL, failed_attempts = 0 WHERE id = $1",
      [userId]
    );

    const { accessToken, refreshToken } = generateTokens(user.id, user.role);
    await pool.query(
      "UPDATE users SET refresh_token = $1 WHERE id = $2",
      [refreshToken, userId]
    );

    await auditLog(user.id, "LOGIN_2FA", {}, req);

    const { password: _, refresh_token: __, otp: ___, ...safeUser } = user;
    res.json({ accessToken, refreshToken, user: safeUser });

  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════
// POST /api/auth/refresh
// Refresh token rotation — detects token theft
// ══════════════════════════════════════════════════════════
router.post("/refresh", async (req, res) => {
  const { refreshToken } = req.body;
  if (!refreshToken) {
    return res.status(401).json({ error: "Refresh token required." });
  }

  try {
    const decoded = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET);

    // Check token matches DB
    const result = await pool.query(
      "SELECT * FROM users WHERE id = $1 AND refresh_token = $2",
      [decoded.id, refreshToken]
    );

    if (!result.rows.length) {
      // Token reuse detected — possible theft — invalidate all sessions
      await pool.query(
        "UPDATE users SET refresh_token = NULL WHERE id = $1",
        [decoded.id]
      );
      await auditLog(decoded.id, "REFRESH_TOKEN_REUSE_DETECTED", {}, req);
      return res.status(403).json({
        error: "Token reuse detected. All sessions invalidated. Please login again."
      });
    }

    const user = result.rows[0];

    // Issue new token pair
    const tokens = generateTokens(user.id, user.role);
    await pool.query(
      "UPDATE users SET refresh_token = $1 WHERE id = $2",
      [tokens.refreshToken, user.id]
    );

    res.json(tokens);

  } catch (err) {
    res.status(403).json({ error: "Invalid or expired refresh token." });
  }
});

// ══════════════════════════════════════════════════════════
// POST /api/auth/logout
// ══════════════════════════════════════════════════════════
router.post("/logout", verifyToken, async (req, res) => {
  try {
    await pool.query(
      "UPDATE users SET refresh_token = NULL WHERE id = $1",
      [req.user.id]
    );
    await auditLog(req.user.id, "LOGOUT", {}, req);
    res.json({ message: "Logged out successfully." });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════
// POST /api/auth/2fa/setup
// Generate QR code for Google Authenticator
// ══════════════════════════════════════════════════════════
router.post("/2fa/setup", verifyToken, async (req, res) => {
  try {
    const userResult = await pool.query(
      "SELECT email FROM users WHERE id = $1", [req.user.id]
    );
    const { email } = userResult.rows[0];

    const secret = speakeasy.generateSecret({
      name: `BidWave (${email})`,
      length: 20,
    });

    // Save secret (not enabled yet — user must verify first)
    await pool.query(
      "UPDATE users SET totp_secret = $1 WHERE id = $2",
      [secret.base32, req.user.id]
    );

    const qrCode = await QRCode.toDataURL(secret.otpauth_url);
    res.json({ qrCode, secret: secret.base32 });

  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════
// POST /api/auth/2fa/verify
// Verify TOTP and enable 2FA
// ══════════════════════════════════════════════════════════
router.post("/2fa/verify", verifyToken, async (req, res) => {
  const { token } = req.body;
  if (!token) return res.status(400).json({ error: "TOTP token required." });

  try {
    const result = await pool.query(
      "SELECT totp_secret FROM users WHERE id = $1", [req.user.id]
    );
    if (!result.rows[0]?.totp_secret) {
      return res.status(400).json({ error: "2FA not set up. Call /2fa/setup first." });
    }

    const verified = speakeasy.totp.verify({
      secret:   result.rows[0].totp_secret,
      encoding: "base32",
      token,
      window:   2,
    });

    if (!verified) {
      return res.status(401).json({ error: "Invalid 2FA code." });
    }

    await pool.query(
      "UPDATE users SET two_fa_enabled = true WHERE id = $1",
      [req.user.id]
    );

    await auditLog(req.user.id, "2FA_ENABLED", {}, req);
    res.json({ message: "2FA enabled successfully." });

  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
