import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { createAuction, getCategories, uploadImage } from "../api";
import toast from "react-hot-toast";

// Defined OUTSIDE the page: a component created inside another component is a brand-new
// component on every render, which makes the browser drop the input focus after each key press.
const Field = ({ label, required, hint, ...props }) => (
  <div className="mb-4">
    <label className="block text-sm font-medium text-gray-700 mb-1">
      {label}{required && <span className="text-red-500 ml-0.5">*</span>}
    </label>
    <input
      className="w-full border border-gray-300 rounded-xl px-4 py-2.5 text-sm
                 focus:outline-none focus:ring-2 focus:ring-blue-500"
      {...props}
    />
    {hint && <p className="text-xs text-gray-400 mt-1">{hint}</p>}
  </div>
);

export default function CreateAuction() {
  const navigate    = useNavigate();
  const [categories, setCategories] = useState([]);
  const [loading,    setLoading]    = useState(false);
  const [uploading,  setUploading]  = useState(false);
  const [imageUrl,   setImageUrl]   = useState("");
  const [imagePreview, setImagePreview] = useState("");

  const [form, setForm] = useState({
    title: "", description: "", categoryId: "",
    startPrice: "", reservePrice: "", bidIncrement: "1",
    buyNowPrice: "", endTime: "",
  });
  const set = k => e => setForm({ ...form, [k]: e.target.value });

  useEffect(() => {
    getCategories().then(res => setCategories(res.data)).catch(() => {});
  }, []);

  // ── Image upload handler ───────────────────────────────
  const handleImageUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    // Preview immediately
    const reader = new FileReader();
    reader.onload = (ev) => setImagePreview(ev.target.result);
    reader.readAsDataURL(file);

    // Upload to server
    setUploading(true);
    const formData = new FormData();
    formData.append("image", file);

    try {
      const res = await uploadImage(formData);   // shared client: works on any host and refreshes expired tokens
      setImageUrl(res.data.url);
      toast.success("Image uploaded!");
    } catch (err) {
      toast.error(err.response?.data?.error || "Image upload failed. Try again.");
      setImagePreview("");
    } finally {
      setUploading(false);
    }
  };

  const removeImage = () => {
    setImageUrl("");
    setImagePreview("");
  };

  // ── Submit auction ─────────────────────────────────────
  const handle = async () => {
    if (!form.title || !form.startPrice || !form.endTime) {
      toast.error("Title, start price and end time are required.");
      return;
    }
    if (new Date(form.endTime) <= new Date()) {
      toast.error("End time must be in the future.");
      return;
    }
    const start = Number(form.startPrice), reserve = Number(form.reservePrice), buyNow = Number(form.buyNowPrice);
    if (form.reservePrice && reserve < start) { toast.error("Reserve price cannot be lower than the start price."); return; }
    if (form.buyNowPrice && buyNow <= Math.max(start, reserve || 0)) {
      toast.error("Buy Now price must be higher than the start and reserve price."); return;
    }
    setLoading(true);
    try {
      // The date picker gives local time with no time zone. Convert it here, in the user's
      // own browser, so the server never has to guess which time zone was meant.
      await createAuction({ ...form, endTime: new Date(form.endTime).toISOString(), imageUrl });
      toast.success("Auction submitted for admin approval! 🎉");
      toast("You'll be notified once it goes live.", { icon: "📧", duration: 4000 });
      navigate("/dashboard");
    } catch (err) {
      toast.error(err.response?.data?.error || "Failed to create auction.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-2xl mx-auto px-4 py-8">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-800">Create Auction</h1>
        <div className="mt-2 p-3 bg-amber-50 border border-amber-200 rounded-xl text-sm text-amber-700 flex items-start gap-2">
          <span className="text-lg">⏳</span>
          <div>
            <p className="font-semibold">Admin Approval Required</p>
            <p className="text-xs mt-0.5">
              Your auction will be reviewed by our admin team before going live.
              You'll receive a notification once approved.
            </p>
          </div>
        </div>
      </div>

      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 space-y-1">

        {/* Image Upload */}
        <div className="mb-6">
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Item Image
          </label>
          {imagePreview ? (
            <div className="relative">
              <img
                src={imagePreview}
                alt="Preview"
                className="w-full h-52 object-cover rounded-xl border border-gray-200"
              />
              <button
                onClick={removeImage}
                className="absolute top-2 right-2 w-8 h-8 bg-red-500 text-white rounded-full
                           flex items-center justify-center hover:bg-red-600 text-sm font-bold"
              >
                ✕
              </button>
              {uploading && (
                <div className="absolute inset-0 bg-black bg-opacity-40 rounded-xl flex items-center justify-center">
                  <div className="text-white text-sm font-medium">Uploading...</div>
                </div>
              )}
              {imageUrl && !uploading && (
                <div className="absolute bottom-2 left-2 bg-green-600 text-white text-xs px-2 py-1 rounded-lg">
                  ✅ Uploaded
                </div>
              )}
            </div>
          ) : (
            <label className="flex flex-col items-center justify-center w-full h-40
                              border-2 border-dashed border-gray-300 rounded-xl
                              cursor-pointer hover:border-blue-400 hover:bg-blue-50 transition-colors">
              <span className="text-4xl mb-2">📷</span>
              <span className="text-sm text-gray-500 font-medium">Click to upload image</span>
              <span className="text-xs text-gray-400 mt-1">JPG, PNG, WebP up to 5MB</span>
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={handleImageUpload}
              />
            </label>
          )}
        </div>

        {/* Title */}
        <Field
          label="Title" required
          placeholder="e.g. Vintage Rolex Watch"
          value={form.title}
          onChange={set("title")}
        />

        {/* Description */}
        <div className="mb-4">
          <label className="block text-sm font-medium text-gray-700 mb-1">Description</label>
          <textarea
            className="w-full border border-gray-300 rounded-xl px-4 py-2.5 text-sm
                       focus:outline-none focus:ring-2 focus:ring-blue-500 h-28 resize-none"
            placeholder="Describe your item in detail..."
            value={form.description}
            onChange={set("description")}
          />
        </div>

        {/* Category */}
        <div className="mb-4">
          <label className="block text-sm font-medium text-gray-700 mb-1">Category</label>
          <select
            className="w-full border border-gray-300 rounded-xl px-4 py-2.5 text-sm
                       focus:outline-none focus:ring-2 focus:ring-blue-500"
            value={form.categoryId}
            onChange={set("categoryId")}
          >
            <option value="">Select a category</option>
            {categories.map(c => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </div>

        {/* Pricing */}
        <div className="grid grid-cols-2 gap-4">
          <Field
            label="Start Price (₹)" required
            type="number" min="1"
            placeholder="e.g. 500"
            value={form.startPrice}
            onChange={set("startPrice")}
            hint="Opening bid amount"
          />
          <Field
            label="Reserve Price (₹)"
            type="number" min="1"
            placeholder="Optional"
            value={form.reservePrice}
            onChange={set("reservePrice")}
            hint="Minimum acceptable price"
          />
          <Field
            label="Bid Increment (₹)"
            type="number" min="0.01" step="any"
            placeholder="e.g. 100"
            value={form.bidIncrement}
            onChange={set("bidIncrement")}
            hint="Minimum raise per bid"
          />
          <Field
            label="Buy Now Price (₹)"
            type="number" min="1"
            placeholder="Optional"
            value={form.buyNowPrice}
            onChange={set("buyNowPrice")}
            hint="Instant purchase price"
          />
        </div>

        {/* End Time */}
        <Field
          label="Auction End Time" required
          type="datetime-local"
          value={form.endTime}
          onChange={set("endTime")}
          hint="When the auction will close"
        />

        <button
          onClick={handle}
          disabled={loading || uploading}
          className="w-full py-3 bg-blue-600 text-white font-semibold rounded-xl
                     hover:bg-blue-700 disabled:opacity-60 transition-colors mt-2"
        >
          {loading ? "Submitting..." : "🔨 Submit for Approval"}
        </button>
      </div>
    </div>
  );
}
