-- =============================================================================
-- VUL is a Life policy only - remove the VUL / IPS dual credit.
-- -----------------------------------------------------------------------------
-- A Variable Universal Life sale is logged once as a Life policy (policies row): it feeds Bound Life Apps,
-- Life PIF Gain, Net Paid for Life Policies and the rolling Life Premium Credits by billing frequency. It
-- never creates an ips_accounts row and never counts toward IPS New Money or IPS Accounts.
--
-- 20261201000000_add_ips_and_life_billing.sql allowed account_type 'vul' and linked an IPS account to its Life
-- policy through ips_accounts.linked_policy_id. This migration:
--   1. deletes every 'vul' IPS account (deposits and contribution schedules cascade). Pre-check on TallyBound
--      (2026-12-03): one row (Stoops agency, client "Jenae", $500 lump + $500/mo) - confirmed test entry by
--      the operator; deleted here. The linked Life policy row is NOT touched.
--   2. rebuilds the ips_accounts insert/update RLS policies and ips_account_refs_valid without linked_policy_id;
--   3. replaces ips_create_account with a signature that has no p_linked_policy_id;
--   4. drops ips_accounts.linked_policy_id with its unique index and foreign key;
--   5. narrows ips_accounts_account_type_check to the investment account types.
--
-- The app must ship together with this migration: ips_create_account's old 10-argument signature is dropped.
-- Fully idempotent: safe to run more than once, including after a partial manual run in the SQL Editor.
-- =============================================================================

-- 1. VUL IPS accounts (children go with them via the (account_id, agency_id) ON DELETE CASCADE foreign keys).
delete from public.ips_accounts where account_type = 'vul';

-- 2. Same-agency reference check without the linked policy.
create or replace function public.ips_account_refs_valid(p_agency_id uuid, p_office_id uuid, p_producer_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select (p_office_id is null or exists (select 1 from public.offices o where o.id = p_office_id and o.agency_id = p_agency_id))
     and exists (select 1 from public.profiles p where p.id = p_producer_id and p.agency_id = p_agency_id);
$$;

revoke all on function public.ips_account_refs_valid(uuid, uuid, uuid) from public;
grant execute on function public.ips_account_refs_valid(uuid, uuid, uuid) to authenticated;

drop policy if exists "ips_accounts_insert" on public.ips_accounts;
create policy "ips_accounts_insert" on public.ips_accounts
  for insert to authenticated with check (
    public.user_has_ips_access(agency_id)
    and public.ips_account_refs_valid(agency_id, office_id, producer_id)
  );
drop policy if exists "ips_accounts_update" on public.ips_accounts;
create policy "ips_accounts_update" on public.ips_accounts
  for update to authenticated using (public.user_has_ips_access(agency_id))
  with check (
    public.user_has_ips_access(agency_id)
    and public.ips_account_refs_valid(agency_id, office_id, producer_id)
  );

-- Only referenced by the two policies just replaced.
drop function if exists public.ips_account_refs_valid(uuid, uuid, uuid, uuid);

-- 3. "Log New IPS Account / Funding" without a linked policy. At least one of p_initial_amount / p_monthly_amount
-- must be > 0. SECURITY INVOKER: every statement still runs through RLS; one transaction, so the account, its
-- deposit and its schedule can never half-apply.
drop function if exists public.ips_create_account(uuid, uuid, text, text, date, numeric, numeric, date, uuid, text);

create or replace function public.ips_create_account(
  p_office_id uuid,
  p_producer_id uuid,
  p_client_reference text,
  p_account_type text,
  p_opened_date date,
  p_initial_amount numeric,
  p_monthly_amount numeric,
  p_first_draft_month date,
  p_notes text
)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_agency uuid;
  v_id uuid;
  v_first_month date;
begin
  select agency_id into v_agency from public.profiles where id = auth.uid();
  if v_agency is null or not public.user_has_ips_access(v_agency) then
    raise exception 'Not authorized for IPS Production' using errcode = '42501';
  end if;
  if coalesce(p_initial_amount, 0) <= 0 and coalesce(p_monthly_amount, 0) <= 0 then
    raise exception 'Enter an initial lump sum, a monthly contribution, or both' using errcode = '22023';
  end if;
  if coalesce(p_initial_amount, 0) < 0 or coalesce(p_monthly_amount, 0) < 0 then
    raise exception 'Amounts cannot be negative' using errcode = '22023';
  end if;

  v_first_month := date_trunc('month', coalesce(p_first_draft_month, p_opened_date))::date;
  if v_first_month < date_trunc('month', p_opened_date)::date then
    raise exception 'First draft month cannot be before the opened month' using errcode = '22023';
  end if;

  insert into public.ips_accounts (agency_id, office_id, producer_id, client_reference, account_type, opened_date, notes)
  values (v_agency, p_office_id, p_producer_id, btrim(p_client_reference), coalesce(nullif(p_account_type, ''), 'other'),
          p_opened_date, nullif(btrim(coalesce(p_notes, '')), ''))
  returning id into v_id;

  if coalesce(p_initial_amount, 0) > 0 then
    insert into public.ips_deposits (agency_id, account_id, amount, funded_date)
    values (v_agency, v_id, p_initial_amount, p_opened_date);
  end if;
  if coalesce(p_monthly_amount, 0) > 0 then
    insert into public.ips_contribution_schedules (agency_id, account_id, monthly_amount, effective_start_month)
    values (v_agency, v_id, p_monthly_amount, v_first_month);
  end if;
  return v_id;
end;
$$;

revoke all on function public.ips_create_account(uuid, uuid, text, text, date, numeric, numeric, date, text) from public;
grant execute on function public.ips_create_account(uuid, uuid, text, text, date, numeric, numeric, date, text) to authenticated;

-- 4. The VUL link column, its unique index and its foreign key to policies.
drop index if exists public.ips_accounts_linked_policy_uidx;
alter table public.ips_accounts drop constraint if exists ips_accounts_linked_policy_id_fkey;
alter table public.ips_accounts drop column if exists linked_policy_id;

-- 5. Investment account types only.
alter table public.ips_accounts drop constraint if exists ips_accounts_account_type_check;
alter table public.ips_accounts add constraint ips_accounts_account_type_check check (account_type in
  ('roth_ira', 'traditional_ira', 'rollover_ira', 'sep_simple_ira', 'advisory_brokerage', 'education_529', 'other'));

comment on table public.ips_accounts is
  'IPS (investment) accounts credited to a Registered Rep. New Money only - never counted as insurance apps or commissions, and never a VUL (a Variable Universal Life sale is a Life policy only). RLS: owner/admin or Registered Rep of the same agency.';
