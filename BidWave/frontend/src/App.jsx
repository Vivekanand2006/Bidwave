import { Routes, Route, Navigate } from "react-router-dom";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { SocketProvider } from "./context/SocketContext";

// Pages
import Home           from "./pages/Home";
import Login          from "./pages/Login";
import Signup         from "./pages/Signup";
import AuctionDetail  from "./pages/AuctionDetail";
import CreateAuction  from "./pages/CreateAuction";
import Dashboard      from "./pages/Dashboard";
import WonAuctions    from "./pages/WonAuctions";
import MyBids         from "./pages/MyBids";
import Watchlist      from "./pages/Watchlist";
import AdminPanel     from "./pages/AdminPanel";
import Security       from "./pages/Security";
import PaymentSuccess from "./pages/PaymentSuccess";
import PaymentCancel  from "./pages/PaymentCancel";

// Layout
import Navbar from "./components/Navbar";

// ── Route guards ──────────────────────────────────────────
function PrivateRoute({ children }) {
  const { user, loading } = useAuth();
  if (loading) return (
    <div className="min-h-screen flex items-center justify-center">
      <div className="animate-spin w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full"/>
    </div>
  );
  return user ? children : <Navigate to="/login" replace />;
}

function RoleRoute({ children, roles }) {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;
  if (!roles.includes(user.role)) return <Navigate to="/" replace />;
  return children;
}

function AppRoutes() {
  const { user } = useAuth();
  return (
    <div className="min-h-screen bg-gray-50">
      <Navbar />
      <Routes>
        {/* Public */}
        <Route path="/"                  element={<Home />} />
        <Route path="/login"             element={user ? <Navigate to="/" replace /> : <Login />} />
        <Route path="/signup"            element={user ? <Navigate to="/" replace /> : <Signup />} />
        <Route path="/auctions/:id"      element={<AuctionDetail />} />
        <Route path="/payment/success"   element={<PaymentSuccess />} />
        <Route path="/payment/cancel"    element={<PaymentCancel />} />

        {/* Authenticated */}
        <Route path="/dashboard"  element={<PrivateRoute><Dashboard /></PrivateRoute>} />
        <Route path="/my-bids"    element={<PrivateRoute><MyBids /></PrivateRoute>} />
        <Route path="/watchlist"  element={<PrivateRoute><Watchlist /></PrivateRoute>} />
        <Route path="/won"        element={<PrivateRoute><WonAuctions /></PrivateRoute>} />
        <Route path="/security"   element={<PrivateRoute><Security /></PrivateRoute>} />

        {/* Seller only */}
        <Route path="/create-auction" element={
          <RoleRoute roles={["seller", "admin"]}><CreateAuction /></RoleRoute>
        } />

        {/* Admin only */}
        <Route path="/admin" element={
          <RoleRoute roles={["admin"]}><AdminPanel /></RoleRoute>
        } />

        {/* Fallback */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <SocketProvider>
        <AppRoutes />
      </SocketProvider>
    </AuthProvider>
  );
}
