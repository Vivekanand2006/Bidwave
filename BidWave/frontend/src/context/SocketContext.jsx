import { createContext, useContext, useEffect, useRef, useState } from "react";
import { io } from "socket.io-client";
import { useAuth } from "./AuthContext";

const SocketContext = createContext(null);

export function SocketProvider({ children }) {
  const { user }          = useAuth();
  const socketRef         = useRef(null);
  const [connected, setConnected] = useState(false);
  const [socket,    setSocket]    = useState(null);

  useEffect(() => {
    // Disconnect existing socket before creating new one
    if (socketRef.current) {
      socketRef.current.disconnect();
      socketRef.current = null;
    }

    // Create new socket with current token
    const token = localStorage.getItem("bw_access_token");

    const newSocket = io(window.location.origin, {
      auth:       { token: token || "" },
      transports: ["websocket", "polling"],
      reconnection:        true,
      reconnectionAttempts: 5,
      reconnectionDelay:    1000,
    });

    newSocket.on("connect", () => {
      setConnected(true);
      // Join personal room for notifications if logged in
      if (user?.id) {
        newSocket.emit("join_user_room");
      }
    });

    newSocket.on("disconnect", () => setConnected(false));

    newSocket.on("connect_error", (err) => {
      console.log("Socket connection error:", err.message);
    });

    socketRef.current = newSocket;
    setSocket(newSocket);

    return () => {
      newSocket.disconnect();
    };
  }, [user?.id]); // Reconnect when user changes (login/logout/switch account)

  return (
    <SocketContext.Provider value={{ socket, connected }}>
      {children}
    </SocketContext.Provider>
  );
}

export const useSocket = () => useContext(SocketContext);
