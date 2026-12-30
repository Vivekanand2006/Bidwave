import { Link, useNavigate } from "react-router-dom";
import { useState, useEffect } from "react";
import { useAuth } from "../context/AuthContext";
import { useSocket } from "../context/SocketContext";
import { logout, getNotifications, markNotifRead } from "../api";
import toast from "react-hot-toast";

export default function Navbar() {
  const { user, logoutUser }    = useAuth();
  const { socket }              = useSocket();
  const navigate                = useNavigate();
  const [notifs, setNotifs]     = useState([]);
  const [showNotifs, setShowNotifs] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const unread = notifs.filter(n => !n.is_read).length;

  // Load notifications
  useEffect(() => {
    if (!user) return;
    getNotifications().then(res => setNotifs(res.data)).catch(() => {});
  }, [user]);

  // Listen for real-time notifications
  useEffect(() => {
    if (!socket) return;
    const handleOutbid = (data) => {
      toast.error(`You've been outbid on "${data.auctionTitle}"!`);
      setNotifs(prev => [{
        id: Date.now(), type: "outbid_alert",
        title: "You've been outbid!",
        message: `New high bid: ₹${Number(data.newHighBid).toLocaleString("en-IN")}`,
        is_read: false, created_at: new Date(),
      }, ...prev]);
    };
    const handleWon = (data) => {
      toast.success("🎉 Congratulations! You won an auction!");
      setNotifs(prev => [{
        id: Date.now(), type: "auction_won",
        title: "You won an auction!",
        message: `Winning bid: ₹${Number(data.amount).toLocaleString("en-IN")}`,
        is_read: false, created_at: new Date(),
      }, ...prev]);
    };
    socket.on("outbid_alert", handleOutbid);
    socket.on("auction_won",  handleWon);
    return () => { socket.off("outbid_alert", handleOutbid); socket.off("auction_won", handleWon); };
  }, [socket]);

  const handleLogout = async () => {
    try { await logout(); } catch {}
    logoutUser();
    navigate("/login");
    toast.success("Logged out.");
  };

  const handleNotifClick = async (n) => {
    if (!n.is_read) {
      await markNotifRead(n.id).catch(() => {});
      setNotifs(prev => prev.map(x => x.id === n.id ? { ...x, is_read: true } : x));
    }
  };

  return (
    <nav className="bg-white border-b border-gray-200 sticky top-0 z-30 shadow-sm">
      <div className="max-w-7xl mx-auto px-4 h-16 flex items-center justify-between">
        {/* Logo */}
        <Link to="/" className="flex items-center gap-2">
          <span className="text-2xl">🔨</span>
          <span className="text-xl font-bold text-blue-700">BidWave</span>
        </Link>

        {/* Center nav */}
        <div className="hidden md:flex items-center gap-6">
          <Link to="/"          className="text-sm text-gray-600 hover:text-blue-600">Auctions</Link>
          {user?.role === "seller" && <Link to="/create-auction" className="text-sm text-gray-600 hover:text-blue-600">+ Create</Link>}
          {user?.role === "admin"  && <Link to="/admin"          className="text-sm text-gray-600 hover:text-blue-600">Admin</Link>}
          {user && <>
            <Link to="/my-bids"   className="text-sm text-gray-600 hover:text-blue-600">My Bids</Link>
            <Link to="/watchlist" className="text-sm text-gray-600 hover:text-blue-600">Watchlist</Link>
            <Link to="/won"       className="text-sm text-gray-600 hover:text-blue-600">Won</Link>
          </>}
        </div>

        {/* Right side */}
        <div className="flex items-center gap-3">
          {user ? (
            <>
              {/* Notifications */}
              <div className="relative">
                <button onClick={() => setShowNotifs(p => !p)} className="relative p-2 text-gray-500 hover:text-blue-600">
                  🔔
                  {unread > 0 && (
                    <span className="absolute -top-0.5 -right-0.5 bg-red-500 text-white text-xs w-4 h-4 rounded-full flex items-center justify-center">
                      {unread}
                    </span>
                  )}
                </button>
                {showNotifs && (
                  <div className="absolute right-0 mt-2 w-80 bg-white border border-gray-200 rounded-xl shadow-xl z-50 max-h-96 overflow-y-auto">
                    <div className="p-3 border-b font-semibold text-sm text-gray-700">Notifications</div>
                    {notifs.length === 0 && <p className="p-4 text-sm text-gray-400 text-center">No notifications</p>}
                    {notifs.map(n => (
                      <div key={n.id} onClick={() => handleNotifClick(n)}
                        className={`p-3 border-b cursor-pointer hover:bg-gray-50 ${!n.is_read ? "bg-blue-50" : ""}`}>
                        <p className="text-sm font-medium text-gray-800">{n.title}</p>
                        <p className="text-xs text-gray-500 mt-0.5">{n.message}</p>
                        <p className="text-xs text-gray-400 mt-1">{new Date(n.created_at).toLocaleString("en-IN")}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* User menu */}
              <div className="relative">
                <button onClick={() => setMenuOpen(p => !p)}
                  className="flex items-center gap-2 bg-gray-100 rounded-full px-3 py-1.5 hover:bg-gray-200">
                  <div className="w-6 h-6 bg-blue-600 rounded-full flex items-center justify-center text-white text-xs font-bold">
                    {user.name[0]}
                  </div>
                  <span className="text-sm font-medium text-gray-700 hidden sm:block">{user.name.split(" ")[0]}</span>
                </button>
                {menuOpen && (
                  <div className="absolute right-0 mt-2 w-44 bg-white border border-gray-200 rounded-xl shadow-xl z-50">
                    <Link to="/dashboard" onClick={() => setMenuOpen(false)}
                      className="block px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50">Dashboard</Link>
                    <Link to="/my-bids"   onClick={() => setMenuOpen(false)}
                      className="block px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50">My Bids</Link>
                    <Link to="/won"       onClick={() => setMenuOpen(false)}
                      className="block px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50">Won Auctions</Link>
                    <Link to="/security"  onClick={() => setMenuOpen(false)}
                      className="block px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50">Security (2FA)</Link>
                    <hr className="my-1" />
                    <button onClick={handleLogout}
                      className="w-full text-left px-4 py-2.5 text-sm text-red-500 hover:bg-red-50">
                      Logout
                    </button>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="flex gap-2">
              <Link to="/login"  className="px-4 py-2 text-sm font-medium text-blue-600 hover:underline">Login</Link>
              <Link to="/signup" className="px-4 py-2 bg-blue-600 text-white text-sm font-semibold rounded-lg hover:bg-blue-700">Sign Up</Link>
            </div>
          )}
        </div>
      </div>
    </nav>
  );
}
