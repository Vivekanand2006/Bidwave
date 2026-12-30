import { useState, useEffect, useCallback } from "react";
import { useParams, Link } from "react-router-dom";
import { getAuction } from "../api";
import BidBox     from "../components/BidBox";
import BidHistory from "../components/BidHistory";
import Countdown  from "../components/Countdown";
import { useSocket } from "../context/SocketContext";
import toast from "react-hot-toast";

const fmt = (n) => "₹" + Number(n).toLocaleString("en-IN");

export default function AuctionDetail() {
  const { id }     = useParams();
  const { socket } = useSocket();

  const [auction,  setAuction]  = useState(null);
  const [loading,  setLoading]  = useState(true);
  const [error,    setError]    = useState(null);
  const [viewers,  setViewers]  = useState(0);
  const [offsetMs, setOffsetMs] = useState(0);   // server clock minus this device's clock

  // ── Load auction — public route, no auth needed ──────────
  const load = useCallback((silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    getAuction(id)
      .then(res => {
        // API returns { auction, bids } OR just the auction object
        const data = res.data?.auction || res.data;
        if (res.data?.server_time) setOffsetMs(new Date(res.data.server_time) - Date.now());
        setAuction(data);
      })
      .catch((err) => {
        const msg = err.response?.data?.error || "Failed to load auction.";
        setError(msg);
        if (err.response?.status !== 404) {
          toast.error(msg);
        }
      })
      .finally(() => setLoading(false));
  }, [id]);

  useEffect(() => { load(); }, [load]);

  // ── Real-time: viewers count ──────────────────────────────
  useEffect(() => {
    if (!socket) return;
    const handler = (data) => {
      if (String(data.auctionId) === String(id)) {
        setViewers(data.viewers);
      }
    };
    socket.on("viewers_update", handler);
    return () => socket.off("viewers_update", handler);
  }, [socket, id]);

  // ── Real-time: price update ───────────────────────────────
  useEffect(() => {
    if (!socket) return;
    const handler = (data) => {
      if (String(data.auctionId) === String(id)) {
        setAuction(prev => prev ? {
          ...prev,
          current_price: data.currentPrice,
          total_bids:    data.totalBids,
        } : prev);
      }
    };
    socket.on("new_bid", handler);
    return () => socket.off("new_bid", handler);
  }, [socket, id]);

  // ── Loading state ─────────────────────────────────────────
  if (loading) return (
    <div className="max-w-6xl mx-auto px-4 py-10">
      <div className="animate-pulse space-y-4">
        <div className="h-8 bg-gray-200 rounded w-1/2" />
        <div className="h-64 bg-gray-200 rounded-2xl" />
        <div className="grid grid-cols-3 gap-4">
          <div className="h-32 bg-gray-200 rounded-2xl col-span-2" />
          <div className="h-32 bg-gray-200 rounded-2xl" />
        </div>
      </div>
    </div>
  );

  // ── Error state ───────────────────────────────────────────
  if (error || !auction) return (
    <div className="text-center py-20 text-gray-400">
      <p className="text-5xl mb-4">😕</p>
      <p className="text-lg font-medium text-gray-600">
        {error || "Auction not found."}
      </p>
      <p className="text-sm text-gray-400 mt-2">
        The auction may have been removed or the link is incorrect.
      </p>
      <div className="flex gap-3 justify-center mt-6">
        <button
          onClick={() => load()}
          className="px-5 py-2 bg-blue-600 text-white rounded-xl text-sm font-semibold hover:bg-blue-700"
        >
          🔄 Try Again
        </button>
        <Link
          to="/"
          className="px-5 py-2 bg-gray-100 text-gray-700 rounded-xl text-sm font-semibold hover:bg-gray-200"
        >
          ← Browse Auctions
        </Link>
      </div>
    </div>
  );

  return (
    <div className="max-w-6xl mx-auto px-4 py-8">
      {/* Breadcrumb */}
      <div className="text-sm text-gray-400 mb-4">
        <Link to="/" className="hover:text-blue-600">Auctions</Link>
        <span className="mx-2">›</span>
        <span className="text-gray-600 truncate">{auction.title}</span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">

        {/* ── Left: Image + Details ── */}
        <div className="lg:col-span-2 space-y-6">

          {/* Image */}
          <div className="bg-white rounded-2xl overflow-hidden border border-gray-100 shadow-sm">
            {auction.image_url ? (
              <img
                src={auction.image_url}
                alt={auction.title}
                className="w-full h-80 object-cover"
                onError={(e) => { e.target.style.display = "none"; }}
              />
            ) : (
              <div className="w-full h-80 flex items-center justify-center text-8xl bg-gray-50">
                🔨
              </div>
            )}
          </div>

          {/* Info */}
          <div className="bg-white rounded-2xl border border-gray-100 p-6 shadow-sm">
            <div className="flex items-start justify-between gap-4 mb-3">
              <div>
                {auction.category_name && (
                  <span className="text-xs text-blue-500 font-medium bg-blue-50 px-2 py-0.5 rounded-full">
                    {auction.category_name}
                  </span>
                )}
                <h1 className="text-2xl font-bold text-gray-900 mt-2">{auction.title}</h1>
                <p className="text-sm text-gray-400 mt-1">
                  by <strong className="text-gray-600">{auction.seller_name}</strong>
                  {viewers > 0 && (
                    <span className="ml-3 text-green-500">👁️ {viewers} watching live</span>
                  )}
                </p>
              </div>
              <span className={`px-3 py-1 rounded-full text-xs font-semibold whitespace-nowrap
                ${auction.status === "active"
                  ? "bg-green-100 text-green-700"
                  : auction.status === "closed" || auction.status === "sold"
                  ? "bg-gray-100 text-gray-600"
                  : "bg-red-100 text-red-500"}`}>
                {auction.status}
              </span>
            </div>

            {auction.description && (
              <p className="text-gray-600 text-sm leading-relaxed mt-4 border-t border-gray-50 pt-4">
                {auction.description}
              </p>
            )}

            {/* Stats */}
            <div className="grid grid-cols-3 gap-4 mt-6">
              {[
                { label: "Start price",  value: fmt(auction.start_price) },
                { label: "Total bids",   value: auction.total_bids || 0 },
                { label: "Total views",  value: auction.total_views || 0 },
              ].map(s => (
                <div key={s.label} className="bg-gray-50 rounded-xl p-3 text-center">
                  <p className="text-xs text-gray-400">{s.label}</p>
                  <p className="font-bold text-gray-800 mt-1">{s.value}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Bid history */}
          <BidHistory auctionId={auction.id} />
        </div>

        {/* ── Right: Bid panel ── */}
        <div className="space-y-4">

          {/* Current price */}
          <div className="bg-white rounded-2xl border border-gray-100 p-5 shadow-sm">
            <p className="text-sm text-gray-400 mb-1">Current highest bid</p>
            <p className="text-4xl font-bold text-blue-700">{fmt(auction.current_price)}</p>
            {auction.buy_now_price && (
              <p className="text-xs text-gray-400 mt-2">
                Buy now price: <strong className="text-gray-700">{fmt(auction.buy_now_price)}</strong>
              </p>
            )}
            {auction.reserve_price && (
              <p className="text-xs text-gray-400 mt-1">
                Reserve: <strong className="text-gray-700">{fmt(auction.reserve_price)}</strong>
              </p>
            )}
          </div>

          {/* Countdown */}
          {auction.status === "active" && (
            <div className="bg-white rounded-2xl border border-gray-100 p-5 shadow-sm">
              <Countdown endTime={auction.end_time} offsetMs={offsetMs} onExpire={() => load(true)} />
            </div>
          )}

          {/* Bid box */}
          <BidBox auction={auction} offsetMs={offsetMs} onBidPlaced={() => load(true)} />

          {/* Auction details */}
          <div className="bg-white rounded-2xl border border-gray-100 p-5 shadow-sm">
            <h3 className="font-bold text-gray-700 mb-3 text-sm">Auction Details</h3>
            {[
              ["Auction ID",    `#${auction.id}`],
              ["Bid increment", fmt(auction.bid_increment)],
              ["Start time",    new Date(auction.start_time).toLocaleString("en-IN")],
              ["End time",      new Date(auction.end_time).toLocaleString("en-IN")],
            ].map(([k, v]) => (
              <div key={k} className="flex justify-between py-2 border-b last:border-0 text-sm">
                <span className="text-gray-400">{k}</span>
                <span className="font-medium text-gray-700 text-right">{v}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
