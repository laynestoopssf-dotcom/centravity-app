-- =============================================================================
-- Dashboard load performance: indexes for the dashboard's agency/date windows and one-time RLS checks.
-- -----------------------------------------------------------------------------
--   1. Indexes on the date columns the dashboard actually filters on (logged_at / issued_at; nothing
--      reads activities or policies by created_at):
--        - activities (agency_id, logged_at) INCLUDE the Scoreboard / Custom Target columns, so the
--          year-to-date boot feed is an index-only range scan instead of a scan of every agency's rows.
--        - activities (agency_id, user_id, activity_type, logged_at) for the per-producer YTD counts.
--        - policies (agency_id, logged_at): policies only had (agency_id, status), so every date
--          window filtered the whole agency's book row by row.
--        - policies (agency_id, issued_at) WHERE status = 'issued' for the commission feed.
--   2. SELECT RLS on activities / policies: one policy each, agency_id = (select
--      current_profile_agency_id()), which Postgres evaluates once per statement (InitPlan). This
--      replaces the legacy dashboard-created policies, including the duplicate
--      "Users can view agency policies", whose VOLATILE get_my_agency_id() ran per row whenever the
--      other permissive branch didn't match (e.g. Realtime's per-change RLS checks). Same visibility:
--      a member reads exactly their own agency's rows; no profile / anon reads nothing.
--   3. get_my_agency_id() only reads, so it is marked STABLE for the policies that still use it.
--
-- Idempotent: indexes use IF NOT EXISTS, policies are dropped by name before being created, the
-- volatility change is a no-op on re-run.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Indexes.
-- -----------------------------------------------------------------------------
create index if not exists idx_activities_agency_logged_cover
  on public.activities (agency_id, logged_at)
  include (user_id, activity_type, communication_method, office_id);

create index if not exists idx_activities_agency_user_type_logged
  on public.activities (agency_id, user_id, activity_type, logged_at);

create index if not exists idx_policies_agency_logged
  on public.policies (agency_id, logged_at);

create index if not exists idx_policies_agency_issued
  on public.policies (agency_id, issued_at)
  where status = 'issued';

-- -----------------------------------------------------------------------------
-- 2. SELECT policies.
-- -----------------------------------------------------------------------------
drop policy if exists "Agency Isolation - Select Activities" on public.activities;
drop policy if exists activities_select_agency_member on public.activities;
create policy activities_select_agency_member
  on public.activities for select to authenticated
  using (agency_id = (select public.current_profile_agency_id()));

drop policy if exists "Agency Isolation - Select Policies" on public.policies;
drop policy if exists "Users can view agency policies" on public.policies;
drop policy if exists policies_select_agency_member on public.policies;
create policy policies_select_agency_member
  on public.policies for select to authenticated
  using (agency_id = (select public.current_profile_agency_id()));

-- -----------------------------------------------------------------------------
-- 3. get_my_agency_id() volatility.
-- -----------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.get_my_agency_id()') is not null then
    alter function public.get_my_agency_id() stable;
  end if;
end $$;

analyze public.activities;
analyze public.policies;
