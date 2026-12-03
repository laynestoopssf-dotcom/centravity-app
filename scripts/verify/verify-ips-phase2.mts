// IPS & Securities Phase 2 verification: licensing, commission schedules, existing books, VUL, Roam Credits and
// Registered Rep comp plans. Replays the real migration chain into PGlite (Supabase-like stubs), drives the real
// RPCs / RLS as `authenticated`, and checks the real utils/ipsCommissionMath.ts + utils/ipsMath.ts.
// PHASE3=1 also applies 20261201020000 (multi-tenant hardening) underneath the new migration.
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
const cm = await import(`${APP}/utils/ipsCommissionMath.ts`);
const ips = await import(`${APP}/utils/ipsMath.ts`);
const life = await import(`${APP}/utils/lifeCreditsMath.ts`);
type IpsData = import("../../utils/ipsMath.ts").IpsData;

const read = (f: string) => fs.readFileSync(`${APP}/supabase/migrations/${f}`, "utf8").replace(/create extension if not exists pgcrypto;/gi, "");
const CHAIN = [
  "20261102000000_add_annual_business_plans.sql",
  "20261201000000_add_ips_and_life_billing.sql",
  "20261201010000_add_aec_v2_and_life_pif.sql",
];
const AFTER_PHASE3 = ["20261202000000_scope_ips_account_delete.sql", "20261203000000_remove_vul_from_ips.sql"];
const M_NEW = read("20261203010000_ips_revenue_commissions_roam.sql");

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
const near = (a: number, b: number, label: string, eps = 1e-6) => ok(Math.abs(a - b) < eps, label, `got ${a}, want ${b}`);

// ---------------------------------------------------------------------------------------------------
const A = "a0000000-0000-0000-0000-000000000000", B = "b0000000-0000-0000-0000-000000000000";
const OFF_A1 = "a0ff0000-0000-0000-0000-000000000001", OFF_A2 = "a0ff0000-0000-0000-0000-000000000002", OFF_B = "b0ff0000-0000-0000-0000-000000000000";
const U = {
  ownerA: "a1000000-0000-0000-0000-000000000001",
  adminA: "a1000000-0000-0000-0000-000000000002",
  managerA: "a1000000-0000-0000-0000-000000000003",
  producerA: "a1000000-0000-0000-0000-000000000004",
  repA: "a1000000-0000-0000-0000-000000000005",
  rep2A: "a1000000-0000-0000-0000-000000000006",
  bookkeeperA: "a1000000-0000-0000-0000-000000000007",
  ownerB: "b1000000-0000-0000-0000-000000000001",
  repB: "b1000000-0000-0000-0000-000000000002",
};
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
  create table public.profiles(id uuid primary key, agency_id uuid references public.agencies(id), office_id uuid, role text, is_archived boolean default false, first_name text, monthly_target_bound integer default 0);
  create table public.policies(id uuid primary key default gen_random_uuid(), agency_id uuid, user_id uuid, office_id uuid, product_line text not null, status text, premium_amount numeric, payment_cycle text not null, issued_at timestamptz);
  insert into public.agencies(id, name, target_legacy_active, legacy_lvl1_apps, legacy_exotic_plus_total_cred, vc_lvl1_apps) values
    ('${A}','A',true,70,130000,5),('${B}','B',false,0,0,0);
  insert into public.offices(id, agency_id, name) values ('${OFF_A1}','${A}','A North'),('${OFF_A2}','${A}','A South'),('${OFF_B}','${B}','B Main');
  insert into public.profiles(id, agency_id, office_id, role, is_archived, first_name) values
    ('${U.ownerA}','${A}','${OFF_A1}','owner',false,'OwnerA'),
    ('${U.adminA}','${A}','${OFF_A1}','admin',false,'AdminA'),
    ('${U.managerA}','${A}','${OFF_A1}','manager',false,'ManagerA'),
    ('${U.producerA}','${A}','${OFF_A1}','producer',false,'ProducerA'),
    ('${U.repA}','${A}','${OFF_A1}','producer',false,'RepA'),
    ('${U.rep2A}','${A}','${OFF_A2}','producer',false,'Rep2A'),
    ('${U.bookkeeperA}','${A}','${OFF_A1}','bookkeeper',false,'BookA'),
    ('${U.ownerB}','${B}','${OFF_B}','owner',false,'OwnerB'),
    ('${U.repB}','${B}','${OFF_B}','producer',false,'RepB');
`);
for (const f of CHAIN) await db.exec("begin;\n" + read(f) + "\ncommit;");
if (process.env.PHASE3 === "1") {
  const { applyPhase3 } = await import("./phase3-prelude.mts");
  await applyPhase3(db);
  console.log("  (PHASE3=1: 20261201020000 applied underneath)");
}
for (const f of AFTER_PHASE3) await db.exec("begin;\n" + read(f) + "\ncommit;");

// Pre-existing IPS rows (service role): agency A already uses IPS, including an advisory account.
const PRE = { roth: "e0000000-0000-0000-0000-000000000001", adv: "e0000000-0000-0000-0000-000000000002", legacyProducer: "e0000000-0000-0000-0000-000000000003" };
await db.exec(`
  update public.profiles set is_registered_rep = true where id in ('${U.repA}','${U.rep2A}','${U.repB}');
  insert into public.ips_accounts(id, agency_id, office_id, producer_id, client_reference, account_type, opened_date) values
    ('${PRE.roth}','${A}','${OFF_A1}','${U.repA}','Pre Roth','roth_ira','2026-02-01'),
    ('${PRE.adv}','${A}','${OFF_A1}','${U.repA}','Pre Advisory','advisory_brokerage','2026-02-01'),
    ('${PRE.legacyProducer}','${A}','${OFF_A1}','${U.producerA}','Legacy unlicensed','rollover_ira','2026-01-10');
  insert into public.ips_deposits(agency_id, account_id, amount, funded_date) values ('${A}','${PRE.legacyProducer}',40000,'2027-01-10');
`);

const snapshot = async () => (await db.query<{ s: string }>(`
  select string_agg(x, E'\\n' order by x) s from (
    select 'con '||conrelid::regclass||'.'||conname||' '||pg_get_constraintdef(oid) x from pg_constraint where connamespace='public'::regnamespace
    union all select 'pol '||tablename||'.'||policyname||' '||cmd||' '||coalesce(qual,'')||' '||coalesce(with_check,'') from pg_policies where schemaname='public'
    union all select 'col '||table_name||'.'||column_name||' '||data_type||' '||is_nullable||' '||coalesce(column_default,'') from information_schema.columns where table_schema='public'
    union all select 'trg '||tgname||' '||pg_get_triggerdef(oid) from pg_trigger where not tgisinternal
    union all select 'fn '||p.proname||'('||pg_get_function_identity_arguments(p.oid)||') '||md5(p.prosrc) from pg_proc p where p.pronamespace='public'::regnamespace) t`)).rows[0].s;
const agencyRow = async (id: string) => (await db.query<any>(`select * from public.agencies where id=$1`, [id])).rows[0];

console.log("\nMigration 20261203010000");
await db.exec("begin;\n" + M_NEW + "\ncommit;");
const snap1 = await snapshot();
const a1 = await agencyRow(A);
await db.exec("begin;\n" + M_NEW + "\ncommit;");
ok(snap1 === (await snapshot()), "applies twice; schema, policies, triggers and functions identical after the 2nd pass");
eq(await agencyRow(A), a1, "2nd pass changes no agency values");

const colsA = Object.keys(a1);
ok(LEGACY_SUFFIXES.every((s) => colsA.includes(`roam_${s}`) && !colsA.includes(`legacy_${s}`)), "all 15 legacy-prefixed tier columns renamed to roam_*");
eq([a1.roam_lvl1_apps, a1.roam_exotic_plus_total_cred, a1.target_roam_active, a1.vc_lvl1_apps], ["70", "130000", true, "5"],
  "renamed columns keep their values (tiers, toggle); vc_* columns untouched");
ok(!colsA.includes("target_legacy_active") && colsA.includes("target_vc_active"), "legacy toggle renamed to target_roam_active; target_vc_active untouched");
eq([a1.ips_enabled, a1.ips_license_series_6_63, a1.ips_license_variable_products, a1.ips_license_advisory_65], [true, true, false, true],
  "agency with IPS accounts: switched on once (6/63 + advisory, since it has an advisory account)");
const b1 = await agencyRow(B);
eq([b1.ips_enabled, b1.ips_license_series_6_63, b1.ips_license_variable_products, b1.ips_license_advisory_65, Number(b1.ips_roam_credit_multiplier)], [false, false, false, false, 0.03],
  "agency without IPS accounts: everything off, multiplier 0.03");
eq((await db.query<any>(`select id, comp_schedule from public.ips_accounts order by id`)).rows.map((r: any) => r.comp_schedule),
  ["retail_fund_breakpoints", "advisory_aum", "retail_fund_breakpoints"], "existing accounts backfilled with comp_schedule from account_type");
eq(b1.ips_commission_config, cm.DEFAULT_IPS_COMMISSION_CONFIG, "SQL default ips_commission_config == utils DEFAULT_IPS_COMMISSION_CONFIG");
eq(cm.normalizeIpsCommissionConfig(b1.ips_commission_config), cm.DEFAULT_IPS_COMMISSION_CONFIG, "normalizer is the identity on the SQL default");
eq((await db.query<any>(`select public.ips_default_rep_comp_plan() p`)).rows[0].p, cm.DEFAULT_REP_COMP_PLAN, "SQL default rep plan == utils DEFAULT_REP_COMP_PLAN");
const officeA = (await db.query<any>(`select * from public.offices where id=$1`, [OFF_A1])).rows[0];
eq([officeA.ips_existing_trail_book, officeA.ips_existing_trail_rate, officeA.ips_existing_annuity_trail_book, officeA.ips_existing_annuity_trail_rate,
  officeA.ips_existing_advisory_aum_book, officeA.ips_existing_advisory_blended_rate].map(Number), [0, 0.0015, 0, 0.0015, 0, 0.004], "office book defaults: $0 books, 0.15% / 0.15% / 0.40%");

let matrixOk = true;
for (const t of ips.IPS_ACCOUNT_TYPES) {
  const def = (await db.query<any>(`select public.ips_default_comp_schedule($1) s`, [t])).rows[0].s;
  if (def !== cm.defaultCompScheduleFor(t)) matrixOk = false;
  for (const s of cm.IPS_COMP_SCHEDULES) {
    const allowed = (await db.query<any>(`select public.ips_comp_schedule_allowed($1,$2) b`, [t, s])).rows[0].b;
    if (allowed !== cm.compSchedulesForAccountType(t).includes(s)) matrixOk = false;
  }
}
ok(matrixOk, "default schedule + allowed-schedule matrix identical in SQL and utils for all 10 types x 6 schedules");

// Re-run must not re-enable an agency an owner switched off.
await db.exec(`update public.agencies set ips_enabled = false where id='${A}'`);
await db.exec("begin;\n" + M_NEW + "\ncommit;");
eq((await agencyRow(A)).ips_enabled, false, "re-running the migration never switches IPS back on");
await db.exec(`update public.agencies set ips_enabled = true where id='${A}'`);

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
type NewAcct = { office?: string; producer: string; ref: string; type: string; opened: string; lump: number; monthly: number; first?: string | null;
  schedule?: string | null; upfront?: number | null; trail?: number | null; nc?: number };
const create = (a: NewAcct) =>
  tryQ(`select public.ips_create_account($1,$2,$3,$4,$5::date,$6,$7,$8::date,$9,$10,$11,$12,$13) id`,
    [a.office ?? OFF_A1, a.producer, a.ref, a.type, a.opened, a.lump, a.monthly, a.first ?? null, null, a.schedule ?? null, a.upfront ?? null, a.trail ?? null, a.nc ?? 0]);
const create9 = (a: NewAcct) =>
  tryQ(`select public.ips_create_account($1,$2,$3,$4,$5::date,$6,$7,$8::date,$9) id`, [a.office ?? OFF_A1, a.producer, a.ref, a.type, a.opened, a.lump, a.monthly, a.first ?? null, null]);
async function loadIps(agency: string): Promise<IpsData> {
  const accounts = (await db.query<any>(`select id, agency_id, office_id, producer_id, client_reference, account_type, status, opened_date::text, closed_date::text, notes,
    comp_schedule, custom_upfront_rate::float8, custom_annual_trail_rate::float8, non_commissionable_amount::float8 from public.ips_accounts where agency_id=$1`, [agency])).rows;
  const deposits = (await db.query<any>(`select id, account_id, amount::float8 amount, funded_date::text, custom_upfront_rate::float8 from public.ips_deposits where agency_id=$1`, [agency])).rows;
  const schedules = (await db.query<any>(`select id, account_id, monthly_amount::float8 monthly_amount, effective_start_month::text, effective_end_month::text from public.ips_contribution_schedules where agency_id=$1`, [agency])).rows;
  return { accounts, deposits, schedules };
}
const only = (data: IpsData, ids: string[]): IpsData => ({
  accounts: data.accounts.filter((a) => ids.includes(a.id)),
  deposits: data.deposits.filter((d) => ids.includes(d.account_id)),
  schedules: data.schedules.filter((s) => ids.includes(s.account_id)),
});

// ===================================================================================================
console.log("\nSettings guards (owner/admin only, tenant-isolated)");
const setAgency = (uid: string, agency: string, set: string) => as(uid, () => tryQ(`update public.agencies set ${set} where id=$1 returning id`, [agency]));
for (const [label, set] of [["ips_enabled", "ips_enabled = false"], ["a license", "ips_license_variable_products = true"], ["the Roam multiplier", "ips_roam_credit_multiplier = 0.5"],
  ["the commission config", `ips_commission_config = '{"vul":{"target_rate":99}}'`]] as const) {
  const r = await setAgency(U.managerA, A, set);
  ok(!!r.err || r.rows.length === 0, `manager can't change ${label}`, r.err?.code ?? "0 rows");
}
const crossAgency = await setAgency(U.ownerB, A, "ips_enabled = false");
ok((!!crossAgency.err || crossAgency.rows.length === 0) && (await agencyRow(A)).ips_enabled === true, "another agency's owner can't touch agency A's IPS settings");
ok(!(await setAgency(U.adminA, A, "ips_license_variable_products = true")).err, "admin turns on Variable Life & Annuities");
ok(!(await setAgency(U.ownerA, A, "ips_roam_credit_multiplier = 0.03")).err, "owner saves the Roam multiplier");
eq((await setAgency(U.ownerA, A, "ips_roam_credit_multiplier = 2")).err?.code, "23514", "multiplier above 1 rejected (check)");
eq((await setAgency(U.ownerA, A, `ips_commission_config = '[]'`)).err?.code, "23514", "commission config must be a JSON object (check)");
const mgrBook = await as(U.managerA, () => tryQ(`update public.offices set ips_existing_trail_book = 1 where id=$1 returning id`, [OFF_A1]));
ok((!!mgrBook.err || mgrBook.rows.length === 0), "manager can't change an office's IPS books", mgrBook.err?.code ?? "0 rows");
const ownerBBook = await as(U.ownerB, () => tryQ(`update public.offices set ips_existing_trail_book = 1 where id=$1 returning id`, [OFF_A1]));
ok((!!ownerBBook.err || ownerBBook.rows.length === 0), "another agency's owner can't change agency A's books");
ok(!(await as(U.ownerA, () => tryQ(`update public.offices set ips_existing_trail_book = 10000000, ips_existing_annuity_trail_book = 2000000, ips_existing_advisory_aum_book = 5000000 where id=$1`, [OFF_A1]))).err,
  "owner saves office books");
eq(Number((await db.query<any>(`select ips_existing_trail_book b from public.offices where id=$1`, [OFF_A1])).rows[0].b), 10000000, "office trail book stored");

console.log("\nIAR authorization");
eq((await as(U.repA, () => tryQ(`update public.profiles set is_iar_authorized = true where id=$1`, [U.repA]))).err?.code, "42501", "rep can't self-authorize IAR");
eq((await as(U.managerA, () => tryQ(`select public.set_profile_iar_authorized($1, true)`, [U.repA]))).err?.code, "42501", "manager can't grant IAR");
eq((await as(U.ownerB, () => tryQ(`select public.set_profile_iar_authorized($1, true)`, [U.repA]))).err?.code, "42501", "other agency's owner can't grant IAR");
eq((await as(U.ownerA, () => tryQ(`select public.set_profile_iar_authorized($1, true)`, [U.producerA]))).err?.code, "22023", "IAR needs Registered Rep first");
ok(!(await as(U.ownerA, () => tryQ(`select public.set_profile_iar_authorized($1, true)`, [U.repA]))).err, "owner grants IAR to a Registered Rep");
eq((await as(U.ownerB, () => tryQ(`select public.set_profile_iar_authorized($1, true)`, [U.repB]))).err?.code, "22023", "IAR rejected when the agency has no advisory license");
await as(U.ownerA, () => tryQ(`select public.set_profile_iar_authorized($1, true)`, [U.rep2A]));
await as(U.ownerA, () => tryQ(`select public.set_profile_registered_rep($1, false)`, [U.rep2A]));
eq((await db.query<any>(`select is_iar_authorized b from public.profiles where id=$1`, [U.rep2A])).rows[0].b, false, "turning Registered Rep off clears IAR");
await as(U.ownerA, () => tryQ(`select public.set_profile_registered_rep($1, true)`, [U.rep2A]));

console.log("\nAccount gates (licenses, credited rep, schedules)");
const disabledB = await as(U.ownerB, () => create({ office: OFF_B, producer: U.ownerB, ref: "B Roth", type: "roth_ira", opened: "2027-01-05", lump: 1000, monthly: 0 }));
eq(disabledB.err?.code, "42501", "IPS off: account creation blocked");
await db.exec(`update public.agencies set ips_license_variable_products = false where id='${A}'`);
eq((await as(U.repA, () => create({ producer: U.repA, ref: "VA early", type: "variable_annuity", opened: "2027-01-05", lump: 1000, monthly: 0 }))).err?.code, "42501",
  "variable annuity blocked without the Variable Life & Annuities license");
await db.exec(`update public.agencies set ips_license_variable_products = true where id='${A}'`);
await db.exec(`update public.agencies set ips_license_advisory_65 = false where id='${A}'`);
eq((await as(U.ownerA, () => create({ producer: U.ownerA, ref: "Adv early", type: "advisory_brokerage", opened: "2027-01-05", lump: 1000, monthly: 0 }))).err?.code, "42501",
  "advisory account blocked without the Series 65 license");
await db.exec(`update public.agencies set ips_license_advisory_65 = true where id='${A}'`);
eq((await as(U.ownerA, () => create({ producer: U.producerA, ref: "Unlicensed", type: "roth_ira", opened: "2027-01-05", lump: 1000, monthly: 0 }))).err?.code, "42501",
  "crediting an unlicensed producer is hard-blocked");
eq((await as(U.adminA, () => create({ producer: U.adminA, ref: "Admin self", type: "roth_ira", opened: "2027-01-05", lump: 1000, monthly: 0 }))).err?.code, "42501",
  "an admin who isn't a Registered Rep can't be credited");
eq((await as(U.ownerA, () => create({ producer: U.rep2A, ref: "Adv non-IAR", type: "advisory_brokerage", opened: "2027-01-05", lump: 1000, monthly: 0 }))).err?.code, "42501",
  "advisory_aum blocked for a Registered Rep without IAR");
eq((await as(U.repA, () => create({ producer: U.repA, ref: "Bad schedule", type: "roth_ira", opened: "2027-01-05", lump: 1000, monthly: 0, schedule: "annuity_upfront" }))).err?.code, "22023",
  "annuity_upfront can't be used on a Roth IRA");
eq((await as(U.repA, () => create({ producer: U.repA, ref: "Bad rate", type: "roth_ira", opened: "2027-01-05", lump: 1000, monthly: 0, upfront: 101 }))).err?.code, "22023",
  "override rate above 100% rejected");
const old9 = await as(U.repA, () => create9({ producer: U.repA, ref: "Old client", type: "education_529", opened: "2027-01-05", lump: 1000, monthly: 0 }));
ok(!old9.err, "9-argument ips_create_account still works", old9.err?.message);
eq((await db.query<any>(`select comp_schedule s from public.ips_accounts where id=$1`, [old9.rows[0]?.id])).rows[0]?.s, "education_529_breakpoints", "...and defaults the 529 schedule");
ok(!(await as(U.repA, () => tryQ(`select public.ips_set_account_status($1,'paused','2027-02-01')`, [PRE.legacyProducer]))).err,
  "status changes on an older account credited to an unlicensed producer still work");
eq((await as(U.repA, () => tryQ(`update public.ips_accounts set producer_id=$2 where id=$1`, [PRE.roth, U.producerA]))).err?.code, "42501",
  "re-crediting an account to an unlicensed producer is blocked");

// Accounts used by the math checks below (all agency A, 2027).
const mk = async (uid: string, a: NewAcct) => {
  const r = await as(uid, () => create(a));
  ok(!r.err, `create ${a.ref}`, r.err?.message);
  return r.rows[0]?.id as string;
};
const ACC = {
  ret20k: await mk(U.repA, { producer: U.repA, ref: "Retail 20k", type: "taxable_brokerage", opened: "2027-03-10", lump: 20000, monthly: 0 }),
  ret100k: await mk(U.repA, { producer: U.repA, ref: "Retail 100k", type: "rollover_ira", opened: "2027-03-15", lump: 100000, monthly: 0 }),
  ret1m: await mk(U.ownerA, { producer: U.ownerA, ref: "Retail 1M", type: "traditional_ira", opened: "2027-01-02", lump: 1000000, monthly: 0 }),
  edu500k: await mk(U.repA, { producer: U.repA, ref: "529 500k", type: "education_529", opened: "2027-04-01", lump: 500000, monthly: 0 }),
  k401: await mk(U.repA, { producer: U.repA, ref: "401k", type: "plan_401k", opened: "2027-01-01", lump: 120000, monthly: 0 }),
  va: await mk(U.repA, { producer: U.repA, ref: "VA 50k", type: "variable_annuity", opened: "2027-05-01", lump: 50000, monthly: 0 }),
  adv10k: await mk(U.repA, { producer: U.repA, ref: "Adv 10k", type: "advisory_brokerage", opened: "2027-01-01", lump: 10000, monthly: 0 }),
  adv120k: await mk(U.repA, { producer: U.repA, ref: "Adv 120k", type: "advisory_brokerage", opened: "2027-01-01", lump: 120000, monthly: 0 }),
  advMid: await mk(U.repA, { producer: U.repA, ref: "Adv mid-quarter", type: "advisory_brokerage", opened: "2027-02-15", lump: 120000, monthly: 0 }),
  advFee: await mk(U.repA, { producer: U.repA, ref: "Adv reduced fee", type: "rollover_ira", opened: "2027-01-01", lump: 120000, monthly: 0, schedule: "advisory_aum", trail: 0.3 }),
  roa: await mk(U.repA, { producer: U.repA, ref: "ROA 100k", type: "roth_ira", opened: "2027-03-01", lump: 100000, monthly: 0, upfront: 1 }),
  nc: await mk(U.repA, { producer: U.repA, ref: "Replacement", type: "rollover_ira", opened: "2027-06-01", lump: 100000, monthly: 0, nc: 40000 }),
  fifo: await mk(U.repA, { producer: U.repA, ref: "FIFO", type: "rollover_ira", opened: "2027-01-05", lump: 25000, monthly: 0, nc: 40000 }),
  drafts: await mk(U.repA, { producer: U.repA, ref: "Monthly saver", type: "roth_ira", opened: "2027-01-01", lump: 0, monthly: 500, first: "2027-01-01" }),
};
ok(!(await as(U.repA, () => tryQ(`insert into public.ips_deposits(agency_id, account_id, amount, funded_date) values ($1,$2,50000,'2027-02-01')`, [A, ACC.fifo]))).err, "second lump on the FIFO account");
ok(!(await as(U.repA, () => tryQ(`insert into public.ips_deposits(agency_id, account_id, amount, funded_date, custom_upfront_rate) values ($1,$2,30000,'2027-07-01',0)`, [A, ACC.ret100k]))).err,
  "NAV purchase (deposit override 0%) on the 100k account");
const data = await loadIps(A);
const cfg = cm.normalizeIpsCommissionConfig((await agencyRow(A)).ips_commission_config);
const lic = cm.resolveIpsLicensing(await agencyRow(A));
eq([lic.enabled, lic.series663, lic.variableProducts, lic.advisory65, lic.productionUnlocked, lic.roamMultiplier], [true, true, true, true, true, 0.03], "agency A licensing resolves fully on");
const yr = cm.computeIpsRevenue({ data: only(data, []), config: cfg, licensing: lic, offices: [], year: 2027, asOf: new Date(2027, 11, 31) });
eq(yr.total, 0, "no accounts, no books: $0 revenue");

// ===================================================================================================
console.log("\nBreakpoints (cliff tiers)");
const ret = (amt: number) => cm.scheduleUpfrontRate("retail_fund_breakpoints", amt, cfg);
const edu = (amt: number) => cm.scheduleUpfrontRate("education_529_breakpoints", amt, cfg);
eq([ret(20000), ret(24999.99), ret(25000), ret(100000), ret(999999.99), ret(1000000), ret(5000000)], [2.25, 2.25, 2.03, 1.24, 0.56, 0.45, 0.45],
  "retail: $20k 2.25%, $24,999.99 2.25%, $25k 2.03%, $100k 1.24%, $999,999.99 0.56%, $1M 0.45%");
eq([edu(499999.99), edu(500000), edu(2000000)], [1.01, 0, 0], "529: $499,999.99 1.01%, $500k+ 0.00%");
eq([cm.scheduleUpfrontRate("trail_only_12b1", 120000, cfg), cm.scheduleTrailRate("trail_only_12b1", cfg)], [0, 0.15], "401(k) trail-only: 0% upfront, 0.15% trail");
eq([cm.scheduleUpfrontRate("annuity_upfront", 50000, cfg), cm.scheduleTrailRate("annuity_upfront", cfg)], [3, 0], "variable annuity: 3.00% upfront, 0% trail");
eq([cm.scheduleUpfrontRate("zero_comp", 50000, cfg), cm.scheduleTrailRate("zero_comp", cfg)], [0, 0], "zero_comp: 0% / 0%");

const ev = cm.ipsMoneyEvents(data, cfg, ips.fullYearWindow(2027));
const upfrontOf = (id: string) => ev.filter((e: any) => e.accountId === id).reduce((s: number, e: any) => s + e.upfront, 0);
near(upfrontOf(ACC.ret20k), 450, "$20k retail purchase -> $450 (2.25%)");
near(upfrontOf(ACC.ret1m), 4500, "$1M retail purchase -> $4,500 (0.45%)");
near(upfrontOf(ACC.edu500k), 0, "$500k 529 purchase -> $0");
near(upfrontOf(ACC.k401), 0, "$120k 401(k) -> $0 upfront");
near(upfrontOf(ACC.va), 1500, "$50k variable annuity -> $1,500 (3%)");

console.log("\nVariable annuity: full New Money, Roam at 0.03, no Life credit");
const vaOnly = only(data, [ACC.va]);
eq(ips.newMoneyInWindow(vaOnly, ips.fullYearWindow(2027)).total, 50000, "VA counts $50,000 IPS New Money (AEC 2.0 Row 9 input)");
eq(cm.computeIpsRoamCredits(vaOnly, lic, 2027, new Date(2027, 11, 31)).earned, 1500, "VA earns 1,500 Roam Credits (x 0.03)");
const lifeBefore = life.computeLifePremiumCredits({ policies: [], year: 2027, isLife: () => true }).total;
eq(lifeBefore, 0, "VA adds $0 Life Premium Credits (IPS accounts never feed the Life credit engine)");
const aecRpc = await as(U.ownerA, () => tryQ(`select office_id, ytd_new_money::float8 ytd, full_year_projected::float8 fy from public.ips_office_new_money_totals(2027, '2027-12-31')`));
const fy2027 = ips.newMoneyInWindow(data, ips.fullYearWindow(2027)).total;
near(aecRpc.rows.reduce((s: number, r: any) => s + r.fy, 0), fy2027, "ips_office_new_money_totals == utils New Money (non-commissionable excluded on both sides)");

console.log("\nAdvisory fees (quarterly, pro-rated)");
eq([cm.advisoryAnnualFee(10000, cfg), cm.advisoryAnnualFee(14999.99, cfg), cm.advisoryAnnualFee(15000, cfg), cm.advisoryAnnualFee(120000, cfg), cm.advisoryAnnualFee(1000000, cfg)],
  [63, 63, 65.625, 480, 2500], "annual fee: $10k $63 flat, $15k 0.4375%, $120k $480 (0.40%), $1M 0.25%");
const eligible = ips.eligibleDepositAmounts(data);
const accById = (id: string) => data.accounts.find((a) => a.id === id)!;
const qFee = (id: string, q: 1 | 2 | 3 | 4, cutoff?: string) => cm.advisoryQuarterFee(accById(id), data.deposits, data.schedules, eligible, cfg, cm.quarterOf(2027, q), cutoff).fee;
near(qFee(ACC.adv10k, 1), 15.75, "$10k advisory: $63/yr -> $15.75 for a full quarter");
near(qFee(ACC.adv120k, 1), 120, "$120k advisory: $480/yr -> $120.00 per quarter");
near(qFee(ACC.advMid, 1), 120 * 45 / 90, "$120k opened Feb 15: Q1 pro-rated 45 of 90 days -> $60.00");
near(qFee(ACC.adv120k, 2, "2027-05-15"), 120 * 45 / 91, "current quarter to May 15: 45 of 91 days");
near(qFee(ACC.advFee, 1), 120000 * 0.003 / 4, "custom_annual_trail_rate 0.30% on an advisory account -> $90 per quarter");

console.log("\nOverrides: ROA / NAV / non-commissionable");
near(ev.filter((e: any) => e.accountId === ACC.roa).reduce((s: number, e: any) => s + e.upfront, 0), 1000, "account custom_upfront_rate 1.00% on $100k -> $1,000 (not $1,240)");
const navEvents = ev.filter((e: any) => e.accountId === ACC.ret100k);
eq(navEvents.map((e: any) => [e.gross, e.upfrontRate]), [[100000, 1.24], [30000, 0]], "NAV deposit (override 0%) earns 0% while the original $100k purchase keeps 1.24%");
const ncOnly = only(data, [ACC.nc]);
eq(ips.newMoneyInWindow(ncOnly, ips.fullYearWindow(2027)).total, 60000, "$100k with $40k non-commissionable -> $60,000 New Money");
near(upfrontOf(ACC.nc), 60000 * 1.24 / 100, "...upfront: $100k purchase tier (1.24%) on the $60k eligible -> $744");
near(cm.computeIpsRoamCredits(ncOnly, lic, 2027, new Date(2027, 11, 31)).earned, 1800, "...Roam Credits on the $60k only -> 1,800");
eq(data.deposits.filter((d) => d.account_id === ACC.fifo).sort((x, y) => x.funded_date.localeCompare(y.funded_date)).map((d) => eligible.get(d.id)), [0, 35000],
  "FIFO: $40k non-commissionable consumes the first $25k lump, then $15k of the $50k lump");

console.log("\nTrails and agency revenue");
const k401Trail = cm.trailForMonth(accById(ACC.k401), data.deposits, data.schedules, eligible, cfg, ips.monthIndex(2027, 1)).trail;
near(k401Trail, 120000 * 0.0015 / 12, "401(k) $120k: monthly 12b-1 trail = $15.00");
const rev = cm.computeIpsRevenue({ data: only(data, [ACC.k401]), config: cfg, licensing: lic, offices: [], year: 2027, asOf: new Date(2027, 11, 31) });
near(rev.trails, 180, "401(k) $120k: full-year trail $180 (0.15%)");
const revMid = cm.computeIpsRevenue({ data: only(data, [ACC.k401]), config: cfg, licensing: lic, offices: [], year: 2027, asOf: new Date(2027, 5, 15) });
near(revMid.trails, 15 * 5 + 15 * 15 / 30, "as of Jun 15: 5 full months + 15/30 of June");
const books = cm.existingBookRevenue([{ ips_existing_trail_book: 10000000, ips_existing_trail_rate: 0.0015, ips_existing_annuity_trail_book: 2000000, ips_existing_annuity_trail_rate: 0.0015,
  ips_existing_advisory_aum_book: 5000000, ips_existing_advisory_blended_rate: 0.004 }], lic);
eq([books.trail, books.annuityTrail, books.advisory, books.total], [15000, 3000, 20000, 38000], "existing books: $10M x 0.15% + $2M x 0.15% + $5M x 0.40% = $38,000/yr");
const licTrailOnly = cm.resolveIpsLicensing({ ips_enabled: true, ips_license_series_6_63: true });
eq(cm.existingBookRevenue([{ ips_existing_trail_book: 10000000, ips_existing_annuity_trail_book: 2000000, ips_existing_advisory_aum_book: 5000000 }], licTrailOnly).total, 15000,
  "only licensed books count (6/63 only -> trail book only, default 0.15%)");
const revAdv = cm.computeIpsRevenue({ data: only(data, [ACC.adv120k, ACC.ret20k]), config: cfg, licensing: lic, offices: [], year: 2027, asOf: new Date(2027, 11, 31) });
near(revAdv.advisory, 480, "advisory $120k for the full year: $480 (4 quarters)");
near(revAdv.upfront, 450, "...plus $450 upfront on the $20k retail purchase");
near(revAdv.trails, 20000 * 0.0015 * (10 / 12), "...plus the retail trail Mar-Dec (no double count with the advisory account)");

console.log("\nVUL in Life (30% to target, 4% excess, as collected)");
const vulAnnual = cm.vulInstallments({ status: "issued", issued_at: "2027-03-10T12:00:00", premium_amount: 12000, billing_frequency: "annual", payment_cycle: "annual", vul_target_premium: 10000 }, cfg.vul);
near(vulAnnual.reduce((s: number, i: any) => s + i.commission, 0), 3080, "$12k annual premium, $10k target: $10k x 30% + $2k x 4% = $3,080");
const vulMonthly = cm.vulInstallments({ status: "issued", issued_at: "2027-03-10T12:00:00", premium_amount: 12000, billing_frequency: "monthly", payment_cycle: "monthly", vul_target_premium: 10000 }, cfg.vul);
eq(vulMonthly.map((i: any) => Math.round(i.commission * 100) / 100), [300, 300, 300, 300, 300, 300, 300, 300, 300, 300, 40, 40],
  "monthly billing: earned as collected - 10 months at 30%, then 2 excess months at 4%");
eq(vulMonthly[0].month - ips.monthIndex(2027, 3), 0, "first installment lands in the issue month");
const vulBlank = cm.vulInstallments({ status: "issued", issued_at: "2027-03-10T12:00:00", premium_amount: 12000, billing_frequency: "annual", payment_cycle: "annual", vul_target_premium: null, vul_non_commissionable_transfer: 2000 }, cfg.vul);
near(vulBlank.reduce((s: number, i: any) => s + i.commission, 0), 3000, "blank target + $2k non-commissionable transfer: $10k x 30% = $3,000");
eq(cm.vulInstallments({ status: "bound", issued_at: null, premium_amount: 12000, billing_frequency: "annual" }, cfg.vul).length, 0, "unissued VUL earns nothing yet");
const vulQ = cm.vulTotalsInMonths([{ status: "issued", issued_at: "2027-11-10T12:00:00", premium_amount: 4000, billing_frequency: "quarterly", payment_cycle: "monthly" }], cfg.vul,
  ips.monthIndex(2027, 1), ips.monthIndex(2027, 12));
eq([vulQ.collected, vulQ.commission], [1000, 300], "quarterly VUL issued in November: only the Nov installment lands in 2027");

console.log("\nRoam Credits");
const roam = (amount: number, l = lic) => cm.computeIpsRoamCredits({ accounts: [{ id: "x", agency_id: A, office_id: null, producer_id: U.repA, client_reference: "x", account_type: "roth_ira", status: "active", opened_date: "2027-01-02", closed_date: null }],
  deposits: [{ id: "d", account_id: "x", amount, funded_date: "2027-01-02" }], schedules: [] }, l, 2027, new Date(2027, 11, 31)).earned;
eq([roam(1000), roam(100000)], [30, 3000], "$1,000 -> 30 credits; $100,000 -> 3,000 credits (no caps)");
eq(roam(100000, cm.resolveIpsLicensing({ ips_enabled: false, ips_license_series_6_63: true, ips_roam_credit_multiplier: 0.03 })), 0, "ips_enabled off -> 0 credits");
eq(roam(100000, cm.resolveIpsLicensing({ ips_enabled: true, ips_roam_credit_multiplier: 0.03 })), 0, "IPS on but no license -> 0 credits");
const drafts = cm.computeIpsRoamCredits(only(data, [ACC.drafts]), lic, 2027, new Date(2027, 5, 15));
eq([drafts.earned, drafts.projected, drafts.remaining], [90, 180, 90], "$500/mo drafts as of Jun 15: 90 earned YTD, 180 projected full-year (scheduled through Dec 31)");

console.log("\nRep comp plans (RLS)");
const upsertPlan = (uid: string, profile: string, agency: string, config: object) =>
  as(uid, () => tryQ(`insert into public.ips_rep_comp_plans(profile_id, agency_id, config) values ($1,$2,$3::jsonb)
    on conflict (profile_id) do update set config = excluded.config returning profile_id`, [profile, agency, JSON.stringify(config)]));
const planRep = { ...cm.DEFAULT_REP_COMP_PLAN, funds: { mode: "split", rate: 50 }, annuities: { mode: "flat", rate: 1 }, vul: { mode: "split", rate: 40 }, advisory: { mode: "split", rate: 50 } };
ok(!(await upsertPlan(U.ownerA, U.repA, A, planRep)).err, "owner saves repA's IPS & Securities plan");
ok(!(await upsertPlan(U.adminA, U.rep2A, A, { ...cm.DEFAULT_REP_COMP_PLAN, funds: { mode: "flat", rate: 1 } })).err, "admin saves rep2A's plan");
ok(!!(await upsertPlan(U.ownerA, U.producerA, A, cm.DEFAULT_REP_COMP_PLAN)).err, "no plan for an unlicensed producer (RLS)");
ok(!!(await upsertPlan(U.managerA, U.repA, A, cm.DEFAULT_REP_COMP_PLAN)).err, "manager can't write plans");
ok(!!(await upsertPlan(U.ownerB, U.repA, A, cm.DEFAULT_REP_COMP_PLAN)).err, "other agency's owner can't write agency A's plans");
ok(!!(await upsertPlan(U.ownerB, U.repA, B, cm.DEFAULT_REP_COMP_PLAN)).err, "...nor re-home agency A's rep into agency B");
const repUpdOwn = await as(U.repA, () => tryQ(`update public.ips_rep_comp_plans set config = '{}' where profile_id=$1 returning profile_id`, [U.repA]));
ok(!!repUpdOwn.err || repUpdOwn.rows.length === 0, "a rep can't edit their own plan");
const seen = async (uid: string) => (await as(uid, () => tryQ(`select profile_id from public.ips_rep_comp_plans order by profile_id`))).rows.map((r) => r.profile_id);
eq(await seen(U.repA), [U.repA], "repA reads only their own plan");
eq(await seen(U.producerA), [], "an unlicensed producer reads no plans");
eq((await seen(U.managerA)).length, 2, "manager (payroll viewer) reads the team's plans");
eq((await seen(U.bookkeeperA)).length, 2, "bookkeeper (payroll) reads the team's plans");
eq(await seen(U.ownerB), [], "another agency reads none of agency A's plans");

console.log("\nPayroll feed (no client references, scoped)");
const feed = async (uid: string) => (await as(uid, () => tryQ(`select public.ips_commission_feed() f`))).rows[0]?.f as any;
const fOwner = await feed(U.ownerA);
eq(fOwner.accounts.length, data.accounts.length, "owner: every agency A account");
ok(fOwner.accounts.every((a: any) => !("client_reference" in a) && !("notes" in a)), "feed rows carry no client_reference or notes");
ok((await feed(U.repA)).accounts.every((a: any) => a.producer_id === U.repA) && (await feed(U.repA)).accounts.length > 0, "Registered Rep: only accounts credited to them");
eq((await feed(U.producerA)).accounts.length, 0, "unlicensed producer: nothing");
eq((await feed(U.bookkeeperA)).accounts.length, data.accounts.length, "bookkeeper (payroll): every account");
eq((await feed(U.ownerB)).accounts.length, 0, "agency B (IPS off): nothing, and never agency A's rows");

console.log("\nRep payouts");
const vulPolicies = [{ user_id: U.repA, status: "issued", issued_at: "2027-03-10T12:00:00", product_line: "Variable Universal Life", premium_amount: 12000, billing_frequency: "monthly", payment_cycle: "monthly", vul_target_premium: 10000 }];
const members: Record<string, any> = Object.fromEntries((await db.query<any>(`select id, role, is_registered_rep, is_iar_authorized, is_archived from public.profiles`)).rows.map((m: any) => [m.id, m]));
const payout = (id: string, month: number, plan: any = planRep, d: IpsData = data, year = 2027) =>
  cm.computeRepIpsPayout({ member: members[id], plan: plan ? cm.normalizeRepCompPlan(plan) : null, licensing: lic, config: cfg, data: d, vulPolicies, year, month });
const line = (p: any, b: string) => p.lines.find((l: any) => l.bucket === b);
const marRep = payout(U.repA, 3, planRep, only(data, [ACC.ret100k, ACC.ret20k]));
near(line(marRep, "funds").agencyCommission, 1240 + 450, "March: agency upfront on repA's $100k + $20k purchases = $1,690");
near(line(marRep, "funds").payout, 845, "Mode A split 50% of agency net -> $845, in the funded month");
near(line(payout(U.repA, 4, planRep, only(data, [ACC.ret100k, ACC.ret20k])), "funds").payout, 0, "nothing in April (no purchase)");
near(line(payout(U.repA, 5, planRep, only(data, [ACC.va])), "annuities").payout, 500, "Mode B flat 1% of the $50k VA funded -> $500");
near(line(payout(U.repA, 3), "vul").payout, 120, "VUL: 40% of the March installment's $300 -> $120 (as collected)");
near(line(payout(U.repA, 12), "vul").payout, 120, "VUL December (installment 10) still within target -> $120");
near(line(payout(U.repA, 1, planRep, data, 2028), "vul").payout, 16, "VUL January 2028 (installment 11) is excess: 40% x $40 -> $16");
near(line(payout(U.repA, 3, planRep, data, 2028), "vul").payout, 0, "VUL year-1 installments stop after 12 months");
near(line(payout(U.repA, 3, planRep, only(data, [ACC.adv120k])), "advisory").payout, 60, "advisory (IAR rep): 50% of the $120 Q1 fee lands in March -> $60");
near(line(payout(U.repA, 2, planRep, only(data, [ACC.adv120k])), "advisory").payout, 0, "...and nothing in February");
const rep2 = payout(U.rep2A, 3, { ...cm.DEFAULT_REP_COMP_PLAN }, { ...data, accounts: data.accounts.map((a) => (a.id === ACC.adv120k ? { ...a, producer_id: U.rep2A } : a)) });
ok(!line(rep2, "advisory").allowed && line(rep2, "advisory").payout === 0, "non-IAR rep: advisory bucket $0");
ok(!line(rep2, "trails").allowed && line(rep2, "trails").payout === 0, "non-IAR rep: ongoing trails bucket $0");
const unl = payout(U.producerA, 1, planRep);
ok(unl.unlicensed && unl.payout === 0 && unl.lines.every((l: any) => l.payout === 0), "unlicensed producer with a legacy credited account: hard $0");
const noPlan = payout(U.rep2A, 3, null, { ...data, accounts: data.accounts.map((a) => (a.id === ACC.ret20k ? { ...a, producer_id: U.rep2A } : a)) });
ok(noPlan.missingPlan && noPlan.payout === 0, "registered rep with no plan: $0 until one is set");
const own = payout(U.ownerA, 1, planRep, only(data, [ACC.ret1m]));
ok(own.isOwner && !own.missingPlan && Math.abs(line(own, "funds").payout - 4500) < 1e-6 && Math.abs(own.payout - own.agencyCommission) < 0.01,
  "owner: their own production at 100% of agency commission, never a plan split", `${own.payout} / ${own.agencyCommission}`);
const roll = cm.summarizeIpsPayroll([own, marRep]);
eq([roll.ownerProduction, roll.staffPayroll], [own.payout, marRep.payout], "payroll total excludes the owner (owner production reported separately)");

console.log("\nLicensing helpers");
const none = cm.resolveIpsLicensing({ ips_enabled: false, ips_license_series_6_63: true, ips_license_variable_products: true, ips_license_advisory_65: true });
eq([none.productionUnlocked, none.vulSplit, none.roamMultiplier], [false, false, 0], "master off: no IPS tab, no VUL split, no Roam");
const onlyVar = cm.resolveIpsLicensing({ ips_enabled: true, ips_license_variable_products: true });
eq(cm.accountTypesForLicensing(onlyVar, ips.IPS_ACCOUNT_TYPES), ["variable_annuity"], "Variable only: the modal offers variable_annuity only");
eq(cm.accountTypesForLicensing(licTrailOnly, ips.IPS_ACCOUNT_TYPES).includes("vul"), false, "VUL is never an IPS account type");
eq(cm.compSchedulesForLicensing("roth_ira", licTrailOnly), ["retail_fund_breakpoints", "trail_only_12b1", "zero_comp"], "advisory_aum only selectable on IRAs with the Series 65 license");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
