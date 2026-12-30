import { useState, useEffect } from "react";
import { getMe, setup2FA, verify2FA, disable2FA, getSessions, revokeSession, logoutAll } from "../api";
import { useAuth } from "../context/AuthContext";
import toast from "react-hot-toast";

export default function Security() {
  const [enabled, setEnabled] = useState(null);   // null = still loading
  const [setup,   setSetup]   = useState(null);   // { qrCode, secret } while enabling
  const [code,    setCode]    = useState("");
  const [password, setPassword] = useState("");
  const [busy,    setBusy]    = useState(false);
  const [devices, setDevices] = useState([]);
  const { logoutUser } = useAuth();

  const loadDevices = () => getSessions().then(r => setDevices(r.data)).catch(() => {});
  useEffect(() => { loadDevices(); }, []);

  const signOutDevice = async (id) => {
    try { await revokeSession(id); toast.success("Device signed out."); loadDevices(); }
    catch (err) { toast.error(err.response?.data?.error || "Could not sign out that device."); }
  };
  const signOutEverywhere = async () => {
    if (!window.confirm("Sign out of every device, including this one?")) return;
    try { await logoutAll(); } catch { /* the session is gone either way */ }
    logoutUser();
    window.location.href = "/login";
  };

  useEffect(() => {
    getMe().then(res => setEnabled(!!res.data.two_fa_enabled)).catch(() => setEnabled(false));
  }, []);

  const fail = (err, fallback) => toast.error(err.response?.data?.error || fallback);

  const start = async () => {
    setBusy(true);
    try { setSetup((await setup2FA()).data); }
    catch (err) { fail(err, "Could not start setup."); }
    finally { setBusy(false); }
  };

  const confirm = async () => {
    setBusy(true);
    try {
      await verify2FA({ token: code });
      toast.success("Two-factor login is now on.");
      setEnabled(true); setSetup(null); setCode("");
    } catch (err) { fail(err, "Invalid code."); }
    finally { setBusy(false); }
  };

  const turnOff = async () => {
    setBusy(true);
    try {
      await disable2FA({ password, token: code });
      toast.success("Two-factor login is now off.");
      setEnabled(false); setCode(""); setPassword("");
    } catch (err) { fail(err, "Could not turn off 2FA."); }
    finally { setBusy(false); }
  };

  const input = "w-full border border-gray-300 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500";
  const button = "px-5 py-2.5 bg-blue-600 text-white text-sm font-semibold rounded-xl hover:bg-blue-700 disabled:opacity-60";

  return (
    <div className="max-w-lg mx-auto px-4 py-10">
      <h1 className="text-2xl font-bold text-gray-800 mb-1">Security</h1>
      <p className="text-sm text-gray-500 mb-6">Two-factor login asks for a code from an authenticator app (Google Authenticator, Authy) after your password.</p>

      <div className="bg-white rounded-2xl border border-gray-200 p-6">
        {enabled === null && <p className="text-sm text-gray-400">Loading…</p>}

        {enabled === false && !setup && (
          <>
            <p className="text-sm text-gray-600 mb-4">Two-factor login is <strong>off</strong>.</p>
            <button onClick={start} disabled={busy} className={button}>Turn on 2FA</button>
          </>
        )}

        {enabled === false && setup && (
          <>
            <p className="text-sm text-gray-600 mb-3">1. Scan this QR code with your authenticator app.</p>
            <img src={setup.qrCode} alt="2FA QR code" className="mx-auto w-48 h-48 mb-2" />
            <p className="text-xs text-gray-400 text-center mb-4 break-all">Or type this key: {setup.secret}</p>
            <p className="text-sm text-gray-600 mb-2">2. Enter the 6-digit code it shows.</p>
            <input className={input + " mb-3 text-center tracking-widest"} maxLength={6} inputMode="numeric" placeholder="000000"
              value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ""))} />
            <button onClick={confirm} disabled={busy || code.length !== 6} className={button}>Confirm and turn on</button>
          </>
        )}

        {enabled === true && (
          <>
            <p className="text-sm text-green-700 mb-4">✅ Two-factor login is <strong>on</strong>.</p>
            <p className="text-sm text-gray-600 mb-2">To turn it off, enter your password and a current code.</p>
            <input type="password" className={input + " mb-3"} placeholder="Password" autoComplete="current-password"
              value={password} onChange={e => setPassword(e.target.value)} />
            <input className={input + " mb-3 text-center tracking-widest"} maxLength={6} inputMode="numeric" placeholder="000000"
              value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ""))} />
            <button onClick={turnOff} disabled={busy || !password || code.length !== 6}
              className="px-5 py-2.5 bg-red-600 text-white text-sm font-semibold rounded-xl hover:bg-red-700 disabled:opacity-60">Turn off 2FA</button>
          </>
        )}
      </div>

      <h2 className="text-lg font-bold text-gray-800 mt-8 mb-1">Signed-in devices</h2>
      <p className="text-sm text-gray-500 mb-3">Everywhere your account is currently signed in. Sign out any you do not recognise.</p>
      <div className="bg-white rounded-2xl border border-gray-200 divide-y">
        {devices.length === 0 && <p className="p-4 text-sm text-gray-400">No other sessions.</p>}
        {devices.map(d => (
          <div key={d.id} className="p-4 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm text-gray-700 truncate">{d.user_agent || "Unknown device"}</p>
              <p className="text-xs text-gray-400">Last active {new Date(d.last_used_at).toLocaleString()}</p>
            </div>
            <button onClick={() => signOutDevice(d.id)}
              className="text-xs px-3 py-1.5 border border-gray-300 rounded-lg hover:bg-gray-50 shrink-0">Sign out</button>
          </div>
        ))}
      </div>
      <button onClick={signOutEverywhere}
        className="mt-3 text-sm text-red-600 hover:underline">Sign out of all devices</button>
    </div>
  );
}
