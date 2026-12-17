-- =============================================================================
-- Scheduled IPS appointments + Commissions status audit
--
-- 1. public.ips_appointments: one row per IPS appointment booked from the Team Scoreboard hot button.
--    Reads: any active member of the agency. Writes: the agency must have IPS enabled; a producer
--    books / edits / deletes their own rows, owners & managers (user_can_view_agency_rows) any row in
--    the agency. The public demo viewer is denied every write (restrictive policies + statement guard).
-- 2. policies.closed_reason: Withdrawn vs. Declined for a pending policy closed as 'not_taken'.
--    Cleared automatically whenever the status leaves 'not_taken'.
-- 3. policies_guard_status_change: a signed-in user may change a policy's status / issued_at only on
--    their own policy, one they logged for a teammate, or (owners & managers) any agency policy.
--    Service-role / cron writes (no auth.uid()) are unaffected.
-- 4. Evergreen demo agency only: a small December set of appointments (skipped unless IPS is on there
--    and the table is still empty for it). No other agency's data is touched.
-- =============================================================================

create or replace function public.agency_ips_enabled(p_agency_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select a.ips_enabled from public.agencies a where a.id = p_agency_id), false);
$$;

revoke all on function public.agency_ips_enabled(uuid) from public;
grant execute on function public.agency_ips_enabled(uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 1. ips_appointments
-- -----------------------------------------------------------------------------
create table if not exists public.ips_appointments (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null references public.agencies(id) on delete cascade,
  producer_id uuid not null references public.profiles(id) on delete cascade,
  location_id uuid references public.offices(id) on delete set null,
  prospect_name text not null,
  appointment_date date not null,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  constraint ips_appointments_prospect_name_check check (prospect_name = btrim(prospect_name) and char_length(prospect_name) between 1 and 120)
);

create index if not exists ips_appointments_agency_created_idx on public.ips_appointments (agency_id, created_at desc);
create index if not exists ips_appointments_agency_appt_idx on public.ips_appointments (agency_id, appointment_date desc);
create index if not exists ips_appointments_producer_idx on public.ips_appointments (producer_id);
create index if not exists ips_appointments_location_idx on public.ips_appointments (location_id);
create index if not exists ips_appointments_created_by_idx on public.ips_appointments (created_by);

alter table public.ips_appointments enable row level security;
revoke all on public.ips_appointments from anon;
grant select, insert, update, delete on public.ips_appointments to authenticated;
grant all on public.ips_appointments to service_role;

drop policy if exists "ips_appointments_select" on public.ips_appointments;
create policy "ips_appointments_select" on public.ips_appointments
  for select to authenticated
  using (
    agency_id = (select public.current_profile_agency_id())
    and (select public.user_is_active_member((select public.current_profile_agency_id())))
  );

drop policy if exists "ips_appointments_insert" on public.ips_appointments;
create policy "ips_appointments_insert" on public.ips_appointments
  for insert to authenticated
  with check (
    agency_id = (select public.current_profile_agency_id())
    and created_by = (select auth.uid())
    and (select public.agency_ips_enabled((select public.current_profile_agency_id())))
    and public.ips_account_refs_valid(agency_id, location_id, producer_id)
    and public.user_can_delete_agency_row(agency_id, producer_id)
  );

drop policy if exists "ips_appointments_update" on public.ips_appointments;
create policy "ips_appointments_update" on public.ips_appointments
  for update to authenticated
  using (
    agency_id = (select public.current_profile_agency_id())
    and public.user_can_delete_agency_row(agency_id, producer_id)
  )
  with check (
    agency_id = (select public.current_profile_agency_id())
    and (select public.agency_ips_enabled((select public.current_profile_agency_id())))
    and public.ips_account_refs_valid(agency_id, location_id, producer_id)
    and public.user_can_delete_agency_row(agency_id, producer_id)
  );

drop policy if exists "ips_appointments_delete" on public.ips_appointments;
create policy "ips_appointments_delete" on public.ips_appointments
  for delete to authenticated
  using (
    agency_id = (select public.current_profile_agency_id())
    and public.user_can_delete_agency_row(agency_id, producer_id)
  );

-- Same read-only demo boundary every other RLS table got in 20261217010000.
drop policy if exists public_demo_viewer_no_insert on public.ips_appointments;
drop policy if exists public_demo_viewer_no_update on public.ips_appointments;
drop policy if exists public_demo_viewer_no_delete on public.ips_appointments;
create policy public_demo_viewer_no_insert on public.ips_appointments as restrictive for insert to authenticated
  with check (not (select public.is_public_demo_viewer()));
create policy public_demo_viewer_no_update on public.ips_appointments as restrictive for update to authenticated
  using (not (select public.is_public_demo_viewer())) with check (not (select public.is_public_demo_viewer()));
create policy public_demo_viewer_no_delete on public.ips_appointments as restrictive for delete to authenticated
  using (not (select public.is_public_demo_viewer()));

drop trigger if exists zz_public_demo_viewer_guard on public.ips_appointments;
create trigger zz_public_demo_viewer_guard before insert or update or delete on public.ips_appointments
  for each statement execute function public.guard_public_demo_viewer_writes();

-- -----------------------------------------------------------------------------
-- 2. policies.closed_reason
-- -----------------------------------------------------------------------------
alter table public.policies add column if not exists closed_reason text;
alter table public.policies drop constraint if exists policies_closed_reason_check;
alter table public.policies add constraint policies_closed_reason_check
  check (closed_reason is null or (closed_reason in ('withdrawn', 'declined') and status = 'not_taken'));

-- -----------------------------------------------------------------------------
-- 3. Status-change guard
-- -----------------------------------------------------------------------------
create or replace function public.guard_policy_status_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if new.status is distinct from 'not_taken' then
    new.closed_reason := null;
  end if;

  if tg_op = 'UPDATE'
     and v_uid is not null
     and (new.status is distinct from old.status or new.issued_at is distinct from old.issued_at)
     and not public.user_can_delete_agency_row(old.agency_id, old.user_id)
     and not (old.logged_by is not distinct from v_uid and public.user_is_active_member(old.agency_id))
     and not exists (
       -- Life tab issuers: a custom role granted view_life_module works the agency's Life pipeline.
       select 1
         from public.profiles p
         join public.agencies a on a.id = p.agency_id
         cross join lateral jsonb_array_elements(
           case when jsonb_typeof(to_jsonb(a.custom_roles)) = 'array' then to_jsonb(a.custom_roles) else '[]'::jsonb end
         ) as r
        where p.id = v_uid
          and p.agency_id = old.agency_id
          and not coalesce(p.is_archived, false)
          and p.role <> 'bookkeeper'
          and r->>'id' = p.role::text
          and r->'permissions'->'view_life_module' = 'true'::jsonb
     ) then
    raise exception 'POLICY_STATUS_FORBIDDEN: only the credited producer or an owner/manager can change this policy''s status'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

revoke all on function public.guard_policy_status_change() from public, anon, authenticated;

drop trigger if exists policies_guard_status_change on public.policies;
create trigger policies_guard_status_change
  before insert or update on public.policies
  for each row execute function public.guard_policy_status_change();

-- -----------------------------------------------------------------------------
-- 4. Evergreen demo agency seed (December appointments)
-- -----------------------------------------------------------------------------
do $$
declare
  v_agency constant uuid := 'a523642c-4a0a-479a-b2eb-e37864b9626f';
begin
  if not public.agency_ips_enabled(v_agency) then
    return;
  end if;
  if exists (select 1 from public.ips_appointments where agency_id = v_agency) then
    return;
  end if;

  insert into public.ips_appointments (agency_id, producer_id, location_id, prospect_name, appointment_date, created_at, created_by)
  select v_agency, p.id, p.office_id, v.prospect_name, v.appointment_date, v.created_at, coalesce(v.created_by, p.id)
    from (values
      ('30148508-8582-4a15-bb37-ebe7ebe33eff'::uuid, 'Marcus & Elena Whitfield', date '2026-12-04', timestamptz '2026-12-01 10:15:00-08', null::uuid),
      ('583a0466-7907-4c26-9575-9b4790d9a60d'::uuid, 'Dr. Priya Raman',          date '2026-12-09', timestamptz '2026-12-02 14:30:00-08', null::uuid),
      ('126b8dac-b76b-43c6-9464-21f33c98a145'::uuid, 'Tom Kessler',              date '2026-12-10', timestamptz '2026-12-03 11:05:00-08', null::uuid),
      ('30148508-8582-4a15-bb37-ebe7ebe33eff'::uuid, 'Hannah Oduya',             date '2026-12-11', timestamptz '2026-12-04 09:40:00-08', null::uuid),
      ('a55707ab-da71-4eb8-a8e6-1baf3d44223d'::uuid, 'Ray & Linda Castillo',     date '2026-12-15', timestamptz '2026-12-07 16:20:00-08', null::uuid),
      ('583a0466-7907-4c26-9575-9b4790d9a60d'::uuid, 'Kevin Brandt',             date '2026-12-16', timestamptz '2026-12-08 13:10:00-08', null::uuid),
      ('126b8dac-b76b-43c6-9464-21f33c98a145'::uuid, 'Samantha Lowery',          date '2026-12-17', timestamptz '2026-12-09 10:00:00-08', '30148508-8582-4a15-bb37-ebe7ebe33eff'::uuid),
      ('30148508-8582-4a15-bb37-ebe7ebe33eff'::uuid, 'Owen Fairbanks',           date '2026-12-18', timestamptz '2026-12-10 15:45:00-08', null::uuid),
      ('583a0466-7907-4c26-9575-9b4790d9a60d'::uuid, 'Mei-Lin Zhao',             date '2026-12-22', timestamptz '2026-12-11 11:30:00-08', null::uuid),
      ('a55707ab-da71-4eb8-a8e6-1baf3d44223d'::uuid, 'Derek Ames',               date '2026-12-23', timestamptz '2026-12-14 09:20:00-08', null::uuid),
      ('a173fbf0-3fc8-4407-9a0a-6688fbc15f5f'::uuid, 'Carla Jimenez',            date '2026-12-29', timestamptz '2026-12-14 14:00:00-08', null::uuid),
      ('126b8dac-b76b-43c6-9464-21f33c98a145'::uuid, 'Brian Kowalski',           date '2027-01-06', timestamptz '2026-12-15 10:50:00-08', null::uuid),
      ('30148508-8582-4a15-bb37-ebe7ebe33eff'::uuid, 'Nadia Petrov',             date '2026-12-30', timestamptz '2026-12-16 12:15:00-08', null::uuid),
      ('583a0466-7907-4c26-9575-9b4790d9a60d'::uuid, 'Luis Ortega',              date '2026-12-03', timestamptz '2026-11-24 10:00:00-08', null::uuid),
      ('a55707ab-da71-4eb8-a8e6-1baf3d44223d'::uuid, 'Grace Holloway',           date '2027-01-08', timestamptz '2026-12-17 09:05:00-08', null::uuid)
    ) as v(producer_id, prospect_name, appointment_date, created_at, created_by)
    join public.profiles p on p.id = v.producer_id and p.agency_id = v_agency;
end $$;
