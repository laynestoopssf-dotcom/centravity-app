-- =============================================================================
-- Public funnel: reliable waitlist capture + a one-click, read-only public demo viewer.
-- Forward-only and idempotent (safe to replay).
--
--   * submit_waitlist_signup(email, first, last, agency): the anon-callable path for the marketing site.
--     SECURITY DEFINER, validates and lowercases the email, de-duplicates case-insensitively, throttles the
--     whole table to 60 new rows per 10 minutes and always answers {ok:true} (never reveals whether an email
--     was already listed). It returns nothing from existing rows. anon keeps only INSERT on waitlist itself
--     (the deployed marketing build still inserts directly); every other anon privilege is revoked.
--   * public_demo_viewers: registry of the dedicated public-demo login(s). Only the Evergreen Demo Agency is
--     allowed. No grants beyond service_role; read through is_public_demo_viewer().
--   * Every RLS table in public gets three AS RESTRICTIVE policies that deny the viewer INSERT / UPDATE /
--     DELETE through PostgREST, and a statement-level BEFORE trigger that raises DEMO_READ_ONLY (42501) for
--     the viewer even inside SECURITY DEFINER RPCs (deploy_annual_business_plan, ips_*, register_*, ...).
--     agency_encryption_keys gets the policies only: ensure_my_agency_encryption_key() runs on every boot as
--     INSERT ... ON CONFLICT DO NOTHING and must not error. refresh_demo_agency() keeps working because
--     demo_refresh_run() clears the JWT claims before it writes.
--   * storage.objects (avatars) gets the same restrictive write policies when the migration role may add them.
--   * The viewer's own profile row is hidden from everyone but the viewer (it never shows up in rosters).
--   * link_public_demo_viewer(user_id): service_role only. Creates the viewer's manager profile on the demo
--     agency (zero targets, no comp plan) and registers it. scripts/seed_public_demo_viewer.ts calls it after
--     creating the auth user.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Waitlist
-- -----------------------------------------------------------------------------
create or replace function public.submit_waitlist_signup(
  p_email text,
  p_first_name text default null,
  p_last_name text default null,
  p_agency_name text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_recent integer;
begin
  if length(v_email) > 254 or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'Enter a valid email address' using errcode = '22023';
  end if;

  if exists (select 1 from public.waitlist w where lower(w.email) = v_email) then
    return jsonb_build_object('ok', true);
  end if;

  -- The anon key is public, so cap how fast anyone can grow the table.
  select count(*) into v_recent from public.waitlist where created_at > now() - interval '10 minutes';
  if v_recent >= 60 then
    raise exception 'Too many signups right now. Please try again in a few minutes.' using errcode = '54000';
  end if;

  insert into public.waitlist (email, first_name, last_name, agency_name)
  values (
    v_email,
    left(btrim(coalesce(p_first_name, '')), 100),
    left(btrim(coalesce(p_last_name, '')), 100),
    left(btrim(coalesce(p_agency_name, '')), 200)
  )
  on conflict (email) do nothing;

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.submit_waitlist_signup(text, text, text, text) from public;
grant execute on function public.submit_waitlist_signup(text, text, text, text) to anon, authenticated, service_role;

revoke select, update, delete, truncate, references, trigger on table public.waitlist from anon;

-- -----------------------------------------------------------------------------
-- Public demo viewer registry
-- -----------------------------------------------------------------------------
create table if not exists public.public_demo_viewers (
  user_id uuid primary key references auth.users(id) on delete cascade,
  agency_id uuid not null references public.agencies(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint public_demo_viewers_demo_agency_only check (agency_id = 'a523642c-4a0a-479a-b2eb-e37864b9626f'::uuid)
);

alter table public.public_demo_viewers enable row level security;
revoke all on table public.public_demo_viewers from public, anon, authenticated;
grant select, insert, update, delete on table public.public_demo_viewers to service_role;

create or replace function public.is_public_demo_viewer()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null
     and exists (select 1 from public.public_demo_viewers v where v.user_id = auth.uid());
$$;

revoke all on function public.is_public_demo_viewer() from public;
grant execute on function public.is_public_demo_viewer() to anon, authenticated, service_role;

create or replace function public.public_demo_viewer_ids()
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(v.user_id), '{}'::uuid[]) from public.public_demo_viewers v;
$$;

revoke all on function public.public_demo_viewer_ids() from public;
grant execute on function public.public_demo_viewer_ids() to authenticated, service_role;

create or replace function public.guard_public_demo_viewer_writes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.is_public_demo_viewer() then
    raise exception 'DEMO_READ_ONLY: the live demo is read-only. Start a free trial to save changes.'
      using errcode = '42501';
  end if;
  return null;
end;
$$;

revoke all on function public.guard_public_demo_viewer_writes() from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- Deny the viewer every write, on every RLS table in public
-- -----------------------------------------------------------------------------
do $$
declare
  t record;
begin
  for t in
    select c.relname
      from pg_class c
     where c.relnamespace = 'public'::regnamespace
       and c.relkind in ('r', 'p')
       and c.relrowsecurity
       and c.relname <> 'public_demo_viewers'
  loop
    execute format('drop policy if exists public_demo_viewer_no_insert on public.%I', t.relname);
    execute format('drop policy if exists public_demo_viewer_no_update on public.%I', t.relname);
    execute format('drop policy if exists public_demo_viewer_no_delete on public.%I', t.relname);
    execute format(
      'create policy public_demo_viewer_no_insert on public.%I as restrictive for insert to authenticated '
      'with check (not (select public.is_public_demo_viewer()))', t.relname);
    execute format(
      'create policy public_demo_viewer_no_update on public.%I as restrictive for update to authenticated '
      'using (not (select public.is_public_demo_viewer())) with check (not (select public.is_public_demo_viewer()))', t.relname);
    execute format(
      'create policy public_demo_viewer_no_delete on public.%I as restrictive for delete to authenticated '
      'using (not (select public.is_public_demo_viewer()))', t.relname);

    execute format('drop trigger if exists zz_public_demo_viewer_guard on public.%I', t.relname);
    if t.relname not in ('agency_encryption_keys', 'demo_agency_registry', 'demo_generated_policies') then
      execute format(
        'create trigger zz_public_demo_viewer_guard before insert or update or delete on public.%I '
        'for each statement execute function public.guard_public_demo_viewer_writes()', t.relname);
    end if;
  end loop;
end $$;

-- Avatar uploads. Supabase may not let the migration role add policies to storage.objects; the app also
-- blocks uploads client-side, so a skipped block here is reported, not fatal.
do $$
begin
  if to_regclass('storage.objects') is not null then
    begin
      execute 'drop policy if exists public_demo_viewer_no_insert on storage.objects';
      execute 'drop policy if exists public_demo_viewer_no_update on storage.objects';
      execute 'drop policy if exists public_demo_viewer_no_delete on storage.objects';
      execute 'create policy public_demo_viewer_no_insert on storage.objects as restrictive for insert to authenticated '
              'with check (not (select public.is_public_demo_viewer()))';
      execute 'create policy public_demo_viewer_no_update on storage.objects as restrictive for update to authenticated '
              'using (not (select public.is_public_demo_viewer())) with check (not (select public.is_public_demo_viewer()))';
      execute 'create policy public_demo_viewer_no_delete on storage.objects as restrictive for delete to authenticated '
              'using (not (select public.is_public_demo_viewer()))';
    exception when insufficient_privilege then
      raise notice 'storage.objects: public demo viewer policies skipped (insufficient privilege)';
    end;
  end if;
end $$;

-- The viewer sees its own profile; nobody else sees it (rosters, leaderboards, target sums).
drop policy if exists profiles_hide_public_demo_viewers on public.profiles;
create policy profiles_hide_public_demo_viewers
  on public.profiles as restrictive for select to authenticated
  using (id = auth.uid() or not (id = any ((select public.public_demo_viewer_ids())::uuid[])));

-- -----------------------------------------------------------------------------
-- Seeding (service_role only)
-- -----------------------------------------------------------------------------
create or replace function public.link_public_demo_viewer(
  p_user_id uuid,
  p_first_name text default 'Demo',
  p_last_name text default 'Visitor'
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_demo constant uuid := 'a523642c-4a0a-479a-b2eb-e37864b9626f';
  v_office uuid;
begin
  if p_user_id is null or not exists (select 1 from auth.users u where u.id = p_user_id) then
    raise exception 'Unknown auth user' using errcode = '22023';
  end if;
  if not exists (select 1 from public.agencies a where a.id = v_demo) then
    raise exception 'Demo agency is missing' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.profiles p where p.id = p_user_id and p.agency_id <> v_demo) then
    raise exception 'That user already belongs to another agency' using errcode = '42501';
  end if;

  select p.office_id into v_office
    from public.profiles p
   where p.agency_id = v_demo and p.role::text = 'manager' and not coalesce(p.is_archived, false)
     and p.id <> p_user_id and p.office_id is not null
   order by p.created_at
   limit 1;
  if v_office is null then
    select o.id into v_office from public.offices o where o.agency_id = v_demo order by o.id limit 1;
  end if;

  insert into public.profiles (
    id, agency_id, first_name, last_name, role, office_id, comp_plan_id,
    onboarding_completed, hide_setup_widget, is_manual_goals, is_registered_rep, is_iar_authorized,
    daily_target_touchpoints, daily_target_quotes, daily_target_bound, weekly_target_touchpoints,
    weekly_target_quotes, weekly_target_bound, monthly_target_bound, monthly_target_premium,
    monthly_target_complex_res, monthly_target_cross_sell, annual_target_life_apps, annual_target_life_premium
  ) values (
    p_user_id, v_demo, left(coalesce(nullif(btrim(p_first_name), ''), 'Demo'), 60),
    left(coalesce(nullif(btrim(p_last_name), ''), 'Visitor'), 60), 'manager', v_office, null,
    true, true, true, true, true,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
  )
  on conflict (id) do update
     set agency_id = excluded.agency_id,
         role = excluded.role,
         office_id = coalesce(public.profiles.office_id, excluded.office_id),
         comp_plan_id = null,
         is_archived = false,
         onboarding_completed = true;

  insert into public.public_demo_viewers (user_id, agency_id)
  values (p_user_id, v_demo)
  on conflict (user_id) do nothing;

  return jsonb_build_object('ok', true, 'user_id', p_user_id, 'office_id', v_office);
end;
$$;

revoke all on function public.link_public_demo_viewer(uuid, text, text) from public, anon, authenticated;
grant execute on function public.link_public_demo_viewer(uuid, text, text) to service_role;
