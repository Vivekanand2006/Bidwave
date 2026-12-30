const nodemailer = require("nodemailer");
require("dotenv").config();

const transporter = nodemailer.createTransport({
  host:   process.env.EMAIL_HOST || "smtp.gmail.com",
  port:   parseInt(process.env.EMAIL_PORT) || 587,
  secure: false,
  requireTLS: true,                 // never send mail (or the SMTP password) unencrypted
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS,
  },
});

// Names and auction titles are typed by users: escape them before they go into HTML,
// otherwise someone could put a link or markup into an email that comes from BidWave.
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// Subject lines are plain text; just keep them on one line and a sensible length.
const oneLine = (v, max = 100) => String(v ?? "").replace(/[\r\n]+/g, " ").slice(0, max);
const money = (n) => `₹${Number(n).toLocaleString("en-IN")}`;
const front = () => (process.env.FRONTEND_URL || "http://localhost:5173").replace(/\/$/, "");

// ── Send outbid notification ──────────────────────────────
const sendOutbidEmail = async (email, name, auctionTitle, newPrice, auctionId) => {
  await transporter.sendMail({
    from:    `"BidWave" <${process.env.EMAIL_USER}>`,
    to:      email,
    subject: `You've been outbid on "${oneLine(auctionTitle)}"`,
    html: `
      <div style="font-family:sans-serif;max-width:480px;margin:0 auto">
        <h2 style="color:#1e40af">🔨 BidWave</h2>
        <p>Hi ${esc(name)},</p>
        <p>Someone placed a higher bid on <strong>${esc(auctionTitle)}</strong>.</p>
        <p>Current price: <strong>${money(newPrice)}</strong></p>
        <a href="${front()}/auctions/${Number(auctionId) || ""}"
           style="display:inline-block;padding:10px 20px;background:#1e40af;
                  color:#fff;border-radius:6px;text-decoration:none">
          Bid Again
        </a>
      </div>
    `,
  });
};

// ── Send auction won notification ─────────────────────────
const sendAuctionWonEmail = async (email, name, auctionTitle, amount) => {
  await transporter.sendMail({
    from:    `"BidWave" <${process.env.EMAIL_USER}>`,
    to:      email,
    subject: `🎉 You won "${oneLine(auctionTitle)}"!`,
    html: `
      <div style="font-family:sans-serif;max-width:480px;margin:0 auto">
        <h2 style="color:#16a34a">🎉 Congratulations!</h2>
        <p>Hi ${esc(name)},</p>
        <p>You won the auction for <strong>${esc(auctionTitle)}</strong>!</p>
        <p>Winning bid: <strong>${money(amount)}</strong></p>
        <p>Please complete your payment from the Won Auctions page.</p>
        <a href="${front()}/won"
           style="display:inline-block;padding:10px 20px;background:#16a34a;
                  color:#fff;border-radius:6px;text-decoration:none">
          Complete Payment
        </a>
      </div>
    `,
  });
};

module.exports = { sendOutbidEmail, sendAuctionWonEmail, esc };
