// Public funnel + read-only live demo (verify:phase13): migration 20261217010000 replayed twice in PGlite on a
// production-shaped tenant schema (waitlist RPC, demo viewer registry, restrictive write policies, statement guards,
// hidden viewer profile), the /signup eligibility gate, GET /demo with stubbed Supabase admin / SSR clients, the
// client-side write interception, and the DEMO_READ_ONLY guards on every AI / email / Stripe / admin entry point.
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

const M = src("supabase/migrations/20261217010000_public_signup_waitlist_and_demo.sql");
const DEMO = "a523642c-4a0a-479a-b2eb-e37864b9626f", STOOPS = "50000000-0000-0000-0000-000000000002", BETA1 = "51000000-0000-0000-0000-000000000001";
const JORDAN = "30148508-8582-4a15-bb37-ebe7ebe33eff", MORGAN = "a1730000-0000-0000-0000-000000000001", VIEWER = "d0000000-0000-0000-0000-00000000d3e0";
const STOOPS_OWNER = "5a000000-0000-0000-0000-000000000001", BETA1_OWNER = "5b000000-0000-0000-0000-000000000001";
const DEMO_OFFICE = "c210c846-075c-46eb-8560-c16726bd6804";

// ===================================================================================================
console.log("\nMigration 20261217010000 (PGlite, production-shaped tenant schema)");
const db = new PGlite();
const TENANT = ["policies", "activities", "offices", "comp_plans", "ips_accounts", "ips_deposits", "coaching_sessions", "manual_bonuses", "agency_custom_targets", "annual_business_plans"];
await db.exec(`
  create role anon; create role authenticated; create role service_role bypassrls;
  create schema auth;
  -- Same definition as Supabase: claim.sub first, then the claims JSON.
  create function auth.uid() returns uuid language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid
  $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;
  create table auth.users(id uuid primary key, email text);

  create table public.agencies(id uuid primary key, name text, cohort_tier text default 'beta_2');
  create table public.profiles(
    id uuid primary key, agency_id uuid not null references public.agencies(id), first_name text not null, last_name text not null,
    role text not null, office_id uuid, comp_plan_id uuid, is_archived boolean default false, created_at timestamptz not null default now(),
    onboarding_completed boolean not null default false, hide_setup_widget boolean not null default false, is_manual_goals boolean not null default false,
    is_registered_rep boolean not null default false, is_iar_authorized boolean not null default false,
    daily_target_touchpoints integer default 50, daily_target_quotes integer default 10, daily_target_bound integer default 0,
    weekly_target_touchpoints integer default 200, weekly_target_quotes integer default 50, weekly_target_bound integer default 5,
    monthly_target_bound integer default 20, monthly_target_premium numeric default 25000, monthly_target_complex_res integer default 0,
    monthly_target_cross_sell integer default 0, annual_target_life_apps integer default 12, annual_target_life_premium numeric default 15000);
  ${TENANT.map((t) => `create table public.${t}(id uuid primary key default gen_random_uuid(), agency_id uuid not null references public.agencies(id), user_id uuid, amount numeric default 0);`).join("\n")}
  create table public.agency_encryption_keys(agency_id uuid primary key references public.agencies(id), key text);
  create table public.feedback(id uuid primary key default gen_random_uuid(), user_id uuid, title text);
  create table public.platform_settings(id uuid primary key default gen_random_uuid(), beta_capacity integer);
  create table public.demo_agency_registry(agency_id uuid primary key, last_refreshed_at timestamptz);
  create type public.waitlist_status as enum ('pending', 'approved', 'rejected');
  create table public.waitlist(
    id uuid primary key default gen_random_uuid(), email text not null, first_name text not null default '', last_name text not null default '',
    agency_name text not null default '', status public.waitlist_status default 'pending', created_at timestamptz default now(), invite_token uuid unique);
  create unique index waitlist_email_unique on public.waitlist(email);

  create function public.current_profile_agency_id() returns uuid language sql stable security definer set search_path = public as $$
    select agency_id from public.profiles where id = auth.uid() and not coalesce(is_archived, false)
  $$;
  grant execute on function public.current_profile_agency_id() to authenticated;

  alter table public.agencies enable row level security;
  create policy agencies_member on public.agencies for all to authenticated using (id = public.current_profile_agency_id()) with check (id = public.current_profile_agency_id());
  alter table public.profiles enable row level security;
  create policy profiles_read on public.profiles for select to authenticated using (agency_id = public.current_profile_agency_id());
  create policy profiles_write on public.profiles for update to authenticated using (agency_id = public.current_profile_agency_id()) with check (agency_id = public.current_profile_agency_id());
  ${[...TENANT, "agency_encryption_keys"].map((t) => `alter table public.${t} enable row level security;
  create policy ${t}_member on public.${t} for all to authenticated using (agency_id = public.current_profile_agency_id()) with check (agency_id = public.current_profile_agency_id());`).join("\n")}
  alter table public.feedback enable row level security;
  create policy feedback_own on public.feedback for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
  alter table public.platform_settings enable row level security;
  alter table public.demo_agency_registry enable row level security;
  alter table public.waitlist enable row level security;
  create policy "Anonymous users can submit waitlist signups" on public.waitlist for insert to anon, authenticated with check (status = 'pending' and invite_token is null);

  -- Production's broad table grants (RLS is the boundary).
  grant usage on schema public to anon, authenticated, service_role;
  grant all on all tables in schema public to anon, authenticated, service_role;
  revoke all on public.demo_agency_registry from anon, authenticated;

  -- Stand-ins for the live SECURITY DEFINER RPCs the viewer could reach.
  create function public.deploy_annual_business_plan() returns integer language plpgsql security definer set search_path = public as $$
  declare n integer; begin
    update public.profiles set monthly_target_premium = monthly_target_premium + 1 where agency_id = public.current_profile_agency_id();
    get diagnostics n = row_count; return n;
  end $$;
  create function public.ensure_my_agency_encryption_key() returns void language plpgsql security definer set search_path = public as $$
  begin insert into public.agency_encryption_keys(agency_id, key) values (public.current_profile_agency_id(), 'k') on conflict do nothing; end $$;
  -- demo_refresh_run(): clears the JWT claims, writes, restores them (20261208010000).
  create function public.refresh_demo_agency() returns integer language plpgsql security definer set search_path = public as $$
  declare v_claims text := current_setting('request.jwt.claims', true); v_sub text := current_setting('request.jwt.claim.sub', true); n integer;
  begin
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
    insert into public.policies(agency_id, amount) values ('${DEMO}', 1);
    insert into public.demo_agency_registry(agency_id, last_refreshed_at) values ('${DEMO}', now()) on conflict (agency_id) do update set last_refreshed_at = now();
    get diagnostics n = row_count;
    perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
    perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
    return n;
  end $$;
  grant execute on all functions in schema public to anon, authenticated, service_role;

  insert into auth.users(id, email) values
    ('${JORDAN}', 'jordan.price@centravitydemo.invalid'), ('${MORGAN}', 'morgan.ellis@centravitydemo.invalid'),
    ('${VIEWER}', 'public.demo@centravitydemo.invalid'), ('${STOOPS_OWNER}', 'owner@stoops.invalid'), ('${BETA1_OWNER}', 'owner@beta1.invalid');
  insert into public.agencies(id, name, cohort_tier) values ('${DEMO}', 'Evergreen Demo Agency', 'internal'), ('${STOOPS}', 'Stoops Insurance', 'internal'), ('${BETA1}', 'Wagner Gals', 'beta_1');
  insert into public.offices(id, agency_id) values ('${DEMO_OFFICE}', '${DEMO}');
  insert into public.profiles(id, agency_id, first_name, last_name, role, office_id, is_registered_rep, is_iar_authorized) values
    ('${MORGAN}', '${DEMO}', 'Morgan', 'Ellis', 'owner', '${DEMO_OFFICE}', true, true),
    ('${JORDAN}', '${DEMO}', 'Jordan', 'Price', 'manager', '${DEMO_OFFICE}', true, true),
    ('${STOOPS_OWNER}', '${STOOPS}', 'Stoops', 'Owner', 'owner', null, false, false),
    ('${BETA1_OWNER}', '${BETA1}', 'Wagner', 'Owner', 'owner', null, false, false);
  ${TENANT.filter((t) => t !== "offices").map((t) => `insert into public.${t}(agency_id, user_id, amount) values ('${DEMO}', '${JORDAN}', 100), ('${DEMO}', '${MORGAN}', 200), ('${STOOPS}', '${STOOPS_OWNER}', 300), ('${BETA1}', '${BETA1_OWNER}', 400);`).join("\n")}
  insert into public.agency_encryption_keys(agency_id, key) values ('${DEMO}', 'demo-key'), ('${STOOPS}', 'stoops-key');
  insert into public.waitlist(email, first_name) values ('existing@agency.invalid', 'Existing');
`);

let applied = true;
try {
  await db.exec("begin;\n" + M + "\ncommit;");
  await db.exec("begin;\n" + M + "\ncommit;");
} catch (e: any) {
  applied = false;
  console.log("    migration error:", e.message);
  await db.exec("rollback");
}
ok(applied, "migration applies cleanly and replays (idempotent), with no storage schema present");

async function as(role: "anon" | "authenticated" | "service_role", uid: string | null, sql: string, params: unknown[] = []): Promise<any> {
  await db.exec("begin");
  try {
    await db.exec(`set local role ${role}; select set_config('request.jwt.claim.sub', '${uid ?? ""}', true); select set_config('request.jwt.claims', '${uid ? JSON.stringify({ sub: uid, role }) : ""}', true);`);
    const r = await db.query<any>(sql, params);
    await db.exec("commit");
    return r.rows[0] ? Object.values(r.rows[0])[0] : r.affectedRows;
  } catch (e: any) {
    await db.exec("rollback");
    return `E:${e.code}${/DEMO_READ_ONLY/.test(e.message) ? ":DEMO_READ_ONLY" : ""}`;
  }
}
const count = async (sql: string) => (await db.query<any>(sql)).rows[0].n as number;

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 1: public waitlist");
eq(await as("anon", null, `select public.submit_waitlist_signup('  New.Lead@Agency.Invalid ', 'Pat', 'Lee', 'Lee Agency')`), { ok: true }, "anon submit_waitlist_signup -> {ok:true}");
eq((await db.query<any>(`select email, first_name, last_name, agency_name, status::text from public.waitlist where email = 'new.lead@agency.invalid'`)).rows,
  [{ email: "new.lead@agency.invalid", first_name: "Pat", last_name: "Lee", agency_name: "Lee Agency", status: "pending" }], "row saved: email trimmed + lowercased, status pending");
eq(await as("anon", null, `select public.submit_waitlist_signup('NEW.LEAD@agency.invalid', null, null, null)`), { ok: true }, "same email, different case: same uniform {ok:true}");
eq(await count(`select count(*)::int n from public.waitlist where lower(email) = 'new.lead@agency.invalid'`), 1, "...and no duplicate row");
eq(await as("anon", null, `select public.submit_waitlist_signup('waitlist.only@agency.invalid')`), { ok: true }, "email-only (overflow waitlist form): nulls become '' on NOT NULL columns");
eq([await as("anon", null, `select public.submit_waitlist_signup('not-an-email')`), await as("anon", null, `select public.submit_waitlist_signup('')`), await as("anon", null, `select public.submit_waitlist_signup($1)`, [`${"a".repeat(250)}@x.io`])],
  ["E:22023", "E:22023", "E:22023"], "invalid / empty / over-long email -> 22023");
eq(Object.keys(await as("anon", null, `select public.submit_waitlist_signup('existing@agency.invalid')`)), ["ok"], "an already-listed email gets the same {ok} (no enumeration)");
eq([await as("anon", null, `select count(*) from public.waitlist`), await as("anon", null, `update public.waitlist set status = 'approved'`), await as("anon", null, `delete from public.waitlist`)],
  ["E:42501", "E:42501", "E:42501"], "anon: no SELECT / UPDATE / DELETE on waitlist (zero row exposure)");
eq(await as("anon", null, `insert into public.waitlist(email, first_name, last_name, agency_name) values ('legacy.client@agency.invalid', '', '', '')`), 1,
  "the deployed marketing build's direct anon insert ('' not null) still works until it ships the RPC");
eq(await as("anon", null, `insert into public.waitlist(email, first_name, last_name, agency_name) values ('null.name@agency.invalid', null, '', null)`), "E:23502",
  "root cause of the lost overflow leads: first_name null on a NOT NULL column -> 23502 (not 42501)");
eq(await as("anon", null, `insert into public.waitlist(email, status) values ('sneaky@agency.invalid', 'approved')`), "E:42501", "anon still can't self-approve");
await db.exec(`insert into public.waitlist(email) select 'flood' || g || '@x.invalid' from generate_series(1, 60) g`);
eq([await as("anon", null, `select public.submit_waitlist_signup('after.flood@agency.invalid')`), await as("anon", null, `select public.submit_waitlist_signup('existing@agency.invalid')`)],
  ["E:54000", { ok: true }], "flood guard: >= 60 new rows in 10 minutes -> 54000 for new emails (existing ones still {ok})");
await db.exec(`update public.waitlist set created_at = now() - interval '1 hour' where email like 'flood%'`);
eq(await as("anon", null, `select public.submit_waitlist_signup('after.flood@agency.invalid')`), { ok: true }, "...and opens again once the window passes");
eq((await db.query<any>(`select prosecdef from pg_proc where proname = 'submit_waitlist_signup'`)).rows[0].prosecdef, true, "submit_waitlist_signup is SECURITY DEFINER");

const mkt = fs.existsSync("/Users/layne/centravity-marketing/app/page.tsx") ? fs.readFileSync("/Users/layne/centravity-marketing/app/page.tsx", "utf8") : null;
if (mkt) {
  ok(/rpc\("submit_waitlist_signup"/.test(mkt) && /PGRST202/.test(mkt) && !/first_name: [^,\n]*\? null/.test(mkt) && !/agency_name: [^,\n]*\? null/.test(mkt),
    "marketing: calls submit_waitlist_signup, falls back to the direct insert only on PGRST202, never sends null names");
  ok(/const waitlistMode = betaFull \|\| overflowsToWaitlist/.test(mkt) && /\{!waitlistMode \? \(/.test(mkt), "marketing: the waitlist form follows the live Beta 2.0 overflow, not only the legacy get_beta_count");
}

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 2: /signup eligibility (get_beta2_availability)");
const plans = await import(`${APP}/utils/billingPlans.ts`);
const A = (o: object) => ({ active_cohort: "beta_2", cap: 20, claimed: 3, remaining: 17, is_full: false, trial_days: 60, overflow_behavior: "waitlist", ...o });
eq([plans.signupGate(A({}), false), plans.signupGate(A({ active_cohort: "retail" }), false), plans.signupGate(A({ is_full: true, remaining: 0, overflow_behavior: "retail" }), false),
  plans.signupGate(A({ is_full: true, remaining: 0 }), false), plans.signupGate(A({ is_full: true, remaining: 0 }), true), plans.signupGate(null, false)],
  [{ mode: "self_serve", offer: "beta_2" }, { mode: "self_serve", offer: "retail" }, { mode: "self_serve", offer: "retail" }, { mode: "cohort_full" }, { mode: "invite" }, { mode: "self_serve", offer: "beta_2" }],
  "seats open -> beta_2; retail active -> retail; full + overflow retail -> retail; full + waitlist -> cohort full; a valid invite always wins");

let availabilityRow: unknown = A({});
let availabilityError: unknown = null;
const chain = (result: () => unknown) => {
  const c: any = new Proxy({}, { get: (_t, k) => (k === "maybeSingle" || k === "then" ? (k === "then" ? undefined : async () => result()) : () => c) });
  return c;
};
let registryRows: string[] = [VIEWER];
const adminCalls: Record<string, any[]> = { update: [], deleteFactor: [], generateLink: [] };
let adminUser: any = { id: VIEWER, email: "public.demo@centravitydemo.invalid", email_confirmed_at: "2026-12-01", app_metadata: { public_demo_viewer: true }, factors: [] };
(globalThis as any).__admin = {
  rpc: async (fn: string) => (fn === "get_beta2_availability" ? { data: availabilityRow, error: availabilityError } : { data: null, error: { message: "unexpected rpc " + fn } }),
  from: (table: string) => {
    let filterId: string | null = null;
    const c: any = {
      select: () => c, order: () => c, limit: () => c,
      eq: (_col: string, v: string) => { filterId = v; return c; },
      maybeSingle: async () => {
        if (table !== "public_demo_viewers") return { data: null, error: { message: "unexpected table " + table } };
        const id = filterId ? registryRows.find((r) => r === filterId) : registryRows[0];
        return { data: id ? { user_id: id } : null, error: null };
      },
    };
    return c;
  },
  auth: {
    admin: {
      getUserById: async (id: string) => (id === adminUser.id ? { data: { user: adminUser }, error: null } : { data: { user: null }, error: { message: "not found" } }),
      updateUserById: async (id: string, attrs: any) => { adminCalls.update.push({ id, ...attrs }); return { data: { user: adminUser }, error: null }; },
      generateLink: async (args: any) => { adminCalls.generateLink.push(args); return { data: { properties: { hashed_token: "hash_" + adminCalls.generateLink.length } }, error: null }; },
      mfa: { deleteFactor: async (args: any) => { adminCalls.deleteFactor.push(args); return { data: null, error: null }; } },
    },
  },
};
void chain;
const signupAction = await import(`${APP}/app/actions/signup.ts`);
const gateFor = async (row: unknown, error: unknown = null) => { availabilityRow = row; availabilityError = error; return (await signupAction.getSelfServeSignupGate()).gate; };
eq([await gateFor(A({})), await gateFor(A({ is_full: true, remaining: 0 })), await gateFor(A({ is_full: true, remaining: 0, overflow_behavior: "retail" })), await gateFor(A({ active_cohort: "retail" })), await gateFor(null, { message: "down" })],
  [{ mode: "self_serve", offer: "beta_2" }, { mode: "cohort_full" }, { mode: "self_serve", offer: "retail" }, { mode: "self_serve", offer: "retail" }, { mode: "self_serve", offer: "beta_2" }],
  "server action reads get_beta2_availability: open / full->waitlist / full->retail / retail / unreadable (checkout's seat hold stays the hard cap)");
availabilityRow = A({});

const flow = src("app/signup/SignupFlow.tsx"), signupPage = src("app/signup/page.tsx"), home = src("app/page.tsx");
ok(/verifyWaitlistInvite\(token\)/.test(flow) && /\/onboarding\?token=\$\{encodeURIComponent\(token\)\}/.test(flow) && /if \(token\) return <InviteSignup/.test(flow),
  "?token= keeps the invite flow: verified server-side, then /onboarding?token=...");
const selfServe = flow.slice(flow.indexOf("function SelfServeSignup"), flow.indexOf("function InviteSignup"));
ok(selfServe.indexOf("await getSelfServeSignupGate()") > 0 && selfServe.indexOf("await getSelfServeSignupGate()") < selfServe.indexOf("supabase.auth.signUp("),
  "self-serve re-checks eligibility on the server before creating the auth user");
ok(/Beta 2\.0 Cohort Full — Join the Next Cohort Waitlist/.test(flow) && /joinWaitlist\(email\)/.test(flow), "cohort full + no valid token: 'Beta 2.0 Cohort Full — Join the Next Cohort Waitlist' submits to the waitlist");
ok(/await getSelfServeSignupGate\(\)/.test(signupPage) && /searchParams/.test(signupPage) && !/^"use client"/.test(signupPage), "/signup decides the gate on the server");
ok(/href="\/signup"/.test(home) && /signupOffer !== "waitlist"/.test(home) && /href="\/demo"/.test(home), "sign-in page links to /signup while seats are open, and to the live demo");

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 3: public demo viewer (Postgres)");
eq([await as("anon", null, `select public.link_public_demo_viewer('${VIEWER}')`), await as("authenticated", JORDAN, `select public.link_public_demo_viewer('${VIEWER}')`)],
  ["E:42501", "E:42501"], "link_public_demo_viewer: not callable by anon / authenticated");
const linked = await as("service_role", null, `select public.link_public_demo_viewer('${VIEWER}')`);
eq([linked?.ok, linked?.office_id], [true, DEMO_OFFICE], "service_role links the viewer (office from the demo manager)");
eq(await as("service_role", null, `select (public.link_public_demo_viewer('${VIEWER}'))->>'ok'`), "true", "...idempotently");
eq((await db.query<any>(`select agency_id, role, comp_plan_id, onboarding_completed, is_registered_rep, monthly_target_premium::int, daily_target_touchpoints from public.profiles where id = '${VIEWER}'`)).rows[0],
  { agency_id: DEMO, role: "manager", comp_plan_id: null, onboarding_completed: true, is_registered_rep: true, monthly_target_premium: 0, daily_target_touchpoints: 0 },
  "viewer profile: Evergreen manager, IPS-visible, zero targets, no comp plan");
eq(await as("service_role", null, `select public.link_public_demo_viewer('${STOOPS_OWNER}')`), "E:42501", "refuses to convert a user from another agency");
eq(await count(`select count(*)::int n from public.public_demo_viewers`), 1, "registry holds exactly the viewer");
eq(await as("authenticated", VIEWER, `select count(*) from public.public_demo_viewers`), "E:42501", "registry has no grants for authenticated");
eq([await as("authenticated", VIEWER, `select public.is_public_demo_viewer()`), await as("authenticated", JORDAN, `select public.is_public_demo_viewer()`), await as("anon", null, `select public.is_public_demo_viewer()`)],
  [true, false, false], "is_public_demo_viewer(): viewer only");

const reads = async (uid: string) => Promise.all([
  as("authenticated", uid, `select count(*)::int from public.policies where agency_id = '${DEMO}'`),
  as("authenticated", uid, `select count(*)::int from public.ips_accounts`),
  as("authenticated", uid, `select count(*)::int from public.comp_plans`),
  as("authenticated", uid, `select count(*)::int from public.profiles`),
]);
eq(await reads(VIEWER), [2, 2, 2, 3], "viewer reads Evergreen policies / IPS / comp plans and the real team (Morgan, Jordan + itself)");
eq([await as("authenticated", VIEWER, `select count(*)::int from public.policies where agency_id in ('${STOOPS}', '${BETA1}')`), await as("authenticated", VIEWER, `select count(*)::int from public.agencies where id <> '${DEMO}'`),
  await as("authenticated", VIEWER, `select count(*)::int from public.profiles where agency_id <> '${DEMO}'`)], [0, 0, 0], "viewer can't read Stoops or beta_1 agencies, their rows or people");
eq([await as("authenticated", JORDAN, `select count(*)::int from public.profiles where id = '${VIEWER}'`), await as("authenticated", MORGAN, `select count(*)::int from public.profiles`), await as("authenticated", VIEWER, `select count(*)::int from public.profiles where id = '${VIEWER}'`)],
  [0, 2, 1], "the viewer's profile is invisible to the real team (rosters / leaderboards) but visible to itself");

const snapshot = async () => (await db.query<any>(`select (select count(*) from public.policies) + (select count(*) from public.profiles) + (select count(*) from public.agencies) + (select count(*) from public.ips_accounts) + (select count(*) from public.offices) n,
  (select sum(amount) from public.policies) + (select sum(monthly_target_premium) from public.profiles) s`)).rows[0];
const before = await snapshot();
const denied: string[] = [];
const writes: [string, string][] = [];
for (const t of TENANT) {
  writes.push([`${t} insert`, `insert into public.${t}(agency_id, user_id, amount) values ('${DEMO}', '${VIEWER}', 1)`]);
  writes.push([`${t} update`, `update public.${t} set amount = amount + 1 where agency_id = '${DEMO}'`]);
  writes.push([`${t} delete`, `delete from public.${t} where agency_id = '${DEMO}'`]);
}
writes.push(["profiles self update", `update public.profiles set first_name = 'Hacked' where id = '${VIEWER}'`]);
writes.push(["profiles team update", `update public.profiles set monthly_target_premium = 1 where agency_id = '${DEMO}'`]);
writes.push(["profiles delete", `delete from public.profiles where id = '${VIEWER}'`]);
writes.push(["agencies update", `update public.agencies set name = 'Hacked' where id = '${DEMO}'`]);
writes.push(["agencies insert", `insert into public.agencies(id, name) values (gen_random_uuid(), 'Viewer Agency')`]);
writes.push(["feedback insert", `insert into public.feedback(user_id, title) values ('${VIEWER}', 'spam')`]);
writes.push(["waitlist insert", `insert into public.waitlist(email) values ('viewer@x.invalid')`]);
writes.push(["SECURITY DEFINER deploy_annual_business_plan()", `select public.deploy_annual_business_plan()`]);
writes.push(["SECURITY DEFINER submit_waitlist_signup()", `select public.submit_waitlist_signup('viewer2@x.invalid')`]);
for (const [label, sql] of writes) {
  const r = await as("authenticated", VIEWER, sql);
  if (!(typeof r === "string" && r.startsWith("E:42501"))) denied.push(`${label} -> ${JSON.stringify(r)}`);
}
eq(denied, [], `viewer: all ${writes.length} INSERT / UPDATE / DELETE attempts (direct REST and via SECURITY DEFINER RPCs) fail with 42501`);
eq(await as("authenticated", VIEWER, `select public.deploy_annual_business_plan()`), "E:42501:DEMO_READ_ONLY", "...and RPC writes carry the DEMO_READ_ONLY message");
eq(await as("authenticated", VIEWER, `insert into public.agency_encryption_keys(agency_id, key) values ('${DEMO}', 'x')`), "E:42501", "agency_encryption_keys: direct insert denied by the restrictive policy");
eq([await as("authenticated", VIEWER, `delete from public.agency_encryption_keys`), await count(`select count(*)::int n from public.agency_encryption_keys where agency_id = '${DEMO}'`)], [0, 1], "...a delete touches 0 rows");
eq(await as("authenticated", VIEWER, `select public.ensure_my_agency_encryption_key()`), "", "boot-time ensure_my_agency_encryption_key() keeps working for the viewer (ON CONFLICT DO NOTHING)");
eq(await snapshot(), before, "no tenant data changed");
eq(await as("authenticated", VIEWER, `select public.refresh_demo_agency()`), 1, "refresh_demo_agency() still works for the viewer (demo_refresh_run clears the JWT claims before writing)");

const jordanW = [
  await as("authenticated", JORDAN, `insert into public.policies(agency_id, user_id, amount) values ('${DEMO}', '${JORDAN}', 5)`),
  await as("authenticated", JORDAN, `update public.policies set amount = amount + 1 where user_id = '${JORDAN}' and amount = 5`),
  await as("authenticated", JORDAN, `delete from public.policies where user_id = '${JORDAN}' and amount = 6`),
  await as("authenticated", JORDAN, `update public.profiles set first_name = 'Jordan' where id = '${JORDAN}'`),
  await as("authenticated", JORDAN, `select public.deploy_annual_business_plan()`),
];
eq(jordanW, [1, 1, 1, 1, 3], "Demo Manager (Jordan Price) stays fully writable, including SECURITY DEFINER RPCs");
eq(await as("authenticated", STOOPS_OWNER, `insert into public.policies(agency_id, user_id, amount) values ('${STOOPS}', '${STOOPS_OWNER}', 1)`), 1, "other tenants unaffected");

const rlsTables = (await db.query<any>(`select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relrowsecurity and c.relname <> 'public_demo_viewers' order by 1`)).rows.map((r) => r.relname);
const missingPolicies = (await db.query<any>(`select t from unnest($1::text[]) t where (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = t and p.permissive = 'RESTRICTIVE' and p.policyname like 'public_demo_viewer_no_%') <> 3`, [rlsTables])).rows.map((r) => r.t);
const missingTriggers = (await db.query<any>(`select t from unnest($1::text[]) t where t not in ('agency_encryption_keys', 'demo_agency_registry', 'demo_generated_policies') and not exists (select 1 from pg_trigger g where g.tgrelid = ('public.' || t)::regclass and g.tgname = 'zz_public_demo_viewer_guard')`, [rlsTables])).rows.map((r) => r.t);
eq([rlsTables.length > 15, missingPolicies, missingTriggers], [true, [], []], "every RLS table in public has the 3 restrictive viewer policies and (except encryption keys / demo internals) the statement guard");
ok(/storage\.objects/.test(M) && /when insufficient_privilege/.test(M), "avatars: storage.objects gets the same restrictive policies when the migration role may add them");

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 3: GET /demo (stubbed Supabase)");
const { NextRequest } = await import("next/server.js");
let ssrUser: any = null;
let verifyCalls: any[] = [];
(globalThis as any).__ssr = (_url: string, _key: string, opts: any) => ({
  auth: {
    getUser: async () => ({ data: { user: ssrUser }, error: null }),
    verifyOtp: async (args: any) => { verifyCalls.push(args); opts.cookies.setAll([{ name: "sb-test-auth-token", value: "viewer-session", options: { path: "/" } }]); return { data: {}, error: null }; },
  },
});
const demoRoute = await import(`${APP}/app/demo/route.ts`);
const hit = async (url: string, ip = "203.0.113.7") => {
  const res = await demoRoute.GET(new NextRequest(url, { headers: { "x-forwarded-for": `${ip}, 10.0.0.1` } }));
  const loc = res.headers.get("location") ? new URL(res.headers.get("location")!) : null;
  return { status: res.status, to: loc ? loc.pathname + loc.search : null, cookie: res.headers.get("set-cookie") || "" };
};
const r1 = await hit("http://localhost/demo");
eq([r1.status, r1.to, /sb-test-auth-token=viewer-session/.test(r1.cookie), verifyCalls.at(-1), adminCalls.generateLink.at(-1)],
  [303, "/dashboard", true, { type: "magiclink", token_hash: "hash_1" }, { type: "magiclink", email: "public.demo@centravitydemo.invalid" }],
  "no session: server-side magic-link sign-in as the viewer, cookies on the redirect to /dashboard");
ssrUser = { id: JORDAN, email: "jordan.price@centravitydemo.invalid" };
const linksBefore = adminCalls.generateLink.length;
eq([(await hit("http://localhost/demo")).to, adminCalls.generateLink.length - linksBefore], ["/demo/switch", 0], "real session (even the Demo Manager): interstitial, nothing minted");
eq([(await hit("http://localhost/demo?force=1")).to, adminCalls.generateLink.length - linksBefore], ["/dashboard", 1], "?force=1: switches this browser to the viewer");
ssrUser = { id: VIEWER };
const linksViewer = adminCalls.generateLink.length;
eq([(await hit("http://localhost/demo")).to, adminCalls.generateLink.length - linksViewer], ["/dashboard", 0], "already the viewer: straight to /dashboard");
ssrUser = null;
adminUser = { ...adminUser, email: "attacker@evil.invalid", app_metadata: {}, factors: [{ id: "f1" }, { id: "f2" }] };
const updBefore = adminCalls.update.length;
await hit("http://localhost/demo", "198.51.100.1");
eq([adminCalls.update.slice(updBefore).map((u) => [u.email, u.email_confirm, u.app_metadata.public_demo_viewer]), adminCalls.deleteFactor.map((f) => f.id)],
  [[["public.demo@centravitydemo.invalid", true, true]], ["f1", "f2"]], "self-heal before every sign-in: email reset, flag re-set, MFA factors removed");
adminUser = { ...adminUser, email: "public.demo@centravitydemo.invalid", app_metadata: { public_demo_viewer: true }, factors: [] };
const limited: (string | null)[] = [];
for (let i = 0; i < 11; i++) limited.push((await hit("http://localhost/demo", "192.0.2.50")).to);
ok(limited.slice(0, 10).every((t) => t === "/dashboard") && /^\/demo\/switch\?limited=\d+$/.test(limited[10] || ""), "per-IP rate limit: 10 sign-ins per 10 minutes, the 11th is turned away", String(limited[10]));
eq((await hit("http://localhost/demo", "192.0.2.51")).to, "/dashboard", "...other IPs unaffected");
registryRows = [];
eq((await hit("http://localhost/demo", "192.0.2.52")).to, "/?demo=unavailable", "no registered viewer: back to sign-in, nothing minted");
registryRows = [VIEWER];
const rl = (await import(`${APP}/utils/demoRateLimit.ts`));
const lim = rl.createRateLimiter({ max: 2, windowMs: 1000 });
eq([lim.take("a", 0).ok, lim.take("a", 10).ok, lim.take("a", 20), lim.take("a", 1001).ok], [true, true, { ok: false, retryAfterSeconds: 1 }, true], "sliding window frees slots as hits age out");
eq([rl.clientIp(new Headers({ "x-forwarded-for": "1.2.3.4, 5.6.7.8" })), rl.clientIp(new Headers({ "x-real-ip": "9.9.9.9" })), rl.clientIp(new Headers())], ["1.2.3.4", "9.9.9.9", "unknown"], "client IP from x-forwarded-for / x-real-ip");
ok(!/password/i.test(src("app/demo/route.ts").replace(/no password/gi, "")) && !/NEXT_PUBLIC_[A-Z_]*DEMO/.test(src("app/demo/route.ts") + src("app/actions/publicDemo.ts")),
  "viewer credentials stay server-only (no password at all, nothing NEXT_PUBLIC_)");

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 3: server guards (AI / email / Stripe / admin)");
const pd = await import(`${APP}/app/actions/publicDemo.ts`);
eq([await pd.isPublicDemoViewer({ id: VIEWER }), await pd.isPublicDemoViewer({ id: "x", email: "Public.Demo@centravitydemo.invalid" }), await pd.isPublicDemoViewer({ id: JORDAN, email: "jordan.price@centravitydemo.invalid" }), await pd.isPublicDemoViewer(null)],
  [true, true, false, false], "isPublicDemoViewer: registry or canonical email; Jordan is not the viewer");
const guarded = ["app/actions/coaching.ts", "app/actions/sparring.ts", "app/actions/objectionSandbox.ts", "app/actions/joinAgency.ts", "app/actions/stripeAdmin.ts", "app/actions/adminAuth.ts",
  "app/actions/teamInvites.ts", "app/actions/onboarding.ts", "app/api/chat/route.ts", "app/api/ai/deal-autopsy/route.ts", "app/api/ai/sparring/route.ts", "app/api/ai/sparring/grade/route.ts"];
eq(guarded.filter((f) => { const s = src(f); const g = s.indexOf("await supabaseAdmin.auth.getUser("); const d = s.indexOf("await isPublicDemoViewer("); return !(g > 0 && d > g && d - g < 800); }), [],
  "every AI (OpenAI / Gemini), email / invite (Resend), Stripe Checkout / Portal, onboarding and admin entry point rejects the viewer right after auth");
ok(guarded.filter((f) => f.startsWith("app/api/")).every((f) => /code: DEMO_READ_ONLY \}, \{ status: 403 \}/.test(src(f))), "HTTP routes answer 403 { code: DEMO_READ_ONLY }");
const email = src("app/actions/email.ts");
const emailCallers = fs.readdirSync(`${APP}/app/actions`).filter((f) => f.endsWith(".ts") && f !== "email.ts" && /from "\.\/email"/.test(src(`app/actions/${f}`)));
eq(emailCallers.filter((f) => !guarded.includes(`app/actions/${f}`)), [], `Resend is only reached from guarded actions (${emailCallers.join(", ")})`);
void email;

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 3: client demo mode (write interception, local sign-out, banner)");
(globalThis as any).window = new EventTarget();
const dm = await import(`${APP}/utils/publicDemoMode.ts`);
const S = "https://onnydmmyzreatfyevlrp.supabase.co";
const cases: [string, string, boolean][] = [
  ["GET", `${S}/rest/v1/policies?select=*`, false], ["HEAD", `${S}/rest/v1/policies`, false], ["POST", `${S}/rest/v1/policies`, true], ["PATCH", `${S}/rest/v1/profiles?id=eq.1`, true],
  ["DELETE", `${S}/rest/v1/activities?id=eq.1`, true], ["POST", `${S}/rest/v1/rpc/get_beta2_availability`, false], ["POST", `${S}/rest/v1/rpc/refresh_demo_agency`, false],
  ["POST", `${S}/rest/v1/rpc/hash_client_identifier`, false], ["POST", `${S}/rest/v1/rpc/ensure_my_agency_encryption_key`, false], ["POST", `${S}/rest/v1/rpc/deploy_annual_business_plan`, true],
  ["POST", `${S}/rest/v1/rpc/ips_create_account`, true], ["POST", `${S}/rest/v1/rpc/admin_set_agency_cohort`, true], ["PUT", `${S}/auth/v1/user`, true], ["GET", `${S}/auth/v1/user`, false],
  ["POST", `${S}/auth/v1/factors`, true], ["POST", `${S}/auth/v1/token?grant_type=refresh_token`, false], ["POST", `${S}/storage/v1/object/avatars/x.png`, true], ["GET", `${S}/storage/v1/object/public/avatars/x.png`, false],
];
eq(cases.filter(([m, u, want]) => dm.isBlockedDemoRequest(m, u) !== want).map(([m, u]) => `${m} ${u.replace(S, "")}`), [], "write matrix: table writes, mutating RPCs, password / MFA / avatar changes blocked; reads, refresh, hashing, token refresh allowed");
const sent: string[] = [];
const base = (async (input: any, init?: any) => { sent.push(`${init?.method || "GET"} ${String(input).replace(S, "")}`); return new Response("[]", { status: 200 }); }) as typeof fetch;
const f = dm.demoAwareFetch(base);
let notices = 0;
(globalThis as any).window.addEventListener(dm.PUBLIC_DEMO_BLOCKED_EVENT, () => notices++);
await f(`${S}/rest/v1/policies`, { method: "POST" });
eq(sent, ["POST /rest/v1/policies"], "demo mode off: requests pass through untouched");
dm.setPublicDemoMode(true);
const blocked = await f(`${S}/rest/v1/policies`, { method: "POST", body: "{}" });
const blockedBody = await blocked.json();
const logout = await f(`${S}/auth/v1/logout?scope=global`, { method: "POST" });
await f(`${S}/auth/v1/logout?scope=local`, { method: "POST" });
await f(`${S}/rest/v1/policies?select=*`);
eq([blocked.status, blockedBody.code, logout.status, sent.slice(1), notices], [403, "DEMO_READ_ONLY", 204, ["POST /auth/v1/logout?scope=local", "GET /rest/v1/policies?select=*"], 1],
  "demo mode on: writes answered locally (403 DEMO_READ_ONLY + toast event), global logout never leaves the browser, local logout and reads go out");
eq(dm.signOutOptions(), { scope: "local" }, "signOutOptions(): local in demo mode");
dm.setPublicDemoMode(false);
eq([dm.signOutOptions(), dm.isPublicDemoUser({ app_metadata: { public_demo_viewer: true } }), dm.isPublicDemoUser({ app_metadata: {} }), dm.isPublicDemoUser(null)], [undefined, true, false, false],
  "real users keep the default sign-out; the viewer is recognized from app_metadata");

const sb = src("utils/supabase.ts"), banner = src("components/dashboard/DemoModeBanner.tsx"), layout = src("app/dashboard/layout.tsx");
ok(/global: \{ fetch: demoAwareFetch\(\) \}/.test(sb) && /setPublicDemoMode\(isPublicDemoUser\(session\?\.user\)\)/.test(sb), "browser Supabase client uses the demo-aware fetch; demo mode follows the session");
const globalSignOut = ["components/dashboard/DashboardTopHeader.tsx", "components/dashboard/BetaCompleteModal.tsx", "app/dashboard/page.tsx", "components/OnboardingWizard.tsx"].filter((p) => /auth\.signOut\(\)/.test(src(p)));
eq(globalSignOut, [], "no bare (global) signOut() left on the dashboard / onboarding paths");
ok(banner.includes("Exploring Live Demo Agency (Read-Only)") && banner.includes("($0 Today)") && banner.includes("Exit Demo") && /signOut\(\{ scope: "local" \}\)/.test(banner)
  && /window\.location\.href = to/.test(banner) && /remaining\} of \$\{availability\.cap\} Beta 2\.0/.test(banner), "banner: read-only label, live spots left, Start 60-Day Free Trial ($0 Today) and Exit Demo (local sign-out first)");
ok(/\{shell && <DemoModeBanner \/>\}/.test(layout), "banner pinned in the /dashboard shell");
ok(/isPublicDemoMode\(\)\) \{\s*notifyDemoBlocked\(\);\s*return;/.test(src("components/MyProfileTab.tsx")), "My Profile: password change blocked for the viewer");
ok(/isPublicDemoUser\(sessionData\.session\?\.user\)/.test(src("app/dashboard/page.tsx")), "the viewer is filtered out of its own team roster");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
