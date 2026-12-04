// Peer activity logging, Pivot ledger rows, IPS advisory display math and Summit Pack math.
// Replays the migration chain (incl. 20261201020000 multi-tenant hardening, which the new migration's helpers
// come from) into PGlite with Supabase-like stubs, drives the real triggers / RLS as `authenticated`, and
// checks the real utils/peerLogging.ts, utils/ipsCommissionMath.ts and utils/summitChaseMath.ts.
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
const peer = await import(`${APP}/utils/peerLogging.ts`);
const cm = await import(`${APP}/utils/ipsCommissionMath.ts`);
const ips = await import(`${APP}/utils/ipsMath.ts`);
const summit = await import(`${APP}/utils/summitChaseMath.ts`);
const { formatDollars } = await import(`${APP}/utils/formatNumber.ts`);
type IpsData = import("../../utils/ipsMath.ts").IpsData;

const read = (f: string) => fs.readFileSync(`${APP}/supabase/migrations/${f}`, "utf8").replace(/create extension if not exists pgcrypto;/gi, "");
const CHAIN = [
  "20261102000000_add_annual_business_plans.sql",
  "20261201000000_add_ips_and_life_billing.sql",
  "20261201010000_add_aec_v2_and_life_pif.sql",
];
const AFTER_PHASE3 = ["20261202000000_scope_ips_account_delete.sql", "20261203000000_remove_vul_from_ips.sql", "20261203010000_ips_revenue_commissions_roam.sql"];
const M_NEW = read("20261204000000_peer_logging_pivots_and_print.sql");

let pass = 0, fail = 0;
const ok = (cond: boolean, label: string, extra = "") => {
  if (cond) pass++; else fail++;
  console.log(`${cond ? "  PASS" : "  FAIL"}  ${label}${extra ? `  (${extra})` : ""}`);
};
const canon = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, canon((v as any)[k])])) : v;
const eq = (a: unknown, b: unknown, label: string) => {
  const A = JSON.stringify(canon(a)), B = JSON.stringify(canon(b));
  ok(A === B, label, A === B ? "" : `got ${A}, want ${B}`);
};
const near = (a: number, b: number, label: string, eps = 1e-9) => ok(Math.abs(a - b) < eps, label, `got ${a}, want ${b}`);

// ---------------------------------------------------------------------------------------------------
const A = "a0000000-0000-0000-0000-000000000000", B = "b0000000-0000-0000-0000-000000000000";
const OFF_A1 = "a0ff0000-0000-0000-0000-000000000001", OFF_A2 = "a0ff0000-0000-0000-0000-000000000002", OFF_B = "b0ff0000-0000-0000-0000-000000000000";
const U = {
  ownerA: "a1000000-0000-0000-0000-000000000001",
  adminA: "a1000000-0000-0000-0000-000000000002",
  managerA: "a1000000-0000-0000-0000-000000000003",
  producerA: "a1000000-0000-0000-0000-000000000004",
  peerA: "a1000000-0000-0000-0000-000000000005",
  repA: "a1000000-0000-0000-0000-000000000006",
  rep2A: "a1000000-0000-0000-0000-000000000007",
  bookkeeperA: "a1000000-0000-0000-0000-000000000008",
  archivedA: "a1000000-0000-0000-0000-000000000009",
  ownerB: "b1000000-0000-0000-0000-000000000001",
  producerB: "b1000000-0000-0000-0000-000000000002",
};
const NAMES: Record<string, string> = Object.fromEntries(Object.entries(U).map(([k, v]) => [v, k]));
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
    payment_cycle text not null, issued_at timestamptz, notes text, logged_at timestamptz default now());
  create table public.activities(id uuid primary key default gen_random_uuid(), agency_id uuid, user_id uuid, office_id uuid, activity_type text, communication_method text,
    pivoted_to_line text, client_identifier_hash text, client_identifier_ciphertext text, client_identifier_iv text, notes text, logged_at timestamptz default now());
  insert into public.agencies(id, name) values ('${A}','Summit Ridge Agency'),('${B}','Other Agency');
  insert into public.offices(id, agency_id, name) values ('${OFF_A1}','${A}','A North'),('${OFF_A2}','${A}','A South'),('${OFF_B}','${B}','B Main');
  insert into public.profiles(id, agency_id, office_id, role, is_archived, first_name, last_name) values
    ('${U.ownerA}','${A}','${OFF_A1}','owner',false,'Olivia','Owner'),
    ('${U.adminA}','${A}','${OFF_A1}','admin',false,'Ada','Admin'),
    ('${U.managerA}','${A}','${OFF_A1}','manager',false,'Max','Manager'),
    ('${U.producerA}','${A}','${OFF_A1}','producer',false,'Pat','Producer'),
    ('${U.peerA}','${A}','${OFF_A2}','producer',false,'Graysen','Peer'),
    ('${U.repA}','${A}','${OFF_A1}','producer',false,'Riley','Rep'),
    ('${U.rep2A}','${A}','${OFF_A2}','producer',false,'Remy','Rep'),
    ('${U.bookkeeperA}','${A}','${OFF_A1}','bookkeeper',false,'Bea','Books'),
    ('${U.archivedA}','${A}','${OFF_A1}','producer',true,'Arch','Ived'),
    ('${U.ownerB}','${B}','${OFF_B}','owner',false,'Otto','OwnerB'),
    ('${U.producerB}','${B}','${OFF_B}','producer',false,'Bo','ProducerB');
`);
for (const f of CHAIN) await db.exec("begin;\n" + read(f) + "\ncommit;");
const { applyPhase3 } = await import("./phase3-prelude.mts");
await applyPhase3(db);
for (const f of AFTER_PHASE3) await db.exec("begin;\n" + read(f) + "\ncommit;");

// Live-like RLS on activities/policies: agency-scoped reads/updates, plus a wide-open legacy INSERT policy so the
// cross-agency checks prove the new RESTRICTIVE policy / trigger block it regardless of other permissive policies.
await db.exec(`
  alter table public.activities enable row level security;
  alter table public.policies enable row level security;
  create policy stub_select on public.activities for select to authenticated using (agency_id = public.current_profile_agency_id());
  create policy stub_update on public.activities for update to authenticated using (agency_id = public.current_profile_agency_id()) with check (agency_id = public.current_profile_agency_id());
  create policy legacy_insert_open on public.activities for insert to authenticated with check (true);
  create policy stub_select on public.policies for select to authenticated using (agency_id = public.current_profile_agency_id());
  create policy stub_update on public.policies for update to authenticated using (agency_id = public.current_profile_agency_id()) with check (agency_id = public.current_profile_agency_id());
  create policy legacy_insert_open on public.policies for insert to authenticated with check (true);
  insert into public.activities(id, agency_id, user_id, office_id, activity_type) values ('c0000000-0000-0000-0000-000000000001','${A}','${U.producerA}','${OFF_A1}','touchpoint');
`);

const snapshot = async () => (await db.query<{ s: string }>(`
  select string_agg(x, E'\\n' order by x) s from (
    select 'con '||conrelid::regclass||'.'||conname||' '||pg_get_constraintdef(oid) x from pg_constraint where connamespace='public'::regnamespace
    union all select 'pol '||tablename||'.'||policyname||' '||permissive||' '||cmd||' '||coalesce(qual,'')||' '||coalesce(with_check,'') from pg_policies where schemaname='public'
    union all select 'col '||table_name||'.'||column_name||' '||data_type||' '||is_nullable||' '||coalesce(column_default,'') from information_schema.columns where table_schema='public'
    union all select 'trg '||tgname||' '||pg_get_triggerdef(oid) from pg_trigger where not tgisinternal
    union all select 'fn '||p.proname||'('||pg_get_function_identity_arguments(p.oid)||') '||md5(p.prosrc) from pg_proc p where p.pronamespace='public'::regnamespace) t`)).rows[0].s;

await db.exec(`
  grant usage on schema public, auth to authenticated;
  grant select, insert, update, delete on all tables in schema public to authenticated;
  grant execute on function auth.uid() to authenticated;
`);
async function as<T>(uid: string, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false);`);
  try { return await fn(); } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`); }
}
const tryQ = async (q: string, params: unknown[] = []) => {
  try { return { rows: (await db.query<Record<string, unknown>>(q, params)).rows, err: null as null | { code?: string; message: string } }; }
  catch (e: any) { return { rows: [] as Record<string, unknown>[], err: { code: e.code, message: e.message } }; }
};

console.log("\nNegative control (before 20261204000000)");
// No RETURNING on cross-agency probes: RETURNING also applies the SELECT policy and would raise 42501 by itself.
const rawInsert = (actor: string, table: "activities" | "policies", agency: string, user: string) =>
  as(actor, () => tryQ(table === "activities"
    ? `insert into public.activities(agency_id, user_id, activity_type) values ($1,$2,'touchpoint')`
    : `insert into public.policies(agency_id, user_id, product_line, status, premium_amount, payment_cycle) values ($1,$2,'Auto','quoted',100,'monthly')`, [agency, user]));
const leak = await rawInsert(U.producerA, "activities", B, U.producerB);
ok(!leak.err, "without the new migration, the legacy open INSERT policy lets agency A's producer write into agency B", leak.err?.code);
await db.exec(`delete from public.activities where agency_id='${B}'`);

console.log("\nMigration 20261204000000");
await db.exec("begin;\n" + M_NEW + "\ncommit;");
const snap1 = await snapshot();
await db.exec("begin;\n" + M_NEW + "\ncommit;");
ok(snap1 === (await snapshot()), "applies twice; columns, constraints, policies, triggers and functions identical after the 2nd pass");
const col = async (t: string, c: string) => (await db.query<any>(`select data_type, is_nullable, column_default from information_schema.columns where table_schema='public' and table_name=$1 and column_name=$2`, [t, c])).rows[0];
eq(await col("agencies", "allow_peer_activity_logging"), { data_type: "boolean", is_nullable: "NO", column_default: "true" }, "agencies.allow_peer_activity_logging boolean NOT NULL DEFAULT true");
eq(await col("activities", "logged_by"), { data_type: "uuid", is_nullable: "YES", column_default: "auth.uid()" }, "activities.logged_by uuid, nullable, default auth.uid()");
eq(await col("policies", "logged_by"), { data_type: "uuid", is_nullable: "YES", column_default: "auth.uid()" }, "policies.logged_by uuid, nullable, default auth.uid()");
eq((await db.query<any>(`select allow_peer_activity_logging v from public.agencies order by id`)).rows.map((r: any) => r.v), [true, true], "existing agencies default to peer logging on");
eq((await db.query<any>(`select logged_by from public.activities where id='c0000000-0000-0000-0000-000000000001'`)).rows[0].logged_by, null, "historical rows keep logged_by null (= self-logged)");
const restrictive = (await db.query<any>(`select tablename, policyname from pg_policies where schemaname='public' and permissive='RESTRICTIVE' order by 1,2`)).rows;
eq(restrictive.map((r: any) => `${r.tablename}.${r.policyname}`), ["activities.activities_insert_agency_isolation", "policies.policies_insert_agency_isolation"],
  "RESTRICTIVE agency-isolation INSERT policies on activities and policies");

type Act = { agency?: string; user: string; type: string; office?: string; line?: string | null; loggedBy?: string };
const logAct = (actor: string, a: Act) =>
  as(actor, () => tryQ(
    `insert into public.activities(agency_id, user_id, office_id, activity_type, pivoted_to_line, client_identifier_hash, client_identifier_ciphertext, client_identifier_iv${a.loggedBy ? ", logged_by" : ""})
     values ($1,$2,$3,$4,$5,$6,$7,$8${a.loggedBy ? ",$9" : ""}) returning id, user_id, logged_by`,
    [a.agency ?? A, a.user, a.office ?? OFF_A1, a.type, a.line ?? null, a.type === "pivot" ? "h:abc" : null, a.type === "pivot" ? "ct:xyz" : null, a.type === "pivot" ? "iv:123" : null,
      ...(a.loggedBy ? [a.loggedBy] : [])]));
const logPol = (actor: string, p: { agency?: string; user: string; line?: string; status?: string; premium?: number }) =>
  as(actor, () => tryQ(
    `insert into public.policies(agency_id, user_id, office_id, product_line, status, premium_amount, payment_cycle) values ($1,$2,$3,$4,$5,$6,'monthly') returning id, user_id, logged_by`,
    [p.agency ?? A, p.user, OFF_A1, p.line ?? "Auto", p.status ?? "quoted", p.premium ?? 1200]));
const setPeer = (actor: string, agency: string, on: boolean) =>
  as(actor, () => tryQ(`update public.agencies set allow_peer_activity_logging = $2 where id=$1 returning id`, [agency, on]));
const peerSetting = async (agency: string) => (await db.query<any>(`select allow_peer_activity_logging v from public.agencies where id=$1`, [agency])).rows[0].v;
const code = (r: { err: null | { code?: string } }) => r.err?.code ?? "ok";

// ===================================================================================================
console.log("\nPeer logging ON (default)");
const self = await logAct(U.producerA, { user: U.producerA, type: "touchpoint" });
eq([code(self), self.rows[0]?.logged_by], ["ok", U.producerA], "producer logs their own Touch; logged_by stamped server-side");
const peerConvo = await logAct(U.producerA, { user: U.peerA, type: "contact", office: OFF_A2 });
eq([code(peerConvo), peerConvo.rows[0]?.user_id, peerConvo.rows[0]?.logged_by], ["ok", U.peerA, U.producerA], "producer credits a Convo to a teammate; credited = teammate, logged_by = producer");
const pivotForOwner = await logAct(U.producerA, { user: U.ownerA, type: "pivot", line: "Life" });
eq(code(pivotForOwner), "ok", "producer credits a Pivot to the Owner");
const pivotSelfPeer = await logAct(U.peerA, { user: U.peerA, type: "pivot", line: "Commercial", office: OFF_A2 });
eq(code(pivotSelfPeer), "ok", "teammate logs their own Pivot");
const quoteForPeer = await logPol(U.producerA, { user: U.peerA, line: "Auto", status: "quoted" });
eq([code(quoteForPeer), quoteForPeer.rows[0]?.logged_by], ["ok", U.producerA], "producer credits a Quote to a teammate (policies.logged_by = producer)");
const boundForPeer = await logPol(U.producerA, { user: U.peerA, line: "Fire", status: "bound", premium: 900 });
eq(code(boundForPeer), "ok", "producer credits a Bound app to a teammate");
const spoof = await logAct(U.producerA, { user: U.peerA, type: "touchpoint", loggedBy: U.managerA });
eq(spoof.rows[0]?.logged_by, U.producerA, "a client-supplied logged_by is overwritten with auth.uid() (no spoofing)");
eq(code(await logAct(U.producerA, { user: U.archivedA, type: "touchpoint" })), "42501", "a peer can't credit an archived teammate");
eq(code(await logAct(U.producerA, { user: U.bookkeeperA, type: "touchpoint" })), "42501", "nobody can credit a bookkeeper");
eq(code(await logAct(U.bookkeeperA, { user: U.producerA, type: "touchpoint" })), "42501", "a bookkeeper can't log for a teammate");
eq(code(await logAct(U.archivedA, { user: U.archivedA, type: "touchpoint" })), "42501", "an archived member can't log at all");

console.log("\nCross-agency hard block (42501)");
eq(code(await logAct(U.producerA, { user: U.producerB, type: "touchpoint" })), "42501", "crediting another agency's producer into agency A: 42501");
eq(code(await rawInsert(U.producerA, "activities", B, U.producerB)), "42501",
  "inserting into agency B (even with a wide-open legacy INSERT policy, no RETURNING): 42501");
eq(code(await rawInsert(U.producerA, "policies", B, U.producerB)), "42501", "same for policies: 42501");
eq(code(await rawInsert(U.ownerB, "activities", A, U.producerA)), "42501", "agency B's owner can't log into agency A: 42501");
eq(code(await rawInsert(U.ownerB, "activities", B, U.ownerA)), "42501", "agency B's owner can't credit agency A's owner into agency B: 42501");
await db.exec(`alter table public.activities disable trigger activities_guard_attribution`);
eq(code(await rawInsert(U.producerA, "activities", B, U.producerB)), "42501", "with the guard trigger disabled, the RESTRICTIVE policy alone still blocks it");
await db.exec(`alter table public.activities enable trigger activities_guard_attribution`);
eq((await db.query<any>(`select count(*)::int n from public.activities where agency_id='${B}'`)).rows[0].n, 0, "no rows landed in agency B");

console.log("\nSetting guard (owner/admin only, tenant-isolated)");
const mgrToggle = await setPeer(U.managerA, A, false);
ok((mgrToggle.err?.code === "42501" || mgrToggle.rows.length === 0) && (await peerSetting(A)) === true, "manager can't change the peer-logging setting", code(mgrToggle));
const prodToggle = await setPeer(U.producerA, A, false);
ok((!!prodToggle.err || prodToggle.rows.length === 0) && (await peerSetting(A)) === true, "producer can't change it", code(prodToggle));
const crossToggle = await setPeer(U.ownerB, A, false);
ok((!!crossToggle.err || crossToggle.rows.length === 0) && (await peerSetting(A)) === true, "another agency's owner can't change agency A's setting", code(crossToggle));
ok(!(await setPeer(U.adminA, A, false)).err && (await peerSetting(A)) === false, "admin switches peer logging off");
ok(!(await setPeer(U.ownerA, A, true)).err && (await peerSetting(A)) === true, "owner switches it back on");
ok(!(await as(U.managerA, () => tryQ(`update public.agencies set timezone='America/Denver' where id=$1`, [A]))).err, "a manager's other settings saves (setting unchanged) still pass the guard");
ok(!(await setPeer(U.ownerA, A, false)).err, "owner switches peer logging off");

console.log("\nPeer logging OFF");
const offPeer = await logAct(U.producerA, { user: U.peerA, type: "pivot", line: "Life" });
ok(offPeer.err?.code === "42501" && /Peer activity logging is off/.test(offPeer.err.message), "producer can't credit a teammate (42501, 'Peer activity logging is off')", code(offPeer));
eq(code(await logPol(U.producerA, { user: U.peerA })), "42501", "...nor a Quote / Bound app");
eq(code(await logAct(U.producerA, { user: U.producerA, type: "contact" })), "ok", "producer still logs for themselves");
const mgrForPeer = await logAct(U.managerA, { user: U.producerA, type: "touchpoint" });
eq([code(mgrForPeer), mgrForPeer.rows[0]?.logged_by], ["ok", U.managerA], "manager still logs for a producer (logged_by = manager)");
eq(code(await logAct(U.managerA, { user: U.archivedA, type: "quote" })), "ok", "manager may credit an archived teammate (historical clean-up)");
eq(code(await logAct(U.ownerA, { user: U.peerA, type: "contact", office: OFF_A2 })), "ok", "owner logs for a teammate");
eq(code(await logAct(U.adminA, { user: U.ownerA, type: "touchpoint" })), "ok", "admin logs for the Owner");
await db.exec(`update public.agencies set custom_roles = '[{"id":"manager","permissions":{"view_agency_dash":false}},{"id":"producer","permissions":{"view_agency_dash":true}}]' where id='${A}'`);
eq(code(await logAct(U.managerA, { user: U.producerA, type: "touchpoint" })), "42501", "custom role: a manager without view_agency_dash is a peer (blocked while off)");
eq(code(await logAct(U.peerA, { user: U.producerA, type: "touchpoint" })), "ok", "custom role: a producer granted view_agency_dash may log for others");

console.log("\nJS <-> SQL parity (canManageAgencyRows == user_can_view_agency_rows)");
const parity = async () => {
  const agency = (await db.query<any>(`select custom_roles, allow_peer_activity_logging from public.agencies where id=$1`, [A])).rows[0];
  const members = (await db.query<any>(`select id, role, is_archived from public.profiles where agency_id=$1`, [A])).rows;
  const bad: string[] = [];
  for (const m of members) {
    const sql = (await as(m.id, () => tryQ(`select public.user_can_view_agency_rows($1) b`, [A]))).rows[0]?.b;
    if (sql !== peer.canManageAgencyRows(m, agency)) bad.push(`${NAMES[m.id]} sql=${sql}`);
  }
  return bad;
};
eq(await parity(), [], "custom roles: identical for every agency A member");
await db.exec(`update public.agencies set custom_roles = '[]' where id='${A}'`);
eq(await parity(), [], "default roles: identical for every agency A member");
const agencyOff = { allow_peer_activity_logging: false, custom_roles: [] };
const agencyOn = { allow_peer_activity_logging: true, custom_roles: [] };
const prof = (role: string, extra: object = {}) => ({ id: "x", role, is_archived: false, ...extra });
eq([peer.canLogForOthers(prof("producer"), agencyOff), peer.canLogForOthers(prof("manager"), agencyOff), peer.canLogForOthers(prof("producer"), agencyOn),
  peer.canLogForOthers(prof("bookkeeper"), agencyOn), peer.canLogForOthers(prof("producer", { is_archived: true }), agencyOn), peer.canLogForOthers(prof("owner"), {})],
  [false, true, true, false, false, false], "canLogForOthers: off->managers only; on->everyone active; never bookkeeper/archived; hidden before the migration");
const recips = peer.peerRecipients((await db.query<any>(`select id, role, is_archived, first_name, last_name from public.profiles where agency_id=$1`, [A])).rows,
  { id: U.producerA, first_name: "Pat", last_name: "Producer", role: "producer" });
ok(recips[0].id === U.producerA && !recips.some((m: any) => m.id === U.archivedA || m.id === U.bookkeeperA) && recips.some((m: any) => m.id === U.ownerA),
  "peerRecipients: self first, Owner included, archived + bookkeeper excluded");

console.log("\nlogged_by on update, credit moves");
ok(!(await setPeer(U.ownerA, A, true)).err, "owner switches peer logging back on");
const ownRow = (await logAct(U.producerA, { user: U.producerA, type: "touchpoint" })).rows[0].id as string;
await as(U.producerA, () => tryQ(`update public.activities set notes='edited', logged_by=$2 where id=$1`, [ownRow, U.managerA]));
eq((await db.query<any>(`select notes, logged_by from public.activities where id=$1`, [ownRow])).rows[0], { notes: "edited", logged_by: U.producerA },
  "editing a row never changes logged_by (frozen on update)");
const peerRowId = peerConvo.rows[0].id as string;
eq(code(await as(U.producerA, () => tryQ(`update public.activities set user_id=$2 where id=$1`, [peerRowId, U.producerA]))), "42501",
  "a producer can't move a teammate's credit to themselves");
eq(code(await as(U.producerA, () => tryQ(`update public.activities set user_id=$2 where id=$1`, [ownRow, U.peerA]))), "ok",
  "a producer may hand their own row to a teammate while peer logging is on");
eq(code(await as(U.managerA, () => tryQ(`update public.activities set user_id=$2 where id=$1`, [peerRowId, U.repA]))), "ok", "a manager re-credits any row");
eq((await db.query<any>(`select user_id, logged_by from public.activities where id=$1`, [peerRowId])).rows[0], { user_id: U.repA, logged_by: U.producerA },
  "...and the original logger is kept");
eq(code(await as(U.managerA, () => tryQ(`update public.activities set user_id=$2 where id=$1`, [peerRowId, U.producerB]))), "42501", "re-crediting into another agency: 42501");

console.log("\nVUL recipient gate (Variable Life & Annuities license on)");
await db.exec(`update public.agencies set ips_enabled = true, ips_license_series_6_63 = true, ips_license_variable_products = true, ips_license_advisory_65 = true where id='${A}';
  update public.profiles set is_registered_rep = true where id in ('${U.repA}','${U.rep2A}');`);
const vul = "Variable Universal Life";
eq(code(await logPol(U.producerA, { user: U.producerA, line: vul, status: "bound" })), "42501", "an unlicensed producer can't be credited a VUL (self)");
eq(code(await logPol(U.producerA, { user: U.repA, line: vul, status: "bound" })), "ok", "a producer may credit a VUL to an active Registered Rep (peer)");
eq(code(await logPol(U.managerA, { user: U.peerA, line: "VUL", status: "quoted" })), "42501", "a manager can't credit a VUL to an unlicensed producer");
eq(code(await logPol(U.producerA, { user: U.ownerA, line: vul })), "ok", "the Owner may always be credited a VUL");
const autoQuote = (await logPol(U.peerA, { user: U.peerA, line: "Auto" })).rows[0].id as string;
eq(code(await as(U.peerA, () => tryQ(`update public.policies set product_line=$2 where id=$1`, [autoQuote, vul]))), "42501",
  "switching an unlicensed producer's quote to VUL is blocked");
eq(code(await as(U.peerA, () => tryQ(`update public.policies set status='bound' where id=$1`, [autoQuote]))), "ok", "ordinary status edits are untouched");
await db.exec(`update public.profiles set is_archived = true where id='${U.rep2A}'`);
eq(code(await logPol(U.managerA, { user: U.rep2A, line: vul })), "42501", "an archived Registered Rep can't be credited a VUL");
await db.exec(`update public.profiles set is_archived = false where id='${U.rep2A}'`);
await db.exec(`update public.agencies set ips_license_variable_products = false where id='${A}'`);
eq(code(await logPol(U.producerA, { user: U.producerA, line: vul })), "ok", "license off: VUL isn't gated (no securities program)");
await db.exec(`update public.agencies set ips_license_variable_products = true where id='${A}'`);
const lines = ["Variable Universal Life", "VUL", "vul - accumulation", "Life - VUL", "variable  universal", "Universal Life", "Variable Annuity", "Vulcan Fire", "Whole Life", ""];
const sqlVul = (await db.query<any>(`select l, public.is_variable_universal_life(l) b from unnest($1::text[]) l`, [lines])).rows.map((r: any) => r.b);
eq(sqlVul, lines.map((l) => peer.isVulProduct(l)), "is_variable_universal_life (SQL) == isVulProduct (utils) on 10 product-line spellings");
const agencyRow = (await db.query<any>(`select * from public.agencies where id=$1`, [A])).rows[0];
const memberRows = (await db.query<any>(`select * from public.profiles where agency_id=$1`, [A])).rows;
eq(memberRows.map((m: any) => [NAMES[m.id], peer.vulRecipientAllowed(m, agencyRow)]).filter(([, b]: any) => b).map(([n]: any) => n).sort(),
  ["ownerA", "rep2A", "repA"], "vulRecipientAllowed (UI) offers exactly the Owner and active Registered Reps");

console.log("\nIPS account recipient gates (Registered Rep / IAR)");
const createIps = (actor: string, producer: string, type: string, ref: string) =>
  as(actor, () => tryQ(`select public.ips_create_account($1,$2,$3,$4,$5::date,$6,$7,$8::date,$9,$10,$11,$12,$13) id`,
    [OFF_A1, producer, ref, type, "2027-01-05", 45000, 0, null, null, null, null, null, 0]));
ok(!(await as(U.ownerA, () => tryQ(`select public.set_profile_iar_authorized($1, true)`, [U.repA]))).err, "owner grants IAR to repA");
eq(code(await createIps(U.ownerA, U.peerA, "roth_ira", "Unlicensed recipient")), "42501", "an IPS account can't be credited to an unlicensed producer");
eq(code(await createIps(U.ownerA, U.rep2A, "advisory_brokerage", "Non-IAR advisory")), "42501", "an advisory account can't be credited to a Registered Rep without IAR");
eq(code(await createIps(U.ownerA, U.rep2A, "roth_ira", "Rep Roth")), "ok", "a Roth can be credited to a Registered Rep");
eq(code(await createIps(U.ownerA, U.repA, "advisory_brokerage", "IAR advisory")), "ok", "an advisory account can be credited to an IAR-authorized rep");
eq(code(await createIps(U.ownerB, U.repA, "roth_ira", "Cross agency")), "42501", "another agency can't create an account for agency A's rep");

console.log("\nPivots in the Data Ledger (query + scoped delete)");
const ledgerQ = `select id, user_id, logged_by, office_id, activity_type, pivoted_to_line, client_identifier_hash, client_identifier_ciphertext, client_identifier_iv
  from public.activities where agency_id=$1 and activity_type = any($2) order by logged_at desc`;
const LEDGER_TYPES = ["touchpoint", "inbound_call", "contact", "pivot", "quote", "complex_res", "cross_sell"];
const pivots = (await as(U.peerA, () => tryQ(ledgerQ, [A, LEDGER_TYPES]))).rows.filter((r) => r.activity_type === "pivot");
ok(pivots.length >= 2 && pivots.every((p) => p.pivoted_to_line && p.client_identifier_ciphertext && p.client_identifier_iv && p.client_identifier_hash),
  "Ledger query returns Pivot rows with pivoted_to_line + E2EE identifier columns", `${pivots.length} pivots`);
const ownerPivot = pivots.find((p) => p.id === pivotForOwner.rows[0].id)!;
const nameOf = (id: string) => memberRows.find((m: any) => m.id === id) ? peer.memberName(memberRows.find((m: any) => m.id === id)) : null;
eq([peer.loggedByLabel(ownerPivot as any, nameOf), peer.loggedByLabel(pivots.find((p) => p.id === pivotSelfPeer.rows[0].id) as any, nameOf)],
  ["Logged by Pat Producer", null], "'Logged by Pat Producer' on the peer-logged Pivot; nothing on a self-logged one");
eq(peer.loggedByLabel({ user_id: U.peerA, logged_by: null }, nameOf), null, "historical rows (logged_by null) show no 'Logged by'");
eq((await as(U.ownerB, () => tryQ(ledgerQ, [A, LEDGER_TYPES]))).rows.length, 0, "another agency reads none of agency A's ledger rows");
const del = (actor: string, id: string) => as(actor, () => tryQ(`delete from public.activities where id=$1 returning id`, [id]));
eq((await del(U.producerA, ownerPivot.id as string)).rows.length, 0, "the logger can't delete a Pivot credited to someone else (RLS filters silently -> UI toast)");
eq((await del(U.ownerB, ownerPivot.id as string)).rows.length, 0, "another agency's owner can't delete it");
eq((await del(U.bookkeeperA, ownerPivot.id as string)).rows.length, 0, "a bookkeeper can't delete it");
eq((await del(U.peerA, pivotSelfPeer.rows[0].id as string)).rows.length, 1, "a producer deletes their own Pivot");
eq((await del(U.managerA, ownerPivot.id as string)).rows.length, 1, "a manager deletes any Pivot in the agency");
const extraPivot = (await logAct(U.peerA, { user: U.peerA, type: "pivot", line: "Health", office: OFF_A2 })).rows[0].id as string;
eq((await del(U.ownerA, extraPivot)).rows.length, 1, "the Owner deletes any Pivot");

// ===================================================================================================
console.log("\nIPS advisory display ($45,000 advisory_aum)");
const cfg = cm.DEFAULT_IPS_COMMISSION_CONFIG;
const lic = cm.resolveIpsLicensing({ ips_enabled: true, ips_license_series_6_63: true, ips_license_variable_products: true, ips_license_advisory_65: true });
near(cm.advisoryAnnualFee(45000, cfg), 196.875, "$45,000 -> 0.4375% tier -> $196.875/yr");
const acct = (id: string, opened: string, type = "advisory_brokerage", extra: object = {}) => ({ id, agency_id: A, office_id: OFF_A1, producer_id: U.repA, client_reference: id,
  account_type: type, status: "active", opened_date: opened, closed_date: null, comp_schedule: null, custom_upfront_rate: null, custom_annual_trail_rate: null, non_commissionable_amount: 0, ...extra });
const dep = (account: string, amount: number, date: string) => ({ id: `d-${account}`, account_id: account, amount, funded_date: date, custom_upfront_rate: null });
const advData: IpsData = { accounts: [acct("adv", "2027-01-01"), acct("advMid", "2027-02-15")] as any, deposits: [dep("adv", 45000, "2027-01-01"), dep("advMid", 45000, "2027-02-15")] as any, schedules: [] };
const elig = ips.eligibleDepositAmounts(advData);
const qf = (id: string, q: 1 | 2 | 3 | 4, cutoff?: string) => cm.advisoryQuarterFee(advData.accounts.find((a) => a.id === id)!, advData.deposits, advData.schedules, elig, cfg, cm.quarterOf(2027, q), cutoff);
near(qf("adv", 1).fee, 49.21875, "full quarter: $196.875 / 4 = $49.21875/qtr");
const mid = qf("advMid", 1);
eq([mid.daysActive, mid.daysInQuarter], [45, 90], "opened Feb 15: active 45 of 90 Q1 days");
near(mid.fee, 49.21875 * 45 / 90, "exact daily proration: $49.21875 x 45/90 = $24.609375");
near(qf("adv", 2, "2027-05-15").fee, 49.21875 * 45 / 91, "current quarter through May 15: $49.21875 x 45/91");
const rr = cm.computeIpsRunRates({ data: advData, config: cfg, licensing: lic, year: 2027, asOf: new Date(2027, 5, 30) });
const r1 = rr.byAccount.get("adv")!;
eq([r1.schedule, r1.balance], ["advisory_aum", 45000], "run-rate: advisory_aum at a $45,000 balance");
near(r1.annual, 196.875, "run-rate $196.875/yr");
near(r1.quarterly, 49.21875, "run-rate $49.21875/qtr");
ok(cm.isZeroUpfrontSchedule("advisory_aum") && cm.isZeroUpfrontSchedule("trail_only_12b1") && !cm.isZeroUpfrontSchedule("retail_fund_breakpoints"),
  "$0-upfront schedules (run-rate first): advisory_aum, trail_only_12b1");
const money = (n: number) => formatDollars(n, { decimals: Number.isInteger(n) ? 0 : 2 });
const cents = (n: number) => Math.round(n * 100) / 100;
eq(`${money(cents(r1.annual))}/yr · ${money(cents(r1.annual / 4))}/qtr`, "$196.88/yr · $49.22/qtr", "Est. Comm cell reads '$196.88/yr · $49.22/qtr'");
const ytd = cm.computeIpsRevenue({ data: only(advData, ["adv"]), config: cfg, licensing: lic, offices: [], year: 2027, asOf: new Date(2027, 5, 30) });
near(ytd.advisory, 98.4375, "YTD accrued through Jun 30: 2 quarters = $98.4375 ('$98.44 YTD accrued')");
const closed = cm.computeIpsRunRates({ data: { ...advData, accounts: advData.accounts.map((a: any) => a.id === "adv" ? { ...a, status: "closed", closed_date: "2027-03-31" } : a) }, config: cfg, licensing: lic, year: 2027, asOf: new Date(2027, 5, 30) });
eq(closed.byAccount.get("adv")?.annual ?? 0, 0, "a closed account has no forward run-rate");
const no65 = cm.computeIpsRunRates({ data: advData, config: cfg, licensing: cm.resolveIpsLicensing({ ips_enabled: true, ips_license_series_6_63: true }), year: 2027, asOf: new Date(2027, 5, 30) });
eq(no65.advisoryAnnual, 0, "without the Series 65 license the advisory run-rate is $0");
const trailData: IpsData = { accounts: [acct("k", "2027-01-01", "plan_401k"), acct("r", "2027-01-01", "taxable_brokerage")] as any, deposits: [dep("k", 120000, "2027-01-01"), dep("r", 20000, "2027-01-01")] as any, schedules: [] };
const tr = cm.computeIpsRunRates({ data: trailData, config: cfg, licensing: lic, year: 2027, asOf: new Date(2027, 5, 30) });
near(tr.byAccount.get("k")!.annual, 180, "401(k) $120k trail-only: $180/yr run-rate (0.15%)");
near(tr.byAccount.get("r")!.annual, 30, "retail $20k: '+ $30/yr trail' under the $450 upfront");
near(rr.annual + tr.annual, rr.advisoryAnnual + tr.trailAnnual + rr.trailAnnual, "summary run-rate = advisory + trails");

function only(data: IpsData, ids: string[]): IpsData {
  return { accounts: data.accounts.filter((a) => ids.includes(a.id)), deposits: data.deposits.filter((d) => ids.includes(d.account_id)), schedules: data.schedules.filter((s) => ids.includes(s.account_id)) };
}

// ===================================================================================================
console.log("\nSummit Pack math (summitChaseMath)");
const E = (id: string, name: string, apps: number, premium: number) => ({ id, name, apps, premium });
const team = [E("g", "Graysen", 5, 3000), E("a", "Alex", 3, 2400), E("s", "Sam", 2, 1760), E("z", "Zoe", 0, 0)];
eq(summit.formatChasePill(summit.chaseFor(team, "a", "apps")), "#2 in Apps · 2 behind Graysen (#1)", "#2 chasing #1 in Apps");
eq(summit.formatChasePill(summit.chaseFor(team, "s", "premium")), "#3 in Premium · $640 behind Alex (#2)", "#3 chasing #2 in Premium");
eq(summit.formatChasePill(summit.chaseFor(team, "g", "apps")), "#1 in Apps · +2 ahead of Alex (#2)", "#1 shows the lead margin");
eq(summit.formatChasePill(summit.chaseFor(team, "z", "apps")), "#4 in Apps · 2 behind Sam (#3)", "a $0 producer still sees the next rung");
eq(summit.formatPackLeader(summit.packLeaderFor(team, "apps")), "🏔️ #1 Graysen · 5 Apps (+2 ahead of #2)", "Pack Leader summary (Owner hidden from the board)");
const tiedTop = [E("g", "Graysen", 4, 1000), E("a", "Alex", 4, 900), E("s", "Sam", 1, 100)];
eq(summit.formatChasePill(summit.chaseFor(tiedTop, "g", "apps")), "Tied #1 in Apps with Alex", "tie at #1");
eq(summit.formatPackLeader(summit.packLeaderFor(tiedTop, "apps")), "🏔️ Tied #1 · Alex & Graysen · 4 Apps each", "tied Pack Leaders");
eq(summit.formatChasePill(summit.chaseFor(tiedTop, "s", "apps")), "#3 in Apps · 3 behind Alex & Graysen (#1)", "chasing a tied rung names both");
const tiedMid = [E("g", "Graysen", 5, 0), E("a", "Alex", 2, 0), E("s", "Sam", 2, 0)];
eq(summit.formatChasePill(summit.chaseFor(tiedMid, "s", "apps")), "Tied #2 in Apps · 3 behind Graysen (#1)", "tied below #1 (competition rank 1, 2, 2)");
eq(summit.rankSummit(tiedMid, "apps").map((e: any) => e.rank), [1, 2, 2], "competition ranking 1, 2, 2");
const zero = [E("g", "Graysen", 0, 0), E("a", "Alex", 0, 0)];
eq(summit.formatChasePill(summit.chaseFor(zero, "a", "apps")), "No apps yet — first sale takes #1", "all-zero board");
eq(summit.formatPackLeader(summit.packLeaderFor(zero, "apps")), "No bound production yet this period — first sale takes #1", "all-zero Pack Leader -> empty-state copy");
eq(summit.formatChasePill(summit.chaseFor([E("g", "Graysen", 1, 500)], "g", "apps")), "#1 in Apps · +1 ahead of the pack", "a lone producer leads the pack");
eq(summit.chaseFor(team, "owner", "apps").kind, "unranked", "an Owner hidden from the board is unranked (never chased)");
eq(summit.formatPackLeader(summit.packLeaderFor([E("g", "Graysen", 1, 500), E("a", "Alex", 0, 0)], "apps")), "🏔️ #1 Graysen · 1 App (+1 ahead of #2)", "singular 'App'");
eq(summit.rankSummit([E("x", "X", Number.NaN, -50), E("y", "Y", 1, 10)], "premium").map((e: any) => e.value), [10, 0], "NaN / negative values count as 0");

const ids = team.map((e) => e.id);
eq([summit.resolveChaseTarget({ selectedProducer: "a", viewerId: "g", participantIds: ids }), summit.resolveChaseTarget({ selectedProducer: "all", viewerId: "s", participantIds: ids }),
  summit.resolveChaseTarget({ selectedProducer: "all", viewerId: "owner", participantIds: ids }), summit.resolveChaseTarget({ selectedProducer: "owner", viewerId: "g", participantIds: ids })],
  [{ mode: "chase", targetId: "a" }, { mode: "chase", targetId: "s" }, { mode: "pack" }, { mode: "pack" }],
  "chase target: filtered rep > signed-in participant > Pack Leader (hidden Owner / filtered non-participant)");

const goal = summit.summitShares(team, "apps", 20);
eq([goal.total, goal.denominator, goal.scaledToGoal, goal.goalPct, goal.segments.map((s: any) => s.width), goal.remainderWidth, goal.segments.map((s: any) => s.share)],
  [10, 20, true, 50, [25, 15, 10], 50, [50, 30, 20]], "scaled to a 20-app goal: widths 25/15/10, 50% left to climb, shares of the team 50/30/20");
const over = summit.summitShares(team, "apps", 8);
eq([over.denominator, over.goalPct, over.remainderWidth, over.segments.reduce((s: number, x: any) => s + x.width, 0)], [10, 125, 0, 100], "past the goal: bar fills to 100%, 125% of goal");
const norm = summit.summitShares(team, "premium", 0);
near(norm.segments.reduce((s: number, x: any) => s + x.width, 0), 100, "no goal: normalized to 100% of the team total", 1e-9);
eq([norm.scaledToGoal, norm.goalPct, norm.segments.length], [false, null, 3], "...$0 producers get no segment");
const empty = summit.summitShares(zero, "apps", 10);
eq([empty.segments.length, empty.total, empty.remainderWidth], [0, 0, 100], "empty period: no segments, empty bar");
eq(summit.formatSegmentTooltip(goal.segments[0], "apps"), "Graysen · 5 Apps (50%) · $3,000 Premium", "tooltip (Apps): [Name] · X Apps (Y%) · $Z Premium");
eq(summit.formatSegmentTooltip(norm.segments[0], "premium"), "Graysen · 5 Apps · $3,000 Premium (42%)", "tooltip (Premium): share follows the active metric");
eq(summit.SUMMIT_EMPTY_COPY, "No bound production yet this period — first sale takes #1", "empty-state copy");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
