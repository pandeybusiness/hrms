'use strict';
// Generates the app icon as a PNG without any image library:
// brand-coloured square with a white map-pin + check mark (works as a maskable icon).
const zlib = require('zlib');

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function hexRgb(hex) {
  const m = String(hex || '').match(/^#?([0-9a-f]{6})$/i);
  const v = parseInt(m ? m[1] : '4f46e5', 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}
function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

const cache = new Map();
function appIconPng(size = 192, color = '#4f46e5') {
  const key = `${size}${color}`;
  if (cache.has(key)) return cache.get(key);
  const bg = hexRgb(color);
  const raw = Buffer.alloc((size * 3 + 1) * size);
  const S = 4; // supersampling for smooth edges
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      let white = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const u = (x + (sx + 0.5) / S) / size; // 0..1
          const v = (y + (sy + 0.5) / S) / size;
          // pin: circle head + triangle tail
          const cx = 0.5, cy = 0.42, r = 0.22;
          const inHead = Math.hypot(u - cx, v - cy) <= r;
          const tailTop = cy + 0.08, tailBottom = 0.8;
          const half = v >= tailTop && v <= tailBottom ? (r * 0.86 * (tailBottom - v)) / (tailBottom - tailTop) : -1;
          const inTail = half > 0 && Math.abs(u - cx) <= half;
          let w = inHead || inTail;
          // check mark cut out of the head
          if (w && inHead) {
            const d = Math.min(distToSegment(u, v, 0.4, 0.42, 0.47, 0.49), distToSegment(u, v, 0.47, 0.49, 0.6, 0.35));
            if (d <= 0.028) w = false;
          }
          if (w) white++;
        }
      }
      const a = white / (S * S);
      const o = y * (size * 3 + 1) + 1 + x * 3;
      raw[o] = Math.round(bg[0] + (255 - bg[0]) * a);
      raw[o + 1] = Math.round(bg[1] + (255 - bg[1]) * a);
      raw[o + 2] = Math.round(bg[2] + (255 - bg[2]) * a);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  cache.set(key, png);
  return png;
}

module.exports = { appIconPng };
