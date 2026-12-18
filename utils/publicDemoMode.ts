// =============================================================================
// Client-side half of the public read-only demo (GET /demo). Postgres is the real boundary (restrictive
// policies + DEMO_READ_ONLY triggers, migration 20261217010000); this module only makes the demo feel
// friendly: write requests never leave the browser, the banner shows a "start your trial" toast instead,
// and sign-out stays local so one visitor can't end every other visitor's demo session.
//
// The viewer is recognized from its session: GET /demo and scripts/seed_public_demo_viewer.ts set
// app_metadata.public_demo_viewer, which users can't edit.
// =============================================================================

export const PUBLIC_DEMO_BLOCKED_EVENT = "centravity:public-demo-blocked";
export const DEMO_READ_ONLY_CODE = "DEMO_READ_ONLY";
export const DEMO_READ_ONLY_TOAST = "This live demo is read-only. Start your free 60-day trial to save changes for your own agency.";

let demoMode = false;
const listeners = new Set<() => void>();

export function isPublicDemoMode(): boolean {
  return demoMode;
}

export function setPublicDemoMode(value: boolean): void {
  if (demoMode === value) return;
  demoMode = value;
  listeners.forEach((listener) => listener());
}

export function subscribePublicDemoMode(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function isPublicDemoUser(user: { app_metadata?: Record<string, unknown> | null } | null | undefined): boolean {
  return user?.app_metadata?.public_demo_viewer === true;
}

/**
 * The agency roster plus the signed-in user (owner-level and manager logins aren't always part of their own
 * team read), except the public demo viewer: a synthetic login that never appears on rosters, standings,
 * leaderboards or switchers. Its profile row is already hidden from everyone else by RLS
 * (profiles_hide_public_demo_viewers); this keeps the viewer from re-adding itself.
 */
export function rosterWithViewer<T extends { id: string }>(team: readonly T[] | null | undefined, viewer: T | null | undefined, demo: boolean): T[] {
  const list = [...(team || [])];
  if (!viewer) return list;
  if (demo) return list.filter((m) => m.id !== viewer.id);
  return list.some((m) => m.id === viewer.id) ? list : [...list, viewer];
}

let lastNotice = 0;
/** Asks the demo banner to show the read-only toast (at most one every 2.5 s). */
export function notifyDemoBlocked(): void {
  if (typeof window === "undefined") return;
  const now = Date.now();
  if (now - lastNotice < 2500) return;
  lastNotice = now;
  window.dispatchEvent(new CustomEvent(PUBLIC_DEMO_BLOCKED_EVENT));
}

// SECURITY DEFINER RPCs that write. Everything else under /rest/v1/rpc is a read (scoreboards, hashing for
// search, get_beta2_availability) or is harmless for the viewer (refresh_demo_agency,
// ensure_my_agency_encryption_key) and must keep working.
const MUTATING_RPCS = new Set([
  "deploy_annual_business_plan",
  "dismiss_platform_update_spotlights",
  "ips_create_account",
  "ips_set_account_status",
  "ips_set_monthly_contribution",
  "mark_platform_updates_read",
  "register_agency_owner",
  "register_agency_producer",
  "set_platform_update_helpful",
  "set_profile_iar_authorized",
  "set_profile_registered_rep",
  "force_profile_setup",
  "submit_waitlist_signup",
]);

function requestPath(url: string): { path: string; search: URLSearchParams } | null {
  try {
    const parsed = new URL(url, "http://localhost");
    return { path: parsed.pathname, search: parsed.searchParams };
  } catch {
    return null;
  }
}

/** Would this Supabase request change data or credentials? (Only consulted in demo mode.) */
export function isBlockedDemoRequest(method: string, url: string): boolean {
  const m = method.toUpperCase();
  const read = m === "GET" || m === "HEAD" || m === "OPTIONS";
  const parsed = requestPath(url);
  if (!parsed) return false;
  const { path } = parsed;
  if (path.startsWith("/rest/v1/rpc/")) {
    const fn = decodeURIComponent(path.slice("/rest/v1/rpc/".length));
    return MUTATING_RPCS.has(fn) || fn.startsWith("admin_");
  }
  if (path.startsWith("/rest/v1/")) return !read;
  if (path.startsWith("/storage/v1/")) return !read;
  if (path === "/auth/v1/user") return m === "PUT";
  if (path.startsWith("/auth/v1/factors")) return !read;
  return false;
}

/** A sign-out that would revoke every session of the shared viewer login. */
export function isGlobalLogout(method: string, url: string): boolean {
  const parsed = requestPath(url);
  return !!parsed && method.toUpperCase() === "POST" && parsed.path === "/auth/v1/logout" && parsed.search.get("scope") !== "local";
}

function blockedResponse(url: string): Response {
  const path = requestPath(url)?.path || "";
  const body = path.startsWith("/auth/v1/")
    ? { code: 403, error_code: DEMO_READ_ONLY_CODE, msg: DEMO_READ_ONLY_TOAST }
    : path.startsWith("/storage/v1/")
      ? { statusCode: "403", error: DEMO_READ_ONLY_CODE, message: DEMO_READ_ONLY_TOAST }
      : { code: DEMO_READ_ONLY_CODE, message: DEMO_READ_ONLY_TOAST, details: null, hint: null };
  return new Response(JSON.stringify(body), { status: 403, headers: { "Content-Type": "application/json" } });
}

/** fetch for the browser Supabase client: in demo mode, writes are answered locally with DEMO_READ_ONLY. */
export function demoAwareFetch(base?: typeof fetch): typeof fetch {
  return (input: RequestInfo | URL, init?: RequestInit) => {
    const send = base ?? fetch;
    if (!demoMode) return send(input, init);
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method || (typeof input === "object" && "method" in input ? input.method : "GET");
    if (isGlobalLogout(method, url)) return Promise.resolve(new Response(null, { status: 204 }));
    if (isBlockedDemoRequest(method, url)) {
      notifyDemoBlocked();
      return Promise.resolve(blockedResponse(url));
    }
    return send(input, init);
  };
}

/** Sign-out options: the shared demo login only ever signs out this browser. */
export function signOutOptions(): { scope: "local" } | undefined {
  return demoMode ? { scope: "local" } : undefined;
}
