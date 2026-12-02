// AEC 2.0 Phase 2 verification.
// Replays the real migrations (annual plans -> IPS/billing -> AEC 2.0) into PGlite with Supabase-like stubs, drives the
// real RPCs as `authenticated`, and checks the real utils/aec2Math.ts / lifeCreditsMath.ts / ipsMath.ts.
import { register } from "node:module";
import { PGlite } from "@electric-sql/pglite";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

// The app's TS sources use extensionless relative imports ("./lifeCreditsMath"); resolve them to .ts.
register(
  "data:text/javascript," +
    encodeURIComponent(
      `export async function resolve(s, c, next) { try { return await next(s, c); } catch (e) { if (s.startsWith(".") && !s.endsWith(".ts")) return next(s + ".ts", c); throw e; } }`
    )
);
const APP = path.resolve(fileURLToPath(import.meta.url), "../../..");
const aec = await import(`${APP}/utils/aec2Math.ts`);
const life = await import(`${APP}/utils/lifeCreditsMath.ts`);
const ips = await import(`${APP}/utils/ipsMath.ts`);
const { aec2LinearRate, evaluateAec2, computeAec2Scorecard, normalizeAec2Config, defaultAec2Config, buildAec2Metrics, buildOfficeAec2Scorecards, validateAec2Config, AEC2_EARNING_ROWS } = aec;

const read = (f: string) => fs.readFileSync(`${APP}/supabase/migrations/${f}`, "utf8").replace(/create extension if not exists pgcrypto;/gi, "");
const M_PLANS = read("20261102000000_add_annual_business_plans.sql");
const M_IPS = read("20261201000000_add_ips_and_life_billing.sql");
const M_AEC2 = read("20261201010000_add_aec_v2_and_life_pif.sql");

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
const pct = (v: number) => v.toFixed(2);

// ---------------------------------------------------------------------------------------------------
const A = "a0000000-0000-0000-0000-000000000000", B = "b0000000-0000-0000-0000-000000000000";
const OFF_A1 = "a0ff0000-0000-0000-0000-000000000001", OFF_A2 = "a0ff0000-0000-0000-0000-000000000002", OFF_B = "b0ff0000-0000-0000-0000-000000000000";
const U = {
  ownerA: "a1000000-0000-0000-0000-000000000001",
  adminA: "a1000000-0000-0000-0000-000000000002",
  managerA: "a1000000-0000-0000-0000-000000000003",
  producerA: "a1000000-0000-0000-0000-000000000004",
  repA: "a1000000-0000-0000-0000-000000000005",
  archivedAdminA: "a1000000-0000-0000-0000-000000000006",
  ownerB: "b1000000-0000-0000-0000-000000000001",
};

const db = new PGlite();
await db.exec(`
  create role authenticated; create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create table public.agencies(id uuid primary key, name text, custom_roles jsonb default '[]', custom_product_lines jsonb, current_vc_rate numeric default 0);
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
  insert into public.agencies(id, name, custom_product_lines) values
    ('${A}','A','[{"name":"Legacy Protector","parent":"Life"},{"name":"Commercial Auto","parent":"Commercial"},{"name":"Auto","parent":"Auto"}]'),
    ('${B}','B',null);
  insert into public.offices(id, agency_id, name) values ('${OFF_A1}','${A}','A North'),('${OFF_A2}','${A}','A South'),('${OFF_B}','${B}','B Main');
  insert into public.profiles(id, agency_id, office_id, role, is_archived, first_name) values
    ('${U.ownerA}','${A}','${OFF_A1}','owner',false,'OwnerA'),
    ('${U.adminA}','${A}','${OFF_A1}','admin',false,'AdminA'),
    ('${U.managerA}','${A}','${OFF_A1}','manager',false,'ManagerA'),
    ('${U.producerA}','${A}','${OFF_A1}','producer',false,'ProducerA'),
    ('${U.repA}','${A}','${OFF_A1}','producer',false,'RepA'),
    ('${U.archivedAdminA}','${A}','${OFF_A1}','admin',true,'GoneAdmin'),
    ('${U.ownerB}','${B}','${OFF_B}','owner',false,'OwnerB');
`);
await db.exec("begin;\n" + M_PLANS + "\ncommit;");
await db.exec("begin;\n" + M_IPS + "\ncommit;");

// Rows that exist BEFORE the AEC 2.0 migration (Phase 1 already added billing_frequency default 'annual').
const P = {
  lifeMonthly: "c0000000-0000-0000-0000-000000000001",   // Life, payment monthly, billing default annual -> backfill billing monthly
  lifeQuarterlyAnnual: "c0000000-0000-0000-0000-000000000002", // Life, billing quarterly, payment annual -> backfill payment monthly
  lifeAnnual: "c0000000-0000-0000-0000-000000000003",    // Life, annual/annual -> untouched
  customLife: "c0000000-0000-0000-0000-000000000004",    // custom "Legacy Protector" (parent Life), payment monthly -> billing monthly
  autoMonthly: "c0000000-0000-0000-0000-000000000005",   // Auto, payment monthly -> never touched
  commAuto: "c0000000-0000-0000-0000-000000000006",      // "Commercial Auto" -> Commercial, never touched
  bWholeLife: "c0000000-0000-0000-0000-000000000007",    // agency B (no custom lines) "Whole Life" -> fallback Life
};
await db.exec(`
  insert into public.policies(id, agency_id, office_id, product_line, status, premium_amount, payment_cycle, billing_frequency) values
    ('${P.lifeMonthly}','${A}','${OFF_A1}','Life','issued',1200,'monthly','annual'),
    ('${P.lifeQuarterlyAnnual}','${A}','${OFF_A1}','Life','issued',2400,'annual','quarterly'),
    ('${P.lifeAnnual}','${A}','${OFF_A1}','Life','issued',600,'annual','annual'),
    ('${P.customLife}','${A}','${OFF_A1}','Legacy Protector','bound',900,'monthly','annual'),
    ('${P.autoMonthly}','${A}','${OFF_A1}','Auto','bound',800,'monthly','annual'),
    ('${P.commAuto}','${A}','${OFF_A1}','Commercial Auto','bound',800,'monthly','annual'),
    ('${P.bWholeLife}','${B}','${OFF_B}','Whole Life','issued',500,'monthly','annual');
`);

const snapshot = async () => (await db.query<{ s: string }>(`
  select string_agg(x, E'\\n' order by x) s from (
    select 'con '||conrelid::regclass||'.'||conname||' '||pg_get_constraintdef(oid) x from pg_constraint where connamespace='public'::regnamespace
    union all select 'col '||table_name||'.'||column_name||' '||data_type||' '||is_nullable||' '||coalesce(column_default,'') from information_schema.columns where table_schema='public'
    union all select 'trg '||tgname||' '||pg_get_triggerdef(oid) from pg_trigger where not tgisinternal
    union all select 'fn '||p.proname||'('||pg_get_function_identity_arguments(p.oid)||') '||md5(p.prosrc) from pg_proc p where p.pronamespace='public'::regnamespace) t`)).rows[0].s;
const policyRows = async () => (await db.query<any>(`select id, product_line, payment_cycle, billing_frequency from public.policies order by id`)).rows;
const billing = async (id: string) => (await db.query<any>(`select payment_cycle, billing_frequency from public.policies where id=$1`, [id])).rows[0];

console.log("\nMigration 20261201010000");
await db.exec("begin;\n" + M_AEC2 + "\ncommit;");
const snap1 = await snapshot();
const rows1 = await policyRows();
await db.exec("begin;\n" + M_AEC2 + "\ncommit;");
ok(snap1 === (await snapshot()), "applies twice; schema/constraints/triggers/functions identical after 2nd pass");
eq(await policyRows(), rows1, "2nd pass changes no policy rows (backfill is a no-op on re-run)");
const cols = (await db.query<any>(`select column_name, data_type, is_nullable, column_default from information_schema.columns where table_name='offices' and column_name in ('prior_pif_life','prev_month_lapse_life','ytd_lapse_cancel_life','aec_v2_config') order by column_name`)).rows;
eq(cols.map((c: any) => [c.column_name, c.data_type, c.is_nullable]), [["aec_v2_config", "jsonb", "NO"], ["prev_month_lapse_life", "numeric", "NO"], ["prior_pif_life", "numeric", "NO"], ["ytd_lapse_cancel_life", "numeric", "NO"]],
  "offices gains prior_pif_life / prev_month_lapse_life / ytd_lapse_cancel_life (numeric NOT NULL) + aec_v2_config jsonb NOT NULL");
const legacyCols = (await db.query<any>(`select count(*)::int n from information_schema.columns where table_name='offices' and column_name in ('current_vc_rate','vc_min_auto_gain','vc_max_auto_gain','vc_min_fire_gain','vc_max_fire_gain','vc_min_fs_comm','vc_max_fs_comm')`)).rows[0].n;
eq(legacyCols, 7, "legacy 2026 AEC columns (current_vc_rate + 6 vc_*) all preserved");
const sqlDefault = (await db.query<any>(`select aec_v2_config c from public.offices where id=$1`, [OFF_A1])).rows[0].c;
eq(sqlDefault, defaultAec2Config(), "existing offices get the default AEC 2.0 config (SQL default == utils/aec2Math defaultAec2Config)");
ok(Object.values(sqlDefault.benchmarks).every((r: any) => r.min === null && (r.max === undefined || r.max === null) && (r.target === undefined || r.target === null)),
  "every default min/target/max is null (never 0)");
eq((await db.query<any>(`select (select aec_v2_config from public.annual_business_plans limit 0) is null x`)).rows.length, 1, "annual_business_plans.aec_v2_config exists");
eq((await (async () => { try { await db.exec(`update public.offices set aec_v2_config='[]' where id='${OFF_A1}'`); return null; } catch (e: any) { return e.code; } })()), "23514", "offices.aec_v2_config must be a jsonb object (check constraint)");
if (process.env.PHASE3 === "1") {
  const { applyPhase3 } = await import("./phase3-prelude.mts");
  await applyPhase3(db);
  console.log("  (PHASE3=1: 20261201020000 applied on top)");
}

// ===================================================================================================
console.log("\nLife billing: backfill + trigger keep billing_frequency and payment_cycle aligned");
eq(await billing(P.lifeMonthly), { payment_cycle: "monthly", billing_frequency: "monthly" }, "backfill: Life payment 'monthly' + default billing 'annual' -> billing 'monthly'");
eq(await billing(P.lifeQuarterlyAnnual), { payment_cycle: "monthly", billing_frequency: "quarterly" }, "backfill: Life billing 'quarterly' + payment 'annual' -> payment 'monthly'");
eq(await billing(P.lifeAnnual), { payment_cycle: "annual", billing_frequency: "annual" }, "backfill: Life annual/annual untouched");
eq(await billing(P.customLife), { payment_cycle: "monthly", billing_frequency: "monthly" }, "backfill: custom line 'Legacy Protector' (parent Life) is treated as Life");
eq(await billing(P.bWholeLife), { payment_cycle: "monthly", billing_frequency: "monthly" }, "backfill: agency without custom lines - 'Whole Life' resolves to Life by fallback");
eq(await billing(P.autoMonthly), { payment_cycle: "monthly", billing_frequency: "annual" }, "backfill: Auto row never touched");
eq(await billing(P.commAuto), { payment_cycle: "monthly", billing_frequency: "annual" }, "backfill: 'Commercial Auto' (parent Commercial) never touched");

const ins = async (line: string, payment: string, bill?: string) =>
  (await db.query<any>(`insert into public.policies(agency_id, office_id, product_line, status, premium_amount, payment_cycle${bill ? ", billing_frequency" : ""}) values ($1,$2,$3,'bound',100,$4${bill ? ",$5" : ""}) returning id, payment_cycle, billing_frequency`,
    bill ? [A, OFF_A1, line, payment, bill] : [A, OFF_A1, line, payment])).rows[0];
let r = await ins("Life", "monthly");
eq([r.payment_cycle, r.billing_frequency], ["monthly", "monthly"], "insert (legacy writer): Life payment 'monthly', no billing -> billing 'monthly'");
r = await ins("Life", "annual");
eq([r.payment_cycle, r.billing_frequency], ["annual", "annual"], "insert (legacy writer): Life payment 'annual', no billing -> billing 'annual'");
r = await ins("Term Life", "annual", "semi_annual");
eq([r.payment_cycle, r.billing_frequency], ["monthly", "semi_annual"], "insert (new UI): explicit billing 'semi_annual' wins -> payment 'monthly'");
const lifeId = r.id;
const upd = async (id: string, set: string) => (await db.query<any>(`update public.policies set ${set} where id=$1 returning payment_cycle, billing_frequency`, [id])).rows[0];
eq(await upd(lifeId, "billing_frequency='annual'"), { payment_cycle: "annual", billing_frequency: "annual" }, "update billing -> 'annual': payment follows to 'annual'");
eq(await upd(lifeId, "billing_frequency='quarterly'"), { payment_cycle: "monthly", billing_frequency: "quarterly" }, "update billing -> 'quarterly': payment follows to 'monthly'");
eq(await upd(lifeId, "payment_cycle='annual'"), { payment_cycle: "annual", billing_frequency: "annual" }, "legacy editor flips only payment -> 'annual': billing follows to 'annual'");
eq(await upd(lifeId, "payment_cycle='monthly'"), { payment_cycle: "monthly", billing_frequency: "monthly" }, "legacy editor flips only payment -> 'monthly': billing follows to 'monthly'");
eq(await upd(lifeId, "billing_frequency='semi_annual', payment_cycle='annual'"), { payment_cycle: "monthly", billing_frequency: "semi_annual" }, "both changed at once: billing wins");
const autoId = (await ins("Auto", "monthly")).id;
eq(await upd(autoId, "payment_cycle='annual'"), { payment_cycle: "annual", billing_frequency: "annual" }, "Auto update: trigger leaves billing alone (still DB default)");
eq(await upd(autoId, "billing_frequency='monthly'"), { payment_cycle: "annual", billing_frequency: "monthly" }, "Auto update: billing change does not rewrite payment_cycle");
eq(await upd(P.autoMonthly, "product_line='Life'"), { payment_cycle: "monthly", billing_frequency: "monthly" }, "row re-categorised Auto -> Life reconciles like an insert");
eq(life.resolveLifeBillingFrequency({ billing_frequency: "annual", payment_cycle: "monthly" }), "monthly", "client resolveLifeBillingFrequency mirrors the trigger for not-yet-backfilled rows");
eq([life.paymentCycleForBilling("annual"), life.paymentCycleForBilling("quarterly"), life.paymentCycleForBilling("semi_annual"), life.paymentCycleForBilling("monthly")], ["annual", "monthly", "monthly", "monthly"], "paymentCycleForBilling");

// ===================================================================================================
console.log("\n(1) Negative Net Gain Min - Fire Net Gain Min -26 / Target 19 / Max 77 @ 1.25%");
const fireCfg = normalizeAec2Config({ benchmarks: { fire_net_gain: { min: -26, target: 19, max: 77, available_rate: 1.25 } } });
eq(fireCfg.benchmarks.fire_net_gain, { min: -26, target: 19, max: 77, available_rate: 1.25 }, "normalizer keeps the negative Min and the Target");
eq(validateAec2Config(fireCfg), null, "validateAec2Config accepts Min -26 < Target 19 < Max 77");
const at = (actual: number) => aec2LinearRate(actual, -26, 77, 1.25);
near(at(0).earned, (26 / 103) * 1.25, "actual 0  -> (0 - -26) / (77 - -26) x 1.25 = 26/103 x 1.25");
eq(pct(at(0).earned), "0.32", "actual 0  -> +0.32%");
near(at(19).earned, (45 / 103) * 1.25, "actual 19 (Target) -> 45/103 x 1.25");
eq(pct(at(19).earned), "0.55", "actual 19 -> +0.55% (Target is a marker only - no step)");
eq([at(-26).earned, at(-40).earned, at(77).earned, at(500).earned], [0, 0, 1.25, 1.25], "actual -26 / -40 -> 0; 77 / 500 -> 1.25 (clamped at Available Rate)");
const sqlFire = (await db.query<any>(`select public.aec_v2_normalize_config($1::jsonb) c`, [JSON.stringify({ benchmarks: { fire_net_gain: { min: -26, target: 19, max: 77, available_rate: 1.25 } } })])).rows[0].c;
eq(sqlFire, fireCfg, "SQL aec_v2_normalize_config == utils normalizeAec2Config for the same input");
const junk = { max_rate_cap: "abc", prior_year_life_credit_carryover: 1250.5, extra: 1, benchmarks: { fs_pc_production: { min: 300.4, max: 999, target: 1, available_rate: 9 }, auto_net_gain: { min: "5", max: 40.6, available_rate: -1 }, ips_new_money: { min: 1000.5, max: 50000 }, bogus: {} } };
const sqlJunk = (await db.query<any>(`select public.aec_v2_normalize_config($1::jsonb) c`, [JSON.stringify(junk)])).rows[0].c;
eq(sqlJunk, normalizeAec2Config(junk), "SQL vs JS normalizer agree on junk input (strings -> null, unknown keys dropped, counts rounded, $ kept, bad rate/cap -> default)");
eq([sqlJunk.max_rate_cap, sqlJunk.benchmarks.fs_pc_production, sqlJunk.benchmarks.auto_net_gain], [4, { min: 300 }, { min: null, target: null, max: 41, available_rate: 1.25 }], "  ...gate keeps Min only; 'min: \"5\"' -> null; 40.6 -> 41; rate -1 -> 1.25");

// ===================================================================================================
console.log("\n(2) Exactly Min returns 0.00%");
const r2 = aec2LinearRate(10, 10, 20, 0.75);
eq([r2.earned, r2.status, pct(r2.earned)], [0, "below_min", "0.00"], "actual == Min (10) -> 0, 'below_min', 0.00%");
eq(pct(aec2LinearRate(-26, -26, 77, 1.25).earned), "0.00", "negative Min: actual == -26 -> 0.00%");
near(aec2LinearRate(10.0001, 10, 20, 0.75).earned, 0.0000075, "just above Min starts the line (no dead zone)", 1e-12);
eq([aec2LinearRate(5, null, 10, 1).status, aec2LinearRate(5, 0, null, 1).status, aec2LinearRate(5, 10, 10, 1).status, aec2LinearRate(5, 10, 5, 1).status], ["unset", "unset", "unset", "unset"],
  "Min null / Max null / Max == Min / Max < Min -> 'unset', earns 0");
const allAtMin = normalizeAec2Config({ benchmarks: Object.fromEntries(AEC2_EARNING_ROWS.map((s: any) => [s.key, { min: 50, max: 100, target: 75 }])) });
const atMinEval = evaluateAec2(allAtMin, Object.fromEntries([...AEC2_EARNING_ROWS.map((s: any) => [s.key, 50]), ["fs_pc_production", 0]]) as any);
eq([atMinEval.total, AEC2_EARNING_ROWS.every((s: any) => atMinEval.rows[s.key].earned === 0)], [0, true], "all 8 rows at exactly Min -> every row 0, total 0.00%");

// ===================================================================================================
console.log("\n(3) FS P&C Production gate locks / unlocks rows 6-9");
const gateCfg = normalizeAec2Config({
  benchmarks: {
    auto_production: { min: 0, max: 100 },
    fs_pc_production: { min: 300 },
    life_pif_gain: { min: 0, max: 10 },
    net_paid_life_policies: { min: 0, max: 20 },
    life_premium_credits: { min: 0, max: 10000 },
    ips_new_money: { min: 0, max: 100000 },
  },
});
const metrics = (pcApps: number) => ({ auto_net_gain: 0, auto_production: 50, fire_net_gain: 0, fire_production: 0, fs_pc_production: pcApps, life_pif_gain: 5, net_paid_life_policies: 10, life_premium_credits: 5000, ips_new_money: 50000 });
const locked = evaluateAec2(gateCfg, metrics(299));
const gated = ["life_pif_gain", "net_paid_life_policies", "life_premium_credits", "ips_new_money"];
eq(locked.gate, { min: 300, actual: 299, unlocked: false }, "299 P&C apps < Min 300 -> gate locked");
eq(gated.map((k) => [locked.rows[k].locked, locked.rows[k].earned, locked.rows[k].previewRate]), [[true, 0, 0.25], [true, 0, 0.25], [true, 0, 0.5], [true, 0, 0.25]],
  "locked: rows 6-9 earn 0 and report previewRate (0.25 / 0.25 / 0.50 / 0.25)");
eq([locked.rows.auto_production.locked, locked.rows.auto_production.earned], [false, 0.375], "locked gate doesn't touch the P&C rows (Auto Production still +0.375%)");
eq([locked.total, locked.lockedPreviewTotal], [0.375, 1.25], "locked total = P&C rows only (0.375); +1.25% waiting behind the gate");
const unlocked = evaluateAec2(gateCfg, metrics(300));
eq(unlocked.gate.unlocked, true, "exactly 300 P&C apps == Min -> unlocked");
eq(gated.map((k) => [unlocked.rows[k].locked, unlocked.rows[k].earned, unlocked.rows[k].previewRate]), [[false, 0.25, null], [false, 0.25, null], [false, 0.5, null], [false, 0.25, null]], "unlocked: rows 6-9 pay out");
eq(unlocked.total, 1.625, "unlocked total = 0.375 + 1.25 = 1.625");
eq(evaluateAec2(normalizeAec2Config({ ...gateCfg, benchmarks: { ...gateCfg.benchmarks, fs_pc_production: { min: null } } }), metrics(0)).gate.unlocked, true, "gate Min blank -> always unlocked");
// Pace uses projected year-end P&C apps: 150 YTD on day 182 projects to 301 by Dec 31.
const paceMetrics = buildAec2Metrics({ daysPassed: 182, daysInYear: 365, grossApps: { auto: 100, fire: 40, commercial: 10, life: 0 }, priorPif: { auto: 0, fire: 0, life: 0 }, ytdLapsePct: { auto: 0, fire: 0, life: 0 }, issuedLifePolicies: 6, lifeCredits: { carryoverIntoYear: 0, adjustment: 0, collectedInYear: 2000 }, ipsNewMoney: { ytd: 10000, fullYearProjected: 40000 } });
eq([paceMetrics.ytd.fs_pc_production, paceMetrics.pace.fs_pc_production], [150, 301], "gate metric: YTD 150 P&C apps, pace round(150/182 x 365) = 301");
const sc3 = computeAec2Scorecard(gateCfg, paceMetrics);
eq([sc3.ytd.gate.unlocked, sc3.pace.gate.unlocked], [false, true], "Earned YTD: gate locked; Year-End Pace: gate unlocked (projected 301 >= 300)");
ok(sc3.ytd.rows.life_premium_credits.earned === 0 && sc3.pace.rows.life_premium_credits.earned > 0, "Life Premium Credits: 0 in YTD (locked), pays in Pace");

// ===================================================================================================
console.log("\n(4) Total clamps at the 4.00% cap when rows sum to 5.20%");
const capCfg = normalizeAec2Config({
  benchmarks: {
    auto_net_gain: { min: 0, target: 10, max: 20 }, auto_production: { min: 0, max: 100 },
    fire_net_gain: { min: -26, target: 19, max: 77 }, fire_production: { min: 0, max: 100 },
    fs_pc_production: { min: 100 },
    life_pif_gain: { min: 0, max: 10 }, net_paid_life_policies: { min: 0, max: 20 },
    life_premium_credits: { min: 0, max: 10000 }, ips_new_money: { min: 50000, max: 100000 },
  },
});
const capMetrics = { auto_net_gain: 25, auto_production: 150, fire_net_gain: 80, fire_production: 120, fs_pc_production: 400, life_pif_gain: 12, net_paid_life_policies: 25, life_premium_credits: 2000, ips_new_money: 10000 };
const capped = evaluateAec2(capCfg, capMetrics);
eq(AEC2_EARNING_ROWS.map((s: any) => pct(capped.rows[s.key].earned)), ["1.25", "0.75", "1.25", "0.75", "0.50", "0.50", "0.20", "0.00"], "rows: 1.25 + 0.75 + 1.25 + 0.75 + 0.50 + 0.50 + 0.20 + 0.00");
near(capped.rawTotal, 5.2, "raw sum = 5.20%", 1e-9);
eq([capped.total, capped.capped, pct(capped.total)], [4, true, "4.00"], "total = min(5.20, 4.00) = 4.00%, capped flag set");
eq(evaluateAec2({ ...capCfg, max_rate_cap: 6 }, capMetrics).capped, false, "a 6.00% cap leaves the same 5.20% uncapped");
near(evaluateAec2({ ...capCfg, max_rate_cap: 6 }, capMetrics).total, 5.2, "  ...total 5.20%");
eq(computeAec2Scorecard(capCfg, { ytd: capMetrics, pace: capMetrics }).maxAttainable, 4, "maxAttainable = min(6.50 sum of rates, 4.00 cap)");

// ===================================================================================================
console.log("\n(5) deploy_annual_business_plan: 2027 AEC 2.0 plan vs 2026 legacy plan");
async function as<T>(uid: string, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false);`);
  try { return await fn(); } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`); }
}
const tryQ = async (q: string, params: unknown[] = []) => {
  try { return { rows: (await db.query<Record<string, any>>(q, params)).rows, err: null as null | { code?: string; message: string } }; }
  catch (e: any) { return { rows: [] as Record<string, any>[], err: { code: e.code, message: e.message } }; }
};
await db.exec(`
  grant usage on schema public, auth to authenticated;
  grant select, insert, update, delete on all tables in schema public to authenticated;
  grant execute on function auth.uid() to authenticated;
  update public.offices set vc_min_auto_gain = 11, vc_max_auto_gain = 111, current_vc_rate = 0.5 where id = '${OFF_A1}';
`);
const plan2027Cfg = {
  max_rate_cap: 4,
  prior_year_life_credit_carryover: 1500,
  benchmarks: {
    auto_net_gain: { min: -10, target: 15, max: 60, available_rate: 1.25 },
    fire_net_gain: { min: -26, target: 19, max: 77, available_rate: 1.25 },
    fs_pc_production: { min: 350 },
    life_premium_credits: { min: 20000, max: 60000, available_rate: 1 },
    ips_new_money: { min: 100000, max: 400000 },
    bogus_row: { min: 1 },
  },
};
const planIns = (year: number, aecV2: unknown) => db.query<any>(`
  insert into public.annual_business_plans(agency_id, office_id, plan_year, annual_production_targets, commission_and_book, lapse_cancel_rates, aec_targets, aec_v2_config)
  values ($1, $2, $3, '{"auto_apps": 400}', '{"base_rates": {"auto": 10}}',
          '{"prior_pif": {"auto": 1000, "fire": 800, "life": 450}, "last_month": {"auto": 1.1, "fire": 1.2, "life": 0.7}, "ytd": {"auto": 8, "fire": 9, "life": 6.5, "global": 7}}',
          $4, $5::jsonb) returning id`,
  [A, OFF_A1, year, JSON.stringify({ base_rate: year >= 2027 ? 1.75 : 1.5, auto_gain: { min: 5, max: 50 }, fire_gain: { min: 4, max: 40 }, fs_comm: { min: 1000, max: 9000 } }), JSON.stringify(aecV2)]);
const plan27 = (await planIns(2027, plan2027Cfg)).rows[0].id;
const plan26 = (await planIns(2026, {})).rows[0].id;
const office = async () => (await db.query<any>(`select current_vc_rate::float8 base, vc_min_auto_gain::float8 vmin, vc_max_auto_gain::float8 vmax, vc_min_fs_comm::float8 fsmin, prior_pif_life::float8 pif_life, prev_month_lapse_life::float8 lm_life, ytd_lapse_cancel_life::float8 ytd_life, prior_pif_fire::float8 pif_fire, aec_v2_config from public.offices where id=$1`, [OFF_A1])).rows[0];

eq((await as(U.producerA, () => tryQ(`select public.deploy_annual_business_plan($1) r`, [plan27]))).err?.code, "42501", "producer can't deploy (42501)");
eq((await as(U.ownerB, () => tryQ(`select public.deploy_annual_business_plan($1) r`, [plan27]))).err?.code, "42501", "other agency's owner can't deploy (42501)");
const dep27 = await as(U.ownerA, () => tryQ(`select public.deploy_annual_business_plan($1) r`, [plan27]));
ok(!dep27.err, "owner deploys the 2027 plan cleanly", dep27.err?.message);
const res27 = dep27.rows[0]?.r;
eq([res27?.plan_year, res27?.aec_version], [2027, "aec_v2"], "result: plan_year 2027, aec_version 'aec_v2'");
const cols27: string[] = res27?.office_columns_updated || [];
ok(["aec_v2_config", "current_vc_rate", "prior_pif_life", "prev_month_lapse_life", "ytd_lapse_cancel_life"].every((c) => cols27.includes(c)), "office_columns_updated includes aec_v2_config, current_vc_rate and the 3 Life PIF/lapse columns", cols27.join(","));
ok(!cols27.some((c) => c.startsWith("vc_")), "2027 deploy writes NO legacy vc_* column");
const o27 = await office();
eq([o27.base, o27.pif_life, o27.lm_life, o27.ytd_life, o27.pif_fire], [1.75, 450, 0.7, 6.5, 800], "office: Base AEC Rate 1.75, Life PIF 450, Life last month 0.7%, YTD Life 6.5%, Fire PIF 800");
eq([o27.vmin, o27.vmax, o27.fsmin], [11, 111, 0], "office: legacy vc_min/max_auto_gain + vc_min_fs_comm left exactly as they were");
eq(o27.aec_v2_config, normalizeAec2Config(plan2027Cfg), "office.aec_v2_config == normalized plan config (bogus row dropped, missing rows defaulted)");
eq([o27.aec_v2_config.benchmarks.fire_net_gain.min, o27.aec_v2_config.benchmarks.auto_production.min, o27.aec_v2_config.prior_year_life_credit_carryover], [-26, null, 1500], "  ...negative Min survives, unset rows stay null, carryover adjustment 1500");
eq((await db.query<any>(`select is_deployed from public.annual_business_plans where id=$1`, [plan27])).rows[0].is_deployed, true, "plan marked is_deployed");
eq((await db.query<any>(`select current_vc_rate::float8 v from public.agencies where id=$1`, [A])).rows[0].v, 0, "multi-office agency: agencies.current_vc_rate not touched");
const dep27b = await as(U.adminA, () => tryQ(`select public.deploy_annual_business_plan($1) r`, [plan27]));
ok(!dep27b.err, "admin re-deploys the same 2027 plan (idempotent)", dep27b.err?.message);
eq(await office(), o27, "re-deploy leaves the office identical");

const dep26 = await as(U.ownerA, () => tryQ(`select public.deploy_annual_business_plan($1) r`, [plan26]));
ok(!dep26.err, "owner deploys the 2026 plan", dep26.err?.message);
eq(dep26.rows[0]?.r?.aec_version, "legacy", "2026 result: aec_version 'legacy'");
const o26 = await office();
eq([o26.base, o26.vmin, o26.vmax, o26.fsmin], [1.5, 5, 50, 1000], "2026 deploy writes legacy AEC (base 1.5, Auto Gain 5..50, FS Comm min 1000)");
eq(o26.aec_v2_config, o27.aec_v2_config, "2026 deploy leaves aec_v2_config untouched");
eq([o26.lm_life, o26.ytd_life], [0.7, 6.5], "2026 deploy also carries the Life lapse fields (same Section 3)");

// ===================================================================================================
console.log("\n(6) Push-to-Live year lock: utils/annualPlanApi.ts deployAnnualPlan (RPC itself unchanged)");
const planUtil = await import(`${APP}/utils/annualPlan.ts`);
const { supabase: sbClient } = await import(`${APP}/utils/supabase.ts`);
const planApi = await import(`${APP}/utils/annualPlanApi.ts`);
const rpcCalls: string[] = [];
// Route the browser client's rpc() to the real deploy_annual_business_plan in PGlite, as agency A's owner.
(sbClient as any).rpc = async (fn: string, args: { p_plan_id: string }) => {
  rpcCalls.push(fn);
  const r = await as(U.ownerA, () => tryQ(`select public.${fn}($1) r`, [args.p_plan_id]));
  return r.err ? { data: null, error: r.err } : { data: r.rows[0].r, error: null };
};
const tryDeploy = async (id: string, year: number, opts: { currentYear?: number; timeZone?: string | null }) => {
  try { return { res: await planApi.deployAnnualPlan(id, year, opts), err: null as string | null }; }
  catch (e: any) { return { res: null, err: e.message as string }; }
};
const deployedFlags = async () => (await db.query<any>(`select plan_year, is_deployed from public.annual_business_plans where id in ($1, $2) order by plan_year`, [plan26, plan27])).rows.map((r) => r.is_deployed);
await db.exec(`update public.annual_business_plans set is_deployed = false, deployed_at = null where id in ('${plan26}', '${plan27}')`);
const officeBeforeLock = await office();

const fut = await tryDeploy(plan27, 2027, { currentYear: 2026 });
ok(!!fut.err && fut.err.includes("January 1, 2027"), "planYear 2027 > currentYear 2026 -> blocked with the 'unlocks January 1, 2027' error", fut.err ?? "no error");
const past = await tryDeploy(plan26, 2026, { currentYear: 2027 });
ok(!!past.err && past.err.includes("archived"), "planYear 2026 < currentYear 2027 -> blocked as archived", past.err ?? "no error");
const pastFar = await tryDeploy(plan27, 2027, { currentYear: 2028 });
ok(!!pastFar.err && pastFar.err.includes("2028 live scoreboard"), "planYear 2027 viewed in 2028 -> archived, can't overwrite 2028", pastFar.err ?? "no error");
eq(rpcCalls.length, 0, "blocked pushes never reach the deploy_annual_business_plan RPC");
eq([await deployedFlags(), await office()], [[false, false], officeBeforeLock], "...and leave both plans undeployed and the office untouched");

const cur27 = await tryDeploy(plan27, 2027, { currentYear: 2027 });
ok(!cur27.err && cur27.res?.plan_year === 2027, "planYear 2027 === currentYear 2027 -> deploys through the real RPC", cur27.err ?? "");
eq([rpcCalls.length, await deployedFlags()], [1, [false, true]], "exactly one RPC call; only the 2027 plan is marked deployed");
const cur26 = await tryDeploy(plan26, 2026, { currentYear: 2026 });
ok(!cur26.err && cur26.res?.aec_version === "legacy", "planYear 2026 === currentYear 2026 -> deploys (legacy AEC)", cur26.err ?? "");

const tzNow = new Date("2027-01-01T05:00:00Z"); // 9pm Dec 31 in Los Angeles, midnight in New York
eq([planUtil.calendarYearInTimeZone("America/Los_Angeles", tzNow), planUtil.calendarYearInTimeZone("America/New_York", tzNow)], [2026, 2027],
  "currentCalendarYear uses the agency timezone: 2027-01-01T05:00Z is 2026 in Los Angeles, 2027 in New York");
eq([planUtil.calendarYearInTimeZone("Mars/Olympus_Mons", tzNow), planUtil.calendarYearInTimeZone(null, tzNow), planUtil.calendarYearInTimeZone("", tzNow)],
  [tzNow.getFullYear(), tzNow.getFullYear(), tzNow.getFullYear()], "invalid / missing timezone falls back to the browser's local year");
const nextYearLA = planUtil.calendarYearInTimeZone("America/Los_Angeles") + 1;
const viaTz = await tryDeploy(plan27, nextYearLA, { timeZone: "America/Los_Angeles" });
ok(!!viaTz.err && rpcCalls.length === 2, `no override: planYear ${nextYearLA} is blocked against today's Los Angeles year`, viaTz.err ?? "no error");
const lockFut = planUtil.getPlanPushLock(2027, 2026), lockPast = planUtil.getPlanPushLock(2026, 2027);
eq([lockFut.locked && lockFut.buttonLabel, lockPast.locked && lockPast.buttonLabel, planUtil.getPlanPushLock(2026, 2026).locked],
  ["🔒 Push to Live Unlocks Jan 1, 2027", "🔒 Archived 2026 Plan", false], "editor button labels: future, archived, current (unlocked)");
ok(lockFut.locked && lockFut.helper.includes("Save your 2027 plan anytime") && lockFut.helper.includes("active 2026 year-end goals"), "future helper text names both years");

// ===================================================================================================
console.log("\nIPS aggregate RPC: ips_office_new_money_totals(year, as_of)");
await db.exec(`
  insert into public.ips_accounts(id, agency_id, office_id, producer_id, client_reference, account_type, status, opened_date, closed_date) values
    ('d0000000-0000-0000-0000-000000000001','${A}','${OFF_A1}','${U.repA}','Smith Roth','roth_ira','active','2026-11-10',null),
    ('d0000000-0000-0000-0000-000000000002','${A}','${OFF_A2}','${U.repA}','Jones 529','education_529','transferred','2027-02-01','2027-07-15'),
    ('d0000000-0000-0000-0000-000000000003','${A}',null,'${U.repA}','No-office IRA','traditional_ira','active','2027-06-01',null),
    ('d0000000-0000-0000-0000-000000000004','${B}','${OFF_B}','${U.ownerB}','B Client','other','active','2027-01-01',null);
  insert into public.ips_deposits(agency_id, account_id, amount, funded_date, notes) values
    ('${A}','d0000000-0000-0000-0000-000000000001',10000,'2027-01-20','secret note'),
    ('${A}','d0000000-0000-0000-0000-000000000001',5000,'2027-09-01',null),
    ('${A}','d0000000-0000-0000-0000-000000000002',2500,'2027-03-03',null),
    ('${A}','d0000000-0000-0000-0000-000000000001',999,'2026-12-01',null),
    ('${B}','d0000000-0000-0000-0000-000000000004',7777,'2027-02-02',null);
  insert into public.ips_contribution_schedules(agency_id, account_id, monthly_amount, effective_start_month, effective_end_month) values
    ('${A}','d0000000-0000-0000-0000-000000000001',250,'2026-12-01','2027-03-01'),
    ('${A}','d0000000-0000-0000-0000-000000000001',300,'2027-04-01',null),
    ('${A}','d0000000-0000-0000-0000-000000000002',100,'2027-02-01',null),
    ('${A}','d0000000-0000-0000-0000-000000000003',400,'2027-06-01',null);
`);
const rpc = (uid: string, year = 2027, asOf = "2027-05-10") => as(uid, () => tryQ(`select office_id, ytd_new_money::float8 ytd, full_year_projected::float8 fy from public.ips_office_new_money_totals($1, $2::date) order by office_id nulls last`, [year, asOf]));
const ownerRes = await rpc(U.ownerA);
ok(!ownerRes.err, "owner can call it", ownerRes.err?.message);
const fields = (await as(U.ownerA, () => db.query(`select * from public.ips_office_new_money_totals(2027, '2027-05-10')`))).fields.map((f: any) => f.name);
eq(fields, ["office_id", "ytd_new_money", "full_year_projected"], "returns ONLY office_id / ytd_new_money / full_year_projected (no client refs, notes, account rows)");
const ipsData = {
  accounts: (await db.query<any>(`select id, agency_id, office_id, producer_id, client_reference, account_type, status, opened_date::text, closed_date::text, linked_policy_id, notes from public.ips_accounts where agency_id=$1`, [A])).rows,
  deposits: (await db.query<any>(`select id, account_id, amount::float8 amount, funded_date::text, notes from public.ips_deposits where agency_id=$1`, [A])).rows,
  schedules: (await db.query<any>(`select id, account_id, monthly_amount::float8 monthly_amount, effective_start_month::text, effective_end_month::text from public.ips_contribution_schedules where agency_id=$1`, [A])).rows,
};
const forOffice = (officeId: string | null) => {
  const accts = ipsData.accounts.filter((a: any) => a.office_id === officeId);
  const ids = new Set(accts.map((a: any) => a.id));
  return { accounts: accts, deposits: ipsData.deposits.filter((d: any) => ids.has(d.account_id)), schedules: ipsData.schedules.filter((s: any) => ids.has(s.account_id)) };
};
const expectFor = (officeId: string | null, asOf: Date) => {
  const k = ips.computeIpsKpis(forOffice(officeId), 2027, asOf);
  return { office_id: officeId, ytd: k.ytd.total, fy: k.fullYear.total };
};
const asOf = new Date(2027, 4, 10);
eq(ownerRes.rows, [expectFor(OFF_A1, asOf), expectFor(OFF_A2, asOf), expectFor(null, asOf)], "per-office YTD / full-year == utils/ipsMath computeIpsKpis for the same rows");
eq(ownerRes.rows.map((x: any) => [x.ytd, x.fy]), [[10000 + 250 * 3 + 300 * 2, 15000 + 250 * 3 + 300 * 9], [2500 + 100 * 4, 2500 + 100 * 6], [0, 400 * 7]],
  "  ...hand-checked: North 11350 / 18450, South 2900 (transferred Jul 15) / 3100, no-office 0 / 2800");
eq((await rpc(U.adminA)).rows, ownerRes.rows, "admin gets the same totals");
for (const who of ["managerA", "producerA", "repA", "archivedAdminA"] as const) {
  eq((await rpc(U[who])).err?.code, "42501", `${who.padEnd(14)} -> 42501 (only owner/admin, like the Agent Dashboard / Cockpit)`);
}
eq((await rpc(U.ownerB)).rows, [{ office_id: OFF_B, ytd: 7777 + 0, fy: 7777 }], "agency B owner sees only agency B's office (cross-agency isolation)");
eq((await rpc(U.ownerA, 2027, "2028-02-01")).rows.map((x: any) => x.ytd === x.fy), [true, true, true], "as_of in a later year -> YTD == full year");
eq((await rpc(U.ownerA, 2027, "2026-12-31")).rows.map((x: any) => x.ytd), [0, 0, 0], "as_of before the year -> YTD 0");

// ===================================================================================================
console.log("\nEnd to end: office scorecard from raw rows (buildOfficeAec2Scorecards)");
const today = new Date(2027, 6, 2, 12); // day 182
const officeRow = { id: OFF_A1, name: "A North", prior_pif_auto: 0, prior_pif_fire: 1000, ytd_lapse_cancel_fire: 10, prior_pif_life: 0, ytd_lapse_cancel_life: 0, aec_v2_config: o27.aec_v2_config };
const mk = (n: number, line: string, status: string, extra: Record<string, unknown> = {}) =>
  Array.from({ length: n }, (_, i) => ({ id: `${line}-${status}-${i}-${JSON.stringify(extra)}`, office_id: OFF_A1, product_line: line, status, premium_amount: 1000, payment_cycle: "monthly", billing_frequency: "annual", bound_at: "2027-03-15T12:00:00", ...extra }));
const pols = [...mk(40, "Auto", "bound"), ...mk(30, "Fire", "issued"), ...mk(5, "Commercial Auto", "bound"),
  { id: "L27", office_id: OFF_A1, product_line: "Term Life", status: "issued", premium_amount: 2400, billing_frequency: "quarterly", payment_cycle: "monthly", bound_at: "2027-02-20T12:00:00", issued_at: "2027-03-15T12:00:00" }];
const lifeCreditRows = [
  { id: "L26", office_id: OFF_A1, product_line: "Legacy Protector", status: "issued", premium_amount: 1200, billing_frequency: "monthly", payment_cycle: "monthly", issued_at: "2026-10-15T12:00:00" },
  { id: "L27", office_id: OFF_A1, product_line: "Term Life", status: "issued", premium_amount: 2400, billing_frequency: "quarterly", payment_cycle: "monthly", issued_at: "2027-03-15T12:00:00" },
];
const lines = [{ name: "Legacy Protector", parent: "Life" }, { name: "Commercial Auto", parent: "Commercial" }];
const getParentLine = (l: string) => {
  const exact = lines.find((x) => x.name.toLowerCase() === l.toLowerCase());
  return exact ? exact.parent : (["Commercial", "Health", "Life", "Auto", "Fire"].find((p) => l.toLowerCase().includes(p.toLowerCase())) || l);
};
const ipsTotals = Object.fromEntries(ownerRes.rows.map((x: any) => [x.office_id || "", { ytd: x.ytd, fullYearProjected: x.fy }]));
const [card] = buildOfficeAec2Scorecards({ year: 2027, today, offices: [officeRow, { id: OFF_A2, name: "A South" }], team: [], policies: pols, lifeCreditPolicies: lifeCreditRows, getParentLine, ipsTotals });
eq([card.metrics.ytd.fire_production, card.metrics.ytd.fire_net_gain, card.metrics.pace.fire_net_gain], [30, Math.round(30 - 1000 * 0.1 * 182 / 365), Math.round(Math.round(30 - 1000 * 0.1 * 182 / 365) / 182 * 365)],
  "Fire Net Gain YTD = round(30 - 1000 x 10% x 182/365) = -20; pace -40");
near(card.scorecard.ytd.rows.fire_net_gain.earned, (6 / 103) * 1.25, "  ...negative net gain -20 vs Min -26 still earns (6/103 x 1.25)");
eq(card.scorecard.pace.rows.fire_net_gain.earned, 0, "  ...pace -40 is below Min -26 -> 0");
eq([card.metrics.ytd.fs_pc_production, card.metrics.pace.fs_pc_production, card.scorecard.ytd.gate.unlocked, card.scorecard.pace.gate.unlocked], [75, 150, false, false], "gate: 75 P&C apps YTD (40 Auto + 30 Fire + 5 Commercial Auto) / pace 150 vs Min 350 -> locked both");
eq([card.lifeCredits.carryoverIntoYear, card.lifeCredits.priorYearCarryoverAdjustment, card.lifeCredits.collectedInYear, card.metrics.ytd.life_premium_credits], [900, 1500, 2400, 900 + 1500 + 2400],
  "Life credits: 900 tracked spillover (Oct 2026 monthly) + 1500 manual + 2400 in-year (Mar 2027 quarterly) = 4800");
eq([card.metrics.ytd.ips_new_money, card.metrics.pace.ips_new_money], [11350, 18450], "IPS row reads the RPC's office totals (YTD 11350, pace = full-year 18450)");
eq([card.metrics.ytd.net_paid_life_policies, card.scorecard.ytd.rows.life_premium_credits.locked], [1, true], "1 Life policy issued YTD; Life rows locked behind the gate");

const lc = life.summarizeLifeCredits({ policies: [...pols, ...lifeCreditRows, { id: "Q1", product_line: "Life", status: "quoted", premium_amount: 1200, billing_frequency: "monthly", written_at: "2027-05-01T12:00:00" }, { id: "B1", product_line: "Life", status: "bound", premium_amount: 1200, billing_frequency: "annual", payment_cycle: "monthly", bound_at: "2027-06-01T12:00:00" }], year: 2027, asOfMonth: 7, isLife: (l: string) => getParentLine(l) === "Life" });
eq([lc.issuedPolicyCount, lc.pendingInYear, lc.pendingCarryover, lc.boundCarryover, lc.boundCount], [1, 600 + 600, 600 + 600, 600, 1],
  "pipeline (July): quoted monthly 600/600; bound legacy-annual-but-monthly-paid row resolves to monthly 600/600; duplicate L27 counted once");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
