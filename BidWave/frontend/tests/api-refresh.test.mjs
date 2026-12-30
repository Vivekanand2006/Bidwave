// Tests the token-refresh logic in src/api.js without a browser or a real server.
// Run:  node --test tests/
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import axios from "axios";

// ── Fake browser pieces ──────────────────────────────────
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear(),
};
globalThis.window = { location: { href: "/" } };

// ── Fake server ──────────────────────────────────────────
let server;
const reply = (config, status, data) => {
  const res = { data, status, statusText: "", headers: {}, config, request: {} };
  return status >= 200 && status < 300 ? Promise.resolve(res)
    : Promise.reject(Object.assign(new Error("HTTP " + status), { config, response: res, isAxiosError: true }));
};
axios.defaults.adapter = async (config) => {
  const url = config.url;
  const auth = (config.headers?.Authorization || config.headers?.get?.("Authorization") || "").toString();
  server.calls.push(url);
  if (url.endsWith("/auth/logout")) server.logoutBody = config.data;
  if (url.endsWith("/auth/refresh")) {
    server.refreshCalls++;
    await new Promise(r => setTimeout(r, 30));
    if (server.refreshStatus) return reply(config, server.refreshStatus, { error: "server trouble" });
    if (server.refreshFails) return reply(config, 403, { error: "nope" });
    const body = typeof config.data === "string" ? JSON.parse(config.data) : config.data;
    if (body.refreshToken !== server.validRefresh) return reply(config, 403, { error: "reuse detected" }); // like the real server
    server.validAccess = "access-" + (++server.n); server.validRefresh = "refresh-" + server.n;
    return reply(config, 200, { accessToken: server.validAccess, refreshToken: server.validRefresh });
  }
  if (server.disabled) return reply(config, 401, { error: "disabled", code: "ACCOUNT_DISABLED" });
  if (!server.alwaysExpired && auth === `Bearer ${server.validAccess}`) return reply(config, 200, { ok: true, url });
  return reply(config, 401, { error: "expired", code: "TOKEN_EXPIRED" });
};

const { default: API } = await import("../src/api.js");

beforeEach(() => {
  store.clear(); globalThis.window.location.href = "/";
  server = { calls: [], refreshCalls: 0, n: 1, validAccess: "access-1", validRefresh: "refresh-1", refreshFails: false, refreshStatus: 0, disabled: false, alwaysExpired: false };
  localStorage.setItem("bw_access_token", "expired-token");
  localStorage.setItem("bw_refresh_token", "refresh-1");
});

test("10 requests that all find the token expired trigger ONE refresh and all succeed", async () => {
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) => API.get("/users/me?i=" + i)));
  assert.equal(results.length, 10);
  assert.equal(server.refreshCalls, 1);
  assert.equal(localStorage.getItem("bw_access_token"), "access-2");
  assert.equal(localStorage.getItem("bw_refresh_token"), "refresh-2");
  assert.equal(window.location.href, "/");               // not sent to the login page
});

test("a later expiry refreshes again (the lock is released)", async () => {
  await API.get("/a");
  server.validAccess = "access-9";                       // token expires again
  await API.get("/b");
  assert.equal(server.refreshCalls, 2);
});

test("if another tab already refreshed, this tab uses that token instead of refreshing", async () => {
  localStorage.setItem("bw_access_token", "expired-token");
  const request = API.get("/slow");
  // before the interceptor runs its refresh, 'another tab' stores a fresh token
  server.validAccess = "access-from-other-tab";
  localStorage.setItem("bw_access_token", "access-from-other-tab");
  await request;
  assert.equal(server.refreshCalls, 0);
});

test("when the refresh token is rejected the session is cleared and the user goes to /login", async () => {
  server.refreshFails = true;
  await assert.rejects(API.get("/users/me"));
  assert.equal(localStorage.getItem("bw_access_token"), null);
  assert.equal(localStorage.getItem("bw_refresh_token"), null);
  assert.equal(window.location.href, "/login");
});

test("a suspended account is signed out straight away", async () => {
  server.disabled = true;
  await assert.rejects(API.get("/users/me"));
  assert.equal(localStorage.getItem("bw_access_token"), null);
  assert.equal(window.location.href, "/login");
});

test("a request is retried only once (no endless loop)", async () => {
  server.alwaysExpired = true;                           // refresh 'works' but the server keeps refusing the token
  const before = server.calls.length;
  await assert.rejects(API.get("/forever"));
  assert.ok(server.calls.length - before <= 3, `made ${server.calls.length - before} calls`);
});

test("a server error while refreshing does NOT sign the user out", async () => {
  server.refreshStatus = 500;
  await assert.rejects(API.get("/users/me"));
  assert.equal(localStorage.getItem("bw_access_token"), "expired-token");   // session kept
  assert.equal(localStorage.getItem("bw_refresh_token"), "refresh-1");
  assert.equal(window.location.href, "/");                                  // still on the same page
});

test("logout sends this device's refresh token so only this device is signed out", async () => {
  server.validAccess = "expired-token";
  const { logout } = await import("../src/api.js");
  await logout();
  assert.equal(JSON.parse(server.logoutBody).refreshToken, "refresh-1");
});
