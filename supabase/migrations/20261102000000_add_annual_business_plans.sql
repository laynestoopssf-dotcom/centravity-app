-- =============================================================================
-- Annual Business Plan: one row per agency + office + calendar year holding that office's full set of
-- targets (everything the onboarding wizard collects), so a calendar-year rollover doesn't silently
-- reuse - or overwrite - last year's numbers, and multi-location agencies plan each location separately.
--
-- IDENTITY / HISTORY
--   unique (agency_id, office_id, plan_year): any number of offices, any number of years - rows are only
--   ever added per year (never rotated out), so history is unbounded.
--
-- DEPLOYMENT
--   is_deployed = false  -> the plan is a DRAFT: saving a plan never touches live data.
--   public.deploy_annual_business_plan(plan_id) ("Push to Live") copies the plan onto the live scoreboard
--   inputs in one transaction and flips is_deployed = true. The editor resets is_deployed to false on every
--   save, so an edited-after-deploy plan prompts a re-push.
--
-- JSONB SHAPES (mirror the onboarding wizard / Settings -> Office Locations fields; all numbers)
--   annual_production_targets {"premium": $, "life_apps": n, "auto_apps": n, "fire_apps": n,
--                              "commercial_apps": n, "health_apps": n}
--   commission_and_book       {"base_rates": {"auto","fire","life","health": %},
--                              "book_size":  {"auto","fire","life","health": $}}
--   lapse_cancel_rates        {"prior_pif": {"auto","fire","life","health": n},
--                              "last_month": {"auto","fire": %},
--                              "ytd": {"auto","fire","global": %}}
--   aec_targets               {"base_rate": %, "auto_gain": {"min","max"}, "fire_gain": {"min","max"},
--                              "fs_comm": {"min","max": $}}
--   baseline_pif {"auto","fire","life"}  mirror of lapse_cancel_rates.prior_pif (what the Executive Cockpit reads)
--   gain_targets {"auto","fire","life"}  net PIF gain targeted for the year
--   producer_targets {"<profiles.id>": monthly bound-app goal}
--   premium_goals {"auto","fire","life","health","commercial": $ per line}     revenue_goal numeric ($)
--
-- The Executive Cockpit reads strictly the row whose plan_year matches the year being viewed, per office.
-- When the new calendar year has no row for an office yet, the app (NOT the database - nothing is
-- auto-inserted) falls back to that office's most recent earlier row and shows owners/admins a "finalize"
-- banner. See utils/annualPlan.ts and components/dashboard/AnnualPlanBanner.tsx.
--
-- ACCESS: owners and admins, plus any custom role an agency has explicitly granted manage_settings -
-- the same people who can open Settings. Producers/service reps can neither read nor write plans.
--
-- Safe to run multiple times, including on a database that already ran an EARLIER version of this file
-- (the "catch-up" section below adds whatever is missing).
-- =============================================================================

create extension if not exists pgcrypto;

create table if not exists public.annual_business_plans (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null references public.agencies(id) on delete cascade,
  office_id uuid not null references public.offices(id) on delete cascade,
  plan_year integer not null,
  baseline_pif jsonb not null default '{"auto": 0, "fire": 0, "life": 0}'::jsonb,
  gain_targets jsonb not null default '{"auto": 0, "fire": 0, "life": 0}'::jsonb,
  producer_targets jsonb not null default '{}'::jsonb,
  premium_goals jsonb not null default '{"auto": 0, "fire": 0, "life": 0, "health": 0, "commercial": 0}'::jsonb,
  revenue_goal numeric not null default 0,
  annual_production_targets jsonb not null default '{}'::jsonb,
  commission_and_book jsonb not null default '{}'::jsonb,
  lapse_cancel_rates jsonb not null default '{}'::jsonb,
  aec_targets jsonb not null default '{}'::jsonb,
  is_deployed boolean not null default false,
  deployed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint annual_business_plans_year_check check (plan_year between 2000 and 2200),
  constraint annual_business_plans_revenue_goal_check check (revenue_goal >= 0),
  constraint annual_business_plans_agency_office_year_key unique (agency_id, office_id, plan_year)
);

-- -----------------------------------------------------------------------------
-- Catch-up for a database that already has an earlier version of this table (no office_id / expanded JSONB).
-- Every statement is a no-op on a freshly created table.
-- -----------------------------------------------------------------------------
alter table public.annual_business_plans add column if not exists office_id uuid references public.offices(id) on delete cascade;
alter table public.annual_business_plans add column if not exists premium_goals jsonb not null default '{"auto": 0, "fire": 0, "life": 0, "health": 0, "commercial": 0}'::jsonb;
alter table public.annual_business_plans add column if not exists revenue_goal numeric not null default 0;
alter table public.annual_business_plans add column if not exists annual_production_targets jsonb not null default '{}'::jsonb;
alter table public.annual_business_plans add column if not exists commission_and_book jsonb not null default '{}'::jsonb;
alter table public.annual_business_plans add column if not exists lapse_cancel_rates jsonb not null default '{}'::jsonb;
alter table public.annual_business_plans add column if not exists aec_targets jsonb not null default '{}'::jsonb;
alter table public.annual_business_plans add column if not exists is_deployed boolean not null default false;
alter table public.annual_business_plans add column if not exists deployed_at timestamptz;

-- Rows from the earlier agency-wide version have no office: attach them to the agency's first office, then
-- require office_id (only when nothing is left unattached, so this can never fail the migration).
update public.annual_business_plans p
   set office_id = (select o.id from public.offices o where o.agency_id = p.agency_id order by o.id limit 1)
 where p.office_id is null;

do $$
begin
  if not exists (select 1 from public.annual_business_plans where office_id is null) then
    alter table public.annual_business_plans alter column office_id set not null;
  end if;

  -- Uniqueness moves from (agency_id, plan_year) to (agency_id, office_id, plan_year).
  alter table public.annual_business_plans drop constraint if exists annual_business_plans_agency_year_key;
  if not exists (select 1 from pg_constraint where conname = 'annual_business_plans_agency_office_year_key'
                  and conrelid = 'public.annual_business_plans'::regclass) then
    alter table public.annual_business_plans
      add constraint annual_business_plans_agency_office_year_key unique (agency_id, office_id, plan_year);
  end if;

  -- Range checks from the CREATE TABLE above, for a table that predates them.
  if not exists (select 1 from pg_constraint where conname = 'annual_business_plans_year_check'
                  and conrelid = 'public.annual_business_plans'::regclass) then
    alter table public.annual_business_plans
      add constraint annual_business_plans_year_check check (plan_year between 2000 and 2200);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'annual_business_plans_revenue_goal_check'
                  and conrelid = 'public.annual_business_plans'::regclass) then
    alter table public.annual_business_plans
      add constraint annual_business_plans_revenue_goal_check check (revenue_goal >= 0);
  end if;

  -- Every JSONB column must be an object.
  if not exists (select 1 from pg_constraint where conname = 'annual_business_plans_jsonb_objects'
                  and conrelid = 'public.annual_business_plans'::regclass) then
    alter table public.annual_business_plans add constraint annual_business_plans_jsonb_objects check (
      jsonb_typeof(baseline_pif) = 'object'
      and jsonb_typeof(gain_targets) = 'object'
      and jsonb_typeof(producer_targets) = 'object'
      and jsonb_typeof(premium_goals) = 'object'
      and jsonb_typeof(annual_production_targets) = 'object'
      and jsonb_typeof(commission_and_book) = 'object'
      and jsonb_typeof(lapse_cancel_rates) = 'object'
      and jsonb_typeof(aec_targets) = 'object'
    );
  end if;
end $$;

-- Drop the earlier per-column object checks (superseded by annual_business_plans_jsonb_objects above).
alter table public.annual_business_plans drop constraint if exists annual_business_plans_baseline_pif_object;
alter table public.annual_business_plans drop constraint if exists annual_business_plans_gain_targets_object;
alter table public.annual_business_plans drop constraint if exists annual_business_plans_producer_targets_object;
alter table public.annual_business_plans drop constraint if exists annual_business_plans_premium_goals_object;

comment on table public.annual_business_plans is
  'Per-agency, per-office, per-calendar-year targets (production, commission/book, lapse, AEC, PIF, premium, revenue, producer goals). is_deployed=false is a draft; deploy_annual_business_plan() pushes it to the live scoreboard. Missing year => app falls back to the office''s latest earlier year and prompts owners/admins to finalize.';
comment on column public.annual_business_plans.office_id is 'The location this plan is for. unique (agency_id, office_id, plan_year).';
comment on column public.annual_business_plans.is_deployed is 'false = draft / edited since last push; true = copied onto the live scoreboard by deploy_annual_business_plan().';
comment on column public.annual_business_plans.annual_production_targets is '{"premium","life_apps","auto_apps","fire_apps","commercial_apps","health_apps"}';
comment on column public.annual_business_plans.commission_and_book is '{"base_rates":{auto,fire,life,health %},"book_size":{auto,fire,life,health $}}';
comment on column public.annual_business_plans.lapse_cancel_rates is '{"prior_pif":{auto,fire,life,health},"last_month":{auto,fire %},"ytd":{auto,fire,global %}}';
comment on column public.annual_business_plans.aec_targets is '{"base_rate":%, "auto_gain":{min,max}, "fire_gain":{min,max}, "fs_comm":{min,max $}}';
comment on column public.annual_business_plans.baseline_pif is '{"auto","fire","life"} - mirror of lapse_cancel_rates.prior_pif.';
comment on column public.annual_business_plans.gain_targets is '{"auto","fire","life"} net PIF gain targeted for plan_year.';
comment on column public.annual_business_plans.producer_targets is '{"<profile uuid>": monthly bound-app goal} for plan_year.';
comment on column public.annual_business_plans.premium_goals is '{"auto","fire","life","health","commercial"} annual premium goal ($) per line.';
comment on column public.annual_business_plans.revenue_goal is 'Target total agency revenue ($) for plan_year.';

-- -----------------------------------------------------------------------------
-- Permission helpers. SECURITY DEFINER (pinned search_path): each only ever inspects auth.uid()'s own
-- profile row / the given office, regardless of the caller's RLS on those tables.
--
-- user_can_manage_annual_plan(agency) - owner/admin of that agency, or a custom role the agency has
-- explicitly granted manage_settings.
-- -----------------------------------------------------------------------------
create or replace function public.user_can_manage_annual_plan(p_agency_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select
        p.role::text in ('owner', 'admin')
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
    ),
    false
  );
$$;

revoke all on function public.user_can_manage_annual_plan(uuid) from public;
grant execute on function public.user_can_manage_annual_plan(uuid) to authenticated;

-- office_in_agency(office, agency) - a plan row can't point at another agency's office.
create or replace function public.office_in_agency(p_office_id uuid, p_agency_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.offices o where o.id = p_office_id and o.agency_id = p_agency_id);
$$;

revoke all on function public.office_in_agency(uuid, uuid) from public;
grant execute on function public.office_in_agency(uuid, uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- Row level security
-- -----------------------------------------------------------------------------
alter table public.annual_business_plans enable row level security;

drop policy if exists "annual_business_plans_select" on public.annual_business_plans;
create policy "annual_business_plans_select" on public.annual_business_plans
  for select using (public.user_can_manage_annual_plan(agency_id));

drop policy if exists "annual_business_plans_insert" on public.annual_business_plans;
create policy "annual_business_plans_insert" on public.annual_business_plans
  for insert with check (
    public.user_can_manage_annual_plan(agency_id)
    and public.office_in_agency(office_id, agency_id)
  );

drop policy if exists "annual_business_plans_update" on public.annual_business_plans;
create policy "annual_business_plans_update" on public.annual_business_plans
  for update using (public.user_can_manage_annual_plan(agency_id))
  with check (
    public.user_can_manage_annual_plan(agency_id)
    and public.office_in_agency(office_id, agency_id)
  );

drop policy if exists "annual_business_plans_delete" on public.annual_business_plans;
create policy "annual_business_plans_delete" on public.annual_business_plans
  for delete using (public.user_can_manage_annual_plan(agency_id));

-- -----------------------------------------------------------------------------
-- deploy_annual_business_plan(plan_id) - "Push to Live Scoreboard". ONE transaction (a plpgsql function
-- body is atomic), so a failure anywhere leaves live data and is_deployed untouched.
--
--   1. profiles.monthly_target_bound = each producer in plan.producer_targets (this agency only;
--      producers not in the plan are left alone).
--   2. The plan office's LIVE targets (offices.*) = the plan's production targets, commission & book size,
--      lapse/PIF figures and AEC settings. Only numeric keys present in the plan are written, and only
--      columns that exist in this database (e.g. prior_pif_life/health come from an optional script), so a
--      partially-filled or older plan never nulls out live values.
--   3. agencies.current_vc_rate (the agency-level fallback AEC base rate) follows the plan when the agency
--      has exactly one office, matching what onboarding wrote.
--   4. annual_business_plans.is_deployed = true, deployed_at = now().
--
-- Authorization: the caller must satisfy user_can_manage_annual_plan() for the plan's agency.
-- Returns producer_ids (the profiles actually updated in step 1). The caller (utils/annualPlanApi.ts
-- syncSmartMathGoals) immediately re-derives and saves those producers' daily/weekly goal columns with
-- utils/goalMath.ts - the reverse funnel lives in TypeScript, not here - skipping Manual Override producers.
-- -----------------------------------------------------------------------------
create or replace function public.deploy_annual_business_plan(p_plan_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan public.annual_business_plans%rowtype;
  v_map jsonb;
  v_key text;
  v_val jsonb;
  v_sets text[] := '{}';
  v_cols text[] := '{}';
  v_producers integer := 0;
  v_producer_ids text[] := '{}';
  v_rows integer;
  v_offices integer;
  v_vc jsonb;
begin
  select * into v_plan from public.annual_business_plans where id = p_plan_id for update;
  if not found then
    raise exception 'Annual plan not found' using errcode = 'P0002';
  end if;

  if auth.uid() is null or not public.user_can_manage_annual_plan(v_plan.agency_id) then
    raise exception 'Not authorized to deploy this plan' using errcode = '42501';
  end if;

  -- 1. Producer monthly app targets.
  for v_key, v_val in select key, to_jsonb(value) from jsonb_each_text(v_plan.producer_targets) loop
    if (v_val #>> '{}') ~ '^[0-9]+(\.[0-9]+)?$' then
      update public.profiles
         set monthly_target_bound = round((v_val #>> '{}')::numeric)::integer
       where id::text = v_key
         and agency_id = v_plan.agency_id;
      get diagnostics v_rows = row_count;
      v_producers := v_producers + v_rows;
      if v_rows > 0 then
        v_producer_ids := v_producer_ids || v_key;
      end if;
    end if;
  end loop;

  -- 2. Live office targets. plan JSON path -> offices column.
  v_map := jsonb_build_object(
    'annual_target_premium',         v_plan.annual_production_targets->'premium',
    'annual_target_auto_apps',       v_plan.annual_production_targets->'auto_apps',
    'annual_target_fire_apps',       v_plan.annual_production_targets->'fire_apps',
    'annual_target_life_apps',       v_plan.annual_production_targets->'life_apps',
    'annual_target_commercial_apps', v_plan.annual_production_targets->'commercial_apps',
    'annual_target_health_apps',     v_plan.annual_production_targets->'health_apps',
    'base_comm_auto',                v_plan.commission_and_book->'base_rates'->'auto',
    'base_comm_fire',                v_plan.commission_and_book->'base_rates'->'fire',
    'base_comm_life',                v_plan.commission_and_book->'base_rates'->'life',
    'base_comm_health',              v_plan.commission_and_book->'base_rates'->'health',
    'book_size_auto',                v_plan.commission_and_book->'book_size'->'auto',
    'book_size_fire',                v_plan.commission_and_book->'book_size'->'fire',
    'book_size_life',                v_plan.commission_and_book->'book_size'->'life',
    'book_size_health',              v_plan.commission_and_book->'book_size'->'health',
    'prior_pif_auto',                v_plan.lapse_cancel_rates->'prior_pif'->'auto',
    'prior_pif_fire',                v_plan.lapse_cancel_rates->'prior_pif'->'fire',
    'prior_pif_life',                v_plan.lapse_cancel_rates->'prior_pif'->'life',
    'prior_pif_health',              v_plan.lapse_cancel_rates->'prior_pif'->'health',
    'prev_month_lapse_auto',         v_plan.lapse_cancel_rates->'last_month'->'auto',
    'prev_month_lapse_fire',         v_plan.lapse_cancel_rates->'last_month'->'fire',
    'ytd_lapse_cancel_auto',         v_plan.lapse_cancel_rates->'ytd'->'auto',
    'ytd_lapse_cancel_fire',         v_plan.lapse_cancel_rates->'ytd'->'fire',
    'ytd_lapse_cancel_rate',         v_plan.lapse_cancel_rates->'ytd'->'global',
    'current_vc_rate',               v_plan.aec_targets->'base_rate',
    'vc_min_auto_gain',              v_plan.aec_targets->'auto_gain'->'min',
    'vc_max_auto_gain',              v_plan.aec_targets->'auto_gain'->'max',
    'vc_min_fire_gain',              v_plan.aec_targets->'fire_gain'->'min',
    'vc_max_fire_gain',              v_plan.aec_targets->'fire_gain'->'max',
    'vc_min_fs_comm',                v_plan.aec_targets->'fs_comm'->'min',
    'vc_max_fs_comm',                v_plan.aec_targets->'fs_comm'->'max'
  );

  for v_key, v_val in select key, value from jsonb_each(v_map) loop
    -- Only numbers that were actually provided, into columns that actually exist here.
    if jsonb_typeof(v_val) = 'number'
       and exists (
         select 1 from information_schema.columns c
          where c.table_schema = 'public' and c.table_name = 'offices' and c.column_name = v_key
       ) then
      v_sets := v_sets || format('%I = %s', v_key, v_val #>> '{}');
      v_cols := v_cols || v_key;
    end if;
  end loop;

  if array_length(v_sets, 1) is not null then
    execute format(
      'update public.offices set %s where id = $1 and agency_id = $2',
      array_to_string(v_sets, ', ')
    ) using v_plan.office_id, v_plan.agency_id;
  end if;

  -- 3. Agency-level fallback AEC base rate (single-office agencies only).
  v_vc := v_plan.aec_targets->'base_rate';
  select count(*) into v_offices from public.offices where agency_id = v_plan.agency_id;
  if v_offices = 1 and jsonb_typeof(v_vc) = 'number' then
    update public.agencies set current_vc_rate = (v_vc #>> '{}')::numeric where id = v_plan.agency_id;
  end if;

  -- 4. Mark deployed.
  update public.annual_business_plans
     set is_deployed = true, deployed_at = now(), updated_at = now()
   where id = v_plan.id;

  return jsonb_build_object(
    'plan_id', v_plan.id,
    'plan_year', v_plan.plan_year,
    'office_id', v_plan.office_id,
    'producers_updated', v_producers,
    'producer_ids', to_jsonb(v_producer_ids),
    'office_columns_updated', to_jsonb(v_cols)
  );
end;
$$;

revoke all on function public.deploy_annual_business_plan(uuid) from public;
grant execute on function public.deploy_annual_business_plan(uuid) to authenticated;

comment on function public.deploy_annual_business_plan(uuid) is
  'Push to Live: writes an annual plan onto profiles.monthly_target_bound and the plan office''s live targets, then sets is_deployed = true. Atomic; requires manage-settings-level access in the plan''s agency.';
