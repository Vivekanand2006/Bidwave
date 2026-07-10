const pool = require("../db");

// ── Log every sensitive action ────────────────────────────
const auditLog = async (userId, action, details = {}, req = {}, entityType = null, entityId = null) => {
  try {
    await pool.query(
      `INSERT INTO audit_logs
         (user_id, action, entity_type, entity_id, details, ip_address, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        userId     || null,
        action,
        entityType || null,
        entityId   || null,
        JSON.stringify(details),
        req.ip     || req.connection?.remoteAddress || null,
        req.headers?.["user-agent"] || null,
      ]
    );
  } catch (err) {
    // Never crash the app because of a log failure
    console.error("Audit log error:", err.message);
  }
};

module.exports = auditLog;
