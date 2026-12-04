-- =============================================================================
-- Peer activity logging + Pivot ledger attribution.
-- -----------------------------------------------------------------------------
--   1. agencies.allow_peer_activity_logging (default true): any active member may credit Touches, Convos,
--      Pivots, Quotes and Bound apps to another active teammate (or the Owner) in the same agency.
--      Off: non-manager producers can only log for themselves. Only an owner/admin can change it.
--   2. activities.logged_by / policies.logged_by: who actually entered the row. Stamped server-side from
--      auth.uid() on every browser insert (a client can't spoof it) and frozen on update. Null on
--      historical rows and service-role writes = the credited producer logged it themselves.
--   3. INSERT policies: a permissive intra-agency policy (so peer rows aren't rejected by a self-only
--      policy) plus a RESTRICTIVE agency-isolation policy, so a cross-agency insert fails with 42501 no
--      matter what other permissive policy exists live.
--   4. guard_activity_attribution(): the recipient rules (peer setting, active same-agency recipient, no
--      bookkeeper credit, only a manager re-credits someone else's row) and the VUL Registered Rep gate
--      on policies (when the agency's Variable Life & Annuities license is on). IPS accounts keep their own
--      recipient / IAR gates in ips_accounts_enforce_comp_rules (20261203010000).
--
-- Pivots already live in activities (activity_type = 'pivot', pivoted_to_line + the E2EE identifier
-- columns), so they need no schema change: the Ledger / Weekly Rank changes are client-side and Pivot
-- deletes use activities_delete_scoped (20261201020000).
--
-- Idempotent: add column if not exists, policies dropped by name before being created, functions are
-- create-or-replace, triggers dropped before being created.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Agency setting.
-- -----------------------------------------------------------------------------
alter table public.agencies add column if not exists allow_peer_activity_logging boolean not null default true;

comment on column public.agencies.allow_peer_activity_logging is 'When true, any active member can log Touches, Convos, Pivots, Quotes and Bound apps for another active teammate (or the Owner) in the same agency. When false, only owner / admin / manager-level members can log for someone else.';

create or replace function public.guard_agencies_peer_logging()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  if new.allow_peer_activity_logging is distinct from old.allow_peer_activity_logging
     and not public.user_is_agency_owner_admin(old.id) then
    raise exception 'Only an agency owner or admin can change peer activity logging' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists agencies_guard_peer_logging on public.agencies;
create trigger agencies_guard_peer_logging
  before update on public.agencies
  for each row execute function public.guard_agencies_peer_logging();

-- -----------------------------------------------------------------------------
-- 2. logged_by on activities and policies.
-- -----------------------------------------------------------------------------
alter table public.activities add column if not exists logged_by uuid default auth.uid();
alter table public.policies add column if not exists logged_by uuid default auth.uid();

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'activities_logged_by_fkey') then
    alter table public.activities add constraint activities_logged_by_fkey
      foreign key (logged_by) references public.profiles(id) on delete set null;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'policies_logged_by_fkey') then
    alter table public.policies add constraint policies_logged_by_fkey
      foreign key (logged_by) references public.profiles(id) on delete set null;
  end if;
end;
$$;

comment on column public.activities.logged_by is 'Profile that entered this row (auth.uid() at insert). Differs from user_id when a teammate logged it on the producer''s behalf. Null = self-logged / system.';
comment on column public.policies.logged_by is 'Profile that entered this row (auth.uid() at insert). Differs from user_id when a teammate logged it on the producer''s behalf. Null = self-logged / system.';

-- -----------------------------------------------------------------------------
-- 3. Recipient rules.
-- -----------------------------------------------------------------------------
-- Mirrors utils/productLines.ts isVariableUniversalLife (/variable\s+universal|\bvul\b/i).
create or replace function public.is_variable_universal_life(p_product_line text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(p_product_line, '') ~* '(variable\s+universal|\mvul\M)';
$$;

-- Checked on insert, and on update only when the credited producer / agency (or, for policies, the product
-- line) changes - so status edits, pipeline moves and notes on existing rows never re-run it.
-- auth.uid() is null for the service role / cron / SQL Editor: those writers keep whatever they send.
create or replace function public.guard_activity_attribution()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_actor public.profiles%rowtype;
  v_recipient public.profiles%rowtype;
  v_agency public.agencies%rowtype;
  v_is_policy boolean := tg_table_name = 'policies';
  v_product_line text;
  v_old_product_line text;
begin
  if tg_op = 'INSERT' then
    if v_uid is not null then
      new.logged_by := v_uid;
    end if;
  else
    new.logged_by := old.logged_by;
    if v_is_policy then
      v_product_line := to_jsonb(new) ->> 'product_line';
      v_old_product_line := to_jsonb(old) ->> 'product_line';
    end if;
    if new.user_id is not distinct from old.user_id
       and new.agency_id is not distinct from old.agency_id
       and v_product_line is not distinct from v_old_product_line then
      return new;
    end if;
  end if;

  if v_uid is null then
    return new;
  end if;

  select * into v_actor from public.profiles where id = v_uid;
  if not found or v_actor.agency_id is distinct from new.agency_id or coalesce(v_actor.is_archived, false) then
    raise exception 'You can only log activity inside your own agency' using errcode = '42501';
  end if;

  if tg_op = 'UPDATE' and new.user_id is distinct from old.user_id
     and old.user_id is distinct from v_uid
     and not public.user_can_view_agency_rows(new.agency_id) then
    raise exception 'Only a manager can move another producer''s credit' using errcode = '42501';
  end if;

  select * into v_recipient from public.profiles where id = new.user_id and agency_id = new.agency_id;
  if not found then
    raise exception 'That teammate isn''t part of your agency' using errcode = '42501';
  end if;

  if new.user_id <> v_uid then
    if v_actor.role = 'bookkeeper' then
      raise exception 'Bookkeepers can''t log activity for teammates' using errcode = '42501';
    end if;
    if v_recipient.role = 'bookkeeper' then
      raise exception 'Activity can''t be credited to a bookkeeper' using errcode = '42501';
    end if;
    select * into v_agency from public.agencies where id = new.agency_id;
    if not public.user_can_view_agency_rows(new.agency_id) then
      if not coalesce(v_agency.allow_peer_activity_logging, true) then
        raise exception 'Peer activity logging is off for this agency - you can only log your own activity' using errcode = '42501';
      end if;
      -- Managers may still credit archived teammates (historical imports); peers only credit active ones.
      if coalesce(v_recipient.is_archived, false) then
        raise exception 'That teammate is archived' using errcode = '42501';
      end if;
    end if;
  end if;

  if v_is_policy and public.is_variable_universal_life(to_jsonb(new) ->> 'product_line') then
    if v_agency.id is null then
      select * into v_agency from public.agencies where id = new.agency_id;
    end if;
    if coalesce((to_jsonb(v_agency) ->> 'ips_enabled')::boolean, false)
       and coalesce((to_jsonb(v_agency) ->> 'ips_license_variable_products')::boolean, false)
       and not (
         v_recipient.role = 'owner'
         or (coalesce((to_jsonb(v_recipient) ->> 'is_registered_rep')::boolean, false)
             and not coalesce(v_recipient.is_archived, false))
       ) then
      raise exception 'Variable Universal Life can only be credited to the agency owner or an active Registered Rep' using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists activities_guard_attribution on public.activities;
create trigger activities_guard_attribution
  before insert or update on public.activities
  for each row execute function public.guard_activity_attribution();

drop trigger if exists policies_guard_attribution on public.policies;
create trigger policies_guard_attribution
  before insert or update on public.policies
  for each row execute function public.guard_activity_attribution();

-- -----------------------------------------------------------------------------
-- 4. INSERT policies.
-- -----------------------------------------------------------------------------
drop policy if exists activities_insert_agency_member on public.activities;
create policy activities_insert_agency_member
  on public.activities for insert to authenticated
  with check (public.user_is_active_member(agency_id));

drop policy if exists activities_insert_agency_isolation on public.activities;
create policy activities_insert_agency_isolation
  on public.activities as restrictive for insert to authenticated
  with check (public.user_is_active_member(agency_id));

drop policy if exists policies_insert_agency_member on public.policies;
create policy policies_insert_agency_member
  on public.policies for insert to authenticated
  with check (public.user_is_active_member(agency_id));

drop policy if exists policies_insert_agency_isolation on public.policies;
create policy policies_insert_agency_isolation
  on public.policies as restrictive for insert to authenticated
  with check (public.user_is_active_member(agency_id));
