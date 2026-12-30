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
const crypto     = require("crypto");
const safeError  = require("../utils/safeError");
const parseId    = require("../utils/parseId");

// Refresh tokens are stored as a SHA-256 hash, so a database leak does not
// hand out usable sessions.
const hashToken = (t) => crypto.createHash("sha256").update(t).digest("hex");
const MAX_SESSIONS = 10;   // devices signed in at once; the oldest is signed out first

// Every login gets its own row, so signing in on a phone does not sign out the laptop
async function createSession(userId, token, req) {
  const { exp } = jwt.decode(token);
  await pool.query(`
    INSERT INTO refresh_sessions (user_id, token_hash, user_agent, expires_at)
    VALUES ($1, $2, $3, to_timestamp($4))`,
    [userId, hashToken(token), String(req?.headers?.["user-agent"] || "").slice(0, 255), exp]);
  await pool.query("DELETE FROM refresh_sessions WHERE user_id = $1 AND expires_at < NOW()", [userId]);
  await pool.query(`
    DELETE FROM refresh_sessions WHERE user_id = $1 AND id NOT IN
      (SELECT id FROM refresh_sessions WHERE user_id = $1 ORDER BY last_used_at DESC LIMIT $2)`,
    [userId, MAX_SESSIONS]);
}

// Short-lived token proving the password step passed; only valid for the 2FA step.
const TWO_FA_SECRET = () => process.env.JWT_SECRET + ":2fa";
const MAX_ATTEMPTS  = 5;
const LOCK_MINUTES  = 30;

// Never send secrets to the browser
const publicUser = ({ password, refresh_token, otp, otp_expiry, totp_secret, ...rest }) => rest;

// ── Helper: generate tokens ───────────────────────────────
const generateTokens = (userId, role) => {
  const accessToken = jwt.sign(
    { id: userId, role },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || "15m" }
  );
  // "jti" makes every refresh token unique. Without it two tokens created in the same second
  // are identical, so two devices could end up sharing one session token.
  const refreshToken = jwt.sign(
    { id: userId, role, jti: crypto.randomUUID() },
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
  body("password").isLength({ min: 8, max: 72 }).withMessage("Password must be 8 to 72 characters"),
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

    await createSession(user.id, refreshToken, req);

    await auditLog(user.id, "SIGNUP", { email, role }, req);

    res.status(201).json({ accessToken, refreshToken, user });

  } catch (err) {
    if (err.code === "23505") { // two signups with the same email at the same moment
      return res.status(409).json({ error: "Email already registered." });
    }
    res.status(500).json({ error: safeError(err) });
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

    // A lock that has expired starts a fresh count
    if (user.locked_until && new Date(user.locked_until) <= new Date()) {
      await pool.query("UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = $1", [user.id]);
      user.failed_attempts = 0;
    }

    // Check account active
    if (!user.is_active) {
      return res.status(403).json({ error: "Account has been deactivated." });
    }

    // Verify password
    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      const attempts = user.failed_attempts + 1;

      if (attempts >= MAX_ATTEMPTS) {
        const lockUntil = new Date(Date.now() + LOCK_MINUTES * 60 * 1000);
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
        error: `Invalid email or password. ${MAX_ATTEMPTS - attempts} attempt(s) remaining.`
      });
    }

    // If 2FA is enabled, the password alone is not enough: hand back a short-lived
    // token that is only good for the authenticator-code step.
    if (user.two_fa_enabled) {
      const tempToken = jwt.sign({ id: user.id, purpose: "2fa" }, TWO_FA_SECRET(), { expiresIn: "5m" });
      return res.json({ requiresOTP: true, tempToken });
    }

    // Reset failed attempts on success
    await pool.query(
      "UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = $1",
      [user.id]
    );

    // Generate tokens
    const { accessToken, refreshToken } = generateTokens(user.id, user.role);
    await createSession(user.id, refreshToken, req);

    await auditLog(user.id, "LOGIN", { email }, req);

    res.json({ accessToken, refreshToken, user: publicUser(user) });

  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// POST /api/auth/verify-otp
// Second login step: the 6-digit code from the authenticator app.
// ══════════════════════════════════════════════════════════
router.post("/verify-otp", async (req, res) => {
  const { tempToken, otp } = req.body;
  if (!tempToken || !otp) {
    return res.status(400).json({ error: "tempToken and otp are required." });
  }

  let decoded;
  try {
    decoded = jwt.verify(tempToken, TWO_FA_SECRET());
    if (decoded.purpose !== "2fa") throw new Error("wrong purpose");
  } catch {
    return res.status(401).json({ error: "Login session expired. Please sign in again." });
  }

  try {
    const result = await pool.query("SELECT * FROM users WHERE id = $1", [decoded.id]);
    const user = result.rows[0];
    if (!user || !user.is_active || !user.totp_secret) {
      return res.status(401).json({ error: "Invalid or expired code." });
    }
    if (user.locked_until && new Date(user.locked_until) > new Date()) {
      return res.status(423).json({ error: "Account locked. Try again later." });
    }

    const ok = speakeasy.totp.verify({
      secret: user.totp_secret, encoding: "base32", token: String(otp), window: 1,
    });

    if (!ok) {
      // Wrong codes count towards the same lockout as wrong passwords
      const attempts = user.failed_attempts + 1;
      const lockUntil = attempts >= MAX_ATTEMPTS ? new Date(Date.now() + LOCK_MINUTES * 60 * 1000) : null;
      await pool.query("UPDATE users SET failed_attempts = $1, locked_until = $2 WHERE id = $3",
        [attempts, lockUntil, user.id]);
      if (lockUntil) await auditLog(user.id, "ACCOUNT_LOCKED", { attempts, step: "2fa" }, req);
      return res.status(401).json({ error: "Invalid or expired code." });
    }

    await pool.query("UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = $1", [user.id]);

    const { accessToken, refreshToken } = generateTokens(user.id, user.role);
    await createSession(user.id, refreshToken, req);
    await auditLog(user.id, "LOGIN_2FA", {}, req);

    res.json({ accessToken, refreshToken, user: publicUser(user) });

  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// POST /api/auth/refresh
// Refresh token rotation — detects token theft
// ══════════════════════════════════════════════════════════
router.post("/refresh", async (req, res) => {
  const { refreshToken } = req.body;
  if (!refreshToken || typeof refreshToken !== "string") {
    return res.status(401).json({ error: "Refresh token required." });
  }

  let decoded;
  try {
    decoded = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET);
  } catch {
    return res.status(403).json({ error: "Invalid or expired refresh token." });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const hash = hashToken(refreshToken);

    const found = await client.query(`
      SELECT s.id, s.user_id, u.role, u.is_active
      FROM   refresh_sessions s JOIN users u ON u.id = s.user_id
      WHERE  s.token_hash = $1 FOR UPDATE OF s`, [hash]);
    const session = found.rows[0];

    if (!session) {
      // An OLD token of a session that has since moved on: it was copied. End only that session.
      const reused = await client.query("DELETE FROM refresh_sessions WHERE prev_hash = $1 RETURNING user_id", [hash]);
      await client.query("COMMIT");
      if (reused.rows.length) {
        await auditLog(reused.rows[0].user_id, "REFRESH_TOKEN_REUSE_DETECTED", {}, req);
        return res.status(403).json({ error: "Token reuse detected. This session was ended. Please login again." });
      }
      return res.status(403).json({ error: "Invalid or expired refresh token." });
    }

    if (!session.is_active || session.user_id !== decoded.id) {
      await client.query("DELETE FROM refresh_sessions WHERE id = $1", [session.id]);
      await client.query("COMMIT");
      return res.status(403).json({ error: "Invalid or expired refresh token." });
    }

    const tokens = generateTokens(session.user_id, session.role);
    await client.query(`
      UPDATE refresh_sessions
      SET token_hash = $1, prev_hash = $2, last_used_at = NOW(), expires_at = to_timestamp($3)
      WHERE id = $4`, [hashToken(tokens.refreshToken), hash, jwt.decode(tokens.refreshToken).exp, session.id]);
    await client.query("COMMIT");

    res.json(tokens);
  } catch (err) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    // A database problem is NOT "bad token": answering 403 here would sign users out during an outage
    res.status(500).json({ error: safeError(err) });
  } finally {
    if (client) client.release();
  }
});

// ══════════════════════════════════════════════════════════
// POST /api/auth/logout — ends this device's session
// (send the refreshToken; without it every session of the user is ended)
// ══════════════════════════════════════════════════════════
router.post("/logout", verifyToken, async (req, res) => {
  const { refreshToken } = req.body || {};
  try {
    if (refreshToken && typeof refreshToken === "string") {
      await pool.query("DELETE FROM refresh_sessions WHERE user_id = $1 AND (token_hash = $2 OR prev_hash = $2)",
        [req.user.id, hashToken(refreshToken)]);
    } else {
      await pool.query("DELETE FROM refresh_sessions WHERE user_id = $1", [req.user.id]);
    }
    await auditLog(req.user.id, "LOGOUT", {}, req);
    res.json({ message: "Logged out successfully." });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// Signed-in devices
// ══════════════════════════════════════════════════════════
router.get("/sessions", verifyToken, async (req, res) => {
  try {
    const r = await pool.query(`
      SELECT id, user_agent, created_at, last_used_at FROM refresh_sessions
      WHERE user_id = $1 AND expires_at > NOW() ORDER BY last_used_at DESC`, [req.user.id]);
    res.json(r.rows);
  } catch (err) { res.status(500).json({ error: safeError(err) }); }
});

router.delete("/sessions/:id", verifyToken, async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid session id." });
  try {
    const r = await pool.query("DELETE FROM refresh_sessions WHERE id = $1 AND user_id = $2", [id, req.user.id]);
    if (!r.rowCount) return res.status(404).json({ error: "Session not found." });
    await auditLog(req.user.id, "SESSION_REVOKED", { sessionId: id }, req);
    res.json({ message: "Device signed out." });
  } catch (err) { res.status(500).json({ error: safeError(err) }); }
});

router.post("/logout-all", verifyToken, async (req, res) => {
  try {
    await pool.query("DELETE FROM refresh_sessions WHERE user_id = $1", [req.user.id]);
    await auditLog(req.user.id, "LOGOUT_ALL", {}, req);
    res.json({ message: "Signed out everywhere." });
  } catch (err) { res.status(500).json({ error: safeError(err) }); }
});

async function checkCode(userId, secret, code, req, step) {
  const ok = !!code && speakeasy.totp.verify({ secret, encoding: "base32", token: String(code), window: 1 });
  if (ok) {
    await pool.query("UPDATE users SET failed_attempts = 0 WHERE id = $1", [userId]);
    return true;
  }
  const r = await pool.query(`
    UPDATE users SET failed_attempts = failed_attempts + 1,
      locked_until = CASE WHEN failed_attempts + 1 >= $2 THEN NOW() + ($3 || ' minutes')::interval ELSE locked_until END
    WHERE id = $1 RETURNING failed_attempts`, [userId, MAX_ATTEMPTS, String(LOCK_MINUTES)]);
  if (r.rows[0].failed_attempts >= MAX_ATTEMPTS) await auditLog(userId, "ACCOUNT_LOCKED", { step }, req);
  return false;
}

const isLocked = (u) => u.locked_until && new Date(u.locked_until) > new Date();

// ══════════════════════════════════════════════════════════
// POST /api/auth/2fa/setup
// Generate a QR code for an authenticator app (Google Authenticator, Authy…)
// ══════════════════════════════════════════════════════════
router.post("/2fa/setup", verifyToken, async (req, res) => {
  try {
    const { rows } = await pool.query("SELECT email, two_fa_enabled FROM users WHERE id = $1", [req.user.id]);
    if (rows[0].two_fa_enabled) {
      // Replacing the secret of an active 2FA would lock the user out of their own account
      return res.status(400).json({ error: "2FA is already enabled. Disable it first to set it up again." });
    }
    const secret = speakeasy.generateSecret({ name: `BidWave (${rows[0].email})`, length: 20 });
    // Saved but not active until the user proves they can produce a code
    await pool.query("UPDATE users SET totp_secret = $1 WHERE id = $2", [secret.base32, req.user.id]);
    const qrCode = await QRCode.toDataURL(secret.otpauth_url);
    res.json({ qrCode, secret: secret.base32 });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// POST /api/auth/2fa/verify — confirm the first code and turn 2FA on
// ══════════════════════════════════════════════════════════
router.post("/2fa/verify", verifyToken, async (req, res) => {
  const { token } = req.body;
  if (!token) return res.status(400).json({ error: "TOTP token required." });

  try {
    const user = (await pool.query("SELECT totp_secret, locked_until FROM users WHERE id = $1", [req.user.id])).rows[0];
    if (!user?.totp_secret) return res.status(400).json({ error: "2FA not set up. Call /2fa/setup first." });
    if (isLocked(user)) return res.status(423).json({ error: "Too many wrong codes. Try again later." });

    if (!(await checkCode(req.user.id, user.totp_secret, token, req, "2fa_enable"))) {
      return res.status(401).json({ error: "Invalid 2FA code." });
    }
    await pool.query("UPDATE users SET two_fa_enabled = true WHERE id = $1", [req.user.id]);
    await auditLog(req.user.id, "2FA_ENABLED", {}, req);
    res.json({ message: "2FA enabled successfully." });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// POST /api/auth/2fa/disable — needs the password AND a current code
// ══════════════════════════════════════════════════════════
router.post("/2fa/disable", verifyToken, async (req, res) => {
  const { password, token } = req.body;
  if (!password || !token) return res.status(400).json({ error: "Password and 2FA code are required." });

  try {
    const user = (await pool.query("SELECT * FROM users WHERE id = $1", [req.user.id])).rows[0];
    if (!user.two_fa_enabled) return res.status(400).json({ error: "2FA is not enabled." });
    if (isLocked(user)) return res.status(423).json({ error: "Too many wrong attempts. Try again later." });

    const passwordOk = await bcrypt.compare(String(password), user.password);
    const codeOk = passwordOk && await checkCode(user.id, user.totp_secret, token, req, "2fa_disable");
    if (!passwordOk) {
      await checkCode(user.id, user.totp_secret, null, req, "2fa_disable");   // counts as a failed attempt
      return res.status(401).json({ error: "Wrong password or code." });
    }
    if (!codeOk) return res.status(401).json({ error: "Wrong password or code." });

    await pool.query("UPDATE users SET two_fa_enabled = false, totp_secret = NULL WHERE id = $1", [user.id]);
    await auditLog(user.id, "2FA_DISABLED", {}, req);
    res.json({ message: "2FA disabled." });
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

module.exports = router;
