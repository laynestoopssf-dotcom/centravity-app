// Adds the live objects the Phase 3 migration depends on (if a harness's stub schema lacks them), then
// applies 20261201020000. Used by verify-aec.mts / verify-aec2.mts when PHASE3=1.
import fs from "fs";
import { fileURLToPath } from "url";

export const M_PHASE3_PATH = fileURLToPath(new URL("../../supabase/migrations/20261201020000_harden_multitenant_rls.sql", import.meta.url));

export const PHASE3_DEPS_SQL = `
  do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
  end $$;
  create table if not exists auth.users(id uuid primary key, email text);
  alter table public.agencies add column if not exists custom_roles jsonb;
  alter table public.agencies add column if not exists timezone text;
  alter table public.agencies add column if not exists created_at timestamptz default now();
  alter table public.agencies add column if not exists stripe_customer_id text;
  alter table public.agencies add column if not exists stripe_subscription_id text;
  alter table public.agencies add column if not exists subscription_status text;
  alter table public.agencies add column if not exists plan_id text;
  alter table public.agencies add column if not exists is_beta_user boolean default false;
  alter table public.agencies add column if not exists beta_expires_at timestamptz;
  alter table public.profiles add column if not exists created_at timestamptz default now();
  alter table public.policies add column if not exists user_id uuid;
  create table if not exists public.activities(id uuid primary key default gen_random_uuid(), agency_id uuid, user_id uuid, activity_type text, logged_at timestamptz default now());
  create table if not exists public.manual_bonuses(id uuid primary key default gen_random_uuid(), agency_id uuid, user_id uuid, amount numeric);
  create table if not exists public.comp_plans(id uuid primary key default gen_random_uuid(), agency_id uuid, name text);
  create table if not exists public.platform_settings(id uuid primary key default gen_random_uuid(), beta_capacity integer);
  do $$ begin
    if not exists (select 1 from pg_type where typname = 'waitlist_status') then create type public.waitlist_status as enum ('pending', 'approved', 'rejected'); end if;
  end $$;
  create table if not exists public.waitlist(id uuid primary key default gen_random_uuid(), email text, status public.waitlist_status default 'pending', invite_token uuid);
  create table if not exists public.feedback(id uuid primary key default gen_random_uuid(), user_id uuid, type text, title text, description text, status text default 'open', created_at timestamptz default now());
  -- Live definitions (read from the catalog Dec 1 2026; the platform-admin allow-list is a placeholder here).
  create or replace function public.is_godmode_admin() returns boolean language plpgsql security definer set search_path to 'public', 'auth' as $f$
  begin
    return exists (select 1 from auth.users au where au.id = auth.uid() and lower(au.email) in ('platform-admin@centravity.invalid'));
  end; $f$;
  create or replace function public.user_has_manage_coaching(p_agency_id uuid) returns boolean language sql stable security definer set search_path to 'public' as $f$
    select coalesce((
      select coalesce(
        (select case r->'permissions'->'manage_coaching' when 'true'::jsonb then true when 'false'::jsonb then false end
           from jsonb_array_elements(case when jsonb_typeof(to_jsonb(a.custom_roles)) = 'array' then to_jsonb(a.custom_roles) else '[]'::jsonb end) as r
          where r->>'id' = p.role::text limit 1),
        p.role::text in ('owner', 'admin', 'manager'))
      from public.profiles p join public.agencies a on a.id = p.agency_id
      where p.id = auth.uid() and p.agency_id = p_agency_id), false);
  $f$;
`;

export function phase3Sql(): string {
  return fs.readFileSync(M_PHASE3_PATH, "utf8");
}

export async function applyPhase3(db: { exec: (sql: string) => Promise<unknown> }) {
  await db.exec(PHASE3_DEPS_SQL);
  await db.exec("begin;\n" + phase3Sql() + "\ncommit;");
}
