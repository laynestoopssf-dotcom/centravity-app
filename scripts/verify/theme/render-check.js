// Rendered computed-style theme check. Runs in a real browser page that has the app's compiled CSS loaded;
// mounts public/__theme-fixture.html (see scripts/verify/theme-fixture.mts) and measures every element in
// Light and Dark mode. Usage (any app page, e.g. http://localhost:3000/):
//   const { runThemeCheck } = await import("/__theme-check.js"); await runThemeCheck();
const cv = document.createElement("canvas");
cv.width = cv.height = 1;
const ctx = cv.getContext("2d", { willReadFrequently: true });

function rgba(css) {
  if (!css || css === "transparent" || css === "none") return { r: 0, g: 0, b: 0, a: 0 };
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = "rgba(0,0,0,0)";
  ctx.fillStyle = css;
  ctx.fillRect(0, 0, 1, 1);
  const d = ctx.getImageData(0, 0, 1, 1).data;
  return { r: d[0] / 255, g: d[1] / 255, b: d[2] / 255, a: d[3] / 255 };
}
const over = (t, b) => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a), a: 1 });
const lum = (c) => {
  const l = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * l(c.r) + 0.7152 * l(c.g) + 0.0722 * l(c.b);
};
const ratio = (fg, bg) => {
  const f = fg.a < 1 ? over(fg, bg) : fg;
  const [hi, lo] = [lum(f), lum(bg)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const hex = (c) => "#" + [c.r, c.g, c.b].map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
const COLOR_FN = /(?:rgba?|oklch|oklab|lab|lch|hsla?|color)\([^()]*\)|#[0-9a-f]{3,8}\b/gi;

/** Background layers from el up to the first opaque one, composited. Gradients yield one surface per stop. */
function surfaces(el, root) {
  const layers = [];
  for (let e = el; e && e !== document.documentElement; e = e.parentElement) {
    const cs = getComputedStyle(e);
    const img = cs.backgroundImage;
    if (img && img !== "none" && /gradient/.test(img)) {
      const stops = (img.match(COLOR_FN) || []).map(rgba);
      if (stops.length) {
        layers.push({ stops });
        if (stops.every((s) => s.a > 0.99)) break;
        continue;
      }
    }
    const c = rgba(cs.backgroundColor);
    if (c.a > 0) {
      layers.push({ stops: [c] });
      if (c.a > 0.99) break;
    }
  }
  let out = [root];
  for (const layer of layers.reverse()) out = out.flatMap((below) => layer.stops.map((s) => (s.a > 0.99 ? s : over(s, below))));
  return out;
}

function hiddenOrDecorative(el) {
  if (!el.getClientRects().length) return true;
  let op = 1;
  for (let e = el; e; e = e.parentElement) {
    const cs = getComputedStyle(e);
    if (cs.visibility === "hidden" || e.classList.contains("sr-only")) return true;
    op *= Number(cs.opacity);
  }
  return op < 0.6; // disabled:opacity-50 etc. are exempt from WCAG 1.4.3
}

function measure(mode) {
  const dark = mode === "dark";
  const root = dark ? rgba("#020617") : rgba("#ffffff");
  const fails = { control: [], surface: [], gradient: [], text: [] };
  let checked = 0;
  for (const el of document.querySelectorAll("#theme-fixture [data-src]")) {
    if (hiddenOrDecorative(el)) continue;
    const cs = getComputedStyle(el);
    const src = el.dataset.src;
    if (el.tagName === "INPUT" && /^(checkbox|radio|range|color|file|hidden)$/.test(el.type)) continue;
    const isControl = /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) || (el.tagName === "BUTTON" && !!el.dataset.canary);
    const own = rgba(cs.backgroundColor);
    const img = cs.backgroundImage;
    if (dark) {
      if (img && /gradient/.test(img)) {
        const stops = (img.match(COLOR_FN) || []).map(rgba);
        const worst = stops.map((s) => (s.a > 0.99 ? s : over(s, surfaces(el.parentElement, root)[0]))).sort((a, b) => lum(b) - lum(a))[0];
        if (worst && lum(worst) > 0.45 && !el.dataset.icon) fails.gradient.push({ src, bg: hex(worst), cls: el.className.baseVal ?? el.className });
      } else if (own.a >= 0.3) {
        const s = surfaces(el, root)[0];
        const big = el.getBoundingClientRect();
        if (lum(s) > 0.6 && big.width * big.height > 400) fails.surface.push({ src, bg: hex(s), cls: el.className });
      }
    }
    const textNode = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!textNode && !isControl && !el.dataset.icon) continue;
    // Controls paint with -webkit-text-fill-color when it differs from color; judge the worse of the two.
    const paints = isControl ? [cs.color, cs.webkitTextFillColor].filter(Boolean) : [cs.color];
    const fgs = paints.map(rgba).filter((c) => c.a > 0);
    if (!fgs.length) continue; // text-transparent (bg-clip-text)
    const fg = fgs.sort((a, b) => Math.min(...surfaces(el, root).map((s) => ratio(a, s))) - Math.min(...surfaces(el, root).map((s) => ratio(b, s))))[0];
    checked++;
    const size = parseFloat(cs.fontSize), weight = Number(cs.fontWeight);
    const need = el.dataset.icon ? 3 : size >= 24 || (size >= 18.66 && weight >= 700) ? 3 : 4.5;
    const worst = Math.min(...surfaces(el, root).map((bg) => ratio(fg, bg)));
    const bg = surfaces(el, root).sort((a, b) => ratio(fg, a) - ratio(fg, b))[0];
    if (isControl) {
      if (dark && lum(bg) > 0.8) fails.control.push({ src, issue: "stark white control", fg: hex(fg), bg: hex(bg) });
      else if (worst < 4.5) fails.control.push({ src, issue: "low-contrast control text", ratio: +worst.toFixed(2), fg: hex(fg), bg: hex(bg) });
    } else if (worst < need) {
      fails.text.push({ src, ratio: +worst.toFixed(2), need, fg: hex(fg), bg: hex(bg), text: el.textContent.trim().slice(0, 20) });
    }
  }
  return { checked, fails };
}

function signature() {
  const out = [];
  for (const el of document.querySelectorAll("#theme-fixture [data-src]")) {
    const cs = getComputedStyle(el);
    out.push([cs.color, cs.backgroundColor, cs.backgroundImage, cs.borderTopColor, cs.borderBottomColor, cs.outlineColor, cs.boxShadow, cs.colorScheme].join("|"));
  }
  return out;
}

/** Worst contrast of a CSS color on the surfaces under the control `data-ctl=idx` (used by theme-chrome.mts
 *  for WebKit date/month sub-fields, which getComputedStyle can't reach). */
export function controlContrast(idx, fgCss) {
  const el = document.querySelector(`#theme-fixture [data-ctl="${idx}"]`);
  const root = document.documentElement.classList.contains("dark") ? rgba("#020617") : rgba("#ffffff");
  const bgs = surfaces(el, root);
  const fg = rgba(fgCss);
  const ratios = bgs.map((b) => ratio(fg, b));
  const worst = Math.min(...ratios);
  return { src: el.dataset.src, ratio: +worst.toFixed(2), fg: hex(fg), bg: hex(bgs[ratios.indexOf(worst)]) };
}
/** Scrolls a liveControls() entry into view; returns its document-space rect for Page.captureScreenshot. */
export function liveRect(i) {
  const el = document.querySelector(`[data-live="${i}"]`);
  el.scrollIntoView({ block: "center" });
  const r = el.getBoundingClientRect();
  return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height };
}
/** Puts the app in the requested theme through its own toggle (next-themes), so OS-appearance changes can't undo it. */
export async function appTheme(dark) {
  for (let n = 0; n < 3 && document.documentElement.classList.contains("dark") !== dark; n++) {
    const toggle = [...document.querySelectorAll('button[aria-label*="mode" i]')].find((b) => b.getClientRects().length);
    if (!toggle) break;
    toggle.click();
    await new Promise((r) => setTimeout(r, 400));
  }
  if (document.documentElement.classList.contains("dark") !== dark) setTheme(dark);
  return document.documentElement.classList.contains("dark");
}
/** The page's own (non-fixture) text controls with computed contrast; tags each with data-live for liveRect(). */
export function liveControls() {
  const dark = document.documentElement.classList.contains("dark");
  const root = dark ? rgba("#020617") : rgba("#ffffff");
  const out = [];
  document.querySelectorAll("[data-live]").forEach((el) => delete el.dataset.live);
  document.querySelectorAll("select, textarea, input").forEach((el) => {
    if (el.closest("#theme-fixture-host")) return;
    if (el.tagName === "INPUT" && /^(checkbox|radio|range|color|file|hidden|submit|button|reset|image)$/.test(el.type)) return;
    if (hiddenOrDecorative(el)) return;
    const cs = getComputedStyle(el);
    const bgs = surfaces(el, root);
    const worst = Math.min(...[cs.color, cs.webkitTextFillColor].filter(Boolean).map(rgba).filter((c) => c.a > 0).flatMap((fg) => bgs.map((b) => ratio(fg, b))));
    el.dataset.live = String(out.length);
    out.push({
      i: out.length,
      label: `${el.tagName.toLowerCase()}${el.type && el.tagName === "INPUT" ? `[${el.type}]` : ""} "${(el.selectedOptions?.[0]?.textContent || el.value || el.placeholder || "").trim().slice(0, 24)}"`,
      computed: +worst.toFixed(2), fg: cs.webkitTextFillColor || cs.color, bg: hex(bgs[0]), appearance: cs.appearance,
    });
  });
  return out;
}
export function setTheme(dark) {
  const html = document.documentElement;
  html.classList.toggle("dark", dark); html.classList.toggle("light", !dark); html.style.colorScheme = dark ? "dark" : "light";
}

export async function runThemeCheck({ sample = 25 } = {}) {
  document.getElementById("theme-fixture-host")?.remove();
  const host = document.createElement("div");
  host.id = "theme-fixture-host";
  host.innerHTML =
    "<style>#theme-fixture *{position:static!important;transition:none!important;animation:none!important}#theme-fixture{position:relative;z-index:2147483647}</style>" +
    (await (await fetch("/__theme-fixture.html", { cache: "no-store" })).text());
  document.body.prepend(host);
  host.querySelectorAll("#theme-fixture input, #theme-fixture select, #theme-fixture textarea").forEach((e, i) => { e.dataset.ctl = String(i); });
  const html = document.documentElement;
  const wasDark = html.classList.contains("dark");
  const setDark = (on) => { html.classList.toggle("dark", on); html.classList.toggle("light", !on); html.style.colorScheme = on ? "dark" : "light"; };
  const settle = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

  setDark(false); await settle();
  const lightSig = signature();
  const light = measure("light");

  // Light mode with every dark: class stripped must compute identically (dark: classes are inert in light).
  const els = [...document.querySelectorAll("#theme-fixture [data-src]")];
  const original = els.map((e) => e.getAttribute("class") || "");
  els.forEach((e, i) => e.setAttribute("class", original[i].split(/\s+/).filter((c) => !c.startsWith("dark:")).join(" ")));
  await settle();
  const strippedSig = signature();
  els.forEach((e, i) => e.setAttribute("class", original[i]));
  await settle();

  setDark(true); await settle();
  const dark = measure("dark");
  setDark(false); await settle();
  const toggledSig = signature();
  setDark(wasDark);

  // Dark-specific = fails in dark but not (or less badly) in light. Same-ratio failures in both modes are
  // pre-existing light-mode design choices (e.g. white on cyan-600), not dark-mode regressions.
  const lightBySrc = new Map(light.fails.text.map((f) => [f.src + f.fg + f.bg, f]));
  dark.fails.darkOnly = dark.fails.text.filter((f) => !lightBySrc.has(f.src + f.fg + f.bg));
  const diff = (a, b) => a.reduce((n, s, i) => n + (s !== b[i] ? 1 : 0), 0);
  const cut = (f) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, { count: v.length, sample: v.slice(0, sample) }]));
  const report = {
    elements: els.length,
    dark: { checked: dark.checked, ...cut(dark.fails) },
    light: { checked: light.checked, ...cut(light.fails) },
    lightInvariance: { darkClassesStrippedDiff: diff(lightSig, strippedSig), afterToggleDiff: diff(lightSig, toggledSig) },
  };
  window.__themeReport = report;
  return report;
}
