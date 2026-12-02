-- =============================================================================
-- AEC 2.0 Phase 1: IPS Production module + Life billing frequency.
-- -----------------------------------------------------------------------------
--   profiles.is_registered_rep   Securities-licensed rep flag. Together with role owner/admin it is the ONLY
--                                way into IPS data (RLS below) and the IPS Production tab (utils/roles.ts
--                                canAccessIps). Only an owner/admin of the same agency can change it - see
--                                guard_profiles_registered_rep and set_profile_registered_rep.
--   policies.billing_frequency   How the client pays a (Life) policy: monthly | quarterly | semi_annual | annual.
--                                Drives first-year Life Premium Credits vs. carryover (utils/lifeCreditsMath.ts).
--                                Existing rows become 'annual' ON PURPOSE: legacy Life business must not generate
--                                tracked carryover on top of the manual prior-year carryover adjustment.
--                                Independent of payment_cycle (which is the 6/12-month TERM, not billing).
--   ips_accounts                 One row per IPS account (Roth IRA, 529, VUL, ...), credited to one rep, scoped to
--                                an office like policies. client_reference is a household label / anonymous ref
--                                code - never an SSN or account number.
--   ips_deposits                 Lump-sum funded amounts.
--   ips_contribution_schedules   Effective-dated monthly systematic draft rates. A rate change never edits a
--                                past row: the old row is ended at the prior month and a new row starts
--                                (ips_set_monthly_contribution), so closed months/years never change.
--
-- IPS money is NEW MONEY only: none of these tables feed insurance Bound App counts or commissions. A VUL is
-- logged once as a normal Life policy (the Life app) and optionally linked to one ips_accounts row (the IPS New
-- Money) via linked_policy_id - unique, so the same policy can't be dual-credited twice.
--
-- Fully idempotent: safe to run more than once, including after a partial manual run in the SQL Editor.
-- =============================================================================

create extension if not exists pgcrypto;

-- -----------------------------------------------------------------------------
-- Columns
-- -----------------------------------------------------------------------------
alter table public.profiles
  add column if not exists is_registered_rep boolean not null default false;

alter table public.policies
  add column if not exists billing_frequency text not null default 'annual';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'policies_billing_frequency_check'
                  and conrelid = 'public.policies'::regclass) then
    alter table public.policies
      add constraint policies_billing_frequency_check
      check (billing_frequency in ('monthly', 'quarterly', 'semi_annual', 'annual'));
  end if;
end $$;

comment on column public.profiles.is_registered_rep is
  'Securities-licensed Registered Rep. Grants IPS Production access (with role owner/admin). Changeable only by an owner/admin of the same agency.';
comment on column public.policies.billing_frequency is
  'How the client pays the policy (monthly | quarterly | semi_annual | annual). Life Premium Credits split first-year collected premium vs. next-year carryover by this. Pre-migration rows default to annual on purpose (no tracked carryover; prior-year carryover is a manual adjustment).';

-- -----------------------------------------------------------------------------
-- Access helpers (SECURITY DEFINER with a pinned search_path: they only ever read auth.uid()'s own profile
-- or check that a referenced row belongs to the given agency).
-- -----------------------------------------------------------------------------

-- Owner/admin (or a non-bookkeeper Registered Rep) of p_agency_id, not archived.
create or replace function public.user_has_ips_access(p_agency_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
     where p.id = auth.uid()
       and p.agency_id = p_agency_id
       and coalesce(p.is_archived, false) = false
       and (p.role in ('owner', 'admin') or (p.is_registered_rep and p.role <> 'bookkeeper'))
  );
$$;

create or replace function public.user_is_agency_owner_admin(p_agency_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
     where p.id = auth.uid()
       and p.agency_id = p_agency_id
       and coalesce(p.is_archived, false) = false
       and p.role in ('owner', 'admin')
  );
$$;

-- Every agency-scoped reference on an ips_accounts row must point inside the same agency.
create or replace function public.ips_account_refs_valid(
  p_agency_id uuid, p_office_id uuid, p_producer_id uuid, p_linked_policy_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select (p_office_id is null or exists (select 1 from public.offices o where o.id = p_office_id and o.agency_id = p_agency_id))
     and exists (select 1 from public.profiles p where p.id = p_producer_id and p.agency_id = p_agency_id)
     and (p_linked_policy_id is null or exists (select 1 from public.policies x where x.id = p_linked_policy_id and x.agency_id = p_agency_id));
$$;

revoke all on function public.user_has_ips_access(uuid) from public;
revoke all on function public.user_is_agency_owner_admin(uuid) from public;
revoke all on function public.ips_account_refs_valid(uuid, uuid, uuid, uuid) from public;
grant execute on function public.user_has_ips_access(uuid) to authenticated;
grant execute on function public.user_is_agency_owner_admin(uuid) to authenticated;
grant execute on function public.ips_account_refs_valid(uuid, uuid, uuid, uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- is_registered_rep is privileged: profiles RLS lets a user update (and insert) their OWN row, so without
-- this a producer could grant themselves IPS access. Only an owner/admin of the row's agency may change it;
-- a self-inserted row can't start with it on. auth.uid() is null for the service role / SQL Editor.
-- -----------------------------------------------------------------------------
create or replace function public.guard_profiles_registered_rep()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if coalesce(new.is_registered_rep, false) and not public.user_is_agency_owner_admin(new.agency_id) then
      new.is_registered_rep := false;
    end if;
    return new;
  end if;
  if new.is_registered_rep is distinct from old.is_registered_rep
     and not public.user_is_agency_owner_admin(old.agency_id) then
    raise exception 'Only an agency owner or admin can change Registered Rep status' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_guard_registered_rep on public.profiles;
create trigger profiles_guard_registered_rep
  before insert or update of is_registered_rep on public.profiles
  for each row execute function public.guard_profiles_registered_rep();

-- The Team Management toggle. SECURITY DEFINER because profiles' team-update RLS only covers owner/manager
-- (an admin's direct update would silently match zero rows); authorization is checked explicitly here.
create or replace function public.set_profile_registered_rep(p_profile_id uuid, p_value boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_target public.profiles%rowtype;
begin
  select * into v_target from public.profiles where id = p_profile_id;
  if not found then
    raise exception 'Team member not found' using errcode = 'P0002';
  end if;
  if not public.user_is_agency_owner_admin(v_target.agency_id) then
    raise exception 'Only an agency owner or admin can change Registered Rep status' using errcode = '42501';
  end if;
  if p_value and v_target.role = 'bookkeeper' then
    raise exception 'Bookkeepers cannot be Registered Reps' using errcode = '22023';
  end if;
  update public.profiles set is_registered_rep = coalesce(p_value, false) where id = p_profile_id;
end;
$$;

revoke all on function public.set_profile_registered_rep(uuid, boolean) from public;
grant execute on function public.set_profile_registered_rep(uuid, boolean) to authenticated;

-- -----------------------------------------------------------------------------
-- Tables
-- -----------------------------------------------------------------------------
create table if not exists public.ips_accounts (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null references public.agencies(id) on delete cascade,
  office_id uuid references public.offices(id) on delete set null,
  producer_id uuid not null references public.profiles(id) on delete restrict,
  client_reference text not null,
  account_type text not null default 'other',
  status text not null default 'active',
  opened_date date not null,
  closed_date date,
  linked_policy_id uuid references public.policies(id) on delete set null,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ips_accounts_id_agency_key unique (id, agency_id),
  constraint ips_accounts_client_reference_check check (length(btrim(client_reference)) between 1 and 120),
  constraint ips_accounts_account_type_check check (account_type in
    ('roth_ira', 'traditional_ira', 'rollover_ira', 'sep_simple_ira', 'advisory_brokerage', 'education_529', 'vul', 'other')),
  constraint ips_accounts_status_check check (status in ('active', 'paused', 'closed', 'transferred')),
  constraint ips_accounts_closed_date_check check (
    (status in ('closed', 'transferred')) = (closed_date is not null)
    and (closed_date is null or closed_date >= opened_date)
  )
);

create table if not exists public.ips_deposits (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null references public.agencies(id) on delete cascade,
  account_id uuid not null,
  amount numeric not null,
  funded_date date not null,
  notes text,
  created_at timestamptz not null default now(),
  -- Composite FK: a deposit can only ever belong to an account in its own agency.
  constraint ips_deposits_account_fkey foreign key (account_id, agency_id)
    references public.ips_accounts(id, agency_id) on delete cascade,
  constraint ips_deposits_amount_check check (amount > 0)
);

create table if not exists public.ips_contribution_schedules (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null references public.agencies(id) on delete cascade,
  account_id uuid not null,
  monthly_amount numeric not null,
  effective_start_month date not null,
  effective_end_month date,
  created_at timestamptz not null default now(),
  constraint ips_contribution_schedules_account_fkey foreign key (account_id, agency_id)
    references public.ips_accounts(id, agency_id) on delete cascade,
  constraint ips_contribution_schedules_amount_check check (monthly_amount >= 0),
  constraint ips_contribution_schedules_month_check check (
    effective_start_month = date_trunc('month', effective_start_month)::date
    and (effective_end_month is null
         or (effective_end_month = date_trunc('month', effective_end_month)::date
             and effective_end_month >= effective_start_month))
  )
);

create unique index if not exists ips_accounts_linked_policy_uidx
  on public.ips_accounts(linked_policy_id) where linked_policy_id is not null;
create index if not exists ips_accounts_agency_office_idx on public.ips_accounts(agency_id, office_id);
create index if not exists ips_accounts_agency_producer_idx on public.ips_accounts(agency_id, producer_id);
create index if not exists ips_deposits_account_idx on public.ips_deposits(account_id, funded_date);
create index if not exists ips_deposits_agency_idx on public.ips_deposits(agency_id, funded_date);
create index if not exists ips_contribution_schedules_account_idx on public.ips_contribution_schedules(account_id, effective_start_month);
create index if not exists ips_contribution_schedules_agency_idx on public.ips_contribution_schedules(agency_id);

comment on table public.ips_accounts is
  'IPS (investment) accounts credited to a Registered Rep. New Money only - never counted as insurance apps or commissions. RLS: owner/admin or Registered Rep of the same agency.';
comment on column public.ips_accounts.client_reference is 'Household label or anonymous reference code. Never an SSN or account number.';
comment on column public.ips_accounts.linked_policy_id is 'VUL dual credit: the Life policy (the Life app) this account''s IPS New Money came with. Unique when set.';
comment on table public.ips_deposits is 'Lump-sum IPS funding events.';
comment on table public.ips_contribution_schedules is
  'Effective-dated monthly systematic contribution rates (first-of-month dates). Rate changes end the old row and add a new one so past months never change.';

-- -----------------------------------------------------------------------------
-- Row-level triggers
-- -----------------------------------------------------------------------------
create or replace function public.ips_touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists ips_accounts_touch_updated_at on public.ips_accounts;
create trigger ips_accounts_touch_updated_at
  before update on public.ips_accounts
  for each row execute function public.ips_touch_updated_at();

-- Normalizes schedule months to the 1st and rejects overlapping ranges on the same account (an overlap would
-- double-count a month's draft).
create or replace function public.ips_schedule_normalize_and_check()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.effective_start_month := date_trunc('month', new.effective_start_month)::date;
  if new.effective_end_month is not null then
    new.effective_end_month := date_trunc('month', new.effective_end_month)::date;
  end if;
  if exists (
    select 1 from public.ips_contribution_schedules s
     where s.account_id = new.account_id
       and s.id <> new.id
       and s.effective_start_month <= coalesce(new.effective_end_month, 'infinity'::date)
       and new.effective_start_month <= coalesce(s.effective_end_month, 'infinity'::date)
  ) then
    raise exception 'Monthly contribution schedules for an account cannot overlap' using errcode = '23P01';
  end if;
  return new;
end;
$$;

drop trigger if exists ips_contribution_schedules_normalize on public.ips_contribution_schedules;
create trigger ips_contribution_schedules_normalize
  before insert or update on public.ips_contribution_schedules
  for each row execute function public.ips_schedule_normalize_and_check();

-- -----------------------------------------------------------------------------
-- Row level security: owner/admin or Registered Rep of the same agency, for every operation.
-- -----------------------------------------------------------------------------
alter table public.ips_accounts enable row level security;
alter table public.ips_deposits enable row level security;
alter table public.ips_contribution_schedules enable row level security;

drop policy if exists "ips_accounts_select" on public.ips_accounts;
create policy "ips_accounts_select" on public.ips_accounts
  for select to authenticated using (public.user_has_ips_access(agency_id));
drop policy if exists "ips_accounts_insert" on public.ips_accounts;
create policy "ips_accounts_insert" on public.ips_accounts
  for insert to authenticated with check (
    public.user_has_ips_access(agency_id)
    and public.ips_account_refs_valid(agency_id, office_id, producer_id, linked_policy_id)
  );
drop policy if exists "ips_accounts_update" on public.ips_accounts;
create policy "ips_accounts_update" on public.ips_accounts
  for update to authenticated using (public.user_has_ips_access(agency_id))
  with check (
    public.user_has_ips_access(agency_id)
    and public.ips_account_refs_valid(agency_id, office_id, producer_id, linked_policy_id)
  );
drop policy if exists "ips_accounts_delete" on public.ips_accounts;
create policy "ips_accounts_delete" on public.ips_accounts
  for delete to authenticated using (public.user_has_ips_access(agency_id));

drop policy if exists "ips_deposits_select" on public.ips_deposits;
create policy "ips_deposits_select" on public.ips_deposits
  for select to authenticated using (public.user_has_ips_access(agency_id));
drop policy if exists "ips_deposits_insert" on public.ips_deposits;
create policy "ips_deposits_insert" on public.ips_deposits
  for insert to authenticated with check (public.user_has_ips_access(agency_id));
drop policy if exists "ips_deposits_update" on public.ips_deposits;
create policy "ips_deposits_update" on public.ips_deposits
  for update to authenticated using (public.user_has_ips_access(agency_id))
  with check (public.user_has_ips_access(agency_id));
drop policy if exists "ips_deposits_delete" on public.ips_deposits;
create policy "ips_deposits_delete" on public.ips_deposits
  for delete to authenticated using (public.user_has_ips_access(agency_id));

drop policy if exists "ips_contribution_schedules_select" on public.ips_contribution_schedules;
create policy "ips_contribution_schedules_select" on public.ips_contribution_schedules
  for select to authenticated using (public.user_has_ips_access(agency_id));
drop policy if exists "ips_contribution_schedules_insert" on public.ips_contribution_schedules;
create policy "ips_contribution_schedules_insert" on public.ips_contribution_schedules
  for insert to authenticated with check (public.user_has_ips_access(agency_id));
drop policy if exists "ips_contribution_schedules_update" on public.ips_contribution_schedules;
create policy "ips_contribution_schedules_update" on public.ips_contribution_schedules
  for update to authenticated using (public.user_has_ips_access(agency_id))
  with check (public.user_has_ips_access(agency_id));
drop policy if exists "ips_contribution_schedules_delete" on public.ips_contribution_schedules;
create policy "ips_contribution_schedules_delete" on public.ips_contribution_schedules
  for delete to authenticated using (public.user_has_ips_access(agency_id));

-- -----------------------------------------------------------------------------
-- Write RPCs. SECURITY INVOKER: every statement inside still runs through the RLS above; the explicit access
-- check only turns a silent zero-row result into a clear error. Each is one transaction, so a multi-row
-- change (account + deposit + schedule, or end-old-rate + start-new-rate) can never half-apply.
-- -----------------------------------------------------------------------------

-- "Log New IPS Account / Funding". At least one of p_initial_amount / p_monthly_amount must be > 0.
create or replace function public.ips_create_account(
  p_office_id uuid,
  p_producer_id uuid,
  p_client_reference text,
  p_account_type text,
  p_opened_date date,
  p_initial_amount numeric,
  p_monthly_amount numeric,
  p_first_draft_month date,
  p_linked_policy_id uuid,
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

  insert into public.ips_accounts (agency_id, office_id, producer_id, client_reference, account_type, opened_date, linked_policy_id, notes)
  values (v_agency, p_office_id, p_producer_id, btrim(p_client_reference), coalesce(nullif(p_account_type, ''), 'other'),
          p_opened_date, p_linked_policy_id, nullif(btrim(coalesce(p_notes, '')), ''))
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

-- "Update Monthly Contribution": from p_effective_month onward the rate is p_monthly_amount (0 = stop drafts).
-- Rows starting on/after that month are superseded; the row covering it is ended at the preceding month.
-- Months before p_effective_month are never touched.
create or replace function public.ips_set_monthly_contribution(p_account_id uuid, p_monthly_amount numeric, p_effective_month date)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_acct public.ips_accounts%rowtype;
  v_month date := date_trunc('month', p_effective_month)::date;
begin
  select * into v_acct from public.ips_accounts where id = p_account_id for update;
  if not found or not public.user_has_ips_access(v_acct.agency_id) then
    raise exception 'IPS account not found' using errcode = 'P0002';
  end if;
  if v_acct.status in ('closed', 'transferred') then
    raise exception 'This account is % - its contributions can no longer change', v_acct.status using errcode = '22023';
  end if;
  if coalesce(p_monthly_amount, -1) < 0 then
    raise exception 'Monthly contribution cannot be negative' using errcode = '22023';
  end if;
  if v_month < date_trunc('month', v_acct.opened_date)::date then
    raise exception 'Effective month cannot be before the account was opened' using errcode = '22023';
  end if;

  delete from public.ips_contribution_schedules
   where account_id = p_account_id and effective_start_month >= v_month;
  update public.ips_contribution_schedules
     set effective_end_month = (v_month - interval '1 month')::date
   where account_id = p_account_id
     and effective_start_month < v_month
     and (effective_end_month is null or effective_end_month >= v_month);

  if p_monthly_amount > 0 then
    insert into public.ips_contribution_schedules (agency_id, account_id, monthly_amount, effective_start_month)
    values (v_acct.agency_id, p_account_id, p_monthly_amount, v_month);
    if v_acct.status = 'paused' then
      update public.ips_accounts set status = 'active' where id = p_account_id;
    end if;
  end if;
end;
$$;

-- "Pause / Close / Transfer Account".
--   paused       p_effective_date's month is the first month WITHOUT a draft; schedules end the month before.
--   closed /     closed_date = p_effective_date. The closing month's draft still counts (matches utils/ipsMath.ts:
--   transferred  a month counts unless the account closed BEFORE it), so schedules end at that month.
--   active       resumes a paused account (restart drafts with ips_set_monthly_contribution).
create or replace function public.ips_set_account_status(p_account_id uuid, p_status text, p_effective_date date)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_acct public.ips_accounts%rowtype;
  v_month date := date_trunc('month', p_effective_date)::date;
begin
  select * into v_acct from public.ips_accounts where id = p_account_id for update;
  if not found or not public.user_has_ips_access(v_acct.agency_id) then
    raise exception 'IPS account not found' using errcode = 'P0002';
  end if;
  if v_acct.status in ('closed', 'transferred') then
    raise exception 'This account is already %', v_acct.status using errcode = '22023';
  end if;
  if coalesce(p_status, '') not in ('active', 'paused', 'closed', 'transferred') then
    raise exception 'Unknown status %', p_status using errcode = '22023';
  end if;
  if p_effective_date is null or p_effective_date < v_acct.opened_date then
    raise exception 'Effective date cannot be before the account was opened' using errcode = '22023';
  end if;

  if p_status = 'active' then
    if v_acct.status <> 'paused' then
      raise exception 'Only a paused account can be resumed' using errcode = '22023';
    end if;
    update public.ips_accounts set status = 'active' where id = p_account_id;
    return;
  end if;

  if p_status = 'paused' then
    delete from public.ips_contribution_schedules
     where account_id = p_account_id and effective_start_month >= v_month;
    update public.ips_contribution_schedules
       set effective_end_month = (v_month - interval '1 month')::date
     where account_id = p_account_id
       and effective_start_month < v_month
       and (effective_end_month is null or effective_end_month >= v_month);
    update public.ips_accounts set status = 'paused' where id = p_account_id;
    return;
  end if;

  delete from public.ips_contribution_schedules
   where account_id = p_account_id and effective_start_month > v_month;
  update public.ips_contribution_schedules
     set effective_end_month = v_month
   where account_id = p_account_id
     and (effective_end_month is null or effective_end_month > v_month);
  update public.ips_accounts set status = p_status, closed_date = p_effective_date where id = p_account_id;
end;
$$;

revoke all on function public.ips_create_account(uuid, uuid, text, text, date, numeric, numeric, date, uuid, text) from public;
revoke all on function public.ips_set_monthly_contribution(uuid, numeric, date) from public;
revoke all on function public.ips_set_account_status(uuid, text, date) from public;
grant execute on function public.ips_create_account(uuid, uuid, text, text, date, numeric, numeric, date, uuid, text) to authenticated;
grant execute on function public.ips_set_monthly_contribution(uuid, numeric, date) to authenticated;
grant execute on function public.ips_set_account_status(uuid, text, date) to authenticated;
