// Builds a rendered-DOM fixture of every JSX element tree in app/, components/, utils/ (real class lists,
// real nesting, every conditional class state as a sibling clone, real <input>/<select>/<textarea>), for
// scripts/verify/theme/render-check.js to measure with the app's compiled CSS in Light and Dark mode.
//
//   npm run audit:theme:fixture   -> public/__theme-fixture.html + public/__theme-check.js (temporary; deleted
//                                     by `npm run audit:theme:fixture -- --clean`)
import fs from "fs";
import path from "path";
import { APP, listSourceFiles, scanFile, type Elem, type Unit } from "./theme/scan.mts";

const OUT_HTML = path.join(APP, "public/__theme-fixture.html");
const OUT_JS = path.join(APP, "public/__theme-check.js");

if (process.argv.includes("--clean")) {
  for (const f of [OUT_HTML, OUT_JS]) fs.rmSync(f, { force: true });
  console.log("removed theme fixture files from public/");
  process.exit(0);
}

const HTML_TAGS = new Set([
  "div", "span", "p", "h1", "h2", "h3", "h4", "h5", "h6", "button", "label", "table", "thead", "tbody", "tfoot", "tr", "th", "td",
  "ul", "ol", "li", "a", "section", "header", "footer", "nav", "main", "aside", "form", "strong", "em", "small", "code", "pre",
  "details", "summary", "dl", "dt", "dd", "fieldset", "legend", "article", "blockquote", "hr", "b", "i",
]);
const VOID = new Set(["input", "hr"]);
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const classesOf = (units: Unit[]) => units.flatMap((u) => u.tokens.filter((t) => !t.partial).map((t) => t.tok.raw)).join(" ");

function render(el: Elem, kids: Map<Elem, Elem[]>, file: string, extra: Unit[] = []): string {
  const base = el.units.filter((u) => !u.conditional);
  const conds = el.units.filter((u) => u.conditional);
  const cls = classesOf([...base, ...(extra.length ? extra : conds.slice(0, 1))]);
  const src = `${file}:${(base[0] ?? el.units[0])?.line ?? 0}`;
  const tag = el.icon ? "svg" : el.tag === "input" || el.tag === "select" || el.tag === "textarea" ? el.tag : HTML_TAGS.has(el.tag) ? el.tag : "div";
  const attrs = `class="${esc(cls)}" data-src="${esc(src)}"`;
  const children = kids.get(el) ?? [];
  let html: string;
  if (tag === "svg") html = `<svg ${attrs} data-icon="1" width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="2"/></svg>`;
  else if (tag === "input") html = `<input ${attrs} type="${esc(el.inputType ?? "text")}" value="${/^(date|month)$/.test(el.inputType ?? "") ? "2026-12" + (el.inputType === "date" ? "-02" : "") : "123"}" placeholder="Placeholder">`;
  else if (tag === "select") html = `<select ${attrs}><option>Option one</option><option>Option two</option></select>`;
  else if (tag === "textarea") html = `<textarea ${attrs} placeholder="Placeholder">Sample text</textarea>`;
  else if (VOID.has(tag)) html = `<${tag} ${attrs}>`;
  else html = `<${tag} ${attrs}>${el.hasText ? "Aa Sample 123" : ""}${children.map((c) => render(c, kids, file)).join("")}</${tag}>`;
  // Every other conditional state (active/selected/error...) as a sibling clone with a text leaf.
  if (!extra.length) for (const c of conds.slice(1)) html += render({ ...el, units: el.units }, new Map(), file, [c]);
  return html;
}

const sections: string[] = [];
let elements = 0;
for (const file of listSourceFiles()) {
  const scan = scanFile(file);
  const els = new Set<Elem>();
  const addUp = (e: Elem | null) => { for (let x = e; x; x = x.parent) els.add(x); };
  scan.units.forEach((u) => addUp(u.element));
  const live = [...els].filter((e) => !e.printOnly);
  if (!live.length) continue;
  const kids = new Map<Elem, Elem[]>();
  for (const e of live) if (e.parent && !e.parent.printOnly) kids.set(e.parent, [...(kids.get(e.parent) ?? []), e]);
  for (const list of kids.values()) list.sort((a, b) => a.pos - b.pos);
  const roots = live.filter((e) => !e.parent).sort((a, b) => a.pos - b.pos);
  elements += live.length;
  const rel = path.relative(APP, file);
  // Each component tree sits on the dashboard canvas (bg-gray-50 / dark:bg-slate-950), like the real shell.
  sections.push(`<section class="bg-gray-50 dark:bg-slate-950 p-2" data-file="${esc(rel)}">${roots.map((r) => render(r, kids, rel)).join("")}</section>`);
}

// Control canaries: real native controls in the worst cases the cascade has to win — no classes, a light-only
// text utility, the standard pattern, the recipe — on a card and on a pastel tint.
const CANARY_CLASSES = [
  "",
  "bg-white dark:bg-slate-800 text-gray-900",
  "bg-white dark:bg-slate-800 text-black",
  "bg-gray-50 dark:bg-slate-800 text-slate-800",
  "bg-white dark:bg-slate-800 text-gray-700 placeholder:text-gray-400",
  "bg-white dark:bg-slate-800 border border-gray-300 dark:border-slate-600 text-gray-900 dark:text-slate-100",
  "ui-control border",
];
// Selects the globals.css <select> rules must leave alone: a semantic status pill and a transparent inline select.
const SELECT_CANARIES = [
  "text-xs font-bold px-3 py-1.5 rounded-lg border bg-purple-50 dark:bg-purple-500/10 text-purple-700 dark:text-purple-300 border-purple-100 dark:border-purple-500/30",
  "bg-transparent text-sm font-bold text-gray-900 dark:text-slate-100",
];
const canary = (cls: string, i: number) => {
  const a = (tag: string) => `class="${esc(cls)}" data-src="canary:${tag}#${i}" data-canary="1"`;
  return `<select ${a("select")}><option>Sample</option></select>` +
    `<input ${a("month")} type="month" value="2026-12">` +
    `<input ${a("date")} type="date" value="2026-12-02">` +
    `<input ${a("text")} type="text" value="Sample 123" placeholder="Placeholder">` +
    `<textarea ${a("textarea")}>Sample</textarea>` +
    // Buttons get no CSS fallback (a saturated chip like bg-amber-400 text-amber-950 must keep its dark
    // text), so only the compliant variants: inherited, the paired pattern, the recipe.
    (cls === "" || /dark:text-|ui-control/.test(cls) ? `<button type="button" ${a("button")}>Sample</button>` : "");
};
sections.unshift(
  `<section class="bg-white dark:bg-slate-900 text-gray-900 dark:text-slate-100 p-2" data-file="canary:card">${CANARY_CLASSES.map(canary).join("")}` +
    SELECT_CANARIES.map((c, i) => `<select class="${esc(c)}" data-src="canary:select-keep#${i}" data-canary="1"><option>Quoted</option></select>`).join("") + `</section>`,
  `<section class="bg-emerald-50 dark:bg-emerald-500/10 text-emerald-900 dark:text-emerald-300 p-2" data-file="canary:tint">${CANARY_CLASSES.map(canary).join("")}</section>`,
);

fs.writeFileSync(OUT_HTML, `<div id="theme-fixture">${sections.join("\n")}</div>`);
fs.copyFileSync(path.join(APP, "scripts/verify/theme/render-check.js"), OUT_JS);
console.log(`theme fixture: ${elements} elements from ${sections.length} files -> public/__theme-fixture.html`);
