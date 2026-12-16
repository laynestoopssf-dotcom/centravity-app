-- =============================================================================
-- Contact Method tracking on quotes / binds + Evergreen Demo distribution
-- -----------------------------------------------------------------------------
-- 1. policies.contact_method: how the client was worked for this quote/bind (phone, text, email,
--    other). Nullable: optional at log time, and every row logged before this migration stays
--    "untracked" (Reports computes its shares across tracked rows only). Separate from
--    quote_origin / bound_origin, which record how the lead arrived (call / text / inbound).
-- 2. demo_put_policy stamps a realistic, deterministic method on every generated demo quote/bind,
--    correlated with its origin (texted leads are mostly worked by text, inbound by email/other).
-- 3. Recent Demo Agency rows (last 120 days) are backfilled the same way; older demo history stays
--    untracked so the Reports card's "untracked historical rows" note is demonstrable.
--
-- Idempotent: safe to apply twice. Touches no real agency's rows.
-- =============================================================================

alter table public.policies add column if not exists contact_method text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'policies_contact_method_check' and conrelid = 'public.policies'::regclass
  ) then
    alter table public.policies
      add constraint policies_contact_method_check
      check (contact_method is null or contact_method in ('phone', 'text', 'email', 'other'));
  end if;
end $$;

comment on column public.policies.contact_method is
  'How the client was worked for this quote/bind: phone | text | email | other. NULL = not tracked (optional; pre-Dec 2026 rows).';

-- -----------------------------------------------------------------------------
-- Demo: deterministic contact method for a generated policy key, biased by its origin.
-- -----------------------------------------------------------------------------
create or replace function public.demo_contact_method(p_key text, p_origin text)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_origin = 'text' then
      case when r < 0.74 then 'text' when r < 0.90 then 'phone' when r < 0.97 then 'email' else 'other' end
    when p_origin = 'inbound_other' then
      case when r < 0.38 then 'email' when r < 0.68 then 'phone' when r < 0.86 then 'other' else 'text' end
    else
      case when r < 0.70 then 'phone' when r < 0.84 then 'text' when r < 0.95 then 'email' else 'other' end
  end
  from (select public.demo_rand(p_key || '|cm') as r) s;
$$;

-- Same body as 20261208010000 plus contact_method.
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
    vul_target_premium, contact_method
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
    p_vul_target,
    public.demo_contact_method(p_key, v_origin)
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

-- Internal helpers stay service-role only (create or replace keeps an existing ACL, but a fresh
-- function gets Supabase's default EXECUTE grant to the API roles).
revoke all on function public.demo_contact_method(text, text) from public;
revoke all on function public.demo_put_policy(uuid, text, uuid, uuid, text, numeric, text, timestamptz, boolean, text, timestamptz, timestamptz, uuid, text, numeric) from public;
do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public.demo_contact_method(text, text)',
    'public.demo_put_policy(uuid, text, uuid, uuid, text, numeric, text, timestamptz, boolean, text, timestamptz, timestamptz, uuid, text, numeric)'
  ] loop
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon', fn);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke all on function %s from authenticated', fn);
    end if;
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- Demo backfill: recent Demo Agency quotes / binds only (pinned id, registry must exist).
-- -----------------------------------------------------------------------------
do $$
declare
  v_agency constant uuid := 'a523642c-4a0a-479a-b2eb-e37864b9626f';
begin
  if to_regclass('public.demo_agency_registry') is null
     or not exists (select 1 from public.demo_agency_registry where agency_id = v_agency) then
    raise notice 'Demo Agency not registered in this database; no contact_method backfill.';
    return;
  end if;
  update public.policies p
     set contact_method = public.demo_contact_method(p.id::text, coalesce(p.quote_origin, p.bound_origin, 'call'))
   where p.agency_id = v_agency
     and p.contact_method is null
     and p.status in ('quoted', 'bound', 'issued', 'not_taken')
     and coalesce(p.written_at, p.logged_at) >= now() - interval '120 days';
end $$;
