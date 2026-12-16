// Beta 2.0 global sweep (verify:phase10): Jan 1 2027 rollover / Feb 29 2028 leap-day math in Pacific time,
// narrowed-projection field coverage, Reports Location-filter parity, migration 20261216010000 (RLS evaluated
// once per statement, one UPDATE policy per table, indexes) replayed in PGlite against the live catalog, and
// the server-side guards on actions and route handlers.
process.env.TZ = "America/Los_Angeles";
import { register } from "node:module";
import { PGlite } from "@electric-sql/pglite";
import fs from "fs";
import path from "path";
import ts from "typescript";
import { fileURLToPath } from "url";

register(
  "data:text/javascript," +
    encodeURIComponent(`
      export async function resolve(s, c, next) {
        if (s === "server-only") return { url: "data:text/javascript,export {}", shortCircuit: true };
        if (s.endsWith("/supabaseAdmin") || s.endsWith("/supabaseAdmin.ts")) {
          return { url: "data:text/javascript," + encodeURIComponent("export const supabaseAdmin = { from: () => globalThis.__adminStub };"), shortCircuit: true };
        }
        try { return await next(s, c); } catch (e) { if (s.startsWith(".") && !s.endsWith(".ts")) return next(s + ".ts", c); throw e; }
      }`)
);
const APP = path.resolve(fileURLToPath(import.meta.url), "../../..");
const src = (f: string) => fs.readFileSync(`${APP}/${f}`, "utf8");
const aec2 = await import(`${APP}/utils/aec2Math.ts`);
const pacing = await import(`${APP}/utils/pacing.ts`);
const dr = await import(`${APP}/utils/dateRanges.ts`);
const feed = await import(`${APP}/utils/agencyFeed.ts`);
const ct = await import(`${APP}/utils/customTargets.ts`);
const dl = await import(`${APP}/utils/dashboardLoad.ts`);
const rs = await import(`${APP}/utils/reportScope.ts`);
const cmx = await import(`${APP}/utils/contactMethod.ts`);
const safety = await import(`${APP}/app/actions/actionSafety.ts`);

let pass = 0, fail = 0;
const ok = (cond: boolean, label: string, extra = "") => {
  if (cond) pass++; else fail++;
  console.log(`${cond ? "  PASS" : "  FAIL"}  ${label}${extra ? `  (${extra})` : ""}`);
};
const eq = (a: unknown, b: unknown, label: string) => {
  const A = JSON.stringify(a), B = JSON.stringify(b);
  ok(A === B, label, A === B ? "" : `got ${A}, want ${B}`);
};
const finite = (v: unknown): boolean =>
  typeof v === "number" ? Number.isFinite(v) && v >= 0 : v && typeof v === "object" ? Object.values(v as object).every(finite) : true;
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const cols = (list: string) => list.split(",").map((c) => c.trim()).filter(Boolean);

ok(new Date("2027-01-01T04:30:00Z").getTimezoneOffset() === 480, "running in Pacific time (PST, UTC-8)");

// ===================================================================================================
console.log("\nRollover: Jan 1 2027 and Feb 29 2028");
const JAN1 = new Date(2027, 0, 1, 0, 5), LEAP = new Date(2028, 1, 29, 9), DEC31 = new Date(2028, 11, 31, 23, 59);
eq(aec2.elapsedDaysInYear(2027, JAN1), { daysPassed: 1, daysInYear: 365 }, "Jan 1 2027, 12:05 AM: day 1 of 365");
eq(aec2.elapsedDaysInYear(2028, LEAP), { daysPassed: 60, daysInYear: 366 }, "Feb 29 2028: day 60 of 366");
eq(aec2.elapsedDaysInYear(2028, DEC31), { daysPassed: 366, daysInYear: 366 }, "Dec 31 2028, 11:59 PM: day 366 of 366");
eq(aec2.elapsedDaysInYear(2026, JAN1), { daysPassed: 365, daysInYear: 365 }, "viewing 2026 on Jan 1 2027: the full past year");
eq(aec2.elapsedDaysInYear(2028, JAN1), { daysPassed: 1, daysInYear: 366 }, "a future year: day 1, never 0 or negative");
eq([2026, 2027, 2028, 2100, 2000].map(aec2.daysInCalendarYear), [365, 365, 366, 365, 366], "leap years incl. the century rules");

const zeroInputs = { grossApps: { auto: 0, fire: 0, commercial: 0, life: 0 }, priorPif: { auto: 0, fire: 0, life: 0 }, ytdLapsePct: { auto: 0, fire: 0, life: 0 },
  issuedLifePolicies: 0, lifeCredits: { carryoverIntoYear: 0, adjustment: 0, collectedInYear: 0 }, ipsNewMoney: { ytd: 0, fullYearProjected: 0 } };
const jan1Metrics = aec2.buildAec2Metrics({ ...aec2.elapsedDaysInYear(2027, JAN1), ...zeroInputs });
ok(finite(jan1Metrics), "AEC v2 metrics on Jan 1 with zero production: every value finite and >= 0 (no NaN / Infinity)");
const day1 = aec2.buildAec2Metrics({ ...aec2.elapsedDaysInYear(2027, JAN1), ...zeroInputs, grossApps: { auto: 1, fire: 0, commercial: 0, life: 0 }, priorPif: { auto: 1000, fire: 0, life: 0 }, ytdLapsePct: { auto: 10, fire: 0, life: 0 } });
eq([day1.ytd.auto_production, day1.pace.auto_production], [1, 365], "1 auto app on day 1 paces to 365 (not 0, not Infinity)");
eq(day1.pace.auto_net_gain, Math.round((1 - 1000 * 0.1 * (1 / 365)) * 365), "net-gain pace extrapolates the unrounded net (1 - 0.27), not the rounded 1");
const leapMetrics = aec2.buildAec2Metrics({ ...aec2.elapsedDaysInYear(2028, LEAP), ...zeroInputs, grossApps: { auto: 60, fire: 0, commercial: 0, life: 0 } });
eq(leapMetrics.pace.auto_production, 366, "60 apps by Feb 29 2028 pace to 366 over the leap year");

const wd = (d: Date) => pacing.getWorkingDaysRemainingInYear(5, d);
eq(wd(new Date(2027, 0, 1, 0, 0)).calendarDaysRemaining, 365, "Jan 1 2027 midnight: 365 calendar days remaining");
eq(wd(new Date(2027, 11, 31, 12)).calendarDaysRemaining, 1, "Dec 31 noon: Dec 31 itself still counts (1, not 0)");
eq(wd(new Date(2028, 1, 29, 0, 0)).calendarDaysRemaining, 307, "Feb 29 2028: 307 days left incl. today");
ok([new Date(2027, 0, 1), new Date(2027, 11, 31, 23, 59, 59), LEAP].every((d) => finite(wd(d))), "working-days pacing finite and >= 0 at both year edges");

const weeks2027 = dr.weekStartsThisYear(new Date(2027, 0, 1, 9));
eq(weeks2027.map(ymd), ["2026-12-28"], "Weekly Rank on Fri Jan 1 2027 offers the week of Mon Dec 28 (not an empty list)");
const weeksLeap = dr.weekStartsThisYear(LEAP);
eq([weeksLeap.length, ymd(weeksLeap[0]), ymd(weeksLeap[weeksLeap.length - 1])], [10, "2028-02-28", "2027-12-27"], "Feb 29 2028: 10 weeks, newest Mon Feb 28, oldest Mon Dec 27 2027");

const wJan = feed.agencyFeedWindow("2027-01");
eq([ymd(wJan.activitiesFrom), ymd(wJan.policiesFrom), ymd(wJan.to)], ["2026-12-01", "2026-12-01", "2027-01-31"], "agency feed in January 2027 reaches back to Dec 1 (previous-month / week / r30)");
const wFeb = feed.agencyFeedWindow("2028-02");
eq([ymd(wFeb.policiesFrom), ymd(wFeb.to), wFeb.to.getHours()], ["2028-01-01", "2028-02-29", 23], "agency feed for Feb 2028 runs through Feb 29, 11:59 PM");

eq(ymd(ct.customTargetProgressFrom([], JAN1)), "2027-01-01", "custom target progress with no targets: from Jan 1");
eq(ymd(ct.customTargetProgressFrom([{ period: "weekly", start_date: null, end_date: null }], JAN1)), "2026-12-28", "weekly target on Jan 1 2027: from Mon Dec 28 2026");
eq(ymd(ct.customTargetProgressFrom([{ period: "custom", start_date: "2019-01-01T08:00:00Z", end_date: null }], JAN1)), "2026-01-01", "a custom range from 2019 is floored at Jan 1 of last year");

eq(ymd(dr.parseImportedDate("2027-01-01")!), "2027-01-01", "CSV import '2027-01-01' stays Jan 1 in PST (was Dec 31 4 PM)");
eq(ymd(dr.parseImportedDate("12/31/2026")!), "2026-12-31", "CSV import '12/31/2026' stays in 2026");
eq(ymd(dr.parseImportedDate("2/29/2028")!), "2028-02-29", "CSV import '2/29/2028' is a valid leap day");
eq([dr.parseImportedDate("2/29/2027"), dr.parseImportedDate("13/01/2027"), dr.parseImportedDate("not a date"), dr.parseImportedDate("")], [null, null, null, null], "impossible / unparseable dates -> null (row skipped, never Invalid Date)");

// ===================================================================================================
console.log("\nPST late-night Dec 31 row");
const lateDec31 = new Date("2027-01-01T04:30:00Z");
eq([lateDec31.getFullYear(), lateDec31.getMonth(), lateDec31.getDate(), lateDec31.getHours()], [2026, 11, 31, 20], "8:30 PM PST Dec 31 2026 is stored as 2027-01-01T04:30Z");
eq(dl.localMonthKey(lateDec31), "2026-12", "MTD bucket: December 2026");
const page = src("app/dashboard/page.tsx");
ok(/const startOfYear = new Date\(targetDate\.getFullYear\(\), 0, 1\);/.test(page) && /const startOfNextYear = new Date\(targetDate\.getFullYear\(\) \+ 1, 0, 1\);/.test(page)
  && /const inYear = \(d: Date\) => d >= startOfYear && d < startOfNextYear;/.test(page), "Scoreboard YTD buckets by local [Jan 1, next Jan 1)");
const startOf2027 = new Date(2027, 0, 1), startOf2028 = new Date(2028, 0, 1);
ok(!(lateDec31 >= startOf2027 && lateDec31 < startOf2028), "the Dec 31 PST row is not in 2027 YTD", startOf2027.toISOString());
ok(lateDec31 >= new Date(2026, 0, 1) && lateDec31 < startOf2027, "and is in 2026 YTD");
ok(!/new Date\([^)]*['"`]-01-01['"`]\)|new Date\(`\$\{[^}]+\}-01-01`\)/.test(page), "no UTC-parsed 'YYYY-01-01' year boundary in the dashboard");

// ===================================================================================================
console.log("\nMissing 2027 goals");
const transpile = (code: string) => ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const ytdSrc = src("components/YtdTab.tsx");
const ytdHelpers = ytdSrc.split("\n").filter((l) => /^const (goalPct|barWidth) =/.test(l)).join("\n");
const ytd = new Function(`${transpile(ytdHelpers)}; return { goalPct, barWidth };`)();
eq([ytd.goalPct(5000, 0), ytd.goalPct(5000, null), ytd.goalPct(NaN, 1000), ytd.goalPct(500, 1000)], [null, null, null, 50], "YtdTab goalPct: null without a goal (never NaN / Infinity)");
eq([ytd.barWidth(5000, 0), ytd.barWidth(2000, 1000), ytd.barWidth(-5, 1000)], ["0%", "100%", "0%"], "YtdTab bars: empty without a goal, clamped 0-100%");
ok(/premiumGoalPct === null \? "\(no goal set\)"/.test(ytdSrc) && /NO GOAL SET/.test(ytdSrc) && /No premium goal set for this year yet/.test(ytdSrc),
  "YtdTab renders 'no goal set' copy instead of $0 / $0 (NaN%)");
const mpSrc = src("components/MyPerformanceTab.tsx");
const calcSrc = mpSrc.slice(mpSrc.indexOf("const calcProgress"), mpSrc.indexOf("};", mpSrc.indexOf("const calcProgress")) + 2);
const goalTextSrc = mpSrc.split("\n").find((l) => l.includes("const goalText ="))!;
const mp = new Function(`${transpile(calcSrc + "\n" + goalTextSrc)}; return { calcProgress, goalText };`)();
eq([mp.calcProgress(10, 0), mp.calcProgress(5, 10), mp.calcProgress(50, 10)], [0, 50, 100], "MyPerformance progress: 0 without a goal (was 100), clamped at 100");
eq([mp.goalText(0), mp.goalText(1200)], ["no goal set", (1200).toLocaleString()], "MyPerformance: '$X / no goal set'");

// ===================================================================================================
console.log("\nNarrowed projections: field coverage");
const LIVE_POLICY = cols("id, agency_id, user_id, customer_name, product_line, premium_amount, payment_cycle, is_cross_sell, status, logged_at, office_id, written_at, issued_at, bound_at, client_identifier_hash, is_renewal, client_identifier_trigrams, client_identifier_ciphertext, client_identifier_iv, notes, quote_origin, bound_origin, effective_date, billing_frequency, vul_target_premium, vul_non_commissionable_transfer, logged_by, contact_method");
const LIVE_ACTIVITY = cols("id, agency_id, user_id, activity_type, logged_at, office_id, client_identifier_hash, client_identifier_trigrams, client_identifier_ciphertext, client_identifier_iv, pivoted_to_line, communication_method, quote_origin, bound_origin, logged_by");
const PIPE = cols(dl.PIPELINE_POLICY_COLUMNS), LED_POL = cols(dl.LEDGER_POLICY_COLUMNS), LED_ACT = cols(dl.LEDGER_ACTIVITY_COLUMNS);
const FEED_FULL = cols(feed.AGENCY_FEED_FULL_POLICY_COLUMNS), FEED_ACT = cols(feed.AGENCY_FEED_ACTIVITY_COLUMNS);
for (const [name, list, universe] of [["pipeline", PIPE, LIVE_POLICY], ["ledger policies", LED_POL, LIVE_POLICY], ["ledger activities", LED_ACT, LIVE_ACTIVITY],
  ["full feed policies", FEED_FULL, LIVE_POLICY], ["feed activities", FEED_ACT, LIVE_ACTIVITY]] as const) {
  const unknown = list.filter((c) => !universe.includes(c));
  ok(unknown.length === 0 && new Set(list).size === list.length, `${name}: every column exists in production, no duplicates`, unknown.join(", "));
}
eq(LIVE_POLICY.filter((c) => !LED_POL.includes(c)), ["client_identifier_trigrams"], "ledger policies = every column except the trigram search index");
eq(LIVE_ACTIVITY.filter((c) => !LED_ACT.includes(c)), ["client_identifier_trigrams"], "ledger activities = every column except the trigram search index");
eq(LIVE_POLICY.filter((c) => !PIPE.includes(c)), ["agency_id", "customer_name", "is_cross_sell", "logged_by"], "pipeline drops only agency_id / customer_name / is_cross_sell / logged_by");

// Every policy column a pipeline consumer reads off a row (any receiver but the viewer's own profile).
const reads = (files: string[], universe: string[]) => {
  const out = new Map<string, string[]>();
  for (const f of files) {
    for (const m of src(f).matchAll(/([\w\])]+)\??\.(\w+)\b|\[['"](\w+)['"]\]/g)) {
      const col = m[2] ?? m[3], recv = m[1] ?? "";
      if (!universe.includes(col) || /^(profile|currentProfile|p_?profile)$/.test(recv)) continue;
      out.set(col, [...(out.get(col) || []), `${f}:${recv}`]);
    }
  }
  return out;
};
const PIPE_CONSUMERS = ["components/DashboardTab.tsx", "components/CoachingTab.tsx", "components/dashboard/LogActivityModal.tsx", "components/LifeTab.tsx",
  "utils/coachingMetrics.ts", "utils/coachingMath.ts", "utils/bindCelebration.ts",
  ...fs.readdirSync(`${APP}/components/coaching`).map((f) => `components/coaching/${f}`)];
const pipeReads = reads(PIPE_CONSUMERS, LIVE_POLICY);
const missingPipe = [...pipeReads.keys()].filter((c) => !PIPE.includes(c));
ok(pipeReads.size >= 10 && missingPipe.length === 0, `pipeline consumers read ${pipeReads.size} policy columns, all in PIPELINE_POLICY_COLUMNS`, missingPipe.map((c) => `${c} @ ${pipeReads.get(c)!.slice(0, 2).join(", ")}`).join("; "));
ok(pipeReads.has("client_identifier_trigrams") && /client_identifier_trigrams/.test(src("components/DashboardTab.tsx")), "Active Pipeline 'contains' search still gets the trigrams it reads");
const lifeReads = reads(["components/LifeTab.tsx"], LIVE_POLICY);
const lifeMissing = [...lifeReads.keys()].filter((c) => !FEED_FULL.includes(c) || !PIPE.includes(c));
ok(lifeMissing.length === 0, "Life pending pipeline fields are in both the full feed (managers) and the pipeline (granted producers)", lifeMissing.join(", "));
const ledgerReads = reads(["components/LedgerTab.tsx", "utils/peerLogging.ts"], [...LIVE_POLICY, ...LIVE_ACTIVITY]);
ok(!ledgerReads.has("client_identifier_trigrams") && [...ledgerReads.keys()].every((c) => LED_POL.includes(c) || LED_ACT.includes(c)), "Data Ledger reads nothing outside the ledger lists (no trigrams)");
ok(/pipelineQuery\(PIPELINE_POLICY_COLUMNS, open\)/.test(page) && /\.select\(LEDGER_ACTIVITY_COLUMNS\)/.test(page) && /ledgerPolicyQuery\(LEDGER_POLICY_COLUMNS\)/.test(page),
  "fetchPipeline / Data Ledger select the typed lists");
const starReads = ["app/dashboard/page.tsx", "components/LedgerTab.tsx", "components/ReportsTab.tsx", "utils/agencyFeed.ts", "utils/dashboardLoad.ts"]
  .flatMap((f) => [...src(f).matchAll(/from\(\s*['"](policies|activities)['"]\s*\)\s*\.select\(\s*['"`]\*/g)].map(() => f));
eq(starReads, [], "no select('*') on the dashboard's bulk policies / activities reads (feed, pipeline, ledger, reports)");
ok(/isMissingContactMethodColumn/.test(page) && /filter\(\(c\) => c !== 'contact_method'\)/.test(page), "pipeline + ledger retry without contact_method before migration 20261216000000");

// ===================================================================================================
console.log("\nReports: Location filter parity");
const recorder = () => {
  const calls: [string, string][] = [];
  const q: any = { eq: (c: string, v: string) => (calls.push([c, v]), q), select: () => q, gte: () => q, lte: () => q, in: () => q, limit: () => Promise.resolve({ data: [], error: null }) };
  return { q, calls };
};
for (const [label, userId, officeFilter] of [["Entire Agency", "all", "all"], ["one location", "all", "off-2"], ["one producer", "u-1", "all"], ["producer + location", "u-1", "off-2"]] as const) {
  const r = recorder();
  rs.scopeReportQuery(r.q, { userId, officeId: rs.reportOfficeId(officeFilter) });
  const cmCalls: [string, string][][] = [];
  await cmx.loadContactMethodRows({ from: () => { const x = recorder(); cmCalls.push(x.calls); return x.q; } }, { agencyId: "A", startIso: "s", endIso: "e", userId, officeId: officeFilter });
  const cmFilters = cmCalls.map((c) => c.filter(([col]) => col !== "agency_id"));
  ok(cmFilters.every((c) => JSON.stringify(c) === JSON.stringify(r.calls)), `${label}: production report and Contact Method card apply the same filters`, JSON.stringify([r.calls, cmFilters]));
}
eq([rs.reportOfficeId("all"), rs.reportOfficeId(""), rs.reportOfficeId(null), rs.reportOfficeId("off-2")], [null, null, null, "off-2"], "'all' / empty Location -> no office filter");
eq(rs.reportMembers([{ id: 1, office_id: "o1" }, { id: 2, office_id: "o2" }, { id: 3, office_id: null }], "o2").map((m: any) => m.id), [2], "Team Member picker lists only the selected location's members");
eq([rs.reportScopeName("all", "", "o2", "South"), rs.reportScopeName("all", "", null), rs.reportScopeName("u1", "Pat P", "o2", "South")], ["South", "Entire Agency", "Pat P"], "report scope label");
const reportsSrc = src("components/ReportsTab.tsx");
ok(/activityQuery = scopeReportQuery\(activityQuery, scope\)/.test(reportsSrc) && /policyQuery = scopeReportQuery\(policyQuery, scope\)/.test(reportsSrc)
  && /\}, \[startDate, endDate, selectedUserId, officeId, profile\?\.agency_id\]\);/.test(reportsSrc), "ReportsTab scopes both queries and refetches when the Location changes");
ok(/officeFilter=\{globalOfficeFilter\}|officeFilter=\{[^}]*globalOfficeFilter/.test(page), "the dashboard passes its Global Location View into Reports");

// ===================================================================================================
console.log("\nTimers, channels and listeners");
const rt = page.slice(page.indexOf("const policyChannel = supabase.channel("), page.indexOf("}, [profile?.agency_id]);", page.indexOf("const policyChannel = supabase.channel(")));
ok(/filter: `agency_id=eq\.\$\{agencyId\}`/.test(rt) && /supabase\.removeChannel\(policyChannel\)/.test(rt), "Realtime channel is agency-filtered and removed on unmount / agency change");
ok(/if \(refreshTimer\) clearTimeout\(refreshTimer\)/.test(rt) && /if \(celebrationTimer\) clearTimeout\(celebrationTimer\)/.test(rt)
  && /removeEventListener\('visibilitychange', waitForVisible\)/.test(rt), "cleanup clears the refresh + celebration timers and a pending visibilitychange listener");
ok(/if \(celebrationTimer\) clearTimeout\(celebrationTimer\);\s*celebrationTimer = setTimeout/.test(rt), "back-to-back binds: the newer celebration isn't hidden by the older timer");
ok(!/setInterval\(/.test(page), "no polling intervals on the dashboard (owner-visibility re-read is throttled on tab open)");
const logger = src("app/logger/page.tsx");
ok(/window\.clearTimeout\(flashTimerRef\.current\);\s*flashTimerRef\.current = window\.setTimeout/.test(logger) && /useEffect\(\(\) => \(\) => window\.clearTimeout\(flashTimerRef\.current\), \[\]\)/.test(logger),
  "Pop-Out Logger flash timer is replaced per tap and cleared on unmount");
ok(/window\.addEventListener\('message', handleLoggerMessage\);\s*return \(\) => window\.removeEventListener\('message', handleLoggerMessage\);/.test(page)
  && /event\.origin !== window\.location\.origin/.test(page), "Pop-Out Logger bridge: same-origin only, listener removed on re-render");
for (const f of ["app/dashboard/layout.tsx", "app/page.tsx", "app/dashboard/cockpit/page.tsx", "app/dashboard/reveal/page.tsx", "app/dashboard/help/page.tsx", "app/onboarding/page.tsx", "app/reset-password/page.tsx"]) {
  const s = src(f);
  ok(!/onAuthStateChange/.test(s) || /subscription\.unsubscribe\(\)/.test(s), `${f}: auth listener unsubscribed`);
}

// ===================================================================================================
console.log("\nServer actions and route handlers");
eq([safety.safeEqual("Bearer abc", "Bearer abc"), safety.safeEqual("Bearer abc", "Bearer abd"), safety.safeEqual("Bearer ab", "Bearer abc"), safety.safeEqual(null, "x"), safety.safeEqual(undefined, undefined)],
  [true, false, false, false, false], "safeEqual: constant-time, false on mismatch / length / missing");
const origins = ["https://app.centravity.com"];
eq([safety.sameOriginUrl("https://app.centravity.com/dashboard?x=1", origins, "F"), safety.sameOriginUrl("https://evil.example/phish", origins, "F"),
  safety.sameOriginUrl("javascript:alert(1)", origins, "F"), safety.sameOriginUrl("//evil.example", origins, "F"), safety.sameOriginUrl(undefined, origins, "F")],
  ["https://app.centravity.com/dashboard?x=1", "F", "F", "F", "F"], "checkout redirect URLs: same-origin only, anything else -> default");
eq(safety.escapeHtml(`<img src=x onerror="a">&'`), "&lt;img src=x onerror=&quot;a&quot;&gt;&amp;&#39;", "invite email: HTML-escaped interpolation");
const msgs = Array.from({ length: 30 }, (_, i) => ({ role: "user", parts: [{ text: "x".repeat(4000) + i }] }));
const kept = safety.withinBudget(msgs, 40_000);
ok(kept.length === 9 && kept[kept.length - 1] === msgs[29], "grading transcript keeps the most recent messages within 40k chars", String(kept.length));
const g = globalThis as any;
const stubProfile = (data: any) => { g.__adminStub = { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data, error: null }) }) }) }; };
stubProfile({ agency_id: "A", role: "producer", is_archived: false }); eq(await safety.activeMember("u"), { agencyId: "A", role: "producer" }, "activeMember: active producer allowed");
stubProfile({ agency_id: "A", role: "producer", is_archived: true }); eq(await safety.activeMember("u"), null, "activeMember: archived seat refused");
stubProfile({ agency_id: null, role: "owner", is_archived: false }); eq(await safety.activeMember("u"), null, "activeMember: no agency refused");
stubProfile(null); eq(await safety.activeMember("u"), null, "activeMember: no profile refused");

const cron = src("app/api/cron/simulate-demo/route.ts");
ok(/safeEqual\(request\.headers\.get\("authorization"\), `Bearer \$\{secret\}`\)/.test(cron) && !/missingEnvVars/.test(cron)
  && cron.indexOf("safeEqual(") < cron.indexOf("DEMO_AGENCY_ID"), "cron: constant-time secret check first, fails closed, no env-var names in responses");
ok(/constructEventAsync/.test(src("app/api/stripe/webhook/route.ts")) && !/err\.message/.test(src("app/api/stripe/webhook/route.ts").replace(/console\.error\([^;]*;/g, "")),
  "Stripe webhook: signature verified by Stripe, generic error to the caller");
for (const f of ["app/api/ai/sparring/route.ts", "app/api/ai/sparring/grade/route.ts", "app/api/ai/deal-autopsy/route.ts", "app/api/chat/route.ts", "app/actions/coaching.ts", "app/actions/objectionSandbox.ts"]) {
  const s = src(f);
  ok(/await activeMember\(/.test(s) && (/status: 403/.test(s) || /isn't an active member/.test(s)), `${f}: requires an active agency member`);
}
const checkoutCore = src("app/actions/stripeAdmin.ts");
const checkoutCoreBody = checkoutCore.slice(checkoutCore.indexOf("export async function handleCheckoutRequest"));
for (const f of ["app/actions/billing.ts", "app/api/stripe/checkout/route.ts", "app/api/stripe/create-checkout/route.ts"]) {
  ok(/sameOriginUrl\(/.test(src(f)) || (/handleCheckoutRequest\(/.test(src(f)) && /sameOriginUrl\(body\?\.successUrl/.test(checkoutCoreBody) && /sameOriginUrl\(body\?\.cancelUrl/.test(checkoutCoreBody)),
    `${f}: success / cancel URLs pinned to the app's origin`);
}
const serverFiles = [...fs.readdirSync(`${APP}/app/actions`).map((f) => `app/actions/${f}`),
  ...["ai/sparring/route.ts", "ai/sparring/grade/route.ts", "ai/deal-autopsy/route.ts", "chat/route.ts", "cron/simulate-demo/route.ts", "stripe/checkout/route.ts", "stripe/create-checkout/route.ts", "stripe/webhook/route.ts"].map((f) => `app/api/${f}`)];
const leaks = serverFiles.flatMap((f) => src(f).split("\n").map((l, i) => [f, i + 1, l] as const))
  .filter(([, , l]) => /(error|message|details)\s*:\s*[\w?.]*\b(err|error|e|\w+Error)\??\.message\b/.test(l) && !/console\./.test(l) && !/createUserError\?\.message/.test(l));
eq(leaks.map(([f, n]) => `${f}:${n}`), [], "no raw provider / database error message returned to the client (createUserError is user-facing by design)");
ok(/process\.env\.PROXY_TRACE !== "1"/.test(src("proxy.ts")), "proxy decision trace (user ids) is opt-in");
ok(/escapeHtml\(/.test(src("app/actions/email.ts")), "invite email escapes names / role / URL");

// ===================================================================================================
console.log("\nMigration 20261216010000 (PGlite, live catalog)");
const read = (f: string) => fs.readFileSync(`${APP}/supabase/migrations/${f}`, "utf8").replace(/create extension if not exists pgcrypto;/gi, "");
const M_NEW = read("20261216010000_global_architecture_and_perf_sweep.sql");
const A = "a0000000-0000-0000-0000-000000000000", B = "b0000000-0000-0000-0000-000000000000";
const OFF_A1 = "a0ff0000-0000-0000-0000-000000000001", OFF_A2 = "a0ff0000-0000-0000-0000-000000000002", OFF_B = "b0ff0000-0000-0000-0000-000000000000";
const U = {
  ownerA: "a1000000-0000-0000-0000-000000000001", managerA: "a1000000-0000-0000-0000-000000000002", producerA: "a1000000-0000-0000-0000-000000000003",
  peerA: "a1000000-0000-0000-0000-000000000004", customA: "a1000000-0000-0000-0000-000000000005", bookA: "a1000000-0000-0000-0000-000000000006",
  archivedA: "a1000000-0000-0000-0000-000000000007", repA: "a1000000-0000-0000-0000-000000000008",
  ownerB: "b1000000-0000-0000-0000-000000000001", producerB: "b1000000-0000-0000-0000-000000000002",
  godmode: "c1000000-0000-0000-0000-000000000001", noProfile: "d1000000-0000-0000-0000-000000000001",
};
const A_USERS = ["ownerA", "managerA", "producerA", "peerA", "customA", "bookA", "archivedA", "repA"] as const;
const qid = (k: string) => `9${String(Object.keys(U).indexOf(k)).padStart(7, "0")}-0000-0000-0000-000000000000`;
const aid = (k: string) => `8${String(Object.keys(U).indexOf(k)).padStart(7, "0")}-0000-0000-0000-000000000000`;
const Q_PEER = "90000099-0000-0000-0000-000000000000";
const IPS_A = "70000000-0000-0000-0000-00000000000a", IPS_B = "70000000-0000-0000-0000-00000000000b", DEP_A = "71000000-0000-0000-0000-00000000000a";
const LEGACY_SUFFIXES = ["lvl1_apps", "lvl1_life_cred", "lvl1_total_cred", "lvl2_apps", "lvl2_life_cred", "lvl2_total_cred", "lvl3_apps", "lvl3_life_cred", "lvl3_total_cred",
  "exotic_apps", "exotic_life_cred", "exotic_total_cred", "exotic_plus_apps", "exotic_plus_life_cred", "exotic_plus_total_cred"];

const db = new PGlite();
await db.exec(`
  create role authenticated; create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create table public.agencies(id uuid primary key, name text, custom_roles jsonb default '[]', custom_product_lines jsonb, current_vc_rate numeric default 0,
    target_vc_active boolean default false, target_legacy_active boolean default false,
    ${LEGACY_SUFFIXES.map((s) => `legacy_${s} numeric default 0`).join(", ")}, vc_lvl1_apps numeric default 0);
  create table public.offices(
    id uuid primary key, agency_id uuid references public.agencies(id), name text,
    annual_target_premium numeric default 0, annual_target_auto_apps numeric default 0,
    base_comm_auto numeric default 0, book_size_auto numeric default 0,
    prior_pif_auto numeric default 0, prior_pif_fire numeric default 0,
    prev_month_lapse_auto numeric default 0, prev_month_lapse_fire numeric default 0,
    ytd_lapse_cancel_auto numeric default 0, ytd_lapse_cancel_fire numeric default 0, ytd_lapse_cancel_rate numeric default 0,
    current_vc_rate numeric default 0,
    vc_min_auto_gain numeric default 0, vc_max_auto_gain numeric default 100, vc_min_fire_gain numeric default 0, vc_max_fire_gain numeric default 100,
    vc_min_fs_comm numeric default 0, vc_max_fs_comm numeric default 10000);
  create table public.profiles(id uuid primary key, agency_id uuid references public.agencies(id), office_id uuid, role text, is_archived boolean default false, first_name text, last_name text, monthly_target_bound integer default 0);
  create table public.policies(id uuid primary key default gen_random_uuid(), agency_id uuid, user_id uuid, office_id uuid, product_line text not null, status text, premium_amount numeric,
    payment_cycle text not null default 'monthly', issued_at timestamptz, written_at timestamptz, bound_at timestamptz, is_renewal boolean default false, notes text, logged_at timestamptz default now());
  create table public.activities(id uuid primary key default gen_random_uuid(), agency_id uuid, user_id uuid, office_id uuid, activity_type text, communication_method text,
    pivoted_to_line text, client_identifier_hash text, client_identifier_ciphertext text, client_identifier_iv text, notes text, logged_at timestamptz default now());
  -- Live indexes and helper (catalog Dec 8 2026).
  create index idx_activities_agency_date on public.activities (agency_id, logged_at);
  create index idx_policies_agency_status on public.policies (agency_id, status);
  create function public.get_my_agency_id() returns uuid language sql security definer as $$ select agency_id from public.profiles where id = auth.uid(); $$;
`);
for (const f of ["20261102000000_add_annual_business_plans.sql", "20261201000000_add_ips_and_life_billing.sql", "20261201010000_add_aec_v2_and_life_pif.sql"]) await db.exec("begin;\n" + read(f) + "\ncommit;");
const { applyPhase3 } = await import("./phase3-prelude.mts");
await applyPhase3(db);
for (const f of ["20261202000000_scope_ips_account_delete.sql", "20261203000000_remove_vul_from_ips.sql", "20261203010000_ips_revenue_commissions_roam.sql"]) await db.exec("begin;\n" + read(f) + "\ncommit;");

// Live dashboard-created policies on activities / policies (copied from the catalog, see verify-rls.mts) and 20260827000000.
await db.exec(`
  alter table public.activities enable row level security;
  alter table public.policies enable row level security;
  create policy "Agency Isolation - Insert Policies" on public.policies for insert with check (agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid()));
  create policy "Users can insert agency policies" on public.policies for insert with check ((agency_id = get_my_agency_id()) and (user_id = auth.uid()));
  create policy "Agency Isolation - Select Policies" on public.policies for select using (agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid()));
  create policy "Users can view agency policies" on public.policies for select using (agency_id = get_my_agency_id());
  create policy "Agency Isolation - Update Policies" on public.policies for update using (agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid()));
  create policy "Users can update agency policies" on public.policies for update using (agency_id = get_my_agency_id());
  create policy "Agency Isolation - Insert Activities" on public.activities for insert with check (agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid()));
  create policy "Agency Isolation - Select Activities" on public.activities for select using (agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid()));
  create policy "Agency Isolation - Update Activities" on public.activities for update using (agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid()));
`);
await db.exec(read("20260827000000_owner_manager_team_select_policy.sql"));
for (const f of ["20261204000000_peer_logging_pivots_and_print.sql", "20261208000000_optimize_activity_policy_loads.sql"]) await db.exec("begin;\n" + read(f) + "\ncommit;");

// Coaching module tables with their original policy text.
await db.exec(`
  create table public.coaching_sessions(id uuid primary key default gen_random_uuid(), agency_id uuid, producer_id uuid, manager_id uuid, created_at timestamptz default now());
  create table public.deal_autopsies(id uuid primary key default gen_random_uuid(), agency_id uuid, policy_id uuid references public.policies(id) on delete cascade, producer_id uuid, status text default 'open');
  create table public.sparring_sessions(id uuid primary key default gen_random_uuid(), agency_id uuid, user_id uuid);
  create table public.coaching_insights_history(id uuid primary key default gen_random_uuid(), agency_id uuid, producer_id uuid, resolved_by uuid);
  alter table public.coaching_sessions enable row level security; alter table public.deal_autopsies enable row level security;
  alter table public.sparring_sessions enable row level security; alter table public.coaching_insights_history enable row level security;
`);
const COACH_TABLES = "coaching_sessions|deal_autopsies|sparring_sessions|coaching_insights_history";
const coachPolicies = ["20260827010000_add_coaching_module.sql", "20260831000000_add_sparring_sessions.sql", "20260926000000_add_coaching_insights_history.sql"]
  .flatMap((f) => [...read(f).matchAll(new RegExp(`create policy "(?:${COACH_TABLES})_\\w+"[\\s\\S]*?\\);\\n`, "g"))].map((m) => m[0]));
eq(coachPolicies.length, 12, "replayed the 12 original coaching / autopsy / sparring / insights policies");
for (const p of coachPolicies) await db.exec(p);

await db.exec(`
  insert into public.agencies(id, name) values ('${A}','Agency A'),('${B}','Agency B');
  update public.agencies set custom_roles = '[{"id":"closer","name":"Closer","isSystem":false,"permissions":{"view_agency_dash":false,"manage_coaching":false}}]',
    allow_peer_activity_logging = true, ips_enabled = true, ips_license_series_6_63 = true, ips_license_variable_products = true;
  insert into public.offices(id, agency_id, name) values ('${OFF_A1}','${A}','A North'),('${OFF_A2}','${A}','A South'),('${OFF_B}','${B}','B Main');
  insert into public.profiles(id, agency_id, office_id, role, is_archived, first_name, last_name) values
    ('${U.ownerA}','${A}','${OFF_A1}','owner',false,'Olivia','Owner'), ('${U.managerA}','${A}','${OFF_A1}','manager',false,'Max','Manager'),
    ('${U.producerA}','${A}','${OFF_A1}','producer',false,'Pat','Producer'), ('${U.peerA}','${A}','${OFF_A2}','producer',false,'Graysen','Peer'),
    ('${U.customA}','${A}','${OFF_A2}','closer',false,'Cal','Closer'), ('${U.bookA}','${A}','${OFF_A1}','bookkeeper',false,'Bea','Books'),
    ('${U.archivedA}','${A}','${OFF_A1}','producer',true,'Arch','Ived'), ('${U.repA}','${A}','${OFF_A1}','producer',false,'Riley','Rep'),
    ('${U.ownerB}','${B}','${OFF_B}','owner',false,'Otto','OwnerB'), ('${U.producerB}','${B}','${OFF_B}','producer',false,'Bo','ProducerB');
  update public.profiles set is_registered_rep = true where id = '${U.repA}';
  insert into auth.users(id, email) values ('${U.godmode}','platform-admin@centravity.invalid'),('${U.producerA}','pat@agency-a.invalid');
  insert into public.policies(id, agency_id, user_id, office_id, product_line, status, premium_amount, written_at)
    select k.id, p.agency_id, p.id, p.office_id, 'Auto', 'quoted', 1000, now()
      from public.profiles p join (values ${Object.keys(U).map((k) => `('${qid(k)}'::uuid, '${(U as Record<string, string>)[k]}'::uuid)`).join(",")}) k(id, uid) on k.uid = p.id;
  insert into public.activities(id, agency_id, user_id, office_id, activity_type)
    select ('8' || substr(id::text, 2))::uuid, agency_id, user_id, office_id, 'touchpoint' from public.policies;
  insert into public.policies(id, agency_id, user_id, office_id, product_line, status, premium_amount, written_at, logged_by)
    values ('${Q_PEER}','${A}','${U.producerA}','${OFF_A1}','Auto','quoted',900, now(), '${U.peerA}');
  insert into public.policies(agency_id, user_id, office_id, product_line, status, premium_amount, logged_at)
    select case when g % 3 = 0 then '${B}'::uuid else '${A}'::uuid end, case when g % 3 = 0 then '${U.producerB}'::uuid when g % 2 = 0 then '${U.producerA}'::uuid else '${U.peerA}'::uuid end,
           case when g % 3 = 0 then '${OFF_B}'::uuid when g % 2 = 0 then '${OFF_A1}'::uuid else '${OFF_A2}'::uuid end,
           'Auto', (array['quoted','bound','issued','not_sold'])[1 + g % 4], 500, timestamptz '2026-01-02' + (g % 360) * interval '1 day'
      from generate_series(1, 3000) g;
  insert into public.ips_accounts(id, agency_id, office_id, producer_id, client_reference, opened_date) values
    ('${IPS_A}','${A}','${OFF_A1}','${U.repA}','A-1','2026-01-05'), ('${IPS_B}','${B}','${OFF_B}','${U.producerB}','B-1','2026-01-05');
  insert into public.ips_deposits(id, agency_id, account_id, amount, funded_date) values ('${DEP_A}','${A}','${IPS_A}',5000,'2026-02-01'), (gen_random_uuid(),'${B}','${IPS_B}',7000,'2026-02-01');
  insert into public.ips_contribution_schedules(agency_id, account_id, monthly_amount, effective_start_month) values ('${A}','${IPS_A}',100,'2026-02-01'), ('${B}','${IPS_B}',200,'2026-02-01');
  insert into public.coaching_sessions(agency_id, producer_id, manager_id) values ('${A}','${U.producerA}','${U.managerA}'), ('${B}','${U.producerB}','${U.ownerB}');
  insert into public.deal_autopsies(agency_id, policy_id, producer_id) values ('${A}','${qid("producerA")}','${U.producerA}'), ('${B}','${qid("producerB")}','${U.producerB}');
  insert into public.sparring_sessions(agency_id, user_id) values ('${A}','${U.producerA}'), ('${A}','${U.peerA}'), ('${B}','${U.producerB}');
  insert into public.coaching_insights_history(agency_id, producer_id, resolved_by) values ('${A}','${U.producerA}','${U.managerA}');
  insert into public.feedback(user_id, type, title) values ('${U.producerA}','bug','x');
  insert into public.waitlist(email) values ('new@agency.invalid');
  insert into public.platform_settings(beta_capacity) values (20);
  alter table public.feedback enable row level security; alter table public.waitlist enable row level security; alter table public.platform_settings enable row level security;
  grant usage on schema public, auth to authenticated;
  grant select, insert, update, delete on all tables in schema public to authenticated;
  grant execute on function auth.uid() to authenticated;
`);
await db.exec(`vacuum analyze public.policies`);
await db.exec(`vacuum analyze public.activities`);

// One statement as `uid`, rolled back: affected / visible row count, or the SQLSTATE.
async function probe(uid: string, sql: string, params: unknown[] = []): Promise<string> {
  await db.exec("begin");
  try {
    await db.exec(`set local role authenticated; select set_config('request.jwt.claim.sub', '${uid}', true);`);
    const r = await db.query<any>(sql, params);
    return /^\s*select count/i.test(sql) ? String(r.rows[0].n) : String(r.affectedRows ?? 0);
  } catch (e: any) {
    return `E:${e.code}`;
  } finally {
    await db.exec("rollback");
  }
}
const READ_TABLES = ["policies", "activities", "profiles", "agencies", "ips_accounts", "ips_deposits", "ips_contribution_schedules",
  "coaching_sessions", "deal_autopsies", "sparring_sessions", "coaching_insights_history", "feedback", "waitlist", "platform_settings"];
const agencyOf = (k: string) => (k.endsWith("B") ? B : A);
async function matrix() {
  const out: Record<string, Record<string, string>> = {};
  for (const [k, uid] of Object.entries(U)) {
    const own = (A_USERS as readonly string[]).includes(k) || k.endsWith("B") ? qid(k) : qid("producerA");
    const teammate = k === "producerA" ? qid("peerA") : k === "producerB" ? qid("ownerB") : qid("producerA");
    const cross = k.endsWith("B") ? qid("producerA") : qid("producerB");
    const mine = agencyOf(k), other = mine === A ? B : A;
    const r: Record<string, string> = {};
    for (const t of READ_TABLES) r[`read.${t}`] = await probe(uid, `select count(*)::int n from public.${t}`);
    r.updOwnQuote = await probe(uid, `update public.policies set status='bound', bound_at=now() where id=$1`, [own]);
    r.updTeammateQuote = await probe(uid, `update public.policies set status='bound', bound_at=now() where id=$1`, [teammate]);
    r.convertPeerLogged = await probe(uid, `update public.policies set status='bound', bound_at=now() where id=$1`, [Q_PEER]);
    r.updCrossAgency = await probe(uid, `update public.policies set status='bound' where id=$1`, [cross]);
    r.moveToOtherAgency = await probe(uid, `update public.policies set agency_id=$2 where id=$1`, [own, other]);
    r.updActivity = await probe(uid, `update public.activities set communication_method='text' where id=$1`, [aid("producerA")]);
    r.insPolicy = await probe(uid, `insert into public.policies(agency_id, user_id, product_line, status, premium_amount) values ($1,$2,'Auto','quoted',100)`, [mine, uid]);
    r.insPolicyCross = await probe(uid, `insert into public.policies(agency_id, user_id, product_line, status, premium_amount) values ($1,$2,'Auto','quoted',100)`, [other, uid]);
    r.insActivity = await probe(uid, `insert into public.activities(agency_id, user_id, activity_type) values ($1,$2,'touchpoint')`, [mine, uid]);
    r.ipsUpdDeposit = await probe(uid, `update public.ips_deposits set amount = amount + 1 where id=$1`, [DEP_A]);
    r.ipsInsDeposit = await probe(uid, `insert into public.ips_deposits(agency_id, account_id, amount, funded_date) values ($1,$2,10,'2026-03-01')`, [A, IPS_A]);
    r.ipsUpdAccount = await probe(uid, `update public.ips_accounts set notes='x' where id=$1`, [IPS_A]);
    r.ipsDelAccount = await probe(uid, `delete from public.ips_accounts where id=$1`, [IPS_A]);
    r.ipsInsSchedule = await probe(uid, `insert into public.ips_contribution_schedules(agency_id, account_id, monthly_amount, effective_start_month) values ($1,$2,50,'2027-01-01')`, [A, IPS_A]);
    r.coachIns = await probe(uid, `insert into public.coaching_sessions(agency_id, producer_id, manager_id) values ($1,$2,$3)`, [A, U.producerA, uid]);
    r.coachUpd = await probe(uid, `update public.coaching_sessions set created_at = now()`);
    r.autopsyIns = await probe(uid, `insert into public.deal_autopsies(agency_id, policy_id, producer_id) values ($1,$2,$3)`, [A, qid("producerA"), uid]);
    r.autopsyUpd = await probe(uid, `update public.deal_autopsies set status='reviewed'`);
    r.autopsyDel = await probe(uid, `delete from public.deal_autopsies`);
    r.sparIns = await probe(uid, `insert into public.sparring_sessions(agency_id, user_id) values ($1,$2)`, [A, uid]);
    r.insightIns = await probe(uid, `insert into public.coaching_insights_history(agency_id, producer_id, resolved_by) values ($1,$2,$3)`, [A, U.producerA, uid]);
    r.feedbackUpd = await probe(uid, `update public.feedback set status='closed'`);
    r.waitlistUpd = await probe(uid, `update public.waitlist set status='approved'`);
    r.settingsUpd = await probe(uid, `update public.platform_settings set beta_capacity = 25`);
    out[k] = r;
  }
  return out;
}
const plan = async (uid: string, sql: string, params: unknown[] = []) => {
  await db.exec("begin");
  try {
    await db.exec(`set local role authenticated; select set_config('request.jwt.claim.sub', '${uid}', true); set local enable_seqscan = off;`);
    return (await db.query<any>(`explain (costs off) ${sql}`, params)).rows.map((r: any) => r["QUERY PLAN"]).join("\n");
  } finally { await db.exec("rollback"); }
};
const UPDATE_SQL = `update public.policies set status='bound' where id=$1`;

const before = await matrix();
eq([before.producerA.updTeammateQuote, before.customA.updTeammateQuote, before.peerA.convertPeerLogged, before.producerB.updCrossAgency], ["1", "1", "1", "0"],
  "live baseline: producers / custom roles convert teammates' quotes; cross-agency updates hit 0 rows");
eq([before.archivedA.updOwnQuote, before.archivedA.updActivity], ["1", "1"], "negative control: live UPDATE policies let an archived member edit agency rows");
ok(/get_my_agency_id\(\)/.test(await plan(U.producerA, UPDATE_SQL, [qid("producerA")])), "negative control: live policies UPDATE calls get_my_agency_id() per row");
ok(/user_has_ips_access\(agency_id\)/.test(await plan(U.repA, `select * from public.ips_deposits`)), "negative control: ips_deposits calls user_has_ips_access() per row");

const snapshot = async () => (await db.query<{ s: string }>(`
  select string_agg(x, E'\\n' order by x) s from (
    select 'pol '||tablename||'.'||policyname||' '||permissive||' '||cmd||' '||roles::text||' '||coalesce(qual,'')||' '||coalesce(with_check,'') x from pg_policies where schemaname='public'
    union all select 'idx '||indexname||' '||indexdef from pg_indexes where schemaname='public') t`)).rows[0].s;
await db.exec("begin;\n" + M_NEW + "\ncommit;");
const snap1 = await snapshot();
await db.exec("begin;\n" + M_NEW + "\ncommit;");
ok(snap1 === (await snapshot()), "applies twice; policies and indexes identical after the 2nd pass");

const after = await matrix();
const diffs: string[] = [];
for (const k of Object.keys(before)) for (const p of Object.keys(before[k])) if (before[k][p] !== after[k][p]) diffs.push(`${k}.${p}: ${before[k][p]} -> ${after[k][p]}`);
eq(diffs, ["archivedA.updOwnQuote: 1 -> 0", "archivedA.updTeammateQuote: 1 -> 0", "archivedA.convertPeerLogged: 1 -> 0", "archivedA.moveToOtherAgency: E:42501 -> 0", "archivedA.updActivity: 1 -> 0"],
  `${Object.keys(before).length} users x ${Object.keys(before.ownerA).length} reads/writes: the only change is an archived member can no longer UPDATE agency rows`);
eq([after.producerA.updOwnQuote, after.producerA.updTeammateQuote, after.customA.updTeammateQuote, after.peerA.convertPeerLogged, after.producerA.convertPeerLogged, after.managerA.updTeammateQuote],
  ["1", "1", "1", "1", "1", "1"], "quote -> bound conversions intact: own, teammate (producer + custom role), peer-logged row by the logger and the credited producer");
eq([after.producerA.insPolicy, after.peerA.insActivity, after.producerA.insPolicyCross, after.archivedA.insPolicy], ["1", "1", "E:42501", "E:42501"], "inserts unchanged: members log, cross-agency and archived are refused");
eq([after.producerA.updCrossAgency, after.ownerB.updCrossAgency, after.ownerA.moveToOtherAgency, after.noProfile.updOwnQuote], ["0", "0", "E:42501", "0"], "cross-agency rows stay untouchable; a row can't be moved to another agency");
eq([after.repA["read.ips_deposits"], after.producerA["read.ips_deposits"], after.ownerB["read.ips_deposits"], after.repA.ipsUpdDeposit, after.producerA.ipsUpdDeposit], ["1", "0", "1", "1", "0"], "IPS: Registered Rep / owner of the agency only");
eq([after.godmode.feedbackUpd, after.ownerA.feedbackUpd, after.godmode["read.waitlist"], after.ownerA["read.waitlist"]], ["1", "0", "1", "0"], "godmode-only feedback / waitlist access unchanged");
eq([after.managerA["read.coaching_sessions"], after.producerA["read.coaching_sessions"], after.peerA["read.coaching_sessions"], after.ownerB["read.coaching_sessions"]], ["1", "1", "0", "1"], "coaching visibility unchanged");

const upd = (await db.query<any>(`select tablename, policyname, qual, with_check from pg_policies where schemaname='public' and tablename in ('policies','activities') and cmd='UPDATE' order by 1`)).rows;
eq(upd.map((p: any) => `${p.tablename}.${p.policyname}`), ["activities.activities_update_agency_member", "policies.policies_update_agency_member"], "one UPDATE policy per table");
ok(upd.every((p: any) => p.with_check && p.with_check === p.qual), "explicit WITH CHECK identical to USING");
const ins = (await db.query<any>(`select tablename||'.'||policyname n from pg_policies where schemaname='public' and tablename in ('policies','activities') and cmd='INSERT' order by 1`)).rows.map((r: any) => r.n);
eq(ins, ["activities.activities_insert_agency_isolation", "activities.activities_insert_agency_member", "policies.policies_insert_agency_isolation", "policies.policies_insert_agency_member"], "redundant dashboard INSERT policies dropped; member + RESTRICTIVE remain");
eq((await db.query<any>(`select count(*)::int n from pg_policies where policyname like 'owner_manager_view_team_%'`)).rows[0].n, 0, "per-row owner_manager_view_team_* SELECT policies dropped");

const TOUCHED = ["policies_update_agency_member", "activities_update_agency_member", "profiles_select_own_or_agency", "agencies_select_own", "feedback_godmode_update", "platform_settings_godmode_update",
  "waitlist_godmode_select", "waitlist_godmode_update", "coaching_insights_history_insert"];
const touched = (await db.query<any>(`select policyname, coalesce(qual,'')||' '||coalesce(with_check,'') q from pg_policies where schemaname='public'
  and (policyname = any($1) or policyname ~ '^(ips_accounts_|ips_deposits_|ips_contribution_schedules_|coaching_sessions_|deal_autopsies_|sparring_sessions_)')`, [TOUCHED])).rows;
eq(touched.length, 31, "31 rewritten policies");
const HELPERS = /(auth\.uid\(\)|current_profile_agency_id\(\)|is_godmode_admin\(\)|user_has_ips_access\(|user_is_active_member\(|user_is_agency_owner_admin\(|get_my_agency_id\(\))/g;
const unwrapped = touched.flatMap((p: any) => [...p.q.matchAll(HELPERS)].filter((m) => !p.q.slice(0, m.index).endsWith("SELECT ")).map(() => p.policyname));
eq([...new Set(unwrapped)], [], "every caller-only helper in those policies is wrapped in (SELECT ...) -> one InitPlan per statement");
const updPlan = await plan(U.producerA, UPDATE_SQL, [qid("producerA")]);
ok(!/get_my_agency_id/.test(updPlan) && /InitPlan/.test(updPlan), "policies UPDATE plan: InitPlans, no per-row get_my_agency_id()");
const depPlan = await plan(U.repA, `select * from public.ips_deposits`);
ok(!/user_has_ips_access\(agency_id\)/.test(depPlan) && /InitPlan/.test(depPlan), "ips_deposits SELECT plan: access decided once");

const idx = async (name: string) => (await db.query<any>(`select indexdef from pg_indexes where schemaname='public' and indexname=$1`, [name])).rows[0]?.indexdef ?? null;
eq(await idx("idx_policies_agency_status_logged"), "CREATE INDEX idx_policies_agency_status_logged ON public.policies USING btree (agency_id, status, logged_at DESC)", "policies (agency_id, status, logged_at desc)");
eq(await idx("idx_policies_agency_user_logged"), "CREATE INDEX idx_policies_agency_user_logged ON public.policies USING btree (agency_id, user_id, logged_at DESC)", "policies (agency_id, user_id, logged_at desc)");
eq(await idx("idx_policies_agency_office_logged"), "CREATE INDEX idx_policies_agency_office_logged ON public.policies USING btree (agency_id, office_id, logged_at)", "policies (agency_id, office_id, logged_at)");
ok((await idx("idx_policies_logged_by"))?.includes("WHERE (logged_by IS NOT NULL)") && (await idx("idx_activities_logged_by"))?.includes("WHERE (logged_by IS NOT NULL)"), "partial logged_by FK indexes");
ok(Boolean((await idx("idx_ips_accounts_producer")) && (await idx("idx_ips_accounts_office")) && (await idx("idx_offices_agency")) && (await idx("idx_coaching_sessions_manager"))
  && (await idx("idx_deal_autopsies_policy")) && (await idx("idx_coaching_insights_history_resolved_by"))), "foreign-key indexes (ips producer/office, offices, coaching manager, autopsy policy, insights resolver)");
eq([await idx("idx_policies_agency_status"), await idx("idx_activities_agency_date")], [null, null], "superseded / duplicate indexes dropped");
ok(Boolean(await idx("idx_activities_agency_logged_cover")) && Boolean(await idx("idx_policies_agency_logged")), "20261208000000's covering indexes kept");
const pipePlan = await plan(U.ownerA, `select id from public.policies where agency_id=$1 and status='quoted' order by logged_at desc limit 50`, [A]);
ok(/idx_policies_agency_status_logged/.test(pipePlan) && !/\bSort\b/.test(pipePlan), "open pipeline reads (agency_id, status, logged_at desc) in order, no sort step");
ok(/idx_policies_agency_user_logged/.test(await plan(U.ownerA, `select id from public.policies where agency_id=$1 and user_id=$2 order by logged_at desc limit 50`, [A, U.producerA])), "per-producer reads use (agency_id, user_id, logged_at desc)");
ok(/idx_policies_agency_office_logged/.test(await plan(U.ownerA, `select id from public.policies where agency_id=$1 and office_id=$2 and logged_at >= $3`, [A, OFF_A2, "2026-06-01"])), "Location-filtered reads use (agency_id, office_id, logged_at)");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
