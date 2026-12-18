-- What's New bulletin board + Spotlight login ping (leadership only).
--   platform_updates       Centravity-authored posts. Owners, admins and managers read published posts;
--                          Centravity staff (is_godmode_admin) read drafts too and are the only writers.
--   platform_update_reads  One row per (post, reader): read / spotlight-dismissed / helpful. Each eligible
--                          reader sees and writes only their own rows; producers, service and bookkeepers get
--                          nothing. helpful_count is kept in sync by a security-definer trigger, so no reader
--                          ever needs another agency's read rows.
-- The public demo viewer may read posts but never writes (restrictive policies + DEMO_READ_ONLY trigger).
-- Seeds 4 published quiet-badge launch posts (fixed ids, idempotent). Re-runnable.

create table if not exists public.platform_updates (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  summary_bullets jsonb not null,
  category text not null,
  delivery_mode text not null default 'quiet_badge',
  status text not null default 'draft',
  is_pinned boolean not null default false,
  cta_label text,
  cta_target text,
  helpful_count integer not null default 0,
  published_at timestamptz,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.platform_update_reads (
  update_id uuid not null references public.platform_updates(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  read_at timestamptz not null default now(),
  dismissed_spotlight_at timestamptz,
  is_helpful boolean not null default false,
  primary key (update_id, user_id)
);

create index if not exists platform_update_reads_user_idx on public.platform_update_reads (user_id);
create index if not exists platform_updates_feed_idx on public.platform_updates (status, published_at desc);

-- 2-4 non-blank strings, each at most 200 characters.
create or replace function public.platform_update_bullets_valid(p_bullets jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select jsonb_typeof(p_bullets) = 'array'
     and jsonb_array_length(p_bullets) between 2 and 4
     and not exists (
       select 1 from jsonb_array_elements(p_bullets) b
        where jsonb_typeof(b) <> 'string' or length(btrim(b #>> '{}')) = 0 or length(b #>> '{}') > 200
     );
$$;

alter table public.platform_updates drop constraint if exists platform_updates_title_check;
alter table public.platform_updates add constraint platform_updates_title_check
  check (length(btrim(title)) between 1 and 120);
alter table public.platform_updates drop constraint if exists platform_updates_bullets_check;
alter table public.platform_updates add constraint platform_updates_bullets_check
  check (public.platform_update_bullets_valid(summary_bullets));
alter table public.platform_updates drop constraint if exists platform_updates_category_check;
alter table public.platform_updates add constraint platform_updates_category_check
  check (category in ('new_feature', 'workflow_upgrade', 'reporting_email', 'announcement'));
alter table public.platform_updates drop constraint if exists platform_updates_delivery_mode_check;
alter table public.platform_updates add constraint platform_updates_delivery_mode_check
  check (delivery_mode in ('quiet_badge', 'spotlight_ping'));
alter table public.platform_updates drop constraint if exists platform_updates_status_check;
alter table public.platform_updates add constraint platform_updates_status_check
  check (status in ('draft', 'published'));
alter table public.platform_updates drop constraint if exists platform_updates_cta_check;
alter table public.platform_updates add constraint platform_updates_cta_check
  check (
    (cta_label is null and cta_target is null)
    or (cta_label is not null and cta_target is not null
        and length(btrim(cta_label)) between 1 and 40 and cta_target ~ '^(tab|settings):[a-z_]+$')
  );
alter table public.platform_updates drop constraint if exists platform_updates_helpful_count_check;
alter table public.platform_updates add constraint platform_updates_helpful_count_check check (helpful_count >= 0);

-- Owner / admin / manager of an agency (active seat). Custom roles don't qualify: this is a product channel
-- for agency leadership, not a Roles & Permissions switch.
create or replace function public.user_is_platform_leader()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
     where p.id = auth.uid()
       and coalesce(p.is_archived, false) = false
       and p.role in ('owner', 'admin', 'manager')
  );
$$;

create or replace function public.user_can_read_platform_updates()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.user_is_platform_leader() or coalesce(public.is_godmode_admin(), false);
$$;

-- updated_at tracks content edits; published_at stamps the first publish; helpful_count is trigger-owned.
create or replace function public.platform_updates_before_write()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    new.helpful_count := 0;
    new.created_by := coalesce(new.created_by, auth.uid());
  elsif current_setting('centravity.platform_helpful_sync', true) is distinct from 'on' then
    new.helpful_count := old.helpful_count;
  end if;
  if new.status = 'published' then
    new.published_at := coalesce(new.published_at, now());
  end if;
  if tg_op = 'UPDATE' and (to_jsonb(new) - 'helpful_count' - 'updated_at') is distinct from (to_jsonb(old) - 'helpful_count' - 'updated_at') then
    new.updated_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists platform_updates_before_write on public.platform_updates;
create trigger platform_updates_before_write
  before insert or update on public.platform_updates
  for each row execute function public.platform_updates_before_write();

create or replace function public.platform_update_reads_sync_helpful()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := coalesce(new.update_id, old.update_id);
begin
  if tg_op = 'UPDATE' and new.is_helpful is not distinct from old.is_helpful then
    return null;
  end if;
  perform set_config('centravity.platform_helpful_sync', 'on', true);
  update public.platform_updates u
     set helpful_count = (select count(*) from public.platform_update_reads r where r.update_id = v_id and r.is_helpful)
   where u.id = v_id;
  perform set_config('centravity.platform_helpful_sync', 'off', true);
  return null;
end;
$$;

drop trigger if exists platform_update_reads_sync_helpful on public.platform_update_reads;
create trigger platform_update_reads_sync_helpful
  after insert or update or delete on public.platform_update_reads
  for each row execute function public.platform_update_reads_sync_helpful();

-- Readers may only ever move their own state forward on these three columns.
revoke all on public.platform_updates, public.platform_update_reads from anon;
revoke insert, update, delete on public.platform_update_reads from authenticated;
grant select on public.platform_updates to authenticated;
grant insert, update, delete on public.platform_updates to authenticated;
grant select on public.platform_update_reads to authenticated;
grant insert (update_id, user_id, read_at, dismissed_spotlight_at, is_helpful) on public.platform_update_reads to authenticated;
grant update (read_at, dismissed_spotlight_at, is_helpful) on public.platform_update_reads to authenticated;
grant all on public.platform_updates, public.platform_update_reads to service_role;

alter table public.platform_updates enable row level security;
alter table public.platform_update_reads enable row level security;

drop policy if exists platform_updates_select on public.platform_updates;
drop policy if exists platform_updates_staff_insert on public.platform_updates;
drop policy if exists platform_updates_staff_update on public.platform_updates;
drop policy if exists platform_updates_staff_delete on public.platform_updates;
create policy platform_updates_select on public.platform_updates
  for select to authenticated
  using ((status = 'published' and (select public.user_is_platform_leader())) or (select coalesce(public.is_godmode_admin(), false)));
create policy platform_updates_staff_insert on public.platform_updates
  for insert to authenticated
  with check ((select coalesce(public.is_godmode_admin(), false)));
create policy platform_updates_staff_update on public.platform_updates
  for update to authenticated
  using ((select coalesce(public.is_godmode_admin(), false)))
  with check ((select coalesce(public.is_godmode_admin(), false)));
create policy platform_updates_staff_delete on public.platform_updates
  for delete to authenticated
  using ((select coalesce(public.is_godmode_admin(), false)));

drop policy if exists platform_update_reads_select_own on public.platform_update_reads;
drop policy if exists platform_update_reads_insert_own on public.platform_update_reads;
drop policy if exists platform_update_reads_update_own on public.platform_update_reads;
create policy platform_update_reads_select_own on public.platform_update_reads
  for select to authenticated
  using (user_id = (select auth.uid()) and (select public.user_can_read_platform_updates()));
create policy platform_update_reads_insert_own on public.platform_update_reads
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and (select public.user_can_read_platform_updates())
    and exists (select 1 from public.platform_updates u where u.id = update_id)
  );
create policy platform_update_reads_update_own on public.platform_update_reads
  for update to authenticated
  using (user_id = (select auth.uid()) and (select public.user_can_read_platform_updates()))
  with check (user_id = (select auth.uid()) and (select public.user_can_read_platform_updates()));

do $$
declare
  t text;
begin
  foreach t in array array['platform_updates', 'platform_update_reads'] loop
    execute format('drop policy if exists public_demo_viewer_no_insert on public.%I', t);
    execute format('drop policy if exists public_demo_viewer_no_update on public.%I', t);
    execute format('drop policy if exists public_demo_viewer_no_delete on public.%I', t);
    execute format('create policy public_demo_viewer_no_insert on public.%I as restrictive for insert to authenticated with check (not (select public.is_public_demo_viewer()))', t);
    execute format('create policy public_demo_viewer_no_update on public.%I as restrictive for update to authenticated using (not (select public.is_public_demo_viewer())) with check (not (select public.is_public_demo_viewer()))', t);
    execute format('create policy public_demo_viewer_no_delete on public.%I as restrictive for delete to authenticated using (not (select public.is_public_demo_viewer()))', t);
    execute format('drop trigger if exists zz_public_demo_viewer_guard on public.%I', t);
    execute format('create trigger zz_public_demo_viewer_guard before insert or update or delete on public.%I for each statement execute function public.guard_public_demo_viewer_writes()', t);
  end loop;
end;
$$;

-- Reader writes. Security invoker, so the RLS above and the demo guard still decide; posts the caller can't
-- see are silently skipped (mark/dismiss) or rejected by the insert policy (helpful).
create or replace function public.mark_platform_updates_read(p_update_ids uuid[])
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_count integer;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  insert into public.platform_update_reads (update_id, user_id)
  select u.id, auth.uid() from public.platform_updates u
   where u.id = any(coalesce(p_update_ids, '{}')) and u.status = 'published'
  on conflict (update_id, user_id) do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.dismiss_platform_update_spotlights(p_update_ids uuid[])
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_count integer;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  insert into public.platform_update_reads (update_id, user_id, dismissed_spotlight_at)
  select u.id, auth.uid(), now() from public.platform_updates u
   where u.id = any(coalesce(p_update_ids, '{}')) and u.status = 'published'
  on conflict (update_id, user_id) do update
    set dismissed_spotlight_at = coalesce(platform_update_reads.dismissed_spotlight_at, excluded.dismissed_spotlight_at);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.set_platform_update_helpful(p_update_id uuid, p_helpful boolean)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  insert into public.platform_update_reads (update_id, user_id, is_helpful)
  values (p_update_id, auth.uid(), coalesce(p_helpful, false))
  on conflict (update_id, user_id) do update set is_helpful = excluded.is_helpful;
  return (select u.helpful_count from public.platform_updates u where u.id = p_update_id);
end;
$$;

revoke execute on function public.mark_platform_updates_read(uuid[]) from public, anon;
revoke execute on function public.dismiss_platform_update_spotlights(uuid[]) from public, anon;
revoke execute on function public.set_platform_update_helpful(uuid, boolean) from public, anon;
grant execute on function public.mark_platform_updates_read(uuid[]) to authenticated, service_role;
grant execute on function public.dismiss_platform_update_spotlights(uuid[]) to authenticated, service_role;
grant execute on function public.set_platform_update_helpful(uuid, boolean) to authenticated, service_role;

revoke execute on function public.user_is_platform_leader() from public, anon;
revoke execute on function public.user_can_read_platform_updates() from public, anon;
grant execute on function public.user_is_platform_leader() to authenticated, service_role;
grant execute on function public.user_can_read_platform_updates() to authenticated, service_role;

-- Launch posts: published, quiet badge (no login popup), fixed ids so a replay never duplicates them.
insert into public.platform_updates (id, title, summary_bullets, category, delivery_mode, status, is_pinned, cta_label, cta_target, published_at)
values
  ('7a3e0c51-0b1d-4c6e-9f10-000000000001', 'My Gameplan: your daily execution cockpit',
   '["Producers land on a live pace ring for today, this week and this month.", "Today''s Playbook names the next best action and skips office holidays when pacing.", "Leaders flip the producer switcher to preview any desk before a 1-on-1."]'::jsonb,
   'new_feature', 'quiet_badge', 'published', true, 'Open Gameplan', 'tab:gameplan', '2026-12-18 08:00:00-08'),
  ('7a3e0c51-0b1d-4c6e-9f10-000000000002', 'Commissions: Issued vs. Pending audit toggle',
   '["Switch Team Commissions between All, Issued and Pending to see what is paid and what is still waiting.", "Mark a policy Issued, Withdrawn or Declined right on the statement row, with a one-tap revert.", "Every change runs through the same pipeline rules, so the Scoreboard and Data Ledger stay in sync."]'::jsonb,
   'workflow_upgrade', 'quiet_badge', 'published', false, 'Open Team Commissions', 'tab:commission', '2026-12-18 07:59:00-08'),
  ('7a3e0c51-0b1d-4c6e-9f10-000000000003', 'Google Review Asks: pivots, funnel and nightly recap',
   '["Review Asks now appear in Data Ledger pivots next to the rest of your activity.", "Weekly Rank adds a Review Ask step to the team funnel.", "The End-of-Day Brief email totals Review Asks by teammate every evening."]'::jsonb,
   'reporting_email', 'quiet_badge', 'published', false, 'Open Weekly Rank', 'tab:weekly', '2026-12-18 07:58:00-08'),
  ('7a3e0c51-0b1d-4c6e-9f10-000000000004', 'Scheduled IPS Appointments: hot button and leaderboard',
   '["Book an IPS appointment from the Team Scoreboard hot button in a couple of taps.", "IPS Production ranks the team by appointments booked or by appointment date.", "Appointments stay inside your agency and follow Registered Rep access."]'::jsonb,
   'new_feature', 'quiet_badge', 'published', false, 'Open IPS Production', 'tab:ips', '2026-12-18 07:57:00-08')
on conflict (id) do nothing;
