import { useState, useEffect } from "react";
import { getMyBids } from "../api";
import { Link } from "react-router-dom";
import toast from "react-hot-toast";

const fmt = (n) => "₹" + Number(n).toLocaleString("en-IN");

export default function MyBids() {
  const [bids,    setBids]    = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter,  setFilter]  = useState("all");

  useEffect(() => {
    getMyBids()
      .then(res => setBids(res.data))
      .catch(() => toast.error("Failed to load bids."))
      .finally(() => setLoading(false));
  }, []);

  const filtered = filter === "all" ? bids : bids.filter(b => b.status === filter);

  const statusColor = {
    active:   "text-green-600",
    outbid:   "text-red-500",
    won:      "text-purple-600",
    refunded: "text-gray-400",
  };

  return (
    <div className="max-w-4xl mx-auto px-4 py-8">
      <h1 className="text-2xl font-bold text-gray-800 mb-6">My Bids</h1>
      <div className="flex gap-2 mb-4 flex-wrap">
        {["all", "active", "outbid", "won"].map(f => (
          <button key={f} onClick={() => setFilter(f)}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold capitalize transition-all
              ${filter === f ? "bg-blue-600 text-white" : "bg-white border border-gray-200 text-gray-600 hover:border-blue-300"}`}>
            {f}
          </button>
        ))}
      </div>
      {loading ? (
        <div className="flex items-center justify-center min-h-40">
          <div className="animate-spin w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full"/>
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-gray-100 overflow-hidden shadow-sm">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-gray-50 text-gray-500 text-xs uppercase">
                <th className="p-3 text-left">Auction</th>
                <th className="p-3 text-right">Your Bid</th>
                <th className="p-3 text-right">Current Price</th>
                <th className="p-3 text-center">Status</th>
                <th className="p-3 text-center">Action</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(b => (
                <tr key={b.id} className="border-t hover:bg-gray-50 transition-colors">
                  <td className="p-3 font-medium text-gray-800 max-w-xs">
                    <p className="truncate">{b.auction_title}</p>
                    <p className="text-xs text-gray-400 capitalize">{b.auction_status}</p>
                  </td>
                  <td className="p-3 text-right font-bold text-blue-700">{fmt(b.amount)}</td>
                  <td className="p-3 text-right text-gray-600">{fmt(b.current_price)}</td>
                  <td className="p-3 text-center">
                    <span className={`text-xs font-semibold capitalize ${statusColor[b.status] || "text-gray-500"}`}>
                      {b.status}
                    </span>
                  </td>
                  <td className="p-3 text-center">
                    <Link to={`/auctions/${b.auction_id}`}
                      className="text-xs text-blue-600 hover:underline font-medium">
                      View →
                    </Link>
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={5} className="p-8 text-center text-gray-400">No bids found.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
