// Dashboard load performance: migration 20261208000000 (indexes + one-time SELECT RLS) and the
// fetchDashboardData load path (lean boot columns, retry, partial-failure isolation, agency-scoped
// realtime channel). Replays the migration chain into PGlite with the live (Dec 8 2026 catalog)
// SELECT policies, then checks utils/dashboardLoad.ts and the call sites in app/dashboard/page.tsx.
import { register } from "node:module";
import { PGlite } from "@electric-sql/pglite";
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
const dl = await import(`${APP}/utils/dashboardLoad.ts`);

const read = (f: string) => fs.readFileSync(`${APP}/supabase/migrations/${f}`, "utf8").replace(/create extension if not exists pgcrypto;/gi, "");
const CHAIN = [
  "20261102000000_add_annual_business_plans.sql",
  "20261201000000_add_ips_and_life_billing.sql",
  "20261201010000_add_aec_v2_and_life_pif.sql",
];
const AFTER_PHASE3 = [
  "20261202000000_scope_ips_account_delete.sql",
  "20261203000000_remove_vul_from_ips.sql",
  "20261203010000_ips_revenue_commissions_roam.sql",
  "20261204000000_peer_logging_pivots_and_print.sql",
];
const M_NEW = read("20261208000000_optimize_activity_policy_loads.sql");

let pass = 0, fail = 0;
const ok = (cond: boolean, label: string, extra = "") => {
  if (cond) pass++; else fail++;
  console.log(`${cond ? "  PASS" : "  FAIL"}  ${label}${extra ? `  (${extra})` : ""}`);
};
const eq = (a: unknown, b: unknown, label: string) => {
  const A = JSON.stringify(a), B = JSON.stringify(b);
  ok(A === B, label, A === B ? "" : `got ${A}, want ${B}`);
};

// ---------------------------------------------------------------------------------------------------
const A = "a0000000-0000-0000-0000-000000000000", B = "b0000000-0000-0000-0000-000000000000";
const OFF_A = "a0ff0000-0000-0000-0000-000000000001", OFF_B = "b0ff0000-0000-0000-0000-000000000000";
const U = {
  ownerA: "a1000000-0000-0000-0000-000000000001",
  producerA: "a1000000-0000-0000-0000-000000000002",
  archivedA: "a1000000-0000-0000-0000-000000000003",
  ownerB: "b1000000-0000-0000-0000-000000000001",
  producerB: "b1000000-0000-0000-0000-000000000002",
  noProfile: "d1000000-0000-0000-0000-000000000001",
};
const LEGACY_SUFFIXES = ["lvl1_apps", "lvl1_life_cred", "lvl1_total_cred", "lvl2_apps", "lvl2_life_cred", "lvl2_total_cred", "lvl3_apps", "lvl3_life_cred", "lvl3_total_cred",
  "exotic_apps", "exotic_life_cred", "exotic_total_cred", "exotic_plus_apps", "exotic_plus_life_cred", "exotic_plus_total_cred"];

const db = new PGlite();
await db.exec(`
  create role authenticated; create role anon; create schema auth;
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
  -- Live indexes (catalog Dec 8 2026).
  create index idx_activities_agency_date on public.activities (agency_id, logged_at);
  create index idx_policies_agency_status on public.policies (agency_id, status);
  -- Live helper: SECURITY DEFINER and VOLATILE.
  create function public.get_my_agency_id() returns uuid language sql security definer as $$ select agency_id from public.profiles where id = auth.uid(); $$;
  insert into public.agencies(id, name) values ('${A}','Agency A'),('${B}','Agency B');
  insert into public.offices(id, agency_id, name) values ('${OFF_A}','${A}','A Main'),('${OFF_B}','${B}','B Main');
  insert into public.profiles(id, agency_id, office_id, role, is_archived, first_name, last_name) values
    ('${U.ownerA}','${A}','${OFF_A}','owner',false,'Olive','Owner'),
    ('${U.producerA}','${A}','${OFF_A}','producer',false,'Pat','Producer'),
    ('${U.archivedA}','${A}','${OFF_A}','producer',true,'Arch','Ived'),
    ('${U.ownerB}','${B}','${OFF_B}','owner',false,'Bea','OwnerB'),
    ('${U.producerB}','${B}','${OFF_B}','producer',false,'Bo','ProducerB');
`);
for (const f of CHAIN) await db.exec("begin;\n" + read(f) + "\ncommit;");
const { applyPhase3 } = await import("./phase3-prelude.mts");
await applyPhase3(db);
for (const f of AFTER_PHASE3) await db.exec("begin;\n" + read(f) + "\ncommit;");

// Live SELECT policies on activities / policies (created in the dashboard, never by a migration).
await db.exec(`
  alter table public.activities enable row level security;
  alter table public.policies enable row level security;
  create policy "Agency Isolation - Select Activities" on public.activities for select using (agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid()));
  create policy "Agency Isolation - Select Policies" on public.policies for select using (agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid()));
  create policy "Users can view agency policies" on public.policies for select using (agency_id = get_my_agency_id());
  grant usage on schema public, auth to authenticated, anon;
  grant select on all tables in schema public to authenticated, anon;
  grant execute on function auth.uid() to authenticated, anon;
`);

// ~1 year of rows: agency A is the busy tenant (Stoops-like share of the table).
await db.exec(`
  insert into public.activities(agency_id, user_id, office_id, activity_type, communication_method, logged_at)
  select case when g % 5 < 2 then '${A}'::uuid else '${B}'::uuid end,
         case when g % 5 < 2 then (case when g % 2 = 0 then '${U.ownerA}' else '${U.producerA}' end)::uuid else '${U.producerB}'::uuid end,
         case when g % 5 < 2 then '${OFF_A}'::uuid else '${OFF_B}'::uuid end,
         (array['touchpoint','quote','contact','pivot','inbound_call'])[1 + g % 5], case when g % 3 = 0 then 'text' end,
         timestamptz '2025-01-02' + (g % 700) * interval '1 day'
    from generate_series(1, 6000) g;
  insert into public.policies(agency_id, user_id, office_id, product_line, status, premium_amount, logged_at, issued_at)
  select case when g % 2 = 0 then '${A}'::uuid else '${B}'::uuid end,
         case when g % 2 = 0 then '${U.producerA}'::uuid else '${U.producerB}'::uuid end,
         case when g % 2 = 0 then '${OFF_A}'::uuid else '${OFF_B}'::uuid end,
         'Auto', (array['quoted','bound','issued'])[1 + g % 3], 1000,
         timestamptz '2025-01-02' + (g % 700) * interval '1 day',
         case when g % 3 = 2 then timestamptz '2025-01-05' + (g % 690) * interval '1 day' end
    from generate_series(1, 1500) g;
`);
await db.exec(`vacuum analyze public.activities`);
await db.exec(`vacuum analyze public.policies`);

async function as<T>(uid: string | null, fn: () => Promise<T>, role = "authenticated"): Promise<T> {
  await db.exec(`set role ${role}; select set_config('request.jwt.claim.sub', '${uid ?? ""}', false);`);
  try { return await fn(); } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`); }
}
const visibility = async () => {
  const out: Record<string, number[]> = {};
  for (const [name, uid] of Object.entries(U)) {
    out[name] = await as(uid, async () => [
      (await db.query<any>(`select count(*)::int n from public.activities`)).rows[0].n,
      (await db.query<any>(`select count(*)::int n from public.activities where agency_id = $1`, [B])).rows[0].n,
      (await db.query<any>(`select count(*)::int n from public.policies`)).rows[0].n,
      (await db.query<any>(`select count(*)::int n from public.policies where agency_id = $1`, [B])).rows[0].n,
    ]);
  }
  out.anon = await as(null, async () => [
    (await db.query<any>(`select count(*)::int n from public.activities`)).rows[0].n,
    (await db.query<any>(`select count(*)::int n from public.policies`)).rows[0].n,
  ], "anon");
  return out;
};
const plan = (sql: string, params: unknown[] = [], uid = U.ownerA) =>
  as(uid, async () => (await db.query<any>(`explain (costs off) ${sql}`, params)).rows.map((r: any) => r["QUERY PLAN"]).join("\n"));
const BOOT_ACT = `select user_id, activity_type, communication_method, logged_at from public.activities where agency_id = $1 and logged_at >= $2`;
const BOOT_POL = `select user_id, status, premium_amount, product_line, logged_at from public.policies where agency_id = $1 and logged_at >= $2`;
const ISSUED = `select id from public.policies where agency_id = $1 and status = 'issued' and issued_at >= $2 and issued_at < $3`;
const YTD_COUNT = `select count(*) from public.activities where agency_id = $1 and user_id = $2 and activity_type = 'touchpoint' and logged_at >= $3`;
const YTD = "2026-01-01T08:00:00Z";

// ===================================================================================================
console.log("\nBefore 20261208000000 (live catalog)");
const visBefore = await visibility();
eq(visBefore.ownerA.slice(0, 2), [2400, 0], "agency A owner reads agency A's 2,400 activities and 0 of agency B's");
const polPlanBefore = await plan(BOOT_POL, [A, YTD]);
ok(/get_my_agency_id\(\)/.test(polPlanBefore), "negative control: the duplicate policies SELECT policy calls VOLATILE get_my_agency_id() per row", polPlanBefore.split("\n").find((l) => l.includes("get_my_agency_id"))?.trim());
ok(!/idx_policies_agency_logged/.test(polPlanBefore), "negative control: no (agency_id, logged_at) index on policies yet");

// ===================================================================================================
console.log("\nMigration 20261208000000");
const snapshot = async () => (await db.query<{ s: string }>(`
  select string_agg(x, E'\\n' order by x) s from (
    select 'pol '||tablename||'.'||policyname||' '||permissive||' '||cmd||' '||roles::text||' '||coalesce(qual,'')||' '||coalesce(with_check,'') x from pg_policies where schemaname='public'
    union all select 'idx '||indexname||' '||indexdef from pg_indexes where schemaname='public'
    union all select 'fn '||p.proname||'('||pg_get_function_identity_arguments(p.oid)||') '||p.provolatile::text||' '||md5(p.prosrc) from pg_proc p where p.pronamespace='public'::regnamespace) t`)).rows[0].s;
await db.exec("begin;\n" + M_NEW + "\ncommit;");
const snap1 = await snapshot();
await db.exec("begin;\n" + M_NEW + "\ncommit;");
ok(snap1 === (await snapshot()), "applies twice; policies, indexes and functions identical after the 2nd pass");

const idx = async (name: string) => (await db.query<any>(`select indexdef from pg_indexes where schemaname='public' and indexname=$1`, [name])).rows[0]?.indexdef ?? null;
eq(await idx("idx_activities_agency_logged_cover"), "CREATE INDEX idx_activities_agency_logged_cover ON public.activities USING btree (agency_id, logged_at) INCLUDE (user_id, activity_type, communication_method, office_id)", "activities (agency_id, logged_at) INCLUDE the boot / Custom Target columns");
eq(await idx("idx_activities_agency_user_type_logged"), "CREATE INDEX idx_activities_agency_user_type_logged ON public.activities USING btree (agency_id, user_id, activity_type, logged_at)", "activities (agency_id, user_id, activity_type, logged_at)");
eq(await idx("idx_policies_agency_logged"), "CREATE INDEX idx_policies_agency_logged ON public.policies USING btree (agency_id, logged_at)", "policies (agency_id, logged_at)");
eq(await idx("idx_policies_agency_issued"), "CREATE INDEX idx_policies_agency_issued ON public.policies USING btree (agency_id, issued_at) WHERE (status = 'issued'::text)", "policies (agency_id, issued_at) WHERE status = 'issued'");
ok((await idx("idx_activities_agency_date")) !== null && (await idx("idx_policies_agency_status")) !== null, "existing indexes are left in place");

const selects = (await db.query<any>(`select tablename, policyname, roles::text r, qual from pg_policies where schemaname='public' and tablename in ('activities','policies') and cmd='SELECT' order by 1, 2`)).rows;
eq(selects.map((s: any) => `${s.tablename}.${s.policyname} ${s.r}`), ["activities.activities_select_agency_member {authenticated}", "policies.policies_select_agency_member {authenticated}"],
  "exactly one SELECT policy per table, for authenticated (legacy + duplicate dropped)");
ok(selects.every((s: any) => /\(\s*SELECT current_profile_agency_id\(\)/.test(s.qual)), "both use agency_id = (SELECT current_profile_agency_id())", selects.map((s: any) => s.qual).join(" | "));
eq((await db.query<any>(`select provolatile v from pg_proc where proname='get_my_agency_id'`)).rows[0].v, "s", "get_my_agency_id() is STABLE");

console.log("\nIsolation is unchanged");
const visAfter = await visibility();
eq(visAfter, visBefore, "every user (owner/producer/archived of A, owner/producer of B, no profile, anon) reads exactly the same rows as before");
eq([visAfter.ownerB[0], visAfter.ownerB[1], visAfter.producerA[3]], [3600, 3600, 0], "agency B reads its own 3,600 activities; agency A reads 0 of B's policies");
eq([visAfter.noProfile, visAfter.anon], [[0, 0, 0, 0], [0, 0]], "a signed-in user with no profile and anon read nothing");

console.log("\nPlans (as authenticated)");
const actPlan = await plan(BOOT_ACT, [A, YTD]);
const polPlan = await plan(BOOT_POL, [A, YTD]);
ok(/InitPlan/.test(actPlan) && /InitPlan/.test(polPlan), "the RLS check is a one-time InitPlan on both boot reads");
ok(!/get_my_agency_id|SubPlan/.test(actPlan + polPlan), "no per-row function call or SubPlan left in either plan");
await db.exec("set enable_seqscan = off");
const usable = async (sql: string, params: unknown[], index: string) => {
  const p = await plan(sql, params);
  if (!p.includes(index)) console.log(p.split("\n").map((l) => `        ${l}`).join("\n"));
  return p.includes(index);
};
ok(await usable(BOOT_ACT, [A, YTD], "Index Only Scan using idx_activities_agency_logged_cover"), "boot activities read: index-only scan on the covering index");
ok(await usable(BOOT_POL, [A, YTD], "idx_policies_agency_logged"), "boot policies read: (agency_id, logged_at) index");
ok(await usable(ISSUED, [A, "2026-12-01", "2027-01-01"], "idx_policies_agency_issued"), "issued-this-month read: partial issued_at index");
ok(await usable(YTD_COUNT, [A, U.producerA, YTD], "idx_activities_agency_user_type_logged"), "per-producer YTD count: (agency_id, user_id, activity_type, logged_at) index");
await db.exec("reset enable_seqscan");

// ===================================================================================================
console.log("\nutils/dashboardLoad.ts");
eq([
  dl.isTransientLoadError({ code: "57014", message: "canceling statement due to statement timeout" }),
  dl.isTransientLoadError({ code: "PGRST003", message: "Timed out acquiring connection from connection pool." }),
  dl.isTransientLoadError({ message: "TypeError: Failed to fetch" }),
  dl.isTransientLoadError({ code: "", message: "fetch failed" }),
  dl.isTransientLoadError({ status: 503, message: "Service Unavailable" }),
], [true, true, true, true, true], "transient: statement timeout, pool timeout, dropped connection, 5xx");
eq([
  dl.isTransientLoadError({ code: "42501", message: "permission denied for table activities" }),
  dl.isTransientLoadError({ code: "42703", message: "column activities.nope does not exist" }),
  dl.isTransientLoadError(null),
], [false, false, false], "not transient: RLS / bad column / no error");

const scripted = (results: any[]) => { let i = 0; const run = () => Promise.resolve(results[Math.min(i++, results.length - 1)]); return { run, calls: () => i }; };
let s = scripted([{ data: null, error: { code: "57014", message: "statement timeout" } }, { data: [1, 2], error: null }]);
let r: any = await dl.loadWithRetry(s.run, { delayMs: 1 });
eq([r.data, r.error, s.calls()], [[1, 2], null, 2], "a statement timeout is retried once and the retry's rows are used");
s = scripted([{ data: null, error: { code: "42501", message: "denied" } }, { data: [1], error: null }]);
r = await dl.loadWithRetry(s.run, { delayMs: 1 });
eq([r.error?.code, s.calls()], ["42501", 1], "an RLS error is not retried");
s = scripted([{ data: null, error: { code: "57014", message: "statement timeout" } }]);
r = await dl.loadWithRetry(s.run, { delayMs: 1 });
eq([r.error?.code, s.calls()], ["57014", 2], "a persistent timeout gives up after one retry and reports the error");

const prev = { monthTouches: 40, monthQuotes: 9, monthPremium: 12000, monthBound: 6 };
const next = { monthTouches: 0, monthQuotes: 0, monthPremium: 15000, monthBound: 8 };
const keys = ["monthTouches", "monthQuotes"];
eq(dl.mergePartialLoad(prev, next, keys, { activities: true, policies: false }), { monthTouches: 40, monthQuotes: 9, monthPremium: 15000, monthBound: 8 },
  "activities failed: premium/apps update, activity counters keep their last good values");
eq(dl.mergePartialLoad(prev, { ...next, monthTouches: 44, monthQuotes: 10 }, keys, { activities: false, policies: true }), { monthTouches: 44, monthQuotes: 10, monthPremium: 12000, monthBound: 6 },
  "policies failed: activity counters update, premium/apps keep their last good values");
eq(dl.mergePartialLoad(prev, next, keys, { activities: true, policies: true }), prev, "both failed: nothing is zeroed");
eq(dl.mergePartialLoad(prev, next, keys, { activities: false, policies: false }), next, "both loaded: the new numbers replace the old");

let inFlight = 0, peak = 0;
const mapped = await dl.mapWithConcurrency([5, 1, 4, 2, 3, 0], 2, async (n) => {
  inFlight++; peak = Math.max(peak, inFlight);
  await new Promise((res) => setTimeout(res, n));
  inFlight--;
  return n * 10;
});
eq([mapped, peak], [[50, 10, 40, 20, 30, 0], 2], "mapWithConcurrency keeps input order and never exceeds the limit");
eq(await dl.mapWithConcurrency([], 3, async (n: number) => n), [], "mapWithConcurrency on an empty list resolves to []");

// ===================================================================================================
console.log("\napp/dashboard/page.tsx load path");
const page = fs.readFileSync(`${APP}/app/dashboard/page.tsx`, "utf8");
const between = (start: string, end: string) => {
  const i = page.indexOf(start), j = page.indexOf(end, i + start.length);
  if (i < 0 || j < 0) throw new Error(`markers not found: ${start} .. ${end}`);
  return page.slice(i, j);
};
const fetchBody = between("const fetchDashboardData = async", "const addManualBonus = async");
const actLoop = between("activities?.forEach(act => {", "policies?.forEach(pol => {");
const polLoop = between("policies?.forEach(pol => {", "// Fold in the onboarding");
const whatIf = between("monthPolicies.forEach((pol: any) => {", "const dynamicAvgPremiumPerApp");
const fieldsOf = (src: string, v: string) => [...new Set([...src.matchAll(new RegExp(`\\b${v}\\.(\\w+)`, "g"))].map((m) => m[1]))].sort();
const cols = (c: string) => c.split(",").map((x) => x.trim());
const statKeys = (src: string, obj: string) => [...new Set([...src.matchAll(new RegExp(`\\b${obj}\\.(\\w+)(?:\\+\\+|\\s*\\+=)`, "g"))].map((m) => m[1]))].sort();

const actFields = fieldsOf(actLoop, "act");
ok(actFields.every((f) => cols(dl.DASHBOARD_ACTIVITY_COLUMNS).includes(f)), "boot activities columns cover every field the Scoreboard loop reads", actFields.join(", "));
const polFields = [...new Set([...fieldsOf(polLoop, "pol"), ...fieldsOf(whatIf, "pol"), "bound_at", "written_at", "logged_at"])].sort();
ok(polFields.every((f) => cols(dl.DASHBOARD_POLICY_COLUMNS).includes(f)), "boot policies columns cover the Scoreboard loop, monthPolicies (What-If) and the production anchor date", polFields.join(", "));
ok(!/client_identifier|pivoted_to_line/.test(dl.DASHBOARD_ACTIVITY_COLUMNS + dl.DASHBOARD_POLICY_COLUMNS), "no E2EE identifier / pivot ledger columns in the boot feed");
ok(cols(dl.DASHBOARD_ISSUED_POLICY_COLUMNS).includes("client_identifier_ciphertext") && cols(dl.DASHBOARD_ISSUED_POLICY_COLUMNS).includes("id"), "the issued-this-month commission feed keeps id + identifiers for CommissionTab's statement");
eq(statKeys(actLoop, "tempStats"), [...dl.ACTIVITY_STAT_KEYS].sort(), "ACTIVITY_STAT_KEYS is exactly the set of counters the activities loop writes");
ok(statKeys(polLoop, "tempStats").every((k) => !(dl.ACTIVITY_STAT_KEYS as readonly string[]).includes(k)), "no policy-derived counter is treated as activity-derived");
eq(statKeys(actLoop, "tempAgencyStats"), [...dl.AGENCY_ACTIVITY_STAT_KEYS].sort(), "AGENCY_ACTIVITY_STAT_KEYS matches the activities loop's agency counters");
ok(/Promise\.all\(\[\s*loadWithRetry<any\[\]>\(loadActivities\),\s*loadWithRetry<any\[\]>\(loadPolicies\),\s*loadWithRetry<any\[\]>\(loadIssued\),\s*loadWithRetry<any\[\]>\(loadBonuses\)/.test(fetchBody), "the four boot loads run in parallel, each with retry");
ok(!/await\s+(actQuery|polQuery|commissionQuery|bonusQuery)\b/.test(fetchBody), "no serial awaits left in fetchDashboardData");
const guardAt = fetchBody.indexOf("if (fetchSeq !== dashboardFetchSeqRef.current) return;");
const firstSet = fetchBody.search(/\bset(Stats|AgencyStats|ChartData|MonthPolicies|CommissionPolicies|ManualBonuses)\(/);
ok(guardAt > 0 && guardAt < firstSet, "a superseded run returns before setting any state");
ok(/setStats\(prev => mergePartialLoad\(prev, tempStats, ACTIVITY_STAT_KEYS, failed\)\)/.test(fetchBody) && /setAgencyStats\(prev => mergePartialLoad/.test(fetchBody), "stats / agencyStats merge partial failures instead of zeroing");
ok(/if \(!policiesError\) setMonthPolicies/.test(fetchBody) && /if \(!issuedError\) setCommissionPolicies/.test(fetchBody) && /if \(!bonusesError\)/.test(fetchBody), "a failed policies / issued / bonuses load keeps the last good rows");
ok(/fetchDashboardData\(selectedProducer, profile\.agency_id, agencySettings, \{ reuseRecent: true \}\)/.test(page), "the boot/filter effect shares an in-flight load instead of re-reading the year twice");
ok(/const agencyId = profile\.agency_id;/.test(page) && /table: 'policies', filter: `agency_id=eq\.\$\{agencyId\}`/.test(page), "realtime channel is filtered to the viewer's agency");
const overview = between("const fetchAgencyOverview = async", "const fetchCustomTargets = async");
ok(/if \(activitiesError\)[^\n]*\n\s*else setAgencyActivities/.test(overview) && /if \(policiesError\)[^\n]*\n\s*else setAgencyPolicies/.test(overview), "Agency MTD / Weekly Rank keep their last good rows on a failed load");
ok(/if \(targets === null \|\| targets\.length > 0\) await fetchCustomTargetProgressData/.test(page), "Custom Target progress (two YTD scans) only loads when the agency has a target");

const layout = fs.readFileSync(`${APP}/app/dashboard/layout.tsx`, "utf8");
eq((layout.match(/[^`]\{children\}[^`]/g) ?? []).length, 1, "dashboard layout renders {children} at one tree position (shell arriving no longer remounts the page and re-runs its boot)");
ok(!/if \(!isShellRoute \|\| !shellData\) \{\s*return/.test(layout), "no early-return branch that moves {children} out of the shell tree");

const profileGate = between("const fetchProfile = (", "const loadProfile = async");
ok(/current\?\.userId === userId\) return current\.promise/.test(profileGate) && /profileBootRef\.current = \{ userId, promise \}/.test(profileGate),
  "fetchProfile reuses the boot already running/finished for the same user (SIGNED_IN on tab focus no longer re-boots)");
ok(/event === 'SIGNED_OUT'\) \{\s*profileBootRef\.current = null;/.test(page), "signing out clears the profile boot guard");
ok(/fetchProfile error', error\);\s*profileBootRef\.current = null;/.test(page) && /fetchProfile\(session\.user\?\.id, \{ force: true \}\)/.test(page), "a failed profile load can be retried (guard cleared, Try Again forces)");
const pipelineBody = between("const fetchPipeline = async", "const fetchLedgerData = async");
ok(/opts\?\.reuseRecent && recent && recent\.key === loadKey/.test(pipelineBody) && /if \(fetchSeq !== pipelineFetchSeqRef\.current\) return;/.test(pipelineBody), "fetchPipeline dedupes identical boot loads and drops superseded responses");
eq((page.match(/fetchPipeline\(selectedProducer, profile\.agency_id, \{ reuseRecent: true \}\)/g) ?? []).length, 2, "both boot effects (filters, tab switch) share a recent pipeline load");
ok(/mapWithConcurrency\(team, 2,/.test(page) && !/Promise\.all\(team\.map\(async \(m\) => \{\s*const \[touches, contacts\]/.test(page), "YTD per-producer counts are throttled instead of bursting the PostgREST pool");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
