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

    // "auth" is a function, so every (re)connection sends the NEWEST token,
    // not the one that was current when the page first loaded.
    const newSocket = io(window.location.origin, {
      auth:       (cb) => cb({ token: localStorage.getItem("bw_access_token") || "" }),
      transports: ["websocket", "polling"],
      reconnection:         true,
      reconnectionAttempts: Infinity,   // a server restart longer than a few seconds must not end live updates
      reconnectionDelay:    1000,
      reconnectionDelayMax: 10000,
    });

    newSocket.on("connect", () => {
      setConnected(true);
      // Rooms are lost on every disconnect, so the private room is rejoined each time
      if (localStorage.getItem("bw_access_token")) {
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
