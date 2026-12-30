// Checks the settings before the server starts, so a bad configuration fails loudly at
// startup instead of showing up later as strange errors (or, worse, as weak security).
const PLACEHOLDER = /your_super_secret|changeme|change_me|secret_key_here|^secret$|^password$/i;

function validateConfig(env = process.env) {
  const production = env.NODE_ENV === "production";
  const errors = [], warnings = [];
  const problem = (msg, fatalInDev = false) => ((production || fatalInDev) ? errors : warnings).push(msg);

  for (const key of ["JWT_SECRET", "JWT_REFRESH_SECRET"]) {
    const v = env[key];
    if (!v) { errors.push(`${key} is not set.`); continue; }
    if (v.length < 32)        problem(`${key} is only ${v.length} characters; use at least 32 random characters.`);
    if (PLACEHOLDER.test(v))  problem(`${key} still has the example value from .env.example.`);
  }
  if (env.JWT_SECRET && env.JWT_SECRET === env.JWT_REFRESH_SECRET) {
    problem("JWT_SECRET and JWT_REFRESH_SECRET must be different, so an access token can never be used as a refresh token.");
  }
  if (!env.DB_PASSWORD) warnings.push("DB_PASSWORD is empty.");

  if (production) {
    if (!env.FRONTEND_URL) errors.push("FRONTEND_URL must be set in production (it is the only website allowed to call the API).");
    if (env.LOAD_TEST === "true") warnings.push("LOAD_TEST=true is ignored in production: rate limits stay on.");
    if (env.TRUST_PROXY !== "true") warnings.push("TRUST_PROXY is not 'true'. If this server sits behind nginx, Render, Heroku or similar, every visitor will share one rate limit.");
    if (!env.REDIS_URL) warnings.push("REDIS_URL is not set: rate limits and live updates only work on a single server instance.");
    if (!env.STRIPE_SECRET_KEY || /your_stripe/i.test(env.STRIPE_SECRET_KEY)) warnings.push("STRIPE_SECRET_KEY is missing or still the example value: payments will fail.");
    if (!env.STRIPE_WEBHOOK_SECRET || /your_webhook/i.test(env.STRIPE_WEBHOOK_SECRET)) warnings.push("STRIPE_WEBHOOK_SECRET is missing or still the example value: payments will never be confirmed.");
  }
  return { errors, warnings, production };
}

function assertConfig(env = process.env) {
  const { errors, warnings } = validateConfig(env);
  warnings.forEach(w => console.warn("⚠️  Config:", w));
  if (errors.length) {
    errors.forEach(e => console.error("❌ Config:", e));
    console.error("Fix the settings above (see .env.example) and start again.");
    process.exit(1);
  }
}

module.exports = { validateConfig, assertConfig };
