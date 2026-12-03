-- =============================================================================
-- IPS & Securities Phase 2: licensing, commission schedules, existing books, VUL in Life, Roam Credits and
-- Registered Rep comp plans.
-- -----------------------------------------------------------------------------
--   1. Roam naming: the legacy-prefixed Roam tier columns and their toggle on agencies are renamed to roam_* /
--      target_roam_active (matched by shape in the catalog; added fresh where they never existed).
--   2. agencies: ips_enabled master toggle + three license switches, ips_roam_credit_multiplier and the
--      ips_commission_config schedule tables (percent units). Agencies that already have IPS accounts are
--      switched on once, when the columns are first added.
--   3. offices: existing trail / annuity trail / advisory AUM books with their annual rates (decimal units).
--   4. profiles.is_iar_authorized (owner/admin only; implies is_registered_rep) + set_profile_iar_authorized.
--   5. policies: vul_target_premium (null = whole premium is target) and vul_non_commissionable_transfer.
--   6. ips_accounts: taxable_brokerage / plan_401k / variable_annuity types, comp_schedule (defaulted from the
--      account type), custom_upfront_rate / custom_annual_trail_rate overrides, non_commissionable_amount;
--      ips_deposits.custom_upfront_rate. A trigger enforces the license gates and the credited-rep rule
--      (agency owner or active Registered Rep; advisory_aum needs the owner or an IAR-authorized rep).
--   7. ips_create_account: a 13-argument signature with the comp fields. The 9-argument one stays and delegates.
--   8. ips_office_new_money_totals: excludes non_commissionable_amount (first-in, first-out across lump sums).
--   9. ips_rep_comp_plans: one IPS & Securities commission plan per rep. Readable by owner/admin, payroll
--      viewers and the rep; writable by owner/admin only.
--  10. ips_commission_feed(): payroll inputs without client references or notes.
--
-- Rates: ips_commission_config, custom_upfront_rate, custom_annual_trail_rate and rep plan rates are PERCENT
-- (2.25 = 2.25%). ips_roam_credit_multiplier and the office ips_existing_*_rate columns are DECIMAL (0.0015).
-- Fully idempotent; the app must ship together with this migration (the Roam column renames).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Roam tier columns.
-- -----------------------------------------------------------------------------
do $$
declare
  v_suffix text;
  v_matches text[];
begin
  foreach v_suffix in array array[
    'lvl1_apps', 'lvl1_life_cred', 'lvl1_total_cred',
    'lvl2_apps', 'lvl2_life_cred', 'lvl2_total_cred',
    'lvl3_apps', 'lvl3_life_cred', 'lvl3_total_cred',
    'exotic_apps', 'exotic_life_cred', 'exotic_total_cred',
    'exotic_plus_apps', 'exotic_plus_life_cred', 'exotic_plus_total_cred'
  ] loop
    continue when exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'agencies' and column_name = 'roam_' || v_suffix
    );
    select coalesce(array_agg(c.column_name::text), '{}') into v_matches
      from information_schema.columns c
     where c.table_schema = 'public' and c.table_name = 'agencies'
       and c.column_name ~ ('^[a-z]+_' || v_suffix || '$')
       and c.column_name !~ '^(roam|vc|target)_';
    if cardinality(v_matches) > 1 then
      raise exception 'Ambiguous Roam tier columns for %: %', v_suffix, v_matches;
    elsif cardinality(v_matches) = 1 then
      execute format('alter table public.agencies rename column %I to %I', v_matches[1], 'roam_' || v_suffix);
    else
      execute format('alter table public.agencies add column %I numeric default 0', 'roam_' || v_suffix);
    end if;
  end loop;

  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'agencies' and column_name = 'target_roam_active'
  ) then
    select coalesce(array_agg(c.column_name::text), '{}') into v_matches
      from information_schema.columns c
     where c.table_schema = 'public' and c.table_name = 'agencies'
       and c.column_name ~ '^target_[a-z]+_active$'
       and c.column_name not in ('target_vc_active', 'target_roam_active');
    if cardinality(v_matches) > 1 then
      raise exception 'Ambiguous Roam toggle columns: %', v_matches;
    elsif cardinality(v_matches) = 1 then
      execute format('alter table public.agencies rename column %I to target_roam_active', v_matches[1]);
    else
      alter table public.agencies add column target_roam_active boolean not null default false;
    end if;
  end if;
end;
$$;

comment on column public.agencies.target_roam_active is
  'Corporate Targets toggle: when true, the Roam Credits widgets render (YTD Projections Roam Qualifier, Cockpit Roam & Milestone Qualifier). Defaults false.';

-- -----------------------------------------------------------------------------
-- 2. Agency licensing + IPS configuration.
-- -----------------------------------------------------------------------------
create or replace function public.ips_default_commission_config()
returns jsonb
language sql
immutable
set search_path = public
as $$
  select jsonb_build_object(
    'retail_fund_breakpoints', jsonb_build_object(
      'upfront_tiers', jsonb_build_array(
        jsonb_build_object('min', 0, 'rate', 2.25),
        jsonb_build_object('min', 25000, 'rate', 2.03),
        jsonb_build_object('min', 50000, 'rate', 1.69),
        jsonb_build_object('min', 100000, 'rate', 1.24),
        jsonb_build_object('min', 250000, 'rate', 1.01),
        jsonb_build_object('min', 500000, 'rate', 0.79),
        jsonb_build_object('min', 750000, 'rate', 0.56),
        jsonb_build_object('min', 1000000, 'rate', 0.45)
      ),
      'trail_rate', 0.15
    ),
    'education_529_breakpoints', jsonb_build_object(
      'upfront_tiers', jsonb_build_array(
        jsonb_build_object('min', 0, 'rate', 2.25),
        jsonb_build_object('min', 25000, 'rate', 2.03),
        jsonb_build_object('min', 50000, 'rate', 1.69),
        jsonb_build_object('min', 100000, 'rate', 1.24),
        jsonb_build_object('min', 250000, 'rate', 1.01),
        jsonb_build_object('min', 500000, 'rate', 0)
      ),
      'trail_rate', 0.15
    ),
    'trail_only_12b1', jsonb_build_object('upfront_rate', 0, 'trail_rate', 0.15),
    'annuity_upfront', jsonb_build_object('upfront_rate', 3, 'trail_rate', 0),
    'advisory_aum', jsonb_build_object(
      'fee_tiers', jsonb_build_array(
        jsonb_build_object('min', 0, 'rate', 0, 'flat_annual', 63),
        jsonb_build_object('min', 15000, 'rate', 0.4375),
        jsonb_build_object('min', 100000, 'rate', 0.40),
        jsonb_build_object('min', 500000, 'rate', 0.3375),
        jsonb_build_object('min', 1000000, 'rate', 0.25)
      )
    ),
    'vul', jsonb_build_object('target_rate', 30, 'excess_rate', 4)
  );
$$;

do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'agencies' and column_name = 'ips_enabled'
  ) then
    alter table public.agencies add column ips_enabled boolean not null default false;
    -- One-time switch-on for agencies already using IPS Production (every pre-existing account type is a
    -- Series 6/63 product; advisory accounts also need the Series 65 license). Never re-applied.
    update public.agencies ag
       set ips_enabled = true
     where exists (select 1 from public.ips_accounts a where a.agency_id = ag.id);
    alter table public.agencies add column if not exists ips_license_series_6_63 boolean not null default false;
    alter table public.agencies add column if not exists ips_license_advisory_65 boolean not null default false;
    update public.agencies ag
       set ips_license_series_6_63 = true
     where ag.ips_enabled;
    update public.agencies ag
       set ips_license_advisory_65 = true
     where exists (select 1 from public.ips_accounts a where a.agency_id = ag.id and a.account_type = 'advisory_brokerage');
  end if;
end;
$$;

alter table public.agencies add column if not exists ips_license_series_6_63 boolean not null default false;
alter table public.agencies add column if not exists ips_license_variable_products boolean not null default false;
alter table public.agencies add column if not exists ips_license_advisory_65 boolean not null default false;
alter table public.agencies add column if not exists ips_roam_credit_multiplier numeric not null default 0.03;
alter table public.agencies add column if not exists ips_commission_config jsonb not null default public.ips_default_commission_config();

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'agencies_ips_roam_credit_multiplier_check') then
    alter table public.agencies add constraint agencies_ips_roam_credit_multiplier_check
      check (ips_roam_credit_multiplier >= 0 and ips_roam_credit_multiplier <= 1);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'agencies_ips_commission_config_check') then
    alter table public.agencies add constraint agencies_ips_commission_config_check
      check (jsonb_typeof(ips_commission_config) = 'object');
  end if;
end;
$$;

comment on column public.agencies.ips_enabled is 'IPS & Securities master switch. Off hides IPS Production, IPS revenue, IPS Roam Credits and IPS payroll.';
comment on column public.agencies.ips_license_series_6_63 is 'Brokerage, IRAs & 529s (Series 6 / 63): retail fund, IRA, SEP/SIMPLE, 401(k), 529 accounts, the trail book and IPS Roam Credits.';
comment on column public.agencies.ips_license_variable_products is 'Variable Life & Annuities: variable_annuity IPS accounts and the VUL target / excess commission split in Life.';
comment on column public.agencies.ips_license_advisory_65 is 'Fee-Based Advisory (Series 65 / IAR): advisory accounts, the advisory_aum fee schedule and the advisory AUM book.';
comment on column public.agencies.ips_roam_credit_multiplier is 'Roam Credits per $1 of eligible IPS New Money (decimal; 0.03 = 3 credits per $100).';
comment on column public.agencies.ips_commission_config is 'IPS commission schedules (percent units): breakpoint tiers, 12b-1 trail rates, annuity upfront, advisory fee tiers and the VUL target / excess rates.';

-- Only an owner/admin changes licensing, the Roam multiplier or the commission schedules.
create or replace function public.guard_agencies_ips_settings()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  if (new.ips_enabled is distinct from old.ips_enabled
      or new.ips_license_series_6_63 is distinct from old.ips_license_series_6_63
      or new.ips_license_variable_products is distinct from old.ips_license_variable_products
      or new.ips_license_advisory_65 is distinct from old.ips_license_advisory_65
      or new.ips_roam_credit_multiplier is distinct from old.ips_roam_credit_multiplier
      or new.ips_commission_config is distinct from old.ips_commission_config)
     and not public.user_is_agency_owner_admin(old.id) then
    raise exception 'Only an agency owner or admin can change IPS & Securities settings' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists agencies_guard_ips_settings on public.agencies;
create trigger agencies_guard_ips_settings
  before update on public.agencies
  for each row execute function public.guard_agencies_ips_settings();

-- -----------------------------------------------------------------------------
-- 3. Existing books per office (decimal annual rates).
-- -----------------------------------------------------------------------------
alter table public.offices add column if not exists ips_existing_trail_book numeric not null default 0;
alter table public.offices add column if not exists ips_existing_trail_rate numeric not null default 0.0015;
alter table public.offices add column if not exists ips_existing_annuity_trail_book numeric not null default 0;
alter table public.offices add column if not exists ips_existing_annuity_trail_rate numeric not null default 0.0015;
alter table public.offices add column if not exists ips_existing_advisory_aum_book numeric not null default 0;
alter table public.offices add column if not exists ips_existing_advisory_blended_rate numeric not null default 0.0040;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'offices_ips_existing_books_check') then
    alter table public.offices add constraint offices_ips_existing_books_check check (
      ips_existing_trail_book >= 0 and ips_existing_annuity_trail_book >= 0 and ips_existing_advisory_aum_book >= 0
      and ips_existing_trail_rate between 0 and 1
      and ips_existing_annuity_trail_rate between 0 and 1
      and ips_existing_advisory_blended_rate between 0 and 1
    );
  end if;
end;
$$;

comment on column public.offices.ips_existing_trail_book is 'Existing 12b-1 trail book ($ assets) for this office; earns ips_existing_trail_rate per year (Series 6/63).';
comment on column public.offices.ips_existing_annuity_trail_book is 'Existing variable annuity trail book ($ assets); earns ips_existing_annuity_trail_rate per year (Variable Products).';
comment on column public.offices.ips_existing_advisory_aum_book is 'Existing advisory AUM ($); earns ips_existing_advisory_blended_rate per year (Series 65).';

create or replace function public.guard_offices_ips_books()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  if (new.ips_existing_trail_book is distinct from old.ips_existing_trail_book
      or new.ips_existing_trail_rate is distinct from old.ips_existing_trail_rate
      or new.ips_existing_annuity_trail_book is distinct from old.ips_existing_annuity_trail_book
      or new.ips_existing_annuity_trail_rate is distinct from old.ips_existing_annuity_trail_rate
      or new.ips_existing_advisory_aum_book is distinct from old.ips_existing_advisory_aum_book
      or new.ips_existing_advisory_blended_rate is distinct from old.ips_existing_advisory_blended_rate)
     and not public.user_is_agency_owner_admin(old.agency_id) then
    raise exception 'Only an agency owner or admin can change IPS book settings' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists offices_guard_ips_books on public.offices;
create trigger offices_guard_ips_books
  before update on public.offices
  for each row execute function public.guard_offices_ips_books();

-- -----------------------------------------------------------------------------
-- 4. IAR authorization (advisory accounts and the advisory / trail payout buckets).
-- -----------------------------------------------------------------------------
alter table public.profiles add column if not exists is_iar_authorized boolean not null default false;

-- Privileged like is_registered_rep, and never on without it: switching Registered Rep off clears it.
create or replace function public.guard_profiles_iar_authorized()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not coalesce(new.is_registered_rep, false) then
    new.is_iar_authorized := false;
  end if;
  if auth.uid() is null then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.is_iar_authorized and not public.user_is_agency_owner_admin(new.agency_id) then
      new.is_iar_authorized := false;
    end if;
    return new;
  end if;
  if new.is_iar_authorized is distinct from old.is_iar_authorized
     and new.is_iar_authorized
     and not public.user_is_agency_owner_admin(old.agency_id) then
    raise exception 'Only an agency owner or admin can change IAR authorization' using errcode = '42501';
  end if;
  if new.is_iar_authorized is distinct from old.is_iar_authorized
     and not new.is_iar_authorized
     and coalesce(new.is_registered_rep, false)
     and not public.user_is_agency_owner_admin(old.agency_id) then
    raise exception 'Only an agency owner or admin can change IAR authorization' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_guard_iar_authorized on public.profiles;
create trigger profiles_guard_iar_authorized
  before insert or update of is_iar_authorized, is_registered_rep on public.profiles
  for each row execute function public.guard_profiles_iar_authorized();

update public.profiles set is_iar_authorized = false where is_iar_authorized and not coalesce(is_registered_rep, false);

create or replace function public.set_profile_iar_authorized(p_profile_id uuid, p_value boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_target public.profiles%rowtype;
begin
  select * into v_target from public.profiles where id = p_profile_id;
  if not found then
    raise exception 'Team member not found' using errcode = 'P0002';
  end if;
  if not public.user_is_agency_owner_admin(v_target.agency_id) then
    raise exception 'Only an agency owner or admin can change IAR authorization' using errcode = '42501';
  end if;
  if coalesce(p_value, false) and not coalesce(v_target.is_registered_rep, false) then
    raise exception 'Turn on Registered Rep before IAR authorization' using errcode = '22023';
  end if;
  if coalesce(p_value, false) and not exists (
    select 1 from public.agencies a where a.id = v_target.agency_id and a.ips_enabled and a.ips_license_advisory_65
  ) then
    raise exception 'Turn on Fee-Based Advisory (Series 65 / IAR) in IPS & Securities settings first' using errcode = '22023';
  end if;
  update public.profiles set is_iar_authorized = coalesce(p_value, false) where id = p_profile_id;
end;
$$;

revoke all on function public.set_profile_iar_authorized(uuid, boolean) from public;
grant execute on function public.set_profile_iar_authorized(uuid, boolean) to authenticated;

-- -----------------------------------------------------------------------------
-- 5. VUL in the Life module.
-- -----------------------------------------------------------------------------
alter table public.policies add column if not exists vul_target_premium numeric;
alter table public.policies add column if not exists vul_non_commissionable_transfer numeric not null default 0;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'policies_vul_amounts_check') then
    alter table public.policies add constraint policies_vul_amounts_check
      check ((vul_target_premium is null or vul_target_premium >= 0) and vul_non_commissionable_transfer >= 0);
  end if;
end;
$$;

comment on column public.policies.vul_target_premium is 'Variable Universal Life: annual target premium. Null = the whole commissionable premium is within target.';
comment on column public.policies.vul_non_commissionable_transfer is 'Variable Universal Life: premium funded by an internal transfer that earns no commission.';

-- -----------------------------------------------------------------------------
-- 6. ips_accounts / ips_deposits commission fields.
-- -----------------------------------------------------------------------------
alter table public.ips_accounts drop constraint if exists ips_accounts_account_type_check;
alter table public.ips_accounts add constraint ips_accounts_account_type_check check (account_type in
  ('roth_ira', 'traditional_ira', 'rollover_ira', 'sep_simple_ira', 'taxable_brokerage', 'plan_401k',
   'education_529', 'variable_annuity', 'advisory_brokerage', 'other'));

create or replace function public.ips_default_comp_schedule(p_account_type text)
returns text
language sql
immutable
set search_path = public
as $$
  select case p_account_type
    when 'education_529' then 'education_529_breakpoints'
    when 'plan_401k' then 'trail_only_12b1'
    when 'variable_annuity' then 'annuity_upfront'
    when 'advisory_brokerage' then 'advisory_aum'
    else 'retail_fund_breakpoints'
  end;
$$;

-- Which commission schedules an account type may use (mirrors utils/ipsCommissionMath.ts).
create or replace function public.ips_comp_schedule_allowed(p_account_type text, p_comp_schedule text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select case p_account_type
    when 'variable_annuity' then p_comp_schedule in ('annuity_upfront', 'zero_comp')
    when 'advisory_brokerage' then p_comp_schedule in ('advisory_aum', 'zero_comp')
    when 'education_529' then p_comp_schedule in ('education_529_breakpoints', 'trail_only_12b1', 'zero_comp')
    when 'plan_401k' then p_comp_schedule in ('trail_only_12b1', 'retail_fund_breakpoints', 'zero_comp')
    else p_comp_schedule in ('retail_fund_breakpoints', 'trail_only_12b1', 'advisory_aum', 'zero_comp')
  end;
$$;

alter table public.ips_accounts add column if not exists comp_schedule text;
alter table public.ips_accounts add column if not exists custom_upfront_rate numeric;
alter table public.ips_accounts add column if not exists custom_annual_trail_rate numeric;
alter table public.ips_accounts add column if not exists non_commissionable_amount numeric not null default 0;
alter table public.ips_deposits add column if not exists custom_upfront_rate numeric;

update public.ips_accounts set comp_schedule = public.ips_default_comp_schedule(account_type) where comp_schedule is null;
alter table public.ips_accounts alter column comp_schedule set not null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ips_accounts_comp_schedule_check') then
    alter table public.ips_accounts add constraint ips_accounts_comp_schedule_check check (comp_schedule in
      ('retail_fund_breakpoints', 'education_529_breakpoints', 'trail_only_12b1', 'annuity_upfront', 'advisory_aum', 'zero_comp'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ips_accounts_comp_overrides_check') then
    alter table public.ips_accounts add constraint ips_accounts_comp_overrides_check check (
      (custom_upfront_rate is null or custom_upfront_rate between 0 and 100)
      and (custom_annual_trail_rate is null or custom_annual_trail_rate between 0 and 100)
      and non_commissionable_amount >= 0
    );
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ips_deposits_custom_upfront_rate_check') then
    alter table public.ips_deposits add constraint ips_deposits_custom_upfront_rate_check
      check (custom_upfront_rate is null or custom_upfront_rate between 0 and 100);
  end if;
end;
$$;

comment on table public.ips_accounts is
  'IPS (investment) accounts credited to the agency owner or a Registered Rep. Earn New Money, Roam Credits and IPS commissions by comp_schedule; never insurance apps. RLS: owner/admin or Registered Rep of the same agency.';
comment on column public.ips_accounts.comp_schedule is 'Commission schedule in agencies.ips_commission_config; defaults from account_type.';
comment on column public.ips_accounts.custom_upfront_rate is 'Upfront % override (ROA / NAV / negotiated) for every purchase on this account. Null = schedule.';
comment on column public.ips_accounts.custom_annual_trail_rate is 'Annual trail or advisory fee % override. Null = schedule.';
comment on column public.ips_accounts.non_commissionable_amount is 'Internal replacement / transfer dollars (first-in, first-out from the earliest lump sums) that earn no commission, New Money or Roam Credits.';
comment on column public.ips_deposits.custom_upfront_rate is 'Upfront % override for this purchase only. Wins over the account override.';

-- License gates and the credited-rep rule. Checked on insert and whenever the type, schedule or rep changes,
-- so status / note edits on older rows keep working. auth.uid() is null for the service role / SQL Editor.
create or replace function public.ips_accounts_enforce_comp_rules()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_agency public.agencies%rowtype;
  v_rep public.profiles%rowtype;
begin
  if new.comp_schedule is null or btrim(new.comp_schedule) = '' then
    new.comp_schedule := public.ips_default_comp_schedule(new.account_type);
  end if;

  if tg_op = 'UPDATE'
     and new.account_type is not distinct from old.account_type
     and new.comp_schedule is not distinct from old.comp_schedule
     and new.producer_id is not distinct from old.producer_id then
    return new;
  end if;

  if not public.ips_comp_schedule_allowed(new.account_type, new.comp_schedule) then
    raise exception 'That commission schedule doesn''t apply to this account type' using errcode = '22023';
  end if;

  if auth.uid() is null then
    return new;
  end if;

  select * into v_agency from public.agencies where id = new.agency_id;
  if not coalesce(v_agency.ips_enabled, false) then
    raise exception 'IPS & Securities is turned off for this agency' using errcode = '42501';
  end if;
  if (new.account_type = 'variable_annuity' or new.comp_schedule = 'annuity_upfront')
     and not coalesce(v_agency.ips_license_variable_products, false) then
    raise exception 'Variable annuities need the Variable Life & Annuities license setting' using errcode = '42501';
  end if;
  if (new.account_type = 'advisory_brokerage' or new.comp_schedule = 'advisory_aum')
     and not coalesce(v_agency.ips_license_advisory_65, false) then
    raise exception 'Advisory accounts need the Fee-Based Advisory (Series 65 / IAR) license setting' using errcode = '42501';
  end if;
  if new.account_type not in ('variable_annuity', 'advisory_brokerage')
     and not coalesce(v_agency.ips_license_series_6_63, false) then
    raise exception 'This account type needs the Brokerage, IRAs & 529s (Series 6 / 63) license setting' using errcode = '42501';
  end if;

  select * into v_rep from public.profiles where id = new.producer_id and agency_id = new.agency_id;
  if not found
     or coalesce(v_rep.is_archived, false)
     or not (v_rep.role = 'owner' or (coalesce(v_rep.is_registered_rep, false) and v_rep.role <> 'bookkeeper')) then
    raise exception 'IPS accounts can only be credited to the agency owner or an active Registered Rep' using errcode = '42501';
  end if;
  if new.comp_schedule = 'advisory_aum'
     and not (v_rep.role = 'owner' or coalesce(v_rep.is_iar_authorized, false)) then
    raise exception 'Advisory accounts can only be credited to the agency owner or an IAR-authorized rep' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists ips_accounts_enforce_comp_rules on public.ips_accounts;
create trigger ips_accounts_enforce_comp_rules
  before insert or update on public.ips_accounts
  for each row execute function public.ips_accounts_enforce_comp_rules();

-- -----------------------------------------------------------------------------
-- 7. ips_create_account with commission fields. SECURITY INVOKER: every statement still runs through RLS.
-- -----------------------------------------------------------------------------
create or replace function public.ips_create_account(
  p_office_id uuid,
  p_producer_id uuid,
  p_client_reference text,
  p_account_type text,
  p_opened_date date,
  p_initial_amount numeric,
  p_monthly_amount numeric,
  p_first_draft_month date,
  p_notes text,
  p_comp_schedule text,
  p_custom_upfront_rate numeric,
  p_custom_annual_trail_rate numeric,
  p_non_commissionable_amount numeric
)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_agency uuid;
  v_id uuid;
  v_first_month date;
  v_type text := coalesce(nullif(p_account_type, ''), 'other');
begin
  select agency_id into v_agency from public.profiles where id = auth.uid();
  if v_agency is null or not public.user_has_ips_access(v_agency) then
    raise exception 'Not authorized for IPS Production' using errcode = '42501';
  end if;
  if coalesce(p_initial_amount, 0) <= 0 and coalesce(p_monthly_amount, 0) <= 0 then
    raise exception 'Enter an initial lump sum, a monthly contribution, or both' using errcode = '22023';
  end if;
  if coalesce(p_initial_amount, 0) < 0 or coalesce(p_monthly_amount, 0) < 0 or coalesce(p_non_commissionable_amount, 0) < 0 then
    raise exception 'Amounts cannot be negative' using errcode = '22023';
  end if;
  if (p_custom_upfront_rate is not null and (p_custom_upfront_rate < 0 or p_custom_upfront_rate > 100))
     or (p_custom_annual_trail_rate is not null and (p_custom_annual_trail_rate < 0 or p_custom_annual_trail_rate > 100)) then
    raise exception 'Override rates must be between 0%% and 100%%' using errcode = '22023';
  end if;

  v_first_month := date_trunc('month', coalesce(p_first_draft_month, p_opened_date))::date;
  if v_first_month < date_trunc('month', p_opened_date)::date then
    raise exception 'First draft month cannot be before the opened month' using errcode = '22023';
  end if;

  insert into public.ips_accounts (
    agency_id, office_id, producer_id, client_reference, account_type, opened_date, notes,
    comp_schedule, custom_upfront_rate, custom_annual_trail_rate, non_commissionable_amount
  )
  values (
    v_agency, p_office_id, p_producer_id, btrim(p_client_reference), v_type, p_opened_date,
    nullif(btrim(coalesce(p_notes, '')), ''),
    coalesce(nullif(p_comp_schedule, ''), public.ips_default_comp_schedule(v_type)),
    p_custom_upfront_rate, p_custom_annual_trail_rate, coalesce(p_non_commissionable_amount, 0)
  )
  returning id into v_id;

  if coalesce(p_initial_amount, 0) > 0 then
    insert into public.ips_deposits (agency_id, account_id, amount, funded_date)
    values (v_agency, v_id, p_initial_amount, p_opened_date);
  end if;
  if coalesce(p_monthly_amount, 0) > 0 then
    insert into public.ips_contribution_schedules (agency_id, account_id, monthly_amount, effective_start_month)
    values (v_agency, v_id, p_monthly_amount, v_first_month);
  end if;
  return v_id;
end;
$$;

revoke all on function public.ips_create_account(uuid, uuid, text, text, date, numeric, numeric, date, text, text, numeric, numeric, numeric) from public;
grant execute on function public.ips_create_account(uuid, uuid, text, text, date, numeric, numeric, date, text, text, numeric, numeric, numeric) to authenticated;

-- The 9-argument signature (older clients): schedule from the account type, no overrides.
create or replace function public.ips_create_account(
  p_office_id uuid,
  p_producer_id uuid,
  p_client_reference text,
  p_account_type text,
  p_opened_date date,
  p_initial_amount numeric,
  p_monthly_amount numeric,
  p_first_draft_month date,
  p_notes text
)
returns uuid
language sql
security invoker
set search_path = public
as $$
  select public.ips_create_account(
    p_office_id, p_producer_id, p_client_reference, p_account_type, p_opened_date,
    p_initial_amount, p_monthly_amount, p_first_draft_month, p_notes,
    null::text, null::numeric, null::numeric, 0::numeric
  );
$$;

revoke all on function public.ips_create_account(uuid, uuid, text, text, date, numeric, numeric, date, text) from public;
grant execute on function public.ips_create_account(uuid, uuid, text, text, date, numeric, numeric, date, text) to authenticated;

-- -----------------------------------------------------------------------------
-- 8. AEC 2.0 IPS New Money without non-commissionable dollars. A deposit's eligible part is what remains after
-- the account's non_commissionable_amount is consumed by earlier lump sums (ordered by funded_date, then id).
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
  deposit_runs as (
    select a.office_id, d.funded_date, d.amount,
           coalesce(a.non_commissionable_amount, 0) as nc,
           sum(d.amount) over (partition by d.account_id order by d.funded_date, d.id
                               rows between unbounded preceding and current row) as running
      from public.ips_deposits d
      join public.ips_accounts a on a.id = d.account_id
     where a.agency_id = v_agency
  ),
  deposits as (
    select r.office_id, r.funded_date,
           greatest(0, r.running - r.nc) - greatest(0, r.running - r.amount - r.nc) as amount
      from deposit_runs r
     where r.funded_date between v_year_start and v_year_end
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

-- -----------------------------------------------------------------------------
-- 9. Registered Rep IPS & Securities commission plans.
-- -----------------------------------------------------------------------------
-- Payroll readers: the Team Commissions "Agency Payroll" audience (custom_roles view_team_comm, else
-- owner/admin/manager/bookkeeper). Owner always.
create or replace function public.user_can_view_team_commissions(p_agency_id uuid)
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
        else coalesce(
          (
            select case r->'permissions'->'view_team_comm'
                     when 'true'::jsonb then true
                     when 'false'::jsonb then false
                   end
              from jsonb_array_elements(
                     case when jsonb_typeof(to_jsonb(a.custom_roles)) = 'array' then to_jsonb(a.custom_roles) else '[]'::jsonb end
                   ) as r
             where r->>'id' = p.role::text
             limit 1
          ),
          p.role in ('admin', 'manager', 'bookkeeper')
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

revoke all on function public.user_can_view_team_commissions(uuid) from public;
grant execute on function public.user_can_view_team_commissions(uuid) to authenticated;

create or replace function public.ips_default_rep_comp_plan()
returns jsonb
language sql
immutable
set search_path = public
as $$
  select jsonb_build_object(
    'funds', jsonb_build_object('mode', 'split', 'rate', 50),
    'annuities', jsonb_build_object('mode', 'split', 'rate', 50),
    'vul', jsonb_build_object('mode', 'split', 'rate', 50),
    'advisory', jsonb_build_object('mode', 'split', 'rate', 50),
    'trails', jsonb_build_object('mode', 'split', 'rate', 50)
  );
$$;

create table if not exists public.ips_rep_comp_plans (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  agency_id uuid not null references public.agencies(id) on delete cascade,
  config jsonb not null default public.ips_default_rep_comp_plan(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id) on delete set null,
  constraint ips_rep_comp_plans_config_check check (jsonb_typeof(config) = 'object')
);

create index if not exists ips_rep_comp_plans_agency_idx on public.ips_rep_comp_plans(agency_id);

comment on table public.ips_rep_comp_plans is
  'Per-rep IPS & Securities commission plan (percent units). Buckets: funds, annuities, vul, advisory, trails; mode split = % of agency net commission, flat = % of funded new money / premium (annual % of balance for advisory and trails).';

create or replace function public.ips_rep_comp_plan_target_valid(p_agency_id uuid, p_profile_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
     where p.id = p_profile_id
       and p.agency_id = p_agency_id
       and coalesce(p.is_registered_rep, false)
       and p.role <> 'bookkeeper'
  );
$$;

revoke all on function public.ips_rep_comp_plan_target_valid(uuid, uuid) from public;
grant execute on function public.ips_rep_comp_plan_target_valid(uuid, uuid) to authenticated;

create or replace function public.ips_rep_comp_plans_stamp()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  return new;
end;
$$;

drop trigger if exists ips_rep_comp_plans_stamp on public.ips_rep_comp_plans;
create trigger ips_rep_comp_plans_stamp
  before insert or update on public.ips_rep_comp_plans
  for each row execute function public.ips_rep_comp_plans_stamp();

alter table public.ips_rep_comp_plans enable row level security;

drop policy if exists "ips_rep_comp_plans_select" on public.ips_rep_comp_plans;
create policy "ips_rep_comp_plans_select" on public.ips_rep_comp_plans
  for select to authenticated using (
    profile_id = auth.uid()
    or public.user_is_agency_owner_admin(agency_id)
    or public.user_can_view_team_commissions(agency_id)
  );
drop policy if exists "ips_rep_comp_plans_insert" on public.ips_rep_comp_plans;
create policy "ips_rep_comp_plans_insert" on public.ips_rep_comp_plans
  for insert to authenticated with check (
    public.user_is_agency_owner_admin(agency_id)
    and public.ips_rep_comp_plan_target_valid(agency_id, profile_id)
  );
drop policy if exists "ips_rep_comp_plans_update" on public.ips_rep_comp_plans;
create policy "ips_rep_comp_plans_update" on public.ips_rep_comp_plans
  for update to authenticated using (public.user_is_agency_owner_admin(agency_id))
  with check (
    public.user_is_agency_owner_admin(agency_id)
    and public.ips_rep_comp_plan_target_valid(agency_id, profile_id)
  );
drop policy if exists "ips_rep_comp_plans_delete" on public.ips_rep_comp_plans;
create policy "ips_rep_comp_plans_delete" on public.ips_rep_comp_plans
  for delete to authenticated using (public.user_is_agency_owner_admin(agency_id));

grant select, insert, update, delete on public.ips_rep_comp_plans to authenticated;

-- -----------------------------------------------------------------------------
-- 10. Payroll feed: the account, deposit and schedule numbers behind IPS payouts, never client references or
-- notes. Payroll readers get the whole agency; a Registered Rep only the accounts credited to them; IPS off or
-- anyone else gets nothing.
-- -----------------------------------------------------------------------------
create or replace function public.ips_commission_feed()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_me public.profiles%rowtype;
  v_all boolean;
  v_empty constant jsonb := jsonb_build_object('accounts', '[]'::jsonb, 'deposits', '[]'::jsonb, 'schedules', '[]'::jsonb);
begin
  select * into v_me from public.profiles where id = auth.uid() and coalesce(is_archived, false) = false;
  if not found then
    return v_empty;
  end if;
  if not exists (select 1 from public.agencies a where a.id = v_me.agency_id and a.ips_enabled) then
    return v_empty;
  end if;
  v_all := public.user_is_agency_owner_admin(v_me.agency_id) or public.user_can_view_team_commissions(v_me.agency_id);
  if not v_all and not (coalesce(v_me.is_registered_rep, false) and v_me.role <> 'bookkeeper') then
    return v_empty;
  end if;

  return (
    with acct as (
      select a.id, a.office_id, a.producer_id, a.account_type, a.comp_schedule, a.status, a.opened_date, a.closed_date,
             a.custom_upfront_rate, a.custom_annual_trail_rate, a.non_commissionable_amount
        from public.ips_accounts a
       where a.agency_id = v_me.agency_id
         and (v_all or a.producer_id = v_me.id)
    )
    select jsonb_build_object(
      'accounts', coalesce((select jsonb_agg(to_jsonb(x)) from acct x), '[]'::jsonb),
      'deposits', coalesce((
        select jsonb_agg(jsonb_build_object('id', d.id, 'account_id', d.account_id, 'amount', d.amount,
                                            'funded_date', d.funded_date, 'custom_upfront_rate', d.custom_upfront_rate))
          from public.ips_deposits d join acct on acct.id = d.account_id
      ), '[]'::jsonb),
      'schedules', coalesce((
        select jsonb_agg(jsonb_build_object('id', s.id, 'account_id', s.account_id, 'monthly_amount', s.monthly_amount,
                                            'effective_start_month', s.effective_start_month,
                                            'effective_end_month', s.effective_end_month))
          from public.ips_contribution_schedules s join acct on acct.id = s.account_id
      ), '[]'::jsonb)
    )
  );
end;
$$;

revoke all on function public.ips_commission_feed() from public;
grant execute on function public.ips_commission_feed() to authenticated;
