const express     = require("express");
const router      = express.Router();
const multer      = require("multer");
const path        = require("path");
const fs          = require("fs");
const verifyToken = require("../middleware/auth");

// ── Store uploads in /uploads folder ─────────────────────
const uploadDir = path.join(__dirname, "../uploads");
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename:    (req, file, cb) => {
    const unique = Date.now() + "-" + Math.round(Math.random() * 1e9);
    cb(null, unique + path.extname(file.originalname));
  },
});

const fileFilter = (req, file, cb) => {
  const allowed = ["image/jpeg", "image/jpg", "image/png", "image/webp", "image/gif"];
  if (allowed.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error("Only image files are allowed (jpg, png, webp, gif)"), false);
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB max
});

// ── POST /api/upload/image ────────────────────────────────
router.post("/image", verifyToken, upload.single("image"), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: "No image file provided." });
  }
  const imageUrl = `${process.env.BACKEND_URL || "http://localhost:5000"}/uploads/${req.file.filename}`;
  res.json({ url: imageUrl, filename: req.file.filename });
});

// ── POST /api/upload/images (multiple) ───────────────────
router.post("/images", verifyToken, upload.array("images", 5), (req, res) => {
  if (!req.files || req.files.length === 0) {
    return res.status(400).json({ error: "No image files provided." });
  }
  const urls = req.files.map(f => ({
    url:      `${process.env.BACKEND_URL || "http://localhost:5000"}/uploads/${f.filename}`,
    filename: f.filename,
  }));
  res.json({ urls });
});

module.exports = router;
