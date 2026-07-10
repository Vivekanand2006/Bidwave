import { Link } from "react-router-dom";
import Countdown from "./Countdown";

const fmt = (n) => "₹" + Number(n).toLocaleString("en-IN");

const statusStyle = {
  active:    "bg-green-100 text-green-700",
  closed:    "bg-gray-100 text-gray-600",
  sold:      "bg-blue-100 text-blue-700",
  cancelled: "bg-red-100 text-red-500",
};

export default function AuctionCard({ auction, onWatchlist, inWatchlist }) {
  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden hover:shadow-md transition-shadow">
      {/* Image */}
      <div className="relative h-44 bg-gray-100">
        {auction.image_url ? (
          <img
            src={auction.image_url}
            alt={auction.title}
            className="w-full h-full object-cover"
            onError={(e) => {
              // If the image fails to load (dead link, blocked host, etc.)
              // swap to the placeholder instead of showing a broken icon.
              e.target.style.display = "none";
              e.target.nextSibling.style.display = "flex";
            }}
          />
        ) : null}
        <div
          className="w-full h-full flex items-center justify-center text-5xl"
          style={{ display: auction.image_url ? "none" : "flex" }}
        >
          🔨
        </div>
        <span className={`absolute top-2 left-2 px-2 py-0.5 rounded-full text-xs font-semibold
          ${statusStyle[auction.status] || "bg-gray-100 text-gray-600"}`}>
          {auction.status}
        </span>
        {onWatchlist && (
          <button onClick={(e) => { e.preventDefault(); onWatchlist(auction.id, inWatchlist); }}
            className="absolute top-2 right-2 w-8 h-8 bg-white rounded-full shadow flex items-center justify-center hover:scale-110 transition-transform">
            {inWatchlist ? "❤️" : "🤍"}
          </button>
        )}
      </div>

      {/* Content */}
      <div className="p-4">
        <p className="text-xs text-blue-500 font-medium mb-1">{auction.category_name || "Other"}</p>
        <h3 className="font-bold text-gray-800 truncate">{auction.title}</h3>
        <p className="text-xs text-gray-400 mt-0.5">by {auction.seller_name}</p>

        <div className="flex justify-between items-end mt-3">
          <div>
            <p className="text-xs text-gray-400">Current bid</p>
            <p className="text-lg font-bold text-blue-700">{fmt(auction.current_price)}</p>
          </div>
          <div className="text-right">
            <p className="text-xs text-gray-400">{auction.total_bids || auction.bid_count || 0} bids</p>
          </div>
        </div>

        {auction.status === "active" && (
          <div className="mt-3">
            <Countdown endTime={auction.end_time} />
          </div>
        )}

        <Link to={`/auctions/${auction.id}`}
          className="mt-3 block w-full text-center py-2 bg-blue-600 text-white text-sm font-semibold rounded-xl hover:bg-blue-700 transition-colors">
          {auction.status === "active" ? "Place Bid →" : "View Details"}
        </Link>
      </div>
    </div>
  );
}
