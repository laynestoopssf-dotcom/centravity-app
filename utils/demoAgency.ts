// Centravity Demo Agency (Jordan Price's sign-in). The database is the authority: public.refresh_demo_agency()
// (migration 20261208010000) hard-checks this exact id and no-ops for every other agency, so this constant only
// decides whether the browser bothers to call it.
import type { SupabaseClient } from "@supabase/supabase-js";

export const DEMO_AGENCY_ID = "a523642c-4a0a-479a-b2eb-e37864b9626f";

export const isDemoAgency = (agencyId: string | null | undefined): boolean => agencyId === DEMO_AGENCY_ID;

/** Browser-side spacing between top-up calls; the RPC also throttles server-side. */
export const DEMO_REFRESH_INTERVAL_MS = 10 * 60_000;

const STORAGE_KEY = "centravity:demo-refresh-at";

/**
 * Tops the Demo Agency's rolling sample data up to "now" before the dashboard loads. The refresh is
 * deterministic per calendar day, so repeat calls never inflate the numbers. Never throws and gives up after
 * `timeoutMs` so a slow database can't hold the dashboard boot.
 */
export async function refreshDemoAgency(client: SupabaseClient, { timeoutMs = 4000 }: { timeoutMs?: number } = {}): Promise<void> {
  try {
    const last = Number(window.sessionStorage.getItem(STORAGE_KEY) || 0);
    if (Date.now() - last < DEMO_REFRESH_INTERVAL_MS) return;
    window.sessionStorage.setItem(STORAGE_KEY, String(Date.now()));
  } catch {
    // Storage unavailable (private mode): fall through and let the server throttle.
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const call = Promise.resolve(client.rpc("refresh_demo_agency")).then(({ error }) => {
      if (error) console.warn("[Demo] refresh_demo_agency failed", error.message);
    });
    await Promise.race([call, new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs); })]);
  } catch (err) {
    console.warn("[Demo] refresh_demo_agency failed", err);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
