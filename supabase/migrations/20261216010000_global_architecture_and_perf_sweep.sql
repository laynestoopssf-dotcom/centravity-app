-- =============================================================================
-- Beta 2.0 hardening: RLS evaluated once per statement, one UPDATE policy per table, missing indexes.
-- -----------------------------------------------------------------------------
--   1. policies / activities UPDATE. Production had two dashboard-created UPDATE policies on policies
--      ("Agency Isolation - Update Policies" and "Users can update agency policies", the latter calling
--      get_my_agency_id() per row) and one on activities, all USING-only and open to archived members.
--      Replaced by one policy per table: the row is in the caller's agency and the caller is an active
--      (non-archived) member, for both USING and WITH CHECK, evaluated once per statement.
--      Deliberately NOT narrowed to "own rows": producers convert teammates' open quotes from the shared
--      pipeline (custom roles load it agency-wide), and guard_activity_attribution (20261204000000) still
--      owns the credit / logged_by rules. Same rule INSERT and DELETE already applied to archived members.
--   2. policies / activities INSERT. The dashboard-created "Agency Isolation - Insert *" and
--      "Users can insert agency policies" duplicate policies_/activities_insert_agency_member, and the
--      RESTRICTIVE *_insert_agency_isolation (20261204000000) already bounds every insert to an active
--      member, so they grant nothing. Dropped only where 20261204000000's policies exist.
--   3. owner_manager_view_team_policies / _activities (20260827000000): a per-row correlated EXISTS
--      over profiles whose rows are all already visible through *_select_agency_member (20261208000000).
--   4. Helpers wrapped in (select ...) so Postgres runs them once (InitPlan) instead of per row; every
--      rewrite admits exactly the rows it did before:
--        - profiles_select_own_or_agency, agencies_select_own;
--        - ips_accounts / ips_deposits / ips_contribution_schedules: user_has_ips_access(agency_id) is
--          only ever true for the caller's own agency, so it becomes agency_id = (select
--          current_profile_agency_id()) and (select user_has_ips_access(<that agency>));
--        - coaching_sessions, deal_autopsies, sparring_sessions, coaching_insights_history: auth.uid();
--        - feedback / waitlist / platform_settings godmode policies: is_godmode_admin() is VOLATILE.
--   5. Indexes: the open pipeline's (agency_id, status, logged_at) sort (supersedes the dashboard-created
--      idx_policies_agency_status), per-producer and per-office reads, and the foreign keys a profile /
--      policy delete has to scan (logged_by, ips producer/office, coaching manager, autopsy policy).
--      idx_activities_agency_date duplicates idx_activities_agency_logged_cover's keys and is dropped.
--
-- Idempotent and forward-only: indexes use IF NOT EXISTS, policies are dropped by name before being
-- created, and anything on a table or policy that may not exist is guarded.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. policies / activities UPDATE.
-- -----------------------------------------------------------------------------
drop policy if exists "Agency Isolation - Update Policies" on public.policies;
drop policy if exists "Users can update agency policies" on public.policies;
drop policy if exists policies_update_agency_member on public.policies;
create policy policies_update_agency_member
  on public.policies for update to authenticated
  using (
    agency_id = (select public.current_profile_agency_id())
    and (select public.user_is_active_member((select public.current_profile_agency_id())))
  )
  with check (
    agency_id = (select public.current_profile_agency_id())
    and (select public.user_is_active_member((select public.current_profile_agency_id())))
  );

drop policy if exists "Agency Isolation - Update Activities" on public.activities;
drop policy if exists activities_update_agency_member on public.activities;
create policy activities_update_agency_member
  on public.activities for update to authenticated
  using (
    agency_id = (select public.current_profile_agency_id())
    and (select public.user_is_active_member((select public.current_profile_agency_id())))
  )
  with check (
    agency_id = (select public.current_profile_agency_id())
    and (select public.user_is_active_member((select public.current_profile_agency_id())))
  );

-- -----------------------------------------------------------------------------
-- 2. Redundant INSERT policies (only once the member + RESTRICTIVE policies are in place).
-- -----------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'policies' and policyname = 'policies_insert_agency_member')
     and exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'policies' and policyname = 'policies_insert_agency_isolation' and permissive = 'RESTRICTIVE') then
    drop policy if exists "Agency Isolation - Insert Policies" on public.policies;
    drop policy if exists "Users can insert agency policies" on public.policies;
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'activities' and policyname = 'activities_insert_agency_member')
     and exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'activities' and policyname = 'activities_insert_agency_isolation' and permissive = 'RESTRICTIVE') then
    drop policy if exists "Agency Isolation - Insert Activities" on public.activities;
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 3. Redundant per-row SELECT policies.
-- -----------------------------------------------------------------------------
drop policy if exists owner_manager_view_team_policies on public.policies;
drop policy if exists owner_manager_view_team_activities on public.activities;

-- -----------------------------------------------------------------------------
-- 4. Wrapped helpers.
-- -----------------------------------------------------------------------------
drop policy if exists profiles_select_own_or_agency on public.profiles;
create policy profiles_select_own_or_agency
  on public.profiles for select to authenticated
  using (id = (select auth.uid()) or agency_id = (select public.current_profile_agency_id()));

drop policy if exists agencies_select_own on public.agencies;
create policy agencies_select_own
  on public.agencies for select to authenticated
  using (id = (select public.current_profile_agency_id()));

-- IPS: same access, decided once per statement.
drop policy if exists "ips_accounts_select" on public.ips_accounts;
create policy "ips_accounts_select" on public.ips_accounts
  for select to authenticated
  using (agency_id = (select public.current_profile_agency_id()) and (select public.user_has_ips_access((select public.current_profile_agency_id()))));
drop policy if exists "ips_accounts_insert" on public.ips_accounts;
create policy "ips_accounts_insert" on public.ips_accounts
  for insert to authenticated with check (
    agency_id = (select public.current_profile_agency_id())
    and (select public.user_has_ips_access((select public.current_profile_agency_id())))
    and public.ips_account_refs_valid(agency_id, office_id, producer_id)
  );
drop policy if exists "ips_accounts_update" on public.ips_accounts;
create policy "ips_accounts_update" on public.ips_accounts
  for update to authenticated
  using (agency_id = (select public.current_profile_agency_id()) and (select public.user_has_ips_access((select public.current_profile_agency_id()))))
  with check (
    agency_id = (select public.current_profile_agency_id())
    and (select public.user_has_ips_access((select public.current_profile_agency_id())))
    and public.ips_account_refs_valid(agency_id, office_id, producer_id)
  );
drop policy if exists "ips_accounts_delete" on public.ips_accounts;
create policy "ips_accounts_delete" on public.ips_accounts
  for delete to authenticated
  using (
    agency_id = (select public.current_profile_agency_id())
    and (select public.user_has_ips_access((select public.current_profile_agency_id())))
    and ((select public.user_is_agency_owner_admin((select public.current_profile_agency_id()))) or producer_id = (select auth.uid()))
  );

drop policy if exists "ips_deposits_select" on public.ips_deposits;
create policy "ips_deposits_select" on public.ips_deposits
  for select to authenticated
  using (agency_id = (select public.current_profile_agency_id()) and (select public.user_has_ips_access((select public.current_profile_agency_id()))));
drop policy if exists "ips_deposits_insert" on public.ips_deposits;
create policy "ips_deposits_insert" on public.ips_deposits
  for insert to authenticated
  with check (agency_id = (select public.current_profile_agency_id()) and (select public.user_has_ips_access((select public.current_profile_agency_id()))));
drop policy if exists "ips_deposits_update" on public.ips_deposits;
create policy "ips_deposits_update" on public.ips_deposits
  for update to authenticated
  using (agency_id = (select public.current_profile_agency_id()) and (select public.user_has_ips_access((select public.current_profile_agency_id()))))
  with check (agency_id = (select public.current_profile_agency_id()) and (select public.user_has_ips_access((select public.current_profile_agency_id()))));
drop policy if exists "ips_deposits_delete" on public.ips_deposits;
create policy "ips_deposits_delete" on public.ips_deposits
  for delete to authenticated
  using (agency_id = (select public.current_profile_agency_id()) and (select public.user_has_ips_access((select public.current_profile_agency_id()))));

drop policy if exists "ips_contribution_schedules_select" on public.ips_contribution_schedules;
create policy "ips_contribution_schedules_select" on public.ips_contribution_schedules
  for select to authenticated
  using (agency_id = (select public.current_profile_agency_id()) and (select public.user_has_ips_access((select public.current_profile_agency_id()))));
drop policy if exists "ips_contribution_schedules_insert" on public.ips_contribution_schedules;
create policy "ips_contribution_schedules_insert" on public.ips_contribution_schedules
  for insert to authenticated
  with check (agency_id = (select public.current_profile_agency_id()) and (select public.user_has_ips_access((select public.current_profile_agency_id()))));
drop policy if exists "ips_contribution_schedules_update" on public.ips_contribution_schedules;
create policy "ips_contribution_schedules_update" on public.ips_contribution_schedules
  for update to authenticated
  using (agency_id = (select public.current_profile_agency_id()) and (select public.user_has_ips_access((select public.current_profile_agency_id()))))
  with check (agency_id = (select public.current_profile_agency_id()) and (select public.user_has_ips_access((select public.current_profile_agency_id()))));
drop policy if exists "ips_contribution_schedules_delete" on public.ips_contribution_schedules;
create policy "ips_contribution_schedules_delete" on public.ips_contribution_schedules
  for delete to authenticated
  using (agency_id = (select public.current_profile_agency_id()) and (select public.user_has_ips_access((select public.current_profile_agency_id()))));

-- Coaching module: identical rules, auth.uid() evaluated once.
do $$
begin
  if to_regclass('public.coaching_sessions') is not null then
    drop policy if exists "coaching_sessions_select" on public.coaching_sessions;
    create policy "coaching_sessions_select" on public.coaching_sessions
      for select using (
        producer_id = (select auth.uid())
        or agency_id in (select agency_id from public.profiles where id = (select auth.uid()) and role in ('owner', 'admin', 'manager'))
      );
    drop policy if exists "coaching_sessions_insert" on public.coaching_sessions;
    create policy "coaching_sessions_insert" on public.coaching_sessions
      for insert with check (
        manager_id = (select auth.uid())
        and agency_id in (select agency_id from public.profiles where id = (select auth.uid()) and role in ('owner', 'admin', 'manager'))
      );
    drop policy if exists "coaching_sessions_update" on public.coaching_sessions;
    create policy "coaching_sessions_update" on public.coaching_sessions
      for update using (
        manager_id = (select auth.uid())
        and agency_id in (select agency_id from public.profiles where id = (select auth.uid()) and role in ('owner', 'admin', 'manager'))
      );
    drop policy if exists "coaching_sessions_delete" on public.coaching_sessions;
    create policy "coaching_sessions_delete" on public.coaching_sessions
      for delete using (
        manager_id = (select auth.uid())
        and agency_id in (select agency_id from public.profiles where id = (select auth.uid()) and role in ('owner', 'admin', 'manager'))
      );
    create index if not exists idx_coaching_sessions_manager on public.coaching_sessions (manager_id);
  end if;

  if to_regclass('public.deal_autopsies') is not null then
    drop policy if exists "deal_autopsies_select" on public.deal_autopsies;
    create policy "deal_autopsies_select" on public.deal_autopsies
      for select using (
        producer_id = (select auth.uid())
        or agency_id in (select agency_id from public.profiles where id = (select auth.uid()) and role in ('owner', 'admin', 'manager'))
      );
    drop policy if exists "deal_autopsies_insert" on public.deal_autopsies;
    create policy "deal_autopsies_insert" on public.deal_autopsies
      for insert with check (
        agency_id in (
          select agency_id from public.profiles
           where id = (select auth.uid()) and (id = producer_id or role in ('owner', 'admin', 'manager'))
        )
      );
    drop policy if exists "deal_autopsies_update" on public.deal_autopsies;
    create policy "deal_autopsies_update" on public.deal_autopsies
      for update using (
        producer_id = (select auth.uid())
        or agency_id in (select agency_id from public.profiles where id = (select auth.uid()) and role in ('owner', 'admin', 'manager'))
      );
    drop policy if exists "deal_autopsies_delete" on public.deal_autopsies;
    create policy "deal_autopsies_delete" on public.deal_autopsies
      for delete using (
        producer_id = (select auth.uid())
        or agency_id in (select agency_id from public.profiles where id = (select auth.uid()) and role in ('owner', 'admin', 'manager'))
      );
    create index if not exists idx_deal_autopsies_policy on public.deal_autopsies (policy_id);
  end if;

  if to_regclass('public.sparring_sessions') is not null then
    drop policy if exists "sparring_sessions_select" on public.sparring_sessions;
    create policy "sparring_sessions_select" on public.sparring_sessions
      for select using (
        user_id = (select auth.uid())
        or agency_id in (select agency_id from public.profiles where id = (select auth.uid()) and role in ('owner', 'admin', 'manager'))
      );
    drop policy if exists "sparring_sessions_insert" on public.sparring_sessions;
    create policy "sparring_sessions_insert" on public.sparring_sessions
      for insert with check (
        user_id = (select auth.uid())
        and agency_id in (select agency_id from public.profiles where id = (select auth.uid()))
      );
  end if;

  if to_regclass('public.coaching_insights_history') is not null then
    drop policy if exists "coaching_insights_history_insert" on public.coaching_insights_history;
    create policy "coaching_insights_history_insert" on public.coaching_insights_history
      for insert with check (
        resolved_by = (select auth.uid())
        and public.user_has_manage_coaching(agency_id)
        and exists (select 1 from public.profiles p where p.id = producer_id and p.agency_id = coaching_insights_history.agency_id)
      );
    create index if not exists idx_coaching_insights_history_resolved_by on public.coaching_insights_history (resolved_by);
  end if;
end $$;

-- Godmode (platform-admin) policies: is_godmode_admin() is VOLATILE, so unwrapped it ran per row.
drop policy if exists feedback_godmode_update on public.feedback;
create policy feedback_godmode_update
  on public.feedback for update to authenticated
  using ((select public.is_godmode_admin()))
  with check ((select public.is_godmode_admin()));

drop policy if exists platform_settings_godmode_update on public.platform_settings;
create policy platform_settings_godmode_update
  on public.platform_settings for update to authenticated
  using ((select public.is_godmode_admin()))
  with check ((select public.is_godmode_admin()));

drop policy if exists waitlist_godmode_select on public.waitlist;
create policy waitlist_godmode_select
  on public.waitlist for select to authenticated
  using ((select public.is_godmode_admin()));
drop policy if exists waitlist_godmode_update on public.waitlist;
create policy waitlist_godmode_update
  on public.waitlist for update to authenticated
  using ((select public.is_godmode_admin()))
  with check ((select public.is_godmode_admin()));

-- -----------------------------------------------------------------------------
-- 5. Indexes.
-- -----------------------------------------------------------------------------
-- Open pipeline: agency + status in (quoted, bound) ordered by logged_at desc, no sort step.
create index if not exists idx_policies_agency_status_logged
  on public.policies (agency_id, status, logged_at desc);
drop index if exists public.idx_policies_agency_status;

-- One producer's pipeline / ledger / reports, and the Location filter.
create index if not exists idx_policies_agency_user_logged
  on public.policies (agency_id, user_id, logged_at desc);
create index if not exists idx_policies_agency_office_logged
  on public.policies (agency_id, office_id, logged_at);

-- Foreign keys a profile delete (ON DELETE SET NULL / RESTRICT) would otherwise scan.
create index if not exists idx_policies_logged_by on public.policies (logged_by) where logged_by is not null;
create index if not exists idx_activities_logged_by on public.activities (logged_by) where logged_by is not null;
create index if not exists idx_ips_accounts_producer on public.ips_accounts (producer_id);
create index if not exists idx_ips_accounts_office on public.ips_accounts (office_id);
create index if not exists idx_offices_agency on public.offices (agency_id);

do $$
begin
  if to_regclass('public.idx_activities_agency_logged_cover') is not null then
    drop index if exists public.idx_activities_agency_date;
  end if;
end $$;

analyze public.policies;
analyze public.activities;
