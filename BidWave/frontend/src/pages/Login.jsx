import { useState, useCallback } from "react";
import { Link, useNavigate } from "react-router-dom";
import { login, verifyOTP } from "../api";
import { useAuth } from "../context/AuthContext";
import toast from "react-hot-toast";

export default function Login() {
  const { loginUser }  = useAuth();
  const navigate       = useNavigate();

  const [email,    setEmail]    = useState("");
  const [password, setPassword] = useState("");
  const [loading,  setLoading]  = useState(false);
  const [otpMode,  setOtpMode]  = useState(false);
  const [tempToken, setTempToken] = useState(null);
  const [otp,      setOtp]      = useState("");

  const handleLogin = useCallback(async () => {
    if (!email || !password) { toast.error("Please enter email and password."); return; }
    setLoading(true);
    try {
      const res = await login({ email, password });
      if (res.data.requiresOTP) {
        setOtpMode(true);
        setTempToken(res.data.tempToken);
      } else {
        loginUser(
          { accessToken: res.data.accessToken, refreshToken: res.data.refreshToken },
          res.data.user
        );
        navigate("/");
        toast.success(`Welcome back, ${res.data.user.name.split(" ")[0]}!`);
      }
    } catch (err) {
      toast.error(err.response?.data?.error || "Login failed.");
    } finally {
      setLoading(false);
    }
  }, [email, password, loginUser, navigate]);

  const handleOTP = useCallback(async () => {
    if (!otp) { toast.error("Enter the 6-digit code."); return; }
    setLoading(true);
    try {
      const res = await verifyOTP({ tempToken, otp });
      loginUser(
        { accessToken: res.data.accessToken, refreshToken: res.data.refreshToken },
        res.data.user
      );
      navigate("/");
      toast.success("Logged in successfully!");
    } catch (err) {
      toast.error(err.response?.data?.error || "Invalid code.");
      if (err.response?.status === 401 && /expired/i.test(err.response?.data?.error || "")) { setOtpMode(false); setOtp(""); }
    } finally {
      setLoading(false);
    }
  }, [otp, tempToken, loginUser, navigate]);

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-900 to-indigo-800 flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl shadow-2xl w-full max-w-md p-8">
        <div className="text-center mb-8">
          <div className="text-5xl mb-3">🔨</div>
          <h1 className="text-2xl font-bold text-gray-800">Welcome to BidWave</h1>
          <p className="text-gray-400 text-sm mt-1">Sign in to start bidding</p>
        </div>

        {!otpMode ? (
          <>
            <div className="mb-4">
              <label className="block text-sm font-medium text-gray-700 mb-1">Email</label>
              <input
                type="email"
                autoComplete="email"
                className="w-full border border-gray-300 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                placeholder="you@email.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="mb-6">
              <label className="block text-sm font-medium text-gray-700 mb-1">Password</label>
              <input
                type="password"
                autoComplete="current-password"
                className="w-full border border-gray-300 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleLogin()}
              />
            </div>
            <button
              onClick={handleLogin}
              disabled={loading}
              className="w-full py-3 bg-blue-600 text-white font-semibold rounded-xl hover:bg-blue-700 disabled:opacity-60 transition-colors"
            >
              {loading ? "Signing in..." : "Sign In"}
            </button>
          </>
        ) : (
          <>
            <p className="text-sm text-gray-600 text-center mb-4">Enter the 6-digit code from your authenticator app.</p>
            <input
              type="text"
              maxLength={6}
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              className="w-full border border-gray-300 rounded-xl px-4 py-3 text-center text-2xl tracking-widest font-bold focus:outline-none focus:ring-2 focus:ring-blue-500"
              placeholder="000000"
              value={otp}
              onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))}
              onKeyDown={(e) => e.key === "Enter" && handleOTP()}
            />
            <button onClick={handleOTP} disabled={loading}
              className="w-full mt-4 py-3 bg-blue-600 text-white font-semibold rounded-xl hover:bg-blue-700 disabled:opacity-60">
              {loading ? "Verifying..." : "Verify code"}
            </button>
            <button onClick={() => setOtpMode(false)}
              className="w-full mt-2 py-2 text-sm text-gray-400 hover:text-gray-600">
              ← Back to login
            </button>
          </>
        )}

        <p className="text-center text-sm text-gray-400 mt-5">
          Don't have an account?{" "}
          <Link to="/signup" className="text-blue-600 font-semibold hover:underline">Register</Link>
        </p>
        {import.meta.env.DEV && (
        <div className="mt-5 p-3 bg-gray-50 rounded-xl text-xs text-gray-400">
          <p className="font-semibold mb-1">Demo:</p>
          <p>Bidder: bidder@demo.com / demo123</p>
          <p>Seller: seller@demo.com / demo123</p>
          <p>Admin: admin@bidwave.com / admin123</p>
        </div>
        )}
      </div>
    </div>
  );
}
