// ══════════════════════════════════════════════════════════
// Proxy (automatic) bidding.
//
// Works out the final result of all automatic bids directly instead of
// bidding one increment at a time. Must run inside an open transaction
// that already holds the auction row lock (SELECT ... FOR UPDATE).
//
// Each bidder has a "ceiling": a manual bid is a ceiling equal to its amount,
// an auto-bid is a ceiling equal to its maximum. The highest ceiling wins and
// pays one increment above the second-highest ceiling (never above its own
// maximum). Ties go to the current leader, then to the earlier auto-bid.
// ══════════════════════════════════════════════════════════

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * @param client  pg client inside a transaction
 * @param auction locked auction row (current_price / total_bids must be up to date)
 * @returns { price, totalBids, inserted: [{ id, bidderId, bidderName, amount, placedAt }],
 *            leaderId, rivalId }
 */
async function resolveAutoBids(client, auction) {
  const inc = Number(auction.bid_increment);
  // Nobody pays more than the Buy Now price: reaching it ends the auction
  const cap = auction.buy_now_price == null ? Infinity : Number(auction.buy_now_price);
  let price = Number(auction.current_price);
  let totalBids = Number(auction.total_bids);

  const leaderRes = await client.query(`
    SELECT b.bidder_id, b.amount, u.name, u.email
    FROM   bids b JOIN users u ON u.id = b.bidder_id
    WHERE  b.auction_id = $1 AND b.status = 'active'
    ORDER  BY b.amount DESC LIMIT 1
  `, [auction.id]);
  const leader = leaderRes.rows[0] || null;

  const autoRes = await client.query(`
    SELECT ab.bidder_id, ab.max_amount, u.name, u.email
    FROM   auto_bids ab JOIN users u ON u.id = ab.bidder_id
    WHERE  ab.auction_id = $1 AND ab.is_active = true AND ab.bidder_id <> $2
    ORDER  BY ab.created_at ASC, ab.id ASC
  `, [auction.id, auction.seller_id]);

  const people = new Map();
  if (leader) {
    people.set(leader.bidder_id, {
      id: leader.bidder_id, name: leader.name, ceiling: Number(leader.amount), rank: 0, isLeader: true,
    });
  }
  autoRes.rows.forEach((r, i) => {
    const max = Math.min(Number(r.max_amount), cap);
    const existing = people.get(r.bidder_id);
    if (existing) existing.ceiling = Math.max(existing.ceiling, max); // leader with an auto-bid too
    else people.set(r.bidder_id, { id: r.bidder_id, name: r.name, ceiling: max, rank: i + 1, isLeader: false });
  });

  // Someone who cannot afford the next valid bid cannot take part
  const minNext = round2(Math.min(price + inc, cap));
  const field = [...people.values()].filter(p => p.isLeader || p.ceiling >= minNext);
  const challengers = field.filter(p => !p.isLeader);
  const leaderId = leader ? leader.bidder_id : null;

  if (!challengers.length) {
    return { price, totalBids, inserted: [], leaderId, rivalId: null, reachedBuyNow: price >= cap };
  }

  const byStrength = (a, b) => (b.ceiling - a.ceiling) || (a.rank - b.rank);
  field.sort(byStrength);
  const winner = field[0];
  // With no leader and a single auto-bidder nobody competes yet: the opening bid is the minimum bid
  const rival  = field[1] || { id: null, ceiling: price, rank: Infinity };
  const finalPrice = round2(Math.min(winner.ceiling, rival.ceiling + inc, cap));

  // Everybody currently active is now outbid
  await client.query("UPDATE bids SET status = 'outbid' WHERE auction_id = $1 AND status = 'active'", [auction.id]);

  const inserted = [];
  const insert = async (person, amount, status) => {
    const r = await client.query(`
      INSERT INTO bids (auction_id, bidder_id, amount, is_auto_bid, status)
      VALUES ($1, $2, $3, true, $4) RETURNING id, placed_at
    `, [auction.id, person.id, amount, status]);
    inserted.push({ id: r.rows[0].id, bidderId: person.id, bidderName: person.name, amount, placedAt: r.rows[0].placed_at });
    totalBids += 1;
  };

  // The runner-up bids up to their ceiling first, then the winner tops it by one increment.
  // On an exact tie only the winner's bid is recorded.
  if (rival.id && rival.ceiling > price && finalPrice !== rival.ceiling) {
    await insert(rival, round2(rival.ceiling), "outbid");
  }
  if (finalPrice > price) {
    await insert(winner, finalPrice, "active");
    price = finalPrice;
  }

  await client.query("UPDATE auctions SET current_price = $1, total_bids = $2 WHERE id = $3",
    [price, totalBids, auction.id]);

  return { price, totalBids, inserted, leaderId: winner.id, rivalId: rival.id, reachedBuyNow: price >= cap };
}

/**
 * Who needs an "you have been outbid" notice after a request?
 * Anyone who was ahead at some point in this request but is not the final leader.
 */
async function outbidNotices(client, auction, candidateIds, finalLeaderId, finalPrice, previousAmounts) {
  const ids = [...new Set(candidateIds.filter(id => id && id !== finalLeaderId))];
  if (!ids.length) return [];
  const users = await client.query("SELECT id, name, email FROM users WHERE id = ANY($1)", [ids]);
  return users.rows.map(u => ({
    userId: u.id, name: u.name, email: u.email,
    auctionId: auction.id, auctionTitle: auction.title,
    yourBid: previousAmounts[u.id] ?? null, newHighBid: finalPrice,
  }));
}

module.exports = { resolveAutoBids, outbidNotices, round2 };
