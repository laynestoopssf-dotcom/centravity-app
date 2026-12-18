// Phase 17 (verify:phase17): leadership-only What's New bulletin board + Spotlight login ping.
// Replays 20261218020000 twice into a production-shaped PGlite schema, then drives platform_updates /
// platform_update_reads and the three reader RPCs as real `authenticated` users: owner, admin, manager (allowed),
// producer, service, bookkeeper, custom role, archived manager (blocked), the public demo viewer (read-only) and
// Centravity staff (full CRUD). Also covers the pure helpers in utils/platformUpdates.ts and the UI wiring
// (sidebar placement + gate, tab deep link, Spotlight suppression for the demo).
import { register } from "node:module";
import { PGlite } from "@electric-sql/pglite";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

register(
  "data:text/javascript," +
    encodeURIComponent(
      `export async function resolve(s, c, next) { try { return await next(s, c); } catch (e) { if (s.startsWith(".") && !s.endsWith(".ts")) return next(s + ".ts", c); throw e; } }`
    )
);
const APP = path.resolve(fileURLToPath(import.meta.url), "../../..");
const src = (f: string) => fs.readFileSync(`${APP}/${f}`, "utf8");
const pu = await import(`${APP}/utils/platformUpdates.ts`);
const demoMode = await import(`${APP}/utils/publicDemoMode.ts`);

let pass = 0, fail = 0;
const ok = (cond: boolean, label: string, extra = "") => {
  if (cond) pass++; else fail++;
  console.log(`${cond ? "  PASS" : "  FAIL"}  ${label}${extra ? `  (${extra})` : ""}`);
};
const eq = (a: unknown, b: unknown, label: string) => {
  const A = JSON.stringify(a), B = JSON.stringify(b);
  ok(A === B, label, A === B ? "" : `got ${A}, want ${B}`);
};

const fnFrom = (file: string, name: string) => {
  const s = src(`supabase/migrations/${file}`);
  const all = [...s.matchAll(new RegExp(`create or replace function public\\.${name}\\(.*?\\n\\$\\$;`, "gs"))];
  if (!all.length) throw new Error(`${name} not found in ${file}`);
  return all[all.length - 1][0];
};
const DEMO_MIG = "20261217010000_public_signup_waitlist_and_demo.sql";
const MIG_FILE = "supabase/migrations/20261218020000_platform_updates_whats_new.sql";
const M = src(MIG_FILE);

const id = (prefix: string, n: number) => `${prefix}000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const STOOPS = id("a1", 1), WAGNER = id("a2", 1), DEMO = "a523642c-4a0a-479a-b2eb-e37864b9626f";
const U = {
  owner: id("b1", 1), admin: id("b1", 2), manager: id("b1", 3), producer: id("b1", 4), service: id("b1", 5), bookkeeper: id("b1", 6),
  custom: id("b1", 7), archived: id("b1", 8),
  wagnerOwner: id("b2", 1), staff: id("b2", 9),
  demoOwner: id("b4", 1), demoViewer: id("b4", 2),
};
const PEOPLE: [keyof typeof U, string, string, boolean][] = [
  ["owner", STOOPS, "owner", false], ["admin", STOOPS, "admin", false], ["manager", STOOPS, "manager", false],
  ["producer", STOOPS, "producer", false], ["service", STOOPS, "service", false], ["bookkeeper", STOOPS, "bookkeeper", false],
  ["custom", STOOPS, "ops_lead", false], ["archived", STOOPS, "manager", true],
  ["wagnerOwner", WAGNER, "owner", false], ["staff", WAGNER, "producer", false],
  ["demoOwner", DEMO, "owner", false], ["demoViewer", DEMO, "manager", false],
];
const SEED = [1, 2, 3, 4].map((n) => `7a3e0c51-0b1d-4c6e-9f10-00000000000${n}`);

// ===================================================================================================
console.log("\nSchema (PGlite, production-shaped; demo guard lifted from its live migration)");
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated; create role service_role bypassrls;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid
  $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;
  create table auth.users(id uuid primary key);
  create table public.agencies(id uuid primary key, name text);
  create table public.profiles(id uuid primary key, agency_id uuid not null references public.agencies(id), first_name text, role text not null, is_archived boolean default false);
  create table public.public_demo_viewers(user_id uuid primary key references auth.users(id), agency_id uuid not null references public.agencies(id));
  -- Live is_godmode_admin() checks a staff email allowlist; here staff is one fixed uid (deliberately a producer seat).
  create function public.is_godmode_admin() returns boolean language sql stable as $$ select auth.uid() = '${U.staff}'::uuid $$;
  ${fnFrom(DEMO_MIG, "is_public_demo_viewer")}
  ${fnFrom(DEMO_MIG, "guard_public_demo_viewer_writes")}
  grant usage on schema public to anon, authenticated, service_role;
  grant all on all tables in schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  grant execute on function public.is_godmode_admin() to anon, authenticated, service_role;
  alter table public.profiles enable row level security;
  create policy profiles_read on public.profiles for select using (true);

  insert into public.agencies(id, name) values ('${STOOPS}', 'Stoops'), ('${WAGNER}', 'Wagner'), ('${DEMO}', 'Demo');
`);
for (const [key, agency, role, archived] of PEOPLE) {
  await db.exec(`insert into auth.users(id) values ('${U[key]}');
    insert into public.profiles(id, agency_id, first_name, role, is_archived) values ('${U[key]}', '${agency}', '${key}', '${role}', ${archived});`);
}
await db.exec(`insert into public.public_demo_viewers(user_id, agency_id) values ('${U.demoViewer}', '${DEMO}');`);

const errTag = (e: unknown) => {
  const err = e as { code?: string; message?: string };
  return `E:${err.code}${/DEMO_READ_ONLY/.test(err.message || "") ? ":DEMO_READ_ONLY" : ""}`;
};
const claims = (uid: string | null, role: string) =>
  `set local role ${role}; select set_config('request.jwt.claim.sub', '${uid ?? ""}', true); select set_config('request.jwt.claims', '${uid ? JSON.stringify({ sub: uid, role }) : ""}', true);`;
async function as(uid: string | null, sql: string, role: "authenticated" | "anon" = "authenticated"): Promise<unknown> {
  await db.exec("begin");
  try {
    await db.exec(claims(uid, role));
    const r = await db.query<Record<string, unknown>>(sql);
    await db.exec("commit");
    return r.rows[0] ? Object.values(r.rows[0])[0] : r.affectedRows;
  } catch (e) {
    await db.exec("rollback");
    return errTag(e);
  }
}
async function probe(uid: string | null, sql: string, role: "authenticated" | "anon" = "authenticated"): Promise<unknown> {
  await db.exec("begin");
  try {
    await db.exec(claims(uid, role));
    const r = await db.query<Record<string, unknown>>(sql);
    return r.rows[0] ? Object.values(r.rows[0])[0] : r.affectedRows;
  } catch (e) {
    return errTag(e);
  } finally {
    await db.exec("rollback");
  }
}
const sys = async (sql: string) => (await db.query<Record<string, unknown>>(sql)).rows;
const countPosts = "select count(*)::int from public.platform_updates";
const arr = (ids: string[]) => `array[${ids.map((i) => `'${i}'::uuid`).join(",")}]::uuid[]`;

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 1: migration 20261218020000 + launch seed");
const snapshot = async () => (await db.query<{ s: string }>(`
  select string_agg(x, E'\\n' order by x) s from (
    select 'pol '||tablename||'.'||policyname||' '||cmd||' '||permissive||' '||coalesce(qual,'')||' '||coalesce(with_check,'') x from pg_policies where schemaname='public'
    union all select 'trg '||tgname||' '||pg_get_triggerdef(oid) from pg_trigger where not tgisinternal
    union all select 'con '||conname||' '||pg_get_constraintdef(oid) from pg_constraint where connamespace='public'::regnamespace
    union all select 'fn '||p.proname||'('||pg_get_function_identity_arguments(p.oid)||') '||md5(p.prosrc)||' '||coalesce(array_to_string(p.proacl, ','), '') from pg_proc p where p.pronamespace='public'::regnamespace
    union all select 'row '||id||' '||title||' '||status||' '||delivery_mode from public.platform_updates) t`)).rows[0].s;
let applied = true;
try {
  await db.exec("begin;\n" + M + "\ncommit;");
} catch (e) {
  applied = false;
  console.log("    migration error:", (e as Error).message);
  await db.exec("rollback");
}
ok(applied, "migration applies cleanly");
const snap1 = await snapshot();
await db.exec("begin;\n" + M + "\ncommit;");
ok(snap1 === (await snapshot()), "replays (idempotent): policies, triggers, constraints, functions, grants and seed rows identical after a 2nd pass");

const seed = await sys(`select id, title, summary_bullets, category, delivery_mode, status, is_pinned, cta_label, cta_target, helpful_count, published_at from public.platform_updates order by id`);
eq(seed.map((r) => r.id), SEED, "exactly the 4 launch posts are seeded, once");
ok(seed.every((r) => r.status === "published" && r.delivery_mode === "quiet_badge"), "every launch post is published + quiet_badge (zero login popups)");
eq(seed.filter((r) => r.is_pinned).map((r) => r.id), [SEED[0]], "only My Gameplan is pinned");
eq(seed.map((r) => r.cta_target), ["tab:gameplan", "tab:commission", "tab:weekly", "tab:ips"], "launch CTAs: Gameplan, Team Commissions, Weekly Rank, IPS Production");
eq(seed.map((r) => r.category), ["new_feature", "workflow_upgrade", "reporting_email", "new_feature"], "launch categories");
ok(seed.every((r) => r.published_at !== null && r.helpful_count === 0), "launch posts have published_at and start at 0 helpful");
ok(seed.every((r) => pu.validateDraft(pu.draftFromUpdate(r)) === null), "launch posts pass the composer's own validation");
ok(seed.every((r) => pu.resolveCtaTarget(r.cta_target as string) !== null), "launch CTA targets resolve in CTA_TARGETS");
ok(/on conflict \(id\) do nothing/.test(M), "seed is keyed on fixed ids (on conflict do nothing)");
eq((await sys(`select relname::text r from pg_class where relname in ('platform_updates','platform_update_reads') and relrowsecurity order by 1`)).map((r) => r.r),
  ["platform_update_reads", "platform_updates"], "RLS enabled on both tables");

// A staff draft so visibility of drafts can be checked per role.
const DRAFT = id("e1", 1);
eq(await as(U.staff, `insert into public.platform_updates(id, title, summary_bullets, category) values ('${DRAFT}', 'Coming soon', '["One","Two"]', 'announcement')`), 1,
  "staff inserts a draft");

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 2: who can see posts (6 role boundaries + edge cases)");
const visible: [keyof typeof U | "anon", number | string, string][] = [
  ["owner", 4, "owner sees the 4 published posts (no drafts)"],
  ["admin", 4, "admin sees the 4 published posts"],
  ["manager", 4, "manager sees the 4 published posts"],
  ["producer", 0, "producer gets 0 rows"],
  ["service", 0, "service gets 0 rows"],
  ["bookkeeper", 0, "bookkeeper gets 0 rows"],
  ["custom", 0, "custom role (ops_lead) gets 0 rows"],
  ["archived", 0, "archived manager gets 0 rows"],
  ["demoViewer", 4, "public demo viewer can read the published posts"],
  ["staff", 5, "Centravity staff sees published + drafts (even on a producer seat)"],
];
for (const [who, want, label] of visible) eq(await as(who === "anon" ? null : U[who], countPosts), want, label);
eq(await as(null, countPosts, "anon"), "E:42501", "anon has no table access");
eq(await as(null, "select public.mark_platform_updates_read(array[]::uuid[])", "anon"), "E:42501", "anon can't call the reader RPCs");

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 3: per-reader state (reads, Helpful, Spotlight dismissal)");
eq(await as(U.owner, `select public.mark_platform_updates_read(${arr([SEED[0], SEED[1], DRAFT])})`), 2, "owner marks 2 published posts read (draft id silently skipped)");
eq(await as(U.owner, `select public.mark_platform_updates_read(${arr([SEED[0]])})`), 0, "marking again is a no-op");
eq(await as(U.owner, "select count(*)::int from public.platform_update_reads"), 2, "owner sees their 2 read rows");
eq(await as(U.manager, `select public.mark_platform_updates_read(${arr([SEED[0]])})`), 1, "manager marks a post read");
eq(await as(U.admin, `select public.mark_platform_updates_read(${arr([SEED[2]])})`), 1, "admin marks a post read");
eq(await as(U.owner, "select count(*)::int from public.platform_update_reads"), 2, "owner still sees only their own rows (not the manager's)");
eq(await as(U.manager, `select count(*)::int from public.platform_update_reads where user_id <> '${U.manager}'`), 0, "manager can't see teammates' read rows");

for (const who of ["producer", "service", "bookkeeper", "custom", "archived"] as const) {
  eq(await probe(U[who], `select public.mark_platform_updates_read(${arr(SEED)})`), 0, `${who}: mark-read RPC writes nothing`);
  eq(await probe(U[who], `insert into public.platform_update_reads(update_id, user_id) values ('${SEED[0]}', '${U[who]}')`), "E:42501", `${who}: direct read-row insert rejected`);
  eq(await probe(U[who], `select public.set_platform_update_helpful('${SEED[0]}', true)`), "E:42501", `${who}: Helpful rejected`);
  eq(await as(U[who], "select count(*)::int from public.platform_update_reads"), 0, `${who}: sees 0 read rows`);
}

eq(await probe(U.owner, `insert into public.platform_update_reads(update_id, user_id) values ('${SEED[3]}', '${U.manager}')`), "E:42501", "owner can't write a read row for someone else");
eq(await probe(U.owner, `update public.platform_update_reads set user_id = '${U.manager}' where user_id = '${U.owner}'`), "E:42501", "read rows can't be re-assigned (no UPDATE grant on user_id)");
eq(await probe(U.owner, `update public.platform_update_reads set update_id = '${SEED[3]}' where user_id = '${U.owner}'`), "E:42501", "read rows can't be re-pointed to another post");
eq(await probe(U.owner, `insert into public.platform_update_reads(update_id, user_id) values ('${DRAFT}', '${U.owner}')`), "E:42501", "owner can't record a read on a draft it can't see");

eq(await as(U.owner, `select public.set_platform_update_helpful('${SEED[0]}', true)`), 1, "Stoops owner marks Helpful (count 1)");
eq(await as(U.wagnerOwner, `select public.set_platform_update_helpful('${SEED[0]}', true)`), 2, "Wagner owner marks Helpful (count 2, cross-agency)");
eq(await as(U.manager, `select helpful_count from public.platform_updates where id = '${SEED[0]}'`), 2, "manager sees the aggregate helpful_count");
eq(await as(U.owner, `select count(*)::int from public.platform_update_reads where update_id = '${SEED[0]}'`), 1, "but only their own read row behind it (Wagner's stays private)");
eq(await as(U.wagnerOwner, `select public.set_platform_update_helpful('${SEED[0]}', false)`), 1, "un-marking Helpful recounts (1)");
eq(await as(U.wagnerOwner, `select public.set_platform_update_helpful('${SEED[0]}', false)`), 1, "un-marking twice stays at 1");
eq(await probe(U.owner, `update public.platform_updates set helpful_count = 99 where id = '${SEED[0]}'`), 0, "owner can't edit helpful_count (no UPDATE rows)");
await as(U.staff, `update public.platform_updates set helpful_count = 99 where id = '${SEED[0]}'`);
eq((await sys(`select helpful_count from public.platform_updates where id = '${SEED[0]}'`))[0].helpful_count, 1, "even staff can't overwrite helpful_count (trigger-owned)");
const before = (await sys(`select updated_at from public.platform_updates where id = '${SEED[0]}'`))[0].updated_at;
await as(U.admin, `select public.set_platform_update_helpful('${SEED[0]}', true)`);
eq((await sys(`select updated_at from public.platform_updates where id = '${SEED[0]}'`))[0].updated_at, before, "a Helpful vote doesn't bump the post's updated_at");

// Spotlight: staff publishes a ping; dismissal persists per reader and keeps its first timestamp.
const PING = id("e1", 2);
eq(await as(U.staff, `insert into public.platform_updates(id, title, summary_bullets, category, delivery_mode, status) values ('${PING}', 'Big launch', '["A","B"]', 'announcement', 'spotlight_ping', 'published')`), 1,
  "staff publishes a Spotlight Ping");
eq(await as(U.owner, `select count(*)::int from public.platform_updates where delivery_mode = 'spotlight_ping' and status = 'published'`), 1, "owner can see the ping");
eq(await as(U.owner, `select public.dismiss_platform_update_spotlights(${arr([PING])})`), 1, "owner clicks Got It (dismissal persisted)");
const firstDismiss = await as(U.owner, `select dismissed_spotlight_at::text from public.platform_update_reads where update_id = '${PING}'`);
ok(typeof firstDismiss === "string", "dismissed_spotlight_at is set");
await new Promise((r) => setTimeout(r, 15));
await as(U.owner, `select public.dismiss_platform_update_spotlights(${arr([PING])})`);
eq(await as(U.owner, `select dismissed_spotlight_at::text from public.platform_update_reads where update_id = '${PING}'`), firstDismiss, "re-dismissing keeps the first timestamp");
eq(await as(U.manager, `select count(*)::int from public.platform_update_reads where update_id = '${PING}' and dismissed_spotlight_at is not null`), 0,
  "the owner's dismissal doesn't dismiss it for the manager");
eq(await as(U.producer, `select public.dismiss_platform_update_spotlights(${arr([PING])})`), 0, "producer dismissal writes nothing");

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 4: public demo viewer is read-only");
eq(await probe(U.demoViewer, `select public.mark_platform_updates_read(${arr([SEED[0]])})`), "E:42501:DEMO_READ_ONLY", "demo viewer: mark-read blocked (DEMO_READ_ONLY)");
eq(await probe(U.demoViewer, `select public.set_platform_update_helpful('${SEED[0]}', true)`), "E:42501:DEMO_READ_ONLY", "demo viewer: Helpful blocked");
eq(await probe(U.demoViewer, `select public.dismiss_platform_update_spotlights(${arr([PING])})`), "E:42501:DEMO_READ_ONLY", "demo viewer: Spotlight dismissal blocked");
eq(await probe(U.demoViewer, `insert into public.platform_update_reads(update_id, user_id) values ('${SEED[0]}', '${U.demoViewer}')`), "E:42501:DEMO_READ_ONLY", "demo viewer: direct insert blocked");
eq(await probe(U.demoViewer, `insert into public.platform_updates(title, summary_bullets, category) values ('x', '["a","b"]', 'announcement')`), "E:42501:DEMO_READ_ONLY", "demo viewer: can't post");
eq(await as(U.demoViewer, "select count(*)::int from public.platform_update_reads"), 0, "demo viewer has 0 persisted read rows");
eq((await sys(`select count(*)::int n from pg_policies where tablename in ('platform_updates','platform_update_reads') and policyname like 'public_demo_viewer_no_%' and permissive = 'RESTRICTIVE'`))[0].n, 6,
  "restrictive demo insert/update/delete policies on both tables");
eq((await sys(`select count(*)::int n from pg_trigger where tgname = 'zz_public_demo_viewer_guard' and tgrelid in ('public.platform_updates'::regclass, 'public.platform_update_reads'::regclass)`))[0].n, 2,
  "DEMO_READ_ONLY statement trigger on both tables");
ok(pu.shouldShowSpotlight({ eligible: true, demo: true, pending: 3 }) === false, "Spotlight modal never shows on the demo, even with pending pings");

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 5: staff CRUD; everyone else is read-only on posts");
const NEW = id("e1", 3);
eq(await as(U.staff, `insert into public.platform_updates(id, title, summary_bullets, category, cta_label, cta_target, helpful_count, created_by)
  values ('${NEW}', 'Fresh', '["One","Two","Three"]', 'workflow_upgrade', 'Open Ledger', 'tab:ledger', 50, null)`), 1, "staff: create");
const created = (await sys(`select status, published_at, helpful_count, created_by from public.platform_updates where id = '${NEW}'`))[0];
eq([created.status, created.published_at, created.helpful_count, created.created_by], ["draft", null, 0, U.staff], "new post defaults: draft, unpublished, helpful 0, created_by = author");
eq(await as(U.staff, `update public.platform_updates set status = 'published', is_pinned = true where id = '${NEW}'`), 1, "staff: publish + pin");
ok((await sys(`select published_at from public.platform_updates where id = '${NEW}'`))[0].published_at !== null, "publishing stamps published_at");
eq(await as(U.owner, `select count(*)::int from public.platform_updates where id = '${NEW}'`), 1, "owner now sees it");
const upd0 = (await sys(`select updated_at from public.platform_updates where id = '${NEW}'`))[0].updated_at as Date;
await new Promise((r) => setTimeout(r, 15));
eq(await as(U.staff, `update public.platform_updates set title = 'Fresh, edited' where id = '${NEW}'`), 1, "staff: edit");
ok(((await sys(`select updated_at from public.platform_updates where id = '${NEW}'`))[0].updated_at as Date) > upd0, "a content edit bumps updated_at");
await as(U.owner, `select public.mark_platform_updates_read(${arr([NEW])})`);
eq(await as(U.staff, `delete from public.platform_updates where id = '${NEW}'`), 1, "staff: delete");
eq((await sys(`select count(*)::int n from public.platform_update_reads where update_id = '${NEW}'`))[0].n, 0, "deleting a post cascades its read rows");

for (const who of ["owner", "admin", "manager", "producer", "service", "bookkeeper"] as const) {
  eq(await probe(U[who], `insert into public.platform_updates(title, summary_bullets, category) values ('x', '["a","b"]', 'announcement')`), "E:42501", `${who}: can't create posts`);
  eq(await probe(U[who], `update public.platform_updates set title = 'hijack' where id = '${SEED[1]}'`), 0, `${who}: can't edit posts`);
  eq(await probe(U[who], `delete from public.platform_updates where id = '${SEED[1]}'`), 0, `${who}: can't delete posts`);
}

const bad: [string, string][] = [
  [`'["only one"]'`, "1 bullet"],
  [`'["1","2","3","4","5"]'`, "5 bullets"],
  [`'["ok", 7]'`, "a non-string bullet"],
  [`'["ok", "   "]'`, "a blank bullet"],
  [`'{"a":"b"}'`, "bullets as an object"],
];
for (const [bullets, label] of bad) {
  eq(await probe(U.staff, `insert into public.platform_updates(title, summary_bullets, category) values ('t', ${bullets}, 'announcement')`), "E:23514", `constraint rejects ${label}`);
}
const badRow: [string, string][] = [
  [`'t', '["a","b"]', 'promo', null, null, 'quiet_badge', 'draft'`, "an unknown category"],
  [`'t', '["a","b"]', 'announcement', 'Go', null, 'quiet_badge', 'draft'`, "a CTA label without a target"],
  [`'t', '["a","b"]', 'announcement', 'Go', 'https://example.com', 'quiet_badge', 'draft'`, "an external CTA target"],
  [`'t', '["a","b"]', 'announcement', null, null, 'popup', 'draft'`, "an unknown delivery mode"],
  [`'t', '["a","b"]', 'announcement', null, null, 'quiet_badge', 'live'`, "an unknown status"],
  [`'   ', '["a","b"]', 'announcement', null, null, 'quiet_badge', 'draft'`, "a blank title"],
];
for (const [values, label] of badRow) {
  eq(await probe(U.staff, `insert into public.platform_updates(title, summary_bullets, category, cta_label, cta_target, delivery_mode, status) values (${values})`), "E:23514", `constraint rejects ${label}`);
}

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 6: pure helpers (utils/platformUpdates.ts)");
for (const [role, want] of [["owner", true], ["admin", true], ["manager", true], ["producer", false], ["service", false], ["bookkeeper", false], ["ops_lead", false], [null, false]] as const) {
  eq(pu.canViewWhatsNew(role, false), want, `canViewWhatsNew(${role})`);
}
eq(pu.canViewWhatsNew("producer", true), true, "canViewWhatsNew: staff on any seat");

const post = (o: Record<string, unknown>) => ({ id: "x", title: "t", summary_bullets: ["a", "b"], category: "new_feature", delivery_mode: "quiet_badge", status: "published",
  is_pinned: false, cta_label: null, cta_target: null, helpful_count: 0, published_at: "2026-12-10T00:00:00Z", created_at: "2026-12-10T00:00:00Z", ...o });
const posts = [
  post({ id: "a", published_at: "2026-12-01T00:00:00Z" }),
  post({ id: "b", published_at: "2026-12-05T00:00:00Z", category: "announcement" }),
  post({ id: "c", is_pinned: true, published_at: "2026-11-01T00:00:00Z" }),
  post({ id: "d", status: "draft", published_at: null, delivery_mode: "spotlight_ping" }),
  post({ id: "e", delivery_mode: "spotlight_ping", published_at: "2026-12-06T00:00:00Z" }),
  post({ id: "f", delivery_mode: "spotlight_ping", published_at: "2026-12-07T00:00:00Z" }),
];
eq(pu.sortUpdates(posts).map((p: { id: string }) => p.id), ["c", "d", "f", "e", "b", "a"], "sortUpdates: pinned first, then newest");
eq(pu.filterUpdates(posts, "announcement").map((p: { id: string }) => p.id), ["b"], "filterUpdates by category");
eq(pu.filterUpdates(posts, "all").length, 6, "filterUpdates: All Updates");
const reads = { a: { update_id: "a", read_at: "x", dismissed_spotlight_at: null, is_helpful: false }, f: { update_id: "f", read_at: "x", dismissed_spotlight_at: "y", is_helpful: false } };
eq(pu.unreadCount(posts, {}), 5, "unreadCount ignores drafts");
eq(pu.unreadCount(posts, reads), 3, "unreadCount subtracts read posts");
eq(pu.pendingSpotlights(posts, reads).map((p: { id: string }) => p.id), ["e"], "pendingSpotlights: published pings not yet dismissed (no drafts, no quiet badges)");
eq(pu.pendingSpotlights(posts, { e: { ...reads.a, update_id: "e" } }).map((p: { id: string }) => p.id), ["f", "e"], "a read-but-undismissed ping still pops");
eq(pu.shouldShowSpotlight({ eligible: true, demo: false, pending: 1 }), true, "Spotlight shows for eligible leadership with a pending ping");
eq(pu.shouldShowSpotlight({ eligible: false, demo: false, pending: 1 }), false, "Spotlight never shows for non-leadership");
eq(pu.shouldShowSpotlight({ eligible: true, demo: false, pending: 0 }), false, "Spotlight stays closed with nothing pending");

const draft = { ...pu.EMPTY_DRAFT, title: "  Hello  ", summary_bullets: [" one ", "two", "  "], cta_label: " Go ", cta_target: "tab:weekly" };
eq(pu.validateDraft(draft), null, "validateDraft accepts a trimmed 2-bullet draft");
eq(pu.draftToRow(draft), { title: "Hello", summary_bullets: ["one", "two"], category: "new_feature", delivery_mode: "quiet_badge", status: "draft", is_pinned: false, cta_label: "Go", cta_target: "tab:weekly" },
  "draftToRow trims and drops blank bullets");
eq(pu.validateDraft({ ...draft, summary_bullets: ["one"] }), "Use 2 to 4 summary bullets.", "validateDraft: too few bullets");
eq(pu.validateDraft({ ...draft, cta_target: "" }), "A button needs both a label and a destination.", "validateDraft: label without destination");
eq(pu.validateDraft({ ...draft, cta_target: "tab:nope" }), "Pick a destination from the list.", "validateDraft: unknown destination");
eq(pu.validateDraft({ ...draft, title: " " }), "Add a title.", "validateDraft: blank title");
eq(pu.draftPreview(pu.EMPTY_DRAFT).title, "Untitled update", "draftPreview fills an empty title");

const settingsUnion = src("components/SettingsTab.tsx").match(/activeSettingsSection, setActiveSettingsSection\] = useState<([^>]+)>/)?.[1] ?? "";
ok(pu.CTA_TARGETS.filter((t: { settingsSection?: string }) => t.settingsSection).every((t: { settingsSection: string }) => settingsUnion.includes(`'${t.settingsSection}'`)),
  "every settings CTA target is a real SettingsTab section");
const tabIds = src("components/dashboard/DashboardShellContext.tsx");
ok(pu.CTA_TARGETS.every((t: { tab: string }) => tabIds.includes(`"${t.tab}"`)), "every CTA target is a real dashboard tab id");
ok(pu.CTA_TARGETS.every((t: { value: string }) => /^(tab|settings):[a-z_]+$/.test(t.value)), "every CTA target matches the DB check pattern");
eq(pu.resolveCtaTarget("javascript:alert(1)"), null, "resolveCtaTarget rejects anything outside the catalog");

const store = new Map<string, string>();
const fake = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
eq(pu.loadDemoReads(fake), {}, "demo reads start empty");
const demoReads = pu.withRead({}, ["a", "b"], "2026-12-18T00:00:00Z");
pu.saveDemoReads(fake, demoReads);
eq(Object.keys(pu.loadDemoReads(fake)), ["a", "b"], "demo reads round-trip through sessionStorage");
store.set(pu.DEMO_READS_KEY, "{not json");
eq(pu.loadDemoReads(fake), {}, "corrupt demo storage falls back to empty");
eq(pu.withRead(demoReads, ["a"], "later", { is_helpful: true }).a, { update_id: "a", read_at: "2026-12-18T00:00:00Z", dismissed_spotlight_at: null, is_helpful: true },
  "withRead keeps the first read_at when toggling Helpful");
for (const fn of ["mark_platform_updates_read", "set_platform_update_helpful", "dismiss_platform_update_spotlights"]) {
  eq(demoMode.isBlockedDemoRequest("POST", `https://x.supabase.co/rest/v1/rpc/${fn}`), true, `demo client answers ${fn} locally (0 DB writes)`);
}

// ---------------------------------------------------------------------------------------------------
console.log("\nPART 7: UI wiring");
const sidebar = src("components/dashboard/DashboardSidebar.tsx");
const iCommunity = sidebar.indexOf("Community Board\n"), iWhatsNew = sidebar.indexOf("What&apos;s New\n"), iTraining = sidebar.indexOf("Training Videos\n");
ok(iCommunity > 0 && iCommunity < iWhatsNew && iWhatsNew < iTraining, "sidebar: What's New sits between Community Board and Training Videos");
ok(/\{canViewWhatsNew && \(\s*<button\s+onClick=\{\(\) => goToTab\("whatsnew"\)\}/.test(sidebar), "sidebar: link gated on canViewWhatsNew");
ok(/whatsNewUnread > 0 && \(\s*<span className="[^"]*bg-emerald-500/.test(sidebar), "sidebar: emerald unread-count pill");
ok(/case "whatsnew": return p\.canViewWhatsNew;/.test(sidebar), "?tab=whatsnew deep link uses the same gate");
ok(/if \(p\.isBookkeeper\) return tab === "commission" \|\| tab === "profile";/.test(sidebar), "bookkeeper deep links stay limited to Commissions / Profile");
ok(src("utils/gameplanMath.ts").includes(`"whatsnew"`), "whatsnew is a recognised dashboard tab id");
const layout = src("app/dashboard/layout.tsx");
ok(/canViewWhatsNew: !isBookkeeper && canViewWhatsNew\(profileRow\.role, isStaff\)/.test(layout), "layout derives canViewWhatsNew from role + staff");
ok(/demoUser: isPublicDemoUser\(user\)/.test(layout) && /<WhatsNewProvider[\s\S]*demoUser=\{!!shell\?\.demoUser\}/.test(layout), "layout passes the demo flag to the provider");
const ctx = src("components/whatsnew/WhatsNewContext.tsx");
ok(/const demo = demoUser \|\| demoMode;/.test(ctx), "provider treats /demo mode and the demo login as demo");
ok(/shouldShowSpotlight\(\{ eligible: enabled, demo, pending: pending\.length \}\)/.test(ctx) && /pathname === "\/dashboard"/.test(ctx), "Spotlight gated on eligibility, demo and the dashboard route");
ok(/if \(demo\) \{\s*readMap = loadDemoReads/.test(ctx) && (ctx.match(/if \(demo\) return;/g) ?? []).length >= 2, "demo reads/Helpful stay in sessionStorage (RPCs skipped)");
ok(/ids\.length === 0 \|\| demo\) return;/.test(ctx), "demo never calls the Spotlight dismissal RPC");
const tab = src("components/whatsnew/WhatsNewTab.tsx");
ok(/\{isStaff && editing && \(/.test(tab) && /\{isStaff && \(\s*<button[\s\S]*?New Post/.test(tab), "composer + New Post only for staff");
ok(/ctx\.canOpenCta\(u\)/.test(tab), "CTAs hidden when the reader can't open the destination tab");
ok(src("components/whatsnew/WhatsNewComposer.tsx").includes("Preview Login Modal"), "composer has Preview Login Modal");
ok(/activeTab === 'whatsnew' && !isBookkeeper && <WhatsNewTab/.test(src("app/dashboard/page.tsx")), "page renders the What's New tab");

console.log(`\n${fail === 0 ? "OK" : "FAILED"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
