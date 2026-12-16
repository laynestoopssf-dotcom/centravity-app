-- =============================================================================
-- Beta 2.0 cohorts, founding-seat cap and Stripe trial billing. Forward-only and idempotent.
--
--   * agencies.cohort_tier: internal | beta_1 | beta_2 | retail | vip_comp (default beta_2 for new agencies).
--     Backfilled ONCE, the first time the column is added: the Demo Agency and the two Stoops agencies (Stoops
--     Insurance & Financial Services Inc. and the "Stoops Agency" test account) are internal, every other agency
--     that already exists is a grandfathered Beta 1.0 founder (beta_1). Neither tier ever counts against the
--     Beta 2.0 seat cap. beta_1 owners (and only they) may self-serve the $50/mo Beta 1.0 checkout.
--   * agencies.checkout_reserved_until / checkout_session_id: a 35-minute seat hold taken while a Beta 2.0
--     Checkout Session is open (the Stripe session itself expires after 31 minutes, so a hold always outlives the
--     session it guards). Released on checkout.session.completed / .expired or simply by lapsing.
--   * agencies.trial_ends_at / cohort_locked_at: synced from the Stripe subscription by the webhook.
--   * platform_cohort_settings: singleton (id = 1). No table grants at all; read through
--     get_beta2_availability() (public, no PII) or admin_get_cohort_overview() (super-admin), written through
--     admin_update_cohort_settings() / admin_set_agency_cohort() (super-admin, 42501 otherwise).
--   * reserve_beta2_checkout() / release_beta2_checkout(): service_role only. The reservation locks the settings
--     row FOR UPDATE, so concurrent checkouts are serialized and can never hand out more seats than the cap.
--
-- Claimed Beta 2.0 seats = beta_2 agencies whose subscription is live (trialing / active / past_due / unpaid /
-- paused / incomplete) plus unexpired checkout holds. internal, beta_1, vip_comp, retail and canceled or
-- abandoned signups never count.
-- =============================================================================

do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'agencies' and column_name = 'cohort_tier'
  ) then
    alter table public.agencies add column cohort_tier text not null default 'beta_2';
    update public.agencies set cohort_tier = 'beta_1';
    update public.agencies
       set cohort_tier = 'internal'
     where id = 'a523642c-4a0a-479a-b2eb-e37864b9626f'::uuid
        or btrim(name) in ('Stoops Insurance & Financial Services Inc.', 'Stoops Agency');
  end if;
end $$;

alter table public.agencies drop constraint if exists agencies_cohort_tier_check;
alter table public.agencies add constraint agencies_cohort_tier_check
  check (cohort_tier in ('internal', 'beta_1', 'beta_2', 'retail', 'vip_comp'));

alter table public.agencies
  add column if not exists checkout_reserved_until timestamptz,
  add column if not exists checkout_session_id text,
  add column if not exists trial_ends_at timestamptz,
  add column if not exists cohort_locked_at timestamptz;

create index if not exists idx_agencies_checkout_session
  on public.agencies (checkout_session_id) where checkout_session_id is not null;

comment on column public.agencies.cohort_tier is
  'Pricing cohort: internal / beta_1 ($50 founders, grandfathered) / beta_2 ($79 founding seats) / retail / vip_comp ($0). Written by Stripe sync or a super-admin only.';

-- -----------------------------------------------------------------------------
-- Clients can never write cohort or seat-hold fields. A client-side INSERT (register_agency_owner runs with the
-- caller's uid) always starts as a plain, unsubscribed beta_2 agency.
-- -----------------------------------------------------------------------------
create or replace function public.guard_agencies_cohort_columns()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or public.is_godmode_admin() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.cohort_tier := 'beta_2';
    new.checkout_reserved_until := null;
    new.checkout_session_id := null;
    new.trial_ends_at := null;
    new.cohort_locked_at := null;
    new.stripe_customer_id := null;
    new.stripe_subscription_id := null;
    new.subscription_status := null;
    new.plan_id := null;
    return new;
  end if;
  if (new.cohort_tier, new.checkout_reserved_until, new.checkout_session_id, new.trial_ends_at, new.cohort_locked_at)
     is distinct from
     (old.cohort_tier, old.checkout_reserved_until, old.checkout_session_id, old.trial_ends_at, old.cohort_locked_at) then
    raise exception 'Billing and cohort fields can only be changed by Centravity' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists agencies_guard_cohort_columns on public.agencies;
create trigger agencies_guard_cohort_columns
  before insert or update on public.agencies
  for each row execute function public.guard_agencies_cohort_columns();

-- -----------------------------------------------------------------------------
-- Singleton settings.
-- -----------------------------------------------------------------------------
create table if not exists public.platform_cohort_settings (
  id integer primary key default 1 check (id = 1),
  active_cohort text not null default 'beta_2' check (active_cohort in ('beta_2', 'retail')),
  beta_2_cap integer not null default 20 check (beta_2_cap between 0 and 10000),
  trial_days integer not null default 60 check (trial_days between 0 and 730),
  require_card_upfront boolean not null default true,
  overflow_behavior text not null default 'waitlist' check (overflow_behavior in ('waitlist', 'retail')),
  updated_at timestamptz not null default now(),
  updated_by uuid
);

insert into public.platform_cohort_settings (id) values (1) on conflict (id) do nothing;

alter table public.platform_cohort_settings enable row level security;
revoke all on table public.platform_cohort_settings from public, anon, authenticated;
grant select, insert, update on table public.platform_cohort_settings to service_role;

-- -----------------------------------------------------------------------------
-- Seat math (internal helper, not callable by clients).
-- -----------------------------------------------------------------------------
create or replace function public.beta2_claimed_seats(p_exclude_agency uuid default null)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::int
    from public.agencies a
   where a.cohort_tier = 'beta_2'
     and a.id is distinct from p_exclude_agency
     and (coalesce(a.subscription_status, '') in ('trialing', 'active', 'past_due', 'unpaid', 'paused', 'incomplete')
          or a.checkout_reserved_until > now());
$$;

revoke all on function public.beta2_claimed_seats(uuid) from public, anon, authenticated;
grant execute on function public.beta2_claimed_seats(uuid) to service_role;

-- Public availability: exactly these seven keys, no agency data.
create or replace function public.get_beta2_availability()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
           'active_cohort', s.active_cohort,
           'cap', s.beta_2_cap,
           'claimed', c.n,
           'remaining', greatest(s.beta_2_cap - c.n, 0),
           'is_full', c.n >= s.beta_2_cap,
           'trial_days', s.trial_days,
           'overflow_behavior', s.overflow_behavior)
    from public.platform_cohort_settings s
   cross join lateral (select public.beta2_claimed_seats(null) as n) c
   where s.id = 1;
$$;

revoke all on function public.get_beta2_availability() from public;
grant execute on function public.get_beta2_availability() to anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Checkout reservation (service_role only - called by the server when it creates a Checkout Session).
-- offer: beta_2 (seat held) | retail | full | beta_1 (a beta_1 agency's own $50/mo plan, no seat involved)
--        | legacy (internal / vip_comp: no self-serve checkout) | subscribed (already has a live subscription)
-- -----------------------------------------------------------------------------
create or replace function public.reserve_beta2_checkout(p_agency_id uuid, p_hold_minutes integer default 35)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  s public.platform_cohort_settings;
  v_tier text;
  v_status text;
  v_claimed integer;
  v_offer text;
  v_until timestamptz;
begin
  select * into s from public.platform_cohort_settings where id = 1 for update;
  if not found then
    raise exception 'Cohort settings are missing' using errcode = 'P0002';
  end if;

  select a.cohort_tier, a.subscription_status into v_tier, v_status
    from public.agencies a where a.id = p_agency_id for update;
  if not found then
    raise exception 'Agency not found' using errcode = 'P0002';
  end if;

  v_claimed := public.beta2_claimed_seats(p_agency_id);

  if v_tier in ('internal', 'vip_comp') then
    v_offer := 'legacy';
  elsif coalesce(v_status, '') in ('trialing', 'active', 'past_due', 'unpaid', 'paused', 'incomplete') then
    v_offer := 'subscribed';
  elsif v_tier = 'beta_1' then
    v_offer := 'beta_1';
  elsif s.active_cohort = 'retail' then
    v_offer := 'retail';
  elsif v_claimed < s.beta_2_cap then
    v_offer := 'beta_2';
  elsif s.overflow_behavior = 'retail' then
    v_offer := 'retail';
  else
    v_offer := 'full';
  end if;

  if v_offer = 'beta_2' then
    v_until := now() + make_interval(mins => greatest(coalesce(p_hold_minutes, 35), 31));
    update public.agencies
       set checkout_reserved_until = v_until, checkout_session_id = null
     where id = p_agency_id;
    v_claimed := v_claimed + 1;
  elsif v_offer in ('retail', 'full') then
    update public.agencies
       set checkout_reserved_until = null, checkout_session_id = null
     where id = p_agency_id and (checkout_reserved_until is not null or checkout_session_id is not null);
  end if;

  return jsonb_build_object(
    'offer', v_offer,
    'cap', s.beta_2_cap,
    'claimed', v_claimed,
    'trial_days', s.trial_days,
    'require_card_upfront', s.require_card_upfront,
    'reserved_until', v_until);
end;
$$;

revoke all on function public.reserve_beta2_checkout(uuid, integer) from public, anon, authenticated;
grant execute on function public.reserve_beta2_checkout(uuid, integer) to service_role;

-- Releases a hold: by agency (checkout creation failed) and/or by Checkout Session (expired / completed).
create or replace function public.release_beta2_checkout(p_agency_id uuid default null, p_session_id text default null)
returns integer
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  if p_agency_id is null and p_session_id is null then
    return 0;
  end if;
  update public.agencies
     set checkout_reserved_until = null, checkout_session_id = null
   where (p_agency_id is null or id = p_agency_id)
     and (p_session_id is null or checkout_session_id = p_session_id)
     and (checkout_reserved_until is not null or checkout_session_id is not null);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.release_beta2_checkout(uuid, text) from public, anon, authenticated;
grant execute on function public.release_beta2_checkout(uuid, text) to service_role;

-- -----------------------------------------------------------------------------
-- Super-admin controls. Each one re-checks is_godmode_admin() and raises 42501 for anyone else.
-- -----------------------------------------------------------------------------
create or replace function public.admin_get_cohort_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_live text[] := array['trialing', 'active', 'past_due', 'unpaid', 'paused', 'incomplete'];
begin
  if not coalesce(public.is_godmode_admin(), false) then
    raise exception 'Super-admin only' using errcode = '42501';
  end if;
  return (
    select jsonb_build_object(
      'settings', jsonb_build_object(
        'active_cohort', s.active_cohort, 'beta_2_cap', s.beta_2_cap, 'trial_days', s.trial_days,
        'require_card_upfront', s.require_card_upfront, 'overflow_behavior', s.overflow_behavior, 'updated_at', s.updated_at),
      'claimed', public.beta2_claimed_seats(null),
      'counts', jsonb_build_object(
        'beta_1', (select count(*) from public.agencies where cohort_tier = 'beta_1'),
        'beta_2', public.beta2_claimed_seats(null),
        'beta_2_reserved', (select count(*) from public.agencies where cohort_tier = 'beta_2' and checkout_reserved_until > now()),
        'vip_comp', (select count(*) from public.agencies where cohort_tier = 'vip_comp'),
        'retail', (select count(*) from public.agencies where cohort_tier = 'retail' and coalesce(subscription_status, '') = any(v_live)),
        'internal', (select count(*) from public.agencies where cohort_tier = 'internal')),
      'agencies', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', a.id, 'name', a.name, 'cohort_tier', a.cohort_tier, 'subscription_status', a.subscription_status,
                 'trial_ends_at', a.trial_ends_at, 'checkout_reserved_until', a.checkout_reserved_until, 'created_at', a.created_at)
                 order by a.created_at, a.name)
          from public.agencies a), '[]'::jsonb))
      from public.platform_cohort_settings s
     where s.id = 1);
end;
$$;

revoke all on function public.admin_get_cohort_overview() from public, anon;
grant execute on function public.admin_get_cohort_overview() to authenticated;

create or replace function public.admin_update_cohort_settings(
  p_beta_2_cap integer default null,
  p_trial_days integer default null,
  p_require_card_upfront boolean default null,
  p_overflow_behavior text default null,
  p_active_cohort text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
begin
  if not coalesce(public.is_godmode_admin(), false) then
    raise exception 'Super-admin only' using errcode = '42501';
  end if;
  if p_beta_2_cap is not null and (p_beta_2_cap < 0 or p_beta_2_cap > 10000) then
    raise exception 'Seat cap must be between 0 and 10000' using errcode = '22023';
  end if;
  if p_trial_days is not null and (p_trial_days < 0 or p_trial_days > 730) then
    raise exception 'Trial days must be between 0 and 730' using errcode = '22023';
  end if;
  if p_overflow_behavior is not null and p_overflow_behavior not in ('waitlist', 'retail') then
    raise exception 'When-full behavior must be waitlist or retail' using errcode = '22023';
  end if;
  if p_active_cohort is not null and p_active_cohort not in ('beta_2', 'retail') then
    raise exception 'Active offer must be beta_2 or retail' using errcode = '22023';
  end if;

  update public.platform_cohort_settings
     set beta_2_cap = coalesce(p_beta_2_cap, beta_2_cap),
         trial_days = coalesce(p_trial_days, trial_days),
         require_card_upfront = coalesce(p_require_card_upfront, require_card_upfront),
         overflow_behavior = coalesce(p_overflow_behavior, overflow_behavior),
         active_cohort = coalesce(p_active_cohort, active_cohort),
         updated_at = now(),
         updated_by = auth.uid()
   where id = 1;

  return public.get_beta2_availability();
end;
$$;

revoke all on function public.admin_update_cohort_settings(integer, integer, boolean, text, text) from public, anon;
grant execute on function public.admin_update_cohort_settings(integer, integer, boolean, text, text) to authenticated;

-- Per-agency override (e.g. vip_comp: full access, $0, never consumes a paid seat).
create or replace function public.admin_set_agency_cohort(p_agency_id uuid, p_cohort_tier text)
returns void
language plpgsql
volatile
security definer
set search_path = public
as $$
begin
  if not coalesce(public.is_godmode_admin(), false) then
    raise exception 'Super-admin only' using errcode = '42501';
  end if;
  if p_cohort_tier is null or p_cohort_tier not in ('internal', 'beta_1', 'beta_2', 'retail', 'vip_comp') then
    raise exception 'Unknown cohort tier' using errcode = '22023';
  end if;
  update public.agencies
     set cohort_tier = p_cohort_tier,
         checkout_reserved_until = case when p_cohort_tier = 'beta_2' then checkout_reserved_until end,
         checkout_session_id = case when p_cohort_tier = 'beta_2' then checkout_session_id end
   where id = p_agency_id;
  if not found then
    raise exception 'Agency not found' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.admin_set_agency_cohort(uuid, text) from public, anon;
grant execute on function public.admin_set_agency_cohort(uuid, text) to authenticated;
