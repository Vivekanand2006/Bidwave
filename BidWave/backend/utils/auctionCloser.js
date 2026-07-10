const cron     = require("node-cron");
const pool     = require("../db");
const auditLog = require("./auditLog");
const { sendAuctionWonEmail } = require("./mailer");

// ── Runs every minute — checks for expired auctions ───────
module.exports = (io) => {
  cron.schedule("* * * * *", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      // Find all active auctions that have passed end_time
      const expiredResult = await client.query(`
        SELECT a.*, u.email AS seller_email, u.name AS seller_name
        FROM   auctions a
        JOIN   users    u ON u.id = a.seller_id
        WHERE  a.status   = 'active'
          AND  a.end_time < NOW()
        FOR UPDATE SKIP LOCKED
      `);

      for (const auction of expiredResult.rows) {
        // Find the highest bid for this auction
        const highestBid = await client.query(`
          SELECT b.*, u.email, u.name
          FROM   bids b
          JOIN   users u ON u.id = b.bidder_id
          WHERE  b.auction_id = $1
          ORDER  BY b.amount DESC
          LIMIT  1
        `, [auction.id]);

        if (highestBid.rows.length === 0) {
          // No bids — close with no winner
          await client.query(
            "UPDATE auctions SET status = 'closed' WHERE id = $1",
            [auction.id]
          );
          console.log(`Auction ${auction.id} closed — no bids`);

        } else {
          const winner = highestBid.rows[0];

          // Check reserve price
          if (auction.reserve_price && winner.amount < auction.reserve_price) {
            // Reserve not met — close without winner
            await client.query(
              "UPDATE auctions SET status = 'closed' WHERE id = $1",
              [auction.id]
            );
            console.log(`Auction ${auction.id} closed — reserve not met`);

          } else {
            // Close auction with winner
            await client.query(`
              UPDATE auctions
              SET    status         = 'closed',
                     winner_id      = $1,
                     winning_bid_id = $2
              WHERE  id             = $3
            `, [winner.bidder_id, winner.id, auction.id]);

            // Mark winning bid
            await client.query(
              "UPDATE bids SET status = 'won' WHERE id = $1",
              [winner.id]
            );

            // Mark all other bids as outbid
            await client.query(`
              UPDATE bids
              SET    status = 'outbid'
              WHERE  auction_id = $1
                AND  id        != $2
            `, [auction.id, winner.id]);

            // Create payment record
            const idempotencyKey = `auction_${auction.id}_winner_${winner.bidder_id}`;
            await client.query(`
              INSERT INTO payments
                (auction_id, winner_id, amount, idempotency_key, status)
              VALUES ($1, $2, $3, $4, 'pending')
              ON CONFLICT (idempotency_key) DO NOTHING
            `, [auction.id, winner.bidder_id, winner.amount, idempotencyKey]);

            // Create notification for winner
            await client.query(`
              INSERT INTO notifications
                (user_id, type, title, message, data)
              VALUES ($1, 'auction_won', $2, $3, $4)
            `, [
              winner.bidder_id,
              `You won "${auction.title}"!`,
              `Congratulations! Your bid of ₹${winner.amount} won the auction.`,
              JSON.stringify({ auction_id: auction.id, amount: winner.amount }),
            ]);

            // Emit to Socket.io room
            io.to(`auction_${auction.id}`).emit("auction_closed", {
              auctionId:  auction.id,
              winnerId:   winner.bidder_id,
              winnerName: winner.name,
              amount:     winner.amount,
            });

            console.log(`✅ Auction ${auction.id} closed — winner: ${winner.name} (₹${winner.amount})`);

            // Send winner email (async — don't await to not block cron)
            sendAuctionWonEmail(winner.email, winner.name, auction.title, winner.amount)
              .catch(err => console.error("Winner email failed:", err.message));

            // Audit log
            await auditLog(null, "AUCTION_CLOSED", {
              auction_id: auction.id,
              winner_id:  winner.bidder_id,
              amount:     winner.amount,
            });
          }
        }
      }

      await client.query("COMMIT");

    } catch (err) {
      await client.query("ROLLBACK");
      console.error("Auction closer error:", err.message);
    } finally {
      client.release();
    }
  });

  console.log("⏰ Auction closer cron job started — running every minute");
};
