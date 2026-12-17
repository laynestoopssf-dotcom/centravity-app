import "server-only";
import { supabaseAdmin } from "./supabaseAdmin";

// =============================================================================
// The public read-only demo login (GET /demo). Postgres already denies it every write
// (migration 20261217010000); these helpers keep it away from everything that costs money or reaches
// real people: AI calls, email / invites, Stripe Checkout and Portal, and admin auth changes.
// =============================================================================

export const DEMO_READ_ONLY = "DEMO_READ_ONLY";
export const DEMO_READ_ONLY_MESSAGE =
  "You're exploring the read-only live demo. Start your free 60-day trial to use this with your own agency.";

export const PUBLIC_DEMO_VIEWER_EMAIL = (process.env.PUBLIC_DEMO_VIEWER_EMAIL || "public.demo@centravitydemo.invalid").trim().toLowerCase();

// Before the migration is applied there is no registry table; that is not worth an error log per request.
const MISSING_TABLE = new Set(["PGRST205", "42P01"]);

/** The registered viewer's auth user id (null when it hasn't been seeded or the migration isn't applied). */
export async function findPublicDemoViewerId(): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from("public_demo_viewers")
    .select("user_id")
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) {
    if (!MISSING_TABLE.has(error.code ?? "")) console.error("[publicDemo] viewer lookup failed", error.message);
    return null;
  }
  return (data?.user_id as string | undefined) ?? null;
}

/** True for the public demo login: the canonical demo email, or any user in the viewer registry. */
export async function isPublicDemoViewer(user: { id: string; email?: string | null } | null | undefined): Promise<boolean> {
  if (!user?.id) return false;
  if ((user.email || "").trim().toLowerCase() === PUBLIC_DEMO_VIEWER_EMAIL) return true;
  const { data, error } = await supabaseAdmin.from("public_demo_viewers").select("user_id").eq("user_id", user.id).maybeSingle();
  if (error) {
    if (!MISSING_TABLE.has(error.code ?? "")) console.error("[publicDemo] viewer check failed", error.message);
    return false;
  }
  return !!data;
}

/** Shape most server actions return: { success: false, error, code }. */
export function demoReadOnlyResult() {
  return { success: false as const, error: DEMO_READ_ONLY_MESSAGE, code: DEMO_READ_ONLY };
}
