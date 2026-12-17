// Phase 15 (verify:phase15): Scheduled IPS Appointments, Google Review Asks reporting, Commissions Issued vs Pending.
// Replays migration 20261217030000 twice in PGlite on a production-shaped schema whose RLS helpers are lifted
// verbatim from their live migrations, drives ips_appointments / policies as real `authenticated` users (cross-agency,
// producer vs manager, bookkeeper, Life custom role, public demo viewer, service role), then checks the pure utils the
// UI and the eod_brief Edge Function run: IPS ranking (By Date Booked vs By Appt Date), Ledger groupings, the EOD
// payload + templates, and the Commissions statement against calculateCommission across every status transition.
import { register } from "node:module";
import { PGlite } from "@electric-sql/pglite";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

process.env.TZ = "America/Los_Angeles";
register(
  "data:text/javascript," +
    encodeURIComponent(
      `export async function resolve(s, c, next) { try { return await next(s, c); } catch (e) { if (s.startsWith(".") && !s.endsWith(".ts")) return next(s + ".ts", c); throw e; } }`
    )
);
const APP = path.resolve(fileURLToPath(import.meta.url), "../../..");
const src = (f: string) => fs.readFileSync(`${APP}/${f}`, "utf8");
const appt = await import(`${APP}/utils/ipsAppointments.ts`);
const ra = await import(`${APP}/utils/reviewAsks.ts`);
const ps = await import(`${APP}/utils/policyStatus.ts`);
const cs = await import(`${APP}/utils/commissionStatement.ts`);
const cm = await import(`${APP}/utils/commissionMath.ts`);
const pl = await import(`${APP}/utils/productLines.ts`);
const eod = await import(`${APP}/supabase/functions/eod_brief/brief.ts`);
type IpsAppointment = { id: string; agency_id: string; producer_id: string; location_id: string | null; prospect_name: string; appointment_date: string; created_at: string; created_by: string | null };

let pass = 0, fail = 0;
const ok = (cond: boolean, label: string, extra = "") => {
  if (cond) pass++; else fail++;
  console.log(`${cond ? "  PASS" : "  FAIL"}  ${label}${extra ? `  (${extra})` : ""}`);
};
const eq = (a: unknown, b: unknown, label: string) => {
  const A = JSON.stringify(a), B = JSON.stringify(b);
  ok(A === B, label, A === B ? "" : `got ${A}, want ${B}`);
};
const near = (a: number, b: number, label: string) => ok(Math.abs(a - b) < 0.005, label, `got ${a}, want ${b}`);

// Live helper definitions, copied out of the migrations that own them (so this suite tracks any change to them).
const fnFrom = (file: string, name: string) => {
  const s = src(`supabase/migrations/${file}`);
  const all = [...s.matchAll(new RegExp(`create or replace function public\\.${name}\\(.*?\\n\\$\\$;`, "gs"))];
  if (!all.length) throw new Error(`${name} not found in ${file}`);
  return all[all.length - 1][0];
};
const HELPERS = [
  fnFrom("20261201020000_harden_multitenant_rls.sql", "current_profile_agency_id"),
  fnFrom("20261201020000_harden_multitenant_rls.sql", "user_is_active_member"),
  fnFrom("20261201020000_harden_multitenant_rls.sql", "user_can_view_agency_rows"),
  fnFrom("20261201020000_harden_multitenant_rls.sql", "user_can_delete_agency_row"),
  fnFrom("20261203000000_remove_vul_from_ips.sql", "ips_account_refs_valid"),
  fnFrom("20261217010000_public_signup_waitlist_and_demo.sql", "is_public_demo_viewer"),
  fnFrom("20261217010000_public_signup_waitlist_and_demo.sql", "guard_public_demo_viewer_writes"),
].join("\n");
const M = src("supabase/migrations/20261217030000_ips_appointments_and_policy_status.sql");

// Evergreen demo agency (real ids - the seed joins on them) + two customer-shaped tenants.
const DEMO = "a523642c-4a0a-479a-b2eb-e37864b9626f", STOOPS = "50000000-0000-0000-0000-000000000002", NOIPS = "52000000-0000-0000-0000-000000000003";
const DEMO_OFFICE = "c210c846-075c-46eb-8560-c16726bd6804", DEMO_OFFICE2 = "c210c846-0000-0000-0000-000000000002", STOOPS_OFFICE = "5f000000-0000-0000-0000-000000000001";
const U = {
  morgan: "a173fbf0-3fc8-4407-9a0a-6688fbc15f5f",
  jordan: "30148508-8582-4a15-bb37-ebe7ebe33eff",
  graysen: "583a0466-7907-4c26-9575-9b4790d9a60d",
  alex: "126b8dac-b76b-43c6-9464-21f33c98a145",
  stormy: "a55707ab-da71-4eb8-a8e6-1baf3d44223d",
  frank: "f4a00000-0000-0000-0000-000000000001",
  lifeSpec: "f4a00000-0000-0000-0000-000000000002",
  archived: "f4a00000-0000-0000-0000-000000000003",
  viewer: "affbeaf3-64d0-41df-84fd-ab672a800465",
  stoopsOwner: "5a000000-0000-0000-0000-000000000001",
  stoopsProducer: "5a000000-0000-0000-0000-000000000002",
  noIpsOwner: "5c000000-0000-0000-0000-000000000001",
};
const P = {
  gray: "e1000000-0000-0000-0000-000000000001",
  alexByGray: "e1000000-0000-0000-0000-000000000002",
  stormy: "e1000000-0000-0000-0000-000000000003",
  life: "e1000000-0000-0000-0000-000000000004",
  stoops: "e1000000-0000-0000-0000-000000000005",
};

// ===================================================================================================
console.log("\nMigration 20261217030000 (PGlite, production-shaped schema)");
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated; create role service_role bypassrls;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid
  $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;
  create table auth.users(id uuid primary key);

  create table public.agencies(id uuid primary key, name text, ips_enabled boolean not null default false, custom_roles jsonb default '[]',
    stealth_mode_active boolean default false, owner_visible_on_leaderboards boolean default false);
  create table public.offices(id uuid primary key, agency_id uuid not null references public.agencies(id), name text);
  create table public.profiles(id uuid primary key, agency_id uuid not null references public.agencies(id), first_name text, last_name text,
    role text not null, office_id uuid, is_archived boolean default false);
  create table public.policies(id uuid primary key default gen_random_uuid(), agency_id uuid not null references public.agencies(id), user_id uuid,
    logged_by uuid, office_id uuid, product_line text, status text not null, premium_amount numeric, is_renewal boolean default false,
    bound_at timestamptz, issued_at timestamptz, logged_at timestamptz default now());
  create table public.public_demo_viewers(user_id uuid primary key references auth.users(id) on delete cascade,
    agency_id uuid not null references public.agencies(id) on delete cascade, created_at timestamptz not null default now(),
    constraint public_demo_viewers_demo_agency_only check (agency_id = '${DEMO}'::uuid));

  ${HELPERS}

  -- Supabase grants every new public table to anon/authenticated by default (RLS is the boundary).
  grant usage on schema public to anon, authenticated, service_role;
  grant all on all tables in schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  grant execute on all functions in schema public to anon, authenticated, service_role;

  alter table public.profiles enable row level security;
  create policy profiles_read on public.profiles for select to authenticated using (agency_id = public.current_profile_agency_id());
  alter table public.offices enable row level security;
  create policy offices_read on public.offices for select to authenticated using (agency_id = public.current_profile_agency_id());
  alter table public.agencies enable row level security;
  create policy agencies_read on public.agencies for select to authenticated using (id = public.current_profile_agency_id());
  alter table public.public_demo_viewers enable row level security;
  -- Live policies RLS: any active member may read / update agency policies (policies_update_agency_member).
  alter table public.policies enable row level security;
  create policy policies_select on public.policies for select to authenticated using (agency_id = public.current_profile_agency_id() and public.user_is_active_member(agency_id));
  create policy policies_update_agency_member on public.policies for update to authenticated
    using (agency_id = public.current_profile_agency_id() and public.user_is_active_member(agency_id))
    with check (agency_id = public.current_profile_agency_id() and public.user_is_active_member(agency_id));
  create policy public_demo_viewer_no_update on public.policies as restrictive for update to authenticated
    using (not (select public.is_public_demo_viewer())) with check (not (select public.is_public_demo_viewer()));
  create trigger zz_public_demo_viewer_guard before insert or update or delete on public.policies
    for each statement execute function public.guard_public_demo_viewer_writes();

  insert into auth.users(id) values ${Object.values(U).map((id) => `('${id}')`).join(", ")};
  insert into public.agencies(id, name, ips_enabled, custom_roles) values
    ('${DEMO}', 'Evergreen Demo Agency', true, '[{"id":"life_specialist","permissions":{"view_life_module":true}}]'),
    ('${STOOPS}', 'Stoops Insurance', true, '[]'), ('${NOIPS}', 'No IPS Agency', false, '[]');
  insert into public.offices(id, agency_id, name) values ('${DEMO_OFFICE}', '${DEMO}', 'Evergreen HQ'), ('${DEMO_OFFICE2}', '${DEMO}', 'Evergreen East'),
    ('${STOOPS_OFFICE}', '${STOOPS}', 'Stoops Main');
  insert into public.profiles(id, agency_id, first_name, last_name, role, office_id, is_archived) values
    ('${U.morgan}', '${DEMO}', 'Morgan', 'Ellis', 'owner', '${DEMO_OFFICE}', false),
    ('${U.jordan}', '${DEMO}', 'Jordan', 'Price', 'manager', '${DEMO_OFFICE}', false),
    ('${U.graysen}', '${DEMO}', 'Graysen', 'Denlinger', 'producer', '${DEMO_OFFICE}', false),
    ('${U.alex}', '${DEMO}', 'Alex', 'Baklamov', 'producer', '${DEMO_OFFICE}', false),
    ('${U.stormy}', '${DEMO}', 'Stormy', 'Monroe', 'producer', '${DEMO_OFFICE2}', false),
    ('${U.frank}', '${DEMO}', 'Frank', 'Little', 'bookkeeper', '${DEMO_OFFICE}', false),
    ('${U.lifeSpec}', '${DEMO}', 'Lena', 'Life', 'life_specialist', '${DEMO_OFFICE}', false),
    ('${U.archived}', '${DEMO}', 'Old', 'Timer', 'manager', '${DEMO_OFFICE}', true),
    ('${U.viewer}', '${DEMO}', 'Demo', 'Viewer', 'manager', '${DEMO_OFFICE}', false),
    ('${U.stoopsOwner}', '${STOOPS}', 'Stoops', 'Owner', 'owner', '${STOOPS_OFFICE}', false),
    ('${U.stoopsProducer}', '${STOOPS}', 'Stoops', 'Producer', 'producer', '${STOOPS_OFFICE}', false),
    ('${U.noIpsOwner}', '${NOIPS}', 'NoIps', 'Owner', 'owner', null, false);
  insert into public.public_demo_viewers(user_id, agency_id) values ('${U.viewer}', '${DEMO}');
  insert into public.policies(id, agency_id, user_id, logged_by, product_line, status, premium_amount, bound_at) values
    ('${P.gray}', '${DEMO}', '${U.graysen}', '${U.graysen}', 'Auto', 'bound', 1200, '2026-12-08 10:00-08'),
    ('${P.alexByGray}', '${DEMO}', '${U.alex}', '${U.graysen}', 'Fire', 'bound', 900, '2026-12-09 10:00-08'),
    ('${P.stormy}', '${DEMO}', '${U.stormy}', '${U.stormy}', 'Auto', 'bound', 700, '2026-12-10 10:00-08'),
    ('${P.life}', '${DEMO}', '${U.alex}', '${U.alex}', 'Term Life', 'bound', 600, '2026-12-11 10:00-08'),
    ('${P.stoops}', '${STOOPS}', '${U.stoopsProducer}', '${U.stoopsProducer}', 'Auto', 'bound', 1500, '2026-12-11 10:00-08');
`);

const snapshot = async () => (await db.query<{ s: string }>(`
  select string_agg(x, E'\\n' order by x) s from (
    select 'con '||conrelid::regclass||'.'||conname||' '||pg_get_constraintdef(oid) x from pg_constraint where connamespace='public'::regnamespace
    union all select 'pol '||tablename||'.'||policyname||' '||cmd||' '||permissive||' '||coalesce(qual,'')||' '||coalesce(with_check,'') from pg_policies where schemaname='public'
    union all select 'col '||table_name||'.'||column_name||' '||data_type||' '||is_nullable||' '||coalesce(column_default,'') from information_schema.columns where table_schema='public'
    union all select 'trg '||tgname||' '||pg_get_triggerdef(oid) from pg_trigger where not tgisinternal
    union all select 'idx '||indexname||' '||indexdef from pg_indexes where schemaname='public'
    union all select 'fn '||p.proname||'('||pg_get_function_identity_arguments(p.oid)||') '||md5(p.prosrc) from pg_proc p where p.pronamespace='public'::regnamespace) t`)).rows[0].s;
const n = async (sql: string, params: unknown[] = []) => Number((await db.query<{ n: number }>(sql, params)).rows[0].n);

let applied = true;
try {
  await db.exec("begin;\n" + M + "\ncommit;");
} catch (e) {
  applied = false;
  console.log("    migration error:", (e as Error).message);
  await db.exec("rollback");
}
ok(applied, "migration applies cleanly");
const snap1 = await snapshot();
await db.exec("begin;\n" + M + "\ncommit;");
ok(snap1 === (await snapshot()), "replays (idempotent): schema, policies, triggers, indexes and functions identical after a 2nd pass");
eq(await n(`select count(*)::int n from public.ips_appointments where agency_id = '${DEMO}'`), 15, "2nd pass doesn't duplicate the Evergreen seed (still 15 rows)");
eq((await db.query<{ c: string }>(`select string_agg(column_name, ',' order by ordinal_position) c from information_schema.columns where table_name = 'ips_appointments'`)).rows[0].c,
  "id,agency_id,producer_id,location_id,prospect_name,appointment_date,created_at,created_by", "ips_appointments has exactly the requested columns");
eq((await db.query<{ r: boolean }>(`select relrowsecurity r from pg_class where relname = 'ips_appointments'`)).rows[0].r, true, "RLS enabled on ips_appointments");

async function as(role: "anon" | "authenticated" | "service_role", uid: string | null, sql: string, params: unknown[] = []): Promise<unknown> {
  await db.exec("begin");
  try {
    await db.exec(`set local role ${role}; select set_config('request.jwt.claim.sub', '${uid ?? ""}', true); select set_config('request.jwt.claims', '${uid ? JSON.stringify({ sub: uid, role }) : ""}', true);`);
    const r = await db.query<Record<string, unknown>>(sql, params);
    await db.exec("commit");
    return r.rows[0] ? Object.values(r.rows[0])[0] : r.affectedRows;
  } catch (e) {
    await db.exec("rollback");
    const err = e as { code?: string; message?: string };
    const tag = /DEMO_READ_ONLY/.test(err.message || "") ? ":DEMO_READ_ONLY" : /POLICY_STATUS_FORBIDDEN/.test(err.message || "") ? ":POLICY_STATUS_FORBIDDEN" : "";
    return `E:${err.code}${tag}`;
  }
}
const ins = (agency: string, producer: string, createdBy: string | null, office: string | null, name = "Test Prospect", day = "2026-12-20") =>
  `insert into public.ips_appointments(agency_id, producer_id, created_by, location_id, prospect_name, appointment_date) values ('${agency}', '${producer}', ${createdBy ? `'${createdBy}'` : "default"}, ${office ? `'${office}'` : "null"}, '${name.replace(/'/g, "''")}', '${day}')`;

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 1: Evergreen-only seed");
eq([await n(`select count(*)::int n from public.ips_appointments where agency_id = '${STOOPS}'`), await n(`select count(*)::int n from public.ips_appointments where agency_id = '${NOIPS}'`)],
  [0, 0], "no other agency gets a single seeded row");
eq(await n(`select count(distinct producer_id)::int n from public.ips_appointments where agency_id = '${DEMO}'`), 5, "seed spreads across Jordan, Graysen, Alex, Stormy and Morgan");
eq(await n(`select count(*)::int n from public.ips_appointments where agency_id = '${DEMO}' and (location_id is distinct from '${DEMO_OFFICE}' and location_id is distinct from '${DEMO_OFFICE2}')`), 0,
  "every seeded row is filed under the producer's own Evergreen office");
eq((await db.query<{ c: string }>(`select created_by::text c from public.ips_appointments where prospect_name = 'Samantha Lowery'`)).rows[0].c, U.jordan,
  "a manager-booked seed row keeps created_by = the manager (Samantha Lowery booked by Jordan for Alex)");
const seedRows = (await db.query<IpsAppointment>(`select id::text, agency_id::text, producer_id::text, location_id::text, prospect_name, to_char(appointment_date, 'YYYY-MM-DD') appointment_date,
  to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') created_at, created_by::text from public.ips_appointments where agency_id = '${DEMO}'`)).rows;
await db.exec(`begin; delete from public.ips_appointments where agency_id = '${DEMO}'; update public.agencies set ips_enabled = false where id = '${DEMO}';`);
await db.exec(M);
const seededWhenOff = await n(`select count(*)::int n from public.ips_appointments where agency_id = '${DEMO}'`);
await db.exec(`rollback;`);
eq(seededWhenOff, 0, "seed is skipped entirely when IPS is disabled for Evergreen");
eq(await n(`select count(*)::int n from public.ips_appointments where agency_id = '${DEMO}'`), 15, "(rolled back: Evergreen back to its 15 seeded rows)");

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 2: ips_appointments RLS");
await db.exec(`insert into public.ips_appointments(agency_id, producer_id, location_id, prospect_name, appointment_date, created_by)
  values ('${STOOPS}', '${U.stoopsProducer}', '${STOOPS_OFFICE}', 'Stoops Customer Prospect', '2026-12-18', '${U.stoopsProducer}')`);
const countAs = (uid: string) => as("authenticated", uid, `select count(*)::int from public.ips_appointments`);
eq([await countAs(U.jordan), await countAs(U.graysen), await countAs(U.viewer), await countAs(U.stoopsOwner), await countAs(U.noIpsOwner)], [15, 15, 15, 1, 0],
  "SELECT: every agency member sees only their own agency's rows (Evergreen 15, Stoops 1, other agency 0)");
eq(await countAs(U.archived), 0, "SELECT: an archived member sees nothing");
eq(await as("anon", null, `select count(*) from public.ips_appointments`), "E:42501", "anon has no access at all");

eq(await as("authenticated", U.graysen, ins(DEMO, U.graysen, U.graysen, DEMO_OFFICE)), 1, "producer books their own appointment");
eq(await as("authenticated", U.graysen, ins(DEMO, U.graysen, null, DEMO_OFFICE, "Default Creator")), 1, "created_by defaults to auth.uid()");
eq(await as("authenticated", U.graysen, ins(DEMO, U.alex, U.graysen, DEMO_OFFICE)), "E:42501", "producer can't book for a teammate");
eq(await as("authenticated", U.jordan, ins(DEMO, U.alex, U.jordan, DEMO_OFFICE2)), 1, "manager books for a teammate");
eq(await as("authenticated", U.morgan, ins(DEMO, U.stormy, U.morgan, null)), 1, "owner books for a teammate (no location is allowed)");
eq(await as("authenticated", U.graysen, ins(DEMO, U.graysen, U.jordan, DEMO_OFFICE)), "E:42501", "created_by can't be spoofed");
eq(await as("authenticated", U.graysen, ins(STOOPS, U.graysen, U.graysen, null)), "E:42501", "cross-agency insert (other agency_id) blocked");
eq(await as("authenticated", U.jordan, ins(DEMO, U.stoopsProducer, U.jordan, null)), "E:42501", "manager can't credit another agency's producer");
eq(await as("authenticated", U.jordan, ins(DEMO, U.alex, U.jordan, STOOPS_OFFICE)), "E:42501", "manager can't file under another agency's location");
eq(await as("authenticated", U.frank, ins(DEMO, U.frank, U.frank, DEMO_OFFICE)), "E:42501", "bookkeeper can't book");
eq(await as("authenticated", U.archived, ins(DEMO, U.archived, U.archived, DEMO_OFFICE)), "E:42501", "archived member can't book");
eq([await as("authenticated", U.graysen, ins(DEMO, U.graysen, U.graysen, null, "  ")), await as("authenticated", U.graysen, ins(DEMO, U.graysen, U.graysen, null, " Padded "))],
  ["E:23514", "E:23514"], "prospect name must be non-blank and already trimmed (DB check)");
eq(await as("authenticated", U.graysen, ins(DEMO, U.graysen, U.graysen, null, "x".repeat(121))), "E:23514", "prospect name capped at 120 chars");

eq(await as("authenticated", U.noIpsOwner, ins(NOIPS, U.noIpsOwner, U.noIpsOwner, null)), "E:42501", "IPS gating: an agency without IPS can't book");
await db.exec(`update public.agencies set ips_enabled = false where id = '${DEMO}'`);
eq([await as("authenticated", U.jordan, ins(DEMO, U.jordan, U.jordan, DEMO_OFFICE)), await countAs(U.jordan)], ["E:42501", 19],
  "IPS gating: switching IPS off blocks new bookings but keeps history readable");
await db.exec(`update public.agencies set ips_enabled = true where id = '${DEMO}'`);

const idOf = async (name: string) => (await db.query<{ id: string }>(`select id::text from public.ips_appointments where prospect_name = $1 limit 1`, [name])).rows[0].id;
const kessler = await idOf("Tom Kessler"), raman = await idOf("Dr. Priya Raman"), stoopsRow = await idOf("Stoops Customer Prospect");
eq(await as("authenticated", U.graysen, `update public.ips_appointments set prospect_name = 'Renamed' where id = '${kessler}'`), 0, "producer can't edit a teammate's row (0 rows)");
eq(await as("authenticated", U.graysen, `update public.ips_appointments set producer_id = '${U.alex}' where id = '${raman}'`), "E:42501", "producer can't hand their row to a teammate");
eq(await as("authenticated", U.graysen, `update public.ips_appointments set appointment_date = '2026-12-12' where id = '${raman}'`), 1, "producer reschedules their own row");
eq(await as("authenticated", U.graysen, `delete from public.ips_appointments where id = '${kessler}'`), 0, "producer can't delete a teammate's row");
eq(await as("authenticated", U.stoopsOwner, `delete from public.ips_appointments where id = '${kessler}'`), 0, "another agency's owner can't delete Evergreen rows");
eq(await as("authenticated", U.jordan, `delete from public.ips_appointments where id = '${stoopsRow}'`), 0, "...nor can Evergreen's manager delete theirs");
eq(await as("authenticated", U.graysen, `delete from public.ips_appointments where prospect_name = 'Default Creator'`), 1, "producer deletes their own row");
eq(await as("authenticated", U.jordan, `delete from public.ips_appointments where id = '${kessler}'`), 1, "manager deletes any agency row");

eq(await as("authenticated", U.viewer, ins(DEMO, U.viewer, U.viewer, DEMO_OFFICE)), "E:42501:DEMO_READ_ONLY", "demo viewer: insert blocked (DEMO_READ_ONLY)");
eq(await as("authenticated", U.viewer, `update public.ips_appointments set prospect_name = 'Hacked'`), "E:42501:DEMO_READ_ONLY", "demo viewer: update blocked");
eq(await as("authenticated", U.viewer, `delete from public.ips_appointments`), "E:42501:DEMO_READ_ONLY", "demo viewer: delete blocked");
eq(await as("service_role", null, `select count(*)::int from public.ips_appointments where agency_id = '${DEMO}'`), 17, "service role sees everything (Evergreen 15 - 2 deleted + 4 booked = 17)");

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 3: policy status guard + closed_reason");
const setStatus = (id: string, status: string, extra = "") => `update public.policies set status = '${status}'${extra} where id = '${id}'`;
eq(await as("authenticated", U.graysen, setStatus(P.stormy, "issued", ", issued_at = now()")), "E:42501:POLICY_STATUS_FORBIDDEN", "producer can't issue a teammate's policy");
eq(await as("authenticated", U.graysen, `update public.policies set premium_amount = 710 where id = '${P.stormy}'`), 1, "non-status edits keep the existing agency-wide policy RLS (no regression)");
eq(await as("authenticated", U.graysen, setStatus(P.gray, "issued", ", issued_at = now()")), 1, "producer issues their own policy");
eq(await as("authenticated", U.graysen, setStatus(P.alexByGray, "not_taken", ", closed_reason = 'withdrawn'")), 1, "producer can close a policy they logged for a teammate (logged_by)");
eq(await as("authenticated", U.jordan, setStatus(P.stormy, "issued", ", issued_at = now()")), 1, "manager issues any agency policy");
eq(await as("authenticated", U.jordan, setStatus(P.stormy, "bound", ", issued_at = null")), 1, "manager reverts to pending");
eq(await as("authenticated", U.lifeSpec, setStatus(P.life, "issued", ", issued_at = now()")), 1, "Life custom role (view_life_module) keeps issuing Life policies");
eq(await as("authenticated", U.frank, setStatus(P.life, "bound", ", issued_at = null")), "E:42501:POLICY_STATUS_FORBIDDEN", "bookkeeper can't change status");
eq(await as("authenticated", U.archived, setStatus(P.life, "bound", ", issued_at = null")), 0, "archived member is filtered out by RLS");
eq(await as("authenticated", U.viewer, setStatus(P.life, "bound", ", issued_at = null")), "E:42501:DEMO_READ_ONLY", "demo viewer can't change status");
eq(await as("authenticated", U.stoopsOwner, setStatus(P.gray, "bound")), 0, "another agency's owner can't touch Evergreen policies");
eq(await as("authenticated", U.jordan, setStatus(P.stoops, "issued", ", issued_at = now()")), 0, "Evergreen manager can't touch Stoops policies");
eq(await as("service_role", null, setStatus(P.life, "bound", ", issued_at = null")), 1, "service role / cron (no auth.uid) is unaffected");
const reason = async (id: string) => (await db.query<{ r: string | null }>(`select closed_reason r from public.policies where id = $1`, [id])).rows[0].r;
eq(await reason(P.alexByGray), "withdrawn", "closed_reason stored with not_taken");
eq(await as("authenticated", U.jordan, setStatus(P.alexByGray, "bound")), 1, "manager reopens the withdrawn policy...");
eq(await reason(P.alexByGray), null, "...and closed_reason clears itself when the status leaves not_taken");
eq(await as("authenticated", U.jordan, `update public.policies set closed_reason = 'declined' where id = '${P.alexByGray}'`), 1, "closed_reason on a non-not_taken row is ignored...");
eq(await reason(P.alexByGray), null, "...(trigger clears it, so the check can never trip on stale UI)");
eq(await as("authenticated", U.jordan, setStatus(P.alexByGray, "not_taken", ", closed_reason = 'lost'")), "E:23514", "closed_reason accepts only withdrawn / declined");

// The exact payloads the app sends (utils/policyStatus.ts buildPolicyStatusUpdate via updatePolicyStatus).
const NOW = new Date("2026-12-17T14:00:00-08:00");
const applyUpdate = async (uid: string, id: string, newStatus: string, opts: Record<string, unknown> = {}) => {
  const existing = (await db.query<Record<string, string | null>>(`select status, bound_at::text, issued_at::text from public.policies where id = $1`, [id])).rows[0];
  const upd = ps.buildPolicyStatusUpdate(existing, newStatus, opts, NOW);
  const keys = Object.keys(upd);
  return as("authenticated", uid, `update public.policies set ${keys.map((k, i) => `${k} = $${i + 1}`).join(", ")} where id = '${id}'`, keys.map((k) => upd[k]));
};
eq(await applyUpdate(U.graysen, P.gray, "bound"), 1, "app payload: producer reverts own Issued -> Pending");
eq((await db.query<{ s: string; i: string | null }>(`select status s, issued_at i from public.policies where id = '${P.gray}'`)).rows[0], { s: "bound", i: null }, "...issued_at cleared");
eq(await applyUpdate(U.graysen, P.gray, "issued", { issuedOn: "2026-12-12" }), 1, "app payload: Issued with a picked date");
eq(new Date((await db.query<{ i: string }>(`select issued_at::text i from public.policies where id = '${P.gray}'`)).rows[0].i).getDate(), 12, "...issued_at lands on the picked local day");
eq(await applyUpdate(U.graysen, P.stormy, "not_taken", { closedReason: "declined" }), "E:42501:POLICY_STATUS_FORBIDDEN", "app payload: producer can't decline a teammate's policy");
eq(await applyUpdate(U.jordan, P.stormy, "not_taken", { closedReason: "declined" }), 1, "app payload: manager declines it");
eq(await reason(P.stormy), "declined", "...closed_reason = declined");

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 4: Scheduled IPS Appointments tile (ranking, By Date Booked vs By Appt Date)");
const roster = (await db.query<{ id: string; first_name: string; last_name: string; role: string; office_id: string | null; is_archived: boolean }>(
  `select id::text, first_name, last_name, role, office_id::text, is_archived from public.profiles where agency_id = '${DEMO}' and id <> '${U.viewer}'`)).rows;
const dec = { start: "2026-12-01", end: "2026-12-31" };
const booked = appt.filterIpsAppointments(seedRows, { basis: "booked", ...dec });
const byAppt = appt.filterIpsAppointments(seedRows, { basis: "appt", ...dec });
eq([booked.length, byAppt.length], [14, 13], "December: 14 by date booked, 13 by appointment date");
ok(!booked.some((a: IpsAppointment) => a.prospect_name === "Luis Ortega") && byAppt.some((a: IpsAppointment) => a.prospect_name === "Luis Ortega"),
  "booked Nov 24 for Dec 3 counts only under By Appt Date");
ok(booked.some((a: IpsAppointment) => a.prospect_name === "Brian Kowalski") && !byAppt.some((a: IpsAppointment) => a.prospect_name === "Brian Kowalski"),
  "booked in December for January counts only under By Date Booked");
const settings = { stealth_mode_active: false, owner_visible_on_leaderboards: false };
const rank = (rows: IpsAppointment[], viewer: { id: string; role: string }, s = settings, excludeIds: string[] = []) =>
  appt.rankIpsAppointments(rows, { roster, viewer, settings: s, excludeIds }).map((r: { name: string; count: number }) => `${r.name}:${r.count}`);
const jordanV = { id: U.jordan, role: "manager" };
eq(rank(booked, jordanV), ["Jordan Price:4", "Alex Baklamov:3", "Graysen Denlinger:3", "Stormy Monroe:3"], "By Date Booked ranking (owner hidden: owner_visible_on_leaderboards off)");
eq(rank(byAppt, jordanV), ["Graysen Denlinger:4", "Jordan Price:4", "Alex Baklamov:2", "Stormy Monroe:2"], "By Appt Date ranking differs (ties by name)");
eq(rank(booked, { id: U.morgan, role: "owner" }).includes("Morgan Ellis:1"), true, "the owner sees their own row");
eq(rank(booked, jordanV, { ...settings, owner_visible_on_leaderboards: true }).includes("Morgan Ellis:1"), true, "owner_visible_on_leaderboards on: owner ranked for everyone");
const stealth = appt.rankIpsAppointments(booked, { roster, viewer: { id: U.graysen, role: "producer" }, settings: { ...settings, stealth_mode_active: true } });
ok(stealth.every((r: { producerId: string; name: string; stealth: boolean }) => (r.producerId === U.graysen ? !r.stealth && r.name === "Graysen Denlinger" : r.stealth && !/Price|Baklamov|Monroe/.test(r.name))),
  "Stealth Mode: a producer sees only their own name, teammates anonymized");
eq(rank(booked, jordanV, { ...settings, stealth_mode_active: true })[0], "Jordan Price:4", "Stealth Mode: managers still see names");
const viewerRow = { ...seedRows[0], id: "v1", producer_id: U.viewer };
eq(rank([...booked, viewerRow], jordanV).some((r: string) => r.startsWith("Demo")), false, "demo viewer never ranks (off the roster)");
eq(appt.rankIpsAppointments([viewerRow], { roster: [...roster, { id: U.viewer, first_name: "Demo", last_name: "Viewer", role: "manager" }], viewer: jordanV, settings, excludeIds: [U.viewer] }).length, 0,
  "...nor when present on a roster but excluded by id");
eq(appt.filterIpsAppointments(seedRows, { basis: "booked", ...dec, officeId: DEMO_OFFICE2 }).length, 3, "office filter: Stormy's East office only");
eq(appt.sortIpsAppointments(byAppt, "appt")[0].appointment_date, "2026-12-30", "list sorts newest first by the active basis");
eq([appt.canDeleteIpsAppointment({ producer_id: U.alex }, U.graysen, false), appt.canDeleteIpsAppointment({ producer_id: U.graysen }, U.graysen, false), appt.canDeleteIpsAppointment({ producer_id: U.alex }, U.jordan, true)],
  [false, true, true], "delete button rule mirrors user_can_delete_agency_row");
eq([appt.resolveApptLocation("all", { office_id: DEMO_OFFICE }), appt.resolveApptLocation(DEMO_OFFICE2, { office_id: DEMO_OFFICE }), appt.resolveApptLocation(null, null)],
  [DEMO_OFFICE, DEMO_OFFICE2, null], "location: active Scoreboard office, else the credited producer's office");
eq(appt.normalizeProspectName("  Marcus   &  Elena  "), "Marcus & Elena", "prospect name trimmed / collapsed before insert (matches the DB check)");
eq(appt.apptBasisDate({ created_at: "2026-12-02T06:30:00Z", appointment_date: "2026-12-09" }, "booked"), "2026-12-01", "booked day is the LOCAL day (10:30pm PT Dec 1 stays Dec 1)");

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 5: Google Review Asks (Ledger groupings, Weekly Rank funnel, EOD email)");
const acts = [
  { id: "r1", activity_type: "review", user_id: U.jordan, office_id: DEMO_OFFICE, logged_at: "2026-12-14T09:00:00-08:00" },
  { id: "r2", activity_type: "review", user_id: U.jordan, office_id: DEMO_OFFICE, logged_at: "2026-12-15T09:00:00-08:00" },
  { id: "r3", activity_type: "review", user_id: U.graysen, office_id: DEMO_OFFICE, logged_at: "2026-12-16T09:00:00-08:00" },
  { id: "r4", activity_type: "review", user_id: U.stormy, office_id: DEMO_OFFICE2, logged_at: "2026-12-08T09:00:00-08:00" },
  { id: "r5", activity_type: "review", user_id: U.jordan, office_id: DEMO_OFFICE, logged_at: "2026-11-30T09:00:00-08:00" },
  { id: "p1", activity_type: "pivot", user_id: U.jordan, office_id: DEMO_OFFICE, logged_at: "2026-12-15T09:00:00-08:00" },
  { id: "t1", activity_type: "touchpoint", user_id: U.graysen, office_id: DEMO_OFFICE, logged_at: "2026-12-16T09:00:00-08:00" },
];
const names: Record<string, string> = Object.fromEntries(roster.map((m) => [m.id, `${m.first_name} ${m.last_name}`]));
const acc = { dateOf: (a: (typeof acts)[0]) => a.logged_at, producerOf: (a: (typeof acts)[0]) => a.user_id, officeOf: (a: (typeof acts)[0]) => a.office_id,
  producerName: (id: string) => names[id] || "Unknown", officeName: (id: string) => (id === DEMO_OFFICE ? "Evergreen HQ" : "Evergreen East") };
const reviews = acts.filter(ra.isReviewAsk);
const fmt = (g: { label: string; count: number }[]) => g.map((x) => `${x.label}:${x.count}`);
eq(reviews.length, 5, "Ledger Review Asks table lists only activity_type = 'review'");
eq(fmt(ra.groupCounts(reviews, "producer", acc)), ["Jordan Price:3", "Graysen Denlinger:1", "Stormy Monroe:1"], "Totals by Producer");
eq(fmt(ra.groupCounts(reviews, "week", acc)), ["Wk of Dec 14:3", "Wk of Dec 7:1", "Wk of Nov 30:1"], "Totals by Week (Monday start, newest first)");
eq(fmt(ra.groupCounts(reviews, "month", acc)), ["Dec 2026:4", "Nov 2026:1"], "Totals by Month");
eq(fmt(ra.groupCounts(reviews, "location", acc)), ["Evergreen HQ:4", "Evergreen East:1"], "Totals by Location");
const groupTotal = (by: "producer" | "week" | "month" | "location") => ra.groupCounts(reviews, by, acc).reduce((s: number, g: { count: number }) => s + g.count, 0);
ok(["producer", "week", "month", "location"].every((by) => groupTotal(by as "producer") === reviews.length), "every grouping sums to the same Review Ask total");
const apptAcc = { dateOf: (a: IpsAppointment) => appt.apptBasisDate(a, "booked"), producerOf: (a: IpsAppointment) => a.producer_id, officeOf: (a: IpsAppointment) => a.location_id,
  producerName: (id: string) => names[id] || "Unknown", officeName: (id: string) => id };
eq(fmt(ra.groupCounts(seedRows, "month", apptAcc)), ["Dec 2026:14", "Nov 2026:1"], "IPS appointments group by booked month in the Ledger (same helper)");
const wkStart = new Date("2026-12-14T00:00:00-08:00"), wkEnd = new Date("2026-12-20T23:59:59-08:00");
eq([ra.countReviewAsks(acts, { start: wkStart, end: wkEnd }), ra.countReviewAsks(acts, { userId: U.jordan, start: wkStart, end: wkEnd }), ra.countReviewAsks(acts, { officeId: DEMO_OFFICE2 })],
  [3, 2, 1], "countReviewAsks: week / producer / office scopes");

const page = src("app/dashboard/page.tsx"), weekly = src("components/WeeklyRankTab.tsx"), ledger = src("components/LedgerTab.tsx");
ok(/if \(isReviewAsk\(act\)\) wReviews\+\+/.test(page) && /if \(isReviewAsk\(act\)\) prevReviews\+\+/.test(page) && /wReviews, prevReviews \}/.test(page),
  "Weekly Rank memo counts wReviews / prevReviews with isReviewAsk");
ok(/key:\s*"wReviews",\s*label:\s*"Review Asks"/.test(weekly), "Weekly Rank: Review Asks is a column of the existing Activity Funnel tile");
ok(/\.in\('activity_type',\s*\[[^\]]*'review'/.test(page), "Ledger query fetches activity_type 'review'");
ok(/show\('review'\) && renderReviewsTable\(false\)/.test(ledger) && /show\('review'\) && renderReviewsTable\(true\)/.test(ledger), "Ledger renders Review Asks in both layouts");
ok(/ipsEnabled && show\('ips_appt'\) && renderIpsApptsTable\(false\)/.test(ledger) && /ipsEnabled && show\('ips_appt'\) && renderIpsApptsTable\(true\)/.test(ledger),
  "Ledger renders Scheduled IPS Appts only while IPS is enabled");
ok(/GroupedTotals rows=\{pivotActivities\}/.test(ledger) && /GroupedTotals rows=\{reviewActivities\}/.test(ledger) && /GroupedTotals rows=\{ipsAppts\}/.test(ledger),
  "Producer / Week / Month / Location totals on Pivots, Review Asks and IPS Appts");
ok(/!isReviewAsk\(a\)\)/.test(ledger), "review asks are no longer double-listed under Calls & Touches");

const members = [...roster, { id: U.viewer, first_name: "Demo", last_name: "Viewer" }, { id: "x1", first_name: "<b>Eve</b>", last_name: "&Co" }];
const day = [...acts.filter((a) => a.logged_at.startsWith("2026-12-16") || a.logged_at.startsWith("2026-12-15")),
  { activity_type: "review", user_id: U.viewer }, { activity_type: "review", user_id: "x1" }, { activity_type: "quote", user_id: U.alex }];
const summary = eod.summarizeEodDay({ activities: day, policies: [{ status: "bound", premium_amount: 500 }, { status: "quoted", premium_amount: 900 }], members, excludeUserIds: [U.viewer] });
eq([summary.totalReviewAsks, summary.reviewAsksByProducer.map((r: { name: string; count: number }) => `${r.name}:${r.count}`)],
  [3, ["<b>Eve</b> &Co:1", "Graysen Denlinger:1", "Jordan Price:1"]], "EOD payload: agency total + per-producer counts (demo viewer excluded)");
eq([summary.totalTouches, summary.totalQuotes, summary.totalBoundApps, summary.totalPremium], [1, 1, 1, 500], "EOD payload: existing totals unchanged");
const html = eod.renderEodHtml(summary, "Morgan"), text = eod.renderEodText(summary, "Morgan");
ok(/Google Review Asks/.test(html) && html.includes("Jordan Price") && !html.includes("<b>Eve</b>") && html.includes("&lt;b&gt;Eve&lt;/b&gt; &amp;Co"),
  "EOD HTML: Review Asks block with per-producer rows, names HTML-escaped");
ok(/Google Review Asks: 3/.test(text) && /Jordan Price: 1/.test(text), "EOD text template carries the same numbers");
ok(eod.hasEodActivity(eod.summarizeEodDay({ activities: [{ activity_type: "review", user_id: U.jordan }], policies: [], members })), "a review-ask-only day still sends the email");
const eodIndex = src("supabase/functions/eod_brief/index.ts");
ok(/from ["']\.\/brief\.ts["']/.test(eodIndex) && /summarizeEodDay\(/.test(eodIndex) && /renderEodHtml\(/.test(eodIndex) && /public_demo_viewers/.test(eodIndex),
  "eod_brief/index.ts sends the shared brief.ts payload and drops the demo viewer");

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 6: Commissions Issued vs Pending (statement == calculateCommission across transitions)");
const getParentLine = (line: string) => pl.resolveParentLine(line, []);
const MONTH = new Date(2026, 11, 2);
const G = U.graysen;
type Pol = { id: string; user_id: string; status: string; product_line: string; premium_amount: number; is_renewal?: boolean; issued_at?: string | null; bound_at?: string | null; logged_at?: string | null; logged_by?: string | null; closed_reason?: string | null };
let pols: Pol[] = [
  { id: "a", user_id: G, status: "issued", product_line: "Auto", premium_amount: 1000, bound_at: "2026-12-01T10:00:00-08:00", issued_at: "2026-12-05T10:00:00-08:00" },
  { id: "b", user_id: G, status: "bound", product_line: "Fire", premium_amount: 2000, bound_at: "2026-12-10T10:00:00-08:00" },
  { id: "c", user_id: G, status: "bound", product_line: "Auto", premium_amount: 500, bound_at: "2026-11-20T10:00:00-08:00" },
  { id: "d", user_id: G, status: "issued", product_line: "Auto", premium_amount: 800, bound_at: "2026-11-01T10:00:00-08:00", issued_at: "2026-11-28T10:00:00-08:00" },
  { id: "e", user_id: G, status: "bound", product_line: "Auto", premium_amount: 300, bound_at: "2026-08-01T10:00:00-07:00", logged_at: "2026-08-01T10:00:00-07:00" },
  { id: "f", user_id: U.alex, status: "issued", product_line: "Auto", premium_amount: 5000, issued_at: "2026-12-06T10:00:00-08:00" },
  { id: "g", user_id: G, status: "issued", product_line: "Auto", premium_amount: 1000, is_renewal: true, bound_at: "2026-12-02T10:00:00-08:00", issued_at: "2026-12-03T10:00:00-08:00" },
  { id: "h", user_id: G, status: "bound", product_line: "Term Life", premium_amount: 600, bound_at: "2026-12-12T10:00:00-08:00" },
];
const rules = { base_rates: { auto_nb: 10, fire_nb: 15, term_life_nb: 50 }, thresholds: {} };
const lockedRules = { ...rules, thresholds: { required_apps_to_unlock: 10 } };
const check = (label: string, r = rules, expect?: { issued: string[]; pending: string[] }) => {
  const engine = cm.calculateCommission({ policies: pols, commissionMonth: MONTH, userId: G, rules: r, manualBonusTotal: 0, getParentLine, asOf: NOW });
  const st = cs.buildCommissionStatement({ policies: pols, userId: G, month: MONTH, rates: engine.rates, getParentLine, isLocked: engine.isLocked, asOf: NOW });
  near(st.totals.issued.commission, engine.issuedComm, `${label}: Issued subtotal == calculateCommission.issuedComm (${engine.issuedComm.toFixed(2)})`);
  near(st.totals.pending.commission, engine.pipelineComm, `${label}: Pending subtotal == calculateCommission.pipelineComm (${engine.pipelineComm.toFixed(2)})`);
  eq([st.totals.pending.count, st.totals.pending.premium], [engine.pendingApps, engine.pendingPremium], `${label}: Pending count / premium == engine pendingApps / pendingPremium`);
  eq(st.totals.all.count, st.totals.issued.count + st.totals.pending.count, `${label}: All = Issued + Pending`);
  if (expect) eq({ issued: st.issued.map((x: { policy: Pol }) => x.policy.id).sort(), pending: st.pending.map((x: { policy: Pol }) => x.policy.id).sort() }, expect, `${label}: row membership`);
  return { engine, st };
};
const base = check("start", rules, { issued: ["a", "g"], pending: ["b", "c", "h"] });
eq([base.st.totals.issued.premium, base.st.totals.pending.premium], [2000, 3100], "subtotal premiums (renewal premium listed, paid $0)");
eq(cs.statementRowsFor(base.st, "all").map((x: { policy: Pol }) => x.policy.id), ["h", "b", "a", "g", "c"], "All view interleaves Issued + Pending by date (newest first)");
eq(base.st.issued.find((x: { policy: Pol }) => x.policy.id === "a")?.date, pols[0].issued_at, "Issued rows date on issued_at; Pending rows on bound_at");
const locked = check("locked month", lockedRules);
eq([locked.engine.isLocked, locked.st.totals.issued.commission, locked.st.totals.pending.commission > 0], [true, 0, true], "locked month: Issued pays $0, Pending still priced (pays on issue)");

const transition = (id: string, status: string, opts: Record<string, unknown> = {}) => {
  pols = pols.map((p) => (p.id === id ? ({ ...p, ...ps.buildPolicyStatusUpdate(p, status, opts, NOW) } as Pol) : p));
};
transition("b", "issued", { issuedOn: "2026-12-17" });
const t1 = check("Pending -> Issued (today)", rules, { issued: ["a", "b", "g"], pending: ["c", "h"] });
near(t1.engine.issuedComm - base.engine.issuedComm, 300, "issuing the $2,000 Fire policy adds exactly its $300 (15%) to issuedComm");
transition("a", "bound");
check("Revert to Pending", rules, { issued: ["b", "g"], pending: ["a", "c", "h"] });
eq(pols.find((p) => p.id === "a")?.bound_at, "2026-12-01T10:00:00-08:00", "revert keeps the original bound_at (production date never moves)");
transition("c", "not_taken", { closedReason: "withdrawn" });
check("Withdrawn", rules, { issued: ["b", "g"], pending: ["a", "h"] });
transition("h", "not_taken", { closedReason: "declined" });
check("Declined", rules, { issued: ["b", "g"], pending: ["a"] });
transition("a", "issued", { issuedOn: "2026-11-30" });
check("Issued with a past (November) date", rules, { issued: ["b", "g"], pending: [] });
ok(cm.isCommissionEligible(pols.find((p) => p.id === "a")!, new Date(2026, 10, 15)), "...it pays on November's statement instead");
eq([pols.find((p) => p.id === "c")?.closed_reason, pols.find((p) => p.id === "h")?.closed_reason, pols.find((p) => p.id === "c")?.issued_at], ["withdrawn", "declined", null],
  "Withdrawn / Declined stored as not_taken + closed_reason, issued_at null");
eq([ps.policyStatusToastLabel("not_taken", "withdrawn"), ps.policyStatusToastLabel("not_taken", "declined"), ps.policyStatusToastLabel("issued")], ["WITHDRAWN", "DECLINED", "ISSUED"], "toast labels");

const viewer = (id: string, role: string, is_archived = false) => ({ id, role, is_archived });
eq([
  ps.canEditPolicyStatus({ user_id: G }, viewer(G, "producer"), false),
  ps.canEditPolicyStatus({ user_id: U.alex }, viewer(G, "producer"), false),
  ps.canEditPolicyStatus({ user_id: U.alex, logged_by: G }, viewer(G, "producer"), false),
  ps.canEditPolicyStatus({ user_id: U.alex }, viewer(U.jordan, "manager"), true),
  ps.canEditPolicyStatus({ user_id: U.frank }, viewer(U.frank, "bookkeeper"), true),
  ps.canEditPolicyStatus({ user_id: U.archived }, viewer(U.archived, "manager", true), true),
], [true, false, true, true, false, false], "inline controls: own / teammate / logged-by / manager / bookkeeper / archived (mirrors the DB guard)");

const commission = src("components/CommissionTab.tsx");
ok(/updatePolicyStatus\(pol\.id, newStatus/.test(commission) && !/from\('policies'\)\s*\.update/.test(commission), "CommissionTab changes status only through the Pipeline's updatePolicyStatus");
ok(/isPublicDemoMode\(\)\) \{\s*notifyDemoBlocked\(\)/.test(commission), "CommissionTab: /demo short-circuits before any write");
ok(/updatePolicyStatus=\{updatePolicyStatus\} canManagePolicies=\{canManageAgencyRows\(profile, agencySettings\)\}/.test(page), "page passes the shared handler + manage rights to CommissionTab");
ok(/buildPolicyStatusUpdate\(existing, newStatus, statusOpts\)/.test(page), "updatePolicyStatus builds its payload with buildPolicyStatusUpdate");
ok(/fetchDashboardData\(/.test(page.slice(page.indexOf("const updatePolicyStatus"), page.indexOf("const updatePolicyStatus") + 4000)), "...and refetches the dashboard (Scoreboard, Commissions, Gameplan inputs) after a change");

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 7: IPS gating + demo guard in the UI");
const dash = src("components/DashboardTab.tsx"), modal = src("components/dashboard/ScheduledIpsApptModal.tsx"), ipsTab = src("components/IpsProductionTab.tsx");
ok(/openIpsApptModal && resolveIpsLicensing\(agencySettings\)\.enabled/.test(dash), "Scoreboard hot button renders only when IPS is enabled");
ok(/openIpsApptModal=\{ipsLicensing\.enabled \? openIpsApptModal : undefined\}/.test(page) && /isIpsApptModalOpen && profile && ipsLicensing\.enabled/.test(page), "page wires the modal only for IPS agencies");
const guardAt = modal.indexOf("notifyDemoBlocked()"), insertAt = modal.indexOf("await createIpsAppointment(");
ok(guardAt > 0 && insertAt > guardAt && /isPublicDemoMode\(\)/.test(modal), "modal: demo guard runs before the insert");
ok(/if \(isSubmitting \|\| !trimmed \|\| !appointmentDate\) return;/.test(modal) && /localDateKey\(new Date\(\)\)/.test(modal), "modal: prospect name + date required, date defaults to today");
ok(/licensing\.enabled && \(\s*<ScheduledIpsAppointmentsTile/.test(ipsTab), "IPS Production renders the tile only while IPS is enabled");

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
