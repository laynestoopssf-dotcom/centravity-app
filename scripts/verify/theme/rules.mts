// Tailwind class-token parsing + the Centravity dark-mode pairing rules (see .cursor/rules/ui-theme-standard.mdc).
import { COLOR_FAMILIES, GRAY_FAMILIES, PALETTE, hexToRgb, luminance, type Rgba } from "./palette.mts";

export const GRAY_SHADES = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
export type Prop = "bg" | "text" | "border" | "divide" | "ring" | "from" | "via" | "to";
/** `darkRgba` is set for the auto-switching semantic tokens in app/globals.css (bg-card, ui-control, ...). */
export type ColorRef = { family: string; shade: number | null; alpha: number | null; rgba: Rgba; darkRgba?: Rgba };

const hx = (h: string) => hexToRgb(h)!;
const SEMANTIC: Record<string, [string, string]> = {
  canvas: ["#f8fafc", "#020617"], card: ["#ffffff", "#0f172a"], control: ["#ffffff", "#1e293b"],
  subtle: ["#e5e7eb", "#1e293b"], ink: ["#0f172a", "#f1f5f9"], "ink-muted": ["#475569", "#94a3b8"],
};
const TINT_DARK = (family: string) => ({ ...PALETTE.get(`${family}-500`)!, a: 0.12 });
function semanticUtility(util: string): { prop: Prop; color: ColorRef } | null {
  if (util === "ui-card") return { prop: "bg", color: { family: "semantic", shade: null, alpha: null, rgba: hx("#ffffff"), darkRgba: hx("#0f172a") } };
  if (util === "ui-control") return { prop: "bg", color: { family: "semantic", shade: null, alpha: null, rgba: hx("#ffffff"), darkRgba: hx("#1e293b") } };
  const t = util.match(/^ui-tint-(emerald|purple|indigo|blue|amber|red)$/);
  if (t) return { prop: "bg", color: { family: "semantic", shade: null, alpha: null, rgba: PALETTE.get(`${t[1]}-50`)!, darkRgba: TINT_DARK(t[1]) } };
  return null;
}
export type Tok = { raw: string; variants: string[]; util: string; prop: Prop | null; color: ColorRef | null };

const PROP_RE = /^(bg|text|border(?:-[xytrblse])?|divide|ring|from|via|to)-(.+)$/;

function splitVariants(raw: string): string[] {
  const parts: string[] = [];
  let depth = 0, cur = "";
  for (const ch of raw) {
    if (ch === "[") depth++;
    if (ch === "]") depth--;
    if (ch === ":" && depth === 0) { parts.push(cur); cur = ""; } else cur += ch;
  }
  parts.push(cur);
  return parts;
}

function parseColor(value: string): ColorRef | null {
  let m = value.match(/^(white|black)(?:\/(\d+))?$/);
  if (m) return withAlpha({ family: m[1], shade: null, alpha: m[2] ? Number(m[2]) : null, rgba: PALETTE.get(m[1])! });
  m = value.match(/^([a-z]+)-(50|[1-9]00|950)(?:\/(\d+))?$/);
  if (m && COLOR_FAMILIES.has(m[1])) {
    return withAlpha({ family: m[1], shade: Number(m[2]), alpha: m[3] ? Number(m[3]) : null, rgba: PALETTE.get(`${m[1]}-${m[2]}`)! });
  }
  if (SEMANTIC[value]) return { family: "semantic", shade: null, alpha: null, rgba: hx(SEMANTIC[value][0]), darkRgba: hx(SEMANTIC[value][1]) };
  m = value.match(/^\[(#[0-9a-fA-F]{3,8})\]$/);
  if (m) { const rgba = hexToRgb(m[1]); return rgba ? { family: "arbitrary", shade: null, alpha: null, rgba } : null; }
  return null;
}
const withAlpha = (c: ColorRef): ColorRef => (c.alpha == null ? c : { ...c, rgba: { ...c.rgba, a: c.alpha / 100 } });

export function parseToken(raw: string): Tok {
  const parts = splitVariants(raw.replace(/^!|!$/g, ""));
  const util = parts.pop()!.replace(/^!/, "");
  const variants = parts;
  const sem = semanticUtility(util);
  if (sem) return { raw, variants, util, ...sem };
  const m = util.match(PROP_RE);
  if (!m) return { raw, variants, util, prop: null, color: null };
  const prop = (m[1].startsWith("border") ? "border" : m[1]) as Prop;
  const color = parseColor(m[2]);
  return { raw, variants, util, prop: color ? prop : null, color };
}

/** Tokens that look like Tailwind classes (lowercase, no prose). A literal is a class list if all tokens pass. */
export const CLASSY = /^!?[a-z0-9@*&>_\-:\/.\[\]#%()=,'"+]+!?$/;
export const isDark = (t: Tok) => t.variants.includes("dark");
export const variantKey = (t: Tok) => t.variants.filter((v) => v !== "dark").sort().join(":");
/** print:* only applies inside the print iframe, which never has the .dark class. */
export const isPrintOnly = (t: Tok) => t.variants.includes("print");

/** Light surfaces that must not appear in .dark without a dark counterpart. */
export function isLightSurface(c: ColorRef): boolean {
  if (c.darkRgba) return false;
  if (c.family === "white") return c.alpha == null || c.alpha >= 30;
  if (c.family === "black") return false;
  if (c.family === "arbitrary") return luminance(c.rgba) > 0.5;
  return (c.shade! <= 200 || (GRAY_FAMILIES.has(c.family) && c.shade === 300)) && (c.alpha == null || c.alpha >= 30);
}

export function isLightBorder(c: ColorRef): boolean {
  if (c.darkRgba) return false;
  if (c.family === "white") return c.alpha == null || c.alpha >= 30;
  if (c.family === "black" || c.family === "arbitrary") return false;
  return c.shade! <= 300 && (c.alpha == null || c.alpha >= 30);
}

// ---------------------------------------------------------------------------------------------------
// Dark counterparts (what the codemod inserts). Mirrors the tokens in app/globals.css:
//   card #0f172a slate-900 | control #1e293b slate-800 | subtle border slate-800 | control border slate-600
//   tints: <accent>-500/10..25 fill, <accent>-500/30 border, <accent>-300/400 text
// ---------------------------------------------------------------------------------------------------
export type Ctx = { control: boolean; interactiveVariant: boolean };

export function darkSurfaceFor(c: ColorRef, prop: "bg" | "from" | "via" | "to", ctx: Ctx): string {
  if (c.family === "white" || c.family === "arbitrary") {
    if (prop !== "bg") return "slate-900";
    return ctx.control ? "slate-800" : ctx.interactiveVariant ? "slate-800" : "slate-900";
  }
  if (GRAY_FAMILIES.has(c.family)) {
    if (prop !== "bg") return c.shade! <= 50 ? "slate-800/60" : "slate-800";
    if (ctx.interactiveVariant) return c.shade! >= 200 ? "slate-700" : "slate-800";
    if (ctx.control) return c.shade! >= 200 ? "slate-700" : "slate-800";
    return c.shade! <= 50 ? "slate-800/50" : c.shade! === 100 ? "slate-800" : c.shade! === 200 ? "slate-700" : "slate-600";
  }
  const a = c.shade! <= 50 ? 10 : c.shade! === 100 ? 15 : 25;
  return `${c.family}-500/${ctx.interactiveVariant ? a + 10 : a}`;
}

export function darkBorderFor(c: ColorRef, ctx: Ctx): string {
  if (c.family === "white") return "slate-900";
  if (GRAY_FAMILIES.has(c.family)) return ctx.control ? "slate-600" : c.shade! >= 300 || ctx.interactiveVariant ? "slate-700" : "slate-800";
  return `${c.family}-500/${ctx.interactiveVariant ? 50 : 30}`;
}

export function darkRingFor(c: ColorRef): string {
  return GRAY_FAMILIES.has(c.family) ? "slate-700" : `${c.family}-500/30`;
}

/** Text that is legible on light surfaces but not on the dark card -> its dark-mode replacement. */
export function darkTextFor(c: ColorRef): string {
  if (c.family === "black" || c.family === "arbitrary" || GRAY_FAMILIES.has(c.family)) {
    const s = c.shade ?? 950;
    return s >= 900 ? "slate-100" : s === 800 ? "slate-200" : s === 700 ? "slate-300" : "slate-400";
  }
  return c.shade! >= 700 ? `${c.family}-300` : `${c.family}-400`;
}

export const tokenFor = (t: Tok, prop: string, value: string) =>
  ["dark", ...t.variants].join(":") + ":" + (prop === "border" ? t.util.split("-").slice(0, t.util.match(/^border-[xytrblse]-/) ? 2 : 1).join("-") : prop) + "-" + value;
