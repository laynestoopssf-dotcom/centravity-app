-- =============================================================================
-- Evergreen Centravity Demo Agency
-- =============================================================================
-- The Demo Agency's sample data used to stop on the day the simulator stalled, so every current-period card
-- (Daily / Weekly / Monthly / YTD, Summit Pack, Weekly Rank, Agency MTD) read $0. This migration replaces the
-- random daily simulator with a deterministic rolling generator that lives in the database:
--
--   * demo_agency_registry: the one row that marks the Demo Agency. A CHECK pins it to the exact Demo Agency id,
--     so no other agency can ever be registered, and every generator function asserts both the id and the row
--     before it touches anything (demo_assert_demo_agency). RLS on, no client policies, no client grants.
--   * demo_refresh_run(agency, now): generates the per-day schedule from the last generated day through `now`'s
--     local day. Row ids are md5(agency | day | slot) so a second run on the same day inserts nothing
--     (ON CONFLICT (id) DO NOTHING); rows dated after `now` are skipped until a later run reaches them, so nothing is
--     ever written in the future. Bound apps are promoted to issued (or not taken) and some quotes to not sold
--     once their deterministic resolve time passes. Service-role only (the daily cron).
--   * refresh_demo_agency(): what the dashboard calls when a Demo Agency session loads. Resolves the caller's
--     agency server-side and is a no-op for every other agency; throttled to once per 10 minutes.
--   * demo_seed_showcase(agency, now): one-time IPS & Securities showcase (licenses, office books, Registered Rep
--     comp plans, VUL product line, sample accounts) for live demos.
--
-- Generated rows are written with the caller's JWT claims cleared for the duration of the run, so the attribution
-- trigger keeps the generator's logged_by (self, or a teammate for the peer-logged samples) instead of stamping the
-- signed-in demo user onto every row. All client references are fictional households.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Registry + promotion queue
-- -----------------------------------------------------------------------------
create table if not exists public.demo_agency_registry (
  agency_id uuid primary key references public.agencies(id) on delete cascade,
  office_id uuid not null references public.offices(id) on delete cascade,
  producers jsonb not null default '[]'::jsonb,
  service_staff jsonb not null default '[]'::jsonb,
  peer_loggers jsonb not null default '[]'::jsonb,
  ips_reps jsonb not null default '[]'::jsonb,
  timezone text not null default 'America/Los_Angeles',
  generated_through date,
  last_refreshed_at timestamptz,
  created_at timestamptz not null default now(),
  constraint demo_agency_registry_exact_demo_agency check (agency_id = 'a523642c-4a0a-479a-b2eb-e37864b9626f'::uuid)
);

comment on table public.demo_agency_registry is
  'Marks the Centravity Demo Agency for the rolling sample-data generator. CHECK-pinned to the one Demo Agency id; never add another agency.';

create table if not exists public.demo_generated_policies (
  policy_id uuid primary key references public.policies(id) on delete cascade,
  agency_id uuid not null references public.demo_agency_registry(agency_id) on delete cascade,
  from_status text not null,
  final_status text not null,
  resolve_at timestamptz not null,
  constraint demo_generated_policies_status_check check (
    (from_status = 'bound' and final_status in ('issued', 'not_taken'))
    or (from_status = 'quoted' and final_status = 'not_sold')
  )
);

create index if not exists demo_generated_policies_due_idx on public.demo_generated_policies(agency_id, resolve_at);

alter table public.demo_agency_registry enable row level security;
alter table public.demo_generated_policies enable row level security;
revoke all on table public.demo_agency_registry from public;
revoke all on table public.demo_generated_policies from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on table public.demo_agency_registry, public.demo_generated_policies from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on table public.demo_agency_registry, public.demo_generated_policies from authenticated';
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 2. Helpers
-- -----------------------------------------------------------------------------

-- Fail closed: the only agency any demo generator may write to.
create or replace function public.demo_assert_demo_agency(p_agency_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if p_agency_id is distinct from 'a523642c-4a0a-479a-b2eb-e37864b9626f'::uuid then
    raise exception 'Demo refresh refused: % is not the Centravity Demo Agency', p_agency_id using errcode = '42501';
  end if;
  if not exists (select 1 from public.demo_agency_registry where agency_id = p_agency_id)
     or not exists (select 1 from public.agencies where id = p_agency_id) then
    raise exception 'Demo refresh refused: the Demo Agency is not registered' using errcode = '42501';
  end if;
end;
$$;

-- Deterministic uniform [0, 1) from a key.
create or replace function public.demo_rand(p_key text)
returns double precision
language sql
immutable
strict
parallel safe
as $$
  select ('x' || substr(md5(p_key), 1, 12))::bit(48)::bigint::double precision / 281474976710656.0
$$;

-- Product line, premium and payment cycle for one generated app.
create or replace function public.demo_pick_line(p_key text, out line text, out premium numeric, out cycle text)
language plpgsql
immutable
as $$
declare
  u double precision := public.demo_rand(p_key || '|line');
  v double precision := public.demo_rand(p_key || '|prem');
  lo numeric;
  hi numeric;
begin
  if u < 0.30 then line := 'Auto'; lo := 650; hi := 1400; cycle := 'monthly';
  elsif u < 0.35 then line := 'Raw New Auto'; lo := 400; hi := 700; cycle := 'monthly';
  elsif u < 0.40 then line := 'Added Auto'; lo := 350; hi := 650; cycle := 'monthly';
  elsif u < 0.60 then line := 'Fire'; lo := 900; hi := 1700; cycle := 'monthly';
  elsif u < 0.68 then line := 'Non Tenant - Homeowners'; lo := 1200; hi := 2200; cycle := 'annual';
  elsif u < 0.73 then line := 'Tenant - Renters'; lo := 150; hi := 320; cycle := 'annual';
  elsif u < 0.79 then line := 'Life'; lo := 600; hi := 1500; cycle := 'annual';
  elsif u < 0.85 then line := 'Term Life'; lo := 450; hi := 1200; cycle := case when v < 0.25 then 'monthly' else 'annual' end;
  elsif u < 0.89 then line := 'Health'; lo := 600; hi := 1200; cycle := 'annual';
  elsif u < 0.92 then line := 'Medicare Supp/Medigap'; lo := 1500; hi := 2800; cycle := 'annual';
  elsif u < 0.97 then line := 'Commercial'; lo := 1000; hi := 2600; cycle := 'monthly';
  else line := 'Commercial Fire - Business Insurance'; lo := 1800; hi := 3500; cycle := 'monthly';
  end if;
  premium := round(lo + (hi - lo) * v);
end;
$$;

-- Inserts one generated policy (idempotent by id) and queues its later status change.
create or replace function public.demo_put_policy(
  p_agency_id uuid,
  p_key text,
  p_user uuid,
  p_office uuid,
  p_line text,
  p_premium numeric,
  p_cycle text,
  p_ts timestamptz,
  p_bound boolean,
  p_fate text,
  p_resolve_at timestamptz,
  p_now timestamptz,
  p_logged_by uuid,
  p_tz text,
  p_vul_target numeric default null
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := md5('demo-pol|' || p_key)::uuid;
  v_resolved boolean := p_fate is not null and p_resolve_at <= p_now;
  v_status text;
  v_origin text;
  v_n integer;
begin
  perform public.demo_assert_demo_agency(p_agency_id);
  if p_ts > p_now then
    return 0;
  end if;
  v_status := case when v_resolved then p_fate when p_bound then 'bound' else 'quoted' end;
  v_origin := case when public.demo_rand(p_key || '|orig') < 0.6 then 'call'
                   when public.demo_rand(p_key || '|orig') < 0.8 then 'text' else 'inbound_other' end;

  insert into public.policies(
    id, agency_id, user_id, office_id, product_line, premium_amount, payment_cycle, is_cross_sell, status,
    logged_at, written_at, bound_at, issued_at, effective_date, quote_origin, bound_origin, is_renewal, logged_by,
    vul_target_premium
  ) values (
    v_id, p_agency_id, p_user, p_office, p_line, p_premium, p_cycle, public.demo_rand(p_key || '|xs') < 0.12, v_status,
    case when v_resolved then p_resolve_at else p_ts end,
    case when p_bound and public.demo_rand(p_key || '|conv') < 0.4
         then p_ts - make_interval(secs => (1 + 4 * public.demo_rand(p_key || '|wr')) * 86400)
         else p_ts end,
    case when p_bound then p_ts end,
    case when v_resolved and p_fate = 'issued' then p_resolve_at end,
    case when v_resolved and p_fate = 'issued' then (p_resolve_at at time zone p_tz)::date end,
    v_origin,
    case when p_bound then v_origin end,
    false,
    p_logged_by,
    p_vul_target
  )
  on conflict (id) do nothing;
  get diagnostics v_n = row_count;

  if v_n > 0 and p_fate is not null and not v_resolved then
    insert into public.demo_generated_policies(policy_id, agency_id, from_status, final_status, resolve_at)
    values (v_id, p_agency_id, v_status, p_fate, p_resolve_at)
    on conflict (policy_id) do nothing;
  end if;
  return v_n;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. One calendar day of multi-producer activity and production
-- -----------------------------------------------------------------------------
create or replace function public.demo_generate_day(p_agency_id uuid, p_day date, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.demo_agency_registry%rowtype;
  v_dow integer := extract(isodow from p_day)::integer;
  v_weekend boolean := extract(isodow from p_day)::integer >= 6;
  v_factor double precision := case extract(isodow from p_day)::integer when 6 then 0.25 when 7 then 0.12 else 1 end;
  v_week date := p_day - (extract(isodow from p_day)::integer - 1);
  v_seed text := p_agency_id::text || '|' || p_day::text || '|';
  v_midnight timestamptz;
  v_prod uuid[];
  v_w double precision[];
  v_svc uuid[];
  v_peer uuid[];
  v_pivot_lines text[] := array['Term Life', 'Tenant - Renters', 'Non Tenant - Homeowners', 'Auto',
                                'Commercial Fire - Business Insurance', 'Medicare Supp/Medigap', 'Life'];
  v_anchor integer;
  v_acts integer := 0;
  v_pols integer := 0;
  v_key text;
  v_ts timestamptz;
  v_pick record;
  v_fate text;
  rec record;
begin
  perform public.demo_assert_demo_agency(p_agency_id);
  select * into r from public.demo_agency_registry where agency_id = p_agency_id;
  v_midnight := p_day::timestamp at time zone r.timezone;
  if v_midnight > p_now then
    return jsonb_build_object('activities', 0, 'policies', 0);
  end if;

  -- Roster comes from the registry but only counts active members of this agency. Weights drift week to week so
  -- the leaderboard order changes.
  select coalesce(array_agg(p.id order by t.ord), '{}'),
         coalesce(array_agg(greatest(0.1, (t.e->>'weight')::double precision)
                  * (0.75 + 0.5 * public.demo_rand(p_agency_id::text || '|week|' || v_week::text || '|' || p.id::text)) order by t.ord), '{}')
    into v_prod, v_w
  from jsonb_array_elements(r.producers) with ordinality t(e, ord)
  join public.profiles p on p.id = (t.e->>'id')::uuid and p.agency_id = p_agency_id and not coalesce(p.is_archived, false);

  select coalesce(array_agg(p.id order by t.ord), '{}') into v_svc
  from jsonb_array_elements_text(r.service_staff) with ordinality t(e, ord)
  join public.profiles p on p.id = t.e::uuid and p.agency_id = p_agency_id and not coalesce(p.is_archived, false);

  select coalesce(array_agg(p.id order by t.ord), '{}') into v_peer
  from jsonb_array_elements_text(r.peer_loggers) with ordinality t(e, ord)
  join public.profiles p on p.id = t.e::uuid and p.agency_id = p_agency_id and not coalesce(p.is_archived, false);

  -- Activities. Producers: an early-bird touch, then touches / convos / quotes / pivots through the business day
  -- (shorter, lighter weekends). Service staff: reviews, cross-sells, complex resolutions, inbound calls, touches.
  insert into public.activities(id, agency_id, user_id, office_id, activity_type, logged_at, communication_method, pivoted_to_line, logged_by)
  select md5('demo-act|' || x.key)::uuid, p_agency_id, x.uid, r.office_id, x.kind, x.ts,
         case when x.kind = 'touchpoint' then case when public.demo_rand(x.key || '|m') < 0.3 then 'text' else 'call' end end,
         case when x.kind = 'pivot' then v_pivot_lines[1 + floor(public.demo_rand(x.key || '|l') * cardinality(v_pivot_lines))::integer] end,
         case when x.peerable and x.i = 1 and cardinality(v_peer) > 0 and public.demo_rand(x.key || '|peer') < 0.3
              then v_peer[1 + floor(public.demo_rand(x.key || '|pl') * cardinality(v_peer))::integer]
              else x.uid end
  from (
    select s.uid, s.kind, s.peerable, g.i, k.key,
           v_midnight + make_interval(secs => s.t0 + public.demo_rand(k.key || '|ts') * s.span) as ts
    from (
      select u.uid, slot.*
      from unnest(v_prod, v_w) as u(uid, w)
      cross join lateral (values
        ('early', 'touchpoint', case when v_weekend then 0 else 1 end, 6.25 * 3600, 1.2 * 3600, false),
        ('t', 'touchpoint',
          greatest(case when v_weekend then 1 else 8 end, round((16 + 10 * public.demo_rand(v_seed || u.uid || '|nt')) * u.w * v_factor)::integer),
          case when v_weekend then 9.5 * 3600 else 7.5 * 3600 end, case when v_weekend then 5 * 3600 else 10.25 * 3600 end, true),
        ('c', 'contact', round((5 + 4 * public.demo_rand(v_seed || u.uid || '|nc')) * u.w * v_factor)::integer,
          case when v_weekend then 9.5 * 3600 else 8 * 3600 end, case when v_weekend then 5 * 3600 else 9.5 * 3600 end, true),
        ('q', 'quote',
          greatest(case when v_weekend then 0 else 2 end, round((5 + 3 * public.demo_rand(v_seed || u.uid || '|nq')) * u.w * v_factor)::integer),
          case when v_weekend then 10 * 3600 else 8 * 3600 end, case when v_weekend then 4 * 3600 else 9.5 * 3600 end, false),
        ('pv', 'pivot',
          case when v_weekend then 0
               else (public.demo_rand(v_seed || u.uid || '|pv1') < 0.6)::integer + (public.demo_rand(v_seed || u.uid || '|pv2') < 0.2)::integer end,
          8.5 * 3600, 8.5 * 3600, false)
      ) as slot(slot, kind, n, t0, span, peerable)
      union all
      select u.uid, slot.*
      from unnest(v_svc) as u(uid)
      cross join lateral (values
        ('sr', 'review', case when v_weekend then 0 else 2 + (public.demo_rand(v_seed || u.uid || '|sr') < 0.5)::integer end, 8 * 3600, 9 * 3600, false),
        ('sx', 'cross_sell', case when v_weekend then 0 else floor(public.demo_rand(v_seed || u.uid || '|sx') * 2.2)::integer end, 9 * 3600, 8 * 3600, false),
        ('sc', 'complex_res', case when v_weekend then 0 else 1 end, 9 * 3600, 8 * 3600, false),
        ('si', 'inbound_call', case when v_dow = 7 then 0 when v_weekend then 1 else 3 + floor(public.demo_rand(v_seed || u.uid || '|si') * 3)::integer end,
          case when v_weekend then 9.5 * 3600 else 8 * 3600 end, case when v_weekend then 4 * 3600 else 9.5 * 3600 end, false),
        ('st', 'touchpoint', case when v_weekend then 0 else 2 + floor(public.demo_rand(v_seed || u.uid || '|st') * 4)::integer end, 8 * 3600, 9 * 3600, false)
      ) as slot(slot, kind, n, t0, span, peerable)
    ) s
    cross join lateral generate_series(1, s.n) as g(i)
    cross join lateral (select v_seed || s.uid::text || '|' || s.slot || '|' || g.i::text as key) k
  ) x
  where x.ts <= p_now
  on conflict (id) do nothing;
  get diagnostics v_acts = row_count;

  if cardinality(v_prod) = 0 then
    return jsonb_build_object('activities', v_acts, 'policies', 0);
  end if;

  -- Bound apps: one early "anchor" bind every day (so today is never empty for long), plus each producer's own
  -- weekday binds. 94% issue 1-5 days later, the rest end not taken.
  v_anchor := 1 + floor(public.demo_rand(v_seed || 'anchor') * cardinality(v_prod))::integer;
  for rec in
    select u.uid, b.slot, b.i, b.t0, b.span
    from unnest(v_prod, v_w) with ordinality as u(uid, w, ord)
    cross join lateral (
      select 'anchor'::text as slot, 1 as i,
             (case when v_weekend then 10 * 3600 else 8.25 * 3600 end)::double precision as t0,
             (case when v_weekend then 1.5 * 3600 else 1.25 * 3600 end)::double precision as span
      where u.ord = v_anchor
      union all
      select 'b', g, 9 * 3600, 8.5 * 3600
      from generate_series(1, case when v_weekend then 0 else floor(0.85 * u.w + public.demo_rand(v_seed || u.uid || '|nb'))::integer end) g
    ) b
  loop
    v_key := v_seed || rec.uid::text || '|' || rec.slot || '|' || rec.i::text;
    v_ts := v_midnight + make_interval(secs => rec.t0 + public.demo_rand(v_key || '|ts') * rec.span);
    select * into v_pick from public.demo_pick_line(v_key);
    v_fate := case when public.demo_rand(v_key || '|fate') < 0.06 then 'not_taken' else 'issued' end;
    v_pols := v_pols + public.demo_put_policy(
      p_agency_id, v_key, rec.uid, r.office_id, v_pick.line, v_pick.premium, v_pick.cycle, v_ts, true, v_fate,
      v_ts + make_interval(secs => (1 + 4 * public.demo_rand(v_key || '|lag')) * 86400), p_now, rec.uid, r.timezone);
  end loop;

  -- Open pipeline quotes; about a third go not sold 3-10 days later, the rest stay open. A few are logged by a
  -- teammate.
  for rec in
    select u.uid, g as i
    from unnest(v_prod, v_w) as u(uid, w)
    cross join lateral generate_series(1,
      case when v_dow = 7 then 0
           when v_weekend then (public.demo_rand(v_seed || u.uid || '|nqp') < 0.4)::integer
           else floor(1.25 * u.w + public.demo_rand(v_seed || u.uid || '|nqp'))::integer end) g
  loop
    v_key := v_seed || rec.uid::text || '|qp|' || rec.i::text;
    v_ts := v_midnight + make_interval(secs => 8 * 3600 + public.demo_rand(v_key || '|ts') * 9.5 * 3600);
    select * into v_pick from public.demo_pick_line(v_key);
    v_pols := v_pols + public.demo_put_policy(
      p_agency_id, v_key, rec.uid, r.office_id, v_pick.line, v_pick.premium, v_pick.cycle, v_ts, false,
      case when public.demo_rand(v_key || '|fate') < 0.33 then 'not_sold' end,
      v_ts + make_interval(secs => (3 + 7 * public.demo_rand(v_key || '|lag')) * 86400), p_now,
      case when rec.i = 1 and cardinality(v_peer) > 0 and public.demo_rand(v_key || '|peer') < 0.25
           then v_peer[1 + floor(public.demo_rand(v_key || '|pl') * cardinality(v_peer))::integer]
           else rec.uid end,
      r.timezone);
  end loop;

  return jsonb_build_object('activities', v_acts, 'policies', v_pols);
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. Monthly IPS & Securities sample: a VUL app on the 4th and a new investment account on the 3rd
-- -----------------------------------------------------------------------------
create or replace function public.demo_generate_month(p_agency_id uuid, p_month date, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.demo_agency_registry%rowtype;
  v_today date;
  v_month date := date_trunc('month', p_month)::date;
  v_idx integer := (extract(year from p_month)::integer * 12 + extract(month from p_month)::integer);
  v_seed text := p_agency_id::text || '|' || date_trunc('month', p_month)::date::text || '|';
  v_iar uuid;
  v_rep2 uuid;
  v_ts timestamptz;
  v_prem numeric;
  v_open date;
  v_type text;
  v_label text;
  v_rep uuid;
  v_amount numeric;
  v_monthly numeric;
  v_acct uuid;
  v_names text[] := array['Whitcombe', 'Ferreira', 'Okonkwo', 'Lindqvist', 'Marchetti', 'Abernathy', 'Castellano',
                          'Delacroix', 'Ekwueme', 'Fairweather', 'Galloway', 'Hollingsworth', 'Iversen', 'Kowalczyk'];
  v_pols integer := 0;
  v_accts integer := 0;
  v_n integer;
begin
  perform public.demo_assert_demo_agency(p_agency_id);
  select * into r from public.demo_agency_registry where agency_id = p_agency_id;
  v_today := (p_now at time zone r.timezone)::date;

  select p.id into v_iar
  from jsonb_array_elements(r.ips_reps) with ordinality t(e, ord)
  join public.profiles p on p.id = (t.e->>'id')::uuid and p.agency_id = p_agency_id and not coalesce(p.is_archived, false)
  where coalesce((t.e->>'iar')::boolean, false)
  order by t.ord limit 1;
  select p.id into v_rep2
  from jsonb_array_elements(r.ips_reps) with ordinality t(e, ord)
  join public.profiles p on p.id = (t.e->>'id')::uuid and p.agency_id = p_agency_id and not coalesce(p.is_archived, false)
  where p.id is distinct from v_iar
  order by t.ord limit 1;
  if v_iar is null then
    return jsonb_build_object('policies', 0, 'ips_accounts', 0);
  end if;

  -- VUL app with a target premium (Life module + VUL commission split).
  v_ts := (v_month + 3)::timestamp at time zone r.timezone
          + make_interval(secs => 10.5 * 3600 + public.demo_rand(v_seed || 'vul|ts') * 3600);
  v_prem := 4800 + round(public.demo_rand(v_seed || 'vul|prem') * 30) * 100;
  v_pols := public.demo_put_policy(
    p_agency_id, v_seed || 'vul', v_iar, r.office_id, 'Variable Universal Life', v_prem, 'annual', v_ts, true, 'issued',
    v_ts + interval '2 days', p_now, v_iar, r.timezone, round(v_prem * 0.55));

  -- One new investment account per month, rotating through the account types.
  v_open := v_month + 2;
  if v_open <= v_today then
    v_type := (array['rollover_ira', 'education_529', 'variable_annuity', 'roth_ira', 'advisory_brokerage', 'traditional_ira'])[1 + v_idx % 6];
    v_rep := case when v_type in ('rollover_ira', 'variable_annuity', 'advisory_brokerage') or v_rep2 is null then v_iar else v_rep2 end;
    v_label := case v_type
      when 'rollover_ira' then 'Rollover IRA' when 'education_529' then '529 Plan' when 'variable_annuity' then 'Variable Annuity'
      when 'roth_ira' then 'Roth IRA' when 'advisory_brokerage' then 'Advisory' else 'Traditional IRA' end;
    v_amount := case v_type
      when 'rollover_ira' then 45000 + round(public.demo_rand(v_seed || 'ips|amt') * 75) * 1000
      when 'education_529' then 8000 + round(public.demo_rand(v_seed || 'ips|amt') * 12) * 1000
      when 'variable_annuity' then 40000 + round(public.demo_rand(v_seed || 'ips|amt') * 50) * 1000
      when 'advisory_brokerage' then 90000 + round(public.demo_rand(v_seed || 'ips|amt') * 130) * 1000
      else 6500 + round(public.demo_rand(v_seed || 'ips|amt') * 5) * 100 end;
    v_monthly := case v_type when 'education_529' then 300 when 'roth_ira' then 250 when 'traditional_ira' then 200 end;
    v_acct := md5('demo-ips-acct|' || v_seed)::uuid;

    insert into public.ips_accounts(id, agency_id, office_id, producer_id, client_reference, account_type, status, opened_date)
    values (v_acct, p_agency_id, r.office_id, v_rep,
            v_names[1 + floor(public.demo_rand(v_seed || 'ips|name') * cardinality(v_names))::integer] || ' Household - ' || v_label,
            v_type, 'active', v_open)
    on conflict (id) do nothing;
    get diagnostics v_n = row_count;
    if v_n > 0 then
      v_accts := 1;
      insert into public.ips_deposits(id, agency_id, account_id, amount, funded_date)
      values (md5('demo-ips-dep|' || v_seed)::uuid, p_agency_id, v_acct, v_amount, v_open)
      on conflict (id) do nothing;
      if v_monthly is not null then
        insert into public.ips_contribution_schedules(id, agency_id, account_id, monthly_amount, effective_start_month)
        values (md5('demo-ips-sched|' || v_seed)::uuid, p_agency_id, v_acct, v_monthly, (v_month + interval '1 month')::date)
        on conflict (id) do nothing;
      end if;
    end if;
  end if;

  return jsonb_build_object('policies', v_pols, 'ips_accounts', v_accts);
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Rolling refresh (service role / migration) and the dashboard entry point
-- -----------------------------------------------------------------------------
create or replace function public.demo_refresh_run(p_agency_id uuid, p_now timestamptz default now(), p_max_days integer default 45)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.demo_agency_registry%rowtype;
  v_today date;
  v_from date;
  v_day date;
  v_month date;
  v_claims text := current_setting('request.jwt.claims', true);
  v_sub text := current_setting('request.jwt.claim.sub', true);
  v_res jsonb;
  v_acts integer := 0;
  v_pols integer := 0;
  v_accts integer := 0;
  v_promoted integer := 0;
begin
  perform public.demo_assert_demo_agency(p_agency_id);
  if p_now is null or p_now > now() + interval '1 minute' then
    raise exception 'Demo refresh refused: % is in the future', p_now using errcode = '22023';
  end if;
  select * into r from public.demo_agency_registry where agency_id = p_agency_id for update;

  v_today := (p_now at time zone r.timezone)::date;
  v_from := greatest(least(coalesce(r.generated_through, v_today), v_today), v_today - greatest(coalesce(p_max_days, 0), 0));

  -- Generated rows carry their own logged_by; the attribution trigger only stamps auth.uid() for signed-in writes.
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);

  v_day := v_from;
  while v_day <= v_today loop
    v_res := public.demo_generate_day(p_agency_id, v_day, p_now);
    v_acts := v_acts + (v_res->>'activities')::integer;
    v_pols := v_pols + (v_res->>'policies')::integer;
    v_day := v_day + 1;
  end loop;

  v_month := date_trunc('month', v_from)::date;
  while v_month <= v_today loop
    v_res := public.demo_generate_month(p_agency_id, v_month, p_now);
    v_pols := v_pols + (v_res->>'policies')::integer;
    v_accts := v_accts + (v_res->>'ips_accounts')::integer;
    v_month := (v_month + interval '1 month')::date;
  end loop;

  update public.policies p
     set status = g.final_status,
         logged_at = g.resolve_at,
         issued_at = case when g.final_status = 'issued' then g.resolve_at else p.issued_at end,
         effective_date = case when g.final_status = 'issued' then coalesce(p.effective_date, (g.resolve_at at time zone r.timezone)::date) else p.effective_date end
    from public.demo_generated_policies g
   where g.agency_id = p_agency_id
     and p.agency_id = p_agency_id
     and p.id = g.policy_id
     and p.status = g.from_status
     and g.resolve_at <= p_now;
  get diagnostics v_promoted = row_count;
  delete from public.demo_generated_policies where agency_id = p_agency_id and resolve_at <= p_now;

  update public.demo_agency_registry
     set generated_through = greatest(coalesce(generated_through, v_today), v_today),
         last_refreshed_at = now()
   where agency_id = p_agency_id;

  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);

  return jsonb_build_object('status', 'refreshed', 'from', v_from, 'through', v_today,
    'activities', v_acts, 'policies', v_pols, 'ips_accounts', v_accts, 'promoted', v_promoted);
end;
$$;

-- Dashboard entry point. The agency comes from the caller's own profile, never from an argument.
create or replace function public.refresh_demo_agency()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_agency uuid;
  v_last timestamptz;
begin
  select p.agency_id into v_agency from public.profiles p where p.id = auth.uid();
  if v_agency is distinct from 'a523642c-4a0a-479a-b2eb-e37864b9626f'::uuid then
    return jsonb_build_object('status', 'skipped');
  end if;
  select last_refreshed_at into v_last from public.demo_agency_registry where agency_id = v_agency for update skip locked;
  if not found then
    return jsonb_build_object('status', 'busy');
  end if;
  if v_last is not null and v_last > now() - interval '10 minutes' then
    return jsonb_build_object('status', 'fresh');
  end if;
  return public.demo_refresh_run(v_agency, now(), 45);
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. One-time IPS & Securities showcase
-- -----------------------------------------------------------------------------
create or replace function public.demo_seed_showcase(p_agency_id uuid, p_now timestamptz default now())
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.demo_agency_registry%rowtype;
  v_today date;
  v_month date;
  v_iar uuid;
  v_rep2 uuid;
  v_acct record;
begin
  perform public.demo_assert_demo_agency(p_agency_id);
  select * into r from public.demo_agency_registry where agency_id = p_agency_id;
  v_today := (p_now at time zone r.timezone)::date;
  v_month := date_trunc('month', v_today)::date;

  update public.agencies a
     set ips_enabled = true,
         ips_license_series_6_63 = true,
         ips_license_variable_products = true,
         ips_license_advisory_65 = true,
         custom_product_lines = case
           when coalesce(a.custom_product_lines, '[]'::jsonb) @> '[{"name": "Variable Universal Life"}]'::jsonb then a.custom_product_lines
           else coalesce(a.custom_product_lines, '[]'::jsonb) || '[{"name": "Variable Universal Life", "parent": "Life"}]'::jsonb end,
         custom_roles = case
           when jsonb_typeof(a.custom_roles) = 'array' then (
             select jsonb_agg(case when e->>'id' = 'manager' then jsonb_set(e, '{permissions,view_team_comm}', 'true'::jsonb, true) else e end order by ord)
             from jsonb_array_elements(a.custom_roles) with ordinality t(e, ord))
           else a.custom_roles end
   where a.id = p_agency_id;

  update public.offices
     set ips_existing_trail_book = 4250000,
         ips_existing_annuity_trail_book = 1850000,
         ips_existing_advisory_aum_book = 6400000
   where id = r.office_id and agency_id = p_agency_id;

  select p.id into v_iar
  from jsonb_array_elements(r.ips_reps) with ordinality t(e, ord)
  join public.profiles p on p.id = (t.e->>'id')::uuid and p.agency_id = p_agency_id
  where coalesce((t.e->>'iar')::boolean, false)
  order by t.ord limit 1;
  select p.id into v_rep2
  from jsonb_array_elements(r.ips_reps) with ordinality t(e, ord)
  join public.profiles p on p.id = (t.e->>'id')::uuid and p.agency_id = p_agency_id
  where p.id is distinct from v_iar
  order by t.ord limit 1;
  if v_iar is null then
    return;
  end if;
  v_rep2 := coalesce(v_rep2, v_iar);

  update public.profiles set is_registered_rep = true where agency_id = p_agency_id and id in (v_iar, v_rep2);
  update public.profiles set is_iar_authorized = true where agency_id = p_agency_id and id = v_iar;

  insert into public.ips_rep_comp_plans(profile_id, agency_id, config)
  values (v_iar, p_agency_id, public.ips_default_rep_comp_plan())
  on conflict (profile_id) do nothing;
  if v_rep2 <> v_iar then
    insert into public.ips_rep_comp_plans(profile_id, agency_id, config)
    values (v_rep2, p_agency_id, jsonb_build_object(
      'funds', jsonb_build_object('mode', 'split', 'rate', 45),
      'annuities', jsonb_build_object('mode', 'split', 'rate', 45),
      'vul', jsonb_build_object('mode', 'split', 'rate', 50),
      'advisory', jsonb_build_object('mode', 'split', 'rate', 40),
      'trails', jsonb_build_object('mode', 'split', 'rate', 40)))
    on conflict (profile_id) do nothing;
  end if;

  for v_acct in
    select * from (values
      ('rollover', v_iar, 'Whitcombe Household - Rollover IRA', 'rollover_ira', (v_month - interval '2 months')::date + 8, 86500::numeric, null::numeric),
      ('529', v_rep2, 'Ferreira Family - 529 Plan', 'education_529', (v_month - interval '1 month')::date + 4, 12000, 400),
      ('va', v_iar, 'Okonkwo Household - Variable Annuity', 'variable_annuity', (v_month - interval '1 month')::date + 13, 65000, null),
      ('advisory', v_iar, 'Lindqvist Trust - Advisory', 'advisory_brokerage', least(v_today, v_month + 2), 150000, null),
      ('roth', v_rep2, 'Marchetti Household - Roth IRA', 'roth_ira', (v_month - interval '3 months')::date + 19, 7000, 300)
    ) as a(slot, rep, label, account_type, opened, amount, monthly)
  loop
    insert into public.ips_accounts(id, agency_id, office_id, producer_id, client_reference, account_type, status, opened_date)
    values (md5('demo-ips-seed|' || v_acct.slot)::uuid, p_agency_id, r.office_id, v_acct.rep, v_acct.label, v_acct.account_type, 'active', v_acct.opened)
    on conflict (id) do nothing;
    insert into public.ips_deposits(id, agency_id, account_id, amount, funded_date)
    values (md5('demo-ips-seed-dep|' || v_acct.slot)::uuid, p_agency_id, md5('demo-ips-seed|' || v_acct.slot)::uuid, v_acct.amount, v_acct.opened)
    on conflict (id) do nothing;
    if v_acct.monthly is not null then
      insert into public.ips_contribution_schedules(id, agency_id, account_id, monthly_amount, effective_start_month)
      values (md5('demo-ips-seed-sched|' || v_acct.slot)::uuid, p_agency_id, md5('demo-ips-seed|' || v_acct.slot)::uuid, v_acct.monthly,
              (date_trunc('month', v_acct.opened) + interval '1 month')::date)
      on conflict (id) do nothing;
    end if;
  end loop;
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. Privileges: generators are internal; the dashboard only gets refresh_demo_agency()
-- -----------------------------------------------------------------------------
revoke all on function public.demo_assert_demo_agency(uuid) from public;
revoke all on function public.demo_put_policy(uuid, text, uuid, uuid, text, numeric, text, timestamptz, boolean, text, timestamptz, timestamptz, uuid, text, numeric) from public;
revoke all on function public.demo_generate_day(uuid, date, timestamptz) from public;
revoke all on function public.demo_generate_month(uuid, date, timestamptz) from public;
revoke all on function public.demo_refresh_run(uuid, timestamptz, integer) from public;
revoke all on function public.demo_seed_showcase(uuid, timestamptz) from public;
revoke all on function public.refresh_demo_agency() from public;
do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public.demo_assert_demo_agency(uuid)',
    'public.demo_put_policy(uuid, text, uuid, uuid, text, numeric, text, timestamptz, boolean, text, timestamptz, timestamptz, uuid, text, numeric)',
    'public.demo_generate_day(uuid, date, timestamptz)',
    'public.demo_generate_month(uuid, date, timestamptz)',
    'public.demo_refresh_run(uuid, timestamptz, integer)',
    'public.demo_seed_showcase(uuid, timestamptz)',
    'public.refresh_demo_agency()'
  ] loop
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon', fn);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke all on function %s from authenticated', fn);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.demo_refresh_run(uuid, timestamptz, integer) to service_role';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'grant execute on function public.refresh_demo_agency() to authenticated';
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 8. Register the Demo Agency (when this database has it), seed the showcase and backfill through today
-- -----------------------------------------------------------------------------
do $$
declare
  v_agency constant uuid := 'a523642c-4a0a-479a-b2eb-e37864b9626f';
  v_office uuid;
  v_tz text;
  v_last date;
  v_jordan uuid;
  v_graysen uuid;
begin
  if not exists (select 1 from public.agencies where id = v_agency) then
    raise notice 'Demo Agency not present in this database; nothing to seed.';
    return;
  end if;
  select id into v_office from public.offices where agency_id = v_agency order by name = 'Demo HQ' desc, id limit 1;
  if v_office is null then
    raise notice 'Demo Agency has no office; nothing to seed.';
    return;
  end if;
  select coalesce(nullif(to_jsonb(a)->>'timezone', ''), 'America/Los_Angeles') into v_tz from public.agencies a where a.id = v_agency;

  select id into v_jordan from public.profiles
   where agency_id = v_agency and lower(first_name) = 'jordan' and lower(last_name) = 'price' and not coalesce(is_archived, false) limit 1;
  select id into v_graysen from public.profiles
   where agency_id = v_agency and lower(first_name) = 'graysen' and lower(last_name) = 'denlinger' and not coalesce(is_archived, false) limit 1;

  select (max(logged_at) at time zone v_tz)::date + 1 into v_last from public.activities where agency_id = v_agency;

  insert into public.demo_agency_registry(agency_id, office_id, producers, service_staff, peer_loggers, ips_reps, timezone, generated_through)
  values (
    v_agency, v_office,
    coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'weight',
                case lower(p.first_name || ' ' || p.last_name)
                  when 'graysen denlinger' then 1.2 when 'alex baklamov' then 1.05
                  when 'stormy monroe' then 0.9 when 'jordan price' then 0.85 else 0.8 end) order by p.id)
              from public.profiles p
              where p.agency_id = v_agency and p.role in ('producer', 'manager') and not coalesce(p.is_archived, false)), '[]'::jsonb),
    coalesce((select jsonb_agg(p.id order by p.id) from public.profiles p
              where p.agency_id = v_agency and p.role = 'service' and not coalesce(p.is_archived, false)), '[]'::jsonb),
    coalesce((select jsonb_agg(p.id order by p.id) from public.profiles p
              where p.agency_id = v_agency and p.role in ('service', 'owner') and not coalesce(p.is_archived, false)), '[]'::jsonb),
    coalesce((select jsonb_agg(x.o order by x.n) from (
                select jsonb_build_object('id', v_jordan, 'iar', true) o, 1 n where v_jordan is not null
                union all
                select jsonb_build_object('id', v_graysen, 'iar', false), 2 where v_graysen is not null) x), '[]'::jsonb),
    v_tz,
    greatest(coalesce(v_last, (now() at time zone v_tz)::date - 30), (now() at time zone v_tz)::date - 120)
  )
  on conflict (agency_id) do nothing;

  perform public.demo_seed_showcase(v_agency, now());
  perform public.demo_refresh_run(v_agency, now(), 120);
end $$;
