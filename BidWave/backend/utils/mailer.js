const nodemailer = require("nodemailer");
require("dotenv").config();

const transporter = nodemailer.createTransport({
  host:   process.env.EMAIL_HOST || "smtp.gmail.com",
  port:   parseInt(process.env.EMAIL_PORT) || 587,
  secure: false,
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS,
  },
});

// ── Send OTP email ────────────────────────────────────────
const sendOTP = async (email, otp, name) => {
  await transporter.sendMail({
    from:    `"BidWave" <${process.env.EMAIL_USER}>`,
    to:      email,
    subject: "BidWave — Your Login OTP",
    html: `
      <div style="font-family:sans-serif;max-width:480px;margin:0 auto">
        <h2 style="color:#1e40af">🔨 BidWave</h2>
        <p>Hi ${name},</p>
        <p>Your one-time login code is:</p>
        <div style="font-size:36px;font-weight:bold;letter-spacing:8px;
                    color:#1e40af;padding:16px;background:#eff6ff;
                    border-radius:8px;text-align:center">${otp}</div>
        <p style="color:#6b7280;font-size:13px">
          Valid for 10 minutes. Do not share this code with anyone.
        </p>
      </div>
    `,
  });
};

// ── Send outbid notification ──────────────────────────────
const sendOutbidEmail = async (email, name, auctionTitle, newPrice) => {
  await transporter.sendMail({
    from:    `"BidWave" <${process.env.EMAIL_USER}>`,
    to:      email,
    subject: `You've been outbid on "${auctionTitle}"`,
    html: `
      <div style="font-family:sans-serif;max-width:480px;margin:0 auto">
        <h2 style="color:#1e40af">🔨 BidWave</h2>
        <p>Hi ${name},</p>
        <p>Someone placed a higher bid on <strong>${auctionTitle}</strong>.</p>
        <p>Current price: <strong>₹${Number(newPrice).toLocaleString("en-IN")}</strong></p>
        <a href="${process.env.FRONTEND_URL}/auctions"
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
    subject: `🎉 You won "${auctionTitle}"!`,
    html: `
      <div style="font-family:sans-serif;max-width:480px;margin:0 auto">
        <h2 style="color:#16a34a">🎉 Congratulations!</h2>
        <p>Hi ${name},</p>
        <p>You won the auction for <strong>${auctionTitle}</strong>!</p>
        <p>Winning bid: <strong>₹${Number(amount).toLocaleString("en-IN")}</strong></p>
        <p>Please complete your payment within 24 hours.</p>
        <a href="${process.env.FRONTEND_URL}/won-auctions"
           style="display:inline-block;padding:10px 20px;background:#16a34a;
                  color:#fff;border-radius:6px;text-decoration:none">
          Complete Payment
        </a>
      </div>
    `,
  });
};

module.exports = { sendOTP, sendOutbidEmail, sendAuctionWonEmail };
