// Executive PDF audit: renders the Weekly Rank and Agency MTD sheets from utils/executivePdfExport.ts
// for 0 / 6 / 20 producer fixtures (plus 25-, 26- and 40-row edge cases) and inspects the real PDF bytes.
//
//   npm run audit:pdf                 assertions only
//   npm run audit:pdf -- --preview    also writes the PDFs + PNG previews (macOS quicklook) to /tmp/centravity-pdf-check
//   npm run audit:pdf -- --bundle     also checks a finished `next build`: jspdf must not be in /dashboard's initial JS
import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";
import { fileURLToPath } from "url";

const APP = path.resolve(fileURLToPath(import.meta.url), "../../..");
const pdf = await import(`${APP}/utils/executivePdfExport.ts`);
type Sheet = import("../../utils/executivePdfExport.ts").ExecutiveSheet;
type Rendered = import("../../utils/executivePdfExport.ts").RenderedPdf;
type WeeklyInput = import("../../utils/executivePdfExport.ts").WeeklyRankExportInput;
type MtdInput = import("../../utils/executivePdfExport.ts").AgencyMtdExportInput;

const args = new Set(process.argv.slice(2));
const OUT = "/tmp/centravity-pdf-check";
let passed = 0, failed = 0;
const check = (label: string, ok: boolean, detail = "") => {
  if (ok) passed++;
  else { failed++; console.log(`  FAIL  ${label}${detail ? `  (${detail})` : ""}`); }
};

// --- fixtures --------------------------------------------------------------------------------
const FIRST = ["Avery", "Jordan", "Riley", "Frank", "Graysen", "Stormy", "Alex", "Morgan", "Casey", "Taylor", "Jamie", "Quinn", "Reese", "Rowan", "Skyler", "Parker", "Hayden", "Emerson", "Finley", "Logan", "Sawyer", "Dakota", "Kendall", "Marlowe", "Sage", "Tatum", "Blair", "Ellis", "Harper", "Lennon", "Remy", "Shiloh", "Arden", "Bellamy", "Campbell", "Darby", "Ever", "Greer", "Hollis", "Indigo"];
const LAST = ["Nguyen", "Price", "Chen", "Little", "Denlinger", "Monroe", "Baklamov", "Okafor", "Ramirez", "Whitfield", "Castellanos-Ortega", "Lindqvist", "Patel", "Brennan", "Yamamoto", "Abernathy", "Kowalski", "Delacroix", "Fitzgerald", "Haddad"];
const nameAt = (i: number) => `${FIRST[i % FIRST.length]} ${LAST[(i * 7) % LAST.length]}`;
// Deterministic pseudo-random so every run renders identical sheets.
const rng = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);

function weeklyFixture(n: number, withOwner = false): WeeklyInput {
  const r = rng(n * 97 + 11);
  const producers = Array.from({ length: n }, (_, i) => {
    const apps = Math.max(0, Math.round(14 - i * 0.6 + r() * 4));
    const lines = { Auto: Math.round(apps * 0.45), Fire: Math.round(apps * 0.3), Life: Math.round(apps * 0.12), Commercial: Math.round(apps * 0.08), Health: 0 };
    lines.Health = Math.max(0, apps - lines.Auto - lines.Fire - lines.Life - lines.Commercial);
    return {
      name: nameAt(i), apps, pncPremium: Math.round(apps * (1180 + r() * 900) * 100) / 100, lhPremium: Math.round(lines.Life * (640 + r() * 800) * 100) / 100,
      lines, quotes: apps * 2 + Math.round(r() * 9), pivots: Math.round(r() * 6), convos: apps * 3 + Math.round(r() * 12), touches: 80 + Math.round(r() * 160),
    };
  }).sort((a, b) => b.apps - a.apps);
  return {
    agencyName: "Centravity Demo Agency", location: n === 20 ? "Summit Ridge Office" : "All Locations",
    weekStart: new Date(2026, 10, 30), weekEnd: new Date(2026, 11, 6, 23, 59, 59), rankedBy: "Total Apps",
    producers,
    owners: withOwner ? [{ name: "Morgan Ellis", apps: 3, pncPremium: 4200, lhPremium: 900, lines: null, quotes: 6, pivots: 1, convos: 9, touches: 40 }] : [],
    prevTotals: { apps: Math.round(n * 8.5), quotes: n * 20, touches: n * 150 },
    teamTargets: { apps: n * 12, quotes: n * 25, touches: n * 200 },
    pacingDay: 5, prodDays: 5, generatedAt: new Date(2026, 11, 4, 15, 42),
  };
}

function mtdFixture(n: number, withOwner = false): MtdInput {
  const r = rng(n * 131 + 7);
  const producers = Array.from({ length: n }, (_, i) => {
    const apps = Math.max(0, Math.round(34 - i * 1.3 + r() * 8));
    const lines = { Auto: Math.round(apps * 0.42), Fire: Math.round(apps * 0.3), Life: Math.round(apps * 0.14), Commercial: Math.round(apps * 0.08), Health: 0 };
    lines.Health = Math.max(0, apps - lines.Auto - lines.Fire - lines.Life - lines.Commercial);
    return { name: nameAt(i + 3), apps, premium: Math.round(apps * (1150 + r() * 1300)), lines, quotes: apps * 3 + Math.round(r() * 15), touches: 400 + Math.round(r() * 600), appsTarget: i % 4 === 3 ? 0 : 30 + (i % 3) * 5 };
  }).sort((a, b) => b.premium - a.premium);
  const sum = (k: "apps" | "premium" | "quotes" | "touches") => producers.reduce((s, p) => s + p[k], 0);
  const lines = producers.reduce((acc, p) => { for (const k of pdf.LINE_KEYS) acc[k] += p.lines[k]; return acc; }, { Auto: 0, Fire: 0, Life: 0, Commercial: 0, Health: 0 });
  return {
    agencyName: "Centravity Demo Agency", location: n === 20 ? "Summit Ridge Office" : "All Locations",
    month: "2026-12", isCurrentMonth: true, dateMode: "written",
    totals: {
      premium: sum("premium") + (withOwner ? 5100 : 0), apps: sum("apps") + (withOwner ? 3 : 0), quotes: sum("quotes"), touches: sum("touches"),
      appsTarget: producers.reduce((s, p) => s + p.appsTarget, 0),
      projectedPremium: sum("premium") * 7.75, projectedApps: Math.round(sum("apps") * 7.75), projectedQuotes: Math.round(sum("quotes") * 7.75), projectedTouches: Math.round(sum("touches") * 7.75),
      premiumPacePct: n ? 12.4 : null, appsPacePct: n ? -3.1 : null, quotesPacePct: n ? 5 : null, touchesPacePct: n ? 0.4 : null,
    },
    lines, producers,
    owners: withOwner ? [{ name: "Morgan Ellis", apps: 3, premium: 5100, lines: null, quotes: 8, touches: 120, appsTarget: 0 }] : [],
    generatedAt: new Date(2026, 11, 4, 15, 42),
  };
}

// --- PDF inspection --------------------------------------------------------------------------
const latin1 = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");
const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
const pdfStrings = (src: string) => [...src.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map((m) => m[1]);
const indexOfText = (src: string, text: string) => src.indexOf(`(${esc(text)}) Tj`);
const hasText = (src: string, text: string) => indexOfText(src, text) >= 0;

function inspect(label: string, sheet: Sheet, out: Rendered, expect: { producers: number; maxPages?: number }) {
  const src = latin1(out.bytes);
  const pages = (src.match(/\/Type \/Page(?![s\w])/g) || []).length;
  const onePage = expect.producers <= 26;
  check(`${label}: %PDF- header + %%EOF`, src.startsWith("%PDF-") && src.trimEnd().endsWith("%%EOF"));
  if (onePage) {
    check(`${label}: pageCount === 1`, out.pageCount === 1 && pages === 1, `doc=${out.pageCount} objects=${pages}`);
    check(`${label}: table + notes end above the footer`, out.fit.tableHeight <= out.fit.available && out.fit.tableBottom + sheet.notes.length * 10 + 4 <= pdf.TABLE_BOTTOM + 0.01,
      `table ${out.fit.tableHeight}/${out.fit.available}, bottom ${out.fit.tableBottom}`);
    check(`${label}: footer "Page 1 of 1"`, hasText(src, `Centravity \u00B7 ${sheet.agencyName} \u00B7 Page 1 of 1`));
  } else {
    check(`${label}: overflow paginates with a repeated header`, out.pageCount === pages && pages >= 2 && pages <= (expect.maxPages ?? 3), `pages=${pages}`);
    check(`${label}: overflow footer "Page 2 of N"`, hasText(src, `Centravity \u00B7 ${sheet.agencyName} \u00B7 Page 2 of ${pages}`));
    check(`${label}: overflow repeats the column header`, (src.match(new RegExp(`\\(${esc("Producer")}\\) Tj`, "g")) || []).length === pages);
  }
  check(`${label}: US Letter landscape MediaBox`, /\/MediaBox \[0 0 792\.?0* 612\.?0*\]/.test(src));
  check(`${label}: every column header drawn in full`, sheet.columns.every((c) => hasText(src, c.label)), sheet.columns.filter((c) => !hasText(src, c.label)).map((c) => c.label).join(", "));
  const clipped = sheet.rows.flatMap((r) => sheet.columns.filter((c) => c.key !== "name" && c.key !== "rank" && (r[c.key] ?? "").length > 1 && !hasText(src, r[c.key])).map((c) => `${r.rank} ${c.key}=${r[c.key]}`));
  check(`${label}: no figure is clipped`, clipped.length === 0, clipped.slice(0, 4).join(", "));
  check(`${label}: every text run is single-byte Latin-1`, pdfStrings(src).every((s) => !s.includes("\u0000")));
  check(`${label}: title`, hasText(src, sheet.title));
  check(`${label}: header period + generated stamp`, hasText(src, sheet.period) && hasText(src, sheet.generatedLabel));
  check(`${label}: TEAM TOTAL row`, hasText(src, "TEAM TOTAL"));
  for (const k of sheet.kpis) check(`${label}: KPI ${k.label} = ${k.value}`, hasText(src, k.label.toUpperCase()) && hasText(src, k.value));
  for (const [key, value] of Object.entries(sheet.total)) if (value) check(`${label}: TEAM TOTAL ${key} = ${value}`, hasText(src, value));
  if (expect.producers === 0) {
    check(`${label}: empty-state row`, hasText(src, sheet.emptyMessage) && sheet.rows.length === 0);
  } else {
    check(`${label}: ${expect.producers} ranked rows`, sheet.rows.length === expect.producers);
    // Prefix match: a long name may be ellipsized to fit the Producer column.
    const positions = sheet.rows.map((r) => src.indexOf(`(${esc(r.name.slice(0, 12))}`));
    check(`${label}: every producer row present`, positions.every((p) => p >= 0), sheet.rows.filter((_, i) => positions[i] < 0).map((r) => r.name).join(", "));
    check(`${label}: rows drawn in rank order`, positions.every((p, i) => i === 0 || p > positions[i - 1]));
    check(`${label}: rank labels #1..#${expect.producers}`, sheet.rows.every((r, i) => r.rank === `#${i + 1}` && hasText(src, r.rank)));
    check(`${label}: premiums formatted as whole dollars`, sheet.rows.every((r) => /^\$\d{1,3}(,\d{3})*$/.test(r.premium) && hasText(src, r.premium)));
  }
}

// --- palette contrast (the light print palette must pass AA everywhere text sits) ----------------
const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const P = pdf.PDF_PALETTE;
for (const [fg, fgName] of [[P.ink, "ink"], [P.ink2, "ink2"]] as const) {
  for (const [bg, bgName] of [[P.paper, "paper"], [P.zebra, "zebra"], [P.surface, "surface"], [P.headFill, "headFill"], [P.badgeFill, "badgeFill"]] as const) {
    const c = contrast(fg, bg);
    check(`palette: ${fgName} on ${bgName} >= 4.5:1`, c >= 4.5, c.toFixed(2));
  }
}
check("palette: muted (footer + generated stamp, both on paper) >= 4.5:1", contrast(P.muted, P.paper) >= 4.5, contrast(P.muted, P.paper).toFixed(2));
check("palette: teal/blue accents (non-text) >= 3:1 on paper", contrast(P.teal, P.paper) >= 3 && contrast(P.blue, P.paper) >= 3);

// --- fit tiers ---------------------------------------------------------------------------------
const tier = pdf.fitTierFor;
check("fit tier: <=10 reps -> 9.5pt / 5.5pt", JSON.stringify(tier(0)) === JSON.stringify(tier(10)) && tier(10).fontSize === 9.5 && tier(10).cellPadding === 5.5);
check("fit tier: 16 reps -> 8.5pt / 4pt", tier(16).fontSize === 8.5 && tier(16).cellPadding === 4);
check("fit tier: 25 reps -> 7.2pt / 2.5pt", tier(25).fontSize === 7.2 && tier(25).cellPadding === 2.5);
check("fit tier: monotonic (never grows with more reps)", Array.from({ length: 40 }, (_, i) => tier(i)).every((t, i, a) => i === 0 || (t.fontSize <= a[i - 1].fontSize && t.cellPadding <= a[i - 1].cellPadding)));

// --- pure helpers ------------------------------------------------------------------------------
check("pdfSafe: Intl narrow space, en dash, curly quotes become Latin-1", pdf.pdfSafe("3:42\u202fPM \u2013 \u201CO\u2019Neil\u201D") === `3:42 PM - "O'Neil"`);
check("pdfSafe: keeps Latin-1 accents and the middle dot", pdf.pdfSafe("Jos\u00E9 \u00B7 M\u00FCller") === "Jos\u00E9 \u00B7 M\u00FCller");
check("fmtUsd rounds to whole dollars", pdf.fmtUsd(196.875) === "$197" && pdf.fmtUsd(1234567.5) === "$1,234,568" && pdf.fmtUsd(0) === "$0");
check("week range spans a year boundary", pdf.formatWeekRange(new Date(2025, 11, 29), new Date(2026, 0, 4)) === "Dec 29, 2025 - Jan 4, 2026");

// --- render fixtures ---------------------------------------------------------------------------
if (args.has("--preview")) fs.mkdirSync(OUT, { recursive: true });
const previews: string[] = [];
async function run(kind: "weekly" | "mtd", n: number, withOwner = false, save = false) {
  const sheet: Sheet = kind === "weekly" ? pdf.buildWeeklyRankSheet(weeklyFixture(n, withOwner)) : pdf.buildAgencyMtdSheet(mtdFixture(n, withOwner));
  const out: Rendered = await pdf.renderExecutivePdf(sheet);
  const label = `${kind === "weekly" ? "Weekly Rank" : "Agency MTD"} ${n} producers${withOwner ? " + owner" : ""}`;
  inspect(label, sheet, out, { producers: n });
  console.log(`  ${label}: ${out.pageCount} page(s), ${out.fit.fontSize}pt / ${out.fit.cellPadding}pt, table ${out.fit.tableHeight}pt of ${out.fit.available}pt, ${(out.bytes.length / 1024).toFixed(1)} KB -> ${out.fileName}`);
  if (save && args.has("--preview")) {
    const file = path.join(OUT, `${kind}-${n}${withOwner ? "-owner" : ""}.pdf`);
    fs.writeFileSync(file, out.bytes);
    previews.push(file);
  }
  return { sheet, out };
}

console.log("Executive PDF audit");
for (const n of [0, 6, 20]) {
  await run("weekly", n, false, n !== 6);
  await run("mtd", n, false, n !== 6);
}
const wk = await run("weekly", 6, true, true);
const mtd = await run("mtd", 6, true, true);
check("Weekly Rank: owner note only when owners are passed", wk.sheet.notes.some((x) => x.startsWith("Agency Owner")) && !pdf.buildWeeklyRankSheet(weeklyFixture(6)).notes.some((x) => x.startsWith("Agency Owner")));
check("Agency MTD: owner kept out of ranked rows", !mtd.sheet.rows.some((r) => r.name === "Morgan Ellis"));
check("Weekly Rank: KPI totals equal the TEAM TOTAL row", wk.sheet.kpis[0].value === wk.sheet.total.apps && wk.sheet.kpis[1].value === wk.sheet.total.premium && wk.sheet.kpis[2].value === wk.sheet.total.quotes && wk.sheet.kpis[3].value === wk.sheet.total.pivots && wk.sheet.kpis[4].value === wk.sheet.total.convos && wk.sheet.kpis[5].value === wk.sheet.total.touches);
check("Agency MTD: % of Team sums to ~100%", Math.abs(mtd.sheet.rows.reduce((s, r) => s + parseFloat(r.share), 0) - 100) < 0.5);
check("file names", wk.out.fileName === "Weekly-Rank_All-Locations_2026-11-30_to_2026-12-06.pdf" && mtd.out.fileName === "Agency-MTD_All-Locations_2026-12.pdf"
  && pdf.buildWeeklyRankSheet(weeklyFixture(20)).fileName === "Weekly-Rank_Summit-Ridge-Office_2026-11-30_to_2026-12-06.pdf");
for (const n of [25, 26]) { await run("weekly", n); await run("mtd", n); }
for (const kind of ["weekly", "mtd"] as const) {
  const sheet: Sheet = kind === "weekly" ? pdf.buildWeeklyRankSheet(weeklyFixture(40)) : pdf.buildAgencyMtdSheet(mtdFixture(40));
  const out: Rendered = await pdf.renderExecutivePdf(sheet);
  inspect(`${kind === "weekly" ? "Weekly Rank" : "Agency MTD"} 40 producers (enterprise overflow)`, sheet, out, { producers: 40 });
  console.log(`  ${kind} 40 producers: ${out.pageCount} page(s) at ${out.fit.fontSize}pt / ${out.fit.cellPadding}pt`);
}

// --- Team Commissions: payroll (always 1 page) + per-producer statement (paginates past 22 rows) ---
type PayrollInput = import("../../utils/executivePdfExport.ts").TeamPayrollExportInput;
type StatementInput = import("../../utils/executivePdfExport.ts").CommissionStatementExportInput;
const usd2 = (c: number) => `${c < 0 ? "-" : ""}$${(Math.abs(c) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const c100 = (v: number) => Math.round(v * 100);

function payrollFixture(n: number, ipsEnabled: boolean): PayrollInput {
  const r = rng(n * 53 + (ipsEnabled ? 1 : 0));
  const row = (i: number) => {
    const issuedApps = Math.round(4 + r() * 24);
    return {
      name: nameAt(i + 5), issuedApps, issuedPremium: Math.round(issuedApps * (900 + r() * 1400) * 100) / 100,
      pncComm: Math.round(r() * 420000) / 100, lifeComm: Math.round(r() * 180000) / 100, ipsComm: ipsEnabled && i % 3 === 0 ? Math.round(r() * 90000) / 100 : 0,
      adjustments: i % 4 === 0 ? 150 + (i % 3) * 25.5 : 0, isLocked: i % 7 === 6,
    };
  };
  return {
    agencyName: "Centravity Demo Agency", location: n === 20 ? "Summit Ridge Office" : "All Locations", month: "2026-12", ipsEnabled,
    producers: Array.from({ length: n }, (_, i) => row(i)),
    owners: [{ name: "Morgan Ellis", issuedApps: 9, issuedPremium: 14250.5, pncComm: 1710.06, lifeComm: 0, ipsComm: 0, adjustments: 0, isLocked: false }],
    generatedAt: new Date(2026, 11, 16, 9, 30),
  };
}

const STATEMENT_LINES = ["Auto", "Homeowners", "Term Life", "Whole Life", "Commercial Auto", "Medicare Supplemental", "Renters", "Health"];
function statementFixture(n: number, isLocked = false): StatementInput {
  const r = rng(n * 71 + 3);
  return {
    agencyName: "Centravity Demo Agency", producerName: "Jordan Price", location: "Summit Ridge Office", month: "2026-12",
    planName: "Producer Plan", tierLabel: "Tier 2 of 3", isLocked,
    rows: Array.from({ length: n }, (_, i) => {
      const premium = Math.round((300 + r() * 4200) * 100) / 100;
      const flat = STATEMENT_LINES[i % STATEMENT_LINES.length] === "Medicare Supplemental";
      return {
        issuedAt: new Date(2026, 11, 1 + (i % 15), 10), policyId: `0000${i}-aaaa-bbbb-cccc-${String(100000000000 + i * 7919).slice(-12)}`,
        productLine: STATEMENT_LINES[i % STATEMENT_LINES.length], status: "issued", premium,
        rateLabel: flat ? "$25/app" : `${10 + (i % 4) * 2.5}%`, payout: flat ? 25 : premium * ((10 + (i % 4) * 2.5) / 100),
      };
    }),
    bonusTotal: 275.5, pipelineComm: 1834.27, generatedAt: new Date(2026, 11, 16, 9, 30),
  };
}

function inspectCommission(label: string, sheet: Sheet, out: Rendered, expect: { rows: number; pages: number | "multi"; totalLabel: string; totalCents: number; headerLabel: string }) {
  const src = latin1(out.bytes);
  const pages = (src.match(/\/Type \/Page(?![s\w])/g) || []).length;
  check(`${label}: %PDF- header + %%EOF`, src.startsWith("%PDF-") && src.trimEnd().endsWith("%%EOF"));
  check(`${label}: US Letter landscape MediaBox`, /\/MediaBox \[0 0 792\.?0* 612\.?0*\]/.test(src));
  if (expect.pages === "multi") {
    check(`${label}: continues onto page 2+`, out.pageCount === pages && pages >= 2, `pages=${pages}`);
    check(`${label}: page 2 header "(continued)" + "Page 2 of N"`, hasText(src, `${sheet.title} (continued)`) && hasText(src, `Centravity \u00B7 ${sheet.agencyName} \u00B7 Page 2 of ${pages}`));
    check(`${label}: column headers repeat on every page`, (src.match(new RegExp(`\\(${esc(expect.headerLabel)}\\) Tj`, "g")) || []).length === pages, `pages=${pages}`);
    check(`${label}: readable fixed size (no shrink-to-fit)`, out.fit.fontSize === 8.5 && out.fit.cellPadding === 4, `${out.fit.fontSize}/${out.fit.cellPadding}`);
  } else {
    check(`${label}: pageCount === ${expect.pages}`, out.pageCount === expect.pages && pages === expect.pages, `doc=${out.pageCount} objects=${pages}`);
    check(`${label}: table + notes end above the footer`, out.fit.tableBottom + sheet.notes.length * 10 + 4 <= pdf.TABLE_BOTTOM + 0.01, `bottom ${out.fit.tableBottom}`);
  }
  check(`${label}: every column header drawn in full`, sheet.columns.every((c) => hasText(src, c.label)), sheet.columns.filter((c) => !hasText(src, c.label)).map((c) => c.label).join(", "));
  const clipped = sheet.rows.flatMap((r) => sheet.columns.filter((c) => c.key !== "name" && (r[c.key] ?? "").length > 1 && !hasText(src, r[c.key])).map((c) => `${c.key}=${r[c.key]}`));
  check(`${label}: no figure is clipped`, clipped.length === 0, clipped.slice(0, 4).join(", "));
  check(`${label}: every text run is single-byte Latin-1`, pdfStrings(src).every((s) => !s.includes("\u0000")));
  check(`${label}: ${expect.rows} rows`, sheet.rows.length === expect.rows);
  const kpiTwins = sheet.kpis.filter((k) => pdf.pdfSafe(k.label).toUpperCase() === expect.totalLabel).length;
  check(`${label}: ${expect.totalLabel} footer drawn once, in full`, sheet.total.name === expect.totalLabel
    && (src.match(new RegExp(`\\(${esc(expect.totalLabel)}\\) Tj`, "g")) || []).length === 1 + kpiTwins);
  check(`${label}: footer total == independent cent sum (${usd2(expect.totalCents)})`, sheet.total.payout === usd2(expect.totalCents) && hasText(src, usd2(expect.totalCents)), `sheet=${sheet.total.payout}`);
  for (const k of sheet.kpis) check(`${label}: KPI ${k.label} = ${k.value}`, hasText(src, pdf.pdfSafe(k.label).toUpperCase()) && hasText(src, k.value));
  if (expect.rows === 0) check(`${label}: empty-state row`, hasText(src, sheet.emptyMessage));
}

check("fmtUsd2: cents, thousands, negatives", pdf.fmtUsd2(1234.5) === "$1,234.50" && pdf.fmtUsd2(0.005) === "$0.01" && pdf.fmtUsd2(-12) === "-$12.00" && pdf.fmtUsd2(0) === "$0.00");
check("policyRef: 6-char non-identifying reference", pdf.policyRef("3f2a9c1e-0000-4000-8000-00000000ab12") === "#00AB12");

for (const [n, ips] of [[0, true], [6, true], [20, true], [26, true], [20, false]] as const) {
  const input = payrollFixture(n, ips);
  const sheet: Sheet = pdf.buildTeamPayrollSheet(input);
  const out: Rendered = await pdf.renderExecutivePdf(sheet);
  const totalCents = input.producers.reduce((s, p) => s + c100(p.pncComm) + c100(p.lifeComm) + c100(p.ipsComm) + c100(p.adjustments), 0);
  const label = `Team Payroll ${n} producers${ips ? " (IPS)" : ""}`;
  inspectCommission(label, sheet, out, { rows: n, pages: 1, totalLabel: "TOTAL TEAM PAYROLL", totalCents, headerLabel: "Producer" });
  check(`${label}: KPI Total Team Payroll == footer`, sheet.kpis[0].value === sheet.total.payout);
  check(`${label}: IPS/Securities column only when IPS is enabled`, sheet.columns.some((c) => c.key === "ips") === ips);
  check(`${label}: Owner separated (note, not a row, not in the total)`, !sheet.rows.some((r) => r.name === "Morgan Ellis") && sheet.notes.some((x) => /^Owner production \(tracked separately, not in TOTAL TEAM PAYROLL\): Morgan Ellis - 9 issued apps, \$14,251 premium, \$1,710\.06 est\.$/.test(x)));
  check(`${label}: each row payout == its own cent sum`, input.producers.every((p, i) => sheet.rows.some((r) => r.name === pdf.pdfSafe(p.name) && r.payout === usd2(c100(p.pncComm) + c100(p.lifeComm) + c100(p.ipsComm) + c100(p.adjustments)))));
  console.log(`  ${label}: ${out.pageCount} page(s), ${out.fit.fontSize}pt, ${(out.bytes.length / 1024).toFixed(1)} KB -> ${out.fileName}`);
  if (n === 20 && ips && args.has("--preview")) { const f = path.join(OUT, "team-payroll-20.pdf"); fs.writeFileSync(f, out.bytes); previews.push(f); }
}
check("Team Payroll file name", pdf.buildTeamPayrollSheet(payrollFixture(20, true)).fileName === "Team-Commissions_Summit-Ridge-Office_2026-12.pdf");

for (const [n, pages] of [[0, 1], [1, 1], [22, 1], [23, "multi"], [35, "multi"]] as const) {
  const input = statementFixture(n);
  const sheet: Sheet = pdf.buildCommissionStatementSheet(input);
  const out: Rendered = await pdf.renderExecutivePdf(sheet);
  const totalCents = input.rows.reduce((s, r) => s + c100(r.payout), 0);
  const label = `Commission Statement ${n} rows`;
  inspectCommission(label, sheet, out, { rows: n, pages, totalLabel: "TOTAL ESTIMATED PAYOUT", totalCents, headerLabel: "Product Line" });
  check(`${label}: KPI Total Estimated Payout == footer`, sheet.kpis[0].value === sheet.total.payout);
  check(`${label}: header names Producer, Location, Month and Active Tier`, sheet.title === "Commission Statement - Jordan Price" && sheet.subtitle.includes("Summit Ridge Office") && sheet.subtitle.includes("Active Tier: Producer Plan \u00B7 Tier 2 of 3") && sheet.period === "December 2026");
  check(`${label}: no client identifier, only policy refs`, sheet.rows.every((r, i) => r.ref === pdf.policyRef(input.rows[i].policyId)));
  console.log(`  ${label}: ${out.pageCount} page(s), ${out.fit.fontSize}pt / ${out.fit.cellPadding}pt, ${(out.bytes.length / 1024).toFixed(1)} KB -> ${out.fileName}`);
  if ((n === 22 || n === 35) && args.has("--preview")) { const f = path.join(OUT, `statement-${n}.pdf`); fs.writeFileSync(f, out.bytes); previews.push(f); }
}
{
  const locked = pdf.buildCommissionStatementSheet(statementFixture(5, true));
  check("Commission Statement locked month: rows read Locked, total $0.00", locked.rows.every((r) => r.payout === "Locked") && locked.total.payout === "$0.00" && locked.kpis[4].value === "Locked");
  check("Commission Statement file name", locked.fileName === "Commission-Statement_Jordan-Price_2026-12.pdf");
}

if (previews.length) {
  for (const file of previews) {
    try {
      execFileSync("qlmanage", ["-t", "-s", "1800", "-o", OUT, file], { stdio: "ignore" });
      const thumb = `${file}.png`;
      if (fs.existsSync(thumb)) fs.renameSync(thumb, file.replace(/\.pdf$/, ".png"));
    } catch { /* quicklook is macOS-only; the PDFs are still written */ }
  }
  console.log(`  previews: ${OUT}`);
}

// --- bundle: jspdf must stay out of /dashboard's initial JS --------------------------------------
if (args.has("--bundle")) {
  const next = path.join(APP, ".next");
  const manifestPath = path.join(next, "server/app/dashboard/page_client-reference-manifest.js");
  if (!fs.existsSync(manifestPath)) {
    check("bundle: run `npm run build` first", false, manifestPath);
  } else {
    const manifest = fs.readFileSync(manifestPath, "utf8");
    const initial = new Set([...manifest.matchAll(/"(static\/chunks\/[^"]+\.js)"/g)].map((m) => m[1]));
    const chunkDir = path.join(next, "static/chunks");
    const jspdfChunks = fs.readdirSync(chunkDir).filter((f) => f.endsWith(".js") && /jsPDF|AcroFormCheckBox/.test(fs.readFileSync(path.join(chunkDir, f), "utf8")));
    const exporterChunks = fs.readdirSync(chunkDir).filter((f) => f.endsWith(".js") && fs.readFileSync(path.join(chunkDir, f), "utf8").includes("Weekly Rank & Activity Summary"));
    check("bundle: jspdf compiled into its own chunk(s)", jspdfChunks.length > 0);
    check("bundle: no jspdf chunk in /dashboard initial JS", jspdfChunks.every((f) => !initial.has(`static/chunks/${f}`)), jspdfChunks.filter((f) => initial.has(`static/chunks/${f}`)).join(", "));
    check("bundle: exporter module is lazy too", exporterChunks.length > 0 && exporterChunks.every((f) => !initial.has(`static/chunks/${f}`)), exporterChunks.join(", "));
    console.log(`  bundle: ${initial.size} initial /dashboard chunks; jspdf in ${jspdfChunks.length} lazy chunk(s); exporter in ${exporterChunks.join(", ")}`);
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
