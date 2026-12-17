-- Scope comp_plans reads by team-commission access.
--
-- "Agency can view comp plans" let every member of an agency read every plan, so a producer could pull
-- teammates' tiers and rates straight from the REST API. Readers of Team Commissions
-- (public.user_can_view_team_commissions: owner always; custom_roles view_team_comm; else
-- admin/manager/bookkeeper) still see the whole agency. Everyone else sees only the plan assigned to
-- their own active profile. "Owners can manage comp plans" (FOR ALL) is unchanged. Idempotent.

drop policy if exists "Agency can view comp plans" on public.comp_plans;
drop policy if exists comp_plans_select_scoped on public.comp_plans;
create policy comp_plans_select_scoped
  on public.comp_plans for select to authenticated
  using (
    public.user_can_view_team_commissions(agency_id)
    or id = (
      select p.comp_plan_id
        from public.profiles p
       where p.id = auth.uid()
         and p.agency_id = comp_plans.agency_id
         and coalesce(p.is_archived, false) = false
    )
  );
