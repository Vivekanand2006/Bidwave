import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { getWonAuctions } from "../api";

// Stripe sends the customer back here, but the payment is only real once Stripe has
// told the server (webhook). Check with the server instead of trusting the address.
export default function PaymentSuccess() {
  const [params]  = useSearchParams();
  const auctionId = Number(params.get("auctionId"));
  const [state, setState] = useState("checking");   // checking | paid | waiting

  useEffect(() => {
    let tries = 0, stopped = false;
    const check = async () => {
      try {
        const res  = await getWonAuctions();
        const item = res.data.find(a => a.id === auctionId);
        if (item?.payment_status === "paid") { if (!stopped) setState("paid"); return; }
      } catch { /* try again */ }
      if (++tries >= 10) { if (!stopped) setState("waiting"); return; }
      setTimeout(check, 1500);
    };
    check();
    return () => { stopped = true; };
  }, [auctionId]);

  const content = {
    checking: { icon: "⏳", title: "Confirming your payment…", color: "text-gray-700",
      text: "This usually takes a few seconds." },
    paid:     { icon: "🎉", title: "Payment Successful!", color: "text-green-600",
      text: "Your payment is confirmed. You will also find it in your notifications." },
    waiting:  { icon: "🕐", title: "Payment received, confirming…", color: "text-amber-600",
      text: "Stripe has not confirmed it yet. If you were charged, it will show as Paid on the Won Auctions page shortly — you do not need to pay again." },
  }[state];

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4">
      <div className="bg-white rounded-3xl shadow-xl p-10 text-center max-w-md w-full">
        <div className="text-6xl mb-4">{content.icon}</div>
        <h1 className={`text-2xl font-bold mb-2 ${content.color}`}>{content.title}</h1>
        <p className="text-gray-500 mb-6">{content.text}</p>
        <div className="flex gap-3 justify-center">
          <Link to="/won"
            className="px-6 py-3 bg-blue-600 text-white font-semibold rounded-xl hover:bg-blue-700 transition-colors">
            View Won Auctions
          </Link>
          <Link to="/"
            className="px-6 py-3 bg-gray-100 text-gray-700 font-semibold rounded-xl hover:bg-gray-200 transition-colors">
            Browse More
          </Link>
        </div>
      </div>
    </div>
  );
}
