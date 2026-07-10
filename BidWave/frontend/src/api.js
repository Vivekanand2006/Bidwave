import axios from "axios";

const API = axios.create({ baseURL: "/api" });

// ── Attach JWT token ───────────────────────────────────────
API.interceptors.request.use((config) => {
  const token = localStorage.getItem("bw_access_token");
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

// ── Auto-refresh on 401 ────────────────────────────────────
API.interceptors.response.use(
  (res) => res,
  async (error) => {
    const original = error.config;
    if (
      error.response?.status === 401 &&
      error.response?.data?.code === "TOKEN_EXPIRED" &&
      !original._retry
    ) {
      original._retry = true;
      try {
        const refreshToken = localStorage.getItem("bw_refresh_token");
        const res = await axios.post("/api/auth/refresh", { refreshToken });
        localStorage.setItem("bw_access_token",  res.data.accessToken);
        localStorage.setItem("bw_refresh_token", res.data.refreshToken);
        original.headers.Authorization = `Bearer ${res.data.accessToken}`;
        return API(original);
      } catch {
        localStorage.clear();
        window.location.href = "/login";
      }
    }
    return Promise.reject(error);
  }
);

// ── Auth ───────────────────────────────────────────────────
export const signup    = (d) => API.post("/auth/signup",     d);
export const login     = (d) => API.post("/auth/login",      d);
export const verifyOTP = (d) => API.post("/auth/verify-otp", d);
export const logout    = ()  => API.post("/auth/logout");
export const setup2FA  = ()  => API.post("/auth/2fa/setup");
export const verify2FA = (d) => API.post("/auth/2fa/verify", d);

// ── Auctions ───────────────────────────────────────────────
export const getAuctions   = (p)     => API.get("/auctions",              { params: p });
export const getAuction    = (id)    => API.get(`/auctions/${id}`);
export const createAuction = (d)     => API.post("/auctions",             d);
export const updateAuction = (id, d) => API.put(`/auctions/${id}`,        d);
export const deleteAuction = (id)    => API.delete(`/auctions/${id}`);
export const getMyAuctions = ()      => API.get("/auctions/seller/my");
export const getCategories = ()      => API.get("/auctions/categories/all");

// ── Bids ───────────────────────────────────────────────────
export const placeBid       = (d)  => API.post("/bids",              d);
export const setAutoBid     = (d)  => API.post("/bids/auto",         d);
export const getAuctionBids = (id) => API.get(`/bids/auction/${id}`);
export const getMyBids      = ()   => API.get("/bids/my");

// ── Payments ───────────────────────────────────────────────
export const createCheckout = (d) => API.post("/payments/checkout", d);
export const getMyPayments  = ()  => API.get("/payments/my");

// ── Users ──────────────────────────────────────────────────
export const getMe            = ()      => API.get("/users/me");
export const updateMe         = (d)     => API.put("/users/me",                   d);
export const getWatchlist     = ()      => API.get("/users/watchlist");
export const addWatchlist     = (id)    => API.post(`/users/watchlist/${id}`);
export const removeWatchlist  = (id)    => API.delete(`/users/watchlist/${id}`);
export const getWonAuctions   = ()      => API.get("/users/won");
export const getNotifications = ()      => API.get("/users/notifications");
export const markNotifRead    = (id)    => API.put(`/users/notifications/${id}/read`);

// ── Admin ──────────────────────────────────────────────────
export const getAdminDashboard    = ()        => API.get("/admin/dashboard");
export const getAdminUsers        = (p)       => API.get("/admin/users",          { params: p });
export const updateUserStatus     = (id, d)   => API.put(`/admin/users/${id}/status`, d);
export const updateUserRole       = (id, d)   => API.put(`/admin/users/${id}/role`,   d);
export const getPendingAuctions   = ()        => API.get("/admin/auctions/pending");
export const getAllAdminAuctions   = (p)       => API.get("/admin/auctions/all",   { params: p });
export const approveAuction       = (id, d)   => API.put(`/admin/auctions/${id}/approve`, d);
export const rejectAuction        = (id, d)   => API.put(`/admin/auctions/${id}/reject`,  d);
export const cancelAdminAuction   = (id)      => API.delete(`/admin/auctions/${id}`);
export const getAllPayments        = ()        => API.get("/admin/payments/all");
export const getAuditLogs         = ()        => API.get("/admin/audit-logs");

// ── Upload ─────────────────────────────────────────────────
export const uploadImage = (formData) =>
  API.post("/upload/image", formData, {
    headers: { "Content-Type": "multipart/form-data" },
  });

export default API;
