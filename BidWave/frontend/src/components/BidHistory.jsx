import { useState, useEffect } from "react";
import { useSocket } from "../context/SocketContext";
import { getAuctionBids } from "../api";
import { formatDistanceToNow } from "date-fns";

const fmt = (n) => "₹" + Number(n).toLocaleString("en-IN");

export default function BidHistory({ auctionId }) {
  const { socket }  = useSocket();
  const [bids, setBids] = useState([]);

  const loadBids = () => getAuctionBids(auctionId).then(res => setBids(res.data)).catch(() => {});
  useEffect(() => { loadBids(); }, [auctionId]);

  // After a reconnect, bids that arrived while we were offline are fetched again
  useEffect(() => {
    if (!socket) return;
    const onReconnect = () => loadBids();
    socket.io.on("reconnect", onReconnect);
    return () => socket.io.off("reconnect", onReconnect);
  }, [socket, auctionId]);

  // Listen for new bids in real-time
  useEffect(() => {
    if (!socket) return;
    const handler = (data) => {
      if (String(data.auctionId) !== String(auctionId)) return;
      setBids(prev => [{
        id:           data.bidId,
        amount:       data.amount,
        bidder_name:  data.bidderName,
        placed_at:    data.timestamp,
        is_auto_bid:  data.isAutoBid,
        status:       "active",
      }, ...prev.map(b => ({ ...b, status: b.status === "active" ? "outbid" : b.status }))]);
    };
    socket.on("new_bid", handler);
    return () => socket.off("new_bid", handler);
  }, [socket, auctionId]);

  return (
    <div className="bg-white rounded-2xl border border-gray-200 p-5">
      <h3 className="font-bold text-gray-800 mb-4">
        Bid History <span className="text-gray-400 font-normal text-sm">({bids.length})</span>
      </h3>
      <div className="space-y-2 max-h-72 overflow-y-auto">
        {bids.length === 0 && (
          <p className="text-center text-gray-400 text-sm py-4">No bids yet. Be the first!</p>
        )}
        {bids.map((bid, i) => (
          <div key={bid.id || i}
            className={`flex items-center justify-between p-3 rounded-xl text-sm
              ${i === 0 ? "bg-green-50 border border-green-100" : "bg-gray-50"}`}>
            <div className="flex items-center gap-2">
              <div className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold
                ${i === 0 ? "bg-green-600 text-white" : "bg-gray-300 text-gray-600"}`}>
                {bid.bidder_name?.[0] || "?"}
              </div>
              <div>
                <p className="font-medium text-gray-800">{bid.bidder_name}</p>
                <p className="text-xs text-gray-400">
                  {formatDistanceToNow(new Date(bid.placed_at), { addSuffix: true })}
                  {bid.is_auto_bid && <span className="ml-1 bg-blue-100 text-blue-600 px-1.5 py-0.5 rounded text-xs">auto</span>}
                </p>
              </div>
            </div>
            <div className="text-right">
              <p className={`font-bold ${i === 0 ? "text-green-600" : "text-gray-600"}`}>
                {fmt(bid.amount)}
              </p>
              {i === 0 && <p className="text-xs text-green-500">Highest</p>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
