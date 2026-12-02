// Rendered theme check in real Google Chrome. Launches headless Chrome against the running app and:
//   1. measures the page's own <select>/<input>/<textarea> controls — computed contrast AND rendered pixel
//      contrast from a screenshot of each control — in Dark and Light mode;
//   2. mounts the theme fixture (real <select>, <input type="month|date">, <textarea>, <button>, worst-case
//      canaries) on that same page, so page-level styles (inline <style> tags) apply, and runs render-check.js;
//   3. reads the WebKit date/month shadow-DOM sub-fields (::-webkit-datetime-edit-*) through DevTools.
// The Dark pass emulates OS `prefers-color-scheme: light` and the Light pass OS `dark`, proving the in-app
// `.dark` class alone drives the theme.
//
//   npm run audit:theme:fixture && npm run audit:theme:chrome -- --url http://localhost:3000
//   npm run audit:theme:chrome -- --login jordan.price@centravitydemo.invalid --path /dashboard
//       (password from DEMO_LOGIN_PASSWORD / .env.local; never printed)
//   --without-control-css  negative control: strip the globals.css control rules (must fail)
//   npm run audit:theme:fixture -- --clean
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { renderedContrast } from "./theme/png.mts";

const argv = process.argv.slice(2);
const opt = (name: string, dflt: string | null = null) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : dflt);
const url = (opt("--url", "http://localhost:3000") as string).replace(/\/$/, "");
const pagePath = opt("--path", "/") as string;
const login = opt("--login");
const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const DATE_TYPES = new Set(["date", "month", "time", "datetime-local", "week"]);
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");

const probe = await fetch(`${url}/__theme-fixture.html`).catch(() => null);
if (!probe?.ok) {
  console.error(`No fixture at ${url}/__theme-fixture.html - start the app and run \`npm run audit:theme:fixture\` first.`);
  process.exit(2);
}
const password = login ? (process.env.DEMO_LOGIN_PASSWORD ?? fs.readFileSync(path.join(APP, ".env.local"), "utf8").match(/^DEMO_LOGIN_PASSWORD=(.*)$/m)?.[1]?.trim().replace(/^["']|["']$/g, "")) : null;
if (login && !password) { console.error("--login needs DEMO_LOGIN_PASSWORD (env or .env.local)"); process.exit(2); }

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "theme-chrome-"));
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
  const osScheme = (value: "light" | "dark") => s("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
  const settle = () => evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
  await s("Page.enable");
  await s("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

  await goto(`${url}/`);
  if (login) {
    await waitFor(`!!document.querySelector('input[type=email]')`);
    await evaluate(`(() => {
      const set = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
      set(document.querySelector('input[type=email]'), ${JSON.stringify(login)});
      set(document.querySelector('input[type=password]'), ${JSON.stringify(password)});
      document.querySelector('input[type=password]').closest('form').requestSubmit();
    })()`);
    if (!(await waitFor(`location.pathname.startsWith('/dashboard')`, 45000))) throw new Error(`sign-in as ${login} did not reach /dashboard`);
  }
  if (pagePath !== "/" || login) { await goto(`${url}${pagePath}`); await waitFor(`document.readyState === 'complete' && document.querySelectorAll('select, input').length > 0`, 45000); await sleep(3000); }
  await evaluate(`(async () => { window.__tc = await import('/__theme-check.js?' + Date.now()); })()`);

  // Negative control: drop the unlayered control rules from globals.css and the check must fail.
  if (argv.includes("--without-control-css")) {
    const removed = await evaluate(`(() => { let n = 0; for (const sh of document.styleSheets) { let rules; try { rules = sh.cssRules; } catch { continue; }
      for (let i = rules.length - 1; i >= 0; i--) { const t = rules[i].selectorText || ""; if (/\\.dark (select|option)|\\.dark :is\\(input|dark\\\\?:text-|datetime-edit/.test(t) || /text-fill-color/.test(rules[i].cssText)) { sh.deleteRule(i); n++; } } } return n; })()`);
    console.log(`negative control: removed ${removed} control rules`);
  }

  // 1. The page's own controls, rendered.
  const live: Record<string, any[]> = {};
  for (const dark of [true, false]) {
    await osScheme(dark ? "light" : "dark");
    await sleep(300);
    if ((await evaluate(`window.__tc.appTheme(${dark})`)) !== dark) throw new Error(`could not switch the app to ${dark ? "dark" : "light"} mode`);
    await settle(); await sleep(300);
    const list = await evaluate(`window.__tc.liveControls()`);
    for (const c of list) {
      const rect = await evaluate(`window.__tc.liveRect(${c.i})`);
      if (rect.width < 4 || rect.height < 4) continue;
      await sleep(150);
      const shot = await s("Page.captureScreenshot", { format: "png", clip: { ...rect, scale: 1 } });
      c.rendered = renderedContrast(Buffer.from(shot.data, "base64")).ratio;
    }
    live[dark ? "dark" : "light"] = list.filter((c: any) => c.rendered !== undefined);
  }

  // 2. Fixture, once per OS appearance: dark results under OS light, light results under OS dark.
  await osScheme("light");
  const darkRun = await evaluate(`window.__tc.runThemeCheck({ sample: 20 })`);
  await osScheme("dark");
  const lightRun = await evaluate(`window.__tc.runThemeCheck({ sample: 20 })`);

  // 3. WebKit date/month sub-fields.
  await s("DOM.enable");
  await s("CSS.enable");
  const shadow: Record<string, { fields: number; fails: object[] }> = {};
  for (const dark of [false, true]) {
    await osScheme(dark ? "light" : "dark");
    await evaluate(`window.__tc.setTheme(${dark})`); await settle();
    const { root } = await s("DOM.getDocument", { depth: -1, pierce: true });
    const fields: { idx: string; pseudo: string; nodeId: number }[] = [];
    const walk = (n: any, idx: string | null) => {
      const a: string[] = n.attributes ?? [];
      const get = (k: string) => { for (let i = 0; i < a.length; i += 2) if (a[i] === k) return a[i + 1]; return null; };
      let cur = idx;
      if (n.nodeName === "INPUT" && get("data-ctl") && DATE_TYPES.has(get("type") ?? "")) cur = get("data-ctl");
      const pseudo = get("pseudo");
      if (cur && pseudo && /^-webkit-datetime-edit/.test(pseudo)) fields.push({ idx: cur, pseudo, nodeId: n.nodeId });
      for (const c of [...(n.children ?? []), ...(n.shadowRoots ?? [])]) walk(c, cur);
    };
    walk(root, null);
    const fails: object[] = [];
    for (const f of fields) {
      const { computedStyle } = await s("CSS.getComputedStyleForNode", { nodeId: f.nodeId });
      const val = (k: string) => computedStyle.find((p: any) => p.name === k)?.value;
      const res = await evaluate(`(() => { const el = document.querySelector('#theme-fixture [data-ctl="${f.idx}"]'); if (!el || !el.getClientRects().length) return null;
        return [${JSON.stringify(val("color"))}, ${JSON.stringify(val("-webkit-text-fill-color"))}].filter(Boolean).map((c) => window.__tc.controlContrast(${JSON.stringify(f.idx)}, c)); })()`);
      if (!res) continue;
      const worst = res.sort((x: any, y: any) => x.ratio - y.ratio)[0];
      if (worst.ratio < 4.5) fails.push({ ...worst, field: f.pseudo.replace("-webkit-datetime-edit", "datetime-edit") });
    }
    shadow[dark ? "dark" : "light"] = { fields: fields.length, fails };
  }
  await evaluate(`window.__tc.setTheme(false)`);

  const d = darkRun.dark, l = lightRun.light;
  const inv = { stripped: darkRun.lightInvariance.darkClassesStrippedDiff + lightRun.lightInvariance.darkClassesStrippedDiff, toggled: darkRun.lightInvariance.afterToggleDiff + lightRun.lightInvariance.afterToggleDiff };
  const liveFails = (list: any[]) => list.filter((c) => c.computed < 4.5 || c.rendered < 3);
  console.log(`theme check in ${(await send("Browser.getVersion")).product} against ${url}${pagePath}${login ? ` (signed in as ${login})` : ""}`);
  console.log(`  page controls  - dark (OS light): ${live.dark.length} checked, ${liveFails(live.dark).length} failing | light (OS dark): ${live.light.length} checked, ${liveFails(live.light).length} failing`);
  console.log(`  fixture        - ${darkRun.elements} elements`);
  console.log(`  dark  (OS light) - controls failing: ${d.control.count}, light surfaces: ${d.surface.count}, light gradients: ${d.gradient.count}, dark-only text: ${d.darkOnly.count}`);
  console.log(`  dark  (OS light) - date/month sub-fields: ${shadow.dark.fields} checked, ${shadow.dark.fails.length} below 4.5:1`);
  console.log(`  light (OS dark)  - controls failing: ${l.control.count}; date/month sub-fields: ${shadow.light.fields} checked, ${shadow.light.fails.length} below 4.5:1`);
  console.log(`  light invariance - dark: classes stripped: ${inv.stripped} diffs, after toggling: ${inv.toggled} diffs`);
  const show = (label: string, list: object[]) => list.length && console.log(`\n${label}:\n` + list.map((x) => "  " + JSON.stringify(x)).join("\n"));
  if (argv.includes("--verbose")) show("page controls, dark", live.dark.map(({ rect, ...c }) => c));
  show("page controls failing, dark", liveFails(live.dark).map(({ rect, ...c }) => c));
  show("page controls failing, light", liveFails(live.light).map(({ rect, ...c }) => c));
  show("dark controls", d.control.sample);
  show("dark date/month sub-fields", shadow.dark.fails);
  show("dark gradients", d.gradient.sample);
  show("dark-only text", d.darkOnly.sample);
  show("light controls (light-mode design, not touched)", l.control.sample);
  show("light date/month sub-fields", shadow.light.fails);
  const failed = liveFails(live.dark).length + d.control.count + d.surface.count + shadow.dark.fails.length + inv.stripped + inv.toggled;
  process.exitCode = failed ? 1 : 0;
} finally {
  ws.close();
  await cleanup();
}
