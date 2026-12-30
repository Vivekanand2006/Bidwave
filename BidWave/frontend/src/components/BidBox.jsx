import { useState, useEffect } from "react";
import { useSocket } from "../context/SocketContext";
import { useAuth }   from "../context/AuthContext";
import { placeBid, setAutoBid, buyNow } from "../api";
import toast from "react-hot-toast";

const fmt = (n) => "₹" + Number(n).toLocaleString("en-IN");

export default function BidBox({ auction, onBidPlaced, offsetMs = 0 }) {
  const { socket }   = useSocket();
  const { user }     = useAuth();

  const [currentPrice, setCurrentPrice] = useState(parseFloat(auction.current_price));
  const [totalBids,    setTotalBids]    = useState(auction.total_bids || 0);
  const [bidAmount,    setBidAmount]    = useState("");
  const [autoBidMax,   setAutoBidMax]   = useState("");
  const [loading,      setLoading]      = useState(false);
  const [showAutoBid,  setShowAutoBid]  = useState(false);
  const [lastBid,      setLastBid]      = useState(null);
  const [auctionEnded, setAuctionEnded] = useState(auction.status !== "active");

  // The page reloads the auction after you bid or when the connection comes back: take its price too
  useEffect(() => { setCurrentPrice(parseFloat(auction.current_price)); setTotalBids(auction.total_bids || 0); },
    [auction.current_price, auction.total_bids]);

  const minBid = currentPrice + parseFloat(auction.bid_increment || 1);
  const buyNowPrice = auction.buy_now_price ? parseFloat(auction.buy_now_price) : null;
  const canBuyNow   = buyNowPrice !== null && currentPrice < buyNowPrice;
  // Normal bids must stay below the Buy Now price
  const canBid      = buyNowPrice === null || minBid < buyNowPrice;
  const [buying, setBuying] = useState(false);

  // The moment the end time passes (by the SERVER's clock) bidding closes here too,
  // instead of waiting for the once-a-minute closing job.
  useEffect(() => {
    const msLeft = new Date(auction.end_time) - (Date.now() + offsetMs);
    if (msLeft <= 0) { setAuctionEnded(true); return; }
    if (msLeft > 2147483647) return;
    const t = setTimeout(() => setAuctionEnded(true), msLeft);
    return () => clearTimeout(t);
  }, [auction.end_time, offsetMs]);

  // ── Listen for real-time bid updates ──────────────────
  useEffect(() => {
    if (!socket) return;

    const handleNewBid = (data) => {
      if (data.auctionId !== auction.id) return;
      setCurrentPrice(parseFloat(data.currentPrice));
      setTotalBids(data.totalBids);
      setLastBid(data);

      // Flash notification if outbid
      if (user && data.bidderName !== user.name) {
        toast(`New bid: ${fmt(data.amount)} by ${data.bidderName}`, {
          icon: "🔨", duration: 3000,
        });
      }
    };

    const handleClosed = (data) => {
      if (data.auctionId !== auction.id) return;
      setAuctionEnded(true);
      if (user && data.winnerId === user.id) {
        toast.success("🎉 You won this auction!");
      } else if (data.winnerId) {
        toast(`Auction ended. Winner: ${data.winnerName}`, { icon: "🔨" });
      } else {
        toast("Auction ended without a winner.", { icon: "🔨" });
      }
    };

    // After a reconnect the server sends the current state: catch up on anything missed
    const handleState = (state) => {
      if (state.id !== auction.id) return;
      setCurrentPrice(parseFloat(state.current_price));
      setTotalBids(state.total_bids);
      if (state.status !== "active") setAuctionEnded(true);
    };

    // Rooms are lost whenever the connection drops, so join again on every (re)connect
    const join = () => socket.emit("join_auction", auction.id);
    if (socket.connected) join();
    socket.on("connect",        join);
    socket.on("new_bid",        handleNewBid);
    socket.on("auction_closed", handleClosed);
    socket.on("auction_state",  handleState);

    return () => {
      socket.emit("leave_auction", auction.id);
      // remove only OUR handlers (other components listen to the same events)
      socket.off("connect",        join);
      socket.off("new_bid",        handleNewBid);
      socket.off("auction_closed", handleClosed);
      socket.off("auction_state",  handleState);
    };
  }, [socket, auction.id, user]);

  // ── Place manual bid ───────────────────────────────────
  const handleBid = async () => {
    const amount = parseFloat(bidAmount);
    if (isNaN(amount) || amount < minBid) {
      toast.error(`Minimum bid is ${fmt(minBid)}`);
      return;
    }
    setLoading(true);
    try {
      const res = await placeBid({ auctionId: auction.id, amount });
      if (res.data.leading === false) {
        toast(`Bid of ${fmt(amount)} placed, but an automatic bid is higher (${fmt(res.data.currentPrice)}).`, { icon: "⚡", duration: 5000 });
      } else {
        toast.success(`Bid of ${fmt(amount)} placed!`);
      }
      setBidAmount("");
      onBidPlaced?.();
    } catch (err) {
      toast.error(err.response?.data?.error || "Bid failed.");
    } finally {
      setLoading(false);
    }
  };

  // ── Buy Now ────────────────────────────────────────────
  const handleBuyNow = async () => {
    if (!window.confirm(`Buy this item now for ${fmt(buyNowPrice)}? The auction ends immediately and you win.`)) return;
    setBuying(true);
    try {
      await buyNow({ auctionId: auction.id });
      toast.success("🎉 It's yours! Complete the payment from Won Auctions.");
      onBidPlaced?.();
    } catch (err) {
      toast.error(err.response?.data?.error || "Buy Now failed.");
      onBidPlaced?.();
    } finally {
      setBuying(false);
    }
  };

  // ── Set auto-bid ───────────────────────────────────────
  const handleAutoBid = async () => {
    const max = parseFloat(autoBidMax);
    if (isNaN(max) || max < minBid) {
      toast.error(`Auto-bid max must be at least ${fmt(minBid)}.`);
      return;
    }
    setLoading(true);
    try {
      const res = await setAutoBid({ auctionId: auction.id, maxAmount: max });
      toast.success(res.data.leading ? `Auto-bid set up to ${fmt(max)} — you are leading!` : `Auto-bid set up to ${fmt(max)}!`);
      onBidPlaced?.();
      setAutoBidMax("");
      setShowAutoBid(false);
    } catch (err) {
      toast.error(err.response?.data?.error || "Auto-bid failed.");
    } finally {
      setLoading(false);
    }
  };

  // ── Auction ended state ────────────────────────────────
  if (auctionEnded) {
    return (
      <div className="bg-gray-50 rounded-2xl p-5 text-center">
        <p className="text-3xl mb-2">🔨</p>
        <p className="font-bold text-gray-700">Auction Ended</p>
        <p className="text-sm text-gray-500 mt-1">Final price: {fmt(currentPrice)}</p>
        <p className="text-xs text-gray-400 mt-1">{totalBids} total bids</p>
      </div>
    );
  }

  // ── Not logged in ──────────────────────────────────────
  if (!user) {
    return (
      <div className="bg-blue-50 rounded-2xl p-5 text-center">
        <p className="font-semibold text-blue-700 mb-2">Want to bid?</p>
        <a href="/login" className="px-5 py-2 bg-blue-600 text-white rounded-lg text-sm font-semibold hover:bg-blue-700">
          Login to Bid
        </a>
      </div>
    );
  }

  // ── Seller cannot bid on own auction ──────────────────
  if (auction.seller_id === user.id) {
    return (
      <div className="bg-yellow-50 rounded-2xl p-4 text-center text-yellow-700 text-sm font-medium">
        You cannot bid on your own auction.
      </div>
    );
  }

  return (
    <div className="bg-white rounded-2xl border border-gray-200 p-5">
      {/* Current price */}
      <div className="mb-4">
        <p className="text-xs text-gray-400">Current highest bid</p>
        <p className="text-3xl font-bold text-blue-700">{fmt(currentPrice)}</p>
        <p className="text-xs text-gray-400 mt-1">{totalBids} bids placed</p>
      </div>

      {/* Last bid flash */}
      {lastBid && (
        <div className="bg-green-50 text-green-700 text-xs rounded-lg p-2 mb-4 flex items-center gap-2">
          🔨 <span><strong>{lastBid.bidderName}</strong> bid {fmt(lastBid.amount)}</span>
          {lastBid.isAutoBid && <span className="ml-1 bg-green-200 text-green-800 px-1.5 py-0.5 rounded text-xs">auto</span>}
        </div>
      )}

      {canBuyNow && (
        <button onClick={handleBuyNow} disabled={buying || loading}
          className="w-full mb-4 py-2.5 bg-green-600 text-white text-sm font-semibold rounded-xl hover:bg-green-700 disabled:opacity-60">
          {buying ? "Buying..." : `⚡ Buy Now for ${fmt(buyNowPrice)}`}
        </button>
      )}
      {!canBid && (
        <p className="text-xs text-gray-500 bg-gray-50 rounded-lg p-2 mb-3">
          The next bid would reach the Buy Now price, so Buy Now is the only way to win now.
        </p>
      )}

      {/* Bid input */}
      {canBid && <>
      <div className="mb-3">
        <label className="block text-sm font-medium text-gray-700 mb-1">
          Your bid (min {fmt(minBid)})
        </label>
        <div className="flex gap-2">
          <input
            type="number"
            className="flex-1 border border-gray-300 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            placeholder={`Min: ${fmt(minBid)}`}
            value={bidAmount}
            onChange={e => setBidAmount(e.target.value)}
            min={minBid}
          />
          <button
            onClick={handleBid}
            disabled={loading}
            className="px-5 py-2.5 bg-blue-600 text-white text-sm font-semibold rounded-xl hover:bg-blue-700 disabled:opacity-60">
            {loading ? "..." : "Bid"}
          </button>
        </div>
      </div>

      {/* Quick bid buttons */}
      <div className="flex gap-2 mb-4">
        {[minBid, minBid + 100, minBid + 500, minBid + 1000].filter(a => buyNowPrice === null || a < buyNowPrice).map(a => (
          <button key={a} onClick={() => setBidAmount(a)}
            className="flex-1 py-1.5 bg-gray-100 text-gray-700 text-xs rounded-lg hover:bg-blue-100 hover:text-blue-700">
            {fmt(a)}
          </button>
        ))}
      </div>

      </>}

      {/* Auto-bid toggle */}
      <button onClick={() => setShowAutoBid(p => !p)}
        className="w-full py-2 text-xs text-blue-600 font-medium hover:underline">
        {showAutoBid ? "▲ Hide" : "⚡ Set Auto-Bid"}
      </button>

      {showAutoBid && (
        <div className="mt-3 p-3 bg-blue-50 rounded-xl">
          <p className="text-xs text-blue-700 font-medium mb-2">
            Set a maximum. We bid for you, one step above the competition, and never go above it.
            {buyNowPrice !== null && ` You will never pay more than the Buy Now price (${fmt(buyNowPrice)}).`}
          </p>
          <div className="flex gap-2">
            <input
              type="number"
              className="flex-1 border border-blue-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400"
              placeholder="Your max amount"
              value={autoBidMax}
              onChange={e => setAutoBidMax(e.target.value)}
            />
            <button onClick={handleAutoBid} disabled={loading}
              className="px-4 py-2 bg-blue-600 text-white text-xs font-semibold rounded-lg hover:bg-blue-700 disabled:opacity-60">
              Set
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
