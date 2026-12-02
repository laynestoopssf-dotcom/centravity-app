-- =============================================================================
-- AEC 2.0 (2027+ Additional Earned Comp) + Life PIF / lapse + one Life billing source of truth.
--
--   1. offices: prior_pif_life (already on most databases via scripts/add_onboarding_step4_5_columns.sql),
--      prev_month_lapse_life, ytd_lapse_cancel_life - the Life twins of prior_pif_auto / prev_month_lapse_auto /
--      ytd_lapse_cancel_auto. annual_business_plans carries them as lapse_cancel_rates.prior_pif.life /
--      .last_month.life / .ytd.life (jsonb - no column change needed there).
--   2. aec_v2_config jsonb on offices (live) and annual_business_plans (plan_year >= 2027). Shape (see
--      aec_v2_default_config / aec_v2_normalize_config and utils/aec2Math.ts):
--        {"max_rate_cap": 4.00, "prior_year_life_credit_carryover": 0,
--         "benchmarks": {"auto_net_gain": {"min","target","max","available_rate": 1.25}, ...9 rows}}
--      Every min/target/max defaults to null (unconfigured), never 0. The legacy 2026 3-bucket columns
--      (current_vc_rate, vc_min_*/vc_max_*) are untouched; current_vc_rate stays the live Base AEC Rate for both.
--   3. policies.billing_frequency <-> payment_cycle stay aligned for Life rows (trigger + one-time backfill).
--      For Life, payment_cycle has only ever meant "paid in full" ('annual') vs installments ('monthly') - the
--      old Agent Dashboard / Cockpit carryover read it that way - so billing_frequency is now the source of truth
--      and payment_cycle mirrors it for anything that still reads it.
--   4. deploy_annual_business_plan: plan_year >= 2027 writes aec_v2_config (+ base rate, Life PIF/lapse) onto
--      the office; plan_year <= 2026 still writes the legacy vc_* columns.
--   5. ips_office_new_money_totals(year, as_of): office-level IPS New Money aggregates (no client rows) for the
--      AEC 2.0 scorecard, owners/admins only.
--
-- Requires 20261201000000_add_ips_and_life_billing.sql (billing_frequency, ips_* tables). Idempotent.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 2. AEC 2.0 config shape. Defined first: offices.aec_v2_config defaults to it.
-- -----------------------------------------------------------------------------
create or replace function public.aec_v2_default_config()
returns jsonb
language sql
immutable
set search_path = public
as $$
  select '{
    "max_rate_cap": 4.00,
    "prior_year_life_credit_carryover": 0,
    "benchmarks": {
      "auto_net_gain":          {"min": null, "target": null, "max": null, "available_rate": 1.25},
      "auto_production":        {"min": null, "max": null, "available_rate": 0.75},
      "fire_net_gain":          {"min": null, "target": null, "max": null, "available_rate": 1.25},
      "fire_production":        {"min": null, "max": null, "available_rate": 0.75},
      "fs_pc_production":       {"min": null},
      "life_pif_gain":          {"min": null, "max": null, "available_rate": 0.50},
      "net_paid_life_policies": {"min": null, "max": null, "available_rate": 0.50},
      "life_premium_credits":   {"min": null, "max": null, "available_rate": 1.00},
      "ips_new_money":          {"min": null, "max": null, "available_rate": 0.50}
    }
  }'::jsonb;
$$;

-- Coerces any jsonb into exactly the default shape: unknown keys dropped, each row keeps only its own fields,
-- non-numeric min/target/max -> null (blank, NOT 0), count rows rounded to integers (negatives allowed),
-- invalid/negative available_rate or max_rate_cap -> default.
create or replace function public.aec_v2_normalize_config(p_config jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_default jsonb := public.aec_v2_default_config();
  v_src jsonb := case when jsonb_typeof(p_config) = 'object' then p_config else '{}'::jsonb end;
  v_src_rows jsonb;
  v_rows jsonb := '{}'::jsonb;
  v_key text;
  v_default_row jsonb;
  v_src_row jsonb;
  v_row jsonb;
  v_field text;
  v_val jsonb;
  v_numeric_rows constant text[] := array['life_premium_credits', 'ips_new_money'];
begin
  v_src_rows := case when jsonb_typeof(v_src->'benchmarks') = 'object' then v_src->'benchmarks' else '{}'::jsonb end;

  for v_key, v_default_row in select key, value from jsonb_each(v_default->'benchmarks') loop
    v_src_row := case when jsonb_typeof(v_src_rows->v_key) = 'object' then v_src_rows->v_key else '{}'::jsonb end;
    v_row := '{}'::jsonb;
    for v_field in select jsonb_object_keys(v_default_row) loop
      v_val := v_src_row->v_field;
      if v_field = 'available_rate' then
        v_row := v_row || jsonb_build_object(v_field,
          case when jsonb_typeof(v_val) = 'number' and (v_val #>> '{}')::numeric >= 0 then v_val else v_default_row->v_field end);
      elsif jsonb_typeof(v_val) = 'number' then
        v_row := v_row || jsonb_build_object(v_field,
          case when v_key = any(v_numeric_rows) then v_val else to_jsonb(round((v_val #>> '{}')::numeric)::bigint) end);
      else
        v_row := v_row || jsonb_build_object(v_field, 'null'::jsonb);
      end if;
    end loop;
    v_rows := v_rows || jsonb_build_object(v_key, v_row);
  end loop;

  return jsonb_build_object(
    'max_rate_cap',
      case when jsonb_typeof(v_src->'max_rate_cap') = 'number' and (v_src->>'max_rate_cap')::numeric >= 0
           then v_src->'max_rate_cap' else v_default->'max_rate_cap' end,
    'prior_year_life_credit_carryover',
      case when jsonb_typeof(v_src->'prior_year_life_credit_carryover') = 'number'
           then v_src->'prior_year_life_credit_carryover' else v_default->'prior_year_life_credit_carryover' end,
    'benchmarks', v_rows
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 1 + 2. Columns
-- -----------------------------------------------------------------------------
alter table public.offices add column if not exists prior_pif_life numeric not null default 0;
alter table public.offices add column if not exists prev_month_lapse_life numeric not null default 0;
alter table public.offices add column if not exists ytd_lapse_cancel_life numeric not null default 0;
alter table public.offices add column if not exists aec_v2_config jsonb not null default public.aec_v2_default_config();

alter table public.annual_business_plans add column if not exists aec_v2_config jsonb not null default '{}'::jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'offices_aec_v2_config_object'
                  and conrelid = 'public.offices'::regclass) then
    alter table public.offices add constraint offices_aec_v2_config_object check (jsonb_typeof(aec_v2_config) = 'object');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'annual_business_plans_aec_v2_config_object'
                  and conrelid = 'public.annual_business_plans'::regclass) then
    alter table public.annual_business_plans
      add constraint annual_business_plans_aec_v2_config_object check (jsonb_typeof(aec_v2_config) = 'object');
  end if;
end $$;

comment on column public.offices.prev_month_lapse_life is 'Life lapse/cancel rate (%) last month - Life twin of prev_month_lapse_auto.';
comment on column public.offices.ytd_lapse_cancel_life is 'Life YTD lapse/cancel rate (%) - Life twin of ytd_lapse_cancel_auto. Drives AEC 2.0 Life PIF Gain.';
comment on column public.offices.aec_v2_config is
  'Live AEC 2.0 (2027+) benchmarks: {"max_rate_cap","prior_year_life_credit_carryover","benchmarks":{9 rows}} - see aec_v2_default_config(). Legacy 2026 AEC stays in vc_*; current_vc_rate is the Base AEC Rate for both.';
comment on column public.annual_business_plans.aec_v2_config is
  'AEC 2.0 benchmarks for plan_year >= 2027 (same shape as offices.aec_v2_config). Ignored for plan_year <= 2026, which use aec_targets.';
comment on column public.annual_business_plans.lapse_cancel_rates is
  '{"prior_pif":{auto,fire,life,health},"last_month":{auto,fire,life %},"ytd":{auto,fire,life,global %}}';

-- -----------------------------------------------------------------------------
-- 3. Life billing: billing_frequency is the source of truth; payment_cycle mirrors it.
-- -----------------------------------------------------------------------------
-- Same rule as utils/productLines.ts resolveParentLine: exact (trimmed, case-insensitive) match against the
-- agency's custom_product_lines first, then the Commercial > Health > Life > Auto > Fire substring fallback.
create or replace function public.policy_parent_line(p_agency_id uuid, p_product_line text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select e->>'parent'
        from public.agencies a,
             jsonb_array_elements(
               case when jsonb_typeof(to_jsonb(a.custom_product_lines)) = 'array' then to_jsonb(a.custom_product_lines) else '[]'::jsonb end
             ) e
       where a.id = p_agency_id
         and jsonb_typeof(e) = 'object'
         and lower(btrim(e->>'name')) = lower(btrim(p_product_line))
       limit 1
    ),
    case
      when p_product_line ilike '%commercial%' then 'Commercial'
      when p_product_line ilike '%health%' then 'Health'
      when p_product_line ilike '%life%' then 'Life'
      when p_product_line ilike '%auto%' then 'Auto'
      when p_product_line ilike '%fire%' then 'Fire'
      else p_product_line
    end
  );
$$;

revoke all on function public.policy_parent_line(uuid, text) from public;
grant execute on function public.policy_parent_line(uuid, text) to authenticated;

--   UPDATE that changes billing_frequency  -> payment_cycle := annual ? 'annual' : 'monthly'
--   UPDATE that changes only payment_cycle -> billing_frequency := 'annual' | keep an installment mode | 'monthly'
--                                             (a legacy editor that only knows the 6/12-month toggle)
--   INSERT / anything else (e.g. product_line became Life): a non-default billing_frequency was chosen on
--     purpose and wins; the default 'annual' paired with payment_cycle 'monthly' is a legacy writer
--     (bulk historical import, demo simulator) -> 'monthly'.
-- Non-Life rows are never touched.
create or replace function public.policies_sync_life_billing()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_installments constant text[] := array['monthly', 'quarterly', 'semi_annual'];
begin
  if public.policy_parent_line(new.agency_id, new.product_line) is distinct from 'Life' then
    return new;
  end if;

  if tg_op = 'UPDATE' and new.billing_frequency is distinct from old.billing_frequency then
    new.payment_cycle := case when new.billing_frequency = 'annual' then 'annual' else 'monthly' end;
  elsif tg_op = 'UPDATE' and new.payment_cycle is distinct from old.payment_cycle then
    new.billing_frequency := case
      when new.payment_cycle = 'annual' then 'annual'
      when new.billing_frequency = any(v_installments) then new.billing_frequency
      else 'monthly'
    end;
  elsif new.billing_frequency = 'annual' and new.payment_cycle = 'monthly' then
    new.billing_frequency := 'monthly';
  elsif new.billing_frequency = any(v_installments) and new.payment_cycle is distinct from 'monthly' then
    new.payment_cycle := 'monthly';
  end if;
  return new;
end;
$$;

drop trigger if exists policies_sync_life_billing on public.policies;
create trigger policies_sync_life_billing
  before insert or update of billing_frequency, payment_cycle, product_line on public.policies
  for each row execute function public.policies_sync_life_billing();

-- One-time backfill (re-runs are no-ops): existing Life rows take their billing mode from payment_cycle, exactly
-- as the old carryover math read it, and installment Life rows get payment_cycle 'monthly'. Resolved once per
-- distinct (agency, product_line) rather than per row.
with life_lines as (
  select l.agency_id, l.product_line
    from (select distinct agency_id, product_line from public.policies) l
   where public.policy_parent_line(l.agency_id, l.product_line) = 'Life'
)
update public.policies p
   set billing_frequency = 'monthly'
  from life_lines l
 where p.agency_id = l.agency_id and p.product_line = l.product_line
   and p.payment_cycle = 'monthly' and p.billing_frequency = 'annual';

with life_lines as (
  select l.agency_id, l.product_line
    from (select distinct agency_id, product_line from public.policies) l
   where public.policy_parent_line(l.agency_id, l.product_line) = 'Life'
)
update public.policies p
   set payment_cycle = 'monthly'
  from life_lines l
 where p.agency_id = l.agency_id and p.product_line = l.product_line
   and p.billing_frequency in ('monthly', 'quarterly', 'semi_annual') and p.payment_cycle is distinct from 'monthly';

-- -----------------------------------------------------------------------------
-- 4. deploy_annual_business_plan - era-aware AEC.
--   Unchanged steps: producer monthly targets, office production/commission/book/PIF/lapse columns (only numeric
--   keys present in the plan, only columns that exist), single-office agencies.current_vc_rate, is_deployed.
--   New: Life lapse keys (last_month.life, ytd.life); plan_year <= 2026 writes the legacy vc_* AEC limits,
--   plan_year >= 2027 instead writes aec_v2_config (normalized). Both write current_vc_rate (Base AEC Rate).
-- -----------------------------------------------------------------------------
create or replace function public.deploy_annual_business_plan(p_plan_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan public.annual_business_plans%rowtype;
  v_is_v2 boolean;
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

  -- AEC 2.0 replaces the 3-bucket AEC from plan year 2027 (utils/aec2Math.ts AEC2_START_YEAR).
  v_is_v2 := v_plan.plan_year >= 2027;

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
    'prev_month_lapse_life',         v_plan.lapse_cancel_rates->'last_month'->'life',
    'ytd_lapse_cancel_auto',         v_plan.lapse_cancel_rates->'ytd'->'auto',
    'ytd_lapse_cancel_fire',         v_plan.lapse_cancel_rates->'ytd'->'fire',
    'ytd_lapse_cancel_life',         v_plan.lapse_cancel_rates->'ytd'->'life',
    'ytd_lapse_cancel_rate',         v_plan.lapse_cancel_rates->'ytd'->'global',
    'current_vc_rate',               v_plan.aec_targets->'base_rate'
  );
  if not v_is_v2 then
    v_map := v_map || jsonb_build_object(
      'vc_min_auto_gain', v_plan.aec_targets->'auto_gain'->'min',
      'vc_max_auto_gain', v_plan.aec_targets->'auto_gain'->'max',
      'vc_min_fire_gain', v_plan.aec_targets->'fire_gain'->'min',
      'vc_max_fire_gain', v_plan.aec_targets->'fire_gain'->'max',
      'vc_min_fs_comm',   v_plan.aec_targets->'fs_comm'->'min',
      'vc_max_fs_comm',   v_plan.aec_targets->'fs_comm'->'max'
    );
  end if;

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

  if v_is_v2 then
    v_sets := v_sets || format('aec_v2_config = %L::jsonb', public.aec_v2_normalize_config(v_plan.aec_v2_config)::text);
    v_cols := v_cols || 'aec_v2_config'::text;
  end if;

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
    'aec_version', case when v_is_v2 then 'aec_v2' else 'legacy' end,
    'producers_updated', v_producers,
    'producer_ids', to_jsonb(v_producer_ids),
    'office_columns_updated', to_jsonb(v_cols)
  );
end;
$$;

revoke all on function public.deploy_annual_business_plan(uuid) from public;
grant execute on function public.deploy_annual_business_plan(uuid) to authenticated;

comment on function public.deploy_annual_business_plan(uuid) is
  'Push to Live: writes an annual plan onto profiles.monthly_target_bound and the plan office''s live targets (plan_year >= 2027: aec_v2_config; <= 2026: legacy vc_* AEC), then sets is_deployed = true. Atomic; requires manage-settings-level access in the plan''s agency.';

-- -----------------------------------------------------------------------------
-- 5. ips_office_new_money_totals(year, as_of) - the AEC 2.0 scorecard's IPS New Money row.
-- SECURITY DEFINER so owners/admins without the Registered Rep flag still get their office totals, but it only
-- ever returns per-office sums for the caller's own agency: no client references, notes, or account rows.
-- Same rules as utils/ipsMath.ts: a month's draft counts when its schedule covers it and the account opened by
-- that month and wasn't closed/transferred before it; YTD = Jan 1 .. p_as_of (a past year is the full year, a
-- future year is empty). p_as_of is the caller's local date (defaults to the server's).
-- -----------------------------------------------------------------------------
create or replace function public.ips_office_new_money_totals(p_year integer, p_as_of date default current_date)
returns table (office_id uuid, ytd_new_money numeric, full_year_projected numeric)
language plpgsql
stable
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_agency uuid;
  v_year_start date;
  v_year_end date;
  v_ytd_last_month date;
  v_ytd_to date;
begin
  select p.agency_id into v_agency
    from public.profiles p
   where p.id = auth.uid()
     and coalesce(p.is_archived, false) = false
     and p.role::text in ('owner', 'admin');
  if v_agency is null then
    raise exception 'Not authorized for IPS totals' using errcode = '42501';
  end if;
  if p_year is null or p_year < 2000 or p_year > 2200 then
    raise exception 'Invalid year' using errcode = '22023';
  end if;

  v_year_start := make_date(p_year, 1, 1);
  v_year_end := make_date(p_year, 12, 31);
  if p_as_of is null or extract(year from p_as_of)::int > p_year then
    v_ytd_last_month := make_date(p_year, 12, 1);
    v_ytd_to := v_year_end;
  elsif extract(year from p_as_of)::int < p_year then
    v_ytd_last_month := null;
    v_ytd_to := null;
  else
    v_ytd_last_month := date_trunc('month', p_as_of)::date;
    v_ytd_to := p_as_of;
  end if;

  return query
  with months as (
    select generate_series(v_year_start, make_date(p_year, 12, 1), interval '1 month')::date as m
  ),
  drafts as (
    select a.office_id, mo.m, s.monthly_amount as amount
      from public.ips_accounts a
      join public.ips_contribution_schedules s on s.account_id = a.id
      join months mo
        on s.effective_start_month <= mo.m
       and (s.effective_end_month is null or s.effective_end_month >= mo.m)
     where a.agency_id = v_agency
       and date_trunc('month', a.opened_date)::date <= mo.m
       and (a.closed_date is null or date_trunc('month', a.closed_date)::date >= mo.m)
  ),
  deposits as (
    select a.office_id, d.funded_date, d.amount
      from public.ips_deposits d
      join public.ips_accounts a on a.id = d.account_id
     where a.agency_id = v_agency
       and d.funded_date between v_year_start and v_year_end
  ),
  money as (
    select dr.office_id,
           case when v_ytd_last_month is not null and dr.m <= v_ytd_last_month then dr.amount else 0 end as ytd,
           dr.amount as full_year
      from drafts dr
    union all
    select de.office_id,
           case when v_ytd_to is not null and de.funded_date <= v_ytd_to then de.amount else 0 end,
           de.amount
      from deposits de
  )
  select x.office_id, sum(x.ytd)::numeric, sum(x.full_year)::numeric
    from money x
   group by x.office_id;
end;
$$;

revoke all on function public.ips_office_new_money_totals(integer, date) from public;
grant execute on function public.ips_office_new_money_totals(integer, date) to authenticated;
