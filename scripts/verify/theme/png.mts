// Minimal PNG decoder (8-bit RGB/RGBA, non-interlaced — what Chrome's Page.captureScreenshot emits) and a
// rendered-contrast estimate for a control screenshot: median pixel = surface, extreme pixel = glyph ink.
import zlib from "zlib";

export function decodePng(buf: Buffer): { w: number; h: number; bpp: number; px: Buffer } {
  let p = 8, w = 0, h = 0, ct = 6;
  const idat: Buffer[] = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString("ascii", p + 4, p + 8), data = buf.subarray(p + 8, p + 8 + len);
    if (type === "IHDR") { w = data.readUInt32BE(0); h = data.readUInt32BE(4); ct = data[9]; }
    if (type === "IDAT") idat.push(data);
    p += 12 + len;
  }
  const bpp = ct === 6 ? 4 : 3, raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * bpp, px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], row = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[y * stride + x - bpp] : 0, up = y ? px[(y - 1) * stride + x] : 0, ul = y && x >= bpp ? px[(y - 1) * stride + x - bpp] : 0;
      const pa = Math.abs(up - ul), pb = Math.abs(a - ul), pc = Math.abs(a + up - 2 * ul);
      const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? up : f === 3 ? (a + up) >> 1 : pa <= pb && pa <= pc ? a : pb <= pc ? up : ul;
      px[y * stride + x] = (raw[row + x] + pred) & 255;
    }
  }
  return { w, h, bpp, px };
}

const lin = (v: number) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };

export function renderedContrast(buf: Buffer): { surface: number; ink: number; ratio: number } {
  const { w, h, bpp, px } = decodePng(buf);
  const lums: number[] = [];
  for (let y = 3; y < h - 3; y++) for (let x = 3; x < w - 3; x++) {
    const i = (y * w + x) * bpp;
    lums.push(0.2126 * lin(px[i]) + 0.7152 * lin(px[i + 1]) + 0.0722 * lin(px[i + 2]));
  }
  if (!lums.length) return { surface: 0, ink: 0, ratio: 1 };
  lums.sort((a, b) => a - b);
  const q = (f: number) => lums[Math.min(lums.length - 1, Math.floor(lums.length * f))];
  const surface = q(0.5), ink = surface < 0.5 ? q(0.995) : q(0.005);
  return { surface: +surface.toFixed(3), ink: +ink.toFixed(3), ratio: +((Math.max(surface, ink) + 0.05) / (Math.min(surface, ink) + 0.05)).toFixed(2) };
}
