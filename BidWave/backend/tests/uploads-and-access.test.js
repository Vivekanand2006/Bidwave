const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const h = require("./helpers");

let srv, api, seller, other, admin;
before(async () => {
  srv = await h.startServer({ port: 5108, env: { BACKEND_URL: "http://localhost:5108" } }); api = h.client(srv.base);
  seller = await h.makeUser("seller"); other = await h.makeUser("bidder"); admin = await h.makeUser("admin");
});
after(async () => { await srv.stop(); await h.pool.end(); });

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const upload = async (user, { name = "pic.png", type = "image/png", data = PNG, field = "image", path_ = "/api/upload/image" } = {}) => {
  const form = new FormData();
  form.append(field, new Blob([data], { type }), name);
  const res = await fetch(srv.base + path_, { method: "POST", headers: user ? { Authorization: `Bearer ${user.token}` } : {}, body: form });
  return { status: res.status, body: await res.json().catch(() => null) };
};

// ── Uploads ──────────────────────────────────────────────
test("a real PNG is accepted and gets a safe .png name", async () => {
  const r = await upload(other);
  assert.equal(r.status, 200);
  assert.match(r.body.filename, /\.png$/);
});

test("uploading needs a login", async () => {
  assert.equal((await upload(null)).status, 401);
});

test("an HTML file pretending to be an image (fake type) is rejected by content check", async () => {
  const r = await upload(other, { name: "evil.html", type: "image/png", data: Buffer.from("<script>alert(1)</script>") });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /not a valid image/);
});

test("a real image with a dangerous filename is saved with a safe extension", async () => {
  const r = await upload(other, { name: "x.html", type: "image/png" });
  assert.equal(r.status, 200);
  assert.match(r.body.filename, /\.png$/);
  assert.ok(!/html/.test(r.body.filename));
});

test("non-image types are rejected by type", async () => {
  for (const [name, type] of [["a.html", "text/html"], ["a.svg", "image/svg+xml"], ["a.js", "application/javascript"], ["a.php", "application/x-php"]]) {
    assert.equal((await upload(other, { name, type, data: Buffer.from("x") })).status, 400, type);
  }
});

test("files over 5 MB are rejected with a clear message", async () => {
  const big = Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024 + 10)]);
  const r = await upload(other, { data: big });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /5 MB/);
});

test("a rejected upload is deleted from disk", async () => {
  const dir = path.join(h.ROOT, "uploads");
  const before = fs.readdirSync(dir).length;
  await upload(other, { name: "evil.png", type: "image/png", data: Buffer.from("not an image at all") });
  assert.equal(fs.readdirSync(dir).length, before);
});

test("uploaded files are served locked down (no scripts, no sniffing)", async () => {
  const r = await upload(other);
  const res = await fetch(srv.base + "/uploads/" + r.body.filename);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-security-policy"), /sandbox/);
  assert.match(res.headers.get("content-security-policy"), /default-src 'none'/);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("cross-origin-resource-policy"), "cross-origin");
});

test("multiple-image upload checks every file", async () => {
  const form = new FormData();
  form.append("images", new Blob([PNG], { type: "image/png" }), "a.png");
  form.append("images", new Blob([Buffer.from("<html>")], { type: "image/png" }), "b.png");
  const res = await fetch(srv.base + "/api/upload/images", { method: "POST", headers: { Authorization: `Bearer ${other.token}` }, body: form });
  assert.equal(res.status, 400);
});

// ── Who can see which auctions ───────────────────────────
test("the public list only accepts public statuses", async () => {
  assert.equal((await api.get("/api/auctions?status=pending_approval")).status, 400);
  assert.equal((await api.get("/api/auctions?status=cancelled")).status, 400);
  assert.equal((await api.get("/api/auctions?status=draft")).status, 400);
  for (const s of ["active", "closed", "sold"]) assert.equal((await api.get(`/api/auctions?status=${s}`)).status, 200);
});

test("a pending auction is invisible to the public but visible to its seller and admins", async () => {
  const a = await h.makeAuction(seller.id, { status: "pending_approval" });
  assert.equal((await api.get(`/api/auctions/${a.id}`)).status, 404);
  assert.equal((await api.get(`/api/auctions/${a.id}`, { token: other.token })).status, 404);
  assert.equal((await api.get(`/api/auctions/${a.id}`, { token: seller.token })).status, 200);
  assert.equal((await api.get(`/api/auctions/${a.id}`, { token: admin.token })).status, 200);
});

test("active auctions stay visible to everyone, even with a bad token", async () => {
  const a = await h.makeAuction(seller.id);
  assert.equal((await api.get(`/api/auctions/${a.id}`)).status, 200);
  assert.equal((await api.get(`/api/auctions/${a.id}`, { token: "garbage" })).status, 200);
});

test("page size is capped so nobody can request the whole table", async () => {
  for (let i = 0; i < 3; i++) await h.makeAuction(seller.id);
  const r = await api.get("/api/auctions?limit=100000&page=-5");
  assert.equal(r.status, 200);
  assert.ok(r.body.auctions.length <= 50);
  assert.equal(r.body.pagination.limit, 50);
  assert.equal(r.body.pagination.page, 1);
  assert.equal((await api.get("/api/auctions?limit=abc&page=xyz")).status, 200);
});

test("search text and sort fields cannot inject SQL", async () => {
  for (const q of ["'; DROP TABLE auctions; --", "%' OR '1'='1", "\\"]) {
    assert.equal((await api.get("/api/auctions?search=" + encodeURIComponent(q))).status, 200);
  }
  assert.equal((await api.get("/api/auctions?sort=id;DROP TABLE users&order=DESC")).status, 200);
  assert.equal((await api.get("/api/auctions?category=" + encodeURIComponent("x' OR 1=1 --"))).status, 200);
  assert.ok((await h.pool.query("SELECT count(*)::int n FROM auctions")).rows[0].n > 0);
});

// ── Creating and changing auctions ───────────────────────
const create = (user, over = {}) => api.post("/api/auctions", { token: user.token, body: {
  title: "Nice lamp", startPrice: 500, bidIncrement: 10, endTime: new Date(Date.now() + 86400000).toISOString(), ...over } });

test("creating an auction starts it as pending approval", async () => {
  const r = await create(seller);
  assert.equal(r.status, 201);
  assert.equal(r.body.status, "pending_approval");
});

test("auction input is validated: increment, reserve, price limits, end time", async () => {
  for (const over of [{ bidIncrement: 0 }, { bidIncrement: "0" }, { bidIncrement: -5 }, { startPrice: 0 }, { startPrice: 1e12 }, { reservePrice: 100 }, { reservePrice: 0 }, { buyNowPrice: 0 },
                       { endTime: new Date(Date.now() - 1000).toISOString() }, { endTime: "tomorrow" }, { title: "   " }]) {
    assert.equal((await create(seller, over)).status, 400, JSON.stringify(over));
  }
});

test("a seller can edit an auction with no bids, but not one that has bids", async () => {
  const a = await h.makeAuction(seller.id);
  assert.equal((await api.put(`/api/auctions/${a.id}`, { token: seller.token, body: { title: "New title" } })).status, 200);
  await h.pool.query("UPDATE auctions SET total_bids = 1 WHERE id = $1", [a.id]);
  assert.equal((await api.put(`/api/auctions/${a.id}`, { token: seller.token, body: { title: "Sneaky" } })).status, 400);
  assert.equal((await api.del(`/api/auctions/${a.id}`, { token: seller.token })).status, 400);
});

test("only the owner or an admin can edit or cancel an auction", async () => {
  const a = await h.makeAuction(seller.id); const rival = await h.makeUser("seller");
  assert.equal((await api.put(`/api/auctions/${a.id}`, { token: rival.token, body: { title: "Hijack" } })).status, 403);
  assert.equal((await api.del(`/api/auctions/${a.id}`, { token: rival.token })).status, 403);
  assert.equal((await api.del(`/api/auctions/${a.id}`, { token: admin.token })).status, 200);
});

test("an edit and a bid at the same moment never both succeed", async () => {
  const bidders = await Promise.all(Array.from({ length: 10 }, () => h.makeUser()));
  for (let round = 0; round < 5; round++) {
    const a = await h.makeAuction(seller.id);
    const calls = [api.del(`/api/auctions/${a.id}`, { token: seller.token }),
      ...bidders.map(b => api.post("/api/bids", { token: b.token, body: { auctionId: a.id, amount: 1010 } }))];
    const [cancel, ...bids] = await Promise.all(calls);
    const row = await h.dbAuction(a.id);
    const placed = bids.filter(r => r.status === 201).length;
    if (cancel.status === 200) assert.equal(placed, 0, "a bid was accepted on a cancelled auction");
    else assert.equal(row.status, "active");
    assert.equal(row.total_bids, placed);
  }
});

test("bad ids in the URL give 400, never a database error", async () => {
  for (const u of ["/api/auctions/abc", "/api/bids/auction/abc", "/api/auctions/1e999", "/api/auctions/99999999999", "/api/bids/auction/99999999999"]) {
    const r = await api.get(u); assert.ok([400, 404].includes(r.status), `${u} -> ${r.status}`);
  }
  assert.equal((await api.post("/api/users/watchlist/abc", { token: other.token })).status, 400);
  assert.equal((await api.post("/api/users/watchlist/99999999999", { token: other.token })).status, 400);
  assert.equal((await api.put("/api/admin/auctions/99999999999/approve", { token: admin.token })).status, 400);
  assert.equal((await api.put("/api/admin/auctions/abc/reject", { token: admin.token, body: { reason: "x" } })).status, 400);
  assert.equal((await api.post("/api/bids", { token: other.token, body: { auctionId: 99999999999, amount: 5 } })).status, 400);
  assert.equal((await api.put("/api/users/notifications/abc/read", { token: other.token })).status, 400);
});
