// AEC 2.0 Phase 1 verification: (a) Roth schedule change, (b) 4 Life billing modes, (c) IPS access gating.
// Replays the real migration into in-memory Postgres (PGlite) with Supabase-like stubs, then drives the real
// RPCs / RLS as the `authenticated` role and feeds the resulting rows to the real utils/ipsMath.ts.
import { PGlite } from "@electric-sql/pglite";
import fs from "fs";
import { fileURLToPath } from "url";
import { computeIpsKpis, fullYearWindow, newMoneyInWindow, accountDraftForMonth, monthIndex, type IpsData } from "../../utils/ipsMath.ts";
import { splitFirstYearPremium, computeLifePremiumCredits, BILLING_FREQUENCIES } from "../../utils/lifeCreditsMath.ts";
import { canAccessIps } from "../../utils/roles.ts";

const readMig = (name: string) => fs.readFileSync(fileURLToPath(new URL(`../../supabase/migrations/${name}`, import.meta.url)), "utf8").replace(/create extension if not exists pgcrypto;/gi, "");
const sql = readMig("20261201000000_add_ips_and_life_billing.sql");
const M_DELETE = readMig("20261202000000_scope_ips_account_delete.sql");
const M_REMOVE_VUL = readMig("20261203000000_remove_vul_from_ips.sql");

let pass = 0, fail = 0;
const ok = (cond: boolean, label: string, extra = "") => {
  if (cond) pass++; else fail++;
  console.log(`${cond ? "  PASS" : "  FAIL"}  ${label}${extra ? `  (${extra})` : ""}`);
};
const eq = (a: unknown, b: unknown, label: string) => ok(JSON.stringify(a) === JSON.stringify(b), label, `got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);

// ---------------------------------------------------------------------------------------------------
const A = "a0000000-0000-0000-0000-000000000000", B = "b0000000-0000-0000-0000-000000000000";
const OFF_A = "a0ff0000-0000-0000-0000-000000000000", OFF_B = "b0ff0000-0000-0000-0000-000000000000";
const U = {
  ownerA: "a1000000-0000-0000-0000-000000000001",
  adminA: "a1000000-0000-0000-0000-000000000002",
  managerA: "a1000000-0000-0000-0000-000000000003",
  producerA: "a1000000-0000-0000-0000-000000000004",
  repA: "a1000000-0000-0000-0000-000000000005",
  bookkeeperA: "a1000000-0000-0000-0000-000000000006",
  archivedRepA: "a1000000-0000-0000-0000-000000000007",
  serviceA: "a1000000-0000-0000-0000-000000000008",
  rep2A: "a1000000-0000-0000-0000-000000000009",
  ownerB: "b1000000-0000-0000-0000-000000000001",
};
const LIFE_POLICY_A = "a9000000-0000-0000-0000-000000000001";

const db = new PGlite();
await db.exec(`
  create role authenticated; create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create table public.agencies(id uuid primary key, name text);
  create table public.offices(id uuid primary key, agency_id uuid references public.agencies(id), name text);
  create table public.profiles(id uuid primary key, agency_id uuid references public.agencies(id), office_id uuid, role text, is_archived boolean default false, first_name text);
  create table public.policies(id uuid primary key default gen_random_uuid(), agency_id uuid, user_id uuid, product_line text, status text, premium_amount numeric, payment_cycle text);
  insert into public.agencies values ('${A}','A'),('${B}','B');
  insert into public.offices values ('${OFF_A}','${A}','Main A'),('${OFF_B}','${B}','Main B');
  insert into public.policies(id, agency_id, user_id, product_line, status, premium_amount, payment_cycle) values ('${LIFE_POLICY_A}','${A}','${U.repA}','Life','bound',1200,'annual');
`);

// Idempotency: apply twice, schema identical.
const snapshot = async () => (await db.query<{ s: string }>(`
  select string_agg(x, E'\\n' order by x) s from (
    select 'con '||conrelid::regclass||'.'||conname||' '||pg_get_constraintdef(oid) x from pg_constraint where connamespace='public'::regnamespace
    union all select 'pol '||tablename||'.'||policyname||' '||cmd from pg_policies where schemaname='public'
    union all select 'col '||table_name||'.'||column_name||' '||data_type||' '||is_nullable||' '||coalesce(column_default,'') from information_schema.columns where table_schema='public'
    union all select 'idx '||indexname from pg_indexes where schemaname='public'
    union all select 'trg '||tgname from pg_trigger where not tgisinternal) t`)).rows[0].s;
await db.exec("begin;\n" + sql + "\ncommit;");
const snap1 = await snapshot();
await db.exec("begin;\n" + sql + "\ncommit;");
console.log("\nMigration");
ok(snap1 === (await snapshot()), "20261201000000 applies twice; schema identical after 2nd pass (idempotent)");
ok((await db.query<{ n: number }>(`select count(*)::int n from pg_policies where tablename like 'ips_%'`)).rows[0].n === 12, "12 RLS policies on ips_* (S/I/U/D x 3 tables)");
ok((await db.query<{ b: boolean }>(`select bool_and(relrowsecurity) b from pg_class where relname in ('ips_accounts','ips_deposits','ips_contribution_schedules')`)).rows[0].b === true, "RLS enabled on all three ips_* tables");
if (process.env.PHASE3 === "1") {
  const { applyPhase3 } = await import("./phase3-prelude.mts");
  await applyPhase3(db);
  console.log("  (PHASE3=1: 20261201020000 applied on top)");
}

// Delete-scope + VUL removal (forward migrations). Capture the delete policy before/after the delete migration.
const deleteQual = async () => (await db.query<{ q: string }>(`select qual q from pg_policies where tablename='ips_accounts' and policyname='ips_accounts_delete'`)).rows[0]?.q;
const qualV1 = await deleteQual();
await db.exec("begin;\n" + M_DELETE + "\ncommit;");
const snapD = await snapshot();
const qualV2 = await deleteQual();
await db.exec("begin;\n" + M_DELETE + "\ncommit;");
ok(snapD === (await snapshot()) && qualV2 === (await deleteQual()), "20261202000000 applies twice; schema identical (idempotent)");
ok(!qualV1.includes("user_is_agency_owner_admin") && qualV2.includes("user_is_agency_owner_admin") && qualV2.includes("producer_id = auth.uid()"),
  "ips_accounts_delete now requires owner/admin or producer_id = auth.uid()", qualV2);

await db.exec("begin;\n" + M_REMOVE_VUL + "\ncommit;");
const snapV = await snapshot();
await db.exec("begin;\n" + M_REMOVE_VUL + "\ncommit;");
ok(snapV === (await snapshot()), "20261203000000 applies twice; schema identical (idempotent)");
ok(!(await db.query<{ e: boolean }>(`select exists (select 1 from information_schema.columns where table_schema='public' and table_name='ips_accounts' and column_name='linked_policy_id') e`)).rows[0].e,
  "ips_accounts.linked_policy_id is gone");
ok(!(await db.query<{ e: boolean }>(`select pg_get_constraintdef(oid) like '%vul%' e from pg_constraint where conname='ips_accounts_account_type_check'`)).rows[0].e,
  "ips_accounts_account_type_check no longer allows 'vul'");
eq((await db.query<{ n: number }>(`select count(*)::int n from pg_policies where tablename like 'ips_%'`)).rows[0].n, 12, "still 12 ips_* policies after VUL removal");

// Supabase's default table grants for `authenticated` - RLS is the only thing gating rows.
await db.exec(`
  grant usage on schema public, auth to authenticated;
  grant select, insert, update, delete on all tables in schema public to authenticated;
  grant execute on function auth.uid() to authenticated;
  insert into public.profiles(id, agency_id, office_id, role, is_archived, first_name) values
    ('${U.ownerA}','${A}','${OFF_A}','owner',false,'OwnerA'),
    ('${U.adminA}','${A}','${OFF_A}','admin',false,'AdminA'),
    ('${U.managerA}','${A}','${OFF_A}','manager',false,'ManagerA'),
    ('${U.producerA}','${A}','${OFF_A}','producer',false,'ProducerA'),
    ('${U.repA}','${A}','${OFF_A}','producer',false,'RepA'),
    ('${U.bookkeeperA}','${A}','${OFF_A}','bookkeeper',false,'BookA'),
    ('${U.archivedRepA}','${A}','${OFF_A}','producer',true,'ArchivedRepA'),
    ('${U.serviceA}','${A}','${OFF_A}','service',false,'ServiceA'),
    ('${U.rep2A}','${A}','${OFF_A}','producer',false,'Rep2A'),
    ('${U.ownerB}','${B}','${OFF_B}','owner',false,'OwnerB');
  -- service-role style setup (auth.uid() null passes the guard trigger)
  update public.profiles set is_registered_rep = true where id in ('${U.repA}','${U.bookkeeperA}','${U.archivedRepA}','${U.rep2A}');
`);

/** Runs fn as `authenticated` with auth.uid() = uid, always resetting back to the superuser. */
async function as<T>(uid: string, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false);`);
  try { return await fn(); } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`); }
}
const tryQ = async (q: string, params: unknown[] = []) => {
  try { return { rows: (await db.query<Record<string, unknown>>(q, params)).rows, err: null as null | { code?: string; message: string } }; }
  catch (e: any) { return { rows: [] as Record<string, unknown>[], err: { code: e.code, message: e.message } }; }
};
const createAccount = (args: { office?: string; producer: string; ref: string; type: string; opened: string; lump: number; monthly: number; first?: string | null }) =>
  tryQ(`select public.ips_create_account($1,$2,$3,$4,$5::date,$6,$7,$8::date,$9) id`, [args.office ?? OFF_A, args.producer, args.ref, args.type, args.opened, args.lump, args.monthly, args.first ?? null, null]);

/** Same shape PostgREST returns to utils/ipsApi.ts fetchIpsData (dates as 'YYYY-MM-DD' strings). */
async function loadIps(agency: string): Promise<IpsData> {
  const accounts = (await db.query<any>(`select id, agency_id, office_id, producer_id, client_reference, account_type, status, opened_date::text, closed_date::text, notes from public.ips_accounts where agency_id=$1`, [agency])).rows;
  const deposits = (await db.query<any>(`select id, account_id, amount::float8 amount, funded_date::text, notes from public.ips_deposits where agency_id=$1`, [agency])).rows;
  const schedules = (await db.query<any>(`select id, account_id, monthly_amount::float8 monthly_amount, effective_start_month::text, effective_end_month::text from public.ips_contribution_schedules where agency_id=$1`, [agency])).rows;
  return { accounts, deposits, schedules };
}
const monthly = (data: IpsData, year: number) => Array.from({ length: 12 }, (_, i) => data.accounts.reduce((s, a) => s + accountDraftForMonth(a, data.schedules, monthIndex(year, i + 1)), 0));

// ===================================================================================================
console.log("\n(a) Roth IRA: $250/mo from Jan 2026, raised to $300/mo effective March 2027");
const created = await as(U.repA, () => createAccount({ producer: U.repA, ref: "Roth Household", type: "roth_ira", opened: "2026-01-05", lump: 0, monthly: 250, first: "2026-01-01" }));
ok(!created.err, "Registered Rep creates the Roth IRA via ips_create_account", created.err?.message);
const rothId = created.rows[0]?.id as string;

const before = await loadIps(A);
const y26Before = newMoneyInWindow(before, fullYearWindow(2026));
const y27Before = newMoneyInWindow(before, fullYearWindow(2027));
const m26Before = monthly(before, 2026);
eq(y26Before.total, 3000, "before change: 2026 full-year New Money = 12 x $250");
eq(y27Before.total, 3000, "before change: 2027 projected = 12 x $250");

const upd = await as(U.repA, () => tryQ(`select public.ips_set_monthly_contribution($1, 300, '2027-03-01')`, [rothId]));
ok(!upd.err, "ips_set_monthly_contribution($300, 2027-03) succeeds", upd.err?.message);

const after = await loadIps(A);
const sched = after.schedules.filter((s) => s.account_id === rothId).sort((x, y) => x.effective_start_month.localeCompare(y.effective_start_month))
  .map((s) => [s.monthly_amount, s.effective_start_month, s.effective_end_month]);
eq(sched, [[250, "2026-01-01", "2027-02-01"], [300, "2027-03-01", null]], "schedule rows: prior row ended at Feb 2027, new row from Mar 2027 (open-ended)");
eq(newMoneyInWindow(after, fullYearWindow(2026)).total, 3000, "after change: 2026 total still exactly $3,000");
eq(monthly(after, 2026), m26Before, "after change: every 2026 month identical to before");
eq(monthly(after, 2027), [250, 250, 300, 300, 300, 300, 300, 300, 300, 300, 300, 300], "after change: 2027 = $250 Jan-Feb, $300 Mar-Dec");
eq(newMoneyInWindow(after, fullYearWindow(2027)).total, 3500, "after change: 2027 total = 2x250 + 10x300 = $3,500 (was $3,000)");
const k26 = computeIpsKpis(after, 2026, new Date(2026, 11, 15));
eq([k26.ytd.total, k26.fullYear.total, k26.activeMonthlyRunRate, k26.nextYearAnnualizedCarryover, k26.nextYearScheduled, k26.accountsOpenedYtd],
  [3000, 3000, 250, 3000, 3500, 1], "2026 KPIs as of Dec 15 2026: YTD 3000, full-year 3000, run-rate 250/mo, carryover preview 3000, scheduled 2027 3500, 1 account");
const k27mid = computeIpsKpis(after, 2027, new Date(2027, 4, 10));
eq([k27mid.ytd.total, k27mid.fullYear.total, k27mid.activeMonthlyRunRate], [250 + 250 + 300 + 300 + 300, 3500, 300], "2027 KPIs as of May 10 2027: YTD Jan-May 1400, full-year 3500, run-rate 300");

// Extra guards on the same account.
const overlap = await tryQ(`insert into public.ips_contribution_schedules(agency_id, account_id, monthly_amount, effective_start_month) values ($1,$2,50,'2027-06-01')`, [A, rothId]);
eq(overlap.err?.code, "23P01", "overlapping schedule insert rejected (23P01)");
const lump = await as(U.repA, () => tryQ(`insert into public.ips_deposits(agency_id, account_id, amount, funded_date) values ($1,$2,5000,'2026-06-15')`, [A, rothId]));
ok(!lump.err, "rep adds a $5,000 lump-sum deposit", lump.err?.message);
const withLump = newMoneyInWindow(await loadIps(A), fullYearWindow(2026));
eq([withLump.lumpSum, withLump.systematic, withLump.total], [5000, 3000, 8000], "2026 split: lump sum 5000 + systematic 3000");
const close = await as(U.repA, () => tryQ(`select public.ips_set_account_status($1,'transferred','2027-08-20')`, [rothId]));
ok(!close.err, "transfer effective 2027-08-20", close.err?.message);
const closed = await loadIps(A);
eq(monthly(closed, 2027), [250, 250, 300, 300, 300, 300, 300, 300, 0, 0, 0, 0], "transferred account: Aug 2027 draft counts, nothing after");
eq(monthly(closed, 2026), m26Before, "transfer leaves 2026 untouched");
const afterClose = await as(U.repA, () => tryQ(`select public.ips_set_monthly_contribution($1, 400, '2027-09-01')`, [rothId]));
eq(afterClose.err?.code, "22023", "contribution change on a transferred account rejected");

// ===================================================================================================
console.log("\n(b) Life billing modes - Year 1 in-year + Year 2 carryover (P = $1,200, every issue month)");
const P = 1200;
// Hand-written expected tables (in-year portion for m = 1..12); carryover = P - inYear.
const expectedInYear: Record<string, number[]> = {
  annual: [1200, 1200, 1200, 1200, 1200, 1200, 1200, 1200, 1200, 1200, 1200, 1200],
  semi_annual: [1200, 1200, 1200, 1200, 1200, 1200, 600, 600, 600, 600, 600, 600],
  quarterly: [1200, 1200, 1200, 900, 900, 900, 600, 600, 600, 300, 300, 300],
  monthly: [1200, 1100, 1000, 900, 800, 700, 600, 500, 400, 300, 200, 100],
};
for (const f of BILLING_FREQUENCIES) {
  const got = Array.from({ length: 12 }, (_, i) => splitFirstYearPremium(P, i + 1, f));
  eq(got.map((s) => s.inYear), expectedInYear[f], `${f.padEnd(11)} in-year by issue month`);
  eq(got.map((s) => s.carryover), expectedInYear[f].map((v) => P - v), `${f.padEnd(11)} carryover by issue month`);
  ok(got.every((s) => s.inYear + s.carryover === P), `${f.padEnd(11)} in-year + carryover === P exactly for all 12 months`);
}
const isLife = (line: string) => line === "Life" || line === "Term Life" || line === "Whole Life" || line === "Variable Universal Life" || /\bvul\b/i.test(line);
const lifePolicies = [
  { premium_amount: 1200, billing_frequency: "monthly", issued_at: "2026-04-15T12:00:00", product_line: "Term Life" }, // 900 / 300
  { premium_amount: 2400, billing_frequency: "quarterly", issued_at: "2026-08-10T12:00:00", product_line: "Whole Life" }, // q=2: 1200 / 1200
  { premium_amount: 1000, billing_frequency: "semi_annual", issued_at: "2026-09-01T12:00:00", product_line: "Life" }, // 500 / 500
  { premium_amount: 600, billing_frequency: "annual", issued_at: "2026-11-20T12:00:00", product_line: "Life" }, // 600 / 0
  { premium_amount: 900, billing_frequency: null, issued_at: "2026-12-05T12:00:00", product_line: "Life" }, // legacy null -> annual: 900 / 0
  { premium_amount: 5000, billing_frequency: "monthly", issued_at: "2026-06-01T12:00:00", product_line: "Auto" }, // not Life - ignored
  { premium_amount: 3000, billing_frequency: "monthly", issued_at: null, product_line: "Life" }, // not issued - ignored
  { premium_amount: 1200, billing_frequency: "monthly", issued_at: "2027-02-14T12:00:00", product_line: "Term Life" }, // 1100 / 100
];
const y1 = computeLifePremiumCredits({ policies: lifePolicies, year: 2026, isLife });
eq([y1.carryoverIntoYear, y1.collectedInYear, y1.total, y1.carryoverIntoNextYear, y1.issuedPolicyCount], [0, 4100, 4100, 2000, 5],
  "2026: in-year 900+1200+500+600+900 = 4100, carries 300+1200+500 = 2000 into 2027");
const y2 = computeLifePremiumCredits({ policies: lifePolicies, year: 2027, isLife, priorYearCarryoverAdjustment: 250 });
eq([y2.carryoverIntoYear, y2.priorYearCarryoverAdjustment, y2.collectedInYear, y2.total, y2.carryoverIntoNextYear], [2000, 250, 1100, 3350, 100],
  "2027: 2000 tracked carryover + 250 manual adjustment + 1100 in-year = 3350; carries 100 into 2028");
const bfDefault = (await db.query<any>(`insert into public.policies(agency_id, product_line, status, premium_amount) values ($1,'Life','bound',1) returning billing_frequency`, [A])).rows[0].billing_frequency;
eq(bfDefault, "annual", "DB: legacy/unspecified policies default billing_frequency = 'annual'");
eq((await tryQ(`insert into public.policies(agency_id, product_line, billing_frequency) values ($1,'Life','weekly')`, [A])).err?.code, "23514", "DB: billing_frequency 'weekly' rejected by check constraint");
eq((await tryQ(`insert into public.policies(agency_id, product_line, billing_frequency) values ($1,'Life',null)`, [A])).err?.code, "23502", "DB: billing_frequency NOT NULL");

// VUL is Life only: billing modes feed Life Premium Credits / Net Paid for Life; IPS New Money stays $0.
const vulLifePolicies = [
  { premium_amount: 1200, billing_frequency: "monthly", issued_at: "2026-03-01T12:00:00", product_line: "Variable Universal Life", status: "issued" }, // m=3: 1000 / 200
  { premium_amount: 2400, billing_frequency: "annual", issued_at: "2026-06-15T12:00:00", product_line: "VUL", status: "issued" }, // 2400 / 0
];
const vulCredits = computeLifePremiumCredits({ policies: vulLifePolicies, year: 2026, isLife });
eq([vulCredits.collectedInYear, vulCredits.carryoverIntoNextYear, vulCredits.issuedPolicyCount, vulCredits.total], [3400, 200, 2, 3400],
  "VUL Life policies: Monthly $1,200 (Mar → $1,000 in-year) + Annual $2,400 = $3,400 Life Premium Credits, $200 carryover");
const vulInto27 = computeLifePremiumCredits({ policies: vulLifePolicies, year: 2027, isLife });
eq([vulInto27.carryoverIntoYear, vulInto27.collectedInYear, vulInto27.total], [200, 0, 200], "VUL Monthly carryover lands in 2027; Annual contributes $0 more");
const ipsBeforeVulPolicy = newMoneyInWindow(await loadIps(A), fullYearWindow(2026)).total;
await db.query(`insert into public.policies(agency_id, user_id, product_line, status, premium_amount, payment_cycle, billing_frequency)
  values ($1,$2,'Variable Universal Life','issued',1200,'monthly','monthly')`, [A, U.repA]);
eq(newMoneyInWindow(await loadIps(A), fullYearWindow(2026)).total, ipsBeforeVulPolicy,
  "logging a VUL Life policy leaves IPS New Money unchanged (no ips_accounts row)");
eq((await tryQ(`insert into public.ips_accounts(agency_id, producer_id, client_reference, account_type, opened_date) values ($1,$2,'x','vul','2026-01-01')`, [A, U.repA])).err?.code, "23514",
  "DB CHECK rejects account_type = 'vul'");
eq((await as(U.ownerA, () => createAccount({ producer: U.repA, ref: "Should Fail", type: "vul", opened: "2026-05-01", lump: 10, monthly: 0 }))).err?.code, "23514",
  "ips_create_account with account_type 'vul' is rejected by the CHECK constraint");

// ===================================================================================================
console.log("\n(c) IPS access gating (RLS + RPCs + Registered Rep flag)");
// Seed agency B data as its owner, and a second agency A account.
const bAcct = await as(U.ownerB, () => createAccount({ office: OFF_B, producer: U.ownerB, ref: "B Household", type: "traditional_ira", opened: "2026-03-01", lump: 1000, monthly: 100 }));
ok(!bAcct.err, "agency B owner creates an account in B", bAcct.err?.message);
const bId = bAcct.rows[0]?.id as string;
const aAcct = await as(U.ownerA, () => createAccount({ producer: U.repA, ref: "RepA Extra", type: "other", opened: "2026-05-01", lump: 2000, monthly: 0 }));
ok(!aAcct.err, "agency A owner creates a lump-sum IPS account credited to repA", aAcct.err?.message);
const aId = aAcct.rows[0]?.id as string;

const counts = (uid: string) => as(uid, async () => {
  const r = await db.query<any>(`select (select count(*) from public.ips_accounts)::int a, (select count(*) from public.ips_deposits)::int d, (select count(*) from public.ips_contribution_schedules)::int s`);
  return r.rows[0] as { a: number; d: number; s: number };
});
const truth = (await db.query<any>(`select (select count(*) from public.ips_accounts where agency_id='${A}')::int a, (select count(*) from public.ips_deposits where agency_id='${A}')::int d, (select count(*) from public.ips_contribution_schedules where agency_id='${A}')::int s`)).rows[0];
ok(truth.a > 0 && truth.d > 0 && truth.s > 0, `agency A actually has IPS data (${truth.a} accounts, ${truth.d} deposits, ${truth.s} schedules)`);

for (const who of ["producerA", "managerA", "serviceA", "bookkeeperA", "archivedRepA"] as const) {
  eq(await counts(U[who]), { a: 0, d: 0, s: 0 }, `${who.padEnd(12)} SELECT sees 0 accounts / 0 deposits / 0 schedules`);
}
for (const who of ["ownerA", "adminA", "repA"] as const) {
  eq(await counts(U[who]), truth, `${who.padEnd(12)} sees exactly agency A's IPS rows`);
}
eq(await counts(U.ownerB), { a: 1, d: 1, s: 1 }, "ownerB       sees only agency B's rows (cross-agency isolation)");

// Unlicensed producer: every write path fails or no-ops.
const p = U.producerA;
eq((await as(p, () => tryQ(`insert into public.ips_accounts(agency_id, producer_id, client_reference, opened_date) values ($1,$2,'x','2026-01-01')`, [A, p]))).err?.code, "42501", "producer direct INSERT ips_accounts -> RLS violation");
eq((await as(p, () => tryQ(`insert into public.ips_deposits(agency_id, account_id, amount, funded_date) values ($1,$2,10,'2026-02-01')`, [A, aId]))).err?.code, "42501", "producer direct INSERT ips_deposits -> RLS violation");
eq((await as(p, () => tryQ(`update public.ips_accounts set notes='hacked' where id=$1 returning id`, [aId]))).rows.length, 0, "producer UPDATE ips_accounts affects 0 rows");
eq((await as(p, () => tryQ(`delete from public.ips_deposits returning id`))).rows.length, 0, "producer DELETE ips_deposits affects 0 rows");
eq((await as(p, () => createAccount({ producer: p, ref: "x", type: "other", opened: "2026-01-01", lump: 10, monthly: 0 }))).err?.code, "42501", "producer ips_create_account -> 42501");
eq((await as(p, () => tryQ(`select public.ips_set_monthly_contribution($1, 999, '2026-06-01')`, [aId]))).err?.code, "P0002", "producer ips_set_monthly_contribution -> not found");
eq((await as(p, () => tryQ(`select public.ips_set_account_status($1, 'closed', '2026-06-01')`, [aId]))).err?.code, "P0002", "producer ips_set_account_status -> not found");
eq((await tryQ(`select notes from public.ips_accounts where id=$1`, [aId])).rows[0]?.notes, null, "account untouched after producer attempts");

// Privilege escalation via the Registered Rep flag.
eq((await as(p, () => tryQ(`update public.profiles set is_registered_rep = true where id=$1`, [p]))).err?.code, "42501", "producer can't self-set is_registered_rep (guard trigger)");
eq((await as(p, () => tryQ(`insert into public.profiles(id, agency_id, role, is_registered_rep) values (gen_random_uuid(), $1, 'producer', true) returning is_registered_rep`, [A]))).rows[0]?.is_registered_rep, false, "self-insert of a profile with is_registered_rep=true is forced to false");
eq((await as(p, () => tryQ(`select public.set_profile_registered_rep($1, true)`, [p]))).err?.code, "42501", "producer can't call set_profile_registered_rep");
eq((await as(U.managerA, () => tryQ(`select public.set_profile_registered_rep($1, true)`, [p]))).err?.code, "42501", "manager can't grant Registered Rep");
eq((await as(U.ownerB, () => tryQ(`select public.set_profile_registered_rep($1, true)`, [p]))).err?.code, "42501", "other agency's owner can't grant Registered Rep");
ok(!!(await as(U.ownerA, () => tryQ(`select public.set_profile_registered_rep($1, true)`, [U.bookkeeperA]))).err, "owner can't make a bookkeeper a Registered Rep");
eq((await as(U.ownerB, () => tryQ(`select public.ips_set_monthly_contribution($1, 1, '2026-06-01')`, [aId]))).err?.code, "P0002", "agency B owner can't touch agency A's account");
eq((await as(U.repA, () => createAccount({ producer: U.ownerB, ref: "x", type: "other", opened: "2026-01-01", lump: 10, monthly: 0 }))).err?.code, "42501", "rep can't credit a producer from another agency (refs check)");
eq((await as(U.repA, () => tryQ(`insert into public.ips_deposits(agency_id, account_id, amount, funded_date) values ($1,$2,10,'2026-02-01')`, [A, bId]))).err?.code !== undefined, true, "rep can't attach a deposit to agency B's account");

// Owner/admin toggle flips access on and off.
ok(!(await as(U.adminA, () => tryQ(`select public.set_profile_registered_rep($1, true)`, [p]))).err, "admin grants Registered Rep to producerA via the Team Management RPC");
eq(await counts(p), truth, "producerA now sees agency A's IPS rows");
ok(!(await as(U.ownerA, () => tryQ(`select public.set_profile_registered_rep($1, false)`, [p]))).err, "owner revokes Registered Rep");
eq(await counts(p), { a: 0, d: 0, s: 0 }, "producerA is back to 0 rows immediately");

// Client-side gate (sidebar item + page render use canAccessIps; sidebar additionally hides for bookkeepers).
const gate = (role: string, rep = false, archived = false) => canAccessIps({ role, is_registered_rep: rep, is_archived: archived });
eq([gate("owner"), gate("admin"), gate("producer", true)], [true, true, true], "canAccessIps: owner, admin, flagged rep -> true");
eq([gate("producer"), gate("manager"), gate("service"), gate("bookkeeper"), gate("bookkeeper", true), gate("producer", true, true), canAccessIps(null)],
  [false, false, false, false, false, false, false], "canAccessIps: producer, manager, service, bookkeeper (even flagged), archived rep, null -> false");

// ===================================================================================================
console.log("\n(d) Delete IPS account (scoped DELETE from 20261202000000; VUL linking removed by 20261203000000)");
const r2Test = await as(U.rep2A, () => createAccount({ producer: U.rep2A, ref: "Rep2 Test", type: "roth_ira", opened: "2026-02-03", lump: 700, monthly: 50, first: "2026-02-01" }));
const r2Mistake = await as(U.rep2A, () => createAccount({ producer: U.rep2A, ref: "Rep2 Mistake", type: "other", opened: "2026-04-01", lump: 300, monthly: 0 }));
ok(!r2Test.err && !r2Mistake.err, "second Registered Rep logs two accounts of their own", r2Test.err?.message || r2Mistake.err?.message);
const r2TestId = r2Test.rows[0]?.id as string, r2MistakeId = r2Mistake.rows[0]?.id as string;

// Exactly the statement utils/ipsApi.ts deleteIpsAccount sends.
const del = (uid: string, id: string, agency = A) => as(uid, () => tryQ(`delete from public.ips_accounts where id = $1 and agency_id = $2 returning id`, [id, agency]));
const childCounts = async (id: string) => (await db.query<{ d: number; s: number }>(
  `select (select count(*) from public.ips_deposits where account_id=$1)::int d, (select count(*) from public.ips_contribution_schedules where account_id=$1)::int s`, [id])).rows[0];
const policyRow = async () => (await db.query<{ j: unknown }>(`select to_jsonb(p) j from public.policies p where id = $1`, [LIFE_POLICY_A])).rows[0]?.j;
const lifeBefore = await policyRow();

const dataBefore = await loadIps(A);
const nmBefore = newMoneyInWindow(dataBefore, fullYearWindow(2026));
const kBefore = computeIpsKpis(dataBefore, 2026, new Date(2026, 11, 15));
eq([nmBefore.lumpSum, nmBefore.systematic, nmBefore.total], [5000 + 2000 + 700 + 300, 3000 + 11 * 50, 11550],
  "2026 New Money before: Roth 8000 + RepA Extra 2000 + Rep2 Test 700 + 11x50 + Rep2 Mistake 300 = 11,550");
const extraChildren = await childCounts(aId);
ok(extraChildren.d > 0, `RepA Extra has children to cascade (${extraChildren.d} deposit, ${extraChildren.s} schedules)`);

for (const who of ["rep2A", "managerA", "producerA", "bookkeeperA", "archivedRepA"] as const) {
  eq((await del(U[who], aId)).rows.length, 0, `${who.padEnd(12)} can't delete repA's account (0 rows -> deleteIpsAccount throws)`);
}
eq((await del(U.ownerB, aId)).rows.length, 0, "agency B owner can't delete agency A's account");
eq((await del(U.repA, bId, B)).rows.length, 0, "agency A rep can't delete agency B's account");
ok(!!(await tryQ(`select 1 from public.ips_accounts where id=$1`, [aId])).rows.length, "repA's Extra account still exists after every denied attempt");

eq((await del(U.repA, aId)).rows.length, 1, "repA deletes their own account");
eq(await childCounts(aId), { d: 0, s: 0 }, "its deposits and contribution schedules cascaded away");
eq(await policyRow(), lifeBefore, "unrelated Life policy row is intact and unchanged in policies");
eq((await del(U.repA, aId)).rows.length, 0, "deleting it again matches 0 rows (deleteIpsAccount reports it instead of a silent success)");

const dataAfter = await loadIps(A);
const nmAfter = newMoneyInWindow(dataAfter, fullYearWindow(2026));
const kAfter = computeIpsKpis(dataAfter, 2026, new Date(2026, 11, 15));
ok(!dataAfter.accounts.some((x) => x.id === aId), "account gone from the IPS list fetch");
eq([nmAfter.lumpSum, nmAfter.total], [nmBefore.lumpSum - 2000, nmBefore.total - 2000], "2026 New Money recalculates without RepA Extra's $2,000 lump sum");
eq([kAfter.ytd.total, kAfter.fullYear.total, kAfter.accountsOpenedYtd], [kBefore.ytd.total - 2000, kBefore.fullYear.total - 2000, kBefore.accountsOpenedYtd - 1],
  "KPI cards: YTD and full-year pacing drop by $2,000, accounts funded by 1");

const replacement = await as(U.ownerA, () => createAccount({ producer: U.repA, ref: "RepA Replacement", type: "other", opened: "2026-05-01", lump: 2000, monthly: 0 }));
ok(!replacement.err, "owner can log a replacement IPS account for the same rep", replacement.err?.message);

eq((await del(U.rep2A, r2MistakeId)).rows.length, 1, "rep2A deletes their own mistaken account");
eq((await del(U.adminA, r2TestId)).rows.length, 1, "admin deletes a rep's account");
eq(await childCounts(r2TestId), { d: 0, s: 0 }, "...its deposit and schedule cascaded too");
eq((await del(U.ownerA, replacement.rows[0]?.id as string)).rows.length, 1, "owner deletes a rep's account");
eq(await policyRow(), lifeBefore, "Life policy still intact after IPS deletes (VUL never linked)");

const dataFinal = await loadIps(A);
eq(dataFinal.accounts.map((x) => x.client_reference), ["Roth Household"], "agency A is left with only the Roth account");
eq(newMoneyInWindow(dataFinal, fullYearWindow(2026)).total, 8000, "2026 New Money = the Roth's 5000 lump + 3000 drafts");
eq((await counts(U.ownerB)).a, 1, "agency B's account untouched");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
