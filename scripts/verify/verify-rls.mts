// Phase 3 verification: multi-tenant RLS hardening + onboarding baseline year-gate.
// Recreates the LIVE (Dec 1 2026 catalog) policies and registration RPCs in PGlite, proves the holes are
// exploitable, replays every migration through 20261201020000, then drives the real policies/triggers
// as `authenticated` / `anon`, and checks utils/ytdBaseline.ts + utils/aec2Math.ts.
import { register } from "node:module";
import { PGlite } from "@electric-sql/pglite";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { PHASE3_DEPS_SQL, phase3Sql } from "./phase3-prelude.mts";

register(
  "data:text/javascript," +
    encodeURIComponent(
      `export async function resolve(s, c, next) { try { return await next(s, c); } catch (e) { if (s.startsWith(".") && !s.endsWith(".ts")) return next(s + ".ts", c); throw e; } }`
    )
);
const APP = path.resolve(fileURLToPath(import.meta.url), "../../..");
const yb = await import(`${APP}/utils/ytdBaseline.ts`);
const aec = await import(`${APP}/utils/aec2Math.ts`);

const read = (f: string) => fs.readFileSync(`${APP}/supabase/migrations/${f}`, "utf8").replace(/create extension if not exists pgcrypto;/gi, "");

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
const OFF_A1 = "a0ff0000-0000-0000-0000-000000000001", OFF_A2 = "a0ff0000-0000-0000-0000-000000000002", OFF_B = "b0ff0000-0000-0000-0000-000000000000";
const U = {
  ownerA: "a1000000-0000-0000-0000-000000000001",
  adminA: "a1000000-0000-0000-0000-000000000002",
  managerA: "a1000000-0000-0000-0000-000000000003",
  producerA: "a1000000-0000-0000-0000-000000000004",
  producer2A: "a1000000-0000-0000-0000-000000000005",
  bookkeeperA: "a1000000-0000-0000-0000-000000000006",
  archivedAdminA: "a1000000-0000-0000-0000-000000000007",
  leadA: "a1000000-0000-0000-0000-000000000008",
  ownerB: "b1000000-0000-0000-0000-000000000001",
  managerB: "b1000000-0000-0000-0000-000000000002",
  producerB: "b1000000-0000-0000-0000-000000000003",
  godmode: "c1000000-0000-0000-0000-000000000001",
  newOwner: "d1000000-0000-0000-0000-000000000001",
  newProd: "d1000000-0000-0000-0000-000000000002",
  intruder: "d1000000-0000-0000-0000-000000000003",
};

const db = new PGlite();
await db.exec(`
  create role authenticated; create role anon; create role service_role; create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create function auth.role() returns text language sql stable as $$ select case when current_user in ('anon', 'authenticated') then current_user::text else 'service_role' end $$;
  create table auth.users(id uuid primary key, email text);
  create table public.agencies(
    id uuid primary key default gen_random_uuid(), name text, created_at timestamptz default now(),
    custom_roles jsonb, custom_product_lines jsonb, current_vc_rate numeric default 0, timezone text,
    stripe_customer_id text, stripe_subscription_id text, subscription_status text, plan_id text,
    is_beta_user boolean default false, beta_expires_at timestamptz, production_days_per_week integer default 5);
  create table public.offices(id uuid primary key default gen_random_uuid(), agency_id uuid references public.agencies(id), name text);
  create table public.profiles(
    id uuid primary key references auth.users(id) on delete cascade,
    agency_id uuid not null references public.agencies(id) on delete cascade,
    first_name text not null, last_name text not null, role text not null,
    created_at timestamptz not null default now(), office_id uuid references public.offices(id),
    is_archived boolean default false, is_floater boolean default false, comp_plan_id uuid, monthly_base_salary numeric default 0,
    daily_target_bound integer default 0, monthly_target_bound integer default 20, annual_target_life_apps integer default 12,
    is_manual_goals boolean not null default false, avatar_url text, hide_setup_widget boolean not null default false,
    onboarding_completed boolean not null default false,
    starting_ytd_premium numeric not null default 0, starting_ytd_bound_apps integer not null default 0,
    starting_ytd_auto_apps integer not null default 0, starting_ytd_auto_premium numeric not null default 0,
    starting_ytd_fire_apps integer not null default 0, starting_ytd_fire_premium numeric not null default 0,
    starting_ytd_life_apps integer not null default 0, starting_ytd_life_premium numeric not null default 0,
    starting_ytd_health_apps integer not null default 0, starting_ytd_health_premium numeric not null default 0);
  create table public.policies(id uuid primary key default gen_random_uuid(), agency_id uuid, user_id uuid, office_id uuid, product_line text not null, status text, premium_amount numeric, payment_cycle text not null default 'monthly', issued_at timestamptz);
  create table public.activities(id uuid primary key default gen_random_uuid(), agency_id uuid, user_id uuid, activity_type text, logged_at timestamptz default now());
  create table public.manual_bonuses(id uuid primary key default gen_random_uuid(), agency_id uuid, user_id uuid, amount numeric);
  create table public.comp_plans(id uuid primary key default gen_random_uuid(), agency_id uuid, name text);
  create table public.platform_settings(id uuid primary key default gen_random_uuid(), beta_capacity integer);
  create type public.waitlist_status as enum ('pending', 'approved', 'rejected');
  create table public.waitlist(id uuid primary key default gen_random_uuid(), email text, status public.waitlist_status default 'pending', invite_token uuid);
  create table public.feedback(id uuid primary key default gen_random_uuid(), user_id uuid, type text, title text, description text, status text default 'open', created_at timestamptz default now());
  alter table public.feedback enable row level security;
  alter table public.agencies enable row level security;
  alter table public.offices enable row level security;
  alter table public.profiles enable row level security;
  alter table public.policies enable row level security;
  alter table public.activities enable row level security;
  alter table public.manual_bonuses enable row level security;
  alter table public.comp_plans enable row level security;
  alter table public.platform_settings enable row level security;
  alter table public.waitlist enable row level security;
`);
// Live functions/policies, verbatim from the Dec 1 2026 catalog.
await db.exec(PHASE3_DEPS_SQL);
await db.exec(`
  create function public.get_my_agency_id() returns uuid language sql security definer as $$ select agency_id from public.profiles where id = auth.uid(); $$;
  create function public.admin_toggle_agency_beta(p_agency_id uuid, p_is_beta boolean) returns void language plpgsql security definer set search_path to 'public', 'auth' as $$
  begin if not public.is_godmode_admin() then raise exception 'Unauthorized'; end if; update public.agencies set is_beta_user = p_is_beta where id = p_agency_id; end; $$;
  create function public.force_profile_setup(target_user_id uuid, target_agency_id uuid, target_office_id uuid, new_first_name text, new_last_name text, assigned_role text) returns void language plpgsql security definer as $$
  BEGIN
    INSERT INTO profiles (id, agency_id, office_id, first_name, last_name, role, monthly_base_salary)
    VALUES (target_user_id, target_agency_id, target_office_id, new_first_name, new_last_name, assigned_role, 0)
    ON CONFLICT (id) DO UPDATE SET agency_id = EXCLUDED.agency_id, office_id = EXCLUDED.office_id, first_name = EXCLUDED.first_name, last_name = EXCLUDED.last_name, role = EXCLUDED.role;
  END; $$;
  create function public.register_agency_owner(target_user_id uuid, new_first_name text, new_last_name text, new_agency_name text) returns void language plpgsql security definer as $$
  DECLARE new_agency_id UUID; new_office_id UUID;
  BEGIN
    INSERT INTO agencies (name) VALUES (new_agency_name) RETURNING id INTO new_agency_id;
    INSERT INTO offices (agency_id, name) VALUES (new_agency_id, 'Main Office') RETURNING id INTO new_office_id;
    INSERT INTO profiles (id, agency_id, office_id, first_name, last_name, role, monthly_base_salary)
    VALUES (target_user_id, new_agency_id, new_office_id, new_first_name, new_last_name, 'owner', 0)
    ON CONFLICT (id) DO UPDATE SET agency_id = EXCLUDED.agency_id, office_id = EXCLUDED.office_id, first_name = EXCLUDED.first_name, last_name = EXCLUDED.last_name, role = EXCLUDED.role;
  END; $$;
  create function public.register_agency_producer(target_user_id uuid, target_agency_id uuid, new_first_name text, new_last_name text) returns void language plpgsql security definer as $$
  DECLARE target_office_id UUID;
  BEGIN
    SELECT id INTO target_office_id FROM offices WHERE agency_id = target_agency_id LIMIT 1;
    INSERT INTO profiles (id, agency_id, office_id, first_name, last_name, role, monthly_base_salary)
    VALUES (target_user_id, target_agency_id, target_office_id, new_first_name, new_last_name, 'producer', 0)
    ON CONFLICT (id) DO UPDATE SET agency_id = EXCLUDED.agency_id, office_id = EXCLUDED.office_id, first_name = EXCLUDED.first_name, last_name = EXCLUDED.last_name, role = EXCLUDED.role;
  END; $$;

  create policy "Allow creating own profile" on public.profiles for insert with check (auth.uid() = id);
  create policy "Setup: Allow all authenticated profile inserts" on public.profiles for insert with check (auth.uid() is not null);
  create policy "Allow viewing profiles" on public.profiles for select using (auth.role() = 'authenticated'::text);
  create policy "MVP: Select Profiles" on public.profiles for select using (auth.uid() is not null);
  create policy "Profiles are viewable by authenticated users" on public.profiles for select to authenticated using (true);
  create policy "Allow Owners to update team" on public.profiles for update using ((agency_id = (select profiles_1.agency_id from profiles profiles_1 where profiles_1.id = auth.uid())) and ((select profiles_1.role from profiles profiles_1 where profiles_1.id = auth.uid()) = any (array['owner'::text, 'manager'::text])));
  create policy "Allow updating own profile" on public.profiles for update using (auth.uid() = id);
  create policy "Owners can update team profiles" on public.profiles for update using ((agency_id = (select profiles_1.agency_id from profiles profiles_1 where profiles_1.id = auth.uid())) and ((select profiles_1.role from profiles profiles_1 where profiles_1.id = auth.uid()) = 'owner'::text));
  create policy "Users can update their own profile" on public.profiles for update to authenticated using (id = auth.uid());

  create policy policy_isolation_policy on public.policies for all using (agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid())) with check (agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid()));
  create policy "Agency Isolation - Delete Policies" on public.policies for delete using (agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid()));
  create policy "Allow team to delete policies" on public.policies for delete to authenticated using (true);
  create policy "Agency Isolation - Insert Policies" on public.policies for insert with check (agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid()));
  create policy "Users can insert agency policies" on public.policies for insert with check ((agency_id = get_my_agency_id()) and (user_id = auth.uid()));
  create policy "Agency Isolation - Select Policies" on public.policies for select using (agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid()));
  create policy "Users can view agency policies" on public.policies for select using (agency_id = get_my_agency_id());
  create policy "Agency Isolation - Update Policies" on public.policies for update using (agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid()));
  create policy "Users can update agency policies" on public.policies for update using (agency_id = get_my_agency_id());

  create policy "Agency Isolation - Delete Activities" on public.activities for delete using (agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid()));
  create policy "Allow team to delete activities" on public.activities for delete to authenticated using (true);
  create policy "Agency Isolation - Insert Activities" on public.activities for insert with check (agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid()));
  create policy "MVP: Insert Activities" on public.activities for insert with check (auth.uid() is not null);
  create policy "Agency Isolation - Select Activities" on public.activities for select using (agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid()));
  create policy "MVP: Select Activities" on public.activities for select using (auth.uid() is not null);
  create policy "Agency Isolation - Update Activities" on public.activities for update using (agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid()));

  create policy agency_isolation_policy on public.agencies for all using (id = (select profiles.agency_id from profiles where profiles.id = auth.uid()));
  create policy "Allow creating agency" on public.agencies for insert with check (auth.role() = 'authenticated'::text);
  create policy "Setup: Allow all authenticated inserts" on public.agencies for insert with check (auth.uid() is not null);
  create policy "Users can create an agency" on public.agencies for insert with check (auth.uid() is not null);
  create policy owner_registration_permit on public.agencies for insert with check (true);
  create policy "Allow members to read their agency" on public.agencies for select using (id in (select profiles.agency_id from profiles where profiles.id = auth.uid()));
  create policy "Allow viewing agencies" on public.agencies for select using (auth.role() = 'authenticated'::text);
  create policy "Enable selects for agencies" on public.agencies for select using (auth.uid() is not null);
  create policy "Setup: Allow all authenticated selects" on public.agencies for select using (auth.uid() is not null);
  create policy "Users can view their own agency" on public.agencies for select using (id = get_my_agency_id());
  create policy "Allow updating own agency" on public.agencies for update using ((id = (select profiles.agency_id from profiles where profiles.id = auth.uid())) and ((select profiles.role from profiles where profiles.id = auth.uid()) = any (array['owner'::text, 'manager'::text])));
  create policy "Owners can update their agency" on public.agencies for update using (id in (select profiles.agency_id from profiles where profiles.id = auth.uid() and profiles.role = 'owner'::text));

  create policy "Owner Isolation - Manage Offices" on public.offices for all using ((agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid())) and ((select profiles.role from profiles where profiles.id = auth.uid()) = 'owner'::text));
  create policy "Agency Isolation - Select Offices" on public.offices for select using (agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid()));

  create policy "Allow logged-in users full access" on public.manual_bonuses for all to authenticated using (true) with check (true);
  create policy "Owners can manage comp plans" on public.comp_plans for all using ((agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid())) and ((select profiles.role from profiles where profiles.id = auth.uid()) = 'owner'::text));
  create policy "Agency can view comp plans" on public.comp_plans for select using (agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid()));
  create policy "Allow team to read comp plans" on public.comp_plans for select to authenticated using (true);
  create policy "Authenticated users can read platform_settings" on public.platform_settings for select to authenticated using (true);
  create policy "Authenticated users can update platform_settings" on public.platform_settings for update to authenticated using (true) with check (true);
  create policy "Anonymous users can submit waitlist signups" on public.waitlist for insert to anon with check ((status = 'pending'::waitlist_status) and (invite_token is null));
  create policy "Authenticated users can insert waitlist" on public.waitlist for insert to authenticated with check (true);
  create policy "Authenticated users can read waitlist" on public.waitlist for select to authenticated using (true);
  create policy "Authenticated users can update waitlist" on public.waitlist for update to authenticated using (true) with check (true);
  create policy "Anyone can submit feedback" on public.feedback for insert with check (auth.uid() = user_id);
  create policy "Anyone can view feedback" on public.feedback for select using (auth.uid() is not null);
  create policy "Owners can update feedback status" on public.feedback for update using (((select profiles.role from profiles where profiles.id = auth.uid()) = 'owner'::text));

  grant usage on schema public, auth to anon, authenticated;
  grant select, insert, update, delete on all tables in schema public to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
  grant execute on function auth.role() to anon, authenticated;
`);

// Fixtures (service-role style: auth.uid() is null).
const custA = JSON.stringify([{ id: "team_lead", name: "Team Lead", permissions: { view_agency_dash: true, manage_coaching: false, manage_settings: false } }]);
const custB = JSON.stringify([{ id: "manager", name: "Manager", permissions: { view_agency_dash: false, manage_coaching: true, manage_settings: false } }]);
await db.exec(`
  insert into auth.users(id, email) values
    ${Object.entries(U).map(([k, id]) => `('${id}', '${k === "godmode" ? "platform-admin@centravity.invalid" : `${k.toLowerCase()}@example.com`}')`).join(",\n    ")};
  insert into public.agencies(id, name, timezone, custom_roles, subscription_status, stripe_customer_id) values
    ('${A}', 'Agency A', 'America/Los_Angeles', '${custA}', 'trialing', 'cus_A'),
    ('${B}', 'Agency B', 'America/Denver', '${custB}', 'active', 'cus_B_SECRET');
  insert into public.offices(id, agency_id, name) values ('${OFF_A1}', '${A}', 'A North'), ('${OFF_A2}', '${A}', 'A South'), ('${OFF_B}', '${B}', 'B Main');
  insert into public.profiles(id, agency_id, office_id, first_name, last_name, role, is_archived, created_at, starting_ytd_auto_apps, starting_ytd_auto_premium, starting_ytd_life_apps, starting_ytd_life_premium) values
    ('${U.ownerA}', '${A}', '${OFF_A1}', 'Olive', 'Owner', 'owner', false, '2026-08-10T18:00:00Z', 0, 0, 0, 0),
    ('${U.adminA}', '${A}', '${OFF_A1}', 'Ada', 'Admin', 'admin', false, '2026-08-10T18:00:00Z', 0, 0, 0, 0),
    ('${U.managerA}', '${A}', '${OFF_A1}', 'Mia', 'Manager', 'manager', false, '2026-08-10T18:00:00Z', 0, 0, 0, 0),
    ('${U.producerA}', '${A}', '${OFF_A1}', 'Pat', 'Producer', 'producer', false, '2026-08-10T18:00:00Z', 120, 96000, 4, 6000),
    ('${U.producer2A}', '${A}', '${OFF_A2}', 'Quinn', 'Producer', 'producer', false, '2027-01-01T05:00:00Z', 30, 24000, 1, 1500),
    ('${U.bookkeeperA}', '${A}', '${OFF_A1}', 'Bo', 'Books', 'bookkeeper', false, '2026-08-10T18:00:00Z', 0, 0, 0, 0),
    ('${U.archivedAdminA}', '${A}', '${OFF_A1}', 'Gone', 'Admin', 'admin', true, '2026-08-10T18:00:00Z', 0, 0, 0, 0),
    ('${U.leadA}', '${A}', '${OFF_A1}', 'Lee', 'Lead', 'team_lead', false, '2026-08-10T18:00:00Z', 0, 0, 0, 0),
    ('${U.ownerB}', '${B}', '${OFF_B}', 'Bea', 'OwnerB', 'owner', false, '2026-09-01T18:00:00Z', 0, 0, 0, 0),
    ('${U.managerB}', '${B}', '${OFF_B}', 'Max', 'ManagerB', 'manager', false, '2026-09-01T18:00:00Z', 0, 0, 0, 0),
    ('${U.producerB}', '${B}', '${OFF_B}', 'Pia', 'ProducerB', 'producer', false, '2026-09-01T18:00:00Z', 0, 0, 0, 0);
  insert into public.manual_bonuses(agency_id, user_id, amount) values ('${A}', '${U.producerA}', 100), ('${B}', '${U.producerB}', 999);
  insert into public.comp_plans(agency_id, name) values ('${A}', 'A plan'), ('${B}', 'B secret plan');
  insert into public.platform_settings(beta_capacity) values (50);
  insert into public.waitlist(email, status, invite_token) values ('lead1@example.com', 'pending', null), ('lead2@example.com', 'approved', gen_random_uuid());
  insert into public.feedback(id, user_id, type, title, description, status) values
    ('fb000000-0000-0000-0000-00000000000b', '${U.producerB}', 'feature', 'B idea', 'from agency B', 'open'),
    ('fb000000-0000-0000-0000-00000000000a', '${U.producerA}', 'bug', 'A bug', 'from agency A', 'open');
`);
const FB_A = "fb000000-0000-0000-0000-00000000000a", FB_B = "fb000000-0000-0000-0000-00000000000b";
const POLS: Record<string, string> = {};
async function seedRows() {
  const rows: [string, string, string][] = [
    ["pA1", A, U.producerA], ["pA2", A, U.producerA], ["p2A1", A, U.producer2A], ["p2A2", A, U.producer2A], ["p2A3", A, U.producer2A], ["p2A4", A, U.producer2A],
    ["mA1", A, U.managerA], ["bkA1", A, U.bookkeeperA], ["pB1", B, U.producerB], ["pB2", B, U.producerB], ["mB1", B, U.managerB],
  ];
  for (const [k, ag, uid] of rows) {
    POLS[k] = (await db.query<any>(`insert into public.policies(agency_id, user_id, product_line, status, premium_amount, payment_cycle) values ($1,$2,'Auto','bound',1000,'monthly') returning id`, [ag, uid])).rows[0].id;
    POLS["act_" + k] = (await db.query<any>(`insert into public.activities(agency_id, user_id, activity_type) values ($1,$2,'quote') returning id`, [ag, uid])).rows[0].id;
  }
}
await seedRows();

async function as<T>(uid: string | null, fn: () => Promise<T>, role = "authenticated"): Promise<T> {
  await db.exec(`set role ${role}; select set_config('request.jwt.claim.sub', '${uid ?? ""}', false);`);
  try { return await fn(); } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`); }
}
const tryQ = async (q: string, params: unknown[] = []) => {
  try { return { rows: (await db.query<Record<string, any>>(q, params)).rows, err: null as null | { code?: string; message: string } }; }
  catch (e: any) { return { rows: [] as Record<string, any>[], err: { code: e.code, message: e.message } }; }
};
const q1 = async (sql: string, params: unknown[] = []) => (await db.query<any>(sql, params)).rows[0];
const upd = (uid: string, target: string, set: string, params: unknown[] = []) =>
  as(uid, () => tryQ(`update public.profiles set ${set} where id = $1 returning id`, [target, ...params]));
const profileOf = (id: string) => q1(`select role, is_archived, agency_id, office_id, first_name, last_name, avatar_url, monthly_target_bound, daily_target_bound, monthly_base_salary, hide_setup_widget, starting_ytd_year from public.profiles where id = $1`, [id]);

// ===================================================================================================
console.log("\nBefore 20261201020000 (live policies) - the holes are real");
await db.exec("begin;\n" + read("20261102000000_add_annual_business_plans.sql") + "\ncommit;");
await db.exec("begin;\n" + read("20261201000000_add_ips_and_life_billing.sql") + "\ncommit;");
await db.exec("begin;\n" + read("20261201010000_add_aec_v2_and_life_pif.sql") + "\ncommit;");
await db.exec("begin");
const preRole = await upd(U.producerA, U.producerA, "role = 'owner'");
const preRead = await as(U.producerA, () => tryQ(`select count(*)::int n from public.profiles where agency_id = $1`, [B]));
const preDelFiltered = await as(U.producerA, () => tryQ(`delete from public.policies where id = $1 returning id`, [POLS.pB1]));
const preDelTeammate = await as(U.bookkeeperA, () => tryQ(`delete from public.policies where id = $1 returning id`, [POLS.p2A1]));
const preDelAll = await as(U.producerA, async () => { try { return (await db.query(`delete from public.policies`)).affectedRows ?? 0; } catch { return -1; } });
const bLeft = (await q1(`select count(*)::int n from public.policies where agency_id = $1`, [B])).n;
const preAgencyDel = await as(U.producerA, () => tryQ(`update public.agencies set subscription_status = 'active' where id = $1 returning id`, [A]));
const preForce = await as(null, () => tryQ(`select public.force_profile_setup($1, $2, null, 'x', 'y', 'owner')`, [U.producerB, A]), "anon");
const preFeedback = await as(U.ownerA, () => tryQ(`update public.feedback set status = 'completed' where id = $1 returning id`, [FB_B]));
const preAdminOffice = await as(U.adminA, () => tryQ(`update public.offices set name = 'Renamed' where id = $1 returning id`, [OFF_A1]));
await db.exec("rollback");
eq(preFeedback.rows.length, 1, "agency A's owner could set the status of agency B's Community Board post");
eq(preAdminOffice.rows.length, 0, "admin Branch Settings save silently matched 0 offices rows");
eq(preRole.rows.length, 1, "producer could set their own role to 'owner'");
ok((preRead.rows[0]?.n ?? 0) > 0, "producer in agency A could read agency B's profiles", `saw ${preRead.rows[0]?.n}`);
eq(preDelFiltered.rows.length, 0, "a filtered cross-agency delete was already masked by the agency-scoped SELECT policies");
eq(preDelTeammate.rows.length, 1, "bookkeeper could delete a teammate's policy");
ok(preDelAll > 0 && bLeft === 0, "an unfiltered DELETE (no WHERE) by agency A's producer wiped agency B's policies too", `deleted ${preDelAll}, B left ${bLeft}`);
eq(preAgencyDel.rows.length, 1, "producer could set their own agency's subscription_status = 'active' (agency_isolation_policy FOR ALL)");
ok(!preForce.err, "anon could call force_profile_setup and make agency B's producer an owner of agency A", preForce.err?.message);

// ===================================================================================================
console.log("\nMigration 20261201020000");
const snapshot = async () => (await db.query<{ s: string }>(`
  select string_agg(x, E'\\n' order by x) s from (
    select 'pol '||tablename||'.'||policyname||' '||cmd||' '||roles::text||' '||coalesce(qual,'')||' '||coalesce(with_check,'') x from pg_policies where schemaname='public'
    union all select 'con '||conrelid::regclass||'.'||conname||' '||pg_get_constraintdef(oid) from pg_constraint where connamespace='public'::regnamespace
    union all select 'col '||table_name||'.'||column_name||' '||data_type||' '||is_nullable||' '||coalesce(column_default,'') from information_schema.columns where table_schema='public'
    union all select 'trg '||tgname||' '||pg_get_triggerdef(oid) from pg_trigger where not tgisinternal
    union all select 'fn '||p.proname||'('||pg_get_function_identity_arguments(p.oid)||') '||md5(p.prosrc)||' '||coalesce(p.proacl::text,'')||' '||coalesce(array_to_string(p.proconfig, ','),'') from pg_proc p where p.pronamespace='public'::regnamespace) t`)).rows[0].s;
const profilesBefore = (await db.query<any>(`select id, to_jsonb(p) ? 'starting_ytd_year' has from public.profiles p order by id`)).rows;
await db.exec("begin;\n" + phase3Sql() + "\ncommit;");
const snap1 = await snapshot();
const profilesAfter1 = (await db.query<any>(`select id, starting_ytd_year from public.profiles order by id`)).rows;
await db.exec("begin;\n" + phase3Sql() + "\ncommit;");
ok(snap1 === (await snapshot()), "applies twice; policies/constraints/columns/triggers/functions+ACLs identical after 2nd pass");
eq((await db.query<any>(`select id, starting_ytd_year from public.profiles order by id`)).rows, profilesAfter1, "2nd pass changes no profile rows");
ok(profilesBefore.every((r: any) => r.has === false), "profiles.starting_ytd_year did not exist before");
const delAllAfter = await as(U.producerA, async () => { await db.exec("begin"); try { return (await db.query(`delete from public.policies`)).affectedRows ?? 0; } finally { await db.exec("rollback"); } });
eq(delAllAfter, 2, "after: an unfiltered DELETE by agency A's producer only reaches their own 2 rows");

const OPEN = `('true', '(auth.uid() IS NOT NULL)', '(auth.role() = ''authenticated''::text)')`;
const openLeft = (await db.query<any>(`select tablename||'.'||policyname n from pg_policies where schemaname='public'
  and tablename in ('profiles','policies','activities','agencies','offices','manual_bonuses','comp_plans','platform_settings','waitlist')
  and (qual in ${OPEN} or with_check in ${OPEN})`)).rows.map((r: any) => r.n);
eq(openLeft, ["platform_settings.Authenticated users can read platform_settings"],
  "only open policy left on the 9 tables: platform_settings global read (no tenant data); 0 on profiles, policies, activities, agencies, offices, manual_bonuses, comp_plans, waitlist");
eq((await db.query<any>(`select policyname from pg_policies where tablename='profiles' order by 1`)).rows.map((r: any) => r.policyname),
  ["profiles_select_own_or_agency", "profiles_update_self", "profiles_update_team"], "profiles has exactly 3 policies: select own/agency, update self, update team (no INSERT/DELETE)");
eq((await db.query<any>(`select policyname from pg_policies where tablename='policies' and cmd in ('DELETE','ALL') order by 1`)).rows.map((r: any) => r.policyname),
  ["policies_delete_scoped"], "policies: the only DELETE-capable policy is policies_delete_scoped");
const priv = async (role: string, fn: string) => (await q1(`select has_function_privilege($1, $2, 'execute') p`, [role, fn])).p;
eq([await priv("anon", "public.force_profile_setup(uuid,uuid,uuid,text,text,text)"), await priv("authenticated", "public.force_profile_setup(uuid,uuid,uuid,text,text,text)"), await priv("service_role", "public.force_profile_setup(uuid,uuid,uuid,text,text,text)")],
  [false, false, true], "force_profile_setup: anon no, authenticated no, service_role yes");
eq([await priv("anon", "public.register_agency_owner(uuid,text,text,text)"), await priv("anon", "public.register_agency_producer(uuid,uuid,text,text)"), await priv("authenticated", "public.register_agency_owner(uuid,text,text,text)")],
  [false, false, true], "register_agency_owner/producer: anon no, authenticated yes");
ok(((await q1(`select array_to_string(proconfig, ',') c from pg_proc where proname = 'get_my_agency_id'`)).c || "").includes("search_path=public"), "get_my_agency_id now has a pinned search_path");

// ===================================================================================================
console.log("\n(1) Producer can't escalate their own profile");
let r = await upd(U.producerA, U.producerA, "role = 'owner'");
eq(r.err?.code, "42501", "producer: own role -> 'owner' rejected (42501)");
r = await upd(U.producerA, U.producerA, "role = 'admin'");
eq(r.err?.code, "42501", "producer: own role -> 'admin' rejected (42501)");
for (const [label, set, params] of [
  ["is_archived", "is_archived = true", []], ["agency_id -> B", "agency_id = $2", [B]], ["is_registered_rep", "is_registered_rep = true", []],
  ["office_id", "office_id = $2", [OFF_A2]], ["monthly_base_salary", "monthly_base_salary = 99999", []], ["goals", "monthly_target_bound = 1", []],
  ["onboarding baseline", "starting_ytd_auto_apps = 999", []],
] as [string, string, unknown[]][]) {
  eq((await upd(U.producerA, U.producerA, set, params)).err?.code, "42501", `producer: own ${label} rejected`);
}
eq((await profileOf(U.producerA)).role, "producer", "producerA is still a producer");
eq((await upd(U.producerA, U.producer2A, "role = 'owner'")).rows.length, 0, "producer: teammate's row matches 0 rows (RLS)");
eq((await upd(U.producerA, U.producer2A, "monthly_target_bound = 1")).rows.length, 0, "producer: teammate's goals match 0 rows");
eq((await upd(U.leadA, U.producerA, "monthly_target_bound = 1")).rows.length, 0, "custom 'team_lead' (no manage_coaching): teammate's goals match 0 rows");
eq((await upd(U.adminA, U.adminA, "role = 'owner'")).err?.code, "42501", "admin: own role -> 'owner' rejected");
eq((await upd(U.ownerA, U.ownerA, "role = 'producer'")).err?.code, "42501", "owner: can't change own role either");
eq((await upd(U.ownerA, U.ownerA, "is_archived = true")).err?.code, "42501", "owner: can't archive themselves");

console.log("\n    Team Management (owner/admin, same agency)");
ok(!(await upd(U.adminA, U.producerA, "role = 'manager', office_id = $2, monthly_base_salary = 4000, monthly_target_bound = 25", [OFF_A2])).err, "admin: producer -> manager, office, salary, goals in one save");
eq([(await profileOf(U.producerA)).role, (await profileOf(U.producerA)).office_id, Number((await profileOf(U.producerA)).monthly_base_salary)], ["manager", OFF_A2, 4000], "  ...persisted");
ok(!(await upd(U.adminA, U.producerA, "role = 'producer', office_id = $2", [OFF_A1])).err, "admin: back to producer");
eq((await upd(U.adminA, U.producerA, "role = 'owner'")).err?.code, "42501", "admin: can't promote anyone to 'owner'");
eq((await upd(U.adminA, U.ownerA, "role = 'admin'")).err?.code, "42501", "admin: can't change the owner's role");
eq((await upd(U.adminA, U.ownerA, "is_archived = true")).err?.code, "42501", "admin: can't archive the owner");
ok(!(await upd(U.adminA, U.ownerA, "monthly_target_bound = 30")).err, "admin: can still edit the owner's goals");
ok(!(await upd(U.ownerA, U.producer2A, "role = 'admin'")).err, "owner: producer2 -> admin");
ok(!(await upd(U.ownerA, U.producer2A, "role = 'producer'")).err, "owner: admin -> producer again");
ok(!(await upd(U.ownerA, U.producer2A, "is_archived = true")).err && !(await upd(U.ownerA, U.producer2A, "is_archived = false")).err, "owner: archive + reactivate a teammate");
eq((await upd(U.ownerA, U.producer2A, "agency_id = $2", [B])).err?.code, "42501", "owner: can't move a teammate into another agency");
eq((await upd(U.archivedAdminA, U.producerA, "monthly_target_bound = 1")).rows.length, 0, "archived admin: 0 rows");
eq((await upd(U.ownerB, U.producerA, "role = 'admin'")).rows.length, 0, "agency B owner: agency A profile matches 0 rows");
ok(!(await as(U.adminA, () => tryQ(`select public.set_profile_registered_rep($1, true)`, [U.producerA]))).err, "admin: Registered Rep toggle (Phase 1 RPC) still works");
eq((await as(U.adminA, () => tryQ(`select public.set_profile_registered_rep($1, true)`, [U.adminA]))).err?.code, "42501", "admin: can't flag themselves as Registered Rep");

console.log("\n    Coaching 'Adjust Goals' (manage_coaching)");
ok(!(await upd(U.managerA, U.producerA, "monthly_target_bound = 22, daily_target_bound = 2, is_manual_goals = true")).err, "manager: producer's goals");
eq((await upd(U.managerA, U.producerA, "role = 'manager'")).err?.code, "42501", "manager: producer's role rejected");
eq((await upd(U.managerA, U.producerA, "monthly_base_salary = 1")).err?.code, "42501", "manager: producer's salary rejected");
eq((await upd(U.managerA, U.adminA, "monthly_target_bound = 1")).err?.code, "42501", "manager: an admin's goals rejected");
ok(!(await upd(U.managerA, U.managerA, "daily_target_bound = 3")).err, "manager: own daily target (Setup Widget)");
eq((await upd(U.managerB, U.producerB, "monthly_target_bound = 9")).rows.length, 1, "agency B manager (custom manage_coaching true): own agency's producer goals");

// ===================================================================================================
console.log("\n(2) Signup / onboarding and self edits still work");
ok(!(await upd(U.producerA, U.producerA, "first_name = 'Patricia', last_name = 'Prod', avatar_url = 'https://x/a.png', hide_setup_widget = true")).err, "producer: own name + avatar + setup-widget preference");
const pA = await profileOf(U.producerA);
eq([pA.first_name, pA.last_name, pA.avatar_url, pA.hide_setup_widget], ["Patricia", "Prod", "https://x/a.png", true], "  ...persisted");
ok(!(await upd(U.bookkeeperA, U.bookkeeperA, "first_name = 'Bob'")).err, "bookkeeper: own name");
const newOwner = await as(U.newOwner, () => tryQ(`select public.register_agency_owner($1, 'Nora', 'New', 'Nora Insurance')`, [U.newOwner]));
ok(!newOwner.err, "brand-new signup: register_agency_owner(self) creates agency + Main Office + owner profile", newOwner.err?.message);
const nop = await q1(`select p.role, p.office_id is not null has_office, a.name from public.profiles p join public.agencies a on a.id = p.agency_id where p.id = $1`, [U.newOwner]);
eq([nop?.role, nop?.has_office, nop?.name], ["owner", true, "Nora Insurance"], "  ...owner of the new agency with an office");
eq((await as(U.newOwner, () => tryQ(`select name from public.agencies`))).rows.map((x: any) => x.name), ["Nora Insurance"], "  ...and can read exactly their own agency");
eq((await as(U.newOwner, () => tryQ(`select public.register_agency_owner($1, 'N', 'N', 'Second Agency')`, [U.newOwner]))).err?.code, "42501", "  ...a second register_agency_owner call is refused (already has an agency)");
eq((await as(U.intruder, () => tryQ(`select public.register_agency_owner($1, 'X', 'X', 'Hijack')`, [U.producerB]))).err?.code, "42501", "register_agency_owner for someone else's user id -> 42501");
const newProd = await as(U.newProd, () => tryQ(`select public.register_agency_producer($1, $2, 'Nick', 'New')`, [U.newProd, A]));
ok(!newProd.err, "brand-new signup: register_agency_producer(self, invite code) joins agency A", newProd.err?.message);
eq((await q1(`select role, agency_id from public.profiles where id = $1`, [U.newProd])), { role: "producer", agency_id: A }, "  ...as a producer");
eq((await as(U.producerB, () => tryQ(`select public.register_agency_producer($1, $2, 'P', 'B')`, [U.producerB, A]))).err?.code, "42501", "existing member can't hop agencies via register_agency_producer");
eq((await as(U.intruder, () => tryQ(`select public.register_agency_producer($1, $2, 'P', 'B')`, [U.intruder, "e0000000-0000-0000-0000-000000000000"]))).err?.code, "P0002", "unknown invite code -> P0002");
eq((await as(null, () => tryQ(`select public.register_agency_owner($1, 'a', 'b', 'c')`, [U.intruder]), "anon")).err?.code, "42501", "anon can't execute register_agency_owner (permission denied)");
eq((await as(U.intruder, () => tryQ(`select public.force_profile_setup($1, $2, null, 'x', 'y', 'owner')`, [U.intruder, A]))).err?.code, "42501", "authenticated can't execute force_profile_setup");
eq((await as(U.intruder, () => tryQ(`insert into public.profiles(id, agency_id, first_name, last_name, role) values ($1, $2, 'I', 'X', 'owner')`, [U.intruder, B]))).err?.code, "42501", "direct self-insert as owner of agency B -> RLS violation");
eq((await as(U.intruder, () => tryQ(`insert into public.agencies(name) values ('spam') returning id`))).err?.code, "42501", "direct agency insert from the browser -> RLS violation (wizard uses the service role)");
// The wizard (app/actions/onboarding.ts) writes with the service role: auth.uid() is null.
const wizAgency = (await q1(`insert into public.agencies(name, timezone) values ('Wizard Agency', 'America/Los_Angeles') returning id`)).id;
await db.exec(`insert into auth.users(id, email) values ('e1000000-0000-0000-0000-000000000001', 'wiz@example.com')`);
ok(!(await tryQ(`insert into public.profiles(id, agency_id, first_name, last_name, role) values ('e1000000-0000-0000-0000-000000000001', $1, 'Wiz', 'Owner', 'owner')`, [wizAgency])).err, "service-role wizard Step 1: agency + owner profile");
ok(!(await tryQ(`update public.profiles set starting_ytd_auto_apps = 50, starting_ytd_auto_premium = 40000 where id = 'e1000000-0000-0000-0000-000000000001'`)).err, "service-role wizard Step 3: YTD baseline");
eq((await q1(`select starting_ytd_year y from public.profiles where id = 'e1000000-0000-0000-0000-000000000001'`)).y, (await q1(`select public.agency_local_year($1, now()) y`, [wizAgency])).y, "  ...stamped with the agency-local current year");

// ===================================================================================================
console.log("\n(3) Cross-agency isolation");
eq((await as(U.producerA, () => tryQ(`select count(*)::int n from public.profiles where agency_id = $1`, [B]))).rows[0].n, 0, "agency A producer reads 0 agency B profiles");
eq((await as(U.ownerA, () => tryQ(`select count(*)::int n from public.profiles where agency_id = $1`, [B]))).rows[0].n, 0, "agency A owner reads 0 agency B profiles");
eq((await as(U.ownerB, () => tryQ(`select count(*)::int n from public.profiles where agency_id = $1`, [A]))).rows[0].n, 0, "agency B owner reads 0 agency A profiles");
const aCount = (await q1(`select count(*)::int n from public.profiles where agency_id = $1`, [A])).n;
eq((await as(U.producerA, () => tryQ(`select count(*)::int n from public.profiles`))).rows[0].n, aCount, `agency A producer reads exactly agency A's ${aCount} profiles (team list, archived included)`);
eq((await as(U.intruder, () => tryQ(`select count(*)::int n from public.profiles`))).rows[0].n, 0, "signed-in user with no profile reads 0 profiles");
eq((await as(null, () => tryQ(`select count(*)::int n from public.profiles`), "anon")).rows[0].n, 0, "anon reads 0 profiles");
eq((await as(U.producerA, () => tryQ(`select id, stripe_customer_id from public.agencies`))).rows.map((x: any) => x.id), [A], "agencies: producer sees only their own agency (B's Stripe id hidden)");
eq((await as(U.producerA, () => tryQ(`select count(*)::int n from public.activities where agency_id = $1`, [B]))).rows[0].n, 0, "activities: 0 agency B rows");
eq((await as(U.producerA, () => tryQ(`insert into public.activities(agency_id, user_id, activity_type) values ($1, $2, 'quote')`, [B, U.producerA]))).err?.code, "42501", "activities: insert into agency B -> RLS violation");
for (const who of ["producerA", "managerA", "adminA", "ownerA"] as const) {
  eq((await as(U[who], () => tryQ(`delete from public.policies where id = any($1::uuid[]) returning id`, [[POLS.pB1, POLS.mB1]]))).rows.length, 0, `${who.padEnd(9)} deletes 0 of agency B's policies`);
}
eq((await as(U.ownerA, () => tryQ(`delete from public.activities where id = $1 returning id`, [POLS.act_pB1]))).rows.length, 0, "agency A owner deletes 0 of agency B's activities");
eq((await q1(`select count(*)::int n from public.policies where id = any($1::uuid[])`, [[POLS.pB1, POLS.mB1]])).n, 2, "agency B's policies still exist");
eq((await as(U.producerA, () => tryQ(`select amount::int a from public.manual_bonuses`))).rows.map((x: any) => x.a), [100], "manual_bonuses: agency A sees only its own bonus");
eq((await as(U.producerA, () => tryQ(`delete from public.manual_bonuses where agency_id = $1 returning id`, [B]))).rows.length, 0, "manual_bonuses: can't delete agency B's");
eq((await as(U.producerA, () => tryQ(`insert into public.manual_bonuses(agency_id, user_id, amount) values ($1, $2, 1)`, [B, U.producerA]))).err?.code, "42501", "manual_bonuses: can't insert into agency B");
eq((await as(U.producerA, () => tryQ(`select name from public.comp_plans`))).rows.map((x: any) => x.name), ["A plan"], "comp_plans: agency A sees only its own plan");
eq((await as(U.producerA, () => tryQ(`select count(*)::int n from public.waitlist`))).rows[0].n, 0, "waitlist: regular user reads 0 rows (emails + invite tokens hidden)");
eq((await as(U.producerA, () => tryQ(`update public.waitlist set status = 'approved' returning id`))).rows.length, 0, "waitlist: regular user approves 0 rows");
eq((await as(U.producerA, () => tryQ(`insert into public.waitlist(email, status, invite_token) values ('x@x.com', 'approved', gen_random_uuid())`))).err?.code, "42501", "waitlist: can't insert a pre-approved row with a token");
ok(!(await as(U.producerA, () => tryQ(`insert into public.waitlist(email) values ('ok@x.com')`))).err, "waitlist: plain pending signup still allowed");
eq((await as(U.godmode, () => tryQ(`select count(*)::int n from public.waitlist`))).rows[0].n, 3, "waitlist: godmode admin reads all rows");
eq((await as(U.producerA, () => tryQ(`update public.platform_settings set beta_capacity = 9999 returning id`))).rows.length, 0, "platform_settings: regular user updates 0 rows");
eq((await as(U.godmode, () => tryQ(`update public.platform_settings set beta_capacity = 60 returning id`))).rows.length, 1, "platform_settings: godmode admin can update");

console.log("\n    agencies writes");
eq((await as(U.producerA, () => tryQ(`update public.agencies set name = 'pwned' where id = $1 returning id`, [A]))).rows.length, 0, "producer: update own agency -> 0 rows");
eq((await as(U.producerA, () => tryQ(`delete from public.agencies where id = $1 returning id`, [A]))).rows.length, 0, "producer: delete own agency -> 0 rows");
eq((await as(U.ownerA, () => tryQ(`delete from public.agencies where id = $1 returning id`, [A]))).rows.length, 0, "owner: delete agency from the browser -> 0 rows");
eq((await as(U.managerA, () => tryQ(`update public.agencies set timezone = 'America/Phoenix' where id = $1 returning id`, [A]))).rows.length, 1, "manager: Setup Widget timezone save still works");
eq((await as(U.managerA, () => tryQ(`update public.agencies set custom_roles = '[]' where id = $1 returning id`, [A]))).err?.code, "42501", "manager: can't edit roles & permissions");
eq((await as(U.ownerA, () => tryQ(`update public.agencies set subscription_status = 'active' where id = $1`, [A]))).err?.code, "42501", "owner: can't self-activate a subscription");
eq((await as(U.adminA, () => tryQ(`update public.agencies set is_beta_user = true, beta_expires_at = '2099-01-01' where id = $1`, [A]))).err?.code, "42501", "admin: can't grant beta access");
ok(!(await as(U.adminA, () => tryQ(`update public.agencies set custom_roles = $2::jsonb, production_days_per_week = 6 where id = $1`, [A, custA]))).err, "admin: Settings save (roles + production days) works");
eq((await as(U.ownerB, () => tryQ(`update public.agencies set name = 'x' where id = $1 returning id`, [A]))).rows.length, 0, "agency B owner: agency A -> 0 rows");
ok(!(await as(U.godmode, () => tryQ(`select public.admin_toggle_agency_beta($1, true)`, [A]))).err, "godmode admin_toggle_agency_beta still works through the guard");
eq((await q1(`select is_beta_user b, subscription_status s from public.agencies where id = $1`, [A])), { b: true, s: "trialing" }, "  ...beta on, subscription untouched by everyone else");

// ===================================================================================================
console.log("\nOffices (Branch Settings) and feedback (Community Board)");
const offUpd = (uid: string, id: string) => as(uid, () => tryQ(`update public.offices set name = name || '' where id = $1 returning id`, [id]));
eq((await offUpd(U.adminA, OFF_A1)).rows.length, 1, "admin: Branch Settings save on their agency's office");
eq((await offUpd(U.ownerA, OFF_A2)).rows.length, 1, "owner: Branch Settings save");
eq((await offUpd(U.managerA, OFF_A1)).rows.length, 0, "manager (manage_settings false by default): 0 rows");
eq((await offUpd(U.producerA, OFF_A1)).rows.length, 0, "producer: 0 rows");
eq((await offUpd(U.archivedAdminA, OFF_A1)).rows.length, 0, "archived admin: 0 rows");
eq((await offUpd(U.adminA, OFF_B)).rows.length, 0, "agency A admin: agency B's office -> 0 rows");
eq((await offUpd(U.ownerB, OFF_A1)).rows.length, 0, "agency B owner: agency A's office -> 0 rows");
const moveOffice = await as(U.adminA, () => tryQ(`update public.offices set agency_id = $2 where id = $1 returning id`, [OFF_A2, B]));
ok(moveOffice.err?.code === "42501" || moveOffice.rows.length === 0, "admin: can't move an office into agency B", moveOffice.err?.message);
const custA_settings = JSON.stringify([{ id: "team_lead", name: "Team Lead", permissions: { view_agency_dash: true, manage_coaching: false, manage_settings: true } }]);
await db.exec(`update public.agencies set custom_roles = '${custA_settings}'::jsonb where id = '${A}'`);
eq((await offUpd(U.leadA, OFF_A1)).rows.length, 1, "custom role granted manage_settings: Branch Settings save");
await db.exec(`update public.agencies set custom_roles = '${custA}'::jsonb where id = '${A}'`);
eq((await offUpd(U.leadA, OFF_A1)).rows.length, 0, "...and 0 rows once manage_settings is revoked");
ok(!!(await as(U.adminA, () => tryQ(`insert into public.offices(agency_id, name) values ($1, 'Admin add') returning id`, [A]))).err, "admin: adding a location is still owner-only (unchanged)");

const fbUpd = (uid: string, id: string) => as(uid, () => tryQ(`update public.feedback set status = 'planned' where id = $1 returning id`, [id]));
eq((await fbUpd(U.ownerA, FB_B)).rows.length, 0, "agency A owner: agency B's post status -> 0 rows");
eq((await fbUpd(U.ownerA, FB_A)).rows.length, 0, "agency A owner: own agency's post status -> 0 rows (Centravity triages)");
eq((await fbUpd(U.adminA, FB_A)).rows.length, 0, "admin: 0 rows");
eq((await fbUpd(U.producerA, FB_A)).rows.length, 0, "author: can't change their own post's status");
eq((await fbUpd(U.godmode, FB_B)).rows.length, 1, "godmode admin: sets status");
eq((await q1(`select status from public.feedback where id = $1`, [FB_B])).status, "planned", "...persisted");
eq((await as(U.producerA, () => tryQ(`select count(*)::int n from public.feedback`))).rows[0].n, 2, "Community Board still reads every agency's posts");
eq((await as(U.producerA, () => tryQ(`insert into public.feedback(user_id, type, title, description) values ($1, 'feature', 't', 'd') returning id`, [U.producerA]))).rows.length, 1, "posting your own request still works");
ok(!!(await as(U.producerA, () => tryQ(`insert into public.feedback(user_id, type, title, description) values ($1, 'feature', 't', 'd') returning id`, [U.producerB]))).err, "posting as someone else is refused");
eq((await as(U.godmode, () => tryQ(`select public.is_godmode_admin() g`))).rows[0].g, true, "FeedbackTab's is_godmode_admin() check: true for godmode");
eq((await as(U.ownerA, () => tryQ(`select public.is_godmode_admin() g`))).rows[0].g, false, "...false for an agency owner (status dropdown hidden)");

console.log("\n(4) Authorized deletes inside agency A");
const del = (uid: string, ids: string[], table = "policies") => as(uid, () => tryQ(`delete from public.${table} where id = any($1::uuid[]) returning id`, [ids]));
eq((await del(U.producerA, [POLS.pA1])).rows.length, 1, "producer deletes their own logged policy");
eq((await del(U.producerA, [POLS.p2A1])).rows.length, 0, "producer can't delete a teammate's policy");
eq((await del(U.managerA, [POLS.p2A1])).rows.length, 1, "manager deletes a producer's policy");
eq((await del(U.adminA, [POLS.p2A2, POLS.p2A3])).rows.length, 2, "admin bulk-deletes 2 policies (Data Ledger .in('id', ids))");
eq((await del(U.leadA, [POLS.p2A4])).rows.length, 1, "custom role with view_agency_dash deletes a teammate's policy");
eq((await del(U.bookkeeperA, [POLS.bkA1, POLS.mA1])).rows.length, 0, "bookkeeper deletes nothing (not even own rows)");
eq((await del(U.archivedAdminA, [POLS.mA1])).rows.length, 0, "archived admin deletes nothing");
eq((await del(U.ownerA, [POLS.mA1])).rows.length, 1, "owner deletes a manager's policy");
eq((await del(U.managerB, [POLS.pB2])).rows.length, 0, "agency B manager with view_agency_dash=false can't delete a producer's policy");
eq((await del(U.managerB, [POLS.mB1])).rows.length, 1, "  ...but can delete their own");
eq((await del(U.producerA, [POLS.act_pA1], "activities")).rows.length, 1, "activities: producer deletes own");
eq((await del(U.producerA, [POLS.act_p2A1], "activities")).rows.length, 0, "activities: producer can't delete a teammate's");
eq((await del(U.managerA, [POLS.act_p2A1], "activities")).rows.length, 1, "activities: manager deletes a producer's");
const rb = await as(U.producerA, async () => {
  const pol = await tryQ(`insert into public.policies(agency_id, user_id, product_line, status, premium_amount, payment_cycle) values ($1, $2, 'Life', 'quoted', 500, 'monthly') returning id`, [A, U.producerA]);
  const act = await tryQ(`insert into public.activities(agency_id, user_id, activity_type) values ($1, $2, 'quote') returning id`, [A, U.producerA]);
  const d1 = await tryQ(`delete from public.policies where id = $1 returning id`, [pol.rows[0]?.id]);
  const d2 = await tryQ(`delete from public.activities where id = $1 returning id`, [act.rows[0]?.id]);
  return [pol.err, act.err, d1.rows.length, d2.rows.length];
});
eq(rb, [null, null, 1, 1], "Log Activity rollback: producer inserts then deletes their own policy + activity");

// ===================================================================================================
console.log("\nOnboarding baseline year-gate");
eq((await profileOf(U.producerA)).starting_ytd_year, 2026, "backfill: producer created Aug 2026 with a baseline -> 2026");
eq((await profileOf(U.producer2A)).starting_ytd_year, 2026, "backfill: created 2027-01-01 05:00Z = Dec 31 2026 in America/Los_Angeles -> 2026 (agency timezone)");
eq((await profileOf(U.managerA)).starting_ytd_year, null, "backfill: no baseline -> stays null");
ok(!(await upd(U.ownerA, U.producerA, "starting_ytd_auto_apps = 125")).err, "owner corrects producerA's baseline in Manage Historical Data");
eq((await profileOf(U.producerA)).starting_ytd_year, 2026, "  ...a correction keeps the baseline's year (2026), it never rolls forward");
ok(!(await tryQ(`update public.profiles set starting_ytd_year = 2027 where id = $1`, [U.producer2A])).err, "an explicit year write is respected");
eq((await profileOf(U.producer2A)).starting_ytd_year, 2027, "  ...2027");
await db.exec(`update public.profiles set starting_ytd_year = 2026 where id = '${U.producer2A}'`);

const team = (await db.query<any>(`select id, office_id, created_at::text, starting_ytd_year, starting_ytd_auto_apps, starting_ytd_auto_premium, starting_ytd_fire_apps, starting_ytd_fire_premium,
  starting_ytd_life_apps, starting_ytd_life_premium::float8 starting_ytd_life_premium, starting_ytd_health_apps, starting_ytd_health_premium from public.profiles where agency_id = $1`, [A])).rows
  .map((m: any) => ({ ...m, starting_ytd_auto_premium: Number(m.starting_ytd_auto_premium) }));
const pARow = team.find((m: any) => m.id === U.producerA);
eq([yb.memberYtdBaseline(pARow, 2026).autoApps, yb.memberYtdBaseline(pARow, 2026).lifePremium], [125, 6000], "memberYtdBaseline(2026): producerA's catch-up counts in 2026");
eq(yb.memberYtdBaseline(pARow, 2027), yb.EMPTY_YTD_BASELINE, "memberYtdBaseline(2027): all zeros on Jan 1 2027");
eq([yb.sumYtdBaselines(team, 2026).autoApps, yb.sumYtdBaselines(team, 2026).lifeApps, yb.sumYtdBaselines(team, 2027).autoApps], [155, 5, 0], "sumYtdBaselines: 2026 = 125 + 30 Auto apps / 4 + 1 Life apps; 2027 = 0");
eq(yb.memberYtdBaseline({ created_at: "2026-08-10T18:00:00Z", starting_ytd_auto_apps: 7 }, 2026).autoApps, 7, "pre-migration row (no starting_ytd_year): falls back to created_at year");
eq(yb.memberYtdBaseline({ created_at: "2026-08-10T18:00:00Z", starting_ytd_auto_apps: 7 }, 2027).autoApps, 0, "  ...and still doesn't leak into 2027");
const cfg = aec.normalizeAec2Config({ benchmarks: { auto_production: { min: 0, max: 500 } } });
const card = (year: number, today: Date) => aec.buildOfficeAec2Scorecards({
  year, today, offices: [{ id: OFF_A1, name: "A North", aec_v2_config: cfg }, { id: OFF_A2, name: "A South", aec_v2_config: cfg }], team,
  policies: [{ id: "x1", office_id: OFF_A1, product_line: "Auto", status: "bound", premium_amount: 1, bound_at: `${year}-01-15T12:00:00` }],
  lifeCreditPolicies: [], getParentLine: (l: string) => l, ipsTotals: {},
})[0];
const c26 = card(2026, new Date(2026, 11, 1, 12)), c27 = card(2027, new Date(2027, 0, 20, 12));
eq([c26.metrics.ytd.auto_production, c26.metrics.ytd.life_premium_credits], [126, 6000], "AEC scorecard 2026 (A North): 1 logged Auto app + 125 baseline; Life credits include the 6000 baseline");
eq([c27.metrics.ytd.auto_production, c27.metrics.ytd.life_premium_credits, c27.metrics.ytd.net_paid_life_policies], [1, 0, 0], "AEC scorecard Jan 20 2027 (A North): only the 1 real 2027 app - no 2026 baseline in apps, Life credits or paid Life count");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
