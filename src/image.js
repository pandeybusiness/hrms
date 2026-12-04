'use strict';
// Logo clean-up: crop the empty (white / transparent) border and limit the size, so the logo looks sharp and big enough.
const Jimp = require('jimp');

async function trimLogo(buffer, maxW = 1200, maxH = 600) {
  const img = await Jimp.read(buffer);
  const { width: w, height: h, data } = img.bitmap;
  const blank = (i) => data[i + 3] < 16 || (data[i] > 240 && data[i + 1] > 240 && data[i + 2] > 240);
  let top = h, left = w, right = -1, bottom = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!blank((y * w + x) * 4)) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
  }
  if (right >= left && bottom >= top) {
    const pad = Math.round(Math.max(right - left, bottom - top) * 0.03);
    left = Math.max(0, left - pad); top = Math.max(0, top - pad);
    right = Math.min(w - 1, right + pad); bottom = Math.min(h - 1, bottom + pad);
    img.crop(left, top, right - left + 1, bottom - top + 1);
  }
  if (img.bitmap.width > maxW || img.bitmap.height > maxH) img.scaleToFit(maxW, maxH);
  return { buffer: await img.getBufferAsync(Jimp.MIME_PNG), width: img.bitmap.width, height: img.bitmap.height };
}

module.exports = { trimLogo };
