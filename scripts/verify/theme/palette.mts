// Tailwind v4 palette (parsed from node_modules/tailwindcss/theme.css, oklch -> sRGB) plus the WCAG 2.x
// luminance / contrast math used by the theme audit.
import fs from "fs";
import path from "path";

export type Rgba = { r: number; g: number; b: number; a: number }; // gamma-encoded sRGB, 0..1

const THEME_CSS = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../../node_modules/tailwindcss/theme.css");

function oklchToRgb(L: number, C: number, H: number): Rgba {
  const h = (H * Math.PI) / 180;
  const a = C * Math.cos(h), b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((c) => Math.min(1, Math.max(0, c)));
  const enc = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
  return { r: enc(lin[0]), g: enc(lin[1]), b: enc(lin[2]), a: 1 };
}

export function hexToRgb(hex: string): Rgba | null {
  let h = hex.replace("#", "");
  if (h.length === 3 || h.length === 4) h = h.split("").map((c) => c + c).join("");
  if (h.length !== 6 && h.length !== 8) return null;
  const n = (i: number) => parseInt(h.slice(i, i + 2), 16) / 255;
  return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) : 1 };
}

export const PALETTE = new Map<string, Rgba>();
for (const m of fs.readFileSync(THEME_CSS, "utf8").matchAll(/--color-([a-z]+-\d+):\s*oklch\(([\d.]+)%\s+([\d.]+)\s+([\d.]+)\)/g)) {
  PALETTE.set(m[1], oklchToRgb(Number(m[2]) / 100, Number(m[3]), Number(m[4])));
}
PALETTE.set("white", { r: 1, g: 1, b: 1, a: 1 });
PALETTE.set("black", { r: 0, g: 0, b: 0, a: 1 });

export const GRAY_FAMILIES = new Set(["slate", "gray", "zinc", "neutral", "stone"]);
export const COLOR_FAMILIES = new Set([...PALETTE.keys()].filter((k) => k.includes("-")).map((k) => k.split("-")[0]));

export function luminance(c: Rgba): number {
  const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

export function contrast(fg: Rgba, bg: Rgba): number {
  const solid = fg.a < 1 ? over(fg, bg) : fg;
  const [hi, lo] = [luminance(solid), luminance(bg)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Alpha-composite `top` over an opaque `bottom` (browsers blend in gamma-encoded sRGB). */
export function over(top: Rgba, bottom: Rgba): Rgba {
  const a = top.a;
  return { r: top.r * a + bottom.r * (1 - a), g: top.g * a + bottom.g * (1 - a), b: top.b * a + bottom.b * (1 - a), a: 1 };
}

export const toHex = (c: Rgba) => "#" + [c.r, c.g, c.b].map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
