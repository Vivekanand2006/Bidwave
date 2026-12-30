const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const h = require("./helpers");

let srv, api, stripe, seller, admin;
before(async () => {
  stripe = await h.startFakeStripe(5120);
  srv = await h.startServer({ port: 5106, env: { STRIPE_API_HOST: "localhost", STRIPE_API_PORT: "5120", STRIPE_API_PROTOCOL: "http" } });
  api = h.client(srv.base);
  seller = await h.makeUser("seller"); admin = await h.makeUser("admin");
});
after(async () => { await srv.stop(); await stripe.stop(); await h.pool.end(); });

// A closed auction with a winner and a pending payment, exactly as the closer leaves it
async function wonAuction(amount = 1500) {
  const winner = await h.makeUser();
  const a = await h.makeAuction(seller.id, { start: 1000 });
  const bid = await h.pool.query("INSERT INTO bids (auction_id, bidder_id, amount, status) VALUES ($1,$2,$3,'won') RETURNING id", [a.id, winner.id, amount]);
  await h.pool.query("UPDATE auctions SET status='closed', winner_id=$1, winning_bid_id=$2, current_price=$3, total_bids=1 WHERE id=$4", [winner.id, bid.rows[0].id, amount, a.id]);
  const key = `auction_${a.id}_winner_${winner.id}`;
  await h.pool.query("INSERT INTO payments (auction_id, winner_id, amount, idempotency_key, status) VALUES ($1,$2,$3,$4,'pending')", [a.id, winner.id, amount, key]);
  return { a, winner, key };
}
const payment = async (key) => (await h.pool.query("SELECT * FROM payments WHERE idempotency_key = $1", [key])).rows[0];
const checkout = (user, auctionId) => api.post("/api/payments/checkout", { token: user.token, body: { auctionId } });
const completedEvent = (key, auctionId, over = {}) => ({
  id: "evt_" + h.uid(), object: "event", type: "checkout.session.completed",
  data: { object: { id: "cs_x", object: "checkout.session", payment_status: "paid", payment_intent: "pi_" + h.uid(),
    metadata: { auctionId: String(auctionId), idempotencyKey: key }, ...over } },
});

test("the winner can start checkout", async () => {
  const { a, winner } = await wonAuction();
  const r = await checkout(winner, a.id);
  assert.equal(r.status, 200);
  assert.match(r.body.sessionUrl, /^https:\/\/checkout\.fake\//);
});

test("only the winner can pay; others get 403, unknown auctions 404", async () => {
  const { a } = await wonAuction(); const other = await h.makeUser();
  assert.equal((await checkout(other, a.id)).status, 403);
  assert.equal((await checkout(other, 99999999)).status, 404);
  assert.equal((await api.post("/api/payments/checkout", { body: { auctionId: a.id } })).status, 401);
});

test("an auction that is still active cannot be paid for", async () => {
  const u = await h.makeUser(); const a = await h.makeAuction(seller.id);
  await h.pool.query("UPDATE auctions SET winner_id = $1 WHERE id = $2", [u.id, a.id]);   // even with a winner set by mistake
  assert.equal((await checkout(u, a.id)).status, 400);
});

test("the amount charged is the winning bid, taken from the database", async () => {
  const { a, winner, key } = await wonAuction(2345);
  await checkout(winner, a.id);
  assert.equal(Number((await payment(key)).amount), 2345);
});

test("double-click: 10 checkouts at once create ONE Stripe session and one payment row", async () => {
  const before = stripe.state.sessions;
  const { a, winner, key } = await wonAuction();
  const results = await Promise.all(Array.from({ length: 10 }, () => checkout(winner, a.id)));
  assert.ok(results.every(r => r.status === 200), results.map(r => r.status).join());
  assert.equal(new Set(results.map(r => r.body.sessionId)).size, 1);
  assert.equal(stripe.state.sessions - before, 1);
  assert.equal((await h.pool.query("SELECT count(*)::int n FROM payments WHERE auction_id = $1", [a.id])).rows[0].n, 1);
  assert.ok((await payment(key)).stripe_session_id);
});

test("the Stripe customer is created once per user", async () => {
  const { a, winner } = await wonAuction(); const b = await wonAuction();
  const before = stripe.state.customers;
  await Promise.all([checkout(winner, a.id), checkout(winner, a.id)]);
  assert.equal(stripe.state.customers - before, 1);
});

test("webhook with a bad signature is rejected (400) and changes nothing", async () => {
  const { a, key } = await wonAuction();
  const r = await h.sendWebhook(srv.base, completedEvent(key, a.id), { badSignature: true });
  assert.equal(r.status, 400);
  assert.equal((await payment(key)).status, "pending");
});

test("webhook without any signature is rejected", async () => {
  const res = await fetch(srv.base + "/api/payments/webhook", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(res.status, 400);
});

test("a signed 'payment completed' webhook marks the payment paid and the auction sold", async () => {
  const { a, winner, key } = await wonAuction();
  const r = await h.sendWebhook(srv.base, completedEvent(key, a.id));
  assert.equal(r.status, 200);
  const p = await payment(key);
  assert.equal(p.status, "paid"); assert.ok(p.paid_at); assert.ok(p.stripe_intent_id);
  assert.equal((await h.dbAuction(a.id)).status, "sold");
  const n = await h.pool.query("SELECT 1 FROM notifications WHERE user_id=$1 AND type='payment_confirmed'", [winner.id]);
  assert.equal(n.rows.length, 1);
});

test("the same webhook delivered 5 times at once changes things only once", async () => {
  const { a, winner, key } = await wonAuction();
  const ev = completedEvent(key, a.id);
  const results = await Promise.all(Array.from({ length: 5 }, () => h.sendWebhook(srv.base, ev)));
  assert.ok(results.every(r => r.status === 200));
  const n = await h.pool.query("SELECT 1 FROM notifications WHERE user_id=$1 AND type='payment_confirmed'", [winner.id]);
  assert.equal(n.rows.length, 1);
  assert.equal((await payment(key)).status, "paid");
});

test("a webhook that says the session is NOT paid does nothing", async () => {
  const { a, key } = await wonAuction();
  await h.sendWebhook(srv.base, completedEvent(key, a.id, { payment_status: "unpaid" }));
  assert.equal((await payment(key)).status, "pending");
  assert.equal((await h.dbAuction(a.id)).status, "closed");
});

test("a webhook for an unknown payment is ignored safely", async () => {
  const r = await h.sendWebhook(srv.base, completedEvent("auction_0_winner_0", 0));
  assert.equal(r.status, 200);
});

test("an already paid auction cannot be paid again", async () => {
  const { a, winner, key } = await wonAuction();
  await h.sendWebhook(srv.base, completedEvent(key, a.id));
  assert.equal((await checkout(winner, a.id)).status, 400);
});

test("an expired session marks the payment failed, and a retry gets a fresh session", async () => {
  const { a, winner, key } = await wonAuction();
  const first = await checkout(winner, a.id);
  await h.sendWebhook(srv.base, { id: "evt_" + h.uid(), object: "event", type: "checkout.session.expired",
    data: { object: { id: first.body.sessionId, metadata: { idempotencyKey: key } } } });
  assert.equal((await payment(key)).status, "failed");
  const second = await checkout(winner, a.id);
  assert.equal(second.status, 200);
  assert.notEqual(second.body.sessionId, first.body.sessionId);
  assert.equal((await payment(key)).status, "pending");
});

test("a webhook that fails to process answers 500 so Stripe will retry", async () => {
  const { a, key } = await wonAuction();
  await h.pool.query(`CREATE OR REPLACE FUNCTION test_fail_pay() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'simulated outage'; END; $$ LANGUAGE plpgsql`);
  await h.pool.query("CREATE TRIGGER test_fail_pay BEFORE UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION test_fail_pay()");
  let r;
  try { r = await h.sendWebhook(srv.base, completedEvent(key, a.id)); }
  finally { await h.pool.query("DROP TRIGGER test_fail_pay ON payments"); await h.pool.query("DROP FUNCTION test_fail_pay()"); }
  assert.equal(r.status, 500);
  assert.equal((await payment(key)).status, "pending");
  const retry = await h.sendWebhook(srv.base, completedEvent(key, a.id));   // Stripe's retry succeeds
  assert.equal(retry.status, 200);
  assert.equal((await payment(key)).status, "paid");
});

// ── Refunds ──────────────────────────────────────────────
async function paidPayment() {
  const w = await wonAuction();
  await h.sendWebhook(srv.base, completedEvent(w.key, w.a.id));
  return { ...w, payment: await payment(w.key) };
}

test("an admin can refund a paid payment; the auction is cancelled", async () => {
  const { payment: p, a } = await paidPayment();
  const r = await api.post("/api/payments/refund", { token: admin.token, body: { paymentId: p.id, reason: "item damaged" } });
  assert.equal(r.status, 200);
  const row = (await h.pool.query("SELECT * FROM payments WHERE id=$1", [p.id])).rows[0];
  assert.equal(row.status, "refunded"); assert.equal(row.refunded, true); assert.equal(row.refund_reason, "item damaged");
  const auction = await h.dbAuction(a.id);
  assert.equal(auction.status, "cancelled"); assert.equal(auction.winner_id, null);
});

test("non-admins cannot refund, even their own payment", async () => {
  const { payment: p, winner } = await paidPayment();
  assert.equal((await api.post("/api/payments/refund", { token: winner.token, body: { paymentId: p.id } })).status, 403);
  assert.equal((await api.post("/api/payments/refund", { token: seller.token, body: { paymentId: p.id } })).status, 403);
});

test("an unpaid payment cannot be refunded", async () => {
  const { key } = await wonAuction(); const p = await payment(key);
  assert.equal((await api.post("/api/payments/refund", { token: admin.token, body: { paymentId: p.id } })).status, 400);
});

test("two admins refunding at the same moment: exactly one refund reaches Stripe", async () => {
  const { payment: p } = await paidPayment();
  const admin2 = await h.makeUser("admin");
  const before = stripe.state.refunds;
  const results = await Promise.all([admin, admin2, admin, admin2].map(u => api.post("/api/payments/refund", { token: u.token, body: { paymentId: p.id } })));
  assert.equal(results.filter(r => r.status === 200).length, 1, results.map(r => r.status).join());
  assert.equal(stripe.state.refunds - before, 1);
});

test("refund input is validated", async () => {
  assert.equal((await api.post("/api/payments/refund", { token: admin.token, body: { paymentId: "abc" } })).status, 400);
  assert.equal((await api.post("/api/payments/refund", { token: admin.token, body: { paymentId: 99999999 } })).status, 404);
});
