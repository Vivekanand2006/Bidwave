import { createContext, useContext, useState, useEffect, useCallback } from "react";
import { getMe } from "../api";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user,    setUser]    = useState(null);
  const [loading, setLoading] = useState(true);

  // Restore session on app load
  useEffect(() => {
    const token = localStorage.getItem("bw_access_token");
    if (token) {
      getMe()
        .then(res => setUser(res.data))
        .catch(() => {
          // Token invalid or expired — clear everything
          localStorage.removeItem("bw_access_token");
          localStorage.removeItem("bw_refresh_token");
          localStorage.removeItem("bw_user");
          setUser(null);
        })
        .finally(() => setLoading(false));
    } else {
      setLoading(false);
    }
  }, []);

  // Listen for storage changes — handles multiple tabs
  useEffect(() => {
    const handleStorage = (e) => {
      if (e.key === "bw_access_token") {
        if (!e.newValue) {
          // Token removed in another tab — log out this tab too
          setUser(null);
        } else if (e.newValue !== e.oldValue) {
          // New login in another tab — reload user
          getMe()
            .then(res => setUser(res.data))
            .catch(() => setUser(null));
        }
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  const loginUser = useCallback((tokens, userData) => {
    localStorage.setItem("bw_access_token",  tokens.accessToken);
    localStorage.setItem("bw_refresh_token", tokens.refreshToken);
    setUser(userData);
  }, []);

  const logoutUser = useCallback(() => {
    localStorage.removeItem("bw_access_token");
    localStorage.removeItem("bw_refresh_token");
    setUser(null);
  }, []);

  return (
    <AuthContext.Provider value={{ user, setUser, loginUser, logoutUser, loading }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
