// Optional shared state. Without REDIS_URL everything runs in memory (fine for one server).
// With REDIS_URL, rate limits and live updates are shared by every server instance.
const { createClient } = require("redis");

async function connectRedis() {
  const url = process.env.REDIS_URL;
  if (!url) return null;

  let connectedOnce = false;
  const client = createClient({
    url,
    // If Redis drops while running, keep retrying in the background. If it cannot be reached
    // at all when the server starts, give up at once: the setting is wrong, say so.
    socket: {
      connectTimeout: 3000,
      reconnectStrategy: (retries) => connectedOnce ? Math.min(retries * 200, 3000) : new Error("Redis is not reachable"),
    },
    // While Redis is down, commands fail immediately instead of waiting in a queue (which
    // would make every request hang). Rate limiting then lets requests through.
    disableOfflineQueue: true,
  });
  client.on("error", (err) => console.error("❌ Redis:", err.message));
  await client.connect();
  connectedOnce = true;
  console.log("✅ Redis connected — rate limits and live updates are shared across servers");
  return client;
}

module.exports = { connectRedis };
