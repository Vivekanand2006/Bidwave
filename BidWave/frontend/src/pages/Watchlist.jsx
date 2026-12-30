import { useState, useEffect } from "react";
import { getWatchlist, removeWatchlist } from "../api";
import { Link } from "react-router-dom";
import toast from "react-hot-toast";

const fmt = (n) => "₹" + Number(n).toLocaleString("en-IN");

export default function Watchlist() {
  const [items,   setItems]   = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    getWatchlist()
      .then(res => setItems(res.data))
      .catch(() => toast.error("Failed to load watchlist."))
      .finally(() => setLoading(false));
  }, []);

  const remove = async (auctionId) => {
    try {
      await removeWatchlist(auctionId);
      setItems(prev => prev.filter(i => i.id !== auctionId));
      toast.success("Removed from watchlist.");
    } catch {
      toast.error("Failed to remove.");
    }
  };

  if (loading) return (
    <div className="flex items-center justify-center min-h-64">
      <div className="animate-spin w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full"/>
    </div>
  );

  return (
    <div className="max-w-4xl mx-auto px-4 py-8">
      <h1 className="text-2xl font-bold text-gray-800 mb-6">❤️ Watchlist</h1>
      {items.length === 0 ? (
        <div className="text-center py-16 bg-white rounded-2xl border border-gray-100">
          <p className="text-5xl mb-3">🤍</p>
          <p className="font-medium text-gray-600">Your watchlist is empty.</p>
          <Link to="/" className="text-blue-600 text-sm hover:underline mt-2 block">Browse auctions →</Link>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {items.map(a => (
            <div key={a.id} className="bg-white rounded-2xl border border-gray-100 overflow-hidden shadow-sm hover:shadow-md transition-shadow">
              <div className="h-36 bg-gray-100 flex items-center justify-center overflow-hidden">
                {a.image_url
                  ? <img src={a.image_url} alt={a.title} className="w-full h-full object-cover" />
                  : <span className="text-4xl">🔨</span>
                }
              </div>
              <div className="p-4">
                <p className="font-bold text-gray-800 truncate">{a.title}</p>
                <p className="text-blue-700 font-bold text-lg mt-1">{fmt(a.current_price)}</p>
                <div className="flex gap-2 mt-3">
                  <Link to={`/auctions/${a.id}`}
                    className="flex-1 text-center py-2 bg-blue-600 text-white text-xs font-semibold rounded-lg hover:bg-blue-700 transition-colors">
                    Bid Now
                  </Link>
                  <button onClick={() => remove(a.id)}
                    className="px-3 py-2 bg-red-50 text-red-500 text-xs rounded-lg hover:bg-red-100 transition-colors font-semibold">
                    ✕
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
