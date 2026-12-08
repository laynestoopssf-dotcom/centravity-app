// Rasterizes the Centravity brand mark (the chart glyph from components/dashboard/DashboardSidebar.tsx, blue-400 on
// the dark navy tile) into the PNG icons referenced by public/manifest.json and the app/apple-icon.png convention.
//
//   node scripts/generate_brand_icons.mjs
import sharp from "sharp";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Square, full-bleed navy so the manifest icons stay valid as maskable/home-screen tiles; the glyph sits inside the
// central 60% safe zone.
const svg = (size) => `
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">
  <rect width="100" height="100" fill="#0f172a"/>
  <rect x="18" y="18" width="64" height="64" rx="16" fill="#3b82f6" fill-opacity="0.14"/>
  <g transform="translate(26 26) scale(2)" fill="none" stroke="#60a5fa" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3 3v16a2 2 0 0 0 2 2h16"/>
    <path d="M7 16V9"/>
    <path d="M12 16V5"/>
    <path d="M17 16v-3"/>
  </g>
</svg>`;

const targets = [
  ["public/icon-192.png", 192],
  ["public/icon-512.png", 512],
  ["app/apple-icon.png", 180],
];

for (const [file, size] of targets) {
  const out = path.join(ROOT, file);
  await sharp(Buffer.from(svg(size)), { density: 72 * (size / 100) * 4 })
    .resize(size, size)
    .png({ compressionLevel: 9 })
    .toFile(out);
  const meta = await sharp(out).metadata();
  console.log(`${file}: ${meta.width}x${meta.height} ${meta.format}`);
}
