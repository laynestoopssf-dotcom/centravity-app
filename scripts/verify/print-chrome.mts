// Print / Save-PDF check for the report tabs in real headless Google Chrome, signed in, in Dark Mode.
// For Weekly Rank and Agency MTD it emulates `@media print` (Emulation.setEmulatedMedia) and asserts:
//   - only the report prints: nothing outside [data-print-root] is visible (sidebar, top header, theme switch,
//     location filter, AI chat, toasts) and no buttons / selects / inputs show inside it;
//   - the print-only header (agency · location · period · printed timestamp) is visible in print, hidden on screen;
//   - Dark Mode prints as paper: no dark fills, and no text below WCAG AA that isn't equally low in Light print;
//   - nothing is clipped (no scroll container / max-h still cutting content off);
//   - Page.printToPDF honours `@page { size: landscape }` (MediaBox wider than tall).
// Saves a print-media screenshot and the PDF per tab to --out (default: $TMPDIR/centravity-print-check).
//
//   npm run audit:print:chrome -- --login jordan.price@centravitydemo.invalid [--url http://localhost:3000]
//       (password from DEMO_LOGIN_PASSWORD / .env.local; never printed)
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";

const argv = process.argv.slice(2);
const opt = (name: string, dflt: string | null = null) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : dflt);
const url = (opt("--url", "http://localhost:3000") as string).replace(/\/$/, "");
const login = opt("--login");
const outDir = opt("--out", path.join(os.tmpdir(), "centravity-print-check")) as string;
const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const TABS = [{ label: "Weekly Rank", slug: "weekly-rank" }, { label: "Agency MTD", slug: "agency-mtd" }];

if (!login) { console.error("--login <email> is required (the report tabs need a signed-in owner/manager)"); process.exit(2); }
const password = process.env.DEMO_LOGIN_PASSWORD ?? fs.readFileSync(path.join(APP, ".env.local"), "utf8").match(/^DEMO_LOGIN_PASSWORD=(.*)$/m)?.[1]?.trim().replace(/^["']|["']$/g, "");
if (!password) { console.error("--login needs DEMO_LOGIN_PASSWORD (env or .env.local)"); process.exit(2); }
fs.mkdirSync(outDir, { recursive: true });

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "print-chrome-"));
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--hide-scrollbars", "--window-size=1440,1000", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
const cleanup = async () => {
  const exited = new Promise((r) => chrome.once("exit", r));
  chrome.kill();
  await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
};
const wsUrl = await new Promise<string>((resolve, reject) => {
  let buf = "";
  chrome.stderr!.on("data", (d) => { buf += d; const m = buf.match(/DevTools listening on (ws:\/\/\S+)/); if (m) resolve(m[1]); });
  chrome.on("exit", (c) => reject(new Error(`Chrome exited (${c}) before DevTools came up`)));
  setTimeout(() => reject(new Error("Chrome DevTools did not start within 15s")), 15000);
});
const ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let seq = 0;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
const events: ((m: any) => void)[] = [];
ws.addEventListener("message", (e: any) => {
  const m = JSON.parse(String(e.data));
  const p = m.id && pending.get(m.id);
  if (p) { pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
  else events.forEach((l) => l(m));
});
const send = (method: string, params: object = {}, sessionId?: string): Promise<any> =>
  new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// In-page measurement. Colors go through a 1x1 canvas so oklch()/oklab() (Tailwind v4) resolve to sRGB.
const MEASURE = `(() => {
  const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const rgba = (c) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#000'; ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data;
    return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 }; };
  const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const ratio = (x, y) => { const [h, l] = [lum(x), lum(y)].sort((p, q) => q - p); return (h + 0.05) / (l + 0.05); };
  const root = document.querySelector('[data-print-root]');
  const shown = (el) => { for (let n = el; n; n = n.parentElement) if (getComputedStyle(n).display === 'none') return false; return el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  const surface = (el) => { const chain = []; for (let n = el; n; n = n.parentElement) chain.push(n); let c = { r: 255, g: 255, b: 255 };
    for (const n of chain.reverse()) { const bg = rgba(getComputedStyle(n).backgroundColor); if (bg.a > 0) c = { r: bg.r * bg.a + c.r * (1 - bg.a), g: bg.g * bg.a + c.g * (1 - bg.a), b: bg.b * bg.a + c.b * (1 - bg.a) }; } return c; };
  const label = (el) => (el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + ' "' + (el.textContent || el.getAttribute('aria-label') || '').trim().replace(/\\s+/g, ' ').slice(0, 40) + '"');
  if (!root) return { error: 'no [data-print-root]' };

  const outside = [];
  for (const el of document.body.querySelectorAll('*')) {
    if (el === root || root.contains(el) || el.contains(root)) continue;
    if (['SCRIPT', 'STYLE', 'LINK', 'META', 'NOSCRIPT', 'TEMPLATE'].includes(el.tagName)) continue;
    if (shown(el) && el.getBoundingClientRect().width * el.getBoundingClientRect().height > 0) outside.push(label(el));
  }
  const controls = [...root.querySelectorAll('button:not([data-print-keep]), select, input, textarea, [data-print-hide]')].filter(shown).map(label);
  const header = root.querySelector('[data-print-header]');
  const headerText = header && shown(header) ? header.textContent.trim().replace(/\\s+/g, ' ') : null;

  const darkFills = [], lowText = [], clipped = [];
  for (const el of [root, ...root.querySelectorAll('*')]) {
    if (!shown(el)) continue;
    const cs = getComputedStyle(el);
    const bg = rgba(cs.backgroundColor);
    const cls = typeof el.className === 'string' ? el.className : '';
    if (bg.a > 0.3 && lum(bg) < 0.18 && /dark:bg-/.test(cls)) darkFills.push(label(el) + ' ' + cs.backgroundColor);
    if (cs.backgroundImage !== 'none' && /dark:(from|via|to)-/.test(cls)) darkFills.push(label(el) + ' gradient');
    const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (ownText) {
      const fg = rgba(cs.color), r = ratio(fg, surface(el));
      const size = parseFloat(cs.fontSize), bold = Number(cs.fontWeight) >= 700;
      const need = size >= 24 || (bold && size >= 18.66) ? 3 : 4.5;
      if (r < need) lowText.push({ el: label(el), ratio: +r.toFixed(2), need, color: cs.color });
    }
    const ox = cs.overflowX, oy = cs.overflowY;
    if ((ox !== 'visible' && el.scrollWidth > el.clientWidth + 1) || (oy !== 'visible' && el.scrollHeight > el.clientHeight + 1)) {
      if (!(el.clientHeight <= 12 && el.scrollHeight <= 12)) clipped.push(label(el) + ' ' + ox + '/' + oy + ' ' + el.scrollWidth + 'x' + el.scrollHeight + ' in ' + el.clientWidth + 'x' + el.clientHeight);
    }
  }
  return { outside, controls, headerText, darkFills, lowText, clipped, dark: document.documentElement.classList.contains('dark'), rows: root.querySelectorAll('tbody tr').length };
})()`;

let failures = 0;
try {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const s = (method: string, params: object = {}) => send(method, params, sessionId);
  const evaluate = async (expression: string) => {
    const r = await s("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const waitFor = async (expr: string, ms = 30000) => { for (let t = 0; t < ms; t += 250) { if (await evaluate(expr).catch(() => false)) return true; await sleep(250); } return false; };
  const goto = async (to: string) => {
    const loaded = new Promise((r) => events.push((m) => m.method === "Page.loadEventFired" && m.sessionId === sessionId && r(null)));
    await s("Page.navigate", { url: to });
    await loaded;
  };
  const settle = () => evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
  await s("Page.enable");
  await s("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  // OS appearance light, so only the app's own .dark class can make the page dark.
  await s("Emulation.setEmulatedMedia", { media: "screen", features: [{ name: "prefers-color-scheme", value: "light" }] });

  await goto(`${url}/`);
  await waitFor(`!!document.querySelector('input[type=email]')`);
  await evaluate(`(() => {
    const set = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
    set(document.querySelector('input[type=email]'), ${JSON.stringify(login)});
    set(document.querySelector('input[type=password]'), ${JSON.stringify(password)});
    document.querySelector('input[type=password]').closest('form').requestSubmit();
  })()`);
  if (!(await waitFor(`location.pathname.startsWith('/dashboard')`, 45000))) throw new Error(`sign-in as ${login} did not reach /dashboard`);
  await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Weekly Rank')`, 45000);
  await sleep(2000);

  const appTheme = async (dark: boolean) => {
    for (let n = 0; n < 3; n++) {
      if ((await evaluate(`document.documentElement.classList.contains('dark')`)) === dark) return true;
      await evaluate(`(() => { const t = [...document.querySelectorAll('button[aria-label*="mode" i]')].find((b) => b.getClientRects().length); t && t.click(); })()`);
      await sleep(500);
    }
    return (await evaluate(`document.documentElement.classList.contains('dark')`)) === dark;
  };

  console.log(`print check in ${(await send("Browser.getVersion")).product} against ${url}/dashboard (signed in as ${login})`);
  for (const tab of TABS) {
    await s("Emulation.setEmulatedMedia", { media: "screen", features: [{ name: "prefers-color-scheme", value: "light" }] });
    const clicked = await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(tab.label)}); b && b.click(); return !!b; })()`);
    if (!clicked || !(await waitFor(`!!document.querySelector('[data-print-root]')`, 30000))) { console.log(`  FAIL  ${tab.label}: tab or [data-print-root] not found`); failures++; continue; }
    await sleep(2500);
    if (!(await appTheme(true))) throw new Error("could not switch the app to Dark Mode");
    const screenHeader = await evaluate(`(() => { const h = document.querySelector('[data-print-root] [data-print-header]'); return h ? getComputedStyle(h).display : 'missing'; })()`);
    const printButton = await evaluate(`[...document.querySelectorAll('[data-print-root] button')].some((b) => /Print \\/ Save PDF/.test(b.textContent) && b.getClientRects().length > 0)`);

    const measure = async (dark: boolean) => {
      await s("Emulation.setEmulatedMedia", { media: "screen", features: [{ name: "prefers-color-scheme", value: dark ? "light" : "dark" }] });
      await appTheme(dark);
      await s("Emulation.setEmulatedMedia", { media: "print", features: [{ name: "prefers-color-scheme", value: dark ? "light" : "dark" }] });
      await evaluate(`window.dispatchEvent(new Event('beforeprint'))`);
      await settle(); await sleep(400);
      return evaluate(MEASURE);
    };
    const light = await measure(false);
    const dark = await measure(true);
    const lightLow = new Set(light.lowText.map((x: any) => x.el));
    const darkOnlyLow = dark.lowText.filter((x: any) => !lightLow.has(x.el));

    const shot = await s("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    const png = path.join(outDir, `${tab.slug}-print-dark.png`);
    fs.writeFileSync(png, Buffer.from(shot.data, "base64"));
    const pdf = await s("Page.printToPDF", { preferCSSPageSize: true, printBackground: true });
    const pdfBuf = Buffer.from(pdf.data, "base64");
    const pdfPath = path.join(outDir, `${tab.slug}-dark.pdf`);
    fs.writeFileSync(pdfPath, pdfBuf);
    const box = pdfBuf.toString("latin1").match(/\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/);
    const [w, h] = box ? [Number(box[3]) - Number(box[1]), Number(box[4]) - Number(box[2])] : [0, 0];
    const pages = (pdfBuf.toString("latin1").match(/\/Type\s*\/Page(?!s)/g) || []).length;
    await s("Emulation.setEmulatedMedia", { media: "screen", features: [{ name: "prefers-color-scheme", value: "light" }] });

    const checks: [boolean, string, string][] = [
      [dark.dark === true, "app is in Dark Mode (.dark on <html>, OS appearance light)", ""],
      [printButton, "'Print / Save PDF' button visible on screen", ""],
      [screenHeader === "none", "print header hidden on screen", screenHeader],
      [!!dark.headerText && /·.*·.*·\s*Printed /.test(dark.headerText), "print header visible in print", dark.headerText ?? "not visible"],
      [dark.outside.length === 0, "nothing outside the report prints (sidebar, top header, theme switch, filters, widgets)", dark.outside.slice(0, 5).join(" | ")],
      [dark.controls.length === 0, "no buttons / selects / inputs inside the report", dark.controls.slice(0, 5).join(" | ")],
      [dark.darkFills.length === 0, "no dark fills or dark gradients in Dark-Mode print", dark.darkFills.slice(0, 5).join(" | ")],
      [darkOnlyLow.length === 0, `text contrast: no Dark-print text below AA that Light print doesn't share (${dark.lowText.length} dark / ${light.lowText.length} light below AA)`,
        darkOnlyLow.slice(0, 5).map((x: any) => `${x.el} ${x.ratio}`).join(" | ")],
      [dark.clipped.length === 0 && light.clipped.length === 0, "nothing clipped (scroll containers / max-h unclipped)", [...dark.clipped, ...light.clipped].slice(0, 4).join(" | ")],
      [w > h && w > 0, "PDF page is landscape (@page size: landscape)", `${w}x${h}pt, ${pages} page(s)`],
    ];
    console.log(`\n${tab.label}  (${dark.rows} table rows)`);
    for (const [cond, lbl, extra] of checks) {
      if (!cond) failures++;
      console.log(`  ${cond ? "PASS" : "FAIL"}  ${lbl}${extra ? `  (${extra})` : ""}`);
    }
    if (dark.lowText.length) console.log(`  note  text below AA in BOTH light and dark print (light-mode design, unchanged): ${dark.lowText.slice(0, 4).map((x: any) => `${x.el} ${x.ratio}`).join(" | ")}`);
    console.log(`  saved ${png}\n  saved ${pdfPath}`);
  }
  await appTheme(false);
  console.log(`\n${failures ? `${failures} print check(s) failed` : "all print checks passed"}`);
  process.exitCode = failures ? 1 : 0;
} finally {
  ws.close();
  await cleanup();
}
