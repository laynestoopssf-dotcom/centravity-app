-- =============================================================================
-- IPS Production "Delete Account": scope ips_accounts DELETE like the Data Ledger.
-- -----------------------------------------------------------------------------
-- 20261201000000's ips_accounts_delete was USING (user_has_ips_access(agency_id)), so any Registered Rep could
-- delete a teammate's account - and, through ON DELETE CASCADE, every deposit and contribution schedule that
-- makes up that teammate's IPS New Money. Now: an active owner/admin of the agency deletes any account; a
-- Registered Rep only accounts credited to them (producer_id).
--
-- Children go with the account via the (account_id, agency_id) ON DELETE CASCADE foreign keys. A linked VUL
-- Life policy is untouched (ips_accounts.linked_policy_id -> policies, not the other way round).
-- Idempotent.
-- =============================================================================

drop policy if exists "ips_accounts_delete" on public.ips_accounts;
create policy "ips_accounts_delete" on public.ips_accounts
  for delete to authenticated
  using (
    public.user_has_ips_access(agency_id)
    and (public.user_is_agency_owner_admin(agency_id) or producer_id = auth.uid())
  );
