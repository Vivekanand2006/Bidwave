import { useState, useEffect, useCallback } from "react";
import {
  getAuctions, getCategories,
  addWatchlist, removeWatchlist, getWatchlist
} from "../api";
import AuctionCard from "../components/AuctionCard";
import { useAuth } from "../context/AuthContext";
import toast from "react-hot-toast";

export default function Home() {
  const { user }  = useAuth();

  const [auctions,   setAuctions]   = useState([]);
  const [categories, setCategories] = useState([]);
  const [watchlist,  setWatchlist]  = useState([]);
  const [loading,    setLoading]    = useState(true);
  const [search,     setSearch]     = useState("");
  const [query,      setQuery]      = useState("");   // the search text actually sent to the server
  const [category,   setCategory]   = useState("");
  const [sort,       setSort]       = useState("end_time");
  const [page,       setPage]       = useState(1);
  const [pagination, setPagination] = useState({});

  const load = useCallback(() => {
    setLoading(true);
    getAuctions({ search: query, category, sort, page, limit: 12 })
      .then(res => {
        setAuctions(res.data.auctions || []);
        setPagination(res.data.pagination || {});
      })
      .catch(() => toast.error("Failed to load auctions."))
      .finally(() => setLoading(false));
  }, [query, category, sort, page]);

  // One request after 350 ms of silence instead of one per key press
  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 350);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    getCategories().then(res => setCategories(res.data)).catch(() => {});
  }, []);

  useEffect(() => {
    if (user) {
      getWatchlist()
        .then(res => setWatchlist(res.data.map(a => a.id)))
        .catch(() => {});
    } else {
      setWatchlist([]);
    }
  }, [user]);

  const handleWatchlist = async (auctionId, inList) => {
    if (!user) { toast.error("Please login to use watchlist."); return; }
    try {
      if (inList) {
        await removeWatchlist(auctionId);
        setWatchlist(prev => prev.filter(id => id !== auctionId));
        toast.success("Removed from watchlist.");
      } else {
        await addWatchlist(auctionId);
        setWatchlist(prev => [...prev, auctionId]);
        toast.success("Added to watchlist! ❤️");
      }
    } catch { toast.error("Failed to update watchlist."); }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 py-8">

      {/* Hero */}
      <div className="bg-gradient-to-br from-blue-700 to-indigo-800 rounded-3xl p-8 mb-8 text-white">
        <h1 className="text-3xl font-bold mb-2">🔨 BidWave</h1>
        <p className="text-blue-200 mb-6">Real-time auctions. Bid. Win. Own.</p>
        <div className="relative max-w-lg">
          <input
            className="w-full px-4 py-3 rounded-xl text-gray-800 text-sm focus:outline-none pr-10"
            placeholder="Search auctions..."
            value={search}
            onChange={e => { setSearch(e.target.value); setPage(1); }}
          />
          <span className="absolute right-3 top-3 text-gray-400">🔍</span>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-3 mb-6 items-center">
        <div className="flex gap-2 flex-wrap">
          {/* All button */}
          <button
            onClick={() => { setCategory(""); setPage(1); }}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-all
              ${category === ""
                ? "bg-blue-600 text-white"
                : "bg-white text-gray-600 border border-gray-200 hover:border-blue-300"}`}>
            All
          </button>
          {/* Category buttons */}
          {categories.map(c => (
            <button key={c.id}
              onClick={() => { setCategory(c.slug); setPage(1); }}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-all
                ${category === c.slug
                  ? "bg-blue-600 text-white"
                  : "bg-white text-gray-600 border border-gray-200 hover:border-blue-300"}`}>
              {c.name}
            </button>
          ))}
        </div>

        {/* Sort */}
        <div className="ml-auto">
          <select
            className="border border-gray-200 rounded-lg px-3 py-1.5 text-sm text-gray-600 focus:outline-none bg-white"
            value={sort}
            onChange={e => { setSort(e.target.value); setPage(1); }}>
            <option value="end_time">Ending Soon</option>
            <option value="current_price">Lowest Price</option>
            <option value="total_bids">Most Bids</option>
            <option value="created_at">Newest</option>
          </select>
        </div>
      </div>

      {/* Results count */}
      {!loading && (
        <p className="text-sm text-gray-400 mb-4">
          {pagination.total || 0} auction{pagination.total !== 1 ? "s" : ""} found
        </p>
      )}

      {/* Grid */}
      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
          {Array(8).fill(0).map((_, i) => (
            <div key={i} className="animate-pulse bg-white rounded-2xl h-72 border border-gray-100" />
          ))}
        </div>
      ) : auctions.length === 0 ? (
        <div className="text-center py-20 text-gray-400 bg-white rounded-2xl border border-gray-100">
          <p className="text-5xl mb-4">🔍</p>
          <p className="text-lg font-medium text-gray-600">No auctions found.</p>
          <p className="text-sm mt-1">Try a different search or category.</p>
          {(search || category) && (
            <button
              onClick={() => { setSearch(""); setCategory(""); setPage(1); }}
              className="mt-4 px-4 py-2 bg-blue-600 text-white rounded-xl text-sm font-semibold hover:bg-blue-700">
              Clear filters
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
          {auctions.map(a => (
            <AuctionCard
              key={a.id}
              auction={a}
              onWatchlist={handleWatchlist}
              inWatchlist={watchlist.includes(a.id)}
            />
          ))}
        </div>
      )}

      {/* Pagination */}
      {pagination.totalPages > 1 && (
        <div className="flex justify-center gap-2 mt-8">
          <button
            onClick={() => setPage(p => Math.max(1, p - 1))}
            disabled={page === 1}
            className="px-3 py-2 rounded-lg text-sm bg-white border border-gray-200 text-gray-600 hover:border-blue-300 disabled:opacity-40">
            ←
          </button>
          {Array(pagination.totalPages).fill(0).map((_, i) => (
            <button key={i} onClick={() => setPage(i + 1)}
              className={`w-9 h-9 rounded-lg text-sm font-semibold transition-all
                ${page === i + 1
                  ? "bg-blue-600 text-white"
                  : "bg-white text-gray-600 border border-gray-200 hover:border-blue-300"}`}>
              {i + 1}
            </button>
          ))}
          <button
            onClick={() => setPage(p => Math.min(pagination.totalPages, p + 1))}
            disabled={page === pagination.totalPages}
            className="px-3 py-2 rounded-lg text-sm bg-white border border-gray-200 text-gray-600 hover:border-blue-300 disabled:opacity-40">
            →
          </button>
        </div>
      )}
    </div>
  );
}
