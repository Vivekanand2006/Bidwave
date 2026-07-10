import { Link, useSearchParams } from "react-router-dom";

export default function PaymentCancel() {
  const [params] = useSearchParams();
  const auctionId = params.get("auctionId");

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4">
      <div className="bg-white rounded-3xl shadow-xl p-10 text-center max-w-md w-full">
        <div className="text-6xl mb-4">❌</div>
        <h1 className="text-2xl font-bold text-red-500 mb-2">Payment Cancelled</h1>
        <p className="text-gray-500 mb-6">
          Your payment was not completed. You can try again from your won auctions page.
        </p>
        <div className="flex gap-3 justify-center">
          <Link to="/won"
            className="px-6 py-3 bg-blue-600 text-white font-semibold rounded-xl hover:bg-blue-700 transition-colors">
            Try Again
          </Link>
          <Link to="/"
            className="px-6 py-3 bg-gray-100 text-gray-700 font-semibold rounded-xl hover:bg-gray-200 transition-colors">
            Browse Auctions
          </Link>
        </div>
      </div>
    </div>
  );
}
