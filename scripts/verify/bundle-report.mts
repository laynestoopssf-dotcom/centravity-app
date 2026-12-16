// First-load JS report from a finished `next build` (.next/diagnostics/route-bundle-stats.json).
//
//   npm run audit:bundle                         per-route raw + gzip first-load JS, largest /dashboard chunks
//   npm run audit:bundle -- --json out.json      also write the numbers (before/after comparisons)
//   npm run audit:bundle -- --compare base.json  print the delta against an earlier --json run
import fs from "fs";
import path from "path";
import zlib from "zlib";
import { fileURLToPath } from "url";

const APP = path.resolve(fileURLToPath(import.meta.url), "../../..");
const argv = process.argv.slice(2);
const flag = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const statsPath = path.join(APP, ".next/diagnostics/route-bundle-stats.json");
if (!fs.existsSync(statsPath)) { console.error("Run `npm run build` first."); process.exit(1); }

type RouteStat = { route: string; firstLoadUncompressedJsBytes: number; firstLoadChunkPaths: string[] };
const stats = JSON.parse(fs.readFileSync(statsPath, "utf8")) as RouteStat[];
const gz = new Map<string, number>();
const gzipOf = (p: string) => {
  if (!gz.has(p)) gz.set(p, zlib.gzipSync(fs.readFileSync(path.join(APP, p)), { level: 9 }).length);
  return gz.get(p)!;
};
const kb = (b: number) => `${(b / 1024).toFixed(1)} KB`;

const routes = stats.map((s) => ({ route: s.route, raw: s.firstLoadUncompressedJsBytes, gzip: s.firstLoadChunkPaths.reduce((t, p) => t + gzipOf(p), 0), chunks: s.firstLoadChunkPaths.length }))
  .sort((a, b) => a.route.localeCompare(b.route));
console.log("First-load JS per route (raw / gzip / chunks)");
for (const r of routes) console.log(`  ${r.route.padEnd(28)} ${kb(r.raw).padStart(10)} ${kb(r.gzip).padStart(10)} ${String(r.chunks).padStart(4)}`);

const dash = stats.find((s) => s.route === "/dashboard");
if (dash) {
  console.log("\nLargest /dashboard first-load chunks");
  const rows = dash.firstLoadChunkPaths.map((p) => {
    const src = fs.readFileSync(path.join(APP, p), "utf8");
    const mods = [...new Set([...src.matchAll(/\[project\]\/((?:node_modules\/)?[^\s"'[\]]+?\.(?:tsx?|m?js))/g)].map((m) => m[1].replace(/^node_modules\/(@[^/]+\/[^/]+|[^/]+).*/, "pkg:$1")))];
    return { p, raw: src.length, gzip: gzipOf(p), mods };
  }).sort((a, b) => b.raw - a.raw);
  for (const r of rows.slice(0, 8)) console.log(`  ${path.basename(r.p).padEnd(22)} ${kb(r.raw).padStart(10)} ${kb(r.gzip).padStart(9)}  ${r.mods.slice(0, 6).join(", ")}${r.mods.length > 6 ? ` +${r.mods.length - 6}` : ""}`);
}

const out = flag("--json");
if (out) fs.writeFileSync(out, JSON.stringify(routes, null, 2));
const base = flag("--compare");
if (base) {
  const before = new Map((JSON.parse(fs.readFileSync(base, "utf8")) as typeof routes).map((r) => [r.route, r]));
  console.log("\nDelta vs baseline (raw / gzip)");
  for (const r of routes) {
    const b = before.get(r.route);
    if (!b) continue;
    const pct = (n: number, o: number) => (o ? `${(((n - o) / o) * 100).toFixed(1)}%` : "-");
    console.log(`  ${r.route.padEnd(28)} ${kb(b.raw)} -> ${kb(r.raw)} (${pct(r.raw, b.raw)})   ${kb(b.gzip)} -> ${kb(r.gzip)} (${pct(r.gzip, b.gzip)})`);
  }
}
