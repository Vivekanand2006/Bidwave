const cron     = require("node-cron");
const pool     = require("../db");
const auditLog = require("./auditLog");
const { sendAuctionWonEmail } = require("./mailer");

// ── Decide the result of an auction (runs inside a transaction that already
//    holds the lock on the auction row) ──────────────────
// Used by the scheduler below and by Buy Now, so both end an auction in exactly the same way.
async function finalizeAuction(client, auction) {
  const top = await client.query(`
    SELECT b.*, u.email, u.name
    FROM   bids b JOIN users u ON u.id = b.bidder_id
    WHERE  b.auction_id = $1
    ORDER  BY b.amount DESC, b.id ASC
    LIMIT  1
  `, [auction.id]);

  const result = { auctionId: auction.id, title: auction.title, winner: null, reason: null };

  if (!top.rows.length) {
    await client.query("UPDATE auctions SET status = 'closed' WHERE id = $1", [auction.id]);
    result.reason = "no_bids";
    return result;
  }

  const winner = top.rows[0];
  // NUMERIC columns come back from pg as strings, so compare as numbers
  // (as text, "9000.00" < "10000.00" is false).
  const reserve = auction.reserve_price === null ? null : Number(auction.reserve_price);
  if (reserve !== null && Number(winner.amount) < reserve) {
    await client.query("UPDATE auctions SET status = 'closed' WHERE id = $1", [auction.id]);
    result.reason = "reserve_not_met";
    return result;
  }

  await client.query(`
    UPDATE auctions SET status = 'closed', winner_id = $1, winning_bid_id = $2 WHERE id = $3
  `, [winner.bidder_id, winner.id, auction.id]);
  await client.query("UPDATE bids SET status = 'won' WHERE id = $1", [winner.id]);
  await client.query("UPDATE bids SET status = 'outbid' WHERE auction_id = $1 AND id != $2", [auction.id, winner.id]);

  await client.query(`
    INSERT INTO payments (auction_id, winner_id, amount, idempotency_key, status)
    VALUES ($1, $2, $3, $4, 'pending')
    ON CONFLICT (idempotency_key) DO NOTHING
  `, [auction.id, winner.bidder_id, winner.amount, `auction_${auction.id}_winner_${winner.bidder_id}`]);

  await client.query(`
    INSERT INTO notifications (user_id, type, title, message, data)
    VALUES ($1, 'auction_won', $2, $3, $4)
  `, [
    winner.bidder_id,
    `You won "${auction.title.slice(0, 150)}"!`,   // the column holds 200 characters
    `Congratulations! Your bid of ₹${winner.amount} won the auction.`,
    JSON.stringify({ auction_id: auction.id, amount: winner.amount }),
  ]);
  result.winner = winner;
  return result;
}

// ── Close one expired auction in its own transaction ──────
// Returns what must be announced AFTER the commit (or null if it was
// skipped because another process or a bid currently holds the row).
async function closeOne(auctionId) {
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");

    // SKIP LOCKED: a bid being placed (or another server instance closing this
    // auction) holds the lock, so we leave it for the next run.
    // Locks only the auction row, not the seller's user row.
    const locked = await client.query(`
      SELECT * FROM auctions
      WHERE  id = $1 AND status = 'active' AND end_time < NOW()
      FOR UPDATE SKIP LOCKED
    `, [auctionId]);
    if (!locked.rows.length) {
      await client.query("ROLLBACK");
      return null;
    }

    const result = await finalizeAuction(client, locked.rows[0]);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    console.error(`Auction closer error (auction ${auctionId}):`, err.message);
    return null;
  } finally {
    if (client) client.release();
  }
}

// ── Tell everyone, but only AFTER the commit ──────────────
function announce(result, io) {
  const w = result.winner;
  io?.to(`auction_${result.auctionId}`).emit("auction_closed", {
    auctionId:  result.auctionId,
    winnerId:   w ? w.bidder_id : null,
    winnerName: w ? w.name : null,
    amount:     w ? w.amount : null,
    reason:     result.reason,
  });
  if (w) {
    io?.to(`user_${w.bidder_id}`).emit("auction_won", { auctionId: result.auctionId, amount: w.amount });
    sendAuctionWonEmail(w.email, w.name, result.title, w.amount)
      .catch(err => console.error("Winner email failed:", err.message));
    auditLog(null, "AUCTION_CLOSED", { auction_id: result.auctionId, winner_id: w.bidder_id, amount: w.amount });
  } else {
    auditLog(null, "AUCTION_CLOSED_NO_WINNER", { auction_id: result.auctionId, reason: result.reason });
  }
}

// ── Find expired auctions and close each one ──────────────
let running = false;
async function closeExpiredAuctions(io) {
  if (running) return [];          // never overlap with a previous run
  running = true;
  const closed = [];
  try {
    const due = await pool.query("SELECT id FROM auctions WHERE status = 'active' AND end_time < NOW()");
    for (const row of due.rows) {
      const result = await closeOne(row.id);
      if (!result) continue;
      closed.push(result);
      announce(result, io);
    }
  } catch (err) {
    console.error("Auction closer error:", err.message);
  } finally {
    running = false;
  }
  return closed;
}

// ── Runs every minute ─────────────────────────────────────
module.exports = (io) => {
  cron.schedule("* * * * *", () => { closeExpiredAuctions(io); });
  console.log("⏰ Auction closer cron job started — running every minute");
};
module.exports.closeExpiredAuctions = closeExpiredAuctions;
module.exports.finalizeAuction = finalizeAuction;
module.exports.announce = announce;
