// Pending Commission (verify:phase12): every bound-but-unissued policy is priced into Pending at the
// producer's earned rates, never into Earned / the Itemized Statement / Total Estimated Payout, and
// moves to Earned for the exact same dollars once it is marked Issued. Pending looks back 90 days (older
// unissued binds are counted as excluded). Also proves the dashboard's
// commission query (the real PostgREST filter string from app/dashboard/page.tsx, run in PGlite)
// returns Pending rows regardless of issued_at, and that the narrowed column list covers every field
// the Earned and Pending paths read.
import { register } from "node:module";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { PGlite } from "@electric-sql/pglite";

register(
  "data:text/javascript," +
    encodeURIComponent(
      `export async function resolve(s, c, next) { try { return await next(s, c); } catch (e) { if (s.startsWith(".") && !s.endsWith(".ts")) return next(s + ".ts", c); throw e; } }`
    ),
  import.meta.url
);

const APP = path.resolve(fileURLToPath(import.meta.url), "../../..");
const math = await import(`${APP}/utils/commissionMath.ts`);
const dl = await import(`${APP}/utils/dashboardLoad.ts`);
const pdf = await import(`${APP}/utils/executivePdfExport.ts`);
const src = (f: string) => fs.readFileSync(`${APP}/${f}`, "utf8");

let passed = 0, failed = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => {
  if (cond) { passed++; console.log(`  PASS  ${label}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail === undefined ? "" : `  (${JSON.stringify(detail)})`}`); }
};
const eq = (got: unknown, want: unknown, label: string) =>
  ok(JSON.stringify(got) === JSON.stringify(want), `${label}  (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`);
const r2 = (n: number) => Math.round(n * 100) / 100;

const DEC = new Date(2026, 11, 16, 12, 0, 0);
const NOV = new Date(2026, 10, 16, 12, 0, 0);
const JAN = new Date(2027, 0, 16, 12, 0, 0);
const iso = (y: number, m: number, d: number, h = 12) => new Date(y, m, d, h).toISOString();
const getParentLine = math.makeParentLineResolver(null);
const PID = "a1000000-0000-0000-0000-000000000001";
const OTHER = "a1000000-0000-0000-0000-000000000002";

const RULES = {
  base_rates: { auto_nb: 10, fire_nb: 15, commercial_nb: 8, term_life_nb: 50, whole_life_nb: 60, health_nb: 20 },
  thresholds: {},
  accelerators: [{ metric: "pnc_premium", threshold: 5000, reward_type: "rate_bump", target_line: "pnc_base", bump_percent: 2 }],
};
const ASOF = DEC;
const run = (rows: any[], month = DEC, rules: any = RULES, userId = PID) =>
  math.calculateCommission({ policies: rows, commissionMonth: month, userId, rules, manualBonusTotal: 0, getParentLine, asOf: ASOF });
const pend = (p: any, month: Date) => math.isCommissionPending(p, month, ASOF);
const feedOf = (rows: any[], month = DEC) => math.filterCommissionFeed(rows, month, ASOF);
const statement = (rows: any[], res: any, month = DEC, userId = PID) => {
  const items = rows.filter((p) => p.user_id === userId && math.isCommissionEligible(p, month));
  const total = items.reduce((s, p) => s + Math.round(math.policyCommissionAmount(p, res.rates, getParentLine, res.isLocked) * 100), 0) / 100;
  return { items, total };
};
const payoutCents = (res: any, rows: any[], month = DEC) => {
  const split = math.issuedCommissionByGroup(res);
  const issued = rows.filter((p) => p.user_id === PID && math.isCommissionEligible(p, month));
  return pdf.payrollPayoutCents({ name: "P", issuedApps: issued.length, issuedPremium: 0, pncComm: split.pnc, lifeComm: split.lifeHealth, ipsComm: 0, adjustments: res.bonusTotal || 0, isLocked: Boolean(res.isLocked) });
};

const bound = (id: string, line: string, premium: number, boundAt: string | null, extra: any = {}) =>
  ({ id, user_id: PID, status: "bound", product_line: line, premium_amount: premium, bound_at: boundAt, written_at: null, logged_at: boundAt, issued_at: null, is_renewal: false, ...extra });
const issued = (id: string, line: string, premium: number, issuedAt: string, extra: any = {}) =>
  ({ id, user_id: PID, status: "issued", product_line: line, premium_amount: premium, bound_at: issuedAt, written_at: null, logged_at: issuedAt, issued_at: issuedAt, is_renewal: false, ...extra });

// -------------------------------------------------------------------------------------------------
console.log("\nA newly bound, unissued policy");
{
  const fresh = [bound("p1", "Fire", 1200, iso(2026, 11, 15))];
  const res = run(fresh);
  eq(r2(res.pipelineComm), 180, "Pending Commission = $1,200 Fire x 15% = $180.00 immediately");
  eq(res.pendingApps, 1, "counted as 1 policy awaiting issue");
  eq(res.pendingPremium, 1200, "pending premium $1,200");
  eq(res.issuedComm, 0, "Earned (issued) commission stays $0");
  eq(res.earnedTotal, 0, "earnedTotal (what payroll pays) stays $0");
  const st = statement(fresh, res);
  eq(st.items.length, 0, "Itemized Commission Statement: no rows");
  eq(st.total, 0, "Itemized Statement Total Estimated Payout: $0.00");
  eq(payoutCents(res, fresh), 0, "Team Payroll Total Est. Payout: $0.00");
}

console.log("\nMarking it Issued moves the exact dollars from Pending to Earned");
{
  const priorIssued = issued("p0", "Auto", 2000, iso(2026, 11, 3));
  const before = [priorIssued, bound("p1", "Fire", 1200, iso(2026, 11, 15))];
  const b = run(before);
  eq(r2(b.issuedComm), 200, "before: Earned = prior $2,000 Auto issued x 10% = $200.00");
  eq(r2(b.pipelineComm), 180, "before: Pending = $180.00");
  eq(statement(before, b).total, 200, "before: Itemized Total Estimated Payout = $200.00 (pending excluded)");
  eq(payoutCents(b, before), 20000, "before: payroll payout = $200.00");

  const after = [priorIssued, { ...before[1], status: "issued", issued_at: iso(2026, 11, 16) }];
  const a = run(after);
  eq(r2(a.pipelineComm), 0, "after: Pending = $0.00");
  eq(a.pendingApps, 0, "after: 0 policies awaiting issue");
  eq(r2(a.issuedComm), 380, "after: Earned = $200.00 + $180.00 = $380.00");
  eq(r2(a.issuedComm - b.issuedComm), r2(b.pipelineComm), "Earned grew by exactly the Pending amount it left");
  const st = statement(after, a);
  eq(st.items.map((p: any) => p.id).sort(), ["p0", "p1"], "after: the policy is now an Itemized Statement row");
  eq(st.total, 380, "after: Itemized Total Estimated Payout = $380.00");
  eq(payoutCents(a, after), 38000, "after: payroll payout = $380.00");
  eq(r2(a.total), r2(b.total), "Potential (issued + pending + bonuses) is conserved across the move");
}

console.log("\nPending never moves a tier, an accelerator or the unlock check");
{
  const rows = [issued("p0", "Auto", 2000, iso(2026, 11, 3)), bound("p2", "Auto", 10000, iso(2026, 11, 10))];
  const res = run(rows);
  eq(res.rates.auto, 10, "a $10,000 bound Auto doesn't trigger the $5,000 P&C accelerator (rate stays 10%)");
  eq(r2(res.pipelineComm), 1000, "pending priced at the producer's current earned rate: $10,000 x 10%");
  eq(res.metrics.pncPremium, 2000, "P&C accelerator metric counts issued premium only");

  const gated = { ...RULES, thresholds: { required_apps_to_unlock: 2 } };
  const lockedRows = [issued("p0", "Auto", 2000, iso(2026, 11, 3)), ...[1, 2, 3].map((i) => bound(`b${i}`, "Auto", 500, iso(2026, 11, 10)))];
  const locked = run(lockedRows, DEC, gated);
  ok(locked.isLocked, "3 bound apps don't satisfy a 2-issued-apps unlock (1 issued) - still locked");
  eq(locked.issuedComm, 0, "locked month: Earned $0");
  eq(r2(locked.pipelineComm), 150, "locked month: Pending still shows its value ($1,500 x 10%) - it pays once issued");
  eq(statement(lockedRows, locked).total, 0, "locked month: Itemized total $0");
}

console.log("\nDate rule: Pending ignores issued_at and carries over");
{
  const rows = [
    bound("nov", "Fire", 1000, iso(2026, 10, 20)),
    bound("jan", "Fire", 1000, iso(2027, 0, 5)),
    bound("nodate", "Fire", 1000, null),
    { ...bound("written", "Fire", 1000, null), written_at: iso(2026, 11, 2) },
  ];
  ok(pend(rows[0], DEC), "bound Nov 20, still unissued -> Pending in the December view");
  ok(pend(rows[0], NOV), "...and in the November view");
  ok(!pend(rows[1], DEC), "bound Jan 5 2027 -> not Pending for December yet");
  ok(pend(rows[1], JAN), "...but Pending for January");
  ok(pend(rows[2], DEC), "no date at all -> still Pending (never silently dropped)");
  ok(pend(rows[3], DEC) && !pend(rows[3], NOV), "falls back to written_at when bound_at is missing");
  eq(run(rows).pendingApps, 3, "December Pending = Nov carry-over + undated + Dec written (Jan excluded)");
  const edge = bound("edge", "Fire", 1000, new Date(2026, 11, 31, 23, 59, 59).toISOString());
  ok(math.isCommissionPending(edge, DEC, new Date(2027, 0, 2)) && !math.isCommissionPending(edge, NOV, new Date(2027, 0, 2)), "bound Dec 31 23:59:59 local belongs to December");
}

console.log("\n90-day rolling cutoff");
{
  const daysBefore = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() - n); return x.toISOString(); };
  eq(math.PENDING_MAX_AGE_DAYS, 90, "cutoff is 90 days");
  eq(math.pendingReferenceDate(DEC, ASOF).toISOString(), ASOF.toISOString(), "current month: measured back from now");
  eq(math.pendingReferenceDate(NOV, ASOF).toISOString(), new Date(2026, 11, 1, 0, 0, 0, -1).toISOString(), "past month: measured back from that month's last instant");
  eq(math.pendingReferenceDate(JAN, ASOF).toISOString(), ASOF.toISOString(), "future month: measured back from now");

  const fresh = bound("d89", "Fire", 1000, daysBefore(ASOF, 89));
  const old = bound("d91", "Fire", 1000, daysBefore(ASOF, 91));
  const requoted = { ...bound("relog", "Fire", 1000, daysBefore(ASOF, 30)), logged_at: daysBefore(ASOF, 200) };
  const oldRenewal = bound("oldren", "Fire", 1000, daysBefore(ASOF, 120), { is_renewal: true });
  eq([math.commissionPendingState(fresh, DEC, ASOF), math.commissionPendingState(old, DEC, ASOF)], ["pending", "stale"], "bound 89 days ago: Pending; 91 days ago: excluded");
  ok(pend(requoted, DEC), "logged 200 days ago but bound 30 days ago: the later date counts -> Pending");
  const res = run([fresh, old, requoted, oldRenewal]);
  eq([res.pendingApps, r2(res.pipelineComm), res.pendingExcludedApps], [2, 300, 1], "Pending = 2 recent binds ($300.00); 1 older bind excluded (renewals never counted)");
  eq(feedOf([fresh, old]).map((p: any) => p.id), ["d89", "d91"], "the feed keeps the older row so it can be counted as excluded");
  eq([r2(run([old]).pipelineComm), run([old]).pendingExcludedApps, run([old]).issuedComm], [0, 1, 0], "an only-old producer: $0 Pending, 1 excluded, $0 Earned");

  const sep5 = bound("sep5", "Fire", 1000, iso(2026, 8, 5));
  const aug15 = bound("aug15", "Fire", 1000, iso(2026, 7, 15));
  eq([math.commissionPendingState(sep5, NOV, ASOF), math.commissionPendingState(aug15, NOV, ASOF)], ["pending", "stale"], "November view (cutoff Sep 1): Sep 5 bind Pending, Aug 15 excluded");
  eq(math.commissionPendingState(sep5, DEC, ASOF), "stale", "December view (cutoff Sep 17): the same Sep 5 bind is excluded");

  const issuedOld = { ...old, status: "issued", issued_at: iso(2026, 11, 16) };
  eq(r2(run([issuedOld]).issuedComm), 150, "an excluded bind that finally issues still pays in full ($150.00) - the cutoff only trims the Pending estimate");
}

console.log("\nWhat never counts as Pending");
{
  const rows = [
    bound("ren", "Auto", 1000, iso(2026, 11, 5), { is_renewal: true }),
    bound("cr", "Complex Resolution", 1000, iso(2026, 11, 5)),
    { ...bound("q", "Auto", 1000, iso(2026, 11, 5)), status: "quoted" },
    { ...bound("nt", "Auto", 1000, iso(2026, 11, 5)), status: "not_taken" },
    issued("lastMonth", "Auto", 1000, iso(2026, 10, 25)),
    { ...bound("other", "Auto", 1000, iso(2026, 11, 5)), user_id: OTHER },
  ];
  const res = run(rows);
  eq([res.pipelineComm, res.pendingApps, res.issuedComm], [0, 0, 0], "renewal, Complex Resolution, quoted, not_taken, last month's issue and another producer's bind: $0 Pending, $0 Earned");
  eq(run(rows, DEC, RULES, OTHER).pendingApps, 1, "the other producer's bind is Pending on their own view");
  eq(feedOf(rows).map((p: any) => p.id).sort(), ["cr", "other", "ren"], "feed keeps bound rows (engine drops renewal / Complex Resolution) and drops quoted / not_taken / prior-month issues");
}

console.log("\nLife / Health sub-lines and flat-per-app plans price Pending like Earned");
{
  const flat = { base_rates: { ...RULES.base_rates, term_life_nb: 75, term_life_rate_type: "flat" }, thresholds: {} };
  const rows = [bound("t", "Term Life", 900, iso(2026, 11, 8)), bound("w", "Whole Life", 1000, iso(2026, 11, 8)), bound("h", "Health", 500, iso(2026, 11, 8))];
  const res = run(rows, DEC, flat);
  eq(r2(res.pipelineComm), r2(75 + 1000 * 0.6 + 500 * 0.2), "Term Life $75/app + Whole Life 60% + Health 20% = $775.00");
  const asIssued = rows.map((p) => ({ ...p, status: "issued", issued_at: iso(2026, 11, 16) }));
  const a = run(asIssued, DEC, flat);
  eq(r2(a.issuedComm), r2(res.pipelineComm), "issuing all three moves exactly $775.00 to Earned");
  eq(r2(statement(asIssued, a).total), 775, "...and the Itemized Statement totals $775.00");
}

// -------------------------------------------------------------------------------------------------
console.log("\nDashboard commission query (real filter string from app/dashboard/page.tsx, run in PGlite)");
const page = src("app/dashboard/page.tsx");
const loadIssued = page.slice(page.indexOf("const loadIssued = () =>"), page.indexOf("const loadBonuses = () =>"));
const orTemplate = /\.or\(`([^`]+)`\)/.exec(loadIssued)?.[1] ?? "";
ok(orTemplate.includes("status.eq.bound") && /and\(status\.eq\.issued,issued_at\.gte\."\$\{firstDayOfMonth\.toISOString\(\)\}",issued_at\.lt\."\$\{nextMonthStart\.toISOString\(\)\}"\)/.test(orTemplate),
  "loadIssued selects bound rows OR rows issued inside the viewed month", orTemplate);
ok(!/\.eq\('status', 'issued'\)/.test(loadIssued) && !/\.gte\('issued_at'/.test(loadIssued), "no top-level issued-only / issued_at filter left that would drop Pending rows");
ok(/\.eq\('agency_id', agencyId\)/.test(loadIssued) && /if \(officeMemberIds\) q = q\.in\('user_id', officeMemberIds\)/.test(loadIssued), "still tenant-scoped and honours the Location filter");
ok(/if \(!issuedError\) setCommissionPolicies\(filterCommissionFeed\(issuedRows \|\| \[\], targetDate\)\)/.test(page), "the feed keeps Earned + Pending rows (filterCommissionFeed)");

// PostgREST logic tree -> SQL for the operators this filter uses (eq / gte / lt, nested and/or).
const toSql = (tree: string): string => {
  const split = (s: string) => {
    const out: string[] = []; let depth = 0, quoted = false, cur = "";
    for (const ch of s) {
      if (ch === '"') quoted = !quoted;
      if (!quoted && ch === "(") depth++;
      if (!quoted && ch === ")") depth--;
      if (!quoted && depth === 0 && ch === ",") { out.push(cur); cur = ""; } else cur += ch;
    }
    return [...out, cur];
  };
  const node = (s: string): string => {
    const logic = /^(and|or)\((.*)\)$/.exec(s);
    if (logic) return `(${split(logic[2]).map(node).join(` ${logic[1]} `)})`;
    const m = /^(\w+)\.(eq|gte|lt)\.(?:"(.*)"|(.*))$/.exec(s);
    if (!m) throw new Error(`unsupported filter ${s}`);
    const op = { eq: "=", gte: ">=", lt: "<" }[m[2] as "eq" | "gte" | "lt"];
    return `${m[1]} ${op} '${(m[3] ?? m[4]).replace(/'/g, "''")}'`;
  };
  return node(`or(${tree})`);
};
const firstDayOfMonth = new Date(DEC.getFullYear(), DEC.getMonth(), 1);
const nextMonthStart = new Date(DEC.getFullYear(), DEC.getMonth() + 1, 1);
const filterSql = toSql(orTemplate.replace("${firstDayOfMonth.toISOString()}", firstDayOfMonth.toISOString()).replace("${nextMonthStart.toISOString()}", nextMonthStart.toISOString()));

const db = new PGlite();
await db.exec(`
  create table policies (
    id text primary key, agency_id text not null, user_id text not null, office_id text, status text not null,
    premium_amount numeric, payment_cycle text, product_line text, logged_at timestamptz, written_at timestamptz,
    bound_at timestamptz, issued_at timestamptz, effective_date date, client_identifier_hash text,
    client_identifier_ciphertext text, client_identifier_iv text, is_renewal boolean default false
  );
  create index on policies (agency_id, issued_at) where status = 'issued';
`);
const AG = "ag-1", AG2 = "ag-2";
const seed = [
  { id: "issued-dec", agency_id: AG, user_id: PID, status: "issued", premium_amount: 2000, product_line: "Auto", bound_at: iso(2026, 10, 28), issued_at: iso(2026, 11, 3) },
  { id: "issued-nov", agency_id: AG, user_id: PID, status: "issued", premium_amount: 3000, product_line: "Auto", bound_at: iso(2026, 10, 2), issued_at: iso(2026, 10, 20) },
  { id: "bound-dec", agency_id: AG, user_id: PID, status: "bound", premium_amount: 1200, product_line: "Fire", bound_at: iso(2026, 11, 15), issued_at: null },
  { id: "bound-oct", agency_id: AG, user_id: PID, status: "bound", premium_amount: 400, product_line: "Fire", bound_at: iso(2026, 9, 1), issued_at: null },
  { id: "bound-aug", agency_id: AG, user_id: PID, status: "bound", premium_amount: 700, product_line: "Fire", bound_at: iso(2026, 7, 12), issued_at: null },
  { id: "quoted", agency_id: AG, user_id: PID, status: "quoted", premium_amount: 900, product_line: "Auto", bound_at: null, issued_at: null },
  { id: "other-agency", agency_id: AG2, user_id: OTHER, status: "bound", premium_amount: 5000, product_line: "Auto", bound_at: iso(2026, 11, 15), issued_at: null },
];
for (const r of seed) {
  await db.query(
    `insert into policies (id, agency_id, user_id, status, premium_amount, product_line, bound_at, written_at, logged_at, issued_at) values ($1,$2,$3,$4,$5,$6,$7,null,$7,$8)`,
    [r.id, r.agency_id, r.user_id, r.status, r.premium_amount, r.product_line, r.bound_at, r.issued_at]
  );
}
const cols = dl.DASHBOARD_ISSUED_POLICY_COLUMNS;
const feedFor = async () => {
  const { rows } = await db.query<any>(`select ${cols} from policies where agency_id = $1 and ${filterSql} order by id`, [AG]);
  return math.filterCommissionFeed(rows.map((r: any) => ({
    ...r, premium_amount: Number(r.premium_amount),
    ...Object.fromEntries(["logged_at", "written_at", "bound_at", "issued_at"].map((k) => [k, r[k] ? new Date(r[k]).toISOString() : null])),
  })), DEC, ASOF);
};
const before = await feedFor();
eq(before.map((r: any) => r.id), ["bound-aug", "bound-dec", "bound-oct", "issued-dec"], "query returns December's issue + every unissued bind; not November's issue, quotes, or another agency");
const b = run(before);
eq([r2(b.issuedComm), r2(b.pipelineComm), b.pendingApps, b.pendingExcludedApps], [200, 240, 2, 1], "Earned $200.00; Pending $240.00 ($1,200 Dec + $400 Oct carry-over, Fire x 15%) on 2 policies; Aug bind (>90d) excluded");

// Same write the status handler makes on bound -> issued (issued_at = now; bound_at kept).
await db.query(`update policies set status = 'issued', issued_at = $2 where id = $1`, ["bound-dec", iso(2026, 11, 16)]);
const after = await feedFor();
const a = run(after);
eq([r2(a.issuedComm), r2(a.pipelineComm), a.pendingApps, a.pendingExcludedApps], [380, 60, 1, 1], "after marking it Issued: Earned $380.00, Pending $60.00 on 1 policy, still 1 excluded");
eq(r2(a.issuedComm - b.issuedComm), r2(b.pipelineComm - a.pipelineComm), "exactly $180.00 left Pending and arrived in Earned");
eq(statement(after, a).total, 380, "Itemized Total Estimated Payout = $380.00");

await db.query(`update policies set status = 'bound', issued_at = null where id = $1`, ["bound-dec"]);
const back = run(await feedFor());
eq([r2(back.issuedComm), r2(back.pipelineComm)], [200, 240], "flipping it back to Bound (issued_at cleared) returns the $180.00 to Pending");
await db.close();

// -------------------------------------------------------------------------------------------------
console.log("\nNarrowed column projection covers every field the Earned and Pending paths read");
const colSet = new Set(cols.split(",").map((c: string) => c.trim()));
const cm = src("utils/commissionMath.ts");
const rowIface = /export interface CommissionPolicyRow \{([\s\S]*?)\n\}/.exec(cm)?.[1] ?? "";
const engineFields = [...rowIface.matchAll(/^\s+(\w+)\??:/gm)].map((m) => m[1]);
const ct = src("components/CommissionTab.tsx");
const tabFields = [...new Set([...ct.matchAll(/\bpol\.(\w+)/g)].map((m) => m[1]))];
const missing = [...new Set([...engineFields, ...tabFields])].filter((f) => !colSet.has(f));
ok(engineFields.length >= 9 && ["status", "issued_at", "bound_at", "written_at", "logged_at", "premium_amount", "product_line", "is_renewal", "user_id"].every((f) => engineFields.includes(f)),
  `engine row fields parsed: ${engineFields.join(", ")}`);
ok(tabFields.length > 5, `CommissionTab statement fields parsed: ${tabFields.join(", ")}`);
eq(missing, [], "every field read by the engine (Earned + Pending) and the Itemized Statement is in DASHBOARD_ISSUED_POLICY_COLUMNS");

// -------------------------------------------------------------------------------------------------
console.log("\nWhere Pending shows - and where it never does");
ok(/const pendingState = \(p: CommissionPolicyRow\) => commissionPendingState\(p, commissionMonth, asOf\)/.test(cm)
  && /const pending = aggregateCommissionMetrics\(\(policies \|\| \[\]\)\.filter\(\(p\) => pendingState\(p\) === "pending"\)/.test(cm)
  && /pendingExcludedApps: stale\.monthTotalApps/.test(cm), "engine buckets Pending (<= 90d) and excluded (> 90d) rows separately from the issued metrics");
ok(/const metrics = aggregateCommissionMetrics\(filterCommissionEligiblePolicies\(policies, commissionMonth\)/.test(cm), "tiers / accelerators / unlock still read issued rows only");
ok(/const totalTeamPipeline = teamCommissions \? producerTeam\.reduce/.test(ct) && /const ownerPipeline = teamCommissions \? leadershipTeam\.reduce/.test(ct), "Team Commissions: producer Pending KPI and owner Pending tracked separately");
ok(/\{pendingLabel\(totalTeamPendingApps\)\}/.test(ct) && /\{pendingLabel\(commissionData\.pendingApps \|\| 0\)\}/.test(ct), "Pending cards say how many policies are awaiting issue");
ok(/count > 0 \? <p[^>]*>\+ \{count\.toLocaleString\(\)\} older \(&gt;\{PENDING_MAX_AGE_DAYS\}d\) excluded<\/p> : null/.test(ct)
  && /\{pendingExcludedNote\(totalTeamPendingExcluded\)\}/.test(ct) && /\{pendingExcludedNote\(commissionData\.pendingExcludedApps \|\| 0\)\}/.test(ct),
  "'+ N older (>90d) excluded' subnote on both Pending cards, only when N > 0");
ok(/const totalTeamPendingExcluded = teamCommissions \? producerTeam\.reduce/.test(ct), "team subnote counts producers only (owner rows stay in the owner callout)");
ok(/comm\.pipelineComm/.test(ct), "each producer tile shows its own Pending");
ok(/const userPolicies = \(commissionPolicies \|\| \[\]\)\.filter\(\(p: any\) => \s*p\.user_id === activeUserId && isCommissionEligible\(p, viewedMonth\)/.test(ct), "Itemized Statement rows: issued in the View Month only");
ok(/\(commissionPolicies \|\| \[\]\)\.filter\(\(p: any\) => p\.user_id === memberId && isCommissionEligible\(p, viewedMonth\)\)/.test(ct), "Team Payroll PDF issued rows: issued in the View Month only");
ok(/pipelineComm: commissionData\?\.pipelineComm \|\| 0/.test(ct), "Statement PDF receives Pending for its Pipeline (Unissued) card");
const dash = src("components/DashboardTab.tsx");
ok(!/Number\(m\?\.total\)|Number\(commissionData\?\.total\)/.test(dash) && /Number\(m\?\.earnedTotal\)/.test(dash) && /Number\(commissionData\?\.earnedTotal\)/.test(dash),
  "Dashboard 'Earned month-to-date' card sums earnedTotal (issued + bonuses), never Pending");
ok(/ipsLicensing\.vulSplit \? commissionPolicies\.filter\(\(p\) => !isVariableUniversalLife/.test(page), "VUL stays out of comp-plan Pending when IPS pays it (same gate as Earned)");

{
  const sheet = pdf.buildCommissionStatementSheet({
    agencyName: "A", producerName: "P", location: "Main", month: "2026-12", planName: "Plan", tierLabel: "Tier 1 of 2", isLocked: false,
    rows: [{ issuedAt: iso(2026, 11, 3), policyId: "issued-dec", productLine: "Auto", status: "issued", premium: 2000, rateLabel: "10%", payout: 200 }],
    bonusTotal: 0, pipelineComm: 180, generatedAt: DEC,
  });
  const kpi = (label: string) => sheet.kpis.find((k: any) => k.label === label)?.value;
  eq([kpi("Total Estimated Payout"), kpi("Pipeline (Unissued)"), sheet.total.payout], ["$200.00", "$180.00", "$200.00"], "Statement PDF: Pending in its own card, Total Estimated Payout and the table total stay issued-only");
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
