import { useState, useEffect } from "react";
import { getWonAuctions, createCheckout } from "../api";
import { Link } from "react-router-dom";
import toast from "react-hot-toast";

const fmt = (n) => "₹" + Number(n).toLocaleString("en-IN");

export default function WonAuctions() {
  const [auctions, setAuctions] = useState([]);
  const [loading,  setLoading]  = useState(true);
  const [paying,   setPaying]   = useState(null);

  useEffect(() => {
    getWonAuctions()
      .then(res => setAuctions(res.data))
      .catch(() => toast.error("Failed to load won auctions."))
      .finally(() => setLoading(false));
  }, []);

  const handlePay = async (auctionId) => {
    setPaying(auctionId);
    try {
      const res = await createCheckout({ auctionId });
      window.location.href = res.data.sessionUrl;
    } catch (err) {
      toast.error(err.response?.data?.error || "Payment failed.");
      setPaying(null);
    }
  };

  if (loading) return (
    <div className="flex items-center justify-center min-h-64">
      <div className="animate-spin w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full"/>
    </div>
  );

  return (
    <div className="max-w-4xl mx-auto px-4 py-8">
      <h1 className="text-2xl font-bold text-gray-800 mb-6">🏆 Won Auctions</h1>
      {auctions.length === 0 ? (
        <div className="text-center py-16 bg-white rounded-2xl border border-gray-100">
          <p className="text-5xl mb-3">🏆</p>
          <p className="font-medium text-gray-600">No auctions won yet.</p>
          <Link to="/" className="text-blue-600 text-sm hover:underline mt-2 block">Browse auctions →</Link>
        </div>
      ) : (
        <div className="space-y-4">
          {auctions.map(a => (
            <div key={a.id} className="bg-white rounded-2xl border border-gray-100 p-5 flex flex-wrap gap-4 justify-between items-center shadow-sm">
              <div className="flex gap-4 items-center">
                {a.image_url
                  ? <img src={a.image_url} alt={a.title} className="w-16 h-16 rounded-xl object-cover" />
                  : <div className="w-16 h-16 bg-gray-100 rounded-xl flex items-center justify-center text-2xl">🔨</div>
                }
                <div>
                  <p className="font-bold text-gray-800">{a.title}</p>
                  <p className="text-sm text-gray-500 mt-0.5">Won for <strong className="text-blue-700">{fmt(a.current_price)}</strong></p>
                  <p className="text-xs text-gray-400 mt-0.5">{new Date(a.end_time).toLocaleDateString("en-IN")}</p>
                </div>
              </div>
              <div>
                {a.payment_status === "paid" ? (
                  <span className="px-4 py-2 bg-green-100 text-green-700 rounded-xl text-sm font-semibold">✅ Paid</span>
                ) : a.payment_status === "refunded" ? (
                  <span className="px-4 py-2 bg-gray-100 text-gray-500 rounded-xl text-sm font-semibold">Refunded</span>
                ) : (
                  <button onClick={() => handlePay(a.id)} disabled={paying === a.id}
                    className="px-5 py-2 bg-blue-600 text-white text-sm font-semibold rounded-xl hover:bg-blue-700 disabled:opacity-60 transition-colors">
                    {paying === a.id ? "Redirecting..." : "Pay Now →"}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
