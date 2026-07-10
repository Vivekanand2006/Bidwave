-- ═══════════════════════════════════════════════════════════
-- Run this if you DON'T want to drop your existing database
-- but just want to fix/add images to auctions that have none.
-- Safe to run multiple times.
-- ═══════════════════════════════════════════════════════════

UPDATE auctions SET image_url =
  'https://upload.wikimedia.org/wikipedia/commons/thumb/4/44/MacBook_Pro_2021.jpg/640px-MacBook_Pro_2021.jpg'
WHERE title ILIKE '%macbook%' AND (image_url IS NULL OR image_url = '');

UPDATE auctions SET image_url =
  'https://upload.wikimedia.org/wikipedia/commons/thumb/d/d4/IPhone_15_Pro_Max.jpg/640px-IPhone_15_Pro_Max.jpg'
WHERE title ILIKE '%iphone%' AND (image_url IS NULL OR image_url = '');

UPDATE auctions SET image_url =
  'https://upload.wikimedia.org/wikipedia/commons/thumb/3/3f/PlayStation_5_and_DualSense_with_transparent_background.png/640px-PlayStation_5_and_DualSense_with_transparent_background.png'
WHERE title ILIKE '%playstation%' AND (image_url IS NULL OR image_url = '');

UPDATE auctions SET image_url =
  'https://upload.wikimedia.org/wikipedia/commons/thumb/4/47/Samsung_QLED_TV.jpg/640px-Samsung_QLED_TV.jpg'
WHERE title ILIKE '%samsung%' AND (image_url IS NULL OR image_url = '');

UPDATE auctions SET image_url =
  'https://upload.wikimedia.org/wikipedia/commons/thumb/0/0c/Royal_Enfield_Classic_350.jpg/640px-Royal_Enfield_Classic_350.jpg'
WHERE title ILIKE '%royal enfield%' AND (image_url IS NULL OR image_url = '');

UPDATE auctions SET image_url =
  'https://upload.wikimedia.org/wikipedia/commons/thumb/7/7e/Rolex_Submariner_Date_116610LN.jpg/640px-Rolex_Submariner_Date_116610LN.jpg'
WHERE title ILIKE '%rolex%' AND (image_url IS NULL OR image_url = '');

-- Fallback: anything still without an image gets a generic placeholder
UPDATE auctions SET image_url =
  'https://upload.wikimedia.org/wikipedia/commons/thumb/6/65/No-Image-Placeholder.svg/640px-No-Image-Placeholder.svg.png'
WHERE image_url IS NULL OR image_url = '';

SELECT id, title, image_url FROM auctions ORDER BY id;
