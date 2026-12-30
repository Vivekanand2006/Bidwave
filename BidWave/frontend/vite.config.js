import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const backend = "http://localhost:5000";

export default defineConfig({
  plugins: [react()],
  // Component tests (npm test): React pages rendered in a simulated browser
  test: {
    environment: "jsdom",
    setupFiles: ["./tests/setup.js"],
    include: ["tests/**/*.spec.jsx"],
    css: false,
  },
  server: {
    port: 5173,
    proxy: {
      "/api":       { target: backend, changeOrigin: true },
      // Live bidding: the page connects to its own origin, so the dev server must forward the socket too
      "/socket.io": { target: backend, ws: true, changeOrigin: true },
      "/uploads":   { target: backend, changeOrigin: true },
    },
  },
});
