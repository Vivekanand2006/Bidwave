import { useState, useEffect, useCallback } from "react";
import client from "../api";
import toast from "react-hot-toast";

// Uses the shared client: relative URLs (works on any host) and automatic token refresh,
// so the panel keeps working after the 15-minute access token expires.
const API = (path, opts = {}) => client({ url: `/admin${path}`, ...opts });

const fmt = (n) => "₹" + Number(n).toLocaleString("en-IN");

// ── Reusable Badge ─────────────────────────────────────────
const Badge = ({ status }) => {
  const map = {
    active:           "bg-green-100 text-green-700",
    pending_approval: "bg-yellow-100 text-yellow-700",
    closed:           "bg-gray-100 text-gray-600",
    sold:             "bg-blue-100 text-blue-700",
    cancelled:        "bg-red-100 text-red-500",
    paid:             "bg-green-100 text-green-700",
    pending:          "bg-yellow-100 text-yellow-700",
    admin:            "bg-red-100 text-red-700",
    seller:           "bg-purple-100 text-purple-700",
    bidder:           "bg-blue-100 text-blue-700",
  };
  return (
    <span className={`px-2 py-0.5 rounded-full text-xs font-semibold capitalize ${map[status] || "bg-gray-100 text-gray-600"}`}>
      {status?.replace("_", " ")}
    </span>
  );
};

export default function AdminPanel() {
  const [tab,       setTab]       = useState("dashboard");
  const [stats,     setStats]     = useState(null);
  const [users,     setUsers]     = useState([]);
  const [auctions,  setAuctions]  = useState([]);
  const [pending,   setPending]   = useState([]);
  const [payments,  setPayments]  = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [loading,   setLoading]   = useState(true);
  const [search,    setSearch]    = useState("");
  const [rejectModal, setRejectModal] = useState(null);
  const [rejectReason, setRejectReason] = useState("");
  const [roleModal, setRoleModal] = useState(null);

  const loadDashboard = useCallback(async () => {
    try {
      const res = await API("/dashboard");
      setStats(res.data.stats);
    } catch (err) {
      toast.error("Failed to load dashboard.");
    }
  }, []);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await API("/users", { params: search ? { search } : {} });
      setUsers(res.data.users || []);
    } catch { toast.error("Failed to load users."); }
    finally { setLoading(false); }
  }, [search]);

  const loadAuctions = useCallback(async () => {
    setLoading(true);
    try {
      const [all, pend] = await Promise.all([
        API("/auctions/all"),
        API("/auctions/pending"),
      ]);
      setAuctions(all.data || []);
      setPending(pend.data || []);
    } catch { toast.error("Failed to load auctions."); }
    finally { setLoading(false); }
  }, []);

  const loadPayments = useCallback(async () => {
    setLoading(true);
    try {
      const res = await API("/payments/all");
      setPayments(res.data || []);
    } catch { toast.error("Failed to load payments."); }
    finally { setLoading(false); }
  }, []);

  const loadAuditLogs = useCallback(async () => {
    setLoading(true);
    try {
      const res = await API("/audit-logs");
      setAuditLogs(res.data || []);
    } catch { toast.error("Failed to load audit logs."); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    loadDashboard();
    if (tab === "users")     loadUsers();
    if (tab === "auctions")  loadAuctions();
    if (tab === "payments")  loadPayments();
    if (tab === "audit")     loadAuditLogs();
    if (tab === "dashboard") setLoading(false);
  }, [tab, loadUsers, loadAuctions, loadPayments, loadAuditLogs, loadDashboard]);

  // ── Actions ────────────────────────────────────────────
  const toggleUserStatus = async (userId, isActive) => {
    try {
      await API(`/users/${userId}/status`, { method: "PUT", data: { isActive: !isActive } });
      setUsers(prev => prev.map(u => u.id === userId ? { ...u, is_active: !isActive } : u));
      toast.success(isActive ? "User suspended." : "User activated.");
    } catch { toast.error("Failed."); }
  };

  const changeRole = async (userId, newRole) => {
    try {
      await API(`/users/${userId}/role`, { method: "PUT", data: { role: newRole } });
      setUsers(prev => prev.map(u => u.id === userId ? { ...u, role: newRole } : u));
      setRoleModal(null);
      toast.success(`Role changed to ${newRole}.`);
    } catch { toast.error("Failed."); }
  };

  const approveAuction = async (auctionId) => {
    try {
      await API(`/auctions/${auctionId}/approve`, { method: "PUT" });
      setPending(prev => prev.filter(a => a.id !== auctionId));
      setStats(prev => prev ? { ...prev, pendingApprovals: prev.pendingApprovals - 1, activeAuctions: prev.activeAuctions + 1 } : prev);
      toast.success("Auction approved! It is now live. 🎉");
    } catch { toast.error("Failed to approve."); }
  };

  const rejectAuction = async () => {
    if (!rejectReason.trim()) { toast.error("Please provide a reason."); return; }
    try {
      await API(`/auctions/${rejectModal}/reject`, { method: "PUT", data: { reason: rejectReason } });
      setPending(prev => prev.filter(a => a.id !== rejectModal));
      setStats(prev => prev ? { ...prev, pendingApprovals: prev.pendingApprovals - 1 } : prev);
      setRejectModal(null);
      setRejectReason("");
      toast.success("Auction rejected. Seller notified.");
    } catch { toast.error("Failed to reject."); }
  };

  const cancelAuction = async (auctionId) => {
    if (!window.confirm("Cancel this auction?")) return;
    try {
      await API(`/auctions/${auctionId}`, { method: "DELETE" });
      setAuctions(prev => prev.map(a => a.id === auctionId ? { ...a, status: "cancelled" } : a));
      toast.success("Auction cancelled.");
    } catch { toast.error("Failed."); }
  };

  const tabs = [
    { id: "dashboard", label: "Dashboard",  icon: "📊" },
    { id: "pending",   label: `Approvals${stats?.pendingApprovals > 0 ? ` (${stats.pendingApprovals})` : ""}`, icon: "⏳" },
    { id: "auctions",  label: "Auctions",   icon: "🔨" },
    { id: "users",     label: "Users",      icon: "👥" },
    { id: "payments",  label: "Payments",   icon: "💳" },
    { id: "audit",     label: "Audit Log",  icon: "📋" },
  ];

  return (
    <div className="max-w-7xl mx-auto px-4 py-8">
      <div className="flex items-center gap-3 mb-6">
        <span className="text-3xl">⚙️</span>
        <div>
          <h1 className="text-2xl font-bold text-gray-800">Admin Panel</h1>
          <p className="text-sm text-gray-400">Full platform control</p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-2 mb-6 flex-wrap">
        {tabs.map(t => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={`px-4 py-2 rounded-xl text-sm font-semibold transition-all flex items-center gap-1.5
              ${tab === t.id
                ? "bg-blue-600 text-white shadow-sm"
                : "bg-white border border-gray-200 text-gray-600 hover:border-blue-300"}`}>
            <span>{t.icon}</span> {t.label}
          </button>
        ))}
      </div>

      {/* ── DASHBOARD ──────────────────────────────────── */}
      {tab === "dashboard" && stats && (
        <div className="space-y-6">
          {/* Stats */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
            {[
              { label: "Total Users",       value: stats.totalUsers,       color: "bg-blue-600",   icon: "👥" },
              { label: "Active Auctions",   value: stats.activeAuctions,   color: "bg-green-600",  icon: "🔨" },
              { label: "Total Bids",        value: stats.totalBids,        color: "bg-indigo-600", icon: "📊" },
              { label: "Revenue",           value: fmt(stats.totalRevenue), color: "bg-emerald-600", icon: "💰" },
              { label: "Pending Approval",  value: stats.pendingApprovals,  color: stats.pendingApprovals > 0 ? "bg-orange-500" : "bg-gray-500", icon: "⏳" },
            ].map(s => (
              <div key={s.label} className={`${s.color} text-white rounded-2xl p-4 shadow`}>
                <div className="text-2xl mb-2">{s.icon}</div>
                <p className="text-xs opacity-80">{s.label}</p>
                <p className="text-xl font-bold mt-1">{s.value}</p>
              </div>
            ))}
          </div>

          {/* Pending approvals alert */}
          {stats.pendingApprovals > 0 && (
            <div className="bg-orange-50 border border-orange-200 rounded-2xl p-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <span className="text-2xl">⏳</span>
                <div>
                  <p className="font-semibold text-orange-800">
                    {stats.pendingApprovals} auction{stats.pendingApprovals !== 1 ? "s" : ""} waiting for approval
                  </p>
                  <p className="text-sm text-orange-600">Review and approve seller submissions</p>
                </div>
              </div>
              <button onClick={() => setTab("pending")}
                className="px-4 py-2 bg-orange-500 text-white text-sm font-semibold rounded-xl hover:bg-orange-600">
                Review Now →
              </button>
            </div>
          )}
        </div>
      )}

      {/* ── PENDING APPROVALS ──────────────────────────── */}
      {tab === "pending" && (
        <div>
          <h2 className="text-lg font-bold text-gray-800 mb-4">
            Pending Auction Approvals
            {pending.length > 0 && (
              <span className="ml-2 bg-orange-500 text-white text-xs px-2 py-0.5 rounded-full">
                {pending.length}
              </span>
            )}
          </h2>

          {pending.length === 0 ? (
            <div className="bg-white rounded-2xl border border-gray-100 p-12 text-center">
              <p className="text-5xl mb-3">✅</p>
              <p className="text-gray-600 font-medium">All caught up! No pending auctions.</p>
            </div>
          ) : (
            <div className="space-y-4">
              {pending.map(a => (
                <div key={a.id} className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
                  <div className="flex gap-4 p-5">
                    {/* Image */}
                    <div className="w-28 h-28 bg-gray-100 rounded-xl overflow-hidden flex-shrink-0">
                      {a.image_url
                        ? <img src={a.image_url} alt={a.title} className="w-full h-full object-cover" />
                        : <div className="w-full h-full flex items-center justify-center text-3xl">🔨</div>
                      }
                    </div>

                    {/* Details */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="font-bold text-gray-800 text-lg truncate">{a.title}</p>
                          <p className="text-sm text-gray-500 mt-0.5">
                            by <strong>{a.seller_name}</strong>
                            <span className="text-gray-400 ml-1">({a.seller_email})</span>
                          </p>
                          <p className="text-xs text-gray-400 mt-0.5">
                            Submitted: {new Date(a.created_at).toLocaleString("en-IN")}
                          </p>
                        </div>
                        <Badge status="pending_approval" />
                      </div>

                      {a.description && (
                        <p className="text-sm text-gray-600 mt-2 line-clamp-2">{a.description}</p>
                      )}

                      <div className="grid grid-cols-4 gap-3 mt-3">
                        {[
                          { label: "Start Price",  value: fmt(a.start_price) },
                          { label: "Category",     value: a.category_name || "Other" },
                          { label: "Bid Increment", value: fmt(a.bid_increment) },
                          { label: "Ends",          value: new Date(a.end_time).toLocaleDateString("en-IN") },
                        ].map(d => (
                          <div key={d.label} className="bg-gray-50 rounded-lg p-2">
                            <p className="text-xs text-gray-400">{d.label}</p>
                            <p className="text-sm font-semibold text-gray-700">{d.value}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Action buttons */}
                  <div className="flex gap-3 px-5 pb-5">
                    <button onClick={() => approveAuction(a.id)}
                      className="flex-1 py-2.5 bg-green-600 text-white text-sm font-semibold rounded-xl hover:bg-green-700 transition-colors">
                      ✅ Approve — Make Live
                    </button>
                    <button onClick={() => { setRejectModal(a.id); setRejectReason(""); }}
                      className="flex-1 py-2.5 bg-red-50 text-red-600 text-sm font-semibold rounded-xl hover:bg-red-100 transition-colors border border-red-200">
                      ❌ Reject
                    </button>
                    <a href={`/auctions/${a.id}`} target="_blank" rel="noreferrer"
                      className="px-4 py-2.5 bg-gray-100 text-gray-600 text-sm font-semibold rounded-xl hover:bg-gray-200 transition-colors">
                      👁 Preview
                    </a>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── AUCTIONS ───────────────────────────────────── */}
      {tab === "auctions" && (
        <div>
          <h2 className="text-lg font-bold text-gray-800 mb-4">All Auctions</h2>
          <div className="bg-white rounded-2xl border border-gray-100 overflow-hidden shadow-sm">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-gray-50 text-gray-500 text-xs uppercase">
                  <th className="p-3 text-left">Auction</th>
                  <th className="p-3 text-left">Seller</th>
                  <th className="p-3 text-right">Price</th>
                  <th className="p-3 text-center">Bids</th>
                  <th className="p-3 text-center">Status</th>
                  <th className="p-3 text-center">End Time</th>
                  <th className="p-3 text-center">Action</th>
                </tr>
              </thead>
              <tbody>
                {auctions.map(a => (
                  <tr key={a.id} className="border-t hover:bg-gray-50">
                    <td className="p-3">
                      <div className="flex items-center gap-2">
                        <div className="w-10 h-10 bg-gray-100 rounded-lg overflow-hidden flex-shrink-0">
                          {a.image_url
                            ? <img src={a.image_url} alt="" className="w-full h-full object-cover" />
                            : <div className="w-full h-full flex items-center justify-center text-lg">🔨</div>
                          }
                        </div>
                        <div>
                          <p className="font-medium text-gray-800 truncate max-w-[160px]">{a.title}</p>
                          <p className="text-xs text-gray-400">#{a.id}</p>
                        </div>
                      </div>
                    </td>
                    <td className="p-3 text-gray-600 text-xs">{a.seller_name}</td>
                    <td className="p-3 text-right font-bold text-blue-700">{fmt(a.current_price)}</td>
                    <td className="p-3 text-center text-gray-600">{a.bid_count || 0}</td>
                    <td className="p-3 text-center"><Badge status={a.status} /></td>
                    <td className="p-3 text-center text-xs text-gray-500">
                      {new Date(a.end_time).toLocaleDateString("en-IN")}
                    </td>
                    <td className="p-3 text-center">
                      {a.status === "active" && (
                        <button onClick={() => cancelAuction(a.id)}
                          className="text-xs px-2 py-1 bg-red-50 text-red-600 rounded-lg hover:bg-red-100">
                          Cancel
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {auctions.length === 0 && (
                  <tr><td colSpan={7} className="p-8 text-center text-gray-400">No auctions found.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── USERS ──────────────────────────────────────── */}
      {tab === "users" && (
        <div>
          <div className="flex items-center gap-3 mb-4">
            <h2 className="text-lg font-bold text-gray-800">Users</h2>
            <input
              className="border border-gray-300 rounded-xl px-3 py-1.5 text-sm w-60 focus:outline-none focus:ring-2 focus:ring-blue-500"
              placeholder="Search by name or email..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              onKeyDown={e => e.key === "Enter" && loadUsers()}
            />
            <button onClick={loadUsers}
              className="px-3 py-1.5 bg-blue-600 text-white text-sm rounded-xl hover:bg-blue-700">
              Search
            </button>
          </div>

          <div className="bg-white rounded-2xl border border-gray-100 overflow-hidden shadow-sm">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-gray-50 text-gray-500 text-xs uppercase">
                  <th className="p-3 text-left">User</th>
                  <th className="p-3 text-center">Role</th>
                  <th className="p-3 text-center">Bids</th>
                  <th className="p-3 text-center">Auctions</th>
                  <th className="p-3 text-center">2FA</th>
                  <th className="p-3 text-center">Status</th>
                  <th className="p-3 text-center">Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map(u => (
                  <tr key={u.id} className="border-t hover:bg-gray-50">
                    <td className="p-3">
                      <div className="flex items-center gap-2">
                        <div className="w-8 h-8 bg-blue-600 rounded-full flex items-center justify-center text-white text-xs font-bold flex-shrink-0">
                          {u.name[0]}
                        </div>
                        <div>
                          <p className="font-medium text-gray-800">{u.name}</p>
                          <p className="text-xs text-gray-400">{u.email}</p>
                        </div>
                      </div>
                    </td>
                    <td className="p-3 text-center"><Badge status={u.role} /></td>
                    <td className="p-3 text-center text-gray-600">{u.total_bids || 0}</td>
                    <td className="p-3 text-center text-gray-600">{u.total_auctions || 0}</td>
                    <td className="p-3 text-center">{u.two_fa_enabled ? "✅" : "—"}</td>
                    <td className="p-3 text-center"><Badge status={u.is_active ? "active" : "suspended"} /></td>
                    <td className="p-3 text-center">
                      <div className="flex gap-1 justify-center">
                        <button onClick={() => toggleUserStatus(u.id, u.is_active)}
                          className={`text-xs px-2 py-1 rounded-lg ${u.is_active ? "bg-red-50 text-red-600 hover:bg-red-100" : "bg-green-50 text-green-600 hover:bg-green-100"}`}>
                          {u.is_active ? "Suspend" : "Activate"}
                        </button>
                        <button onClick={() => setRoleModal(u)}
                          className="text-xs px-2 py-1 bg-purple-50 text-purple-600 rounded-lg hover:bg-purple-100">
                          Role
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {users.length === 0 && !loading && (
                  <tr><td colSpan={7} className="p-8 text-center text-gray-400">No users found.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── PAYMENTS ───────────────────────────────────── */}
      {tab === "payments" && (
        <div>
          <h2 className="text-lg font-bold text-gray-800 mb-4">Payment History</h2>
          <div className="bg-white rounded-2xl border border-gray-100 overflow-hidden shadow-sm">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-gray-50 text-gray-500 text-xs uppercase">
                  <th className="p-3 text-left">Auction</th>
                  <th className="p-3 text-left">Winner</th>
                  <th className="p-3 text-right">Amount</th>
                  <th className="p-3 text-center">Status</th>
                  <th className="p-3 text-center">Date</th>
                </tr>
              </thead>
              <tbody>
                {payments.map(p => (
                  <tr key={p.id} className="border-t hover:bg-gray-50">
                    <td className="p-3 font-medium text-gray-800 truncate max-w-[180px]">{p.auction_title}</td>
                    <td className="p-3 text-gray-600">
                      <p>{p.winner_name}</p>
                      <p className="text-xs text-gray-400">{p.winner_email}</p>
                    </td>
                    <td className="p-3 text-right font-bold text-green-600">{fmt(p.amount)}</td>
                    <td className="p-3 text-center"><Badge status={p.status} /></td>
                    <td className="p-3 text-center text-xs text-gray-500">
                      {new Date(p.created_at).toLocaleDateString("en-IN")}
                    </td>
                  </tr>
                ))}
                {payments.length === 0 && (
                  <tr><td colSpan={5} className="p-8 text-center text-gray-400">No payments yet.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── AUDIT LOG ──────────────────────────────────── */}
      {tab === "audit" && (
        <div>
          <h2 className="text-lg font-bold text-gray-800 mb-4">Audit Log</h2>
          <div className="bg-white rounded-2xl border border-gray-100 overflow-hidden shadow-sm">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-gray-50 text-gray-500 text-xs uppercase">
                  <th className="p-3 text-left">Action</th>
                  <th className="p-3 text-left">User</th>
                  <th className="p-3 text-left">IP Address</th>
                  <th className="p-3 text-left">Time</th>
                </tr>
              </thead>
              <tbody>
                {auditLogs.map(log => (
                  <tr key={log.id} className="border-t hover:bg-gray-50">
                    <td className="p-3">
                      <span className="font-mono text-xs bg-gray-100 px-2 py-0.5 rounded text-gray-700">
                        {log.action}
                      </span>
                    </td>
                    <td className="p-3 text-gray-600 text-xs">
                      {log.user_name || "—"}<br/>
                      <span className="text-gray-400">{log.user_email}</span>
                    </td>
                    <td className="p-3 text-gray-500 text-xs font-mono">{log.ip_address || "—"}</td>
                    <td className="p-3 text-gray-400 text-xs">
                      {new Date(log.created_at).toLocaleString("en-IN")}
                    </td>
                  </tr>
                ))}
                {auditLogs.length === 0 && (
                  <tr><td colSpan={4} className="p-8 text-center text-gray-400">No audit logs yet.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── Reject Modal ────────────────────────────────── */}
      {rejectModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-6">
            <h3 className="text-lg font-bold text-gray-800 mb-4">Reject Auction</h3>
            <p className="text-sm text-gray-500 mb-3">
              Provide a reason so the seller knows how to improve their listing.
            </p>
            <textarea
              className="w-full border border-gray-300 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-red-400 h-28 resize-none"
              placeholder="e.g. Images are unclear, description is incomplete, price seems unrealistic..."
              value={rejectReason}
              onChange={e => setRejectReason(e.target.value)}
              autoFocus
            />
            <div className="flex gap-3 mt-4">
              <button onClick={rejectAuction}
                className="flex-1 py-2.5 bg-red-600 text-white font-semibold rounded-xl hover:bg-red-700">
                Reject & Notify Seller
              </button>
              <button onClick={() => { setRejectModal(null); setRejectReason(""); }}
                className="flex-1 py-2.5 bg-gray-100 text-gray-700 font-semibold rounded-xl hover:bg-gray-200">
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Role Change Modal ───────────────────────────── */}
      {roleModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-6">
            <h3 className="text-lg font-bold text-gray-800 mb-2">Change Role</h3>
            <p className="text-sm text-gray-500 mb-4">
              Changing role for <strong>{roleModal.name}</strong>
            </p>
            <div className="space-y-2">
              {["bidder","seller","admin"].map(r => (
                <button key={r} onClick={() => changeRole(roleModal.id, r)}
                  className={`w-full py-3 rounded-xl text-sm font-semibold capitalize transition-all
                    ${roleModal.role === r
                      ? "bg-blue-600 text-white"
                      : "bg-gray-100 text-gray-700 hover:bg-blue-50 hover:text-blue-700"}`}>
                  {r} {roleModal.role === r && "✓ current"}
                </button>
              ))}
            </div>
            <button onClick={() => setRoleModal(null)}
              className="w-full mt-3 py-2 text-sm text-gray-400 hover:text-gray-600">
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
