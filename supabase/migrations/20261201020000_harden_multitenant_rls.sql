-- =============================================================================
-- Phase 3: multi-tenant RLS hardening + onboarding baseline year.
-- -----------------------------------------------------------------------------
-- Live policies (read-only catalog check, Dec 1 2026) were permissive-OR'd with several open ones, so
-- every agency-scoped policy next to them was moot:
--   profiles    3 SELECT policies open to any signed-in user; INSERT open to any signed-in user (any
--               agency, any role); self UPDATE with no column limits (role -> 'owner').
--   policies    DELETE "Allow team to delete policies" USING (true).
--   activities  DELETE USING (true); SELECT/INSERT open to any signed-in user.
--   agencies    4 SELECT + 4 INSERT policies open to any signed-in user (one INSERT open to anon);
--               "agency_isolation_policy" FOR ALL let every member (producers included) update the
--               agency - billing/beta columns and custom_roles - or delete it outright.
--   manual_bonuses  FOR ALL USING (true) WITH CHECK (true) - every agency's payroll bonuses.
--   comp_plans      SELECT USING (true).
--   waitlist        any signed-in user could read every signup + invite_token, approve rows, or
--                   insert pre-approved rows with a token of their choosing.
--   platform_settings  any signed-in user could UPDATE.
--   feedback        any agency's owner could UPDATE every agency's Community Board posts.
--   offices         writes were owner-only, so admin Branch Settings saves silently matched 0 rows.
-- Plus three SECURITY DEFINER RPCs executable by anon/authenticated that wrote profiles for an
-- arbitrary target_user_id / agency / role (force_profile_setup could make anyone owner of any agency).
--
-- Legitimate writers (checked in code): the onboarding wizard, Join Team, team invites and every
-- Edge Function/cron write profiles/agencies with the service role (auth.uid() is null -> the guards
-- below step aside). The browser only does: self name/avatar/setup-widget edits, Team Management
-- (owner/admin), Coaching "Adjust Goals" (manage_coaching), Data Ledger deletes, Settings saves.
--
-- Idempotent: every policy is dropped by name before being (re)created; functions are create-or-replace.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Tenant helpers. SECURITY DEFINER with a pinned search_path: they read auth.uid()'s own profile with
-- the definer's rights, so profiles policies that call them never re-enter profiles RLS.
-- (user_is_agency_owner_admin comes from 20261201000000.)
-- -----------------------------------------------------------------------------
create or replace function public.current_profile_agency_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select agency_id from public.profiles where id = auth.uid();
$$;

create or replace function public.user_is_active_member(p_agency_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
     where p.id = auth.uid()
       and p.agency_id = p_agency_id
       and coalesce(p.is_archived, false) = false
  );
$$;

-- Mirrors the Data Ledger's scope: custom_roles view_agency_dash, else owner/admin/manager. Owner is
-- always in; bookkeeper never (it has no Ledger at all).
create or replace function public.user_can_view_agency_rows(p_agency_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select case
        when p.role = 'owner' then true
        when p.role = 'bookkeeper' then false
        else coalesce(
          (
            select case r->'permissions'->'view_agency_dash'
                     when 'true'::jsonb then true
                     when 'false'::jsonb then false
                   end
              from jsonb_array_elements(
                     case when jsonb_typeof(to_jsonb(a.custom_roles)) = 'array' then to_jsonb(a.custom_roles) else '[]'::jsonb end
                   ) as r
             where r->>'id' = p.role::text
             limit 1
          ),
          p.role in ('admin', 'manager')
        )
      end
      from public.profiles p
      join public.agencies a on a.id = p.agency_id
     where p.id = auth.uid()
       and p.agency_id = p_agency_id
       and coalesce(p.is_archived, false) = false
    ),
    false
  );
$$;

-- Data Ledger delete rule for policies/activities rows: active, non-bookkeeper member of the row's
-- agency, deleting their own row - or anyone in that agency's rows if they can see them all.
create or replace function public.user_can_delete_agency_row(p_agency_id uuid, p_row_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
     where p.id = auth.uid()
       and p.agency_id = p_agency_id
       and coalesce(p.is_archived, false) = false
       and p.role <> 'bookkeeper'
  )
  and (p_row_user_id = auth.uid() or public.user_can_view_agency_rows(p_agency_id));
$$;

-- Agency settings writers: owner/admin/manager (the live "Allow updating own agency" already let
-- managers in - the Setup Widget saves agencies.timezone), or a custom role granted manage_settings.
create or replace function public.user_can_manage_agency_settings(p_agency_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select p.role in ('owner', 'admin', 'manager')
             or coalesce(
               (
                 select (r->'permissions'->'manage_settings') = 'true'::jsonb
                   from jsonb_array_elements(
                          case when jsonb_typeof(to_jsonb(a.custom_roles)) = 'array' then to_jsonb(a.custom_roles) else '[]'::jsonb end
                        ) as r
                  where r->>'id' = p.role::text
                  limit 1
               ),
               false
             )
        from public.profiles p
        join public.agencies a on a.id = p.agency_id
       where p.id = auth.uid()
         and p.agency_id = p_agency_id
         and coalesce(p.is_archived, false) = false
    ),
    false
  );
$$;

-- Calendar year "now" (or p_at) in the agency's own timezone; UTC if it's unset or not a valid zone.
create or replace function public.agency_local_year(p_agency_id uuid, p_at timestamptz default now())
returns integer
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tz text;
begin
  select a.timezone into v_tz from public.agencies a where a.id = p_agency_id;
  begin
    return extract(year from p_at at time zone coalesce(nullif(btrim(v_tz), ''), 'UTC'))::integer;
  exception when others then
    return extract(year from p_at at time zone 'UTC')::integer;
  end;
end;
$$;

revoke all on function public.current_profile_agency_id() from public;
revoke all on function public.user_is_active_member(uuid) from public;
revoke all on function public.user_can_view_agency_rows(uuid) from public;
revoke all on function public.user_can_delete_agency_row(uuid, uuid) from public;
revoke all on function public.user_can_manage_agency_settings(uuid) from public;
revoke all on function public.agency_local_year(uuid, timestamptz) from public;
grant execute on function public.current_profile_agency_id() to authenticated;
grant execute on function public.user_is_active_member(uuid) to authenticated;
grant execute on function public.user_can_view_agency_rows(uuid) to authenticated;
grant execute on function public.user_can_delete_agency_row(uuid, uuid) to authenticated;
grant execute on function public.user_can_manage_agency_settings(uuid) to authenticated;
grant execute on function public.agency_local_year(uuid, timestamptz) to authenticated;

-- The pre-existing get_my_agency_id() is SECURITY DEFINER without a pinned search_path.
do $$
begin
  if to_regprocedure('public.get_my_agency_id()') is not null then
    alter function public.get_my_agency_id() set search_path = public;
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- Onboarding baseline year. profiles.starting_ytd_* are mid-year catch-up numbers for the year they
-- were entered; utils/ytdBaseline.ts only counts them toward that calendar year.
-- -----------------------------------------------------------------------------
alter table public.profiles add column if not exists starting_ytd_year integer;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_starting_ytd_year_check'
                  and conrelid = 'public.profiles'::regclass) then
    alter table public.profiles
      add constraint profiles_starting_ytd_year_check check (starting_ytd_year is null or starting_ytd_year between 2000 and 2200);
  end if;
end $$;

comment on column public.profiles.starting_ytd_year is
  'Calendar year the starting_ytd_* onboarding baseline belongs to. Stamped automatically the first time a baseline is entered; dashboards ignore the baseline in any other year.';

create or replace function public.profile_has_ytd_baseline(p_row jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select exists (
    select 1 from jsonb_each(p_row) e
     where e.key like 'starting\_ytd\_%' and e.key <> 'starting_ytd_year'
       and jsonb_typeof(e.value) = 'number' and (e.value #>> '{}')::numeric <> 0
  );
$$;

-- Backfill: every existing baseline was entered during onboarding, i.e. the year the profile was created.
update public.profiles p
   set starting_ytd_year = public.agency_local_year(p.agency_id, p.created_at)
 where p.starting_ytd_year is null
   and public.profile_has_ytd_baseline(to_jsonb(p));

-- First entry stamps the current (agency-local) year. Later corrections keep the year they already
-- have, so fixing a 2026 baseline in 2027 can't roll it into 2027.
create or replace function public.profiles_stamp_ytd_baseline_year()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.starting_ytd_year is null and public.profile_has_ytd_baseline(to_jsonb(new)) then
    new.starting_ytd_year := public.agency_local_year(new.agency_id, now());
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_stamp_ytd_baseline_year on public.profiles;
create trigger profiles_stamp_ytd_baseline_year
  before insert or update on public.profiles
  for each row execute function public.profiles_stamp_ytd_baseline_year();

-- =============================================================================
-- Hole 1: profiles privilege escalation.
-- Column rules for browser writes (auth.uid() set). RLS decides WHICH rows; this decides WHAT changes.
--   * nobody moves a profile between agencies (id / agency_id)
--   * nobody changes their own role / is_archived / is_registered_rep - owners included
--   * self edits: owner/admin anything else; manage_coaching holders also their own goals; everyone
--     else only name, avatar and the setup-widget preference
--   * other members: owner/admin anything (admins can't grant 'owner' or touch an owner's role /
--     archive state); manage_coaching holders goal columns only, on non-owner/admin members
-- =============================================================================
create or replace function public.guard_profiles_privileged_columns()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_changed text[];
  v_owner_admin boolean;
  v_coach boolean;
  v_caller_role text;
  c_self_safe constant text[] := array['first_name', 'last_name', 'avatar_url', 'hide_setup_widget'];
  c_goals constant text[] := array[
    'daily_target_touchpoints', 'daily_target_quotes', 'daily_target_bound',
    'weekly_target_touchpoints', 'weekly_target_quotes', 'weekly_target_bound',
    'monthly_target_bound', 'monthly_target_premium', 'monthly_target_complex_res', 'monthly_target_cross_sell',
    'annual_target_life_apps', 'annual_target_life_premium', 'is_manual_goals'
  ];
begin
  if v_uid is null then
    return new;
  end if;

  select coalesce(array_agg(n.key), '{}') into v_changed
    from jsonb_each(to_jsonb(new)) n
   where n.value is distinct from (to_jsonb(old) -> n.key);

  if cardinality(v_changed) = 0 then
    return new;
  end if;

  if v_changed && array['id', 'agency_id'] then
    raise exception 'Profiles cannot be moved between agencies' using errcode = '42501';
  end if;

  v_owner_admin := public.user_is_agency_owner_admin(old.agency_id);
  v_coach := not v_owner_admin
             and public.user_is_active_member(old.agency_id)
             and public.user_has_manage_coaching(old.agency_id);

  if new.id = v_uid then
    if v_changed && array['role', 'is_archived', 'is_registered_rep'] then
      raise exception 'You cannot change your own role, archive status or Registered Rep status' using errcode = '42501';
    end if;
    if v_owner_admin
       or v_changed <@ c_self_safe
       or (v_coach and v_changed <@ (c_self_safe || c_goals)) then
      return new;
    end if;
    raise exception 'Only an agency owner or admin can change these profile fields' using errcode = '42501';
  end if;

  if v_owner_admin then
    select p.role into v_caller_role from public.profiles p where p.id = v_uid;
    if v_caller_role <> 'owner' then
      if new.role = 'owner' and old.role is distinct from 'owner' then
        raise exception 'Only the agency owner can grant the owner role' using errcode = '42501';
      end if;
      if old.role = 'owner' and v_changed && array['role', 'is_archived'] then
        raise exception 'Only the agency owner can change the owner''s role or archive status' using errcode = '42501';
      end if;
    end if;
    return new;
  end if;

  if v_coach and v_changed <@ c_goals and old.role not in ('owner', 'admin') then
    return new;
  end if;

  raise exception 'Only an agency owner or admin can update team members' using errcode = '42501';
end;
$$;

drop trigger if exists profiles_guard_privileged_columns on public.profiles;
create trigger profiles_guard_privileged_columns
  before update on public.profiles
  for each row execute function public.guard_profiles_privileged_columns();

-- Self edits + team edits. No INSERT/DELETE policies: profiles are created by the service role
-- (wizard / Join Team / invites) or the two hardened registration RPCs below.
drop policy if exists "Allow creating own profile" on public.profiles;
drop policy if exists "Setup: Allow all authenticated profile inserts" on public.profiles;
drop policy if exists "Allow Owners to update team" on public.profiles;
drop policy if exists "Allow updating own profile" on public.profiles;
drop policy if exists "Owners can update team profiles" on public.profiles;
drop policy if exists "Users can update their own profile" on public.profiles;
drop policy if exists profiles_update_self on public.profiles;
drop policy if exists profiles_update_team on public.profiles;

create policy profiles_update_self
  on public.profiles for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

create policy profiles_update_team
  on public.profiles for update to authenticated
  using (
    id <> auth.uid()
    and (
      public.user_is_agency_owner_admin(agency_id)
      or (public.user_is_active_member(agency_id) and public.user_has_manage_coaching(agency_id))
    )
  )
  with check (
    public.user_is_agency_owner_admin(agency_id)
    or (public.user_is_active_member(agency_id) and public.user_has_manage_coaching(agency_id))
  );

-- =============================================================================
-- Hole 2: profiles reads - own row or same agency only.
-- =============================================================================
drop policy if exists "Allow viewing profiles" on public.profiles;
drop policy if exists "MVP: Select Profiles" on public.profiles;
drop policy if exists "Profiles are viewable by authenticated users" on public.profiles;
drop policy if exists profiles_select_own_or_agency on public.profiles;

create policy profiles_select_own_or_agency
  on public.profiles for select to authenticated
  using (id = auth.uid() or agency_id = public.current_profile_agency_id());

-- =============================================================================
-- Hole 3: policies / activities deletes - same agency, Data Ledger scope.
-- policy_isolation_policy (FOR ALL) is dropped because it also granted DELETE; the agency-scoped
-- SELECT/INSERT/UPDATE policies next to it already cover everything else it did.
-- =============================================================================
drop policy if exists "Allow team to delete policies" on public.policies;
drop policy if exists "Agency Isolation - Delete Policies" on public.policies;
drop policy if exists policy_isolation_policy on public.policies;
drop policy if exists policies_delete_scoped on public.policies;

create policy policies_delete_scoped
  on public.policies for delete to authenticated
  using (public.user_can_delete_agency_row(agency_id, user_id));

drop policy if exists "Allow team to delete activities" on public.activities;
drop policy if exists "Agency Isolation - Delete Activities" on public.activities;
drop policy if exists "MVP: Select Activities" on public.activities;
drop policy if exists "MVP: Insert Activities" on public.activities;
drop policy if exists activities_delete_scoped on public.activities;

create policy activities_delete_scoped
  on public.activities for delete to authenticated
  using (public.user_can_delete_agency_row(agency_id, user_id));

-- =============================================================================
-- agencies: same-agency reads only, no browser inserts/deletes, settings writers only, and billing /
-- beta / role-permission columns guarded.
-- =============================================================================
drop policy if exists "Allow viewing agencies" on public.agencies;
drop policy if exists "Enable selects for agencies" on public.agencies;
drop policy if exists "Setup: Allow all authenticated selects" on public.agencies;
drop policy if exists "Allow members to read their agency" on public.agencies;
drop policy if exists "Users can view their own agency" on public.agencies;
drop policy if exists "Allow creating agency" on public.agencies;
drop policy if exists "Setup: Allow all authenticated inserts" on public.agencies;
drop policy if exists "Users can create an agency" on public.agencies;
drop policy if exists owner_registration_permit on public.agencies;
drop policy if exists agency_isolation_policy on public.agencies;
drop policy if exists "Allow updating own agency" on public.agencies;
drop policy if exists "Owners can update their agency" on public.agencies;
drop policy if exists agencies_select_own on public.agencies;
drop policy if exists agencies_update_settings on public.agencies;

create policy agencies_select_own
  on public.agencies for select to authenticated
  using (id = public.current_profile_agency_id());

create policy agencies_update_settings
  on public.agencies for update to authenticated
  using (public.user_can_manage_agency_settings(id))
  with check (public.user_can_manage_agency_settings(id));

create or replace function public.guard_agencies_sensitive_columns()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_changed text[];
begin
  if auth.uid() is null or public.is_godmode_admin() then
    return new;
  end if;

  select coalesce(array_agg(n.key), '{}') into v_changed
    from jsonb_each(to_jsonb(new)) n
   where n.value is distinct from (to_jsonb(old) -> n.key);

  if v_changed && array['id', 'created_at', 'stripe_customer_id', 'stripe_subscription_id', 'subscription_status',
                        'plan_id', 'is_beta_user', 'beta_expires_at'] then
    raise exception 'Billing and beta fields can only be changed by Centravity' using errcode = '42501';
  end if;
  if 'custom_roles' = any(v_changed) and not public.user_is_agency_owner_admin(old.id) then
    raise exception 'Only an agency owner or admin can change roles and permissions' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists agencies_guard_sensitive_columns on public.agencies;
create trigger agencies_guard_sensitive_columns
  before update on public.agencies
  for each row execute function public.guard_agencies_sensitive_columns();

-- =============================================================================
-- offices: the live "Owner Isolation - Manage Offices" (FOR ALL, role = 'owner') stays for
-- insert/delete. UPDATE also opens to whoever the Settings tab is shown to
-- (custom_roles.manage_settings ?? owner/admin) so admin Branch Settings saves stop matching 0 rows.
-- =============================================================================
create or replace function public.user_can_manage_offices(p_agency_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select p.role in ('owner', 'admin')
             or coalesce(
               (
                 select (r->'permissions'->'manage_settings') = 'true'::jsonb
                   from jsonb_array_elements(
                          case when jsonb_typeof(to_jsonb(a.custom_roles)) = 'array' then to_jsonb(a.custom_roles) else '[]'::jsonb end
                        ) as r
                  where r->>'id' = p.role::text
                  limit 1
               ),
               false
             )
        from public.profiles p
        join public.agencies a on a.id = p.agency_id
       where p.id = auth.uid()
         and p.agency_id = p_agency_id
         and coalesce(p.is_archived, false) = false
    ),
    false
  );
$$;

revoke all on function public.user_can_manage_offices(uuid) from public;
grant execute on function public.user_can_manage_offices(uuid) to authenticated;

drop policy if exists offices_update_settings on public.offices;
create policy offices_update_settings
  on public.offices for update to authenticated
  using (public.user_can_manage_offices(agency_id))
  with check (public.user_can_manage_offices(agency_id));

-- =============================================================================
-- Adjacent open policies.
-- =============================================================================
drop policy if exists "Allow logged-in users full access" on public.manual_bonuses;
drop policy if exists manual_bonuses_agency_select on public.manual_bonuses;
drop policy if exists manual_bonuses_agency_insert on public.manual_bonuses;
drop policy if exists manual_bonuses_agency_update on public.manual_bonuses;
drop policy if exists manual_bonuses_agency_delete on public.manual_bonuses;

create policy manual_bonuses_agency_select
  on public.manual_bonuses for select to authenticated
  using (public.user_is_active_member(agency_id));
create policy manual_bonuses_agency_insert
  on public.manual_bonuses for insert to authenticated
  with check (public.user_is_active_member(agency_id));
create policy manual_bonuses_agency_update
  on public.manual_bonuses for update to authenticated
  using (public.user_is_active_member(agency_id))
  with check (public.user_is_active_member(agency_id));
create policy manual_bonuses_agency_delete
  on public.manual_bonuses for delete to authenticated
  using (public.user_is_active_member(agency_id));

-- "Agency can view comp plans" (same agency) stays.
drop policy if exists "Allow team to read comp plans" on public.comp_plans;

drop policy if exists "Authenticated users can update platform_settings" on public.platform_settings;
drop policy if exists platform_settings_godmode_update on public.platform_settings;
create policy platform_settings_godmode_update
  on public.platform_settings for update to authenticated
  using (public.is_godmode_admin())
  with check (public.is_godmode_admin());

-- The app itself only touches waitlist with the service role (app/actions/waitlist.ts, onboarding.ts).
drop policy if exists "Authenticated users can read waitlist" on public.waitlist;
drop policy if exists "Authenticated users can update waitlist" on public.waitlist;
drop policy if exists "Authenticated users can insert waitlist" on public.waitlist;
drop policy if exists waitlist_godmode_select on public.waitlist;
drop policy if exists waitlist_godmode_update on public.waitlist;
drop policy if exists waitlist_authenticated_insert on public.waitlist;
create policy waitlist_godmode_select
  on public.waitlist for select to authenticated
  using (public.is_godmode_admin());
create policy waitlist_godmode_update
  on public.waitlist for update to authenticated
  using (public.is_godmode_admin())
  with check (public.is_godmode_admin());
create policy waitlist_authenticated_insert
  on public.waitlist for insert to authenticated
  with check (status = 'pending' and invite_token is null);

-- feedback is the TallyBound-wide Community Board (every agency reads every post), so its status is
-- Centravity's to set, not any agency owner's. There's no edit-your-own-post UI; insert stays
-- "Anyone can submit feedback" (auth.uid() = user_id).
drop policy if exists "Owners can update feedback status" on public.feedback;
drop policy if exists feedback_godmode_update on public.feedback;
create policy feedback_godmode_update
  on public.feedback for update to authenticated
  using (public.is_godmode_admin())
  with check (public.is_godmode_admin());

-- =============================================================================
-- Registration RPCs. They used to write a profile for ANY target_user_id / agency (and, for
-- force_profile_setup, ANY role) with no caller check, executable by anon. The legacy "Register as
-- Agency Owner" / "Join as Producer" form calls the first two right after supabase.auth.signUp(),
-- which returns a session - so the caller is always the target. force_profile_setup has no callers.
-- =============================================================================
create or replace function public.register_agency_owner(
  target_user_id uuid, new_first_name text, new_last_name text, new_agency_name text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  new_agency_id uuid;
  new_office_id uuid;
begin
  if v_uid is null or target_user_id is distinct from v_uid then
    raise exception 'You can only register your own account' using errcode = '42501';
  end if;
  if exists (select 1 from public.profiles where id = v_uid) then
    raise exception 'This account already belongs to an agency' using errcode = '42501';
  end if;
  if nullif(btrim(coalesce(new_agency_name, '')), '') is null then
    raise exception 'Agency name is required' using errcode = '22023';
  end if;

  insert into public.agencies (name) values (btrim(new_agency_name)) returning id into new_agency_id;
  insert into public.offices (agency_id, name) values (new_agency_id, 'Main Office') returning id into new_office_id;
  insert into public.profiles (id, agency_id, office_id, first_name, last_name, role, monthly_base_salary)
  values (v_uid, new_agency_id, new_office_id,
          coalesce(nullif(btrim(new_first_name), ''), 'Agency'), coalesce(nullif(btrim(new_last_name), ''), 'Owner'),
          'owner', 0);
end;
$$;

create or replace function public.register_agency_producer(
  target_user_id uuid, target_agency_id uuid, new_first_name text, new_last_name text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  target_office_id uuid;
begin
  if v_uid is null or target_user_id is distinct from v_uid then
    raise exception 'You can only register your own account' using errcode = '42501';
  end if;
  if exists (select 1 from public.profiles where id = v_uid) then
    raise exception 'This account already belongs to an agency' using errcode = '42501';
  end if;
  if not exists (select 1 from public.agencies where id = target_agency_id) then
    raise exception 'That invite code doesn''t match any agency' using errcode = 'P0002';
  end if;

  select id into target_office_id from public.offices where agency_id = target_agency_id order by id limit 1;

  insert into public.profiles (id, agency_id, office_id, first_name, last_name, role, monthly_base_salary)
  values (v_uid, target_agency_id, target_office_id,
          coalesce(nullif(btrim(new_first_name), ''), 'New'), coalesce(nullif(btrim(new_last_name), ''), 'Producer'),
          'producer', 0);
end;
$$;

revoke all on function public.register_agency_owner(uuid, text, text, text) from public, anon;
revoke all on function public.register_agency_producer(uuid, uuid, text, text) from public, anon;
grant execute on function public.register_agency_owner(uuid, text, text, text) to authenticated;
grant execute on function public.register_agency_producer(uuid, uuid, text, text) to authenticated;

do $$
begin
  if to_regprocedure('public.force_profile_setup(uuid,uuid,uuid,text,text,text)') is not null then
    revoke all on function public.force_profile_setup(uuid, uuid, uuid, text, text, text) from public, anon, authenticated;
    grant execute on function public.force_profile_setup(uuid, uuid, uuid, text, text, text) to service_role;
  end if;
end $$;
