// Evergreen Demo Agency (migration 20261208010000) + bind celebration dedupe (utils/bindCelebration.ts).
// Replays the IPS / multi-tenant / peer-logging chain into PGlite with Supabase-like roles, default privileges and
// the live future-timestamp ledger trigger, applies the new migration, then proves: same-day idempotency, the
// Dec 31 -> Jan 1 rollover, no future rows, the IPS showcase, and that no demo function can touch a real agency.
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
const bind = await import(`${APP}/utils/bindCelebration.ts`);
const peer = await import(`${APP}/utils/peerLogging.ts`);
const demoClient = await import(`${APP}/utils/demoAgency.ts`);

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
const M_NEW = read("20261208010000_evergreen_demo_and_polish.sql");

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
console.log("\nBind celebration dedupe (utils/bindCelebration.ts)");
{
  const t = bind.createBindTracker();
  bind.seedBoundPolicies(t, [{ id: "old-bound", status: "bound" }, { id: "q1", status: "quoted" }, { id: "iss", status: "issued" }], { complete: true });
  const ev = (eventType: "INSERT" | "UPDATE" | "DELETE", id: string, status?: string) =>
    bind.applyPolicyChange(t, eventType === "DELETE" ? { eventType, new: {}, old: { id } } : { eventType, new: { id, status }, old: { id } });

  // (a) new direct bind
  eq([ev("INSERT", "p-new", "bound"), ev("UPDATE", "p-new", "bound")], [true, false], "(a) new direct bind celebrates once; its follow-up UPDATE does not");
  // (b) pipeline quote converted to bound
  eq([ev("INSERT", "p-quote", "quoted"), ev("UPDATE", "p-quote", "bound"), ev("UPDATE", "p-quote", "bound")], [false, true, false],
    "(b) quote -> bound celebrates once (insert as quote: no; conversion: yes; re-delivery: no)");
  // (c) premium edit on an already-bound policy
  eq([ev("UPDATE", "old-bound", "bound"), ev("UPDATE", "old-bound", "bound")], [false, false], "(c) premium edits on an already-bound policy never celebrate");
  // (d) unbind then re-bind
  eq([ev("UPDATE", "old-bound", "quoted"), ev("UPDATE", "old-bound", "bound"), ev("UPDATE", "old-bound", "bound")], [false, true, false],
    "(d) unbind then re-bind celebrates again, exactly once");
  eq([ev("UPDATE", "iss", "issued"), t.known.has("iss")], [false, false], "bound -> issued is not a bind and leaves the known set");
  ev("DELETE", "p-new");
  eq([t.known.has("p-new"), ev("INSERT", "p-new", "bound")], [false, true], "DELETE forgets the id (a re-inserted bound row celebrates)");
  bind.forgetPolicies(t, ["p-quote"]);
  ok(!t.known.has("p-quote"), "local deletes forget ids");
  eq(ev("UPDATE", "", "bound"), false, "an event without an id never celebrates");

  const cold = bind.createBindTracker();
  eq(bind.applyPolicyChange(cold, { eventType: "UPDATE", new: { id: "x", status: "bound" } }), false,
    "before the bound snapshot loads, an UPDATE can't prove a transition and stays quiet");
  eq(bind.applyPolicyChange(cold, { eventType: "INSERT", new: { id: "y", status: "bound" } }), true, "...while a bound INSERT still celebrates");
  bind.seedBoundPolicies(cold, [], { complete: true });
  eq([bind.applyPolicyChange(cold, { eventType: "UPDATE", new: { id: "x", status: "bound" } })], [false], "...and the earlier UPDATE was remembered as bound");

  const src = fs.readFileSync(`${APP}/app/dashboard/page.tsx`, "utf8");
  ok(/applyPolicyChange\(tracker,/.test(src) && !/oldRecord\?\.status !== 'bound'/.test(src),
    "dashboard listener uses the tracker instead of payload.old.status (REPLICA IDENTITY DEFAULT has no old status)");
  ok(/seedBoundPolicies\(tracker, data, \{ complete: true \}\)/.test(src), "listener seeds the agency-wide bound snapshot");
  ok(/forgetPolicies\(bindTrackerRef\.current, \[id\]\)/.test(src) && /forgetPolicies\(bindTrackerRef\.current, ids\)/.test(src),
    "single and bulk policy deletes forget their ids");
  ok(/\[overviewMonth, setOverviewMonth\] = useState\(\(\) => localMonthKey\(new Date\(\)\)\)/.test(src), "Agency MTD Target Month initializes to the current local YYYY-MM");
  ok(/\[commissionMonth, setCommissionMonth\] = useState\(\(\) => localMonthKey\(new Date\(\)\)\)/.test(src), "Team Commissions View Month initializes to the current local YYYY-MM");
  ok(/if \(isDemoAgency\(data\.agency_id\)\) await refreshDemoAgency\(supabase\);\s*\n\s*\n\s*setProfileLoadError\(null\);\s*\n\s*setProfile\(data\);/.test(src),
    "demo top-up runs before setProfile (so the Realtime listener never sees its inserts)");
  const migrationsSrc = fs.readdirSync(`${APP}/supabase/migrations`).map((f) => read(f)).join("\n");
  ok(!/replica\s+identity\s+full/i.test(migrationsSrc), "no migration switches any table to REPLICA IDENTITY FULL");
}
{
  const { localMonthKey } = await import(`${APP}/utils/dashboardLoad.ts`);
  eq([localMonthKey(new Date(2026, 11, 8)), localMonthKey(new Date(2027, 0, 1, 0, 5)), localMonthKey(new Date(2026, 8, 30, 23, 59))],
    ["2026-12", "2027-01", "2026-09"], "localMonthKey formats the local calendar month (incl. Jan 1 rollover)");
}

// ---------------------------------------------------------------------------------------------------
const DEMO = "a523642c-4a0a-479a-b2eb-e37864b9626f";
const REAL = "5700b500-0000-4000-8000-000000000001";
const OFF_DEMO = "d0ff0000-0000-0000-0000-000000000001", OFF_REAL = "50ff0000-0000-0000-0000-000000000001";
const U = {
  morgan: "d1000000-0000-0000-0000-000000000001", jordan: "d1000000-0000-0000-0000-000000000002",
  graysen: "d1000000-0000-0000-0000-000000000003", alex: "d1000000-0000-0000-0000-000000000004",
  stormy: "d1000000-0000-0000-0000-000000000005", avery: "d1000000-0000-0000-0000-000000000006",
  riley: "d1000000-0000-0000-0000-000000000007", frank: "d1000000-0000-0000-0000-000000000008",
  realOwner: "51000000-0000-0000-0000-000000000001", realProducer: "51000000-0000-0000-0000-000000000002",
  realManager: "51000000-0000-0000-0000-000000000003",
};
const NAMES: Record<string, string> = {
  [U.morgan]: "Morgan Ellis", [U.jordan]: "Jordan Price", [U.graysen]: "Graysen Denlinger", [U.alex]: "Alex Baklamov",
  [U.stormy]: "Stormy Monroe", [U.avery]: "Avery Nguyen", [U.riley]: "Riley Chen", [U.frank]: "Frank Little",
};
const LEGACY_SUFFIXES = ["lvl1_apps", "lvl1_life_cred", "lvl1_total_cred", "lvl2_apps", "lvl2_life_cred", "lvl2_total_cred", "lvl3_apps", "lvl3_life_cred", "lvl3_total_cred",
  "exotic_apps", "exotic_life_cred", "exotic_total_cred", "exotic_plus_apps", "exotic_plus_life_cred", "exotic_plus_total_cred"];

const db = new PGlite();
await db.exec(`
  create role authenticated; create role anon; create role service_role; create schema auth;
  create function auth.uid() returns uuid language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
  -- Supabase grants every new table / function in public to the API roles by default.
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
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
    payment_cycle text not null, issued_at timestamptz, notes text, logged_at timestamptz default now());
  create table public.activities(id uuid primary key default gen_random_uuid(), agency_id uuid, user_id uuid, office_id uuid, activity_type text, communication_method text,
    pivoted_to_line text, client_identifier_hash text, client_identifier_ciphertext text, client_identifier_iv text, notes text, logged_at timestamptz default now());
  insert into public.agencies(id, name, custom_roles) values
    ('${DEMO}', 'Centravity Demo Agency', '[{"id":"owner","permissions":{"view_team_comm":true}},{"id":"manager","permissions":{"view_team_comm":false,"view_agency_mtd":true}}]'),
    ('${REAL}', 'Stoops-like Real Agency', '[{"id":"manager","permissions":{"view_team_comm":false}}]');
  insert into public.offices(id, agency_id, name) values ('${OFF_DEMO}', '${DEMO}', 'Demo HQ'), ('${OFF_REAL}', '${REAL}', 'Main');
  insert into public.profiles(id, agency_id, office_id, role, first_name, last_name) values
    ('${U.morgan}', '${DEMO}', '${OFF_DEMO}', 'owner', 'Morgan', 'Ellis'),
    ('${U.jordan}', '${DEMO}', '${OFF_DEMO}', 'manager', 'Jordan', 'Price'),
    ('${U.graysen}', '${DEMO}', '${OFF_DEMO}', 'producer', 'Graysen', 'Denlinger'),
    ('${U.alex}', '${DEMO}', '${OFF_DEMO}', 'producer', 'Alex', 'Baklamov'),
    ('${U.stormy}', '${DEMO}', '${OFF_DEMO}', 'producer', 'Stormy', 'Monroe'),
    ('${U.avery}', '${DEMO}', '${OFF_DEMO}', 'service', 'Avery', 'Nguyen'),
    ('${U.riley}', '${DEMO}', '${OFF_DEMO}', 'service', 'Riley', 'Chen'),
    ('${U.frank}', '${DEMO}', '${OFF_DEMO}', 'bookkeeper', 'Frank', 'Little'),
    ('${U.realOwner}', '${REAL}', '${OFF_REAL}', 'owner', 'Rhea', 'Owner'),
    ('${U.realProducer}', '${REAL}', '${OFF_REAL}', 'producer', 'Jordan', 'Price'),
    ('${U.realManager}', '${REAL}', '${OFF_REAL}', 'manager', 'Graysen', 'Denlinger');
`);
for (const f of CHAIN) await db.exec("begin;\n" + read(f) + "\ncommit;");
const { applyPhase3 } = await import("./phase3-prelude.mts");
await applyPhase3(db);
for (const f of AFTER_PHASE3) await db.exec("begin;\n" + read(f) + "\ncommit;");
await db.exec(`
  alter table public.policies add column if not exists written_at timestamptz, add column if not exists bound_at timestamptz,
    add column if not exists effective_date date, add column if not exists is_cross_sell boolean default false,
    add column if not exists quote_origin text, add column if not exists bound_origin text, add column if not exists is_renewal boolean default false,
    add column if not exists customer_name text, add column if not exists vul_target_premium numeric,
    add column if not exists vul_non_commissionable_transfer numeric not null default 0, add column if not exists billing_frequency text default 'annual';
  -- Live ledger guard (read from the catalog Dec 8 2026).
  create or replace function public.protect_ledger_integrity() returns trigger language plpgsql as $$
  begin
    if new.logged_at > now() + interval '5 minutes' then raise exception 'Data Integrity Error: Cannot log activities in the future.'; end if;
    return new;
  end $$;
  create trigger trigger_ledger_integrity before insert or update on public.activities for each row execute function public.protect_ledger_integrity();
  grant usage on schema public, auth to anon, authenticated, service_role;
  grant select, insert, update, delete on all tables in schema public to authenticated, service_role;
  grant execute on function auth.uid() to authenticated, anon, service_role;
  -- Demo history ends 3 days ago; the real agency has its own production.
  insert into public.activities(agency_id, user_id, office_id, activity_type, logged_at) values
    ('${DEMO}', '${U.graysen}', '${OFF_DEMO}', 'touchpoint', now() - interval '3 days'),
    ('${REAL}', '${U.realProducer}', '${OFF_REAL}', 'touchpoint', now() - interval '1 hour'),
    ('${REAL}', '${U.realManager}', '${OFF_REAL}', 'quote', now() - interval '2 hours');
  insert into public.policies(agency_id, user_id, office_id, product_line, status, premium_amount, payment_cycle, logged_at, bound_at) values
    ('${REAL}', '${U.realProducer}', '${OFF_REAL}', 'Auto', 'bound', 1200, 'monthly', now() - interval '1 day', now() - interval '1 day'),
    ('${REAL}', '${U.realManager}', '${OFF_REAL}', 'Fire', 'quoted', 900, 'monthly', now() - interval '2 days', null);
`);

async function as<T>(uid: string, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false);`);
  try { return await fn(); } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`); }
}
const tryQ = async (q: string, params: unknown[] = []) => {
  try { return { rows: (await db.query<Record<string, any>>(q, params)).rows, err: null as null | { code?: string; message: string } }; }
  catch (e: any) { return { rows: [] as Record<string, any>[], err: { code: e.code, message: e.message } }; }
};
const one = async <T = any,>(q: string, params: unknown[] = []) => (await db.query<any>(q, params)).rows[0] as T;
const code = (r: { err: null | { code?: string } }) => r.err?.code ?? "ok";

const realFingerprint = () => one<{ f: string }>(`
  select md5(string_agg(x, '|' order by x)) f from (
    select 'a' || to_jsonb(t)::text x from public.activities t where agency_id = $1
    union all select 'p' || (to_jsonb(t) - 'contact_method')::text from public.policies t where agency_id = $1
    union all select 'g' || to_jsonb(t)::text from public.agencies t where id = $1
    union all select 'o' || to_jsonb(t)::text from public.offices t where agency_id = $1
    union all select 'u' || to_jsonb(t)::text from public.profiles t where agency_id = $1
    union all select 'i' || to_jsonb(t)::text from public.ips_accounts t where agency_id = $1
    union all select 'd' || to_jsonb(t)::text from public.ips_deposits t where agency_id = $1
    union all select 's' || to_jsonb(t)::text from public.ips_contribution_schedules t where agency_id = $1
    union all select 'c' || to_jsonb(t)::text from public.ips_rep_comp_plans t where agency_id = $1) z`, [REAL]).then((r) => r.f);
const realBefore = await realFingerprint();

const snapshot = async () => (await db.query<{ s: string }>(`
  select string_agg(x, E'\\n' order by x) s from (
    select 'con '||conrelid::regclass||'.'||conname||' '||pg_get_constraintdef(oid) x from pg_constraint where connamespace='public'::regnamespace
    union all select 'pol '||tablename||'.'||policyname||' '||cmd from pg_policies where schemaname='public'
    union all select 'col '||table_name||'.'||column_name||' '||data_type from information_schema.columns where table_schema='public'
    union all select 'trg '||tgname||' '||pg_get_triggerdef(oid) from pg_trigger where not tgisinternal
    union all select 'fn '||p.proname||'('||pg_get_function_identity_arguments(p.oid)||') '||md5(p.prosrc)||' '||coalesce(p.proacl::text,'') from pg_proc p where p.pronamespace='public'::regnamespace
    union all select 'acl '||c.relname||' '||coalesce(c.relacl::text,'') from pg_class c where c.relnamespace='public'::regnamespace and c.relname like 'demo_%') t`)).rows[0].s;

// ---------------------------------------------------------------------------------------------------
console.log("\nMigration 20261208010000");
const t0 = (await one<{ t: string }>(`select now()::text t`)).t;
const started = Date.now();
await db.exec("begin;\n" + M_NEW + "\ncommit;");
console.log(`  (first apply + backfill: ${Date.now() - started} ms)`);
const snap1 = await snapshot();
const idsBefore = async () => (await one<{ f: string }>(`
  select md5(string_agg(id::text, ',' order by id)) f from (
    select id from public.activities where agency_id = $1 and logged_at <= $2::timestamptz
    union all select id from public.policies where agency_id = $1 and logged_at <= $2::timestamptz) z`, [DEMO, t0])).f;
const firstIds = await idsBefore();
await db.exec("begin;\n" + M_NEW + "\ncommit;");
ok(snap1 === (await snapshot()), "applies twice; tables, constraints, triggers, functions and grants identical after the 2nd pass");
eq(await idsBefore(), firstIds, "2nd apply re-runs the backfill without duplicating a single row");

const reg = await one(`select agency_id, office_id, jsonb_array_length(producers) np, jsonb_array_length(service_staff) ns,
  jsonb_array_length(peer_loggers) npeer, ips_reps, timezone, generated_through = (now() at time zone timezone)::date as through_today from public.demo_agency_registry`);
eq([reg.agency_id, reg.office_id, reg.np, reg.ns, reg.npeer, reg.timezone, reg.through_today], [DEMO, OFF_DEMO, 4, 2, 3, "America/Los_Angeles", true],
  "registry: Demo Agency + Demo HQ, 4 producers, 2 service staff, 3 peer loggers, LA time, generated through today");
eq(reg.ips_reps, [{ id: U.jordan, iar: true }, { id: U.graysen, iar: false }], "IPS reps: Jordan Price (IAR) and Graysen Denlinger (Registered Rep)");

// ---------------------------------------------------------------------------------------------------
console.log("\nBackfill: realistic, multi-producer, never in the future");
const fut = await one(`select (select count(*) from public.activities where logged_at > now())::int a,
  (select count(*) from public.policies where greatest(logged_at, coalesce(bound_at, logged_at), coalesce(issued_at, logged_at), coalesce(written_at, logged_at)) > now())::int p`);
eq([fut.a, fut.p], [0, 0], "no activity or policy timestamp after now()");
const perDay = (await db.query<any>(`
  select d, count(*) filter (where kind = 'a')::int acts, count(distinct uid) filter (where kind = 'a')::int producers_active,
         count(*) filter (where kind = 'b')::int bound, extract(isodow from d)::int dow
  from (select (logged_at at time zone 'America/Los_Angeles')::date d, user_id uid, 'a' kind from public.activities where agency_id = $1
        union all select (bound_at at time zone 'America/Los_Angeles')::date, user_id, 'b' from public.policies where agency_id = $1 and bound_at is not null and product_line <> 'Variable Universal Life') z
  where d > (now() at time zone 'America/Los_Angeles')::date - 3
  group by d order by d`, [DEMO])).rows;
const fullWeekdays = perDay.filter((r) => r.dow <= 5 && r.d < (perDay[perDay.length - 1]?.d ?? ""));
const iso = (d: Date) => d.toISOString().slice(0, 10);
ok(perDay.length >= 3, "backfilled every day since the last demo row through today", perDay.map((r) => `${iso(r.d)}:${r.acts}a/${r.bound}b`).join(" "));
ok(fullWeekdays.every((r) => r.acts >= 100 && r.acts <= 260 && r.bound >= 2 && r.bound <= 12 && r.producers_active >= 6) || fullWeekdays.length === 0,
  "full weekdays: 100-260 activities, 2-12 bound apps, all 4 producers + 2 service staff active");
const kinds = await one(`select
  count(*) filter (where activity_type = 'pivot' and pivoted_to_line is not null)::int pivots,
  count(*) filter (where logged_by is not null and logged_by <> user_id)::int peer_acts,
  count(*) filter (where communication_method = 'text')::int texts,
  count(distinct activity_type)::int types
  from public.activities where agency_id = $1 and logged_at > now() - interval '3 days'`, [DEMO]);
ok(kinds.pivots > 0 && kinds.peer_acts > 0 && kinds.texts > 0 && kinds.types >= 8, "pivots (with product line), peer-logged entries, texts and all 8+ activity types present", JSON.stringify(kinds));
const peerRow = await one(`select user_id, logged_by from public.activities where agency_id = $1 and logged_by <> user_id limit 1`, [DEMO]);
const label = peer.loggedByLabel(peerRow, (id: string) => NAMES[id]);
ok(/^Logged by (Morgan Ellis|Avery Nguyen|Riley Chen)$/.test(label ?? ""), "Data Ledger label for a peer-logged row", label ?? "null");
const pols = await one(`select count(*) filter (where status = 'quoted')::int open_quotes, count(*) filter (where status = 'bound')::int bound_now,
  count(*) filter (where logged_by <> user_id)::int peer_pols from public.policies where agency_id = $1`, [DEMO]);
ok(pols.open_quotes > 0 && pols.bound_now > 0, "open pipeline quotes and still-bound (pre-issue) apps exist", JSON.stringify(pols));

// ---------------------------------------------------------------------------------------------------
console.log("\nIPS & Securities showcase");
const ag = await one(`select ips_enabled, ips_license_series_6_63, ips_license_variable_products, ips_license_advisory_65,
  custom_product_lines @> '[{"name":"Variable Universal Life","parent":"Life"}]' vul_line,
  (select (e->'permissions'->>'view_team_comm')::boolean from jsonb_array_elements(custom_roles) e where e->>'id' = 'manager') mgr_team_comm
  from public.agencies where id = $1`, [DEMO]);
eq(ag, { ips_enabled: true, ips_license_series_6_63: true, ips_license_variable_products: true, ips_license_advisory_65: true, vul_line: true, mgr_team_comm: true },
  "IPS master + 3 licenses on, VUL product line added, Manager role can view Team Commissions");
const off = await one(`select ips_existing_trail_book::int t, ips_existing_annuity_trail_book::int a, ips_existing_advisory_aum_book::int v from public.offices where id = $1`, [OFF_DEMO]);
eq(off, { t: 4250000, a: 1850000, v: 6400000 }, "Demo HQ existing books (trail / annuity trail / advisory AUM)");
const reps = (await db.query<any>(`select first_name, is_registered_rep, is_iar_authorized, (select count(*) from public.ips_rep_comp_plans c where c.profile_id = p.id)::int plans
  from public.profiles p where agency_id = $1 and (is_registered_rep or is_iar_authorized) order by first_name`, [DEMO])).rows;
eq(reps, [{ first_name: "Graysen", is_registered_rep: true, is_iar_authorized: false, plans: 1 }, { first_name: "Jordan", is_registered_rep: true, is_iar_authorized: true, plans: 1 }],
  "Jordan = Registered Rep + IAR, Graysen = Registered Rep; both have IPS comp plans");
const accts = (await db.query<any>(`select a.account_type, a.comp_schedule, a.client_reference, d.amount::int amount, d.funded_date,
  date_trunc('month', d.funded_date) = date_trunc('month', (now() at time zone 'America/Los_Angeles')::date) this_month
  from public.ips_accounts a join public.ips_deposits d on d.account_id = a.id where a.agency_id = $1 and a.id in (
    select md5('demo-ips-seed|' || s)::uuid from unnest(array['rollover','529','va','advisory','roth']) s) order by a.account_type`, [DEMO])).rows;
eq(accts.map((a) => a.account_type), ["advisory_brokerage", "education_529", "rollover_ira", "roth_ira", "variable_annuity"], "5 seeded IPS accounts (Rollover IRA, 529, VA, Advisory, Roth)");
const adv = accts.find((a) => a.account_type === "advisory_brokerage");
eq([adv?.comp_schedule, adv?.amount, adv?.this_month], ["advisory_aum", 150000, true], "$150,000 Advisory AUM account funded this month");
ok(accts.every((a) => a.funded_date <= new Date()), "no IPS deposit dated in the future");
const sched = await one(`select count(*)::int n from public.ips_contribution_schedules where agency_id = $1`, [DEMO]);
ok(sched.n >= 2, "systematic monthly contributions (529 + Roth) keep IPS New Money non-zero every month", `${sched.n}`);
const vul = await one(`select count(*)::int n, min(vul_target_premium)::int target, min(premium_amount)::int prem from public.policies
  where agency_id = $1 and product_line = 'Variable Universal Life' and user_id = $2`, [DEMO, U.jordan]);
ok(vul.n >= 1 && vul.target > 0 && vul.target < vul.prem, "VUL Life app credited to the Registered Rep with Target < total premium (Target/Excess split)", JSON.stringify(vul));

// ---------------------------------------------------------------------------------------------------
console.log("\nIdempotency (same day, twice)");
const DAY = "2026-11-18"; // a Wednesday, outside the backfill window
const at = (local: string) => `('${local}'::timestamp at time zone 'America/Los_Angeles')`;
const dayCounts = async () => one(`select
  (select count(*) from public.activities where agency_id = $1 and (logged_at at time zone 'America/Los_Angeles')::date = $2::date)::int a,
  (select count(*) from public.policies where agency_id = $1 and (coalesce(bound_at, logged_at) at time zone 'America/Los_Angeles')::date = $2::date)::int p,
  (select md5(string_agg(id::text, ',' order by id)) from (
     select id from public.activities where agency_id = $1 and (logged_at at time zone 'America/Los_Angeles')::date = $2::date
     union all select id from public.policies where agency_id = $1 and (coalesce(bound_at, logged_at) at time zone 'America/Los_Angeles')::date = $2::date) z) ids,
  (select max(logged_at) from public.activities where agency_id = $1 and (logged_at at time zone 'America/Los_Angeles')::date = $2::date) last_at`, [DEMO, DAY]);
const run = (when: string, maxDays = 45) => one<{ r: any }>(`select public.demo_refresh_run($1, ${when}, ${maxDays}) r`, [DEMO]).then((x) => x.r);
const r1 = await run(at(`${DAY} 11:00`));
const c1 = await dayCounts();
const r1b = await run(at(`${DAY} 11:00`));
const c1b = await dayCounts();
ok(r1.activities > 0 && r1.policies > 0, "first run at 11:00 generates the day so far", JSON.stringify(r1));
eq([r1b.activities, r1b.policies, c1b.a, c1b.p, c1b.ids], [0, 0, c1.a, c1.p, c1.ids], "second run at the same instant inserts nothing (zero duplicate inflation)");
ok(new Date(c1.last_at) <= new Date(`${DAY}T19:00:00Z`), "nothing generated after the run's own clock (11:00 PT)", c1.last_at);
await run(at(`${DAY} 16:00`));
const c2 = await dayCounts();
ok(c2.a > c1.a, "a later run the same day only adds the hours since the last run", `${c1.a} -> ${c2.a}`);
await db.exec(`
  delete from public.activities where agency_id = '${DEMO}' and (logged_at at time zone 'America/Los_Angeles')::date = '${DAY}';
  delete from public.policies where agency_id = '${DEMO}' and (coalesce(bound_at, logged_at) at time zone 'America/Los_Angeles')::date = '${DAY}';`);
await run(at(`${DAY} 16:00`));
const c3 = await dayCounts();
eq([c3.a, c3.p, c3.ids], [c2.a, c2.p, c2.ids], "11:00 + 16:00 runs == one fresh 16:00 run (identical row ids): the schedule is deterministic");
const prodActive = await one(`select count(distinct user_id)::int n from public.policies where agency_id = $1 and bound_at is not null
  and (bound_at at time zone 'America/Los_Angeles')::date = $2::date`, [DEMO, DAY]);
ok(prodActive.n >= 2, "multiple producers bound apps that day (Summit Pack / Weekly Rank have a race)", `${prodActive.n}`);

// ---------------------------------------------------------------------------------------------------
console.log("\nA full month (October 2026) against the $112,500 team goal");
await db.exec(`update public.demo_agency_registry set generated_through = '2026-10-01'`);
const octRun = await run(at("2026-10-31 23:00"), 45);
const oct = (await db.query<any>(`
  select p.first_name, count(*)::int apps, sum(premium_amount)::int premium
  from public.policies x join public.profiles p on p.id = x.user_id
  where x.agency_id = $1 and x.status in ('bound', 'issued') and x.product_line <> 'Variable Universal Life'
    and (x.bound_at at time zone 'America/Los_Angeles')::date between '2026-10-01' and '2026-10-31'
  group by p.first_name order by premium desc`, [DEMO])).rows;
const octApps = oct.reduce((s, r) => s + r.apps, 0), octPrem = oct.reduce((s, r) => s + r.premium, 0);
console.log(`  October: ${octApps} apps, $${octPrem.toLocaleString()} (${oct.map((r) => `${r.first_name} ${r.apps}/$${r.premium.toLocaleString()}`).join(", ")}); run ${JSON.stringify(octRun)}`);
ok(octApps >= 80 && octApps <= 140, "80-140 bound apps in a month (live history: ~90-100)", `${octApps}`);
ok(octPrem >= 95000 && octPrem <= 150000, "monthly premium lands around the $112,500 goal", `$${octPrem}`);
ok(oct.length === 4 && oct.every((r) => r.apps >= 12), "all 4 producers write meaningful business (competitive Summit Pack)");
const octStatus = await one(`select count(*) filter (where status = 'issued')::int issued, count(*) filter (where status = 'not_taken')::int not_taken,
  count(*) filter (where status = 'bound')::int still_bound from public.policies
  where agency_id = $1 and bound_at is not null and (bound_at at time zone 'America/Los_Angeles')::date between '2026-10-01' and '2026-10-25'`, [DEMO]);
ok(octStatus.issued > 0 && octStatus.not_taken >= 0 && octStatus.still_bound === 0, "apps bound before Oct 26 have all resolved (issued / not taken) by Oct 31", JSON.stringify(octStatus));
await db.exec(`update public.demo_agency_registry set generated_through = (now() at time zone timezone)::date`);

// ---------------------------------------------------------------------------------------------------
console.log("\nYear rollover (Dec 30 -> Jan 1)");
await db.exec(`update public.demo_agency_registry set generated_through = '2025-12-30'`);
const rr = await run(at("2026-01-01 10:30"), 120);
eq([rr.from, rr.through], ["2025-12-30", "2026-01-01"], "catch-up spans the year boundary");
const roll = await one(`
  with a as (select (logged_at at time zone 'America/Los_Angeles') l, user_id, activity_type from public.activities where agency_id = $1),
       b as (select (bound_at at time zone 'America/Los_Angeles') l, user_id from public.policies where agency_id = $1 and bound_at is not null)
  select (select count(*) from a where l::date = '2025-12-31')::int dec31,
         (select count(*) from a where l::date = '2026-01-01')::int jan1_acts,
         (select count(distinct user_id) from a where l::date = '2026-01-01' and activity_type in ('touchpoint','quote','contact'))::int jan1_producers,
         (select count(*) from a where l::date = '2026-01-01' and activity_type = 'quote')::int jan1_quotes,
         (select count(*) from b where l >= '2026-01-01' and l < '2026-01-02')::int ytd_bound,
         (select count(*) from a where l >= '2025-12-29' and l < '2026-01-02')::int week_acts,
         (select count(*) from a where l > '2026-01-01 10:30' and l < '2026-01-02')::int
           + (select count(*) from b where l > '2026-01-01 10:30' and l < '2026-01-02')::int after_clock`, [DEMO]);
ok(roll.dec31 > 0 && roll.jan1_acts > 0 && roll.jan1_quotes > 0, "Dec 31 and Jan 1 both populated", JSON.stringify(roll));
ok(roll.jan1_producers >= 3, "Daily on Jan 1 (10:30 AM) shows multi-producer activity");
ok(roll.ytd_bound >= 1, "Monthly and YTD bound production are non-zero on Jan 1");
ok(roll.week_acts > roll.jan1_acts, "Weekly (Mon Dec 29 - Jan 1) spans the year boundary");
eq(roll.after_clock, 0, "nothing dated after the Jan 1 10:30 clock");
await db.exec(`update public.demo_agency_registry set generated_through = (now() at time zone timezone)::date`);
const future = await tryQ(`select public.demo_refresh_run($1, now() + interval '1 day')`, [DEMO]);
eq(code(future), "22023", "a future clock is refused outright");

// ---------------------------------------------------------------------------------------------------
console.log("\nTenant safety: a real agency can never be mutated by demo logic");
const refused = async (label: string, q: string, params: unknown[]) => eq(code(await tryQ(q, params)), "42501", label);
await refused("demo_refresh_run(real agency) raises 42501", `select public.demo_refresh_run($1, now(), 45)`, [REAL]);
await refused("demo_generate_day(real agency) raises 42501", `select public.demo_generate_day($1, current_date, now())`, [REAL]);
await refused("demo_generate_month(real agency) raises 42501", `select public.demo_generate_month($1, current_date, now())`, [REAL]);
await refused("demo_seed_showcase(real agency) raises 42501", `select public.demo_seed_showcase($1, now())`, [REAL]);
await refused("demo_put_policy(real agency) raises 42501",
  `select public.demo_put_policy($1, 'k', $2, $3, 'Auto', 100, 'monthly', now() - interval '1 hour', true, 'issued', now(), now(), $2, 'America/Los_Angeles')`,
  [REAL, U.realProducer, OFF_REAL]);
await refused("demo_assert_demo_agency(null) raises 42501", `select public.demo_assert_demo_agency(null)`, []);
eq(code(await tryQ(`insert into public.demo_agency_registry(agency_id, office_id) values ($1, $2)`, [REAL, OFF_REAL])), "23514",
  "registering a real agency violates the CHECK (registry is pinned to the Demo Agency id)");
eq(code(await tryQ(`update public.demo_agency_registry set agency_id = $1`, [REAL])), "23514", "re-pointing the registry row at a real agency violates the CHECK");
// Even a registry that names a real agency's members can't write outside the Demo Agency.
await db.exec(`update public.demo_agency_registry set producers = producers || jsonb_build_array(jsonb_build_object('id', '${U.realProducer}', 'weight', 5)),
  peer_loggers = peer_loggers || jsonb_build_array('${U.realManager}')`);
await run(at(`${DAY} 17:30`));
const leaked = await one(`select count(*)::int n from public.activities where agency_id = $1 and (user_id = any($2::uuid[]) or logged_by = any($2::uuid[]))`,
  [DEMO, [U.realProducer, U.realManager]]);
eq(leaked.n, 0, "foreign profile ids smuggled into the registry are ignored (roster is joined to the Demo Agency)");
await db.exec(`update public.demo_agency_registry set producers = (select jsonb_agg(e) from jsonb_array_elements(producers) e where e->>'id' <> '${U.realProducer}'),
  peer_loggers = (select jsonb_agg(e) from jsonb_array_elements(peer_loggers) e where e #>> '{}' <> '${U.realManager}')`);

const realCall = await as(U.realManager, () => tryQ(`select public.refresh_demo_agency() r`));
eq([code(realCall), realCall.rows[0]?.r?.status], ["ok", "skipped"], "refresh_demo_agency() from a real agency's manager is a no-op");
const realOwnerCall = await as(U.realOwner, () => tryQ(`select public.refresh_demo_agency() r`));
eq(realOwnerCall.rows[0]?.r?.status, "skipped", "...and from its owner");
for (const [label, q] of [
  ["demo_refresh_run", `select public.demo_refresh_run('${REAL}', now(), 45)`],
  ["demo_generate_day", `select public.demo_generate_day('${DEMO}', current_date, now())`],
  ["demo_seed_showcase", `select public.demo_seed_showcase('${DEMO}', now())`],
  ["demo_put_policy", `select public.demo_put_policy('${DEMO}', 'k', '${U.jordan}', '${OFF_DEMO}', 'Auto', 1, 'monthly', now(), true, null, now(), now(), '${U.jordan}', 'UTC')`],
] as const) {
  eq(code(await as(U.realManager, () => tryQ(q))), "42501", `authenticated cannot EXECUTE ${label} (internal, service-role only)`);
}
eq(code(await as(U.realManager, () => tryQ(`select * from public.demo_agency_registry`))), "42501", "authenticated cannot read the registry");
eq(code(await as(U.jordan, () => tryQ(`delete from public.demo_generated_policies`))), "42501", "authenticated cannot touch the promotion queue");
eq(await realFingerprint(), realBefore, "real agency's activities, policies, settings, office, profiles and IPS rows are byte-identical after every demo operation above");

// ---------------------------------------------------------------------------------------------------
console.log("\nDashboard entry point as Jordan Price (demo session)");
await db.exec(`
  delete from public.activities where agency_id = '${DEMO}' and logged_at >= now() - interval '2 days';
  delete from public.policies where agency_id = '${DEMO}' and coalesce(bound_at, logged_at) >= now() - interval '2 days';
  update public.demo_agency_registry set generated_through = (now() at time zone timezone)::date - 2, last_refreshed_at = null;`);
const jr = await as(U.jordan, () => tryQ(`select public.refresh_demo_agency() r`));
ok(code(jr) === "ok" && jr.rows[0]?.r?.status === "refreshed" && jr.rows[0]?.r?.activities > 0, "Jordan's session load tops the demo up", JSON.stringify(jr.rows[0]?.r ?? jr.err));
const stamped = await one(`select count(*) filter (where logged_by = $2 and user_id <> $2)::int as stamped_jordan,
  count(*) filter (where logged_by is distinct from user_id)::int as peer
  from public.activities where agency_id = $1 and logged_at >= now() - interval '2 days'`, [DEMO, U.jordan]);
eq(stamped.stamped_jordan, 0, "rows generated inside Jordan's request keep their own logged_by (claims cleared; not stamped 'Logged by Jordan')");
const claim = await as(U.jordan, async () => { await tryQ(`select public.refresh_demo_agency()`); return one<{ s: string }>(`select current_setting('request.jwt.claim.sub', true) s`); });
eq(claim.s, U.jordan, "caller's JWT claim is restored after the call");
const again = await as(U.jordan, () => tryQ(`select public.refresh_demo_agency() r`));
eq(again.rows[0]?.r?.status, "fresh", "a second load within 10 minutes is throttled server-side");
eq(demoClient.DEMO_AGENCY_ID, DEMO, "client DEMO_AGENCY_ID matches the id the database pins");
ok(M_NEW.includes(`'${DEMO}'::uuid`) && !/agency_id\s*=\s*any|for\s+each\s+agency/i.test(M_NEW), "migration only ever names the one Demo Agency id");
eq(await realFingerprint(), realBefore, "real agency still untouched after the demo session top-up");

// Cron route delegates to the same generator (one schedule, no double inflation).
const cron = fs.readFileSync(`${APP}/app/api/cron/simulate-demo/route.ts`, "utf8");
ok(/rpc\("demo_refresh_run"/.test(cron) && !/generateDayOfProduction|\.from\("activities"\)\.insert|\.from\("policies"\)\.insert/.test(cron),
  "daily cron calls demo_refresh_run instead of inserting its own random rows");

// ---------------------------------------------------------------------------------------------------
console.log("\nMigration 20261216000000 (policies.contact_method + demo distribution)");
{
  const M_CM = read("20261216000000_rapsheet_contact_method_and_demo.sql");
  const realBeforeCm = await realFingerprint();
  await db.exec("begin;\n" + M_CM + "\ncommit;");
  const snapCm = await snapshot();
  const cmState = () => one<{ f: string }>(`select md5(string_agg(id::text || ':' || coalesce(contact_method, '-'), ',' order by id)) f from public.policies`).then((r) => r.f);
  const stateCm = await cmState();
  await db.exec("begin;\n" + M_CM + "\ncommit;");
  ok(snapCm === (await snapshot()), "applies twice; column, CHECK, functions and grants identical after the 2nd pass");
  eq(await cmState(), stateCm, "2nd apply changes no row's contact_method");
  ok(/policies\.policies_contact_method_check CHECK \(\(\(contact_method IS NULL\) OR \(contact_method = ANY \(ARRAY\['phone'::text, 'text'::text, 'email'::text, 'other'::text\]\)\)\)\)/.test(snapCm),
    "CHECK constraint allows exactly NULL / phone / text / email / other");

  const probe = (v: string | null) => tryQ(`insert into public.policies(agency_id, user_id, office_id, product_line, status, premium_amount, payment_cycle, contact_method)
    values ($1, $2, $3, 'Auto', 'quoted', 1, 'monthly', $4) returning id`, [DEMO, U.graysen, OFF_DEMO, v]);
  const results: string[] = [];
  for (const v of [null, "phone", "text", "email", "other", "fax", "Phone", ""]) results.push(code(await probe(v)));
  eq(results, ["ok", "ok", "ok", "ok", "ok", "23514", "23514", "23514"], "NULL and the 4 methods insert; 'fax', 'Phone' and '' are rejected (23514)");
  await db.exec(`delete from public.policies where agency_id = '${DEMO}' and premium_amount = 1 and product_line = 'Auto' and status = 'quoted'`);

  eq(await realFingerprint(), realBeforeCm, "real agency rows byte-identical (apart from the new, NULL column)");
  eq((await one(`select count(*) filter (where contact_method is not null)::int n from public.policies where agency_id = $1`, [REAL])).n, 0, "no real-agency row was stamped");

  const dist = (await db.query<any>(`select contact_method m, count(*)::int n from public.policies
    where agency_id = $1 and status in ('quoted','bound','issued','not_taken') and coalesce(written_at, logged_at) >= now() - interval '120 days'
    group by 1 order by 2 desc`, [DEMO])).rows;
  const total = dist.reduce((s, r) => s + r.n, 0);
  const share = (m: string | null) => (dist.find((r) => r.m === m)?.n ?? 0) / Math.max(1, total);
  console.log(`  demo last 120 days: ${dist.map((r) => `${r.m ?? "null"} ${r.n}`).join(", ")}`);
  eq(share(null), 0, "every recent demo quote/bind has a contact method");
  ok(dist[0]?.m === "phone" && share("phone") > 0.45 && share("phone") < 0.75 && share("text") > 0.1 && share("email") > 0.05 && share("other") > 0.02,
    "realistic mix: phone leads (45-75%), then text, email, other all present", dist.map((r) => `${r.m}=${(share(r.m) * 100).toFixed(0)}%`).join(" "));
  const byOrigin = await one(`select
      avg((contact_method = 'text')::int) filter (where quote_origin = 'text') text_from_text,
      avg((contact_method = 'text')::int) filter (where quote_origin = 'call') text_from_call
    from public.policies where agency_id = $1 and contact_method is not null`, [DEMO]);
  ok(Number(byOrigin.text_from_text) > 0.6 && Number(byOrigin.text_from_call) < 0.25, "texted leads are mostly worked by text; called leads mostly by phone", JSON.stringify(byOrigin));
  const older = await one(`select count(*) filter (where contact_method is null)::int n from public.policies
    where agency_id = $1 and coalesce(written_at, logged_at) < now() - interval '130 days'`, [DEMO]);
  ok(older.n > 0, "older demo history stays untracked (demonstrates the Reports 'untracked rows' note)", `${older.n} rows`);
  eq((await one(`select public.demo_contact_method('k1', 'call') a, public.demo_contact_method('k1', 'call') b`)).a,
    (await one(`select public.demo_contact_method('k1', 'call') a`)).a, "demo_contact_method is deterministic per key");

  const DAY2 = "2026-11-25";
  await db.exec(`delete from public.policies where agency_id = '${DEMO}' and (coalesce(bound_at, logged_at) at time zone 'America/Los_Angeles')::date = '${DAY2}';
    delete from public.activities where agency_id = '${DEMO}' and (logged_at at time zone 'America/Los_Angeles')::date = '${DAY2}';`);
  await db.exec(`update public.demo_agency_registry set generated_through = '${DAY2}'::date - 1`);
  await run(at(`${DAY2} 17:00`));
  const gen = await one(`select count(*)::int n, count(*) filter (where contact_method is null)::int nulls from public.policies
    where agency_id = $1 and (coalesce(bound_at, logged_at) at time zone 'America/Los_Angeles')::date = $2::date`, [DEMO, DAY2]);
  ok(gen.n > 0 && gen.nulls === 0, "newly generated demo quotes/binds (demo_put_policy) carry a contact method", JSON.stringify(gen));
  await db.exec(`update public.demo_agency_registry set generated_through = (now() at time zone timezone)::date`);
  eq(code(await as(U.realManager, () => tryQ(`select public.demo_contact_method('x', 'call')`))), "42501", "authenticated cannot EXECUTE demo_contact_method");
  eq(await realFingerprint(), realBeforeCm, "real agency still untouched after a post-migration demo run");
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
