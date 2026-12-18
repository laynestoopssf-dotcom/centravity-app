-- Align database permissions with the Roles & Permissions switches the app UI already enforces.
--   1. user_can_manage_agency_settings(): owner always, bookkeeper never, everyone else needs their role's
--      manage_settings switch (unset falls back to true for admin only). A manager no longer passes on role alone.
--   2. edit_historical: user_can_edit_historical() gates the onboarding YTD baseline columns on profiles,
--      crediting an archived teammate, and import_historical_ledger() - the RPC Settings -> Manage Historical
--      Data uses for bulk imports. profile_can_edit_historical() is the service-role twin the Server Actions call.
--   3. comp_plans writes: the owner, or an admin holding manage_settings + view_team_comm.
--   4. A teammate's goal targets need manage_settings (the Gameplan -> Customize Targets / Adjust Goals rule).
-- Idempotent: create or replace / drop policy if exists.

create or replace function public.profile_role_permission(p_profile_id uuid, p_agency_id uuid, p_permission text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case r->'permissions'->p_permission
           when 'true'::jsonb then true
           when 'false'::jsonb then false
         end
    from public.profiles p
    join public.agencies a on a.id = p.agency_id
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(to_jsonb(a.custom_roles)) = 'array' then to_jsonb(a.custom_roles) else '[]'::jsonb end
    ) as r
   where p.id = p_profile_id
     and p.agency_id = p_agency_id
     and r->>'id' = p.role::text
   limit 1;
$$;

create or replace function public.profile_can_manage_agency_settings(p_profile_id uuid, p_agency_id uuid)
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
               else coalesce(public.profile_role_permission(p.id, p.agency_id, 'manage_settings'), p.role = 'admin')
             end
        from public.profiles p
       where p.id = p_profile_id
         and p.agency_id = p_agency_id
         and coalesce(p.is_archived, false) = false
    ),
    false
  );
$$;

create or replace function public.profile_can_edit_historical(p_profile_id uuid, p_agency_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.profile_can_manage_agency_settings(p_profile_id, p_agency_id)
     and coalesce(
       (
         select p.role = 'owner'
                or coalesce(public.profile_role_permission(p.id, p.agency_id, 'edit_historical'), p.role in ('admin', 'manager'))
           from public.profiles p
          where p.id = p_profile_id
            and p.agency_id = p_agency_id
       ),
       false
     );
$$;

create or replace function public.user_can_manage_agency_settings(p_agency_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.profile_can_manage_agency_settings(auth.uid(), p_agency_id);
$$;

create or replace function public.user_can_edit_historical(p_agency_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.profile_can_edit_historical(auth.uid(), p_agency_id);
$$;

create or replace function public.user_can_manage_comp_plans(p_agency_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select p.role = 'owner'
             or (p.role = 'admin'
                 and public.user_can_manage_agency_settings(p_agency_id)
                 and public.user_can_view_team_commissions(p_agency_id))
        from public.profiles p
       where p.id = auth.uid()
         and p.agency_id = p_agency_id
         and coalesce(p.is_archived, false) = false
    ),
    false
  );
$$;

-- The profile_* variants take an arbitrary profile id, so only the service role (and the definer functions
-- above, which run as their owner) may call them.
revoke execute on function public.profile_role_permission(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.profile_can_manage_agency_settings(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.profile_can_edit_historical(uuid, uuid) from public, anon, authenticated;
grant execute on function public.profile_role_permission(uuid, uuid, text) to service_role;
grant execute on function public.profile_can_manage_agency_settings(uuid, uuid) to service_role;
grant execute on function public.profile_can_edit_historical(uuid, uuid) to service_role;
grant execute on function public.user_can_edit_historical(uuid) to authenticated, service_role;
grant execute on function public.user_can_manage_comp_plans(uuid) to authenticated, service_role;

-- 3. comp_plans writes. Reads stay on comp_plans_select_scoped (20261217020000).
drop policy if exists "Owners can manage comp plans" on public.comp_plans;
drop policy if exists comp_plans_insert_managers on public.comp_plans;
drop policy if exists comp_plans_update_managers on public.comp_plans;
drop policy if exists comp_plans_delete_managers on public.comp_plans;
create policy comp_plans_insert_managers on public.comp_plans
  for insert to authenticated
  with check (public.user_can_manage_comp_plans(agency_id));
create policy comp_plans_update_managers on public.comp_plans
  for update to authenticated
  using (public.user_can_manage_comp_plans(agency_id))
  with check (public.user_can_manage_comp_plans(agency_id));
create policy comp_plans_delete_managers on public.comp_plans
  for delete to authenticated
  using (public.user_can_manage_comp_plans(agency_id));

-- 4. Team edits: a role holding manage_settings reaches teammates' rows (Settings -> Team Management); what it
-- may change is decided by the trigger below.
drop policy if exists profiles_update_team on public.profiles;
create policy profiles_update_team on public.profiles
  for update to authenticated
  using (
    id <> auth.uid()
    and (
      public.user_is_agency_owner_admin(agency_id)
      or (public.user_is_active_member(agency_id) and public.user_has_manage_coaching(agency_id))
      or public.user_can_manage_agency_settings(agency_id)
    )
  )
  with check (
    public.user_is_agency_owner_admin(agency_id)
    or (public.user_is_active_member(agency_id) and public.user_has_manage_coaching(agency_id))
    or public.user_can_manage_agency_settings(agency_id)
  );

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
  c_ytd_baseline constant text[] := array[
    'starting_ytd_year', 'starting_ytd_premium', 'starting_ytd_bound_apps',
    'starting_ytd_auto_apps', 'starting_ytd_auto_premium', 'starting_ytd_fire_apps', 'starting_ytd_fire_premium',
    'starting_ytd_life_apps', 'starting_ytd_life_premium', 'starting_ytd_health_apps', 'starting_ytd_health_premium'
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

  if v_changed && c_ytd_baseline and not public.user_can_edit_historical(old.agency_id) then
    raise exception 'Changing YTD baseline data requires the Manage Historical Data permission' using errcode = '42501';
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

  if v_changed && c_goals and not public.user_can_manage_agency_settings(old.agency_id) then
    raise exception 'Editing a teammate''s targets requires the Manage Agency Settings permission' using errcode = '42501';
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

  if v_changed <@ c_goals and old.role not in ('owner', 'admin') then
    return new;
  end if;

  raise exception 'Only an agency owner or admin can update team members' using errcode = '42501';
end;
$$;

-- 2b. Crediting an archived teammate is a historical import, so it needs edit_historical (was: any manager).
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
      if coalesce(v_recipient.is_archived, false) then
        raise exception 'That teammate is archived' using errcode = '42501';
      end if;
    end if;
    if coalesce(v_recipient.is_archived, false)
       and (tg_op = 'INSERT' or new.user_id is distinct from old.user_id)
       and not public.user_can_edit_historical(new.agency_id) then
      raise exception 'Crediting an archived teammate requires the Manage Historical Data permission' using errcode = '42501';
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

-- 2c. Bulk historical import (Smart Scatter Matrix + ECRM CSV). Security invoker: every row still runs through
-- the caller's RLS and the attribution / ledger / demo triggers; this only adds the edit_historical gate.
create or replace function public.import_historical_ledger(p_table text, p_rows jsonb)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_agency uuid := public.current_profile_agency_id();
  v_allowed text[];
  v_cols text[];
  v_list text;
  v_count integer;
begin
  if not coalesce(public.user_can_edit_historical(v_agency), false) then
    raise exception 'HISTORICAL_FORBIDDEN: Manage Historical Data is turned off for your role' using errcode = '42501';
  end if;
  v_allowed := case p_table
    when 'activities' then array['agency_id', 'office_id', 'user_id', 'activity_type', 'logged_at']
    when 'policies' then array[
      'agency_id', 'office_id', 'user_id', 'product_line', 'premium_amount', 'payment_cycle', 'status',
      'logged_at', 'written_at', 'bound_at', 'issued_at',
      'client_identifier_hash', 'client_identifier_trigrams', 'client_identifier_ciphertext', 'client_identifier_iv'
    ]
  end;
  if v_allowed is null then
    raise exception 'Unsupported import table: %', p_table using errcode = '22023';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'p_rows must be a JSON array' using errcode = '22023';
  end if;
  if jsonb_array_length(p_rows) = 0 then
    return 0;
  end if;
  if jsonb_array_length(p_rows) > 1000 then
    raise exception 'Import at most 1000 rows per call' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_rows) e
     where jsonb_typeof(e) <> 'object' or (e ->> 'agency_id') is distinct from v_agency::text
  ) then
    raise exception 'Historical imports must target your own agency' using errcode = '42501';
  end if;

  select array_agg(distinct k order by k) into v_cols
    from jsonb_array_elements(p_rows) e, jsonb_object_keys(e) k;
  if not (v_cols <@ v_allowed) then
    raise exception 'Unsupported import column(s): %',
      array_to_string(array(select unnest(v_cols) except select unnest(v_allowed)), ', ') using errcode = '22023';
  end if;

  select string_agg(quote_ident(c), ', ' order by c) into v_list from unnest(v_cols) c;
  execute format('insert into public.%I (%s) select %s from jsonb_populate_recordset(null::public.%I, $1)',
                 p_table, v_list, v_list, p_table)
    using p_rows;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke execute on function public.import_historical_ledger(text, jsonb) from public, anon;
grant execute on function public.import_historical_ledger(text, jsonb) to authenticated, service_role;
