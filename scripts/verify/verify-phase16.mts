// Phase 16 (verify:phase16): Roles & Permissions switches enforced in Postgres, split roster role tags, EOD demo skip.
// Builds a production-shaped schema in PGlite from the live helper migrations, proves the four audit gaps exist
// under the pre-20261218010000 definitions, replays 20261218010000 twice, then drives agencies / profiles /
// comp_plans / activities / policies / import_historical_ledger() as real `authenticated` users across Stoops-,
// Wagner- and lab-shaped tenants (owner, admin, manager, bookkeeper, custom roles, archived, demo viewer) and
// checks every DB helper against its UI twin in utils/roles.ts. Also covers rosterRoleSuffix() (Gameplan
// switcher) and eodSkipReason() (eod_brief).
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
const src = (f: string) => fs.readFileSync(`${APP}/${f}`, "utf8");
const roles = await import(`${APP}/utils/roles.ts`);
const eod = await import(`${APP}/supabase/functions/eod_brief/brief.ts`);

let pass = 0, fail = 0;
const ok = (cond: boolean, label: string, extra = "") => {
  if (cond) pass++; else fail++;
  console.log(`${cond ? "  PASS" : "  FAIL"}  ${label}${extra ? `  (${extra})` : ""}`);
};
const eq = (a: unknown, b: unknown, label: string) => {
  const A = JSON.stringify(a), B = JSON.stringify(b);
  ok(A === B, label, A === B ? "" : `got ${A}, want ${B}`);
};

const fnFrom = (file: string, name: string) => {
  const s = src(`supabase/migrations/${file}`);
  const all = [...s.matchAll(new RegExp(`create or replace function public\\.${name}\\(.*?\\n\\$\\$;`, "gs"))];
  if (!all.length) throw new Error(`${name} not found in ${file}`);
  return all[all.length - 1][0];
};
const HARDEN = "20261201020000_harden_multitenant_rls.sql";
const PEER = "20261204000000_peer_logging_pivots_and_print.sql";
const DEMO_MIG = "20261217010000_public_signup_waitlist_and_demo.sql";
const HELPERS = [
  fnFrom(HARDEN, "current_profile_agency_id"),
  fnFrom(HARDEN, "user_is_active_member"),
  fnFrom(HARDEN, "user_can_view_agency_rows"),
  fnFrom("20261201000000_add_ips_and_life_billing.sql", "user_is_agency_owner_admin"),
  fnFrom("20260926000000_add_coaching_insights_history.sql", "user_has_manage_coaching"),
  fnFrom("20261203010000_ips_revenue_commissions_roam.sql", "user_can_view_team_commissions"),
  fnFrom(PEER, "is_variable_universal_life"),
  fnFrom(DEMO_MIG, "is_public_demo_viewer"),
  fnFrom(DEMO_MIG, "guard_public_demo_viewer_writes"),
  fnFrom(HARDEN, "guard_agencies_sensitive_columns"),
  // Pre-20261218010000 definitions (replaced by the migration under test).
  fnFrom(HARDEN, "user_can_manage_agency_settings"),
  fnFrom(HARDEN, "guard_profiles_privileged_columns"),
  fnFrom(PEER, "guard_activity_attribution"),
].join("\n");
const COMP_SELECT = src("supabase/migrations/20261217020000_scope_comp_plans_select.sql");
const M = src("supabase/migrations/20261218010000_align_role_switch_permissions.sql");

const id = (prefix: string, n: number) => `${prefix}000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const STOOPS = id("a1", 1), WAGNER = id("a2", 1), LAB = id("a3", 1), DEMO = "a523642c-4a0a-479a-b2eb-e37864b9626f";
const U = {
  layne: id("b1", 1), keri: id("b1", 2), stoopsProducer: id("b1", 3), jeff: id("b1", 4),
  anna: id("b2", 1), cambrie: id("b2", 2), wagnerManager: id("b2", 3), wagnerProducer: id("b2", 4),
  labOwner: id("b3", 1), labAdmin: id("b3", 2), labManager: id("b3", 3), labBook: id("b3", 4), labOps: id("b3", 5), labProducer: id("b3", 6), labAdmin2: id("b3", 7),
  demoOwner: id("b4", 1), demoViewer: id("b4", 2),
};
const PLAN = { keri: id("c1", 1), stoops: id("c1", 2), wagner: id("c2", 1) };
const POL_JEFF = id("d1", 1);

const ALL_ON = { view_agency_dash: true, view_team_comm: true, edit_historical: true, manage_settings: true, manage_coaching: true, delete_records: true };
const ROLES_BY_AGENCY: Record<string, unknown[]> = {
  // Live Stoops: Manager has manage_settings / edit_historical / view_team_comm all off.
  [STOOPS]: [
    { id: "owner", permissions: ALL_ON }, { id: "admin", permissions: ALL_ON },
    { id: "manager", permissions: { view_agency_dash: true, view_team_comm: false, edit_historical: false, manage_settings: false, manage_coaching: true, delete_records: true } },
  ],
  // Live Wagner Gals: Admin (Cambrie) holds everything; Manager has edit_historical but not manage_settings.
  [WAGNER]: [
    { id: "owner", permissions: ALL_ON }, { id: "admin", permissions: ALL_ON },
    { id: "manager", permissions: { view_agency_dash: true, view_team_comm: true, edit_historical: true, manage_settings: false, manage_coaching: true } },
  ],
  // Synthetic edge cases.
  [LAB]: [
    { id: "owner", permissions: { ...ALL_ON, manage_settings: false } },
    { id: "admin", permissions: { ...ALL_ON, manage_settings: false } },
    { id: "manager", permissions: { view_agency_dash: true, view_team_comm: true, edit_historical: true, manage_settings: true, manage_coaching: false } },
    { id: "bookkeeper", permissions: { view_team_comm: true, manage_settings: true, edit_historical: true } },
    { id: "ops_lead", permissions: { manage_settings: true, edit_historical: false, manage_coaching: false } },
  ],
  [DEMO]: [{ id: "owner", permissions: ALL_ON }, { id: "manager", permissions: { manage_settings: false, edit_historical: false, manage_coaching: true } }],
};
// labAdmin2 lives in LAB but its admin switches come from a per-test override (see PART 4).
const PEOPLE: [keyof typeof U, string, string, boolean][] = [
  ["layne", STOOPS, "owner", false], ["keri", STOOPS, "manager", false], ["stoopsProducer", STOOPS, "producer", false], ["jeff", STOOPS, "manager", true],
  ["anna", WAGNER, "owner", false], ["cambrie", WAGNER, "admin", false], ["wagnerManager", WAGNER, "manager", false], ["wagnerProducer", WAGNER, "producer", false],
  ["labOwner", LAB, "owner", false], ["labAdmin", LAB, "admin", false], ["labManager", LAB, "manager", false], ["labBook", LAB, "bookkeeper", false],
  ["labOps", LAB, "ops_lead", false], ["labProducer", LAB, "producer", false],
  ["demoOwner", DEMO, "owner", false], ["demoViewer", DEMO, "manager", false],
];

// ===================================================================================================
console.log("\nSchema (PGlite, production-shaped; helpers lifted from their live migrations)");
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

  create table public.agencies(id uuid primary key, name text, custom_roles jsonb default '[]', commission_rates jsonb, global_close_rate numeric default 20,
    allow_peer_activity_logging boolean default true, ips_enabled boolean default false, ips_license_variable_products boolean default false,
    stripe_customer_id text, stripe_subscription_id text, subscription_status text, plan_id text, is_beta_user boolean, beta_expires_at timestamptz,
    created_at timestamptz default now());
  create table public.comp_plans(id uuid primary key default gen_random_uuid(), agency_id uuid not null references public.agencies(id), name text, rules jsonb default '{}',
    created_at timestamptz default now());
  create table public.profiles(id uuid primary key, agency_id uuid not null references public.agencies(id), first_name text, last_name text, role text not null,
    office_id uuid, is_archived boolean default false, is_registered_rep boolean default false, comp_plan_id uuid, avatar_url text, hide_setup_widget boolean default false,
    daily_target_touchpoints int default 0, daily_target_quotes int default 0, daily_target_bound int default 0,
    weekly_target_touchpoints int default 0, weekly_target_quotes int default 0, weekly_target_bound int default 0,
    monthly_target_bound int default 0, monthly_target_premium int default 0, monthly_target_complex_res int default 0, monthly_target_cross_sell int default 0,
    annual_target_life_apps int default 0, annual_target_life_premium int default 0, is_manual_goals boolean default false,
    starting_ytd_year int, starting_ytd_premium numeric default 0, starting_ytd_bound_apps int default 0,
    starting_ytd_auto_apps int default 0, starting_ytd_auto_premium numeric default 0, starting_ytd_fire_apps int default 0, starting_ytd_fire_premium numeric default 0,
    starting_ytd_life_apps int default 0, starting_ytd_life_premium numeric default 0, starting_ytd_health_apps int default 0, starting_ytd_health_premium numeric default 0);
  create table public.activities(id uuid primary key default gen_random_uuid(), agency_id uuid not null references public.agencies(id), user_id uuid, logged_by uuid,
    office_id uuid, activity_type text not null, logged_at timestamptz default now());
  create table public.policies(id uuid primary key default gen_random_uuid(), agency_id uuid not null references public.agencies(id), user_id uuid, logged_by uuid,
    office_id uuid, product_line text, premium_amount numeric, payment_cycle text, status text not null, logged_at timestamptz default now(), written_at timestamptz,
    bound_at timestamptz, issued_at timestamptz, client_identifier_hash text, client_identifier_trigrams text[], client_identifier_ciphertext text, client_identifier_iv text);
  create table public.public_demo_viewers(user_id uuid primary key references auth.users(id), agency_id uuid not null references public.agencies(id));
  create function public.is_godmode_admin() returns boolean language sql stable as $$ select false $$;

  ${HELPERS}

  grant usage on schema public to anon, authenticated, service_role;
  grant all on all tables in schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;

  alter table public.agencies enable row level security;
  create policy agencies_read on public.agencies for select to authenticated using (id = public.current_profile_agency_id());
  create policy agencies_update_settings on public.agencies for update using (public.user_can_manage_agency_settings(id)) with check (public.user_can_manage_agency_settings(id));
  create trigger agencies_guard_sensitive_columns before update on public.agencies for each row execute function public.guard_agencies_sensitive_columns();

  alter table public.profiles enable row level security;
  create policy profiles_read on public.profiles for select to authenticated using (agency_id = public.current_profile_agency_id());
  create policy profiles_update_self on public.profiles for update using (id = auth.uid()) with check (id = auth.uid());
  create policy profiles_update_team on public.profiles for update
    using ((id <> auth.uid()) and (public.user_is_agency_owner_admin(agency_id) or (public.user_is_active_member(agency_id) and public.user_has_manage_coaching(agency_id))))
    with check (public.user_is_agency_owner_admin(agency_id) or (public.user_is_active_member(agency_id) and public.user_has_manage_coaching(agency_id)));
  create trigger profiles_guard_privileged_columns before update on public.profiles for each row execute function public.guard_profiles_privileged_columns();

  alter table public.comp_plans enable row level security;
  create policy "Owners can manage comp plans" on public.comp_plans for all using ((agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid())) and ((select profiles.role from profiles where profiles.id = auth.uid()) = 'owner'::text));
  ${COMP_SELECT}

  alter table public.activities enable row level security;
  alter table public.policies enable row level security;
  create policy activities_select on public.activities for select to authenticated using (agency_id = public.current_profile_agency_id());
  create policy activities_insert_agency_member on public.activities for insert with check (public.user_is_active_member(agency_id));
  create policy activities_insert_agency_isolation on public.activities as restrictive for insert with check (public.user_is_active_member(agency_id));
  create policy policies_select on public.policies for select to authenticated using (agency_id = public.current_profile_agency_id());
  create policy policies_insert_agency_member on public.policies for insert with check (public.user_is_active_member(agency_id));
  create policy policies_insert_agency_isolation on public.policies as restrictive for insert with check (public.user_is_active_member(agency_id));
  create policy policies_update_agency_member on public.policies for update using (agency_id = public.current_profile_agency_id() and public.user_is_active_member(agency_id))
    with check (agency_id = public.current_profile_agency_id() and public.user_is_active_member(agency_id));
  create trigger activities_guard_attribution before insert or update on public.activities for each row execute function public.guard_activity_attribution();
  create trigger policies_guard_attribution before insert or update on public.policies for each row execute function public.guard_activity_attribution();

  alter table public.public_demo_viewers enable row level security;
`);
for (const t of ["agencies", "profiles", "comp_plans", "activities", "policies"]) {
  await db.exec(`create trigger zz_public_demo_viewer_guard before insert or update or delete on public.${t} for each statement execute function public.guard_public_demo_viewer_writes();`);
}
await db.exec(`
  insert into auth.users(id) values ${Object.values(U).map((u) => `('${u}')`).join(", ")};
  insert into public.agencies(id, name, custom_roles) values
    ${[["Stoops Insurance", STOOPS], ["Wagner Gals", WAGNER], ["Role Lab", LAB], ["Evergreen Demo Agency", DEMO]]
      .map(([name, a]) => `('${a}', '${name}', '${JSON.stringify(ROLES_BY_AGENCY[a])}')`).join(",\n    ")};
  insert into public.comp_plans(id, agency_id, name) values ('${PLAN.keri}', '${STOOPS}', 'Team Comp 2026'), ('${PLAN.stoops}', '${STOOPS}', 'Owner Plan'), ('${PLAN.wagner}', '${WAGNER}', 'Wagner Plan');
  insert into public.profiles(id, agency_id, first_name, role, is_archived, comp_plan_id) values
    ${PEOPLE.map(([k, a, r, archived]) => `('${U[k]}', '${a}', '${k}', '${r}', ${archived}, ${k === "keri" ? `'${PLAN.keri}'` : "null"})`).join(",\n    ")},
    ('${U.labAdmin2}', '${LAB}', 'labAdmin2', 'producer', false, null);
  insert into public.public_demo_viewers(user_id, agency_id) values ('${U.demoViewer}', '${DEMO}');
  insert into public.policies(id, agency_id, user_id, logged_by, product_line, status, premium_amount) values ('${POL_JEFF}', '${STOOPS}', '${U.jeff}', '${U.jeff}', 'Auto', 'bound', 800);
`);

async function as(uid: string | null, sql: string, role: "authenticated" | "anon" | "service_role" = "authenticated"): Promise<unknown> {
  await db.exec("begin");
  try {
    await db.exec(`set local role ${role}; select set_config('request.jwt.claim.sub', '${uid ?? ""}', true); select set_config('request.jwt.claims', '${uid ? JSON.stringify({ sub: uid, role }) : ""}', true);`);
    const r = await db.query<Record<string, unknown>>(sql);
    await db.exec("commit");
    return r.rows[0] ? Object.values(r.rows[0])[0] : r.affectedRows;
  } catch (e) {
    await db.exec("rollback");
    const err = e as { code?: string; message?: string };
    const tag = /HISTORICAL_FORBIDDEN/.test(err.message || "") ? ":HISTORICAL_FORBIDDEN" : /DEMO_READ_ONLY/.test(err.message || "") ? ":DEMO_READ_ONLY" : "";
    return `E:${err.code}${tag}`;
  }
}
// Runs a write and rolls it back, so each probe sees the same fixtures.
async function probe(uid: string | null, sql: string, role: "authenticated" | "anon" | "service_role" = "authenticated"): Promise<unknown> {
  await db.exec("begin");
  try {
    await db.exec(`set local role ${role}; select set_config('request.jwt.claim.sub', '${uid ?? ""}', true); select set_config('request.jwt.claims', '${uid ? JSON.stringify({ sub: uid, role }) : ""}', true);`);
    const r = await db.query<Record<string, unknown>>(sql);
    return r.rows[0] ? Object.values(r.rows[0])[0] : r.affectedRows;
  } catch (e) {
    const err = e as { code?: string; message?: string };
    const tag = /HISTORICAL_FORBIDDEN/.test(err.message || "") ? ":HISTORICAL_FORBIDDEN" : /DEMO_READ_ONLY/.test(err.message || "") ? ":DEMO_READ_ONLY" : "";
    return `E:${err.code}${tag}`;
  } finally {
    await db.exec("rollback");
  }
}

const setAgency = (a: string, patch = `commission_rates = '{"life":{"first_year":0.5}}'::jsonb`) => `update public.agencies set ${patch} where id = '${a}'`;
const setGoal = (who: string, patch = "daily_target_quotes = 9") => `update public.profiles set ${patch} where id = '${who}'`;
const newPlan = (a: string) => `insert into public.comp_plans(agency_id, name) values ('${a}', 'New Plan')`;
const importRows = (table: string, rows: unknown[]) => `select public.import_historical_ledger('${table}', '${JSON.stringify(rows).replace(/'/g, "''")}'::jsonb)`;
const act = (agency: string, user: string, extra: Record<string, unknown> = {}) => ({ agency_id: agency, user_id: user, activity_type: "quote", logged_at: "2026-03-10T16:00:00Z", ...extra });
const pol = (agency: string, user: string) => ({ agency_id: agency, user_id: user, product_line: "Auto", premium_amount: 1200, payment_cycle: "monthly", status: "issued",
  logged_at: "2026-03-10T16:00:00Z", written_at: "2026-03-10T16:00:00Z", bound_at: "2026-03-10T16:00:00Z", issued_at: "2026-03-12T16:00:00Z", client_identifier_trigrams: ["abc", "bcd"] });

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 0: the four audit gaps exist under the pre-migration definitions");
eq(await probe(U.keri, setAgency(STOOPS)), 1, "gap 1: Keri (manager, manage_settings off) could update agency settings");
eq(await probe(U.keri, setGoal(U.stoopsProducer)), 1, "gap 4: Keri could edit a teammate's goal targets");
eq(await probe(U.cambrie, newPlan(WAGNER)), "E:42501", "gap 3: Cambrie (admin with manage_settings + view_team_comm) couldn't save a comp plan");
eq(await probe(U.keri, `insert into public.policies(agency_id, user_id, product_line, status) values ('${STOOPS}', '${U.jeff}', 'Auto', 'bound')`), 1,
  "gap 2: Keri (edit_historical off) could credit an archived teammate");

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 1: migration 20261218010000");
const snapshot = async () => (await db.query<{ s: string }>(`
  select string_agg(x, E'\\n' order by x) s from (
    select 'pol '||tablename||'.'||policyname||' '||cmd||' '||permissive||' '||coalesce(qual,'')||' '||coalesce(with_check,'') x from pg_policies where schemaname='public'
    union all select 'trg '||tgname||' '||pg_get_triggerdef(oid) from pg_trigger where not tgisinternal
    union all select 'fn '||p.proname||'('||pg_get_function_identity_arguments(p.oid)||') '||md5(p.prosrc)||' '||coalesce(array_to_string(p.proacl, ','), '') from pg_proc p where p.pronamespace='public'::regnamespace) t`)).rows[0].s;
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
ok(snap1 === (await snapshot()), "replays (idempotent): policies, triggers, functions and grants identical after a 2nd pass");
eq((await db.query<{ p: string }>(`select string_agg(policyname || ':' || cmd, ',' order by policyname) p from pg_policies where tablename = 'comp_plans'`)).rows[0].p,
  "comp_plans_delete_managers:DELETE,comp_plans_insert_managers:INSERT,comp_plans_select_scoped:SELECT,comp_plans_update_managers:UPDATE",
  "comp_plans: owner-only FOR ALL replaced by insert/update/delete policies; scoped SELECT untouched");

// Every helper vs. its UI twin in utils/roles.ts, for every active person.
const active = PEOPLE.filter(([, , , archived]) => !archived);
const agencyOf = (a: string) => ({ custom_roles: ROLES_BY_AGENCY[a] });
for (const [label, sqlFn, tsFn] of [
  ["user_can_manage_agency_settings", "user_can_manage_agency_settings", roles.canManageAgencySettings],
  ["user_can_edit_historical", "user_can_edit_historical", roles.canEditHistoricalData],
  ["user_can_manage_comp_plans", "user_can_manage_comp_plans", roles.canManageCompPlans],
] as const) {
  const db_: Record<string, boolean> = {}, ui: Record<string, boolean> = {};
  for (const [k, a, r] of active) {
    db_[k] = (await as(U[k], `select public.${sqlFn}('${a}')`)) === true;
    ui[k] = tsFn({ role: r }, agencyOf(a));
  }
  eq(db_, ui, `${label}() matches its utils/roles.ts twin for all ${active.length} active people`);
}
eq(await as(U.jeff, `select public.user_can_manage_agency_settings('${STOOPS}')`), false, "an archived manager never passes");

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 2: user_can_manage_agency_settings() follows the manage_settings switch");
eq([await probe(U.keri, setAgency(STOOPS)), await probe(U.keri, setAgency(STOOPS, "global_close_rate = 35"))], [0, 0],
  "Keri (manager, switch off): commission rates and close rate updates touch 0 rows");
eq(await probe(U.wagnerManager, setAgency(WAGNER)), 0, "Wagner manager (switch off): 0 rows");
eq([await probe(U.layne, setAgency(STOOPS)), await probe(U.cambrie, setAgency(WAGNER))], [1, 1], "owner and admin with the switch on: 1 row each");
eq(await probe(U.labOwner, setAgency(LAB)), 1, "owner always passes, even with their own switch off (can't lock themselves out)");
eq(await probe(U.labAdmin, setAgency(LAB)), 0, "admin with the switch off: 0 rows");
eq([await probe(U.labManager, setAgency(LAB)), await probe(U.labOps, setAgency(LAB))], [1, 1], "a manager / custom role with the switch on: 1 row");
eq(await probe(U.labBook, setAgency(LAB)), 0, "bookkeeper never passes, even with the switch on");
eq(await probe(U.labManager, setAgency(LAB, `custom_roles = '[]'::jsonb`)), "E:42501", "roles & permissions stay owner/admin only");
eq([await probe(U.cambrie, setAgency(STOOPS)), await probe(U.layne, setAgency(WAGNER))], [0, 0], "cross-agency: 0 rows");
eq(await probe(U.demoViewer, setAgency(DEMO)), "E:42501:DEMO_READ_ONLY", "demo viewer stays read-only");

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 3: edit_historical - YTD baseline, archived credit, import_historical_ledger()");
const twoActs = (a: string, u: string) => importRows("activities", [act(a, u), act(a, u, { activity_type: "touchpoint" })]);
eq(await probe(U.keri, twoActs(STOOPS, U.stoopsProducer)), "E:42501:HISTORICAL_FORBIDDEN", "Keri (edit_historical off): bulk import refused");
eq(await probe(U.wagnerManager, twoActs(WAGNER, U.wagnerProducer)), "E:42501:HISTORICAL_FORBIDDEN", "Wagner manager (edit_historical on, no Settings access): refused");
eq(await probe(U.labOps, twoActs(LAB, U.labProducer)), "E:42501:HISTORICAL_FORBIDDEN", "custom role with Settings but edit_historical off: refused");
eq(await probe(U.labAdmin, twoActs(LAB, U.labProducer)), "E:42501:HISTORICAL_FORBIDDEN", "admin with manage_settings off: refused");
eq(await probe(U.cambrie, twoActs(WAGNER, U.wagnerProducer)), 2, "Cambrie (admin): imports 2 activities for a teammate");
eq(await probe(U.labManager, twoActs(LAB, U.labProducer)), 2, "manager holding both switches: imports");
eq(await probe(U.layne, importRows("policies", [pol(STOOPS, U.stoopsProducer)])), 1, "owner imports a policy (text[] trigrams included)");
eq(await probe(U.layne, `${importRows("policies", [pol(STOOPS, U.jeff)])}`), 1, "owner imports for an archived teammate");
await db.exec(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${U.cambrie}', true);`);
await db.query(importRows("activities", [act(WAGNER, U.wagnerProducer)]));
const importedBy = (await db.query<{ l: string }>(`select string_agg(distinct logged_by::text, ',') l from public.activities where agency_id = '${WAGNER}'`)).rows[0].l;
await db.exec("rollback");
eq(importedBy, U.cambrie, "imported rows still run the attribution trigger (logged_by = importer)");
eq(await probe(U.cambrie, twoActs(STOOPS, U.stoopsProducer)), "E:42501", "cross-agency rows refused");
eq(await probe(U.cambrie, importRows("activities", [act(WAGNER, U.wagnerProducer, { logged_by: U.anna })])), "E:22023", "columns outside the whitelist refused");
eq(await probe(U.cambrie, importRows("profiles", [{ agency_id: WAGNER }])), "E:22023", "only activities / policies");
eq(await probe(U.cambrie, importRows("activities", Array.from({ length: 1001 }, () => act(WAGNER, U.wagnerProducer)))), "E:22023", "capped at 1000 rows per call");
eq(await probe(U.cambrie, importRows("activities", [])), 0, "empty batch is a no-op");
eq(await probe(U.demoViewer, twoActs(DEMO, U.demoOwner)), "E:42501:HISTORICAL_FORBIDDEN", "demo viewer refused");
eq(await probe(null, twoActs(STOOPS, U.stoopsProducer), "anon"), "E:42501", "anon can't execute the RPC");

const ytd = "starting_ytd_premium = 125000, starting_ytd_bound_apps = 90";
eq(await probe(U.keri, setGoal(U.keri, ytd)), "E:42501", "Keri can't change her own YTD baseline");
eq(await probe(U.labAdmin, setGoal(U.labProducer, ytd)), "E:42501", "admin with manage_settings off can't change a teammate's YTD baseline");
eq([await probe(U.cambrie, setGoal(U.wagnerProducer, ytd)), await probe(U.layne, setGoal(U.keri, ytd))], [1, 1], "admin / owner with the switches on: 1 row");

const credit = (a: string, u: string) => `insert into public.policies(agency_id, user_id, product_line, status) values ('${a}', '${u}', 'Auto', 'bound')`;
eq(await probe(U.keri, credit(STOOPS, U.jeff)), "E:42501", "Keri can no longer credit archived Jeff (historical import)");
eq(await probe(U.layne, credit(STOOPS, U.jeff)), 1, "the owner still can");
eq(await probe(U.keri, credit(STOOPS, U.stoopsProducer)), 1, "Keri still logs for an active teammate (normal manager logging unchanged)");
eq(await probe(U.keri, `update public.policies set product_line = 'Fire' where id = '${POL_JEFF}'`), 1, "Keri can still correct an archived teammate's existing row");

eq(await as(null, `select public.profile_can_edit_historical('${U.keri}', '${STOOPS}')`, "service_role"), false, "service role: profile_can_edit_historical(Keri) = false");
eq(await as(null, `select public.profile_can_edit_historical('${U.cambrie}', '${WAGNER}')`, "service_role"), true, "service role: profile_can_edit_historical(Cambrie) = true");
eq(await as(null, `select public.profile_can_edit_historical('${U.cambrie}', '${STOOPS}')`, "service_role"), false, "...and false against another agency");
eq(await as(U.keri, `select public.profile_can_edit_historical('${U.layne}', '${STOOPS}')`), "E:42501", "authenticated can't call the profile_* variants");

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 4: comp_plans writes");
eq(await probe(U.cambrie, newPlan(WAGNER)), 1, "Cambrie (admin + manage_settings + view_team_comm) creates a plan");
eq(await probe(U.cambrie, `update public.comp_plans set name = 'Wagner 2027' where id = '${PLAN.wagner}'`), 1, "...updates it");
eq(await probe(U.cambrie, `delete from public.comp_plans where id = '${PLAN.wagner}'`), 1, "...deletes it");
eq(await probe(U.anna, newPlan(WAGNER)), 1, "owner still creates plans");
eq(await probe(U.cambrie, newPlan(STOOPS)), "E:42501", "Cambrie can't create another agency's plan");
eq(await probe(U.cambrie, `update public.comp_plans set name = 'x' where id = '${PLAN.keri}'`), 0, "...or touch one (0 rows)");
eq(await probe(U.keri, newPlan(STOOPS)), "E:42501", "Keri (manager) can't create plans");
eq(await probe(U.keri, `update public.comp_plans set name = 'x' where id = '${PLAN.keri}'`), 0, "...or edit her own plan");
eq(await probe(U.labAdmin, newPlan(LAB)), "E:42501", "admin with manage_settings off can't");
eq(await probe(U.labManager, newPlan(LAB)), "E:42501", "a manager holding manage_settings still can't (owner/admin only)");
const labNoComm = (ROLES_BY_AGENCY[LAB] as { id: string }[]).map((r) => (r.id === "admin" ? { id: "admin", permissions: { manage_settings: true, view_team_comm: false } } : r));
await db.exec(`update public.profiles set role = 'admin' where id = '${U.labAdmin2}';
  update public.agencies set custom_roles = '${JSON.stringify(labNoComm)}' where id = '${LAB}'`);
eq(await probe(U.labAdmin2, newPlan(LAB)), "E:42501", "an admin without view_team_comm can't");
eq(roles.canManageCompPlans({ role: "admin" }, { custom_roles: [{ id: "admin", permissions: { manage_settings: true, view_team_comm: false } }] }), false, "(UI twin agrees)");
await db.exec(`update public.agencies set custom_roles = '${JSON.stringify(ROLES_BY_AGENCY[LAB])}' where id = '${LAB}'; update public.profiles set role = 'producer' where id = '${U.labAdmin2}'`);
eq(await as(U.keri, `select count(*)::int from public.comp_plans`), 1, "Keri still reads only her own plan (scoped SELECT unchanged)");
eq(await probe(U.demoViewer, newPlan(DEMO)), "E:42501:DEMO_READ_ONLY", "demo viewer can't create plans");

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 5: teammate goal targets need manage_settings");
eq(await probe(U.keri, setGoal(U.stoopsProducer)), "E:42501", "Keri (manage_settings off) can't edit a teammate's targets");
eq(await probe(U.keri, setGoal(U.stoopsProducer, "is_manual_goals = true")), "E:42501", "...including the manual-goals flag");
eq(await probe(U.keri, setGoal(U.keri)), 1, "Keri still edits her own targets (coaching self-service unchanged)");
eq(await probe(U.wagnerManager, setGoal(U.wagnerProducer)), "E:42501", "Wagner manager (switch off) can't");
eq([await probe(U.layne, setGoal(U.stoopsProducer)), await probe(U.cambrie, setGoal(U.wagnerProducer))], [1, 1], "owner and Cambrie can");
eq(await probe(U.labManager, setGoal(U.labProducer)), 1, "a manager holding manage_settings (no coaching) can - matches Customize Targets");
eq(await probe(U.labManager, setGoal(U.labOwner)), "E:42501", "...but never the owner's row");
eq(await probe(U.labManager, setGoal(U.labProducer, "role = 'manager'")), "E:42501", "...and can't promote anyone");
eq(await probe(U.labAdmin, setGoal(U.labProducer)), "E:42501", "admin with manage_settings off can't edit targets");
eq(await probe(U.labAdmin, setGoal(U.labProducer, "role = 'service'")), 1, "...but Team Management (roles) stays owner/admin as before");
eq(await probe(U.keri, setGoal(U.layne, "role = 'producer'")), "E:42501", "Keri can't demote the owner");
eq(await probe(U.keri, setGoal(U.stoopsProducer, "role = 'manager'")), "E:42501", "Keri can't promote a teammate");
eq(await probe(U.cambrie, setGoal(U.stoopsProducer)), 0, "cross-agency: 0 rows");
eq(await probe(U.labBook, setGoal(U.labProducer)), 0, "bookkeeper (switch on) never reaches teammates");

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 6: Gameplan switcher role tags");
const viewer = U.keri;
eq([
  roles.rosterRoleSuffix({ id: U.layne, role: "owner" }, viewer),
  roles.rosterRoleSuffix({ id: U.cambrie, role: "admin" }, viewer),
  roles.rosterRoleSuffix({ id: U.wagnerManager, role: "manager" }, viewer),
  roles.rosterRoleSuffix({ id: U.stoopsProducer, role: "producer" }, viewer),
  roles.rosterRoleSuffix({ id: U.labOps, role: "service" }, viewer),
  roles.rosterRoleSuffix({ id: U.labBook, role: null }, viewer),
], [" (Owner)", " (Admin)", " (Manager)", "", "", ""], "owner / admin / manager get distinct tags; producers and other roles get none");
eq(`Keri Vensel${roles.rosterRoleSuffix({ id: U.keri, role: "manager" }, U.layne)}`, "Keri Vensel (Manager)", "Keri displays as 'Keri Vensel (Manager)'");
eq([roles.rosterRoleSuffix({ id: U.keri, role: "manager" }, U.keri), roles.rosterRoleSuffix({ id: U.layne, role: "owner" }, U.layne)], [" (You)", " (You)"],
  "the signed-in user's own row stays '(You)'");
const switcher = src("components/gameplan/GameplanSwitcher.tsx");
ok(!switcher.includes("Owner/Manager") && switcher.includes("rosterRoleSuffix(m, viewerId)"), "GameplanSwitcher renders rosterRoleSuffix, no combined tag");
const combined = ["components", "app"].flatMap((dir) => {
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(d, e.name)) : /\.tsx$/.test(e.name) ? [path.join(d, e.name)] : []);
  return walk(path.join(APP, dir)).filter((f) => /["'`>]\s*\(Owner\s*\/\s*(Manager|Admin)\)/.test(fs.readFileSync(f, "utf8")));
});
eq(combined, [], "no rendered '(Owner/Manager)' or '(Owner/Admin)' tag anywhere in components/ or app/");

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 7: EOD demo / undeliverable skip");
const demoIds = [DEMO];
eq([
  eod.eodSkipReason({ agencyId: DEMO, demoAgencyIds: demoIds }),
  eod.eodSkipReason({ agencyId: STOOPS, demoAgencyIds: demoIds }),
  eod.eodSkipReason({ agencyId: STOOPS, email: "owner@stoops-example.com", demoAgencyIds: demoIds }),
  eod.eodSkipReason({ agencyId: WAGNER, email: "morgan@centravitydemo.invalid", demoAgencyIds: demoIds }),
  eod.eodSkipReason({ agencyId: WAGNER, email: "Someone@Demo.INVALID.", demoAgencyIds: demoIds }),
  eod.eodSkipReason({ agencyId: WAGNER, email: "qa@agency.test", demoAgencyIds: demoIds }),
  eod.eodSkipReason({ agencyId: WAGNER, email: "", demoAgencyIds: demoIds }),
  eod.eodSkipReason({ agencyId: WAGNER, email: "invalid@real-agency.com", demoAgencyIds: demoIds }),
], ["demo_agency", null, null, "undeliverable_recipient", "undeliverable_recipient", "undeliverable_recipient", "undeliverable_recipient", null],
  "demo agency and reserved-TLD recipients are skipped; real customer domains are not");
const idx = src("supabase/functions/eod_brief/index.ts");
ok(/from\('demo_agency_registry'\)\.select\('agency_id'\)/.test(idx), "eod_brief reads demo agencies from demo_agency_registry");
ok(idx.indexOf("eodSkipReason({ agencyId: owner.agency_id, demoAgencyIds })") > -1
  && idx.indexOf("eodSkipReason({ agencyId: owner.agency_id, demoAgencyIds })") < idx.indexOf("getUserById(owner.id)"),
  "the demo-agency skip runs before the owner's email is even looked up");
ok(idx.indexOf("eodSkipReason({ agencyId: owner.agency_id, email: targetEmail") > idx.indexOf("getUserById(owner.id)")
  && idx.indexOf("eodSkipReason({ agencyId: owner.agency_id, email: targetEmail") < idx.indexOf("fetch('https://api.resend.com/emails'"),
  "the recipient-domain skip runs before any Resend call");

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 8: UI and Server Action guards use the same rules");
const settings = src("components/SettingsTab.tsx"), page = src("app/dashboard/page.tsx"), layout = src("app/dashboard/layout.tsx"), onboarding = src("app/actions/onboarding.ts");
ok(/\{canEditHistorical && <button onClick=\{\(\) => setActiveSettingsSection\('historical'\)\}/.test(settings)
  && settings.includes("activeSettingsSection === 'historical' && canEditHistorical &&"), "Manage Historical Data sub-tab + section gated by canEditHistoricalData");
ok(/\{canEditCompPlans && <button onClick=\{\(\) => setActiveSettingsSection\('compplans'\)\}/.test(settings)
  && settings.includes("activeSettingsSection === 'compplans' && canEditCompPlans &&"), "Compensation Plans sub-tab + section gated by canManageCompPlans");
ok(page.includes("const canManageSettings = canManageAgencySettings(profile, agencySettings);")
  && layout.includes("const canManageSettings = canManageAgencySettings(profileRow, agencyRow);"), "dashboard + shell derive canManageSettings from the shared helper");
const histFns = page.slice(page.indexOf("const submitHistoricalData"), page.indexOf("const refreshAfterHistoricalEdit"));
ok(!/from\('(activities|policies)'\)\.insert/.test(histFns) && (histFns.match(/importHistoricalRows\(/g) || []).length === 4,
  "Scatter Matrix + CSV imports go through import_historical_ledger (no direct inserts)");
for (const step of ["saveStep3YTD", "saveStep4Baseline"]) {
  const body = onboarding.slice(onboarding.indexOf(`export async function ${step}`), onboarding.indexOf("export async function", onboarding.indexOf(`export async function ${step}`) + 10));
  ok(body.includes("callerCanEditHistorical(auth.ownerId"), `${step} checks profile_can_edit_historical before writing`);
}
ok(onboarding.includes(`supabaseAdmin.rpc("profile_can_edit_historical"`), "Server Actions call the service-role helper");
ok(src("components/CoachingTab.tsx").includes("onAdjustGoals={canEditGoals && onSaveProducerGoals") && page.includes("canEditGoals={canManageSettings}"),
  "Coaching 'Adjust Goals' stays gated on manage_settings (matches the DB rule)");

console.log(`\nverify:phase16 - ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
