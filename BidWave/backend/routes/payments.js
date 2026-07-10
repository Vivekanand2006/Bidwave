const express     = require("express");
const router      = express.Router();
const stripe      = require("stripe")(process.env.STRIPE_SECRET_KEY);
const pool        = require("../db");
const verifyToken = require("../middleware/auth");
const auditLog    = require("../utils/auditLog");

// ══════════════════════════════════════════════════════════
// POST /api/payments/checkout
//
// FIX: now wrapped in a transaction with SELECT ... FOR UPDATE
// on the auction row. Previously this used a plain pool.query
// with no lock — a double-click on "Pay Now" (or two browser
// tabs) could create two separate Stripe sessions and two
// "pending" payment rows before either one completed, since
// nothing blocked the second request from reading the same
// "not yet sold" auction state.
//
// The idempotency_key on the payments table still protects
// against Stripe-side duplicate charges, but it does NOT stop
// you from creating two Checkout Sessions in the first place.
// The DB-level lock below closes that gap.
// ══════════════════════════════════════════════════════════
router.post("/checkout", verifyToken, async (req, res) => {
  const { auctionId } = req.body;
  if (!auctionId) return res.status(400).json({ error: "auctionId required." });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Lock the auction row so a concurrent duplicate request
    // (double-click, two tabs) cannot also pass this check
    // before the first one finishes.
    const auctionResult = await client.query(
      "SELECT * FROM auctions WHERE id = $1 FOR UPDATE",
      [auctionId]
    );
    if (!auctionResult.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Auction not found." });
    }
    const auction = auctionResult.rows[0];

    if (auction.winner_id !== req.user.id) {
      await client.query("ROLLBACK");
      return res.status(403).json({ error: "Only the auction winner can make payment." });
    }
    if (auction.status === "sold") {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Payment already completed." });
    }

    const idempotencyKey = `auction_${auctionId}_winner_${req.user.id}`;

    // If a pending payment row already exists, reuse it instead
    // of creating a brand new Stripe session every time.
    const existingPayment = await client.query(
      "SELECT * FROM payments WHERE idempotency_key = $1",
      [idempotencyKey]
    );

    const userResult = await client.query(
      "SELECT stripe_customer_id, email, name FROM users WHERE id = $1",
      [req.user.id]
    );
    const user = userResult.rows[0];

    let stripeCustomerId = user.stripe_customer_id;
    if (!stripeCustomerId) {
      const customer = await stripe.customers.create({ email: user.email, name: user.name });
      stripeCustomerId = customer.id;
      await client.query("UPDATE users SET stripe_customer_id = $1 WHERE id = $2", [stripeCustomerId, req.user.id]);
    }

    const session = await stripe.checkout.sessions.create({
      customer:   stripeCustomerId,
      mode:       "payment",
      line_items: [{
        price_data: {
          currency:     "inr",
          product_data: { name: auction.title, description: `Winning bid for auction #${auction.id}` },
          unit_amount:  Math.round(parseFloat(auction.current_price) * 100),
        },
        quantity: 1,
      }],
      success_url: `${process.env.FRONTEND_URL}/payment/success?auctionId=${auctionId}`,
      cancel_url:  `${process.env.FRONTEND_URL}/payment/cancel?auctionId=${auctionId}`,
      metadata: { auctionId: String(auctionId), winnerId: String(req.user.id), idempotencyKey },
    }, { idempotencyKey });

    if (!existingPayment.rows.length) {
      await client.query(`
        INSERT INTO payments (auction_id, winner_id, amount, stripe_session_id, idempotency_key, status)
        VALUES ($1, $2, $3, $4, $5, 'pending')
        ON CONFLICT (idempotency_key) DO UPDATE SET stripe_session_id = $4
      `, [auctionId, req.user.id, auction.current_price, session.id, idempotencyKey]);
    } else {
      await client.query(
        "UPDATE payments SET stripe_session_id = $1 WHERE idempotency_key = $2",
        [session.id, idempotencyKey]
      );
    }

    await client.query("COMMIT");
    await auditLog(req.user.id, "PAYMENT_INITIATED", { auctionId, amount: auction.current_price }, req);

    res.json({ sessionUrl: session.url, sessionId: session.id });

  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// ══════════════════════════════════════════════════════════
// POST /api/payments/webhook
// ══════════════════════════════════════════════════════════
router.post("/webhook", async (req, res) => {
  const sig = req.headers["stripe-signature"];
  let event;

  try {
    event = stripe.webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error("Webhook signature failed:", err.message);
    return res.status(400).json({ error: `Webhook error: ${err.message}` });
  }

  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    const { auctionId, winnerId, idempotencyKey } = session.metadata;

    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      // Lock auction here too — webhook and a manual admin action
      // should never be able to race on the same auction row.
      await client.query("SELECT * FROM auctions WHERE id = $1 FOR UPDATE", [auctionId]);

      await client.query(`
        UPDATE payments
        SET status = 'paid', stripe_intent_id = $1, paid_at = NOW()
        WHERE idempotency_key = $2
      `, [session.payment_intent, idempotencyKey]);

      await client.query("UPDATE auctions SET status = 'sold' WHERE id = $1", [auctionId]);

      await client.query(`
        INSERT INTO notifications (user_id, type, title, message, data)
        VALUES ($1, 'payment_confirmed', $2, $3, $4)
      `, [
        winnerId, "Payment confirmed!",
        `Your payment for auction #${auctionId} was successful.`,
        JSON.stringify({ auction_id: auctionId }),
      ]);

      await client.query("COMMIT");
      await auditLog(winnerId, "PAYMENT_CONFIRMED", { auctionId, idempotencyKey });
    } catch (err) {
      await client.query("ROLLBACK");
      console.error("Webhook processing error:", err.message);
    } finally {
      client.release();
    }
  }

  if (event.type === "checkout.session.expired") {
    const session = event.data.object;
    const { idempotencyKey } = session.metadata;
    await pool.query("UPDATE payments SET status = 'failed' WHERE idempotency_key = $1", [idempotencyKey]);
  }

  res.json({ received: true });
});

// ══════════════════════════════════════════════════════════
// POST /api/payments/refund
// ══════════════════════════════════════════════════════════
router.post("/refund", verifyToken, async (req, res) => {
  const { paymentId, reason } = req.body;
  if (!paymentId) return res.status(400).json({ error: "paymentId required." });

  try {
    const paymentResult = await pool.query("SELECT * FROM payments WHERE id = $1", [paymentId]);
    if (!paymentResult.rows.length) return res.status(404).json({ error: "Payment not found." });
    const payment = paymentResult.rows[0];

    if (payment.status !== "paid") return res.status(400).json({ error: "Only paid payments can be refunded." });
    if (payment.refunded) return res.status(400).json({ error: "Already refunded." });

    const refund = await stripe.refunds.create({
      payment_intent: payment.stripe_intent_id,
      reason: "requested_by_customer",
    });

    await pool.query(`
      UPDATE payments SET refunded = true, refund_id = $1, refund_reason = $2, status = 'refunded'
      WHERE id = $3
    `, [refund.id, reason || "Admin refund", paymentId]);

    await pool.query("UPDATE auctions SET status = 'cancelled', winner_id = NULL WHERE id = $1", [payment.auction_id]);

    await auditLog(req.user.id, "REFUND_ISSUED", { paymentId, refundId: refund.id }, req);
    res.json({ message: "Refund issued successfully.", refundId: refund.id });
  } catch (err) {
    res.status(500).json({ error: err.message });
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
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
