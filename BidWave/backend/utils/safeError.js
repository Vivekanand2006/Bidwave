// Returns a message that is safe to send to a client.
// In production the real error is only logged on the server.
module.exports = function safeError(err, fallback = "Something went wrong. Please try again.") {
  console.error("Error:", err && err.message);
  return process.env.NODE_ENV === "production" ? fallback : (err && err.message) || fallback;
};
