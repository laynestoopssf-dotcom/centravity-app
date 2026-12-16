// Dec 16 Rap Sheet: pure-logic and wiring checks (the database side lives in Phase 7 - contact_method
// migration + demo distribution - and Phase 8 - Owner visibility under RLS).
//   - Contact Method: normalization, Quote -> Bound carry-forward + one-tap override, pre-migration
//     write fallback, Reports breakdown (% of tracked rows, close rate with NULLs), range loader filters
//   - Bind pop-up: estimate == live engine (unlock, retroactive tier, locked, renewals, no plan),
//     privacy (owner self-bind skipped, non-manager peer suppressed, never on the Realtime toast)
//   - Itemized Statement rows sum to the engine's issuedComm; payroll P&C + Life/Health split
//   - Team Performance premium rank: location filter, baselines, roles, stealth, totals
import { register } from "node:module";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

register(
  "data:text/javascript," +
    encodeURIComponent(
      `export async function resolve(s, c, next) { try { return await next(s, c); } catch (e) { if (s.startsWith(".") && !s.endsWith(".ts")) return next(s + ".ts", c); throw e; } }`
    )
);
const APP = path.resolve(fileURLToPath(import.meta.url), "../../..");
const cm = await import(`${APP}/utils/contactMethod.ts`);
const est = await import(`${APP}/utils/bindCommissionEstimate.ts`);
const math = await import(`${APP}/utils/commissionMath.ts`);
const rank = await import(`${APP}/utils/teamPremiumRank.ts`);
const src = (f: string) => fs.readFileSync(`${APP}/${f}`, "utf8");

let pass = 0, fail = 0;
const ok = (cond: boolean, label: string, extra = "") => {
  if (cond) pass++; else fail++;
  console.log(`${cond ? "  PASS" : "  FAIL"}  ${label}${extra ? `  (${extra})` : ""}`);
};
const eq = (a: unknown, b: unknown, label: string) => {
  const A = JSON.stringify(a), B = JSON.stringify(b);
  ok(A === B, label, A === B ? "" : `got ${A}, want ${B}`);
};
const near = (a: number, b: number) => Math.abs(a - b) < 0.005;
const between = (s: string, a: string, b: string) => {
  const i = s.indexOf(a), j = s.indexOf(b, i + a.length);
  return i >= 0 && j > i ? s.slice(i, j) : "";
};

// ---------------------------------------------------------------------------------------------------
console.log("\nContact Method: values, carry-forward, pre-migration fallback");
eq([cm.normalizeContactMethod(" Phone "), cm.normalizeContactMethod("TEXT"), cm.normalizeContactMethod("fax"), cm.normalizeContactMethod(""), cm.normalizeContactMethod(null)],
  ["phone", "text", null, null, null], "normalize: case/space-insensitive; anything else is untracked");
eq([cm.resolveBoundContactMethod(undefined, "text"), cm.resolveBoundContactMethod("phone", "text"), cm.resolveBoundContactMethod(null, "text"), cm.resolveBoundContactMethod(undefined, null), cm.resolveBoundContactMethod(undefined, "fax")],
  ["text", "phone", null, null, null], "Quote -> Bound: untouched carries the quote's method; a tap overrides; clearing saves NULL");
{
  const calls: boolean[] = [];
  const r = await cm.writeWithContactFallback(async (strip: boolean) => { calls.push(strip); return strip ? { error: null, data: 1 } : { error: { code: "PGRST204", message: "Could not find the 'contact_method' column of 'policies' in the schema cache" } }; });
  eq([calls, r.error], [[false, true], null], "missing column (PGRST204): the write retries once without contact_method");
  const calls2: boolean[] = [];
  const r2 = await cm.writeWithContactFallback(async (strip: boolean) => { calls2.push(strip); return { error: { code: "23514", message: "violates check constraint policies_contact_method_check" } }; });
  eq([calls2, r2.error?.code], [[false], "23514"], "a real error (CHECK violation) is not retried or swallowed");
  eq(cm.withoutContactMethod({ a: 1, contact_method: "text" }), { a: 1 }, "strip drops only contact_method");
  ok(cm.isMissingContactMethodColumn({ code: "42703", message: 'column "contact_method" does not exist' }) && !cm.isMissingContactMethodColumn({ code: "42703", message: 'column "foo" does not exist' }),
    "column-missing detection is specific to contact_method");
}

console.log("\nReports: Quotes & Binds by Contact Method (tracked shares, close rate, NULLs)");
{
  const Q = (m: string | null) => ({ contact_method: m, quoted: true });
  const B = (m: string | null, premium: number) => ({ contact_method: m, premium_amount: premium, bound: true });
  const rows = [Q("phone"), Q("phone"), Q("phone"), Q("phone"), Q("text"), Q("text"), Q(null), Q(null), Q("weird"),
    B("phone", 1000), B("phone", 500.5), B("text", 300), B(null, 900), B(null, 100), B("email", 250)];
  const b = cm.contactMethodBreakdown(rows);
  const by = Object.fromEntries(b.buckets.map((x: any) => [x.method, x]));
  eq([b.trackedQuotes, b.untrackedQuotes, b.trackedApps, b.untrackedApps, b.trackedPremium], [6, 3, 4, 2, 2050.5], "tracked vs untracked counts (legacy 'weird' value counts as untracked)");
  ok(near(by.phone.quoteShare, 66.6667) && near(by.text.quoteShare, 33.3333) && by.email.quoteShare === 0 && by.other.quoteShare === 0, "quote share = % of TRACKED quotes (66.7 / 33.3 / 0 / 0)");
  ok(near(by.phone.bindShare, 50) && near(by.text.bindShare, 25) && near(by.email.bindShare, 25), "bind share = % of tracked binds (50 / 25 / 25)");
  eq([by.phone.apps, by.phone.premium, by.text.premium], [2, 1500.5, 300], "apps and premium per method");
  ok(near(by.phone.closeRate, 50) && near(by.text.closeRate, 50) && by.email.closeRate === 0 && by.other.closeRate === 0, "close rate = bound / quoted per method; a zero denominator reads 0 (no divide-by-zero)");
  ok(near(b.overallCloseRate, 4 / 6 * 100), "overall close rate across tracked rows", b.overallCloseRate.toFixed(2));
  const sumQ = b.buckets.reduce((s: number, x: any) => s + x.quoteShare, 0), sumB = b.buckets.reduce((s: number, x: any) => s + x.bindShare, 0);
  ok(near(sumQ, 100) && near(sumB, 100), "shares sum to 100% across the four methods");
  const capped = cm.contactMethodBreakdown([Q("text"), B("text", 1), B("text", 1)]);
  eq(capped.buckets.find((x: any) => x.method === "text").closeRate, 100, "close rate is capped at 100% (binds of quotes written before the range)");
  const empty = cm.contactMethodBreakdown([Q(null), B(null, 5)]);
  eq([empty.trackedQuotes, empty.overallCloseRate, empty.buckets.every((x: any) => x.quoteShare === 0 && x.bindShare === 0)], [0, 0, true], "all-untracked range: zeros, no NaN");

  // Range loader against a recording client.
  const log: any[] = [];
  const fake = (data: any[], error: any = null) => ({
    from(table: string) {
      const q: any = { table, filters: [] as any[] };
      log.push(q);
      const b: any = {
        select(c: string) { q.select = c; return b; },
        eq(c: string, v: unknown) { q.filters.push(["eq", c, v]); return b; },
        in(c: string, v: unknown) { q.filters.push(["in", c, v]); return b; },
        gte(c: string, v: unknown) { q.filters.push(["gte", c, v]); return b; },
        lte(c: string, v: unknown) { q.filters.push(["lte", c, v]); return b; },
        limit() { return b; },
        then(res: any, rej: any) { return Promise.resolve({ data: error ? null : data, error }).then(res, rej); },
      };
      return b;
    },
  });
  const data = [
    { status: "quoted", premium_amount: 1, product_line: "Auto", is_renewal: false, contact_method: "phone" },
    { status: "bound", premium_amount: 9, product_line: "Auto", is_renewal: true, contact_method: "phone" },
    { status: "quoted", premium_amount: 1, product_line: "Complex Resolution", is_renewal: false, contact_method: "email" },
  ];
  const res: any = await cm.loadContactMethodRows(fake(data), { agencyId: "ag", startIso: "s", endIso: "e", userId: "u1", officeId: "o1" });
  eq(res.rows.length, 2, "renewals and Complex Resolution never count as quotes or binds");
  const [qReq, bReq] = log;
  eq([qReq.filters.filter((f: any) => f[0] === "eq"), qReq.filters.filter((f: any) => f[1] === "written_at").map((f: any) => f[0])],
    [[["eq", "agency_id", "ag"], ["eq", "user_id", "u1"], ["eq", "office_id", "o1"]], ["gte", "lte"]], "quotes: agency + Producer + Location filters, written_at in the Date Range");
  eq([bReq.filters.find((f: any) => f[0] === "in"), bReq.filters.filter((f: any) => f[1] === "bound_at").map((f: any) => f[0])],
    [["in", "status", ["bound", "issued"]], ["gte", "lte"]], "binds: bound/issued with bound_at in the Date Range");
  log.length = 0;
  await cm.loadContactMethodRows(fake(data), { agencyId: "ag", startIso: "s", endIso: "e", userId: "all", officeId: "all" });
  ok(log.every((q) => q.filters.filter((f: any) => f[0] === "eq").length === 1), "'Entire Agency' / 'All Locations' add no extra filters");
  const missing: any = await cm.loadContactMethodRows(fake([], { code: "42703", message: 'column policies.contact_method does not exist' }), { agencyId: "ag", startIso: "s", endIso: "e", userId: "all", officeId: "all" });
  eq(missing, { unavailable: true }, "before the migration the card says tracking isn't enabled (no error toast)");
}

console.log("\nContact Method wiring (loggers, pipeline, Reports, feed)");
{
  const modal = src("components/dashboard/LogActivityModal.tsx"), page = src("app/dashboard/page.tsx"), dash = src("components/DashboardTab.tsx"),
    life = src("components/LifeTab.tsx"), reports = src("components/ReportsTab.tsx"), logger = src("app/logger/page.tsx"), feed = src("utils/agencyFeed.ts");
  ok(/<ContactMethodPills/.test(modal) && /Carried over from the quote/.test(modal), "LogActivityModal (dashboard + pop-out) renders the 4-pill selector with a carry-over hint");
  ok(/contactTouched/.test(modal) && /writeWithContactFallback/.test(modal), "existing-quote conversion only writes contact_method when the user tapped a pill; writes degrade pre-migration");
  ok(/editContactTouched \? editContact : undefined/.test(dash) && /<ContactMethodPills[\s\S]{0,200}inline/.test(dash), "pipeline Quote -> Bound: compact pills prefilled from the quote, override passed only when tapped");
  ok(/contactOverride\(/.test(life), "Life tab Mark Bound / Issued passes the override");
  ok(/contactMethod\?: ContactMethod/.test(page) || /contactMethod\?:/.test(between(page, "const updatePolicyStatus", "=>")), "updatePolicyStatus accepts the optional override");
  ok(/contact_method/.test(logger) && /writeWithContactFallback/.test(logger), "Pop-Out Logger loads quotes with their saved contact_method (fallback pre-migration)");
  ok(/<ContactMethodCard/.test(reports) && /officeId=\{officeFilter \|\| 'all'\}/.test(reports) && /userId=\{selectedUserId\}/.test(reports) && /startDate=\{startDate\}/.test(reports),
    "Reports card follows the Date Range, Producer and Location filters");
  ok(/<ReportsTab[^>]*officeFilter=\{globalOfficeFilter\}/.test(page), "page passes the Global Location View into Reports");
  ok(/contact_method/.test(feed) && /isMissingContactMethodColumn/.test(feed), "agency feed projects contact_method and degrades pre-migration");
}

// ---------------------------------------------------------------------------------------------------
console.log("\nBind pop-up: estimate == live commission engine");
const LINES = [{ name: "Auto", parent: "Auto" }, { name: "Homeowners", parent: "Fire" }, { name: "Commercial Auto", parent: "Commercial" },
  { name: "Term Life", parent: "Life" }, { name: "Whole Life", parent: "Life" }, { name: "Health", parent: "Health" }, { name: "Medicare Supplemental", parent: "Health" }];
const getParentLine = math.makeParentLineResolver(LINES);
const RULES = {
  base_rates: { auto_nb: 10, fire_nb: 12, commercial_nb: 8, life_nb: 40, whole_life_nb: 60, health_nb: 20, health_medicare_rate: 25, whole_life_rate_type: "percent", health_medicare_rate_type: "flat" },
  thresholds: { required_apps_to_unlock: 3 },
  accelerators: [
    { metric: "total_premium", threshold: 6000, reward_type: "rate_bump", bump_percent: 2, target_line: "pnc_base" },
    { metric: "total_apps", threshold: 40, reward_type: "rate_bump", bump_percent: 1, target_line: "auto_base" },
    { metric: "total_apps", threshold: 6, reward_type: "flat_bonus", bonus_amount: 150 },
  ],
};
const PLAN = { name: "Producer Plan", rules: RULES };
const NOW = new Date(2026, 11, 16, 10, 0, 0);
const PID = "p-1";
let seq = 0;
const issued = (product_line: string, premium: number, extra: Record<string, unknown> = {}) =>
  ({ id: `i${++seq}`, user_id: PID, status: "issued", issued_at: new Date(2026, 11, 2 + (seq % 10)).toISOString(), product_line, premium_amount: premium, is_renewal: false, ...extra });
const bound = (product_line: string, premium: number, extra: Record<string, unknown> = {}) => ({ id: `b${++seq}`, product_line, premium_amount: premium, is_renewal: false, ...extra });
const engine = (rows: any[]) => math.calculateCommission({ policies: rows, commissionMonth: NOW, userId: PID, rules: RULES, manualBonusTotal: 0, getParentLine });
const asIssued = (b: any) => ({ ...b, user_id: PID, status: "issued", issued_at: NOW.toISOString() });
const estimate = (monthIssued: any[], b: any[], plan: any = PLAN) => est.estimateBindCommission({ producerId: PID, plan, monthIssued, bound: b, getParentLine, now: NOW });
const statementSum = (rows: any[], r: any) => rows.reduce((s, p) => s + math.policyCommissionAmount(p, r.rates, getParentLine, r.isLocked), 0);

{
  // (1) The bind that unlocks the month.
  const prior = [issued("Auto", 1000), issued("Homeowners", 800)];
  const b = [bound("Auto", 1500)];
  const e: any = estimate(prior, b);
  const after = engine([...prior, ...b.map(asIssued)]);
  eq([e.amount, e.monthLift, e.lockedAfter, e.tierLabel], [150, 196, false, "Tier 1 of 3"], "unlocking bind: +$150.00 on the policy, +$196 unlocked on the month's earlier issues, Tier 1 of 3");
  ok(near(e.amount + e.monthLift, after.issuedComm + after.bonusTotal - 0), "new payout + month lift == engine's earned delta (issued comm + bonuses)", `${after.issuedComm}`);
  ok(e.notes.some((n: string) => /unlocks your commission/.test(n)), "note: this issue unlocks the month");
  eq(e.lines, [{ productLine: "Auto", premium: 1500, rateLabel: "10%", amount: 150, kind: "plan", count: 1 }], "line: Policy Line, Premium, Comp Rate");

  // (2) A bind that crosses a retroactive rate tier.
  const prior2 = [issued("Auto", 2000), issued("Homeowners", 2000), issued("Commercial Auto", 1000)];
  const b2 = [bound("Auto", 1200)];
  const e2: any = estimate(prior2, b2);
  const before2 = engine(prior2), after2 = engine([...prior2, ...b2.map(asIssued)]);
  ok(near(e2.amount, 1200 * 0.12), "tier-crossing bind pays the bumped Auto rate (10% + 2% P&C)", `${e2.amount}`);
  ok(near(e2.amount + e2.monthLift, (after2.issuedComm + after2.bonusTotal) - (before2.issuedComm + before2.bonusTotal)), "...and the month lift equals the retroactive bump on earlier issues", `${e2.monthLift}`);
  eq(e2.tierLabel, "Tier 2 of 3", "tier label moves to Tier 2 of 3");
  ok(e2.notes.some((n: string) => /^Unlocks \+2% on P&C/.test(n)), "note: just unlocked the next tier");
  eq(e2.tierLabel, math.activeTierLabel(RULES, after2), "pop-up tier == Commission Statement tier (shared activeTierLabel)");

  // (3) Close to the next tier.
  const e3: any = estimate([issued("Auto", 2000), issued("Homeowners", 2000), issued("Auto", 300)], [bound("Auto", 400)]);
  ok(e3.notes.some((n: string) => /^Close to the next tier: \$1,300 more total premium unlocks \+2% on P&C\.$/.test(n)), "note: close to the next tier ($1,300 to go)", e3.notes.join(" | "));

  // (4) Still locked after the bind.
  const e4: any = estimate([], [bound("Auto", 500)]);
  ok(e4.lockedAfter && e4.amount === 50 && /^Commission is still locked this month - 2 more issued apps to unlock/.test(e4.notes[0]), "still locked: shows the scheduled amount and what unlocks it", e4.notes[0]);

  // (5) Sub-line rates, flat Medicare, renewals, no plan.
  const e5: any = estimate(prior, [bound("Whole Life", 1000), bound("Medicare Supplemental", 2000), bound("Auto", 700, { is_renewal: true })]);
  eq(e5.lines.map((l: any) => [l.productLine, l.rateLabel, l.amount]), [["Whole Life", "60%", 600], ["Medicare Supplemental", "$25/app", 25], ["Auto", "Renewal (not paid)", 0]],
    "Whole Life 60%, Medicare flat $25/app, renewal pays $0");
  eq(estimate(prior, [bound("Auto", 900, { is_renewal: true })]), { skip: "nothing_payable" }, "a renewal-only bind shows no pop-up");
  eq(estimate(prior, [bound("Auto", 900)], null), { skip: "no_plan" }, "a producer without a comp plan shows no pop-up (never $0.00)");
  eq(estimate(prior, [bound("Complex Resolution", 900)]), { skip: "nothing_payable" }, "Complex Resolution shows no pop-up");
}

console.log("\nBind pop-up: privacy and Owner rules");
{
  const vis = (viewerRole: string, canTeam: boolean, producerRole: string, self = false) =>
    est.bindEstimateVisibility({ viewerId: "v", viewerRole, viewerCanViewTeamComm: canTeam, producerId: self ? "v" : "p", producerRole });
  eq(vis("producer", false, "producer", true), { show: true }, "producer binding for themselves: shown");
  eq(vis("owner", true, "owner", true), { show: false, reason: "owner" }, "Owner binding for themselves: skipped (owner production is not payroll)");
  eq(vis("manager", true, "admin"), { show: false, reason: "owner" }, "binding credited to an admin: skipped");
  eq(vis("producer", false, "producer"), { show: false, reason: "peer_private" }, "non-manager peer logging for a teammate: teammate's payout suppressed");
  eq(vis("service", false, "producer"), { show: false, reason: "peer_private" }, "service rep peer-logging: suppressed");
  eq(vis("bookkeeper", true, "producer"), { show: false, reason: "peer_private" }, "bookkeeper (not manager-level) peer-logging: suppressed");
  eq(vis("manager", false, "producer"), { show: false, reason: "peer_private" }, "manager WITHOUT Team Commissions access: suppressed");
  eq([vis("manager", true, "producer"), vis("owner", true, "producer")], [{ show: true }, { show: true }], "manager with Team Commissions access / Owner logging for a producer: shown");

  const reads: string[] = [];
  const client = (profile: any) => ({
    from(table: string) {
      reads.push(table);
      const b: any = { select: () => b, eq: () => b, in: () => b, gte: () => b, lt: () => b, limit: () => b,
        maybeSingle: () => Promise.resolve({ data: table === "profiles" ? profile : null, error: null }),
        then: (res: any) => Promise.resolve({ data: [], error: null }).then(res) };
      return b;
    },
  });
  const r1 = await est.loadBindCommissionEstimate(client({ id: "o", role: "owner", comp_plan_id: "plan" }), { agencyId: "a", creditUserId: "o", policyIds: ["x"], viewer: { id: "o", role: "owner" }, viewerCanViewTeamComm: true });
  eq([r1, reads], [{ skip: "owner" }, ["profiles"]], "loader: an Owner self-bind stops after the profile read (comp plan never loaded)");
  reads.length = 0;
  const r2 = await est.loadBindCommissionEstimate(client({}), { agencyId: "a", creditUserId: "p", policyIds: ["x"], viewer: { id: "v", role: "producer" }, viewerCanViewTeamComm: false, producerRole: "producer" });
  eq([r2, reads.length], [{ skip: "peer_private" }, 0], "loader: a suppressed peer estimate issues zero requests");

  const page = src("app/dashboard/page.tsx");
  const listener = between(page, "// REAL-TIME BIND LISTENER", "const fetchProfile = (");
  ok(!/BindEstimate|loadBindCommissionEstimate|commission|payout/i.test(listener.replace(/\/\/.*$/gm, "")), "agency-wide Realtime listener never computes or broadcasts commission $");
  const toast = between(listener, "setBindCelebration({", "});").replace("setBindCelebration({", "");
  eq(toast.replace(/\s+/g, " ").trim(), "name: producerName, line: newRecord.product_line, premium: premium", "Realtime celebration toast carries only name, line and premium");
  ok(/onBound=\{\(\{ creditUserId, policyIds \}\) => showBindEstimate\(creditUserId, policyIds\)\}/.test(page) && /showBindEstimate\(existing\.user_id, \[policyId\]\)/.test(page),
    "dashboard triggers: LogActivityModal bind + pipeline Quote -> Bound conversion");
  ok(/<BindCommissionPopup result=\{bindEstimate\} onClose=\{\(\) => setBindEstimate\(null\)\} \/>/.test(page), "dashboard renders the pop-up with a close handler");
  const logger = src("app/logger/page.tsx");
  ok(/onBound=\{handleBound\}/.test(logger) && /<BindCommissionPopup/.test(logger) && /loadBindCommissionEstimate/.test(logger), "Pop-Out Logger triggers and renders the same pop-up");
  const popup = src("components/dashboard/BindCommissionPopup.tsx");
  ok(/autoDismissMs = 15000/.test(popup) && /setTimeout/.test(popup) && /Escape/.test(popup) && /onClose/.test(popup), "pop-up auto-dismisses (15s, paused on hover/focus), closes on X / Escape");
  ok(/Estimated based on current schedule &amp; tier upon policy issue|Estimated based on current schedule & tier upon policy issue/.test(popup), "caption: 'Estimated based on current schedule & tier upon policy issue'");
  ok(/setBindEstimate\('skip' in res \? null : res\)/.test(page) && /setBindEstimate\("skip" in res \? null : res\)/.test(logger) && /if \(!result\) return null;/.test(popup),
    "skipped estimates render nothing in /dashboard or the pop-out (no $0.00 pop-up)");
}

// ---------------------------------------------------------------------------------------------------
console.log("\nItemized Statement & payroll split == engine");
{
  const rows = [issued("Auto", 1234.56), issued("Homeowners", 987.65), issued("Commercial Auto", 4321), issued("Term Life", 777.77), issued("Whole Life", 1500),
    issued("Health", 333.33), issued("Medicare Supplemental", 2400), issued("Medicare Supplemental", 2400), issued("Auto", 999, { is_renewal: true }),
    issued("Complex Resolution", 50), issued("Auto", 5000), issued("Auto", 640)];
  const r = engine(rows);
  ok(!r.isLocked && r.issuedComm > 0, "fixture month is unlocked", `${r.issuedComm.toFixed(2)}`);
  ok(near(statementSum(rows, r), r.issuedComm), "Itemized Statement rows (incl. $0 renewal / Complex Resolution rows) sum exactly to issuedComm", `${statementSum(rows, r).toFixed(4)} vs ${r.issuedComm.toFixed(4)}`);
  const split = math.issuedCommissionByGroup(r);
  ok(near(split.pnc + split.lifeHealth, r.issuedComm) && split.pnc > 0 && split.lifeHealth > 0, "payroll P&C + Life/Health == issuedComm");
  const locked = engine([issued("Auto", 1000)]);
  eq([locked.isLocked, statementSum([issued("Auto", 1000)], locked), math.issuedCommissionByGroup(locked)], [true, 0, { pnc: 0, lifeHealth: 0 }], "locked month: statement and payroll both $0");
  const tab = src("components/CommissionTab.tsx");
  ok(/const calculatePolicyCommission = \(pol: any\) => policyCommissionAmount\(pol, commissionData\?\.rates, getParentLine, commissionData\?\.isLocked\);/.test(tab),
    "CommissionTab rows use the shared policyCommissionAmount");
  ok(/Math\.round\(calculatePolicyCommission\(pol\) \* 100\)/.test(tab) && /maximumFractionDigits: 2\}\)\}`\}/.test(tab), "header + footer total = sum of the displayed (cent-rounded) row payouts");
  ok(/Total Estimated Payout<\/td>/.test(tab) && /<tfoot>/.test(tab), "bold Total Estimated Payout footer row");
  ok(/label="Download Team Payroll PDF"/.test(tab) && /label="Download Statement PDF"/.test(tab) && /import\('\.\.\/utils\/executivePdfExport'\)/.test(tab), "both PDF buttons lazy-load the exporter");
  ok(between(tab, "MANAGER VIEW: AGENCY PAYROLL OVERVIEW", "RESTRICTED VIEW").includes("Download Team Payroll PDF") && !between(tab, "AGENT VIEW", "SPIFF CLAIM VERIFICATION MODAL").includes("Download Team Payroll PDF"), "Team Payroll PDF only in the payroll view (view_team_comm)");
}

// ---------------------------------------------------------------------------------------------------
console.log("\nTeam Performance: YTD Team & Product-Line Premium Rank");
{
  const team = [
    { id: "own", role: "owner", first_name: "Olive", last_name: "Owner", office_id: "N" },
    { id: "mgr", role: "manager", first_name: "Max", last_name: "Mgr", office_id: "N" },
    { id: "p1", role: "producer", first_name: "Pat", last_name: "North", office_id: "N", starting_ytd_year: 2026, starting_ytd_auto_apps: 2, starting_ytd_auto_premium: 3000 },
    { id: "p2", role: "producer", first_name: "Quinn", last_name: "South", office_id: "S" },
    { id: "svc", role: "service", first_name: "Sam", last_name: "Svc", office_id: "S" },
    { id: "svc0", role: "service", first_name: "Idle", last_name: "Svc", office_id: "S" },
    { id: "bk", role: "bookkeeper", first_name: "Bea", last_name: "Books", office_id: "N" },
  ];
  const P = (user_id: string, office_id: string, product_line: string, premium: number, status = "issued", at = "2026-06-01T12:00:00Z", extra = {}) =>
    ({ user_id, office_id, product_line, premium_amount: premium, status, bound_at: at, written_at: at, logged_at: at, is_renewal: false, ...extra });
  const policies = [
    P("p1", "N", "Auto", 1000), P("p1", "N", "Homeowners", 2000, "bound"), P("p1", "S", "Term Life", 500),
    P("p2", "S", "Auto", 4000), P("p2", "S", "Health", 700), P("p2", "S", "Auto", 9999, "quoted"), P("p2", "S", "Auto", 9999, "issued", "2025-12-31T12:00:00Z"),
    P("p2", "S", "Auto", 9999, "issued", "2026-03-01T12:00:00Z", { is_renewal: true }), P("p2", "S", "Complex Resolution", 9999),
    P("own", "N", "Commercial Auto", 6000), P("svc", "S", "Auto", 100), P("bk", "N", "Auto", 100), P("mgr", "N", "Auto", 0),
  ];
  const build = (officeId: string, viewer: any, settings: any) => rank.buildTeamPremiumRank({ policies, team, year: 2026, officeId, getParentLine, lines: rank.rankLineColumns(LINES), viewer, settings });
  const off = build("all", { id: "p1", role: "producer" }, { owner_visible_on_leaderboards: false });
  const row = (r: any, id: string) => r.rows.find((x: any) => x.id === id);
  eq(rank.rankLineColumns(LINES), ["Auto", "Fire", "Commercial", "Life", "Health"], "one premium column per configured product line");
  eq(off.rows.map((r: any) => [r.id, r.rank]), [["p1", 1], ["p2", 2], ["svc", 3], ["mgr", 4]], "ranked by Total YTD Premium (p1 leads on the onboarding baseline); bookkeeper and idle service staff excluded; Owner hidden when OFF");
  eq([row(off, "p1").premium, row(off, "p1").apps, row(off, "p1").byLine], [6500, 5, { Auto: 4000, Fire: 2000, Commercial: 0, Life: 500, Health: 0 }],
    "p1: bound + issued, other-office policy and the 2026 onboarding baseline (2 apps / $3,000 Auto) included");
  eq([row(off, "p2").premium, row(off, "p2").apps], [4700, 2], "quotes, prior-year, renewal and Complex Resolution rows never count");
  eq(off.total, { premium: 11300, apps: 9, byLine: { Auto: 8100, Fire: 2000, Commercial: 0, Life: 500, Health: 700 } }, "Team Total footer = sum of the displayed rows");
  const on = build("all", { id: "p1", role: "producer" }, { owner_visible_on_leaderboards: true });
  eq([row(on, "own")?.rank, row(on, "own")?.premium, on.total.premium], [null, 6000, 17300], "flag ON: Owner shown (unranked) and counted in the Team Total");
  const north = build("N", { id: "own", role: "owner" }, { owner_visible_on_leaderboards: false });
  eq(north.rows.map((r: any) => [r.id, r.premium]), [["p1", 6000], ["own", 6000], ["mgr", 0]], "Location filter: policy office for production, member office for baselines; premium ties break on apps (Owner viewer sees own row)");
  const stealth = build("all", { id: "p1", role: "producer" }, { stealth_mode_active: true });
  eq(stealth.rows.map((r: any) => r.name), ["Pat North", "Producer B", "Producer C", "Producer D"], "stealth mode masks teammates' names (letter = rank) for non-owner/manager viewers");
  const perf = src("components/MyPerformanceTab.tsx"), page = src("app/dashboard/page.tsx");
  ok(/teamRankPolicies=\{agencyScope \? agencyPolicies : null\}/.test(page) && /\{teamRankPolicies && \(/.test(perf), "rank card only renders for viewers with an agency leaderboard scope (no extra query)");
  ok(/Total YTD Policies \/ Apps/.test(perf) && /line goals/.test(perf), "LOB tile header shows Total YTD Policies/Apps + overall line-goal progress");
  const card = src("components/performance/TeamPremiumRankCard.tsx");
  ok(/aria-sort/.test(card) && /Team Total/.test(card) && /toggle\(k\)/.test(card), "every column header sorts (aria-sort), bold Team Total footer");
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
