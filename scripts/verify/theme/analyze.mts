// Shared analysis for the theme audit + codemod. Finds light-only classes with no dark counterpart and
// statically evaluates dark-mode text contrast against each element's effective (composited) surface.
//
// Conditional classes (`${active ? "bg-blue-50 text-blue-700" : ""}`) follow the real cascade: if the active
// class already loses to the base class in light mode it's left alone; if it wins in light mode, its dark
// counterpart must win in dark mode too (gets the `!` modifier when Tailwind's order would bury it).
import path from "path";
import { PALETTE, contrast, luminance, over, toHex, type Rgba } from "./palette.mts";
import {
  GRAY_SHADES, darkBorderFor, darkRingFor, darkSurfaceFor, darkTextFor, isDark, isLightBorder, isLightSurface, isPrintOnly,
  parseToken, tokenFor, variantKey, type Tok,
} from "./rules.mts";
import { cascadeOrder } from "./order.mts";
import { APP, type Elem, type FileScan, type TokenAt, type Unit } from "./scan.mts";

export type Category = "A-control" | "B-white" | "C-gradient" | "D-pastel" | "E-text" | "F-border" | "G-always-dark" | "H-state";
export type Finding = { cat: Category; file: string; line: number; token: string; fix: string | null; note?: string };
export type Edit = { file: string; start: number; end: number; text: string };

type Proposal = { unit: Unit; after: TokenAt; light: Tok; tok: string; important: boolean; finding: Finding };

const CONTROL_TAGS = new Set(["input", "select", "textarea"]);
const RESPONSIVE = /^(sm|md|lg|xl|2xl|max-\w+|min-\w+)$/;
/** Variants that style a separate pseudo-element, so a dark: class on the element itself can't bury them. */
const PSEUDO_ELEMENT = /^(placeholder|before|after|file|marker|selection|first-letter|first-line|backdrop)$/;
const CARD = PALETTE.get("slate-900")!;
const DARK_CANVAS = PALETTE.get("slate-950")!;
const MARGIN = 0.1; // absorbs oklch -> sRGB rounding vs. the browser (verified by the rendered check)
const LIGHT_CANVAS = PALETTE.get("white")!;
const CONTROL_TEXT: Rgba = { r: 0xf8 / 255, g: 0xfa / 255, b: 0xfc / 255, a: 1 };

const rel = (f: string) => path.relative(APP, f);
const isBgSetter = (t: Tok) => /^bg-(?!gradient|linear|radial|conic|clip|origin|cover|contain|center|fixed|local|scroll|repeat|no-repeat|top|bottom|left|right|auto|blend)/.test(t.util);
const sameSlot = (a: Tok, b: Tok) => a.prop === b.prop && variantKey(a) === variantKey(b);

const isLarge = (toks: Tok[]) => {
  const u = toks.map((t) => t.util);
  return u.some((x) => /^text-([2-9]xl)$/.test(x)) || (u.includes("text-xl") && u.some((x) => /^font-(bold|extrabold|black)$/.test(x)));
};
function isKnob(toks: Tok[]) {
  const u = toks.map((t) => t.util);
  return u.includes("rounded-full") && u.some((x) => /^(h|w|size)-([0-6]|1\.5|2\.5|3\.5|\[\d+px\])$/.test(x));
}

export function analyze(scans: FileScan[]) {
  const findings: Finding[] = [];
  const proposals: Proposal[] = [];
  const replacements: Edit[] = [];
  const added = new Map<Unit, Tok[]>();
  const groups = new Map<string, Unit[]>();
  const all = scans.flatMap((s) => s.units);
  for (const u of all) {
    const k = `${u.file}:${u.groupStart}`;
    groups.set(k, [...(groups.get(k) ?? []), u]);
  }
  const bare = (raw: string) => raw.replace(/^!|!$/g, "");
  const ord0 = cascadeOrder(all.flatMap((u) => u.tokens.map((t) => bare(t.tok.raw))));
  const order = (raw: string) => ord0(bare(raw));
  const live = (u: Unit) => !u.element?.printOnly;
  const toksOf = (u: Unit) => [...u.tokens.filter((t) => !t.partial).map((t) => t.tok), ...(added.get(u) ?? [])];
  const baseUnits = (u: Unit) => (groups.get(`${u.file}:${u.groupStart}`) ?? [u]).filter((x) => !x.conditional);
  const isControl = (u: Unit) => (u.element ? CONTROL_TAGS.has(u.element.tag) : /input|select|field|control/i.test(u.ownerName ?? ""));

  const unconditionalToks = (el: Elem) => el.units.filter((u) => !u.conditional).flatMap(toksOf);
  const darkBgOf = (toks: Tok[], dark: boolean): Rgba | null => {
    const pick = (pred: (t: Tok) => boolean) => [...toks].reverse().find(pred);
    const hasGradient = toks.some((x) => x.variants.length === 0 && /^bg-(gradient|linear)/.test(x.util));
    const stop = (p: string) => (dark ? pick((x) => isDark(x) && x.variants.length === 1 && x.prop === p && !!x.color) : undefined) ?? pick((x) => x.variants.length === 0 && x.prop === p && !!x.color);
    const rgbaIn = (t: Tok | undefined) => (t?.color ? (dark && t.color.darkRgba ? t.color.darkRgba : t.color.rgba) : null);
    if (hasGradient && !(dark && toks.some((x) => isDark(x) && x.util === "bg-none"))) {
      const s = stop("from") ?? stop("to");
      if (s) return rgbaIn(s);
    }
    const d = dark ? pick((x) => isDark(x) && x.variants.length === 1 && x.prop === "bg" && !!x.color) : undefined;
    return rgbaIn(d ?? pick((x) => x.variants.length === 0 && x.prop === "bg" && !!x.color));
  };
  const effectiveBg = (el: Elem | null, dark: boolean, extra: Tok[] = []): Rgba => {
    const absolute = !!el && unconditionalToks(el).some((t) => t.util === "absolute" && t.variants.length === 0);
    const parent = absolute ? el?.parent?.parent : el?.parent;
    const below = parent ? effectiveBg(parent, dark) : dark ? CARD : LIGHT_CANVAS;
    const own = darkBgOf([...(el ? unconditionalToks(el) : []), ...extra], dark);
    return own ? (own.a < 1 ? over(own, below) : own) : below;
  };
  /** Every surface an element can paint on, as light/dark pairs: card or canvas at the root, and every
   *  conditional background (active row, selected tab, flagged state) of every ancestor. */
  type Pair = { light: Rgba; dark: Rgba };
  const surfacePairs = (el: Elem | null, extra: Tok[] = []): Pair[] => {
    const absolute = !!el && unconditionalToks(el).some((t) => t.util === "absolute" && t.variants.length === 0);
    const parent = absolute ? el?.parent?.parent : el?.parent;
    const below: Pair[] = parent ? surfacePairs(parent) : [{ light: LIGHT_CANVAS, dark: CARD }, { light: PALETTE.get("gray-50")!, dark: DARK_CANVAS }];
    const base = el ? unconditionalToks(el) : [];
    const sets = extra.length || !el ? [[...base, ...extra]] : [base, ...el.units.filter((u) => u.conditional).map((u) => [...base, ...toksOf(u)])];
    const out = new Map<string, Pair>();
    const lay = (o: Rgba | null, b: Rgba) => (o ? (o.a < 1 ? over(o, b) : o) : b);
    for (const b of below) for (const toks of sets) {
      const pr = { light: lay(darkBgOf(toks, false), b.light), dark: lay(darkBgOf(toks, true), b.dark) };
      out.set(toHex(pr.light) + toHex(pr.dark), pr);
    }
    return [...out.values()].slice(0, 32);
  };
  /** Nearest ancestor with an OPAQUE light-mode background is dark/saturated (a hero card, colored button) -
   *  translucent layers (modal backdrops like bg-black/50, bg-white/10 chips) don't count. */
  const onOpaqueDarkSurface = (el: Elem | null): boolean => {
    for (let e = el; e; e = e.parent) {
      const bg = darkBgOf(unconditionalToks(e), false);
      if (bg && bg.a >= 0.9) return luminance(bg) < 0.25;
    }
    return false;
  };
  const contextToks = (u: Unit) => (u.element ? (u.conditional ? toksOf(u) : []) : baseUnits(u).concat(u).flatMap(toksOf));

  /** Dark counterpart already present? For a conditional literal only its own tokens count - see header. */
  const needsPair = (u: Unit, t: Tok, accepts: (d: Tok) => boolean): boolean => {
    const key = variantKey(t);
    const pairIn = (toks: Tok[]) => toks.some((d) => isDark(d) && variantKey(d) === key && accepts(d));
    if (!u.conditional) return !pairIn(baseUnits(u).concat(u).flatMap(toksOf));
    if (pairIn(toksOf(u))) return false;
    const baseLight = baseUnits(u).flatMap(toksOf).filter((b) => !isDark(b) && b.color && sameSlot(b, t));
    return !baseLight.some((b) => order(b.raw) > order(t.raw)); // loses to the base class in light mode -> dead
  };
  const propose = (u: Unit, at: TokenAt, tok: string, finding: Finding) => {
    proposals.push({ unit: u, after: at, light: at.tok, tok, important: false, finding });
    added.set(u, [...(added.get(u) ?? []), parseToken(tok)]);
    findings.push(finding);
  };

  // Pass 1 - surfaces, gradients, borders, rings.
  for (const u of all.filter(live)) {
    const own = toksOf(u);
    const control = isControl(u);
    // An absolutely positioned element (badge/label pinned outside a marker line) isn't painted on its parent.
    const below = own.some((t) => t.util === "absolute" && t.variants.length === 0) ? u.element?.parent?.parent : u.element?.parent;
    const onColored = below ? onOpaqueDarkSurface(below) : false;
    if (onColored) continue; // white/pastel elements sitting on a deliberately colored or dark surface
    for (const at of u.tokens) {
      const t = at.tok;
      if (at.partial || isDark(t) || isPrintOnly(t) || !t.prop || !t.color) continue;
      const interactiveVariant = t.variants.some((v) => !RESPONSIVE.test(v));
      const ctx = { control: control || (u.element?.tag === "button" && t.color.family === "white"), interactiveVariant };
      const base = { file: rel(u.file), line: u.line, token: t.raw };
      if (t.prop === "bg" && isLightSurface(t.color)) {
        if (t.color.family === "white" && isKnob(own)) continue;
        if (!needsPair(u, t, isBgSetter)) continue;
        const fix = tokenFor(t, "bg", darkSurfaceFor(t.color, "bg", ctx));
        propose(u, at, fix, { ...base, cat: control ? "A-control" : t.color.family === "white" ? "B-white" : "D-pastel", fix });
      } else if ((t.prop === "from" || t.prop === "via" || t.prop === "to") && isLightSurface(t.color)) {
        if (!needsPair(u, t, (d) => d.prop === t.prop || d.util === "bg-none")) continue;
        const fix = tokenFor(t, t.prop, darkSurfaceFor(t.color, t.prop, ctx));
        propose(u, at, fix, { ...base, cat: "C-gradient", fix });
      } else if ((t.prop === "border" || t.prop === "divide") && isLightBorder(t.color)) {
        if (!needsPair(u, t, (d) => d.prop === t.prop)) continue;
        const fix = tokenFor(t, t.prop, darkBorderFor(t.color, ctx));
        propose(u, at, fix, { ...base, cat: control ? "A-control" : "F-border", fix });
      } else if (t.prop === "ring" && t.color.family !== "white" && isLightSurface(t.color)) {
        if (!needsPair(u, t, (d) => d.prop === "ring")) continue;
        const fix = tokenFor(t, "ring", darkRingFor(t.color));
        propose(u, at, fix, { ...base, cat: "F-border", fix });
      }
    }
  }

  // Pass 2 - text contrast against the effective surface (pass-1 fixes included).
  const brighter = (family: string, shade: number, ok: (c: Rgba) => boolean): string | null => {
    const steps = GRAY_SHADES.filter((s) => s < shade && s >= 100).reverse();
    for (const s of steps) if (ok(PALETTE.get(`${family}-${s}`)!)) return `${family}-${s}`;
    return null;
  };
  for (const u of all.filter(live)) {
    const pool = u.element ? [...unconditionalToks(u.element), ...toksOf(u)] : contextToks(u);
    const need = (isLarge(pool) || u.element?.icon ? 3 : 4.5) + MARGIN;
    for (const at of u.tokens) {
      const t = at.tok;
      if (at.partial || isPrintOnly(t) || t.prop !== "text" || !t.color || t.color.darkRgba) continue;
      // A surface where this element's LIGHT text is also illegible is a branch it never renders on (e.g. a
      // grade line that only appears in the assistant bubble, never the blue user bubble).
      const lightText = isDark(t) ? pool.find((l) => !isDark(l) && l.prop === "text" && l.color && variantKey(l) === variantKey(t))?.color?.rgba : t.color.rgba;
      const pairs = surfacePairs(u.element, contextToks(u));
      const bestLight = lightText ? Math.max(...pairs.map((p) => contrast(lightText, p.light))) : 0;
      const darkSurfaces = pairs
        .filter((p) => !lightText || contrast(lightText, p.light) >= Math.min(3, 0.8 * bestLight))
        .map((p) => p.dark).filter((b) => luminance(b) <= 0.4);
      const worstFor = (fg: Rgba) => darkSurfaces.reduce((w, b) => (contrast(fg, b) < contrast(fg, w) ? b : w), darkSurfaces[0]);
      const darkBg = darkSurfaces.length ? worstFor(t.color.rgba) : effectiveBg(u.element, true, contextToks(u));
      const base = { file: rel(u.file), line: u.line, token: t.raw };
      const passesAll = (c: Rgba) => (darkSurfaces.length ? darkSurfaces : [darkBg]).every((b) => contrast(c, b) >= need);
      if (isDark(t)) {
        // An existing dark: text value that still fails AA -> brighten it (dark-only edit).
        if (t.variants.length !== 1 || !darkSurfaces.length || t.color.shade == null) continue;
        const ratio = contrast(t.color.rgba, darkBg);
        if (ratio >= need) continue;
        const value = brighter(t.color.family, t.color.shade, passesAll);
        const fix = value ? `dark:text-${value}${t.raw.endsWith("!") ? "!" : ""}` : null;
        findings.push({ ...base, cat: "E-text", fix, note: `${ratio.toFixed(2)}:1 on ${toHex(darkBg)} (existing dark: value)` });
        if (fix) replacements.push({ file: u.file, start: at.start, end: at.end, text: fix });
        continue;
      }
      if (luminance(t.color.rgba) > 0.3 || !needsPair(u, t, (d) => d.prop === "text")) continue;
      const ratio = contrast(t.color.rgba, darkBg);
      if (ratio >= need || !darkSurfaces.length) continue;
      const lightBg = effectiveBg(u.element, false, contextToks(u));
      if (luminance(lightBg) < 0.2) {
        // Surface is dark in BOTH modes (Executive Cockpit, sidebar): the base class itself fails AA.
        const value = t.color.shade != null ? brighter(t.color.family, t.color.shade, passesAll) : null;
        const fix = value ? [...t.variants, `text-${value}`].join(":") : null;
        findings.push({ ...base, cat: "G-always-dark", fix, note: `${ratio.toFixed(2)}:1 on ${toHex(darkBg)} in both modes` });
        if (fix) replacements.push({ file: u.file, start: at.start, end: at.end, text: fix });
        continue;
      }
      let value = darkTextFor(t.color);
      const fam = value.replace(/-\d+$/, "");
      for (const alt of [value, `${fam}-300`, `${fam}-200`, "slate-100"]) {
        value = alt;
        if (passesAll(PALETTE.get(alt)!)) break;
      }
      const fix = tokenFor(t, "text", value);
      propose(u, at, fix, { ...base, cat: isControl(u) ? "A-control" : "E-text", fix, note: `${ratio.toFixed(2)}:1 on ${toHex(darkBg)}` });
    }
  }

  // Pass 3 - state/responsive variants buried by a base dark: class. Tailwind emits every single-variant
  // utility (hover:, md:, disabled:, group-hover:) BEFORE dark:*, so `bg-white dark:bg-slate-900
  // hover:bg-purple-600` silently loses its hover fill in dark mode. Mirror the variant under dark:.
  const slotKey = (t: Tok): string | null => {
    if (/^bg-none$/.test(t.util)) return null;
    if (isBgSetter(t) && (t.color || /^bg-(transparent|current|inherit|\[)/.test(t.util))) return "bg";
    if (t.prop && t.prop !== "bg") return t.util.match(/^border-[xytrblse]-/) ? t.util.split("-").slice(0, 2).join("-") : t.prop;
    const m = t.util.match(/^(text|border(?:-[xytrblse])?|ring|divide|from|via|to)-(transparent|current|inherit)$/);
    return m ? (m[1].startsWith("border") ? "border" : m[1]) : null;
  };
  for (const u of all.filter(live)) {
    const pool = [...toksOf(u), ...(u.conditional ? baseUnits(u).flatMap(toksOf) : baseUnits(u).filter((x) => x !== u).flatMap(toksOf))];
    for (const at of u.tokens) {
      const t = at.tok;
      if (at.partial || isDark(t) || isPrintOnly(t) || !t.variants.length || t.variants.some((v) => PSEUDO_ELEMENT.test(v))) continue;
      const key = slotKey(t);
      if (!key) continue;
      const baseDark = pool.some((d) => isDark(d) && d.variants.length === 1 && slotKey(d) === key);
      const mirrored = pool.some((d) => isDark(d) && variantKey(d) === variantKey(t) && slotKey(d) === key);
      if (!baseDark || mirrored) continue;
      const fix = ["dark", ...t.variants, t.util].join(":") + (t.raw.endsWith("!") ? "!" : "");
      propose(u, at, fix, { cat: "H-state", file: rel(u.file), line: u.line, token: t.raw, fix, note: `${t.variants.join(":")}: state was overridden by the base dark: class` });
    }
  }

  // Cascade: a conditional class's dark counterpart must beat the base literal's dark class, exactly like
  // its light class beats the base light class.
  const ord1 = cascadeOrder(proposals.map((p) => p.tok));
  const orderOf = (raw: string) => ord1(bare(raw));
  for (const p of proposals.filter((x) => x.unit.conditional)) {
    const parsed = parseToken(p.tok);
    const rivals = baseUnits(p.unit).flatMap(toksOf).filter((d) => isDark(d) && sameSlot(d, parsed) && (p.light.prop !== "bg" || isBgSetter(d)));
    if (rivals.some((d) => orderOf(d.raw.replace(/!$/, "")) > orderOf(p.tok))) p.important = true;
  }
  for (const u of all.filter((x) => live(x) && x.conditional)) {
    const own = toksOf(u);
    for (const at of u.tokens) {
      const d = at.tok;
      if (at.partial || !isDark(d) || !d.prop || d.raw.endsWith("!") || added.get(u)?.includes(d)) continue;
      const light = own.find((l) => !isDark(l) && l.color && variantKey(l) === variantKey(d) && l.prop === d.prop);
      if (!light || needsPairIgnoringOwn(light)) continue;
      const rivals = baseUnits(u).flatMap(toksOf).filter((r) => isDark(r) && sameSlot(r, d));
      if (rivals.some((r) => orderOf(r.raw.replace(/!$/, "")) > orderOf(d.raw))) {
        findings.push({ cat: "H-state", file: rel(u.file), line: u.line, token: d.raw, fix: `${d.raw}!`, note: "active/selected state was overridden by the base dark: class" });
        replacements.push({ file: u.file, start: at.start, end: at.end, text: `${d.raw}!` });
      }
    }
    function needsPairIgnoringOwn(light: Tok) {
      const baseLight = baseUnits(u).flatMap(toksOf).filter((b) => !isDark(b) && b.color && sameSlot(b, light));
      return baseLight.some((b) => order(b.raw) > order(light.raw)); // dead in light mode -> leave it
    }
  }
  for (const p of proposals) if (p.important) p.finding.fix = `${p.tok}!`;

  // Existing dark: surfaces that are themselves light (no auto-fix - needs a design decision).
  for (const u of all.filter(live)) {
    for (const at of u.tokens) {
      const t = at.tok;
      if (!at.partial && isDark(t) && t.variants.length === 1 && t.prop === "bg" && t.color && isLightSurface(t.color)) {
        findings.push({ cat: "D-pastel", file: rel(u.file), line: u.line, token: t.raw, fix: null, note: "light surface used as a dark: value" });
      }
    }
  }

  // Native controls: dark-mode text vs. surface, including inherited text (preflight: color: inherit).
  for (const s of scans) {
    const els = new Set(s.units.map((u) => u.element).filter((e): e is Elem => !!e && CONTROL_TAGS.has(e.tag) && !e.printOnly));
    for (const el of els) {
      const toks = unconditionalToks(el);
      const darkText = [...toks].reverse().find((x) => isDark(x) && x.variants.length === 1 && x.prop === "text" && x.color);
      const baseText = [...toks].reverse().find((x) => x.variants.length === 0 && x.prop === "text" && x.color);
      const fg = darkText?.color?.rgba ?? baseText?.color?.darkRgba ?? baseText?.color?.rgba ?? CONTROL_TEXT; // no utility -> globals.css control text token
      const bg = effectiveBg(el, true);
      const ratio = contrast(fg, bg);
      const u = el.units[0];
      if (luminance(bg) > 0.8) findings.push({ cat: "A-control", file: rel(u.file), line: u.line, token: `<${el.tag}>`, fix: null, note: `stark ${toHex(bg)} surface in dark mode` });
      else if (ratio < 4.5) findings.push({ cat: "A-control", file: rel(u.file), line: u.line, token: `<${el.tag}>`, fix: null, note: `text ${toHex(fg)} on ${toHex(bg)} = ${ratio.toFixed(2)}:1` });
    }
  }

  const edits: Edit[] = [
    ...replacements,
    ...proposals.map((p) => ({ file: p.unit.file, start: p.after.end, end: p.after.end, text: ` ${p.tok}${p.important ? "!" : ""}` })),
  ];
  return { findings, edits };
}
