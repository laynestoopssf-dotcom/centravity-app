// Centravity theme audit (static). Scans every class literal in app/, components/, utils/ and reports
// light-only classes with no dark counterpart + dark-mode text contrast below WCAG AA.
//
//   npm run audit:theme                      report; exits 1 on any finding
//   npm run audit:theme -- --fix             insert the dark counterparts (never touches light-mode classes)
//   npm run audit:theme -- --light-invariance  prove light mode is unchanged vs git HEAD (dark: tokens stripped)
import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";
import { analyze, type Category } from "./theme/analyze.mts";
import { checkControls } from "./theme/controls.mts";
import { APP, listSourceFiles, scanFile } from "./theme/scan.mts";

const args = new Set(process.argv.slice(2));
const verbose = args.has("--verbose");

const LABEL: Record<Category, string> = {
  "A-control": "A  form controls (dark-on-dark / stark white inputs, selects, textareas)",
  "B-white": "B  un-paired bg-white surfaces & buttons",
  "C-gradient": "C  light gradient stops (from-/via-/to-*-50, to-white)",
  "D-pastel": "D  pastel -50/-100/-200 banners, pills, column highlights",
  "E-text": "E  text below WCAG AA on its dark-mode surface",
  "F-border": "F  light borders / dividers / rings",
  "G-always-dark": "G  muted text failing AA on always-dark surfaces (Cockpit, sidebar)",
  "H-state": "H  active/selected states buried by the base dark: class",
};

if (args.has("--light-invariance")) {
  const changed = execFileSync("git", ["diff", "--name-only", "HEAD", "--", "app", "components", "utils"], { cwd: APP, encoding: "utf8" })
    .split("\n").filter((f) => /\.(tsx|ts)$/.test(f) && fs.existsSync(path.join(APP, f)));
  const strip = (s: string) => s.replace(/[ \t]+dark:[^\s"'`}]+/g, "").replace(/(["'`])dark:[^\s"'`}]+[ \t]+/g, "$1");
  const drift = changed.filter((f) => {
    const head = execFileSync("git", ["show", `HEAD:${f}`], { cwd: APP, encoding: "utf8", maxBuffer: 64 << 20 });
    return strip(head) !== strip(fs.readFileSync(path.join(APP, f), "utf8"));
  });
  console.log(`light-mode invariance: ${changed.length} changed files, ${drift.length} with non-dark: changes`);
  for (const f of drift) console.log(`  CHANGED  ${f}`);
  process.exit(drift.length ? 1 : 0);
}

const files = listSourceFiles();
const scans = files.map(scanFile);
const classes = analyze(scans);
const controls = checkControls(files, (f) => path.relative(APP, f));
const findings = [...classes.findings, ...controls.findings];
const edits = [...classes.edits, ...controls.edits];

if (args.has("--fix")) {
  const byFile = new Map<string, typeof edits>();
  for (const e of edits) byFile.set(e.file, [...(byFile.get(e.file) ?? []), e]);
  for (const [file, list] of byFile) {
    let src = fs.readFileSync(file, "utf8");
    for (const e of [...list].sort((a, b) => b.start - a.start || b.end - a.end)) src = src.slice(0, e.start) + e.text + src.slice(e.end);
    fs.writeFileSync(file, src);
  }
  console.log(`theme codemod: ${edits.length} edits across ${byFile.size} files`);
  process.exit(0);
}

const units = scans.reduce((n, s) => n + s.units.length, 0);
console.log(`theme audit: ${scans.length} files, ${units} class literals scanned\n`);
for (const cat of Object.keys(LABEL) as Category[]) {
  const list = findings.filter((f) => f.cat === cat);
  console.log(`${list.length ? "FAIL" : "PASS"}  ${LABEL[cat]}: ${list.length}`);
  const perFile = new Map<string, number>();
  for (const f of list) perFile.set(f.file, (perFile.get(f.file) ?? 0) + 1);
  if (verbose) for (const f of list) console.log(`        ${f.file}:${f.line}  ${f.token}${f.fix ? `  ->  ${f.fix}` : ""}${f.note ? `  (${f.note})` : ""}`);
  else if (list.length) console.log("        " + [...perFile].sort((a, b) => b[1] - a[1]).map(([f, n]) => `${f} ${n}`).join(", "));
}
const manual = findings.filter((f) => !f.fix);
if (manual.length) {
  console.log(`\nneeds a manual fix (${manual.length}):`);
  for (const f of manual) console.log(`  ${f.file}:${f.line}  ${f.token}  (${f.note})`);
}
console.log(`\n${findings.length ? `${findings.length} findings` : "0 findings - every light surface has a dark counterpart and dark-mode text meets WCAG AA"}`);
process.exit(findings.length ? 1 : 0);
