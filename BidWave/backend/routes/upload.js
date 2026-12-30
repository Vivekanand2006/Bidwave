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
    cb(null, unique + EXT[file.mimetype]); // never trust the uploaded file's own extension
  },
});

const EXT = { "image/jpeg": ".jpg", "image/jpg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif" };

// Check the first bytes of the file too: the Content-Type header is set by the client
const MAGIC = [
  (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,                       // jpeg
  (b) => b.slice(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])), // png
  (b) => b.slice(0, 4).toString() === "GIF8",                                    // gif
  (b) => b.slice(0, 4).toString() === "RIFF" && b.slice(8, 12).toString() === "WEBP", // webp
];
const looksLikeImage = (file) => {
  try {
    const fd = fs.openSync(file.path, "r");
    const buf = Buffer.alloc(12);
    fs.readSync(fd, buf, 0, 12, 0);
    fs.closeSync(fd);
    return MAGIC.some(check => check(buf));
  } catch { return false; }
};
const rejectFakes = (files) => {
  const bad = files.filter(f => !looksLikeImage(f));
  bad.forEach(f => fs.unlink(f.path, () => {}));
  return bad.length > 0;
};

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
  if (rejectFakes([req.file])) {
    return res.status(400).json({ error: "File content is not a valid image." });
  }
  const imageUrl = `${process.env.BACKEND_URL || ""}/uploads/${req.file.filename}`;
  res.json({ url: imageUrl, filename: req.file.filename });
});

// ── POST /api/upload/images (multiple) ───────────────────
router.post("/images", verifyToken, upload.array("images", 5), (req, res) => {
  if (!req.files || req.files.length === 0) {
    return res.status(400).json({ error: "No image files provided." });
  }
  if (rejectFakes(req.files)) {
    return res.status(400).json({ error: "File content is not a valid image." });
  }
  const urls = req.files.map(f => ({
    url:      `${process.env.BACKEND_URL || ""}/uploads/${f.filename}`,
    filename: f.filename,
  }));
  res.json({ urls });
});

// Turn upload errors (too large, wrong type) into clear 400 responses
router.use((err, req, res, next) => {
  if (err instanceof multer.MulterError || /Only image files/.test(err.message)) {
    return res.status(400).json({ error: err.code === "LIMIT_FILE_SIZE" ? "Image must be 5 MB or smaller." : err.message });
  }
  next(err);
});

module.exports = router;
