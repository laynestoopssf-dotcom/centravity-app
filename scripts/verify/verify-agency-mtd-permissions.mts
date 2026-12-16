// Agency MTD / Weekly Rank / Life Module for roles an owner grants them to (custom_roles permissions).
// Root cause covered here: the agency-wide feed behind those tabs (fetchAgencyOverview) only ever
// loaded for owner/admin/manager, so a granted producer opened the tab onto $0. Replays the migration
// chain into PGlite with the live SELECT RLS (20261208000000) and runs utils/agencyFeed.ts's real
// loadAgencyFeed through a PostgREST-shaped client, as each role:
//   - permission matrix (agencyFeedScope mirrors the page's canViewAgencyMtd / WeeklyRank / Life gates)
//   - a granted producer's MTD / weekly / Life totals equal the owner's, are non-zero and multi-producer
//   - the producer's rows carry no row ids, E2EE client identifiers or notes; payroll is never read
//   - permission OFF / bookkeeper / service: no query at all; cross-agency reads return nothing
//   - every field the tabs aggregate is in the aggregate column list; page wiring guards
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
const feed = await import(`${APP}/utils/agencyFeed.ts`);
const page = fs.readFileSync(`${APP}/app/dashboard/page.tsx`, "utf8");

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
  "20261208000000_optimize_activity_policy_loads.sql",
];

let pass = 0, fail = 0;
const ok = (cond: boolean, label: string, extra = "") => {
  if (cond) pass++; else fail++;
  console.log(`${cond ? "  PASS" : "  FAIL"}  ${label}${extra ? `  (${extra})` : ""}`);
};
const eq = (a: unknown, b: unknown, label: string) => {
  const A = JSON.stringify(a), B = JSON.stringify(b);
  ok(A === B, label, A === B ? "" : `got ${A}, want ${B}`);
};
const cols = (c: string) => c.split(",").map((x) => x.trim());
const between = (src: string, a: string, b: string) => {
  const i = src.indexOf(a), j = src.indexOf(b, i + a.length);
  return i >= 0 && j > i ? src.slice(i, j) : "";
};

// ---------------------------------------------------------------------------------------------------
console.log("\nPermission matrix (agencyFeedScope)");
const P = (o: Record<string, boolean>) => o;
const scopeCases: [string, string, Record<string, boolean> | undefined, string | null][] = [
  ["owner", "owner", undefined, "full"],
  ["admin", "admin", undefined, "full"],
  ["manager (even with every view toggle off)", "manager", P({ view_agency_dash: false, view_agency_mtd: false, view_weekly_rank: false, view_life_module: false }), "full"],
  ["producer, default (no custom role row)", "producer", undefined, null],
  ["producer, all toggles OFF", "producer", P({ view_agency_dash: false, view_agency_mtd: false, view_weekly_rank: false, view_life_module: false }), null],
  ["producer, Agency MTD ON", "producer", P({ view_agency_dash: false, view_agency_mtd: true, view_weekly_rank: false, view_life_module: false }), "aggregate"],
  ["producer, Weekly Rank ON only", "producer", P({ view_agency_mtd: false, view_weekly_rank: true, view_life_module: false }), "aggregate"],
  ["producer, Life Module ON only", "producer", P({ view_agency_mtd: false, view_weekly_rank: false, view_life_module: true }), "aggregate"],
  ["producer, Agency Scoreboard ON (tabs fall back to it)", "producer", P({ view_agency_dash: true }), "aggregate"],
  ["producer, Scoreboard ON but all three tabs explicitly OFF", "producer", P({ view_agency_dash: true, view_agency_mtd: false, view_weekly_rank: false, view_life_module: false }), null],
  ["service, Agency MTD ON", "service", P({ view_agency_mtd: true }), "aggregate"],
  ["custom role 'senior_producer', Agency MTD ON", "senior_producer", P({ view_agency_mtd: true }), "aggregate"],
  ["bookkeeper, even with Agency MTD ON (tabs are hidden for bookkeepers)", "bookkeeper", P({ view_agency_mtd: true }), null],
  ["no role", "", P({ view_agency_mtd: true }), null],
];
for (const [label, role, perms, want] of scopeCases) eq(feed.agencyFeedScope(role, perms), want, label);

// Tab gates in page.tsx resolve the same chain this helper does.
ok(/const canViewAgencyMtd = userRoleConfig\?\.permissions\?\.view_agency_mtd \?\? canViewAgencyDash;/.test(page)
  && /const canViewWeeklyRank = userRoleConfig\?\.permissions\?\.view_weekly_rank \?\? canViewAgencyDash;/.test(page)
  && /const canViewLifeModule = userRoleConfig\?\.permissions\?\.view_life_module \?\? canViewAgencyDash;/.test(page),
  "page tab gates use the same permission ?? view_agency_dash fallback");

// ---------------------------------------------------------------------------------------------------
console.log("\nAggregate column list");
const AGG_POL = cols(feed.AGENCY_FEED_POLICY_COLUMNS), AGG_ACT = cols(feed.AGENCY_FEED_ACTIVITY_COLUMNS);
const FORBIDDEN = /^(id|notes|logged_by|client_|customer|.*(identifier|commission|salary|comp_plan|bonus|ssn|dob|email|phone|address).*)/;
ok(AGG_POL.every((c) => !FORBIDDEN.test(c)) && AGG_ACT.every((c) => !FORBIDDEN.test(c)), "no row id, client identifier, note or payroll column", [...AGG_POL, ...AGG_ACT].join(", "));
eq(feed.agencyFeedColumns("full"), { activities: feed.AGENCY_FEED_ACTIVITY_COLUMNS, policies: feed.AGENCY_FEED_FULL_POLICY_COLUMNS }, "manager-level roles get the full-row policy list (Life pipeline, Conversion Metrics)");
ok(AGG_POL.every((c) => cols(feed.AGENCY_FEED_FULL_POLICY_COLUMNS).includes(c)) && ["id", "client_identifier_hash", "client_identifier_ciphertext", "client_identifier_iv"].every((c) => cols(feed.AGENCY_FEED_FULL_POLICY_COLUMNS).includes(c)), "full policy list = aggregate list + row id + client identifier (Conversion Metrics de-dupe, Life pipeline names)");

// Every field the three tabs (and the memos they share) read off a feed row is in the aggregate list.
const fieldsOf = (src: string, v: string) => [...new Set([...src.matchAll(new RegExp(`\\b${v}\\.(\\w+)`, "g"))].map((m) => m[1]))];
const memo = (name: string, end: string) => between(page, `const ${name} = useMemo(`, end);
const weeklySrc = memo("weeklyOverviewData", "const agencyOverviewData = useMemo(");
const agencySrc = memo("agencyOverviewData", "// Dynamic per-app dollar value");
const lifeSrc = between(page, "const lifeOverviewData = useMemo(", "const pendingSource");
const filteredActSrc = memo("filteredActivities", "const filteredPolicies = useMemo(");
const filteredPolSrc = memo("filteredPolicies", "// AGENCY EFFECTIVE RATE ENGINE");
const ratesSrc = between(page, "// AGENCY EFFECTIVE RATE ENGINE", "// With the variable-products license on");
ok([weeklySrc, agencySrc, lifeSrc, filteredActSrc, filteredPolSrc, ratesSrc].every((s) => s.length > 200), "located the Weekly Rank / Agency MTD / Life / filter / effective-rate memos");
const polFields = [...new Set([...fieldsOf(weeklySrc, "pol"), ...fieldsOf(agencySrc, "pol"), ...fieldsOf(lifeSrc, "pol"), ...fieldsOf(filteredPolSrc, "p"), ...fieldsOf(ratesSrc, "pol")])]
  .filter((f) => f !== "effectiveDate").sort();
const actFields = [...new Set([...fieldsOf(weeklySrc, "act"), ...fieldsOf(agencySrc, "act"), ...fieldsOf(filteredActSrc, "a")])].sort();
ok(polFields.length >= 6 && polFields.every((f) => AGG_POL.includes(f)), "aggregate policy columns cover every field the tabs read", polFields.join(", "));
ok(actFields.length >= 3 && actFields.every((f) => AGG_ACT.includes(f)), "aggregate activity columns cover every field the tabs read", actFields.join(", "));

// ---------------------------------------------------------------------------------------------------
const A = "a0000000-0000-0000-0000-00000000000a", B = "b0000000-0000-0000-0000-00000000000b";
const OFF_A1 = "a0ff0000-0000-0000-0000-000000000001", OFF_A2 = "a0ff0000-0000-0000-0000-000000000002", OFF_B = "b0ff0000-0000-0000-0000-000000000001";
const U = {
  ownerA: "a1000000-0000-0000-0000-000000000001",
  managerA: "a1000000-0000-0000-0000-000000000002",
  prodA1: "a1000000-0000-0000-0000-000000000003",
  prodA2: "a1000000-0000-0000-0000-000000000004",
  serviceA: "a1000000-0000-0000-0000-000000000005",
  bookA: "a1000000-0000-0000-0000-000000000006",
  ownerB: "b1000000-0000-0000-0000-000000000001",
  prodB: "b1000000-0000-0000-0000-000000000002",
};
const LEGACY_SUFFIXES = ["lvl1_apps", "lvl1_life_cred", "lvl1_total_cred", "lvl2_apps", "lvl2_life_cred", "lvl2_total_cred", "lvl3_apps", "lvl3_life_cred", "lvl3_total_cred",
  "exotic_apps", "exotic_life_cred", "exotic_total_cred", "exotic_plus_apps", "exotic_plus_life_cred", "exotic_plus_total_cred"];
const SYSTEM_PERMS = (on: boolean) => ({ view_agency_dash: false, view_weekly_rank: on, view_agency_mtd: on, view_life_module: on, view_team_comm: false, view_reports: false, edit_historical: false, delete_records: false, manage_settings: false, manage_coaching: false });
const rolesJson = (producerOn: boolean) => JSON.stringify([
  { id: "owner", name: "Owner", isSystem: true, permissions: { view_agency_dash: true, view_agency_mtd: true, view_weekly_rank: true, view_life_module: true, view_team_comm: true } },
  { id: "manager", name: "Manager", isSystem: true, permissions: { view_agency_dash: true, view_agency_mtd: true, view_weekly_rank: true, view_life_module: true, view_team_comm: true } },
  { id: "producer", name: "Producer", isSystem: true, permissions: SYSTEM_PERMS(producerOn) },
  { id: "service", name: "Service", isSystem: true, permissions: SYSTEM_PERMS(false) },
  { id: "bookkeeper", name: "Bookkeeper", isSystem: true, permissions: { ...SYSTEM_PERMS(false), view_team_comm: true } },
]);

const db = new PGlite();
await db.exec(`
  create role authenticated; create role anon; create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create table public.agencies(id uuid primary key, name text, custom_roles jsonb default '[]', custom_product_lines jsonb, current_vc_rate numeric default 0,
    target_vc_active boolean default false, target_legacy_active boolean default false, owner_visible_on_leaderboards boolean default false,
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
  create table public.profiles(id uuid primary key, agency_id uuid references public.agencies(id), office_id uuid, role text, is_archived boolean default false, first_name text, last_name text, monthly_target_bound integer default 0, monthly_base_salary numeric default 0);
  create table public.policies(id uuid primary key default gen_random_uuid(), agency_id uuid, user_id uuid, office_id uuid, product_line text not null, status text, premium_amount numeric,
    payment_cycle text not null default 'monthly', issued_at timestamptz, written_at timestamptz, bound_at timestamptz, is_renewal boolean default false, notes text, logged_at timestamptz default now(),
    contact_method text);
  create table public.activities(id uuid primary key default gen_random_uuid(), agency_id uuid, user_id uuid, office_id uuid, activity_type text, communication_method text,
    pivoted_to_line text, client_identifier_hash text, client_identifier_ciphertext text, client_identifier_iv text, notes text, logged_at timestamptz default now());
  create function public.get_my_agency_id() returns uuid language sql security definer as $$ select agency_id from public.profiles where id = auth.uid(); $$;
  insert into public.agencies(id, name, custom_roles) values ('${A}','Agency A','${rolesJson(true)}'),('${B}','Agency B','${rolesJson(true)}');
  insert into public.offices(id, agency_id, name) values ('${OFF_A1}','${A}','A North'),('${OFF_A2}','${A}','A South'),('${OFF_B}','${B}','B Main');
  insert into public.profiles(id, agency_id, office_id, role, first_name, last_name, monthly_base_salary) values
    ('${U.ownerA}','${A}','${OFF_A1}','owner','Olive','Owner',0),
    ('${U.managerA}','${A}','${OFF_A1}','manager','Max','Manager',4000),
    ('${U.prodA1}','${A}','${OFF_A1}','producer','Pat','North',3200),
    ('${U.prodA2}','${A}','${OFF_A2}','producer','Quinn','South',3100),
    ('${U.serviceA}','${A}','${OFF_A2}','service','Sam','Service',2800),
    ('${U.bookA}','${A}','${OFF_A1}','bookkeeper','Bea','Books',0),
    ('${U.ownerB}','${B}','${OFF_B}','owner','Ola','OwnerB',0),
    ('${U.prodB}','${B}','${OFF_B}','producer','Bo','ProducerB',3000);
`);
for (const f of CHAIN) await db.exec("begin;\n" + read(f) + "\ncommit;");
const { applyPhase3 } = await import("./phase3-prelude.mts");
await applyPhase3(db);
await db.exec(`alter table public.policies add column if not exists client_identifier_hash text, add column if not exists client_identifier_ciphertext text, add column if not exists client_identifier_iv text;`);
for (const f of AFTER_PHASE3) await db.exec("begin;\n" + read(f) + "\ncommit;");
await db.exec(`
  alter table public.activities enable row level security;
  alter table public.policies enable row level security;
  grant usage on schema public, auth to authenticated, anon;
  grant select on all tables in schema public to authenticated, anon;
  grant execute on function auth.uid() to authenticated, anon;
`);
const liveSelects = (await db.query<any>(`select tablename||'.'||policyname p from pg_policies where schemaname='public' and tablename in ('activities','policies') and cmd='SELECT' order by 1`)).rows.map((r: any) => r.p);
eq(liveSelects, ["activities.activities_select_agency_member", "policies.policies_select_agency_member"], "live SELECT RLS (20261208000000) in place");

// Agency A: Nov + Dec 2026 production for the owner, both producers and the service rep across two
// offices and every parent line; quotes, not-taken and renewals mixed in. Agency B: its own rows.
await db.exec(`
  insert into public.policies(agency_id, user_id, office_id, product_line, status, premium_amount, logged_at, written_at, bound_at, issued_at, is_renewal, notes, client_identifier_hash, client_identifier_ciphertext, client_identifier_iv)
  select '${A}'::uuid, u.id, u.office_id,
         (array['Auto','Homeowners','Life','Health','Commercial','Raw New Auto'])[1 + g % 6],
         (array['bound','issued','quoted','bound','not_taken','issued','quoted'])[1 + g % 7],
         400 + (g * 37) % 2600,
         d - interval '3 days', d - interval '3 days',
         case when (array['bound','issued','quoted','bound','not_taken','issued','quoted'])[1 + g % 7] in ('bound','issued','not_taken') then d end,
         case when (array['bound','issued','quoted','bound','not_taken','issued','quoted'])[1 + g % 7] = 'issued' then d + interval '2 days' end,
         g % 11 = 0, 'call notes ' || g, 'hash-' || g, 'ciphertext-' || g, 'iv-' || g
    from generate_series(1, 360) g
    cross join lateral (select timestamptz '2026-11-03 17:00:00+00' + ((g * 7) % 50) * interval '1 day' + (g % 9) * interval '1 hour' as d) dd
    join lateral (select id, office_id from public.profiles where agency_id = '${A}' and role in ('owner','producer','service') order by id offset (g % 4) limit 1) u on true;
  insert into public.activities(agency_id, user_id, office_id, activity_type, communication_method, logged_at, notes, client_identifier_ciphertext)
  select '${A}'::uuid, u.id, u.office_id,
         (array['touchpoint','quote','contact','pivot','inbound_call','complex_res','touchpoint'])[1 + g % 7], case when g % 3 = 0 then 'text' else 'call' end,
         timestamptz '2026-11-02 16:00:00+00' + ((g * 5) % 56) * interval '1 day' + (g % 8) * interval '1 hour', 'activity note', 'act-cipher-' || g
    from generate_series(1, 1400) g
    join lateral (select id, office_id from public.profiles where agency_id = '${A}' and role in ('owner','producer','service') order by id offset (g % 4) limit 1) u on true;
  insert into public.policies(agency_id, user_id, office_id, product_line, status, premium_amount, logged_at, written_at, bound_at, client_identifier_ciphertext)
  select '${B}'::uuid, '${U.prodB}'::uuid, '${OFF_B}'::uuid, 'Auto', 'bound', 999, d, d, d, 'b-cipher-' || g
    from generate_series(1, 80) g cross join lateral (select timestamptz '2026-12-01 18:00:00+00' + (g % 20) * interval '1 day' as d) dd;
  insert into public.activities(agency_id, user_id, office_id, activity_type, logged_at)
  select '${B}'::uuid, '${U.prodB}'::uuid, '${OFF_B}'::uuid, 'touchpoint', timestamptz '2026-12-01 18:00:00+00' + (g % 20) * interval '1 day' from generate_series(1, 200) g;
`);

// PostgREST-shaped client over PGlite: each request runs as the signed-in user in its own transaction.
type Req = { table: string; columns: string; filters: [string, string, unknown][]; limit?: number };
function clientAs(uid: string | null, role = "authenticated") {
  const log: Req[] = [];
  const client = {
    log,
    from(table: string) {
      const req: Req = { table, columns: "*", filters: [] };
      const run = async () => {
        log.push(req);
        const params: unknown[] = [];
        const where = req.filters.map(([op, col, v]) => { params.push(v); return `${col} ${op} $${params.length}`; });
        const sql = `select ${req.columns} from public.${req.table}${where.length ? ` where ${where.join(" and ")}` : ""}${req.limit ? ` limit ${req.limit}` : ""}`;
        try {
          const rows = await db.transaction(async (tx) => {
            await tx.exec(`set local role ${role}; select set_config('request.jwt.claim.sub', '${uid ?? ""}', true);`);
            return (await tx.query<any>(sql, params)).rows;
          });
          return { data: rows, error: null };
        } catch (e: any) {
          return { data: null, error: { code: e.code, message: e.message } };
        }
      };
      const b: any = {
        select(c: string) { req.columns = c; return b; },
        eq(c: string, v: unknown) { req.filters.push(["=", c, v]); return b; },
        gte(c: string, v: unknown) { req.filters.push([">=", c, v]); return b; },
        lte(c: string, v: unknown) { req.filters.push(["<=", c, v]); return b; },
        limit(n: number) { req.limit = n; return b; },
        maybeSingle() { return run().then((r) => ({ data: r.data?.[0] ?? null, error: r.error })); },
        then(res: any, rej: any) { return run().then(res, rej); },
      };
      return b;
    },
  };
  return client;
}

// Mirrors the page memos' bucketing: policies by bound_at || written_at || logged_at ('written' mode),
// MTD touches = outbound 'touchpoint', quotes = 'quote' | 'complex_res'; Weekly touches add inbound.
const LINE_PARENT: Record<string, string> = { Auto: "Auto", "Raw New Auto": "Auto", Homeowners: "Fire", Life: "Life", Health: "Health", Commercial: "Commercial" };
const inRange = (iso: string, from: Date, to: Date) => { const d = new Date(iso); return d >= from && d <= to; };
const MONTH = { from: new Date(2026, 11, 1), to: new Date(2026, 11, 31, 23, 59, 59, 999) };
const WEEK = { from: new Date(2026, 11, 7), to: new Date(2026, 11, 13, 23, 59, 59, 999) };
function tally(rows: { activities: any[]; policies: any[] }, officeId: string | "all" = "all") {
  const acts = officeId === "all" ? rows.activities : rows.activities.filter((a) => a.office_id === officeId);
  const pols = officeId === "all" ? rows.policies : rows.policies.filter((p) => p.office_id === officeId);
  const byMember: Record<string, any> = {};
  const m = (id: string) => (byMember[id] ??= { mBound: 0, mPremium: 0, mTouches: 0, mQuotes: 0, wTouches: 0, wBound: 0, lifeWritten: 0, lifeIssued: 0, lines: {} as Record<string, number> });
  for (const p of pols) {
    if (p.status !== "bound" && p.status !== "issued") continue;
    const at = p.bound_at || p.written_at || p.logged_at;
    const parent = LINE_PARENT[p.product_line] ?? "Other";
    if (inRange(at, MONTH.from, MONTH.to)) {
      const r = m(p.user_id); r.mBound++; r.mPremium += Number(p.premium_amount); r.lines[parent] = (r.lines[parent] ?? 0) + 1;
      if (parent === "Life") { r.lifeWritten++; if (p.status === "issued") r.lifeIssued++; }
    }
    if (inRange(at, WEEK.from, WEEK.to)) m(p.user_id).wBound++;
  }
  for (const a of acts) {
    if (inRange(a.logged_at, MONTH.from, MONTH.to)) {
      if (a.activity_type === "touchpoint") m(a.user_id).mTouches++;
      if (a.activity_type === "quote" || a.activity_type === "complex_res") m(a.user_id).mQuotes++;
    }
    if (inRange(a.logged_at, WEEK.from, WEEK.to) && (a.activity_type === "touchpoint" || a.activity_type === "inbound_call")) m(a.user_id).wTouches++;
  }
  const ids = Object.keys(byMember).sort();
  const sorted = Object.fromEntries(ids.map((id) => [id, byMember[id]]));
  const total = ids.reduce((s, id) => ({ apps: s.apps + byMember[id].mBound, premium: s.premium + byMember[id].mPremium }), { apps: 0, premium: 0 });
  return { byMember: sorted, total };
}
const rowsOf = (r: any) => ({ activities: r.activities.data ?? [], policies: r.policies.data ?? [] });
const permsOf = async (uid: string) => {
  const { data } = await clientAs(uid).from("agencies").select("custom_roles").eq("id", A);
  return { roles: data?.[0]?.custom_roles ?? [] };
};
const scopeFor = async (uid: string, role: string) => feed.agencyFeedScope(role, (await permsOf(uid)).roles.find((r: any) => r.id === role)?.permissions);

// ---------------------------------------------------------------------------------------------------
console.log("\nOwner view (full rows) vs. producer granted Agency MTD (aggregate rows) - December 2026");
const ownerClient = clientAs(U.ownerA);
const ownerFeed = await feed.loadAgencyFeed(ownerClient, A, await scopeFor(U.ownerA, "owner"), "2026-12");
const prodClient = clientAs(U.prodA1);
const prodScope = await scopeFor(U.prodA1, "producer");
eq(prodScope, "aggregate", "producer with Agency MTD ON resolves the aggregate scope from agencies.custom_roles");
const prodFeed = await feed.loadAgencyFeed(prodClient, A, prodScope, "2026-12");
ok(!!ownerFeed && !!prodFeed && !ownerFeed.policies.error && !prodFeed.policies.error && !prodFeed.activities.error, "both loads succeed under RLS");
eq(prodClient.log.map((r) => `${r.table}:${r.columns}`), [`activities:${feed.AGENCY_FEED_ACTIVITY_COLUMNS}`, `policies:${feed.AGENCY_FEED_POLICY_COLUMNS}`], "the producer's two requests select only the aggregate columns");
eq(prodClient.log.map((r) => r.filters.find(([, c]) => c === "agency_id")?.[2]), [A, A], "both requests are scoped to the viewer's agency_id");

const ownerT = tally(rowsOf(ownerFeed)), prodT = tally(rowsOf(prodFeed));
const truth = (await db.query<any>(`
  select count(*)::int apps, coalesce(sum(premium_amount),0)::numeric premium from public.policies
   where agency_id = $1 and status in ('bound','issued') and coalesce(bound_at, written_at, logged_at) >= $2 and coalesce(bound_at, written_at, logged_at) <= $3`,
  [A, MONTH.from.toISOString(), MONTH.to.toISOString()])).rows[0];
ok(prodT.total.apps > 0 && prodT.total.premium > 0, "producer's Agency MTD headline is non-zero", `${prodT.total.apps} apps / $${prodT.total.premium.toLocaleString()}`);
eq(prodT.total, { apps: truth.apps, premium: Number(truth.premium) }, "producer's MTD apps + premium equal the database ground truth");
eq(prodT, ownerT, "producer's per-member MTD / weekly / Life / line breakdown is identical to the owner's view");
const teammates = Object.keys(prodT.byMember).filter((id) => prodT.byMember[id].mBound > 0);
ok(teammates.length >= 3 && teammates.includes(U.prodA2) && teammates.includes(U.ownerA), "leaderboard rows cover teammates and the owner (owner_visible_on_leaderboards is applied by the tab)", `${teammates.length} members with December apps`);
ok(Object.values(prodT.byMember).some((r: any) => r.wBound > 0) && Object.values(prodT.byMember).some((r: any) => r.lifeWritten > 0), "Weekly Rank (Dec 7-13) and Life Module totals are populated too");
for (const office of [OFF_A1, OFF_A2]) eq(tally(rowsOf(prodFeed), office), tally(rowsOf(ownerFeed), office), `Location filter ${office === OFF_A1 ? "A North" : "A South"}: producer equals owner`);
ok(tally(rowsOf(prodFeed), OFF_A2).total.apps > 0 && tally(rowsOf(prodFeed), OFF_A2).total.apps < prodT.total.apps, "a single location is a non-empty subset of All Locations");

console.log("\nNo PII / payroll in the producer's rows");
const prodKeys = [...new Set([...prodFeed!.policies.data!, ...prodFeed!.activities.data!].flatMap((r: any) => Object.keys(r)))].sort();
ok(prodKeys.every((k) => AGG_POL.includes(k) || AGG_ACT.includes(k)), "every returned key is whitelisted", prodKeys.join(", "));
const leaks = [...prodFeed!.policies.data!, ...prodFeed!.activities.data!].filter((r: any) => "id" in r || "client_identifier_ciphertext" in r || "client_identifier_hash" in r || "client_identifier_iv" in r || "notes" in r);
eq(leaks.length, 0, "no row id, client identifier ciphertext / hash / IV or note in any of the producer's rows");
const teammateRows = prodFeed!.policies.data!.filter((r: any) => r.user_id !== U.prodA1).length;
ok(teammateRows > 0, "teammates' rows arrive only as aggregate columns", `${teammateRows} teammate policy rows`);
ok(ownerFeed!.policies.data!.some((r: any) => r.client_identifier_ciphertext && r.id), "negative control: the owner's full rows do carry id + ciphertext (the check above can see a leak)");
ok(!prodClient.log.some((r) => /comp_plans|profiles|manual_bonuses|ips_/.test(r.table)), "the feed never reads comp plans, salaries, bonuses or IPS tables");

console.log("\nPermission OFF / other roles: no request at all");
await db.exec(`update public.agencies set custom_roles = '${rolesJson(false)}' where id = '${A}'`);
const offScope = await scopeFor(U.prodA1, "producer");
eq(offScope, null, "producer with Agency MTD / Weekly Rank / Life OFF resolves no scope");
const offClient = clientAs(U.prodA1);
eq(await feed.loadAgencyFeed(offClient, A, offScope, "2026-12"), null, "loadAgencyFeed returns null for a null scope");
eq(offClient.log.length, 0, "and issues zero requests");
for (const [uid, role] of [[U.serviceA, "service"], [U.bookA, "bookkeeper"]] as const) {
  const c = clientAs(uid);
  eq([await scopeFor(uid, role), await feed.loadAgencyFeed(c, A, await scopeFor(uid, role), "2026-12"), c.log.length], [null, null, 0], `${role} (no grant): no scope, no request`);
}
await db.exec(`update public.agencies set custom_roles = jsonb_set(custom_roles, '{4,permissions,view_agency_mtd}', 'true') where id = '${A}'`);
eq(await scopeFor(U.bookA, "bookkeeper"), null, "bookkeeper stays blocked even if Agency MTD is toggled on for that role");
const mgrClient = clientAs(U.managerA);
const mgrFeed = await feed.loadAgencyFeed(mgrClient, A, await scopeFor(U.managerA, "manager"), "2026-12");
eq([mgrClient.log.map((r) => r.columns), tally(rowsOf(mgrFeed)).total], [[feed.AGENCY_FEED_ACTIVITY_COLUMNS, feed.AGENCY_FEED_FULL_POLICY_COLUMNS], ownerT.total], "manager keeps the full feed and the same totals");
await db.exec(`update public.agencies set custom_roles = '${rolesJson(true)}' where id = '${A}'`);

console.log("\nCross-agency isolation");
const crossA = await feed.loadAgencyFeed(clientAs(U.prodA1), B, "aggregate", "2026-12");
eq([crossA!.activities.data!.length, crossA!.policies.data!.length], [0, 0], "agency A producer requesting agency B's feed gets 0 rows");
const crossB = await feed.loadAgencyFeed(clientAs(U.ownerB), A, "full", "2026-12");
eq([crossB!.activities.data!.length, crossB!.policies.data!.length], [0, 0], "agency B owner requesting agency A's feed gets 0 rows");
const anon = await feed.loadAgencyFeed(clientAs(null, "anon"), A, "aggregate", "2026-12");
eq([anon!.activities.data!.length, anon!.policies.data!.length], [0, 0], "anon gets 0 rows");
const bOwn = await feed.loadAgencyFeed(clientAs(U.prodB), B, "aggregate", "2026-12");
ok(bOwn!.policies.data!.length === 80 && bOwn!.policies.data!.every((r: any) => r.premium_amount !== undefined && !("client_identifier_ciphertext" in r)), "agency B producer reads only B's 80 policies, aggregate columns");

console.log("\nFeed window");
const w = feed.agencyFeedWindow("2027-01");
eq([w.activitiesFrom.getFullYear(), w.activitiesFrom.getMonth(), w.policiesFrom.getFullYear(), w.policiesFrom.getMonth(), w.to.getMonth(), w.to.getDate()], [2026, 11, 2026, 11, 0, 31], "January 2027: activities and policies from Dec 1 2026 (previous-month / week / r30 figures), through Jan 31");
const wMar = feed.agencyFeedWindow("2027-03");
eq([wMar.policiesFrom.getFullYear(), wMar.policiesFrom.getMonth(), wMar.policiesFrom.getDate()], [2027, 0, 1], "March 2027: policies from Jan 1 2027");

// ---------------------------------------------------------------------------------------------------
console.log("\nOwner production visibility (agencies.owner_visible_on_leaderboards) for a non-manager producer");
{
  const vis = await import(`${APP}/utils/ownerVisibility.ts`);
  const rank = await import(`${APP}/utils/teamPremiumRank.ts`);
  const team = (await db.query<any>(`select id, office_id, role, first_name, last_name, is_archived from public.profiles where agency_id = $1`, [A])).rows;
  const roleOf = (id: string) => team.find((m: any) => m.id === id)?.role;
  // The tabs' owner split: owner-level rows go to the Owner callout, filtered by the flag.
  const ownerRowsFor = (t: ReturnType<typeof tally>, settings: any, viewerRole: string) =>
    vis.visibleOwnerRows(Object.entries(t.byMember).filter(([id]) => roleOf(id) === "owner").map(([id, r]) => ({ id, ...(r as any) })), settings, viewerRole);
  const readFlag = async (uid: string) => (await clientAs(uid).from("agencies").select("owner_visible_on_leaderboards").eq("id", A).maybeSingle()).data;
  const rankFor = (policies: any[], settings: any, viewer: { id: string; role: string }) =>
    rank.buildTeamPremiumRank({ policies, team, year: 2026, officeId: "all", getParentLine: (l: string) => LINE_PARENT[l] ?? l, lines: [...rank.RANK_PARENT_LINES], viewer, settings });

  for (const on of [false, true]) {
    await db.exec(`update public.agencies set owner_visible_on_leaderboards = ${on} where id = '${A}'`);
    const prodSettings = await readFlag(U.prodA1);
    eq(prodSettings?.owner_visible_on_leaderboards, on, `flag ${on ? "ON" : "OFF"}: the producer's throttled re-read sees it under RLS`);
    const prodOwner = ownerRowsFor(prodT, prodSettings, "producer");
    const ownerOwn = ownerRowsFor(ownerT, await readFlag(U.ownerA), "owner");
    ok(ownerOwn.length === 1 && ownerOwn[0].mBound > 0, `flag ${on ? "ON" : "OFF"}: the Owner always sees their own row`, `${ownerOwn[0]?.mBound} apps`);
    if (on) eq(prodOwner, ownerOwn, "flag ON: the producer's Owner row is byte-identical to the Owner's own view (apps, premium, touches, quotes, lines)");
    else eq(prodOwner, [], "flag OFF: no Owner row for the producer");
    const prodRank = rankFor(prodFeed!.policies.data!, prodSettings, { id: U.prodA1, role: "producer" });
    const ownerRank = rankFor(ownerFeed!.policies.data!, { owner_visible_on_leaderboards: on }, { id: U.ownerA, role: "owner" });
    eq(prodRank.rows.some((r: any) => r.isOwner), on, `flag ${on ? "ON" : "OFF"}: Team Performance premium rank ${on ? "includes" : "excludes"} the Owner row for the producer`);
    if (on) eq(prodRank.total, ownerRank.total, "flag ON: the producer's rank Team Total equals the Owner's");
    else ok(prodRank.total.premium < ownerRank.total.premium, "flag OFF: the producer's rank Team Total leaves the Owner's premium out");
  }
  await db.exec(`update public.agencies set owner_visible_on_leaderboards = false where id = '${A}'`);

  const src = (f: string) => fs.readFileSync(`${APP}/components/${f}`, "utf8");
  const agencyTab = src("AgencyOverviewTab.tsx"), weeklyTab = src("WeeklyRankTab.tsx"), dashTab = src("DashboardTab.tsx"), summit = src("dashboard/SummitPack.tsx");
  ok(/canSeeOwnerProduction\(agencySettings, profile\?\.role\)/.test(agencyTab) && /owners: visibleOwnerRows\(agencyOverviewData\.ownerRows, agencySettings, profile\?\.role\)/.test(agencyTab),
    "Agency MTD: Owner section and PDF owners use the shared rule");
  ok(/\[\.\.\.agencyOverviewData\.leaderboard, \.\.\.\(agencyOverviewData\.ownerRows \|\| \[\]\)\]/.test(agencyTab), "Agency MTD: the line mix sums the Owner's apps too (matches the agency totals)");
  ok((weeklyTab.match(/canSeeOwnerProduction\(agencySettings, profile\?\.role\)/g) ?? []).length === 2 && !/owner_visible_on_leaderboards \|\|/.test(weeklyTab), "Weekly Rank: table + PDF use the shared rule");
  ok(/visibleOwnerRows\(productionRoster\.filter/.test(dashTab), "Scoreboard Owner Production callout honors the flag");
  ok(/const ownerVisible = agencySettings\?\.owner_visible_on_leaderboards === true;/.test(summit), "Summit Pack: Owner joins the race only when the flag is ON (same bar for every viewer)");
  ok(/const OWNER_ROW_TABS = new Set\(\['agency', 'weekly', 'dashboard', 'performance'\]\);/.test(page) && /OWNER_FLAG_REREAD_MS = 60_000/.test(page)
    && /if \(ownerFlagReadAtRef\.current === 0\) \{ ownerFlagReadAtRef\.current = Date\.now\(\); return; \}/.test(page)
    && /select\('owner_visible_on_leaderboards'\)\.eq\('id', agencyId\)\.maybeSingle\(\)/.test(page),
    "page re-reads only the flag column, at most once a minute, on tabs that show the Owner (boot read counts as the first)");
  const rt = between(page, "realtimeRefreshRef.current = () => {", "// REAL-TIME BIND LISTENER");
  ok(/if \(agencyScope === null \|\| Date\.now\(\) - agencyFeedLoadedAtRef\.current < 10_000\) return;/.test(rt)
    && /if \(AGENCY_FEED_TABS\.has\(activeTabRef\.current\)\) fetchAgencyOverview\(profile\.agency_id, overviewMonth\);\s*else agencyFeedStaleRef\.current = true;/.test(rt),
    "a teammate's / the Owner's bind refreshes the agency feed through the existing spaced Realtime path (open tab) or marks it stale");
  ok(!/refreshAgencyOverview/.test(rt), "...without adding a refreshAgencyOverview() call site");
}

// ---------------------------------------------------------------------------------------------------
console.log("\nPage wiring (app/dashboard/page.tsx)");
ok(!/isManagerLevelRole\(profile\.role\)\)\s*(await\s+)?fetchAgencyOverview/.test(page), "no write-refresh is gated on isManagerLevelRole any more (10 sites use refreshAgencyOverview)");
eq((page.match(/refreshAgencyOverview\(\)/g) ?? []).length, 10, "all 10 post-write refresh sites call refreshAgencyOverview()");
const overview = between(page, "const fetchAgencyOverview = async", "const fetchCustomTargets = async");
ok(/agencyFeedScope\(\s*viewer\?\.role,/.test(overview) && /if \(!feed\) return;/.test(overview) && /loadAgencyFeed\(supabase, agencyId, resolvedScope, targetMonthStr\)/.test(overview),
  "fetchAgencyOverview resolves the viewer's scope and fails closed (month changes from the tab included)");
ok(/if \(isManagerLevelRole\(data\.role\)\) \{\s*fetchAgencyOverview\(data\.agency_id, undefined, 'full'\);/.test(page), "manager-level boot load unchanged (full scope, no extra wait for agencySettings)");
ok(/if \(aggregateFeedAgencyRef\.current === agencyId\) return;\s*aggregateFeedAgencyRef\.current = agencyId;\s*fetchAgencyOverview\(agencyId, undefined, 'aggregate'\);/.test(page),
  "granted roles load the aggregate feed once per agency after custom_roles resolve");
ok(/if \(agencyScope === null && aggregateFeedAgencyRef\.current\) \{[^}]*setAgencyActivities\(\[\]\);\s*setAgencyPolicies\(\[\]\);\s*setAgencyOverviewLoaded\(false\);/.test(page), "revoking the grant drops the loaded agency rows");
ok(/AGENCY_FEED_TABS\.has\(activeTabRef\.current\)\) return fetchAgencyOverview/.test(page) && /agencyFeedStaleRef\.current = true;/.test(page)
  && /if \(!profile\?\.agency_id \|\| !AGENCY_FEED_TABS\.has\(activeTab\) \|\| !agencyFeedStaleRef\.current\) return;/.test(page),
  "non-manager one-tap logging marks the feed stale instead of reloading the agency year per tap");
ok(/const reportDataReady = Boolean\(agencySettings\) && team\.length > 0 && agencyOverviewLoaded;/.test(page), "PDF export waits for the agency feed for every role (no more zero-filled producer PDFs)");
ok(/const pendingSource = agencyScope === 'full'\s*\? filteredPolicies\s*: pipeline\.filter\(\(p: any\) => p\.user_id === profile\.id/.test(page), "Life pending pipeline: aggregate viewers only see their own apps (ids/identifiers from their own pipeline)");
ok(/\{activeTab === 'agency' && canViewAgencyMtd && !isBookkeeper && agencyOverviewData && <AgencyOverviewTab/.test(page)
  && /\{activeTab === 'weekly' && canViewWeeklyRank && !isBookkeeper && weeklyOverviewData && <WeeklyRankTab/.test(page)
  && /\{activeTab === 'life' && canViewLifeModule && !isBookkeeper && lifeOverviewData && <LifeTab/.test(page), "tabs still render only with their permission (and never for bookkeepers)");
ok(/\{activeTab === 'commission' && <CommissionTab/.test(page) && /const activeUserId = \(canViewTeamComm && selectedProducer !== 'all'\) \? selectedProducer : profile\?\.id;/.test(page), "Team Commissions payroll stays behind view_team_comm");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
