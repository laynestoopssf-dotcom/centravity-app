// Beta 2.0 launch funnel (verify:phase11): migration 20261216020000 replayed twice in PGlite (cohort backfill,
// 20-seat cap, seat holds, super-admin RPCs), the real checkout / webhook code in app/actions/stripeAdmin.ts run
// against that database with a fake Stripe, the public /api/cohort-status route, and the archived-user gate in
// proxy.ts.
import { register } from "node:module";
import { PGlite } from "@electric-sql/pglite";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

register(
  "data:text/javascript," +
    encodeURIComponent(`
      const stub = (code) => ({ url: "data:text/javascript," + encodeURIComponent(code), shortCircuit: true });
      export async function resolve(s, c, next) {
        if (s === "server-only") return stub("export {}");
        if (s.endsWith("/supabaseAdmin") || s.endsWith("/supabaseAdmin.ts")) return stub("export const supabaseAdmin = new Proxy({}, { get: (_, k) => globalThis.__admin[k] });");
        if (s === "stripe") return stub("export default class Stripe { constructor() { return globalThis.__stripe; } }");
        if (s === "@supabase/ssr") return stub("export const createServerClient = (...a) => globalThis.__ssr(...a);");
        if (s === "next/server") return next("next/server.js", c);
        try { return await next(s, c); } catch (e) { if (s.startsWith(".") && !s.endsWith(".ts")) return next(s + ".ts", c); throw e; }
      }`)
);
const APP = path.resolve(fileURLToPath(import.meta.url), "../../..");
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

const PRICE = {
  BETA1: "price_beta1_50", STANDARD_OLD: "price_standard_old", B2M: "price_b2_month", B2Y: "price_b2_year",
  OFFM: "price_office_month", OFFY: "price_office_year", RETM: "price_retail_month", RETS: "price_retail_setup",
};
const ENV = {
  NEXT_PUBLIC_STRIPE_BETA_PRICE_ID: PRICE.BETA1, NEXT_PUBLIC_STRIPE_STANDARD_PRICE_ID: PRICE.STANDARD_OLD,
  STRIPE_PRICE_BETA2_MONTHLY: PRICE.B2M, STRIPE_PRICE_BETA2_ANNUAL: PRICE.B2Y,
  STRIPE_PRICE_OFFICE_ADDON_MONTHLY: PRICE.OFFM, STRIPE_PRICE_OFFICE_ADDON_ANNUAL: PRICE.OFFY,
  STRIPE_PRICE_RETAIL_MONTHLY: PRICE.RETM, STRIPE_PRICE_RETAIL_SETUP: PRICE.RETS,
  STRIPE_PRICE_BETA1_MONTHLY: PRICE.BETA1,
};
Object.assign(process.env, ENV, { STRIPE_SECRET_KEY: "sk_test_harness", NEXT_PUBLIC_APP_URL: "https://app.centravity.test" });

const plans = await import(`${APP}/utils/billingPlans.ts`);
const billing = await import(`${APP}/utils/billing.ts`);

// ===================================================================================================
console.log("\nCheckout planner (utils/billingPlans.ts)");
const allow = plans.checkoutPriceAllowlist(ENV);
eq([...allow].sort(), [PRICE.B2M, PRICE.B2Y, PRICE.OFFM, PRICE.OFFY, PRICE.RETM, PRICE.RETS].sort(), "allowlist = the six Beta 2.0 / add-on / retail prices");
ok(!allow.has(PRICE.BETA1) && !allow.has(PRICE.STANDARD_OLD), "Beta 1.0 $50 and the old standard price are never in the allowlist");
ok(!plans.checkoutPriceAllowlist({ ...ENV, STRIPE_PRICE_BETA2_MONTHLY: PRICE.BETA1 }).has(PRICE.BETA1), "even if a Beta 2.0 env var is mis-set to the $50 price, it stays out");
eq(plans.missingPriceEnv({ ...ENV, STRIPE_PRICE_BETA2_MONTHLY: PRICE.BETA1 }, "beta_2", "month", 0), ["STRIPE_PRICE_BETA2_MONTHLY"], "...and checkout reports it as not configured");
eq([plans.rejectedClientPrices({ priceId: PRICE.BETA1 }, ENV), plans.rejectedClientPrices({ line_items: [{ price: PRICE.BETA1, quantity: 1 }] }, ENV),
  plans.rejectedClientPrices({ price: PRICE.STANDARD_OLD }, ENV), plans.rejectedClientPrices({ plan: { tier: "beta_1" } }, ENV)],
  [[PRICE.BETA1], [PRICE.BETA1], [PRICE.STANDARD_OLD], ["(unrecognized price payload)"]], "client price overrides outside the allowlist are rejected (priceId, line_items, price, plan)");
eq([plans.rejectedClientPrices({ accessToken: "t" }, ENV), plans.rejectedClientPrices({ priceId: null }, ENV), plans.rejectedClientPrices({ priceId: PRICE.B2M }, ENV), plans.rejectedClientPrices(null, ENV)],
  [[], [], [], []], "no price fields / null / an allowlisted id -> nothing rejected (the server still decides)");
ok(!plans.checkoutPriceAllowlist({ ...ENV, STRIPE_PRICE_BETA1_MONTHLY: "price_b1_new" }).has("price_b1_new"), "STRIPE_PRICE_BETA1_MONTHLY is never client-nameable, even when it's a new id");
eq([plans.missingPriceEnv(ENV, "beta_1", "month", 1), plans.missingPriceEnv({ ...ENV, STRIPE_PRICE_BETA1_MONTHLY: "" }, "beta_1", "month", 0)], [[], ["STRIPE_PRICE_BETA1_MONTHLY"]],
  "beta_1 checkout may reuse the existing $50 price id; without STRIPE_PRICE_BETA1_MONTHLY it reports not configured");
eq(plans.missingPriceEnv({}, "beta_2", "year", 2), ["STRIPE_PRICE_BETA2_ANNUAL", "STRIPE_PRICE_OFFICE_ADDON_ANNUAL"], "missing env diagnostics list names only");
eq([1, 2, 4, 0, -3, NaN, "3", 1000].map(plans.extraOfficeCount), [0, 1, 3, 0, 0, 0, 2, 99], "extraOffices = max(0, officeCount - 1), clamped");

const base = { agencyId: "A", customerId: "cus_1", successUrl: "https://s", cancelUrl: "https://c", expiresAt: 1, prices: plans.readPriceConfig(ENV) };
const b2 = plans.buildCheckoutSessionParams({ ...base, offer: "beta_2", interval: "month", extraOffices: 0, trialDays: 60, requireCardUpfront: true });
eq([b2.mode, b2.line_items, b2.payment_method_collection, b2.subscription_data.trial_period_days, b2.subscription_data.metadata, b2.subscription_data.trial_settings],
  ["subscription", [{ price: PRICE.B2M, quantity: 1 }], "always", 60, { agency_id: "A", cohort_tier: "beta_2" }, undefined], "Beta 2.0 monthly: $79 x1, 60-day trial, card required, cohort metadata");
const b2y = plans.buildCheckoutSessionParams({ ...base, offer: "beta_2", interval: "year", extraOffices: 2, trialDays: 60, requireCardUpfront: false });
eq([b2y.line_items, b2y.payment_method_collection, b2y.subscription_data.trial_settings], [[{ price: PRICE.B2Y, quantity: 1 }, { price: PRICE.OFFY, quantity: 2 }], "if_required", { end_behavior: { missing_payment_method: "pause" } }],
  "Beta 2.0 annual + 2 extra offices, no card upfront: $790 + 2 x $390, if_required, pause at trial end");
const ret = plans.buildCheckoutSessionParams({ ...base, offer: "retail", interval: "month", extraOffices: 1, trialDays: 60, requireCardUpfront: true });
eq([ret.line_items, ret.subscription_data.trial_period_days, ret.payment_method_collection, ret.subscription_data.metadata.cohort_tier],
  [[{ price: PRICE.RETM, quantity: 1 }, { price: PRICE.RETS, quantity: 1 }, { price: PRICE.OFFM, quantity: 1 }], undefined, undefined, "retail"], "Retail: $129/mo + $199 setup (+ office add-on), no trial, cohort retail");
ok([b2, b2y, ret].every((p: any) => p.line_items.every((l: any) => allow.has(l.price))), "every Beta 2.0 / Retail line item is in the allowlist");
const b1 = plans.buildCheckoutSessionParams({ ...base, offer: "beta_1", interval: "year", extraOffices: 2, trialDays: 60, requireCardUpfront: false, trialEnd: 1900000000 });
eq([b1.line_items, b1.payment_method_collection, b1.subscription_data.trial_end, b1.subscription_data.trial_period_days, b1.subscription_data.trial_settings, b1.subscription_data.metadata],
  [[{ price: PRICE.BETA1, quantity: 1 }, { price: PRICE.OFFM, quantity: 2 }], "always", 1900000000, undefined, undefined, { agency_id: "A", cohort_tier: "beta_1" }],
  "Beta 1.0: $50/mo + monthly office add-ons (never annual), card required, first charge at the beta end, no Beta 2.0 trial");
eq(plans.buildCheckoutSessionParams({ ...base, offer: "beta_1", interval: "month", extraOffices: 0, trialDays: 60, requireCardUpfront: true }).subscription_data.trial_end, undefined, "...and bills immediately when no trial end is given");
const sa0 = (await import(`${APP}/app/actions/stripeAdmin.ts`)).beta1TrialEnd;
const NOW = Date.parse("2026-12-16T12:00:00Z");
eq([sa0("2027-01-15T12:00:00Z", NOW), sa0("2026-12-17T12:00:00Z", NOW), sa0("2026-12-01T00:00:00Z", NOW), sa0(null, NOW), sa0("garbage", NOW)],
  [Date.parse("2027-01-15T12:00:00Z") / 1000, null, null, null, null], "trial_end = beta_expires_at only when it's > 48h out (Stripe's minimum); ended / never set / invalid -> bill now");

const cohort = (tier: string | null, meta: any, prices: string[]) => plans.cohortAfterSubscription(tier, { metadata: meta, priceIds: prices }, ENV);
eq([cohort("beta_1", {}, [PRICE.BETA1]), cohort("beta_1", { cohort_tier: "beta_2" }, [PRICE.B2M]), cohort("internal", { cohort_tier: "retail" }, [PRICE.RETM]), cohort("vip_comp", {}, [PRICE.B2M])],
  ["beta_1", "beta_1", "internal", "vip_comp"], "webhook keeps beta_1 / internal / vip_comp no matter what the subscription says");
eq([cohort("beta_2", { cohort_tier: "beta_2" }, [PRICE.B2M]), cohort("beta_2", { cohort_tier: "retail" }, [PRICE.RETM]), cohort("beta_2", {}, [PRICE.B2Y]), cohort("retail", {}, [PRICE.RETM])],
  ["beta_2", "retail", "beta_2", "retail"], "Beta 2.0 / Retail checkouts lock their cohort (metadata, else price)");
eq([cohort("beta_2", { cohort_tier: "beta_1" }, [PRICE.BETA1]), cohort("retail", { cohort_tier: "beta_1" }, [PRICE.BETA1]), cohort(null, { cohort_tier: "beta_1" }, [PRICE.BETA1]), cohort("beta_1", { cohort_tier: "beta_1" }, [PRICE.BETA1, PRICE.OFFM])],
  ["beta_2", "retail", null, "beta_1"], "beta_1 metadata / the $50 price can never move anyone into beta_1; a beta_1 checkout keeps beta_1");

const gate = (a: any) => JSON.stringify(billing.billingGate(a));
const past = new Date(Date.now() - 86400000).toISOString();
eq([gate({ cohort_tier: "beta_2", subscription_status: "trialing" }), gate({ cohort_tier: "beta_2", subscription_status: "active" }), gate({ cohort_tier: "retail", subscription_status: "trialing" })],
  Array(3).fill(JSON.stringify({ locked: false })), "trialing / active grant full access");
eq([gate({ cohort_tier: "beta_2", subscription_status: null }), gate({ cohort_tier: "beta_2", subscription_status: "canceled" }), gate({ cohort_tier: "beta_2", subscription_status: "paused" }), gate({ cohort_tier: "retail", subscription_status: "past_due" })],
  [{ locked: true, reason: "subscribe" }, { locked: true, reason: "subscribe" }, { locked: true, reason: "payment_issue" }, { locked: true, reason: "payment_issue" }].map((x) => JSON.stringify(x)), "new / canceled -> subscribe; paused / past_due -> payment issue");
eq([gate({ cohort_tier: "beta_1" }), gate({ cohort_tier: "internal" }), gate({ cohort_tier: "vip_comp" }), gate({ subscription_status: null })],
  Array(4).fill(JSON.stringify({ locked: false })), "beta_1 / internal / vip_comp / pre-migration rows stay open with no subscription");
eq([gate({ cohort_tier: "beta_1", beta_expires_at: past }), gate({ cohort_tier: "beta_1", beta_expires_at: past, subscription_status: "trialing" }), billing.isBetaAccessLocked({ beta_expires_at: past, subscription_status: "trialing" })],
  [JSON.stringify({ locked: true, reason: "beta_ended" }), JSON.stringify({ locked: false }), false], "legacy beta-expiry rule kept, and trialing now counts as access there too");
eq(Object.keys(plans.publicAvailability({ active_cohort: "beta_2", cap: 20, claimed: 3, remaining: 17, is_full: false, trial_days: 60, overflow_behavior: "waitlist", agencies: [{ name: "X" }], email: "a@b" })!),
  [...plans.AVAILABILITY_KEYS], "publicAvailability keeps exactly the seven public keys");

// ===================================================================================================
console.log("\nMigration 20261216020000 (PGlite)");
const M = fs.readFileSync(`${APP}/supabase/migrations/20261216020000_beta2_cohorts_and_billing.sql`, "utf8");
const PHASE3 = fs.readFileSync(`${APP}/supabase/migrations/20261201020000_harden_multitenant_rls.sql`, "utf8");
const liveGuard = PHASE3.slice(PHASE3.indexOf("create or replace function public.guard_agencies_sensitive_columns()"),
  PHASE3.indexOf("for each row execute function public.guard_agencies_sensitive_columns();") + "for each row execute function public.guard_agencies_sensitive_columns();".length);
const { PHASE3_DEPS_SQL } = await import("./phase3-prelude.mts");

const DEMO = "a523642c-4a0a-479a-b2eb-e37864b9626f", STOOPS = "50000000-0000-0000-0000-000000000001", STOOPS_AGENCY = "50000000-0000-0000-0000-000000000002";
const LEGACY = [1, 2, 3, 4].map((i) => `5100000${i}-0000-0000-0000-000000000000`);
const NEW = Array.from({ length: 24 }, (_, i) => `6${String(i + 1).padStart(7, "0")}-0000-0000-0000-000000000000`);
const VIP = "71000000-0000-0000-0000-000000000001", LATE = "72000000-0000-0000-0000-000000000001";
const owner = (agency: string) => `9${agency.slice(1)}`;
const GODMODE = "c1000000-0000-0000-0000-000000000001", PRODUCER = "c1000000-0000-0000-0000-000000000002", ARCHIVED = "c1000000-0000-0000-0000-000000000003";

const db = new PGlite();
await db.exec(`
  create role authenticated; create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create table public.agencies(id uuid primary key, name text, custom_roles jsonb default '[]', created_at timestamptz default now());
  create table public.profiles(id uuid primary key, agency_id uuid references public.agencies(id), role text, is_archived boolean default false);
  create table public.offices(id uuid primary key default gen_random_uuid(), agency_id uuid references public.agencies(id), name text);
  create table public.policies(id uuid primary key default gen_random_uuid(), agency_id uuid);
`);
await db.exec(PHASE3_DEPS_SQL);
await db.exec(`create function public.user_is_agency_owner_admin(uuid) returns boolean language sql as $$ select false $$;\n${liveGuard}`);
await db.exec(`
  insert into public.agencies(id, name, created_at) values
    ('${STOOPS}', 'Stoops Insurance & Financial Services Inc.', '2026-07-22'), ('${STOOPS_AGENCY}', 'Stoops Agency ', '2026-07-20'), ('${DEMO}', 'Centravity Demo Agency', '2026-08-27'),
    ${LEGACY.map((id, i) => `('${id}', 'Legacy Founder ${i + 1}', '2026-09-0${i + 1}')`).join(", ")};
  update public.agencies set is_beta_user = true where id in ('${LEGACY[1]}', '${LEGACY[2]}', '${LEGACY[3]}');
`);
const tiers = async () => Object.fromEntries((await db.query<any>(`select id, cohort_tier from public.agencies order by id`)).rows.map((r: any) => [r.id, r.cohort_tier]));
const snapshot = async () => (await db.query<{ s: string }>(`select string_agg(x, E'\\n' order by x) s from (
  select 'fn ' || p.proname || ' ' || md5(pg_get_functiondef(p.oid)) || ' ' || coalesce(array_to_string(p.proacl, ','), '') x from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
  union all select 'col ' || column_name || ' ' || data_type || ' ' || coalesce(column_default, '') from information_schema.columns where table_schema = 'public' and table_name in ('agencies', 'platform_cohort_settings')
  union all select 'con ' || conname || ' ' || pg_get_constraintdef(oid) from pg_constraint where conrelid in ('public.agencies'::regclass)
  union all select 'trg ' || tgname from pg_trigger where tgrelid = 'public.agencies'::regclass and not tgisinternal
  union all select 'row ' || to_jsonb(s)::text from public.platform_cohort_settings s) t`)).rows[0].s;

await db.exec("begin;\n" + M + "\ncommit;");
const t1 = await tiers();
eq([t1[DEMO], t1[STOOPS], t1[STOOPS_AGENCY]], ["internal", "internal", "internal"], "backfill: the Demo Agency, Stoops Insurance & Financial Services Inc. and \"Stoops Agency\" are internal");
eq(LEGACY.map((id) => t1[id]), ["beta_1", "beta_1", "beta_1", "beta_1"], "backfill: the 4 pre-existing real agencies are beta_1 (incl. one without is_beta_user)");
await db.exec(`insert into public.agencies(id, name) values ('${LATE}', 'Signed Up Between Runs')`);
const snap1 = await snapshot();
await db.exec("begin;\n" + M + "\ncommit;");
eq((await tiers())[LATE], "beta_2", "re-running the migration never re-backfills: an agency created after it stays beta_2");
ok(snap1 === (await snapshot()), "applies twice; functions, grants, columns, constraints, triggers and settings identical");
eq((await db.query<any>(`select * from public.platform_cohort_settings`)).rows.map(({ updated_at, ...r }: any) => r),
  [{ id: 1, active_cohort: "beta_2", beta_2_cap: 20, trial_days: 60, require_card_upfront: true, overflow_behavior: "waitlist", updated_by: null }], "singleton defaults: beta_2, 20 seats, 60 days, card upfront, waitlist when full");
let bad = "";
try { await db.exec(`insert into public.platform_cohort_settings(id) values (2)`); } catch (e: any) { bad = e.code; }
eq(bad, "23514", "the settings table can only ever hold row id = 1");
bad = "";
try { await db.exec(`update public.agencies set cohort_tier = 'gold' where id = '${LATE}'`); } catch (e: any) { bad = e.code; }
eq(bad, "23514", "cohort_tier CHECK rejects unknown tiers");
await db.exec(`delete from public.agencies where id = '${LATE}'`);

// Owners, offices and a super-admin.
await db.exec(`
  insert into public.agencies(id, name) values ${[...NEW, VIP].map((id, i) => `('${id}', 'New Agency ${i + 1}')`).join(", ")};
  insert into public.profiles(id, agency_id, role) select ('9' || substr(id::text, 2))::uuid, id, 'owner' from public.agencies;
  insert into public.profiles(id, agency_id, role) values ('${PRODUCER}', '${NEW[0]}', 'producer'), ('${ARCHIVED}', '${NEW[1]}', 'owner');
  update public.profiles set is_archived = true where id = '${ARCHIVED}';
  insert into public.offices(agency_id, name) select id, 'Main' from public.agencies;
  insert into public.offices(agency_id, name) values ('${NEW[5]}', 'Second'), ('${NEW[5]}', 'Third');
  insert into auth.users(id, email) values ('${GODMODE}', 'platform-admin@centravity.invalid');
  alter table public.agencies enable row level security;
  create policy agencies_select_own on public.agencies for select to authenticated using (id = (select agency_id from public.profiles where id = auth.uid()));
  create policy agencies_update_own on public.agencies for update to authenticated using (id = (select agency_id from public.profiles where id = auth.uid()));
  create policy agencies_insert_any on public.agencies for insert to authenticated with check (true);
  grant usage on schema public, auth to authenticated, anon, service_role;
  grant select, insert, update on public.agencies to authenticated;
  grant select on public.profiles to authenticated;
  grant execute on function auth.uid() to authenticated, anon, service_role;
`);
eq((await db.query<any>(`select count(*)::int n from public.agencies where cohort_tier = 'beta_2'`)).rows[0].n, 25, "new agencies default to beta_2 (unsubscribed, so they hold no seat yet)");

async function as(role: "anon" | "authenticated" | "service_role", uid: string | null, sql: string, params: unknown[] = []): Promise<any> {
  await db.exec("begin");
  try {
    await db.exec(`set local role ${role}; select set_config('request.jwt.claim.sub', '${uid ?? ""}', true);`);
    const r = await db.query<any>(sql, params);
    await db.exec("commit");
    return r.rows[0] ? Object.values(r.rows[0])[0] : r.affectedRows;
  } catch (e: any) {
    await db.exec("rollback");
    return `E:${e.code}`;
  }
}
const avail = async () => as("anon", null, `select public.get_beta2_availability()`);
const reserve = async (agency: string) => as("service_role", null, `select public.reserve_beta2_checkout($1, 35)`, [agency]);
const holdOf0 = async (agency: string) => (await db.query<any>(`select checkout_reserved_until is not null held from public.agencies where id = $1`, [agency])).rows[0].held;
const setStatus = (ids: string[], status: string | null) => db.exec(`update public.agencies set subscription_status = ${status === null ? "null" : `'${status}'`}, checkout_reserved_until = null where id in (${ids.map((i) => `'${i}'`).join(",")})`);

const a0 = await avail();
eq(Object.keys(a0).sort(), [...plans.AVAILABILITY_KEYS].sort(), "get_beta2_availability (anon): exactly active_cohort, cap, claimed, remaining, is_full, trial_days, overflow_behavior");
eq([a0.claimed, a0.remaining, a0.is_full], [0, 20, false], "fresh: 0 / 20 claimed");
await setStatus(LEGACY, "active");
await setStatus([DEMO, STOOPS], "trialing");
await db.exec(`update public.agencies set cohort_tier = 'vip_comp', subscription_status = 'active' where id = '${VIP}'`);
eq((await avail()).claimed, 0, "4 active beta_1 + 2 trialing internal + 1 active vip_comp agencies: still 0 seats claimed");

console.log("\n20-seat cap");
const offers: string[] = [];
for (const id of NEW.slice(0, 20)) offers.push((await reserve(id)).offer);
eq([offers.every((o) => o === "beta_2"), (await avail()).claimed], [true, 20], "20 checkouts each reserve a seat: 20 / 20 claimed");
await setStatus(NEW.slice(0, 6), "trialing");
await setStatus(NEW.slice(6, 10), "active");
const mid = await avail();
eq([mid.claimed, mid.remaining, mid.is_full], [20, 0, true], "6 trialing + 4 active + 10 open checkout holds = 20 / 20, full");
const r21 = await reserve(NEW[20]);
eq([r21.offer, (await db.query<any>(`select checkout_reserved_until from public.agencies where id = $1`, [NEW[20]])).rows[0].checkout_reserved_until], ["full", null], "21st checkout: COHORT_FULL, and it gets no hold");
eq((await reserve(NEW[12])).offer, "beta_2", "an agency retrying its own open checkout keeps its seat (not counted twice)");
eq((await avail()).claimed, 20, "...and the count stays 20");

await db.exec(`update public.agencies set checkout_reserved_until = now() - interval '1 second' where id = '${NEW[19]}'`);
const afterExpiry = await avail();
eq([afterExpiry.claimed, afterExpiry.remaining], [19, 1], "an expired hold releases its seat immediately (no cleanup job needed)");
eq((await reserve(NEW[20])).offer, "beta_2", "...so the 21st agency can now claim it");
eq((await reserve(NEW[21])).offer, "full", "and the 22nd is blocked again");

await db.exec(`update public.agencies set checkout_session_id = 'cs_hold_20' where id = '${NEW[20]}'`);
eq(await as("service_role", null, `select public.release_beta2_checkout($1, 'cs_other')`, [NEW[20]]), 0, "checkout.session.expired for an older session doesn't release a newer hold");
eq(await as("service_role", null, `select public.release_beta2_checkout($1, 'cs_hold_20')`, [NEW[20]]), 1, "checkout.session.expired for the holding session releases it");
eq((await avail()).claimed, 19, "seat back: 19 / 20");
await setStatus([NEW[0]], "canceled");
await setStatus([NEW[1]], "incomplete_expired");
eq((await avail()).claimed, 17, "canceled and abandoned (incomplete_expired) beta_2 agencies free their seats");
await setStatus([NEW[0]], "trialing");
await setStatus([NEW[1]], "past_due");
eq((await avail()).claimed, 19, "past_due still holds its seat (subscription alive)");

await setStatus([LEGACY[2]], null);
const claimedPreB1 = (await avail()).claimed;
eq([(await reserve(LEGACY[2])).offer, (await reserve(LEGACY[0])).offer, (await reserve(STOOPS_AGENCY)).offer, (await reserve(DEMO)).offer, (await reserve(VIP)).offer, (await reserve(NEW[2])).offer],
  ["beta_1", "subscribed", "legacy", "legacy", "legacy", "subscribed"], "an unsubscribed beta_1 agency gets its own beta_1 offer; a paying one is 'subscribed'; internal / vip_comp never self-serve");
await setStatus([VIP], null);
eq((await reserve(VIP)).offer, "legacy", "an unsubscribed vip_comp agency is never offered a checkout");
await setStatus([VIP], "active");
eq([(await holdOf0(LEGACY[2])), (await avail()).claimed], [false, claimedPreB1], "the beta_1 offer takes no Beta 2.0 seat and leaves no hold");
await db.exec(`update public.agencies set cohort_tier = 'retail' where id = '${NEW[22]}'`);
eq((await reserve(NEW[22])).offer, "beta_2", "a retail-tier agency follows the active cohort, never beta_1");
await db.exec(`update public.agencies set cohort_tier = 'beta_2', checkout_reserved_until = null where id = '${NEW[22]}'`);

const fnDef = (await db.query<any>(`select pg_get_functiondef('public.reserve_beta2_checkout(uuid,integer)'::regprocedure) d`)).rows[0].d as string;
ok(/from public\.platform_cohort_settings where id = 1 for update;/.test(fnDef) && fnDef.indexOf("for update") < fnDef.indexOf("beta2_claimed_seats("),
  "reservation locks the settings row FOR UPDATE before counting -> concurrent checkouts are serialized");

console.log("\nSuper-admin controls and permissions");
const NONADMIN = owner(NEW[3]);
const denied = {
  overview: await as("authenticated", NONADMIN, `select public.admin_get_cohort_overview()`),
  update: await as("authenticated", NONADMIN, `select public.admin_update_cohort_settings(p_beta_2_cap => 100)`),
  setTier: await as("authenticated", NONADMIN, `select public.admin_set_agency_cohort($1, 'vip_comp')`, [NEW[3]]),
  readTable: await as("authenticated", NONADMIN, `select count(*) from public.platform_cohort_settings`),
  writeTable: await as("authenticated", NONADMIN, `update public.platform_cohort_settings set beta_2_cap = 100`),
  reserve: await as("authenticated", NONADMIN, `select public.reserve_beta2_checkout($1, 35)`, [NEW[22]]),
  release: await as("authenticated", NONADMIN, `select public.release_beta2_checkout($1, null)`, [NEW[12]]),
  seats: await as("authenticated", NONADMIN, `select public.beta2_claimed_seats(null)`),
  producerOverview: await as("authenticated", PRODUCER, `select public.admin_get_cohort_overview()`),
};
eq(Object.values(denied), Array(9).fill("E:42501"), "non-admins: overview, settings update, tier override, table read/write, reserve, release, seat count -> 42501");
const anonDenied = [await as("anon", null, `select public.admin_get_cohort_overview()`), await as("anon", null, `select public.admin_update_cohort_settings(p_active_cohort => 'retail')`),
  await as("anon", null, `select public.reserve_beta2_checkout($1, 35)`, [NEW[22]]), await as("anon", null, `select count(*) from public.platform_cohort_settings`)];
eq(anonDenied, Array(4).fill("E:42501"), "anon: same, only get_beta2_availability is public");
eq((await db.query<any>(`select beta_2_cap from public.platform_cohort_settings`)).rows[0].beta_2_cap, 20, "nothing changed");

const ov = await as("authenticated", GODMODE, `select public.admin_get_cohort_overview()`);
eq([ov.claimed, ov.counts.beta_1, ov.counts.vip_comp, ov.counts.internal, ov.agencies.length], [19, 4, 1, 3, 32], "super-admin overview: 19 claimed, 4 beta_1, 1 VIP, 3 internal, every agency listed");
eq([await as("authenticated", GODMODE, `select public.admin_update_cohort_settings(p_trial_days => 9999)`), await as("authenticated", GODMODE, `select public.admin_update_cohort_settings(p_overflow_behavior => 'free')`)],
  ["E:22023", "E:22023"], "super-admin input is validated (22023)");
const vip = await as("authenticated", GODMODE, `select public.admin_set_agency_cohort($1, 'vip_comp')`, [NEW[3]]);
eq([vip !== undefined && !String(vip).startsWith("E:"), (await avail()).claimed], [true, 18], "VIP Comp override: the agency stops consuming a paid seat");
eq(JSON.stringify(billing.billingGate({ cohort_tier: "vip_comp", subscription_status: null })), JSON.stringify({ locked: false }), "...and has full access at $0");

const cap = await as("authenticated", GODMODE, `select public.admin_update_cohort_settings(p_beta_2_cap => 18, p_overflow_behavior => 'retail')`);
eq([cap.cap, cap.is_full, cap.overflow_behavior], [18, true, "retail"], "super-admin lowers the cap to 18 with auto-flip to retail");
const overflow = await reserve(NEW[22]);
eq([overflow.offer, (await db.query<any>(`select checkout_reserved_until from public.agencies where id = $1`, [NEW[22]])).rows[0].checkout_reserved_until], ["retail", null], "full + retail overflow: the next signup is offered Retail and takes no seat");
await as("authenticated", GODMODE, `select public.admin_update_cohort_settings(p_beta_2_cap => 20, p_overflow_behavior => 'waitlist', p_active_cohort => 'retail')`);
eq((await reserve(NEW[22])).offer, "retail", "Flip Active Offer -> Retail: Retail even with seats left");
await as("authenticated", GODMODE, `select public.admin_update_cohort_settings(p_active_cohort => 'beta_2')`);
eq((await reserve(NEW[22])).offer, "beta_2", "flip back -> Beta 2.0");

console.log("\nClient writes to cohort / billing columns");
const OWN = owner(NEW[4]);
eq([await as("authenticated", OWN, `update public.agencies set name = 'Renamed' where id = $1`, [NEW[4]]),
  await as("authenticated", OWN, `update public.agencies set cohort_tier = 'vip_comp' where id = $1`, [NEW[4]]),
  await as("authenticated", OWN, `update public.agencies set checkout_reserved_until = now() + interval '1 year' where id = $1`, [NEW[4]]),
  await as("authenticated", OWN, `update public.agencies set trial_ends_at = now() + interval '1 year' where id = $1`, [NEW[4]]),
  await as("authenticated", OWN, `update public.agencies set subscription_status = 'active' where id = $1`, [NEW[4]])],
  [1, "E:42501", "E:42501", "E:42501", "E:42501"], "an owner can rename their agency but can't touch cohort, seat hold, trial or subscription fields");
eq(await as("authenticated", OWN, `update public.agencies set cohort_tier = 'beta_1' where id = $1`, [NEW[4]]), "E:42501", "a beta_2 owner can't promote themselves to beta_1");
const LATE3 = "73000000-0000-0000-0000-000000000002";
await as("authenticated", OWN, `insert into public.agencies(id, name, cohort_tier) values ($1, 'Sneaky Founder', 'beta_1')`, [LATE3]);
eq((await db.query<any>(`select cohort_tier from public.agencies where id = $1`, [LATE3])).rows[0].cohort_tier, "beta_2", "a new signup claiming beta_1 on INSERT is normalized to beta_2");
const LATE2 = "73000000-0000-0000-0000-000000000001";
await as("authenticated", OWN, `insert into public.agencies(id, name, cohort_tier, subscription_status, checkout_reserved_until) values ($1, 'Sneaky', 'vip_comp', 'active', now() + interval '1 year')`, [LATE2]);
eq((await db.query<any>(`select cohort_tier, subscription_status, checkout_reserved_until from public.agencies where id = $1`, [LATE2])).rows[0],
  { cohort_tier: "beta_2", subscription_status: null, checkout_reserved_until: null }, "a client-side INSERT is normalized to a plain unsubscribed beta_2 agency");

// ===================================================================================================
console.log("\nServer checkout path (app/actions/stripeAdmin.ts against PGlite, fake Stripe)");
type Q = { table: string; op: "select" | "update"; cols?: string; head?: boolean; values?: Record<string, unknown>; filters: [string, unknown][] };
function builder(q: Q): any {
  const run = async (single: boolean) => {
    const where = q.filters.map(([c], i) => `${c} = $${i + 1}`).join(" and ") || "true";
    const params = q.filters.map(([, v]) => v);
    try {
      if (q.op === "update") {
        const keys = Object.keys(q.values!);
        const sets = keys.map((k, i) => `${k} = $${params.length + i + 1}`).join(", ");
        await db.query(`update public.${q.table} set ${sets} where ${where}`, [...params, ...keys.map((k) => q.values![k])]);
        return { data: null, error: null };
      }
      if (q.head) {
        const r = await db.query<any>(`select count(*)::int n from public.${q.table} where ${where}`, params);
        return { data: null, count: r.rows[0].n, error: null };
      }
      const r = await db.query<any>(`select ${q.cols} from public.${q.table} where ${where}`, params);
      return { data: single ? r.rows[0] ?? null : r.rows, error: null };
    } catch (e: any) {
      return { data: null, error: { code: e.code, message: e.message } };
    }
  };
  const b: any = {
    select: (cols: string, opts?: { head?: boolean }) => builder({ ...q, op: "select", cols, head: opts?.head }),
    update: (values: Record<string, unknown>) => builder({ ...q, op: "update", values }),
    eq: (c: string, v: unknown) => builder({ ...q, filters: [...q.filters, [c, v]] }),
    maybeSingle: () => run(true),
    then: (res: any, rej: any) => run(false).then(res, rej),
  };
  return b;
}
const rpcCalls: string[] = [];
(globalThis as any).__admin = {
  auth: {
    getUser: async (token: string) => {
      const r = await db.query<any>(`select id, email from public.profiles p left join auth.users u using (id) where p.id::text = $1`, [token]);
      return r.rows[0] ? { data: { user: { id: r.rows[0].id, email: r.rows[0].email ?? `${token}@agency.invalid` } }, error: null } : { data: { user: null }, error: { message: "invalid" } };
    },
  },
  from: (table: string) => builder({ table, op: "select", filters: [] }),
  rpc: async (fn: string, args: Record<string, unknown>) => {
    rpcCalls.push(fn);
    const keys = Object.keys(args);
    const r = await as("service_role", null, `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")})`, keys.map((k) => args[k]));
    return typeof r === "string" && r.startsWith("E:") ? { data: null, error: { code: r.slice(2) } } : { data: r, error: null };
  },
};
const stripeCalls: { create: any[]; expire: string[]; customers: number } = { create: [], expire: [], customers: 0 };
const portalCalls: string[] = [];
let stripeFails = false;
const subscriptions = new Map<string, any>();
(globalThis as any).__stripe = {
  customers: { create: async () => ({ id: `cus_${++stripeCalls.customers}` }) },
  checkout: { sessions: {
    create: async (p: any) => { if (stripeFails) throw new Error("stripe down"); stripeCalls.create.push(p); return { id: `cs_${stripeCalls.create.length}`, url: `https://checkout.stripe.test/${stripeCalls.create.length}` }; },
    expire: async (id: string) => { stripeCalls.expire.push(id); return {}; },
    retrieve: async (id: string) => ({ id, metadata: { agency_id: NEW[23] }, subscription: "sub_confirm" }),
  } },
  subscriptions: { retrieve: async (id: string) => subscriptions.get(id) },
  billingPortal: { sessions: { create: async (p: any) => { portalCalls.push(p.customer); return { url: `https://billing.stripe.test/${p.customer}` }; } } },
};
const sa = await import(`${APP}/app/actions/stripeAdmin.ts`);
const ORIGINS = ["https://app.centravity.test"];
const req = (agency: string, extra: Record<string, unknown> = {}) => sa.handleCheckoutRequest({ accessToken: owner(agency), successUrl: "https://app.centravity.test/dashboard?checkout=success", cancelUrl: "https://app.centravity.test/dashboard", ...extra }, ORIGINS);
const holdOf = async (agency: string) => (await db.query<any>(`select checkout_reserved_until is not null held, checkout_session_id from public.agencies where id = $1`, [agency])).rows[0];

const before = { creates: stripeCalls.create.length, rpcs: rpcCalls.length };
const beta1Payloads = [{ priceId: PRICE.BETA1 }, { price: PRICE.BETA1 }, { line_items: [{ price: PRICE.BETA1, quantity: 1 }] }, { priceId: PRICE.STANDARD_OLD }];
const beta1Results = [] as any[];
for (const p of beta1Payloads) beta1Results.push(await req(NEW[23], p));
eq(beta1Results.map((r) => [r.status, r.result.code]), Array(4).fill([400, "PRICE_NOT_ALLOWED"]), "Beta 1.0 $50 (and old standard) payloads are rejected with 400 PRICE_NOT_ALLOWED");
eq([stripeCalls.create.length - before.creates, rpcCalls.length - before.rpcs, (await holdOf(NEW[23])).held], [0, 0, false], "...before any seat is reserved or Stripe is called");
const legacyTry = await req(LEGACY[1]);
eq([legacyTry.status, legacyTry.result.code], [409, "ALREADY_SUBSCRIBED"], "a Beta 1.0 agency already paying $50 can't open a second checkout");
const internalTry = await req(STOOPS_AGENCY);
eq([internalTry.status, internalTry.result.code], [409, "LEGACY_PLAN"], "an internal agency (\"Stoops Agency\") can't open a checkout");
eq(stripeCalls.create.length - before.creates, 0, "...no Stripe call for either");

const ok23 = await req(NEW[23], { billingInterval: "year", officeCount: 1 });
const p23 = stripeCalls.create.at(-1);
eq([ok23.status, ok23.result.success, ok23.result.offer], [200, true, "beta_2"], "open seat: checkout starts as Beta 2.0");
eq([p23.line_items, p23.subscription_data.trial_period_days, p23.payment_method_collection, p23.subscription_data.metadata],
  [[{ price: PRICE.B2Y, quantity: 1 }], 60, "always", { agency_id: NEW[23], cohort_tier: "beta_2" }], "Stripe gets $790/yr, 60-day trial, card upfront, agency + cohort metadata");
ok(p23.success_url.endsWith("&session_id={CHECKOUT_SESSION_ID}") && p23.expires_at - Date.now() / 1000 >= 30 * 60, "success URL carries {CHECKOUT_SESSION_ID}; session lives >= 30 min (Stripe minimum)");
eq(await holdOf(NEW[23]), { held: true, checkout_session_id: "cs_" + stripeCalls.create.length }, "the seat hold records its Checkout Session id");
const full = await avail();
eq([full.claimed, full.is_full], [20, true], "that hold takes the last seat: 20 / 20");
const blocked = await req(NEW[21]);
eq([blocked.status, blocked.result.code, (await holdOf(NEW[21])).held], [409, "COHORT_FULL", false], "21st owner through the server: 409 COHORT_FULL, no hold, no Stripe call");

await setStatus([NEW[5]], null);
const multi = await req(NEW[5], { officeCount: 1 });
eq([multi.result.success, stripeCalls.create.at(-1).line_items], [true, [{ price: PRICE.B2M, quantity: 1 }, { price: PRICE.OFFM, quantity: 2 }]], "office add-ons come from the agency's real office count (3 offices -> 2 x $39), not the client's lower number");

stripeFails = true;
await setStatus([NEW[6]], null);
const failed = await req(NEW[6]);
stripeFails = false;
eq([failed.status, failed.result.code, (await holdOf(NEW[6])).held], [500, "FAILED", false], "Stripe failure: generic error and the seat hold is released");
delete process.env.STRIPE_PRICE_BETA2_MONTHLY;
const noEnv = await req(NEW[6]);
process.env.STRIPE_PRICE_BETA2_MONTHLY = PRICE.B2M;
eq([noEnv.status, noEnv.result.code, (await holdOf(NEW[6])).held, /STRIPE_/.test(noEnv.result.error)], [503, "BILLING_NOT_CONFIGURED", false, false], "missing price env: 503, hold released, env names stay out of the response");
const archived = await sa.handleCheckoutRequest({ accessToken: ARCHIVED }, ORIGINS);
eq([archived.status, archived.result.code], [401, "UNAUTHORIZED"], "an archived owner can't start checkout");
const producer = await sa.handleCheckoutRequest({ accessToken: PRODUCER }, ORIGINS);
eq([producer.status, producer.result.code], [401, "UNAUTHORIZED"], "a producer can't start checkout");
const evil = await sa.handleCheckoutRequest({ accessToken: owner(NEW[22]), successUrl: "https://evil.example/x" }, ORIGINS);
ok(evil.result.success && stripeCalls.create.at(-1).success_url.startsWith("https://app.centravity.test/dashboard?checkout=success"), "off-site success URL replaced by the app default");

console.log("\nWebhook sync (idempotent, Beta 1.0 preserved)");
const row = async (id: string) => (await db.query<any>(`select cohort_tier, subscription_status, plan_id, stripe_subscription_id, checkout_reserved_until is not null held, checkout_session_id, trial_ends_at is not null has_trial, cohort_locked_at is not null locked from public.agencies where id = $1`, [id])).rows[0];
const claimedBeforeSync = (await avail()).claimed;
const trialEnd = Math.floor(Date.now() / 1000) + 60 * 86400;
const sub23 = { id: "sub_23", status: "trialing", customer: "cus_x", trial_end: trialEnd, metadata: { agency_id: NEW[23], cohort_tier: "beta_2" }, items: { data: [{ price: { id: PRICE.B2Y } }] } };
await sa.syncSubscriptionToAgency(sub23);
const synced = await row(NEW[23]);
eq(synced, { cohort_tier: "beta_2", subscription_status: "trialing", plan_id: PRICE.B2Y, stripe_subscription_id: "sub_23", held: false, checkout_session_id: null, has_trial: true, locked: true },
  "checkout.session.completed: trialing, beta_2 locked in, trial end stored, seat hold swapped for the live subscription");
await sa.syncSubscriptionToAgency(sub23);
await sa.syncSubscriptionToAgency(sub23);
eq(await row(NEW[23]), synced, "replayed 3x: identical row");
eq((await avail()).claimed, claimedBeforeSync, "the seat stays claimed across the hold -> trialing swap (never double-counted, never dropped)");

await db.exec(`update public.agencies set stripe_customer_id = 'cus_legacy_2', subscription_status = null where id = '${LEGACY[1]}'`);
const legacySub = { id: "sub_legacy_2", status: "active", customer: "cus_legacy_2", trial_end: null, metadata: {}, items: { data: [{ price: { id: PRICE.BETA1 } }] } };
await sa.syncSubscriptionToAgency(legacySub);
eq(await row(LEGACY[1]), { cohort_tier: "beta_1", subscription_status: "active", plan_id: PRICE.BETA1, stripe_subscription_id: "sub_legacy_2", held: false, checkout_session_id: null, has_trial: false, locked: false },
  "Beta 1.0 $50 renewal (no metadata, matched by customer): active, still beta_1, $50 price kept");
await sa.syncSubscriptionToAgency({ ...legacySub, status: "past_due" });
await sa.syncSubscriptionToAgency({ ...legacySub, status: "active" });
eq((await row(LEGACY[1])).subscription_status, "active", "Beta 1.0 renewal past_due -> active round-trips");
await sa.syncSubscriptionToAgency({ ...legacySub, id: "sub_old_dead", status: "canceled" });
eq((await row(LEGACY[1])).stripe_subscription_id, "sub_legacy_2", "a stale, canceled older subscription never overwrites the current one");
await sa.syncSubscriptionToAgency({ ...legacySub, metadata: { agency_id: LEGACY[1], cohort_tier: "beta_2" } });
eq((await row(LEGACY[1])).cohort_tier, "beta_1", "even beta_2 metadata can't re-tier a Beta 1.0 agency");
eq((await avail()).claimed, claimedBeforeSync, "Beta 1.0 renewals never touch the founding-seat count");

eq((await req(NEW[19])).result.success, true, "a freed seat can be claimed through the server again");
const sessionIdHeld = (await holdOf(NEW[19])).checkout_session_id;
await sa.releaseExpiredCheckout({ id: "cs_unrelated", metadata: { agency_id: NEW[19] } });
eq((await holdOf(NEW[19])).held, true, "expired event for a different session: hold kept");
await sa.releaseExpiredCheckout({ id: sessionIdHeld, metadata: { agency_id: NEW[19] } });
eq((await holdOf(NEW[19])).held, false, "checkout.session.expired releases the hold");

subscriptions.set("sub_confirm", { ...sub23, id: "sub_confirm", metadata: { agency_id: NEW[23], cohort_tier: "beta_2" } });
const ctx = await sa.resolveBillingContext(owner(NEW[23]));
eq(await sa.confirmAgencyCheckout(ctx, "cs_confirm_1"), "trialing", "return leg confirms the caller's own session immediately");
eq(await sa.confirmAgencyCheckout(await sa.resolveBillingContext(owner(NEW[22])), "cs_confirm_1"), null, "another agency's session id is refused");
eq(await sa.confirmAgencyCheckout(ctx, "javascript:alert(1)"), null, "malformed session ids are refused");
const RET = "https://app.centravity.test/dashboard";
eq([await sa.createPortalSession(ctx, RET), await sa.createPortalSession(await sa.resolveBillingContext(owner(NEW[21])), RET)],
  [{ ok: true, url: "https://billing.stripe.test/cus_1" }, { ok: false, status: 400, code: "NO_STRIPE_CUSTOMER", error: "No billing account yet. Use Set Up Billing to start your subscription." }],
  "Manage Billing opens the portal for the agency's own customer; a clean 400 NO_STRIPE_CUSTOMER without one");

console.log("\nBilling CTA by agency state (Settings -> Billing)");
eq([plans.isStripeCustomerId("cus_PqR123abcXYZ"), plans.isStripeCustomerId("jjjk"), plans.isStripeCustomerId(""), plans.isStripeCustomerId(null), plans.isStripeCustomerId(" cus_1 ")], [true, false, false, false, true], "only a real cus_ id counts as a Stripe customer (Stoops' 4-character placeholder does not)");
eq([
  plans.billingCta({ cohort_tier: "internal", subscription_status: null, stripe_customer_id: "jjjk" }),
  plans.billingCta({ cohort_tier: "internal", subscription_status: "active", stripe_customer_id: "cus_PqR123abcXYZ" }),
  plans.billingCta({ cohort_tier: "vip_comp", subscription_status: "active", stripe_customer_id: null }),
], ["exempt", "exempt", "exempt"], "Internal / VIP comp: no billing button at all (the managed-by-Centravity banner covers it)");
eq([
  plans.billingCta({ cohort_tier: "beta_1", subscription_status: "active", stripe_customer_id: "cus_PqR123abcXYZ" }),
  plans.billingCta({ cohort_tier: "beta_2", subscription_status: "trialing", stripe_customer_id: "cus_PqR123abcXYZ" }),
  plans.billingCta({ cohort_tier: "retail", subscription_status: "canceled", stripe_customer_id: "cus_PqR123abcXYZ" }),
], ["portal", "portal", "portal"], "beta_1 / beta_2 / retail with a cus_ id: Manage Billing opens the Customer Portal");
eq([
  plans.billingCta({ cohort_tier: "beta_1", subscription_status: null, stripe_customer_id: null }),
  plans.billingCta({ cohort_tier: "beta_2", subscription_status: "canceled", stripe_customer_id: "" }),
  plans.billingCta({ cohort_tier: "retail", subscription_status: null, stripe_customer_id: "jjjk" }),
  plans.billingCta(null),
], ["checkout", "checkout", "checkout", "checkout"], "no Stripe customer and no live subscription: Set Up Billing starts Checkout");
eq(plans.billingCta({ cohort_tier: "beta_2", subscription_status: "active", stripe_customer_id: null }), "support", "a live subscription with no customer id never opens Checkout (no duplicate subscription)");
const portalBefore = portalCalls.length;
eq([
  await sa.createPortalSession({ ...ctx, cohortTier: "internal", stripeCustomerId: "jjjk" }, RET),
  await sa.createPortalSession({ ...ctx, cohortTier: "beta_1", stripeCustomerId: "jjjk" }, RET),
  await sa.createPortalSession({ ...ctx, cohortTier: "internal", stripeCustomerId: "cus_PqR123abcXYZ" }, RET),
].map((r: any) => [r.ok, r.status, r.code]), [[false, 400, "BILLING_EXEMPT"], [false, 400, "NO_STRIPE_CUSTOMER"], [false, 400, "BILLING_EXEMPT"]], "the portal action answers 400 for exempt plans and placeholder customer ids");
eq(portalCalls.length - portalBefore, 0, "...without ever calling Stripe's billingPortal.sessions.create");
eq((await sa.createPortalSession({ ...ctx, cohortTier: "beta_1", stripeCustomerId: " cus_PqR123abcXYZ " }, RET) as any).url, "https://billing.stripe.test/cus_PqR123abcXYZ", "a beta_1 agency with a real customer opens its own portal");
const customersBefore = stripeCalls.customers;
eq([await sa.ensureStripeCustomer({ agencyId: "00000000-0000-0000-0000-00000000dead", agencyName: "X", email: null, existingCustomerId: "jjjk" }), stripeCalls.customers - customersBefore], [`cus_${customersBefore + 1}`, 1], "Checkout never reuses a placeholder customer id - it mints a real one");
const settingsSrc = fs.readFileSync(`${APP}/components/SettingsTab.tsx`, "utf8");
ok(/const cta = billingCta\(agencySettings\)/.test(settingsSrc)
  && /cta === 'portal' && <ManageBillingButton/.test(settingsSrc)
  && /cta === 'checkout' && <SetUpBillingButton/.test(settingsSrc)
  && /\{cta === 'exempt' && \(/.test(settingsSrc)
  && (settingsSrc.match(/<ManageBillingButton/g) || []).length === 1, "Settings -> Billing renders Manage Billing only for portal, Set Up Billing only for checkout, the banner only for exempt");
ok(/onAgencyTierChanged\?\.\(agencyId, tier\)/.test(fs.readFileSync(`${APP}/components/settings/CohortControlCard.tsx`, "utf8")) && /onAgencyTierChanged=\{/.test(settingsSrc), "re-tiering your own agency refreshes the Billing view (no stale Internal label)");

console.log("\nBeta 1.0 self-checkout ($50/mo, beta_1 owners only)");
const B1 = LEGACY[2];
await db.exec(`insert into public.offices(agency_id, name) values ('${B1}', 'Second'); update public.agencies set beta_expires_at = null where id = '${B1}'`);
const seatsBeforeB1 = (await avail()).claimed, createsBeforeB1 = stripeCalls.create.length;
const b1Named = await req(B1, { priceId: PRICE.BETA1 });
eq([b1Named.status, b1Named.result.code, stripeCalls.create.length - createsBeforeB1], [400, "PRICE_NOT_ALLOWED", 0], "even a beta_1 owner can't name the $50 price - the server picks it");
const b1Start = await req(B1, { billingInterval: "year", officeCount: 1 });
const pB1 = stripeCalls.create.at(-1);
eq([b1Start.status, b1Start.result.offer, pB1.line_items, pB1.payment_method_collection, pB1.subscription_data.trial_end, pB1.subscription_data.trial_period_days, pB1.subscription_data.metadata],
  [200, "beta_1", [{ price: PRICE.BETA1, quantity: 1 }, { price: PRICE.OFFM, quantity: 1 }], "always", undefined, undefined, { agency_id: B1, cohort_tier: "beta_1" }],
  "beta_1 owner: $50/mo + 1 x $39/mo office (real office count, monthly even when 'year' is sent), card required, billed now");
eq([await holdOf(B1), (await avail()).claimed], [{ held: false, checkout_session_id: "cs_" + stripeCalls.create.length }, seatsBeforeB1], "records its session id (so a second tab's session is expired) but takes no Beta 2.0 seat");
const betaEnds = new Date(Date.now() + 30 * 86400000);
await db.exec(`update public.agencies set beta_expires_at = '${betaEnds.toISOString()}' where id = '${B1}'`);
eq([(await req(B1)).result.success, stripeCalls.create.at(-1).subscription_data.trial_end, stripeCalls.expire.at(-1)], [true, Math.floor(betaEnds.getTime() / 1000), "cs_" + (stripeCalls.create.length - 1)],
  "beta still running: the first $50 charge waits until beta_expires_at; the previous open session is expired");
await db.exec(`update public.agencies set beta_expires_at = null where id = '${B1}'`);

const origRpc = (globalThis as any).__admin.rpc;
(globalThis as any).__admin.rpc = async () => ({ data: { offer: "beta_1", trial_days: 60, require_card_upfront: true }, error: null });
const createsBeforeForge = stripeCalls.create.length;
await setStatus([NEW[7]], null);
const forged = [await req(NEW[7]), await req(STOOPS_AGENCY), await req(VIP)];
(globalThis as any).__admin.rpc = origRpc;
await setStatus([NEW[7]], "active");
eq([forged.map((r) => r.result.code), stripeCalls.create.length - createsBeforeForge], [["LEGACY_PLAN", "LEGACY_PLAN", "LEGACY_PLAN"], 0],
  "defense in depth: even if the RPC said beta_1, a beta_2 / internal / vip_comp agency gets 409 and Stripe is never called");
const tierOf = async (id: string) => (await db.query<any>(`select cohort_tier from public.agencies where id = $1`, [id])).rows[0].cohort_tier;
const withB1 = stripeCalls.create.filter((p) => p.line_items.some((l: any) => l.price === PRICE.BETA1));
ok(withB1.length === 2 && (await Promise.all(withB1.map((p) => tierOf(p.metadata.agency_id)))).every((t) => t === "beta_1") && withB1.every((p) => p.metadata.cohort_tier === "beta_1"),
  "across every checkout in this suite, only beta_1 agencies' sessions ever contain the $50 price");

await sa.syncSubscriptionToAgency({ id: "sub_b1", status: "active", customer: "cus_b1", trial_end: null, metadata: { agency_id: B1, cohort_tier: "beta_1" }, items: { data: [{ price: { id: PRICE.BETA1 } }, { price: { id: PRICE.OFFM } }] } });
eq(await row(B1), { cohort_tier: "beta_1", subscription_status: "active", plan_id: PRICE.BETA1, stripe_subscription_id: "sub_b1", held: false, checkout_session_id: null, has_trial: false, locked: false },
  "webhook: the $50 subscription goes active, the agency stays beta_1, and no Beta 2.0 seat is used");
eq((await avail()).claimed, seatsBeforeB1, "seat count unchanged");
await sa.syncSubscriptionToAgency({ id: "sub_sneak", status: "active", customer: "cus_sneak", trial_end: null, metadata: { agency_id: NEW[7], cohort_tier: "beta_1" }, items: { data: [{ price: { id: PRICE.BETA1 } }] } });
eq(await tierOf(NEW[7]), "beta_2", "a beta_1-tagged subscription on a beta_2 agency never re-tiers it");

const panel = src("components/billing/Beta1ConvertPanel.tsx");
const panelCall = panel.match(/createCheckoutSession\(\{([\s\S]*?)\}\);/)?.[1] ?? "";
eq([...panelCall.matchAll(/^\s*(\w+)[:,]/gm)].map((m) => m[1]), ["accessToken", "officeCount", "successUrl", "cancelUrl"],
  "the Beta 1.0 panel sends no price or interval - the server decides");
ok(/!hasLiveSubscription && tier === 'beta_1' && \(\s*<Beta1ConvertPanel/.test(src("components/SettingsTab.tsx")) && /cohortTier === "beta_1"/.test(src("components/dashboard/BetaCompleteModal.tsx")),
  "Settings -> Billing and the beta-complete screen show the $50 panel only for cohort_tier beta_1");

const webhook = src("app/api/stripe/webhook/route.ts");
eq(["checkout.session.completed", "checkout.session.expired", "customer.subscription.updated", "customer.subscription.deleted", "customer.subscription.trial_will_end"].filter((e) => !webhook.includes(`"${e}"`)), [],
  "webhook handles completed, expired, subscription updated / deleted / trial_will_end");
ok(/syncSubscriptionToAgency\(await retrieveSubscription\(subscription\.id\)\)/.test(webhook), "subscription events re-read the live subscription (idempotent under retries / reordering)");
const repo = ["app/actions/billing.ts", "app/actions/stripeAdmin.ts", "app/api/stripe/checkout/route.ts", "app/api/stripe/create-checkout/route.ts", "app/actions/onboarding.ts", "components/SettingsTab.tsx", "components/dashboard/BetaCompleteModal.tsx", "components/billing/Beta1ConvertPanel.tsx"];
eq(repo.filter((f) => /getPriceIdForAgency|getDefaultPriceId|NEXT_PUBLIC_STRIPE_BETA_PRICE_ID|is_beta_user/.test(src(f))), [], "no checkout path picks the $50 price from the legacy env var or is_beta_user (only cohort_tier = beta_1)");
ok(["app/actions/billing.ts", "app/api/stripe/checkout/route.ts", "app/api/stripe/create-checkout/route.ts"].every((f) => /handleCheckoutRequest\(/.test(src(f))), "Server Action and both HTTP routes share handleCheckoutRequest");

// ===================================================================================================
console.log("\nGET /api/cohort-status");
(globalThis as any).__admin.rpc = async () => ({ data: { ...(await avail()), agencies: [{ name: "Leak" }], owner_email: "leak@x.invalid" }, error: null });
const route = await import(`${APP}/app/api/cohort-status/route.ts`);
const { NextRequest } = await import("next/server.js");
const res = await route.GET(new NextRequest("http://localhost/api/cohort-status", { headers: { origin: "https://www.centravityhq.com" } }));
const body = await res.json();
eq(Object.keys(body).sort(), [...plans.AVAILABILITY_KEYS, "prices"].sort(), "response: the seven availability keys + display prices only");
ok(!/leak|@|agency_id|"id"/i.test(JSON.stringify(body)), "no names, emails or ids in the body", JSON.stringify(body));
eq([res.headers.get("access-control-allow-origin"), res.headers.get("vary"), /s-maxage=30/.test(res.headers.get("cache-control") || "")], ["https://www.centravityhq.com", "Origin", true], "CORS for centravityhq.com, Vary: Origin, CDN-cacheable");
const res2 = await route.GET(new NextRequest("http://localhost/api/cohort-status", { headers: { origin: "https://centravityhq.com" } }));
const res3 = await route.GET(new NextRequest("http://localhost/api/cohort-status", { headers: { origin: "https://evil.example" } }));
eq([res2.headers.get("access-control-allow-origin"), res3.headers.get("access-control-allow-origin")], ["https://centravityhq.com", null], "apex allowed; any other origin gets no CORS grant");
let rpcHits = 0;
(globalThis as any).__admin.rpc = async () => { rpcHits++; return { data: await avail(), error: null }; };
for (let i = 0; i < 25; i++) await route.GET(new NextRequest("http://localhost/api/cohort-status"));
eq(rpcHits, 0, "25 requests inside the cache window: 0 database reads (rate-safe)");
const pre = await route.OPTIONS(new NextRequest("http://localhost/api/cohort-status", { method: "OPTIONS", headers: { origin: "https://centravityhq.com" } }));
eq([pre.status, pre.headers.get("access-control-allow-methods")], [204, "GET, OPTIONS"], "preflight: 204");

// ===================================================================================================
console.log("\nArchived-user sign-in gate");
let signedOut = 0;
const ssrProfile = { role: "producer", onboarding_completed: true, onboarding_step: null, agency_id: NEW[1], office_id: null, is_archived: true };
(globalThis as any).__ssr = () => ({
  auth: { getUser: async () => ({ data: { user: { id: ARCHIVED } }, error: null }), signOut: async () => { signedOut++; return { error: null }; } },
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: ssrProfile, error: null }) }) }) }),
});
const proxy = (await import(`${APP}/proxy.ts`)).default;
const archivedRes = await proxy(new NextRequest("http://localhost/dashboard"));
eq([archivedRes.status, new URL(archivedRes.headers.get("location")!).pathname + new URL(archivedRes.headers.get("location")!).search, signedOut], [307, "/?deactivated=1", 1],
  "proxy: an archived user's /dashboard request is signed out server-side and redirected to the notice");
for (const p of ["/logger", "/onboarding", "/dashboard/cockpit"]) {
  const r = await proxy(new NextRequest(`http://localhost${p}`));
  ok(r.status === 307 && r.headers.get("location")!.endsWith("/?deactivated=1"), `proxy: ${p} blocked too`);
}
ssrProfile.is_archived = false;
const activeRes = await proxy(new NextRequest("http://localhost/dashboard"));
ok(activeRes.status === 200 && !activeRes.headers.get("location"), "proxy: an active member passes through");
const layout = src("app/dashboard/layout.tsx");
ok(/\.select\("role, agency_id, is_archived"\)/.test(layout) && /profileRow\?\.is_archived === true/.test(layout) && /signOut\(\{ scope: "local" \}\)/.test(layout)
  && layout.indexOf("if (betaLock.archived)") < layout.indexOf(">{children}</div>"), "dashboard layout: archived profile -> sign out, render the notice instead of the app");
const MSG = "Your agency account access has been deactivated. Contact your agency administrator.";
ok(layout.includes(MSG) && src("app/page.tsx").includes(MSG) && /get\("deactivated"\) === "1"/.test(src("app/page.tsx")), "exact deactivation message on the dashboard and the sign-in page");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
