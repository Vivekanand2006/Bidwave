const express     = require("express");
const router      = express.Router();
const pool        = require("../db");
const verifyToken = require("../middleware/auth");
const requireRole = require("../middleware/roles");
const auditLog    = require("../utils/auditLog");
const parseId     = require("../utils/parseId");
const safeError   = require("../utils/safeError");

// STRIPE_API_HOST/PORT/PROTOCOL let the automated tests point at a local fake
// Stripe server. Leave them empty in real use.
// Stripe calls give up after 15 s (and retry safely, thanks to idempotency keys) instead of hanging for over a minute
const stripeOptions = { timeout: 15000, maxNetworkRetries: 2 };
if (process.env.STRIPE_API_HOST) {
  stripeOptions.host     = process.env.STRIPE_API_HOST;
  stripeOptions.port     = process.env.STRIPE_API_PORT || "443";
  stripeOptions.protocol = process.env.STRIPE_API_PROTOCOL || "https";
}
const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY, stripeOptions);

// ══════════════════════════════════════════════════════════
// POST /api/payments/checkout
//
// The slow Stripe calls happen OUTSIDE any database transaction, so the
// auction row is never locked (and a connection never held) while waiting
// on the network. Stripe idempotency keys make a double-click return the
// same Checkout Session; a short locked transaction records the result.
// ══════════════════════════════════════════════════════════
router.post("/checkout", verifyToken, async (req, res) => {
  const auctionId = parseId(req.body.auctionId);
  if (!auctionId) return res.status(400).json({ error: "auctionId required." });

  try {
    const found = await pool.query("SELECT * FROM auctions WHERE id = $1", [auctionId]);
    const auction = found.rows[0];
    if (!auction) return res.status(404).json({ error: "Auction not found." });
    if (auction.winner_id !== req.user.id) {
      return res.status(403).json({ error: "Only the auction winner can make payment." });
    }
    if (auction.status === "sold") return res.status(400).json({ error: "Payment already completed." });
    if (auction.status !== "closed") return res.status(400).json({ error: "This auction is not awaiting payment." });

    const baseKey = `auction_${auctionId}_winner_${req.user.id}`;
    const existing = (await pool.query("SELECT * FROM payments WHERE idempotency_key = $1", [baseKey])).rows[0];
    if (existing && existing.status === "paid") return res.status(400).json({ error: "Payment already completed." });

    // After an expired session Stripe would replay the old one for 24h, so a retry gets a new key
    const sessionKey = existing && existing.status === "failed" && existing.stripe_session_id
      ? `${baseKey}_retry_${existing.stripe_session_id}` : baseKey;

    // The price is what the winner actually bid, never a client-supplied number
    const amount = existing ? Number(existing.amount) : Number(auction.current_price);

    const user = (await pool.query("SELECT stripe_customer_id, email, name FROM users WHERE id = $1", [req.user.id])).rows[0];
    let customerId = user.stripe_customer_id;
    if (!customerId) {
      const customer = await stripe.customers.create(
        { email: user.email, name: user.name }, { idempotencyKey: `customer_${req.user.id}` });
      customerId = customer.id;
      await pool.query("UPDATE users SET stripe_customer_id = $1 WHERE id = $2 AND stripe_customer_id IS NULL",
        [customerId, req.user.id]);
    }

    const session = await stripe.checkout.sessions.create({
      customer:   customerId,
      mode:       "payment",
      line_items: [{
        price_data: {
          currency:     "inr",
          product_data: { name: auction.title, description: `Winning bid for auction #${auction.id}` },
          unit_amount:  Math.round(amount * 100),
        },
        quantity: 1,
      }],
      success_url: `${process.env.FRONTEND_URL}/payment/success?auctionId=${auctionId}`,
      cancel_url:  `${process.env.FRONTEND_URL}/payment/cancel?auctionId=${auctionId}`,
      metadata: { auctionId: String(auctionId), winnerId: String(req.user.id), idempotencyKey: baseKey },
    }, { idempotencyKey: sessionKey });

    // Short transaction: lock, re-check, record
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const locked = (await client.query("SELECT status, winner_id FROM auctions WHERE id = $1 FOR UPDATE", [auctionId])).rows[0];
      if (!locked || locked.winner_id !== req.user.id || locked.status !== "closed") {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "This auction is no longer awaiting payment." });
      }
      await client.query(`
        INSERT INTO payments (auction_id, winner_id, amount, stripe_session_id, idempotency_key, status)
        VALUES ($1, $2, $3, $4, $5, 'pending')
        ON CONFLICT (idempotency_key)
        DO UPDATE SET stripe_session_id = $4, status = 'pending'
      `, [auctionId, req.user.id, amount, session.id, baseKey]);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    auditLog(req.user.id, "PAYMENT_INITIATED", { auctionId, amount }, req);
    res.json({ sessionUrl: session.url, sessionId: session.id });

  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

// ══════════════════════════════════════════════════════════
// POST /api/payments/webhook   (raw body — see server.js)
// Safe to receive the same event many times.
// ══════════════════════════════════════════════════════════
router.post("/webhook", async (req, res) => {
  const sig = req.headers["stripe-signature"];
  let event;

  try {
    event = stripe.webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error("Webhook signature failed:", err.message);
    return res.status(400).json({ error: "Webhook signature verification failed." });
  }

  let client;
  try {
    if (event.type === "checkout.session.completed") {
      const session = event.data.object;
      if (session.payment_status !== "paid") return res.json({ received: true });

      client = await pool.connect();
      await client.query("BEGIN");

      const payment = (await client.query(
        "SELECT * FROM payments WHERE idempotency_key = $1 FOR UPDATE",
        [session.metadata?.idempotencyKey]
      )).rows[0];

      if (payment && payment.status !== "paid") {
        await client.query("SELECT id FROM auctions WHERE id = $1 FOR UPDATE", [payment.auction_id]);
        await client.query(`
          UPDATE payments SET status = 'paid', stripe_intent_id = $1, paid_at = NOW() WHERE id = $2
        `, [session.payment_intent, payment.id]);
        await client.query("UPDATE auctions SET status = 'sold' WHERE id = $1 AND status = 'closed'", [payment.auction_id]);
        await client.query(`
          INSERT INTO notifications (user_id, type, title, message, data)
          VALUES ($1, 'payment_confirmed', $2, $3, $4)
        `, [
          payment.winner_id, "Payment confirmed!",
          `Your payment for auction #${payment.auction_id} was successful.`,
          JSON.stringify({ auction_id: payment.auction_id }),
        ]);
        auditLog(payment.winner_id, "PAYMENT_CONFIRMED", { auctionId: payment.auction_id });
      }
      await client.query("COMMIT");
    }

    if (event.type === "checkout.session.expired") {
      const key = event.data.object.metadata?.idempotencyKey;
      await pool.query("UPDATE payments SET status = 'failed' WHERE idempotency_key = $1 AND status = 'pending'", [key]);
    }

    res.json({ received: true });
  } catch (err) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    console.error("Webhook processing error:", err.message);
    // A non-2xx answer makes Stripe retry later; answering 200 here would lose the payment
    res.status(500).json({ error: "Webhook processing failed." });
  } finally {
    if (client) client.release();
  }
});

// ══════════════════════════════════════════════════════════
// POST /api/payments/refund   (admin only)
// ══════════════════════════════════════════════════════════
router.post("/refund", verifyToken, requireRole("admin"), async (req, res) => {
  const paymentId = parseId(req.body.paymentId);
  const { reason } = req.body;
  if (!paymentId) return res.status(400).json({ error: "paymentId required." });

  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");

    // Lock the payment so two admins cannot refund it twice at once
    const payment = (await client.query("SELECT * FROM payments WHERE id = $1 FOR UPDATE", [paymentId])).rows[0];
    if (!payment) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Payment not found." }); }
    if (payment.status !== "paid") { await client.query("ROLLBACK"); return res.status(400).json({ error: "Only paid payments can be refunded." }); }
    if (payment.refunded) { await client.query("ROLLBACK"); return res.status(400).json({ error: "Already refunded." }); }

    const refund = await stripe.refunds.create(
      { payment_intent: payment.stripe_intent_id, reason: "requested_by_customer" },
      { idempotencyKey: `refund_${payment.id}` }
    );

    await client.query(`
      UPDATE payments SET refunded = true, refund_id = $1, refund_reason = $2, status = 'refunded' WHERE id = $3
    `, [refund.id, reason || "Admin refund", paymentId]);
    await client.query("UPDATE auctions SET status = 'cancelled', winner_id = NULL WHERE id = $1", [payment.auction_id]);
    await client.query("COMMIT");

    auditLog(req.user.id, "REFUND_ISSUED", { paymentId, refundId: refund.id }, req);
    res.json({ message: "Refund issued successfully.", refundId: refund.id });
  } catch (err) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    res.status(500).json({ error: safeError(err) });
  } finally {
    if (client) client.release();
  }
});

// ══════════════════════════════════════════════════════════
// GET /api/payments/my
// ══════════════════════════════════════════════════════════
router.get("/my", verifyToken, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT p.*, a.title AS auction_title, a.image_url
      FROM   payments p JOIN auctions a ON a.id = p.auction_id
      WHERE  p.winner_id = $1
      ORDER  BY p.created_at DESC
    `, [req.user.id]);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: safeError(err) });
  }
});

module.exports = router;
