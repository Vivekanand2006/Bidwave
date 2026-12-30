import { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { getMyBids, getWonAuctions, getMyAuctions, getWatchlist } from "../api";
import toast from "react-hot-toast";

const fmt = (n) => "₹" + Number(n).toLocaleString("en-IN");

export default function Dashboard() {
  const { user }  = useAuth();
  const [bids,       setBids]       = useState([]);
  const [won,        setWon]        = useState([]);
  const [myAuctions, setMyAuctions] = useState([]);
  const [watchCount, setWatchCount] = useState(0);
  const [loading,    setLoading]    = useState(true);

  useEffect(() => {
    const calls = [
      getMyBids().then(r => setBids(r.data)).catch(() => {}),
      getWonAuctions().then(r => setWon(r.data)).catch(() => {}),
      getWatchlist().then(r => setWatchCount(r.data.length)).catch(() => {}),
    ];
    if (user?.role === "seller" || user?.role === "admin") {
      calls.push(getMyAuctions().then(r => setMyAuctions(r.data)).catch(() => {}));
    }
    Promise.all(calls).finally(() => setLoading(false));
  }, [user]);

  // "active" means you are leading an auction that is still running
  const activeBids  = bids.filter(b => b.status === "active" && b.auction_status === "active").length;
  const pendingPay  = won.filter(w => w.payment_status !== "paid" && w.payment_status !== "refunded").length;
  const pendingAuctions = myAuctions.filter(a => a.status === "pending_approval").length;

  if (loading) return (
    <div className="flex items-center justify-center min-h-64">
      <div className="animate-spin w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full"/>
    </div>
  );

  return (
    <div className="max-w-6xl mx-auto px-4 py-8">
      <h1 className="text-2xl font-bold text-gray-800 mb-1">
        Welcome, {user?.name?.split(" ")[0]}! 👋
      </h1>
      <p className="text-gray-400 text-sm mb-6">
        Role: <span className="capitalize font-medium text-blue-600">{user?.role}</span>
      </p>

      {/* Pending approval notice for sellers */}
      {pendingAuctions > 0 && (
        <div className="mb-6 p-4 bg-amber-50 border border-amber-200 rounded-2xl flex items-center gap-3">
          <span className="text-2xl">⏳</span>
          <div>
            <p className="font-semibold text-amber-800">
              {pendingAuctions} auction{pendingAuctions !== 1 ? "s" : ""} pending admin approval
            </p>
            <p className="text-sm text-amber-600">You'll be notified once approved and live.</p>
          </div>
        </div>
      )}

      {/* Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        {[
          { label: "Active Bids",     value: activeBids,         color: "bg-blue-600",   icon: "🔨", to: "/my-bids" },
          { label: "Auctions Won",    value: won.length,         color: "bg-green-600",  icon: "🏆", to: "/won" },
          { label: "Pending Payment", value: pendingPay,         color: "bg-orange-500", icon: "💳", to: "/won" },
          user?.role !== "bidder"
            ? { label: "My Listings",   value: myAuctions.length, color: "bg-purple-600", icon: "📋", to: "/create-auction" }
            : { label: "Watchlist",     value: watchCount,                 color: "bg-indigo-600", icon: "❤️", to: "/watchlist" },
        ].map(s => (
          <Link key={s.label} to={s.to}
            className={`${s.color} text-white rounded-2xl p-5 shadow hover:opacity-90 transition-opacity`}>
            <div className="text-2xl mb-2">{s.icon}</div>
            <p className="text-xs opacity-80">{s.label}</p>
            <p className="text-2xl font-bold mt-1">{s.value}</p>
          </Link>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Recent bids */}
        <div className="bg-white rounded-2xl border border-gray-100 p-5 shadow-sm">
          <h3 className="font-bold text-gray-800 mb-4">Recent Bids</h3>
          {bids.length === 0 ? (
            <div className="text-center py-8">
              <p className="text-gray-400 text-sm">No bids placed yet.</p>
              <Link to="/" className="text-blue-600 text-sm hover:underline mt-1 block">Browse auctions →</Link>
            </div>
          ) : (
            <>
              {bids.slice(0, 5).map(b => (
                <div key={b.id} className="flex justify-between py-2.5 border-b last:border-0 text-sm items-center">
                  <div className="min-w-0 flex-1 mr-3">
                    <Link to={`/auctions/${b.auction_id}`}
                      className="font-medium text-gray-800 truncate block hover:text-blue-600">
                      {b.auction_title}
                    </Link>
                    <p className="text-xs text-gray-400 capitalize">{b.auction_status}</p>
                  </div>
                  <div className="text-right flex-shrink-0">
                    <p className="font-bold text-blue-700">{fmt(b.amount)}</p>
                    <p className={`text-xs capitalize font-medium
                      ${b.status === "active"   ? "text-green-500"  :
                        b.status === "won"       ? "text-purple-500" :
                        b.status === "outbid"    ? "text-red-400"    : "text-gray-400"}`}>
                      {b.status}
                    </p>
                  </div>
                </div>
              ))}
              <Link to="/my-bids" className="text-blue-600 text-xs hover:underline mt-3 block font-medium">
                View all bids →
              </Link>
            </>
          )}
        </div>

        {/* Won auctions */}
        <div className="bg-white rounded-2xl border border-gray-100 p-5 shadow-sm">
          <h3 className="font-bold text-gray-800 mb-4">Won Auctions</h3>
          {won.length === 0 ? (
            <div className="text-center py-8">
              <p className="text-gray-400 text-sm">No auctions won yet.</p>
              <Link to="/" className="text-blue-600 text-sm hover:underline mt-1 block">Start bidding →</Link>
            </div>
          ) : (
            <>
              {won.slice(0, 5).map(w => (
                <div key={w.id} className="flex justify-between py-2.5 border-b last:border-0 text-sm items-center">
                  <p className="font-medium text-gray-800 truncate max-w-[180px]">{w.title}</p>
                  <div className="text-right flex-shrink-0 ml-3">
                    <p className="font-bold text-green-600">{fmt(w.current_price)}</p>
                    <p className={`text-xs capitalize font-medium
                      ${w.payment_status === "paid" ? "text-green-500" : "text-orange-400"}`}>
                      {w.payment_status || "pending payment"}
                    </p>
                  </div>
                </div>
              ))}
              <Link to="/won" className="text-blue-600 text-xs hover:underline mt-3 block font-medium">
                View all →
              </Link>
            </>
          )}
        </div>

        {/* Seller listings */}
        {(user?.role === "seller" || user?.role === "admin") && myAuctions.length > 0 && (
          <div className="bg-white rounded-2xl border border-gray-100 p-5 shadow-sm lg:col-span-2">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-bold text-gray-800">My Listings</h3>
              <Link to="/create-auction"
                className="text-xs px-3 py-1.5 bg-blue-600 text-white rounded-lg hover:bg-blue-700 font-semibold">
                + New Auction
              </Link>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-gray-400 text-xs uppercase border-b">
                    <th className="pb-2 text-left">Title</th>
                    <th className="pb-2 text-right">Price</th>
                    <th className="pb-2 text-center">Bids</th>
                    <th className="pb-2 text-center">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {myAuctions.slice(0, 6).map(a => (
                    <tr key={a.id} className="border-b last:border-0 hover:bg-gray-50">
                      <td className="py-2">
                        <Link to={`/auctions/${a.id}`}
                          className="font-medium text-gray-800 hover:text-blue-600 truncate block max-w-xs">
                          {a.title}
                        </Link>
                      </td>
                      <td className="py-2 text-right font-bold text-blue-700">{fmt(a.current_price)}</td>
                      <td className="py-2 text-center text-gray-600">{a.bid_count || 0}</td>
                      <td className="py-2 text-center">
                        <span className={`px-2 py-0.5 rounded-full text-xs font-semibold capitalize
                          ${a.status === "active"           ? "bg-green-100 text-green-700"  :
                            a.status === "pending_approval" ? "bg-yellow-100 text-yellow-700" :
                            a.status === "sold"             ? "bg-blue-100 text-blue-700"    :
                            "bg-gray-100 text-gray-600"}`}>
                          {a.status.replace("_", " ")}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
