// =============================================================================
// Creates (or repairs) the public read-only demo login behind GET /demo. Idempotent.
//
//   npm run seed:demo-viewer -- --yes
//
// Needs migration 20261217010000 applied first. Creates the auth user
// PUBLIC_DEMO_VIEWER_EMAIL (default public.demo@centravitydemo.invalid) with a random password that is never
// stored or printed (GET /demo signs in with a one-time magic-link token instead), flags it with
// app_metadata.public_demo_viewer, then calls link_public_demo_viewer() to give it a zero-target manager
// profile on the Evergreen Demo Agency and register it as read-only. The Jordan Price demo-manager login is
// not touched.
//
// Like seed_demo_agency.ts, this does not import app/actions/supabaseAdmin.ts ("server-only" throws under tsx).
// =============================================================================
import { randomBytes } from "node:crypto";
import { createClient, type User } from "@supabase/supabase-js";

function normalizeSupabaseUrl(raw: string): string {
  let url = (raw || "").trim().replace(/['"]/g, "");
  url = url.replace(/\/rest\/v1\/?$/, "");
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  return url.replace(/\/+$/, "");
}

const SUPABASE_URL = normalizeSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL || "");
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const EMAIL = (process.env.PUBLIC_DEMO_VIEWER_EMAIL || "public.demo@centravitydemo.invalid").trim().toLowerCase();

if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
  console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY. Run via `npm run seed:demo-viewer` (loads .env.local).");
  process.exit(1);
}
if (!process.argv.includes("--yes")) {
  console.error(`This writes an auth user + profile to ${new URL(SUPABASE_URL).host}. Re-run with --yes to proceed.`);
  process.exit(1);
}

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

async function findUserByEmail(email: string): Promise<User | null> {
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    const match = data.users.find((u) => (u.email || "").toLowerCase() === email);
    if (match) return match;
    if (data.users.length < 200) return null;
  }
  return null;
}

async function main() {
  let user = await findUserByEmail(EMAIL);
  if (!user) {
    const { data, error } = await admin.auth.admin.createUser({
      email: EMAIL,
      password: randomBytes(32).toString("base64url"),
      email_confirm: true,
      app_metadata: { public_demo_viewer: true },
      user_metadata: { first_name: "Demo", last_name: "Visitor" },
    });
    if (error || !data.user) throw error || new Error("createUser returned no user");
    user = data.user;
    console.log(`Created auth user ${user.id}`);
  } else {
    const { error } = await admin.auth.admin.updateUserById(user.id, {
      email_confirm: true,
      app_metadata: { ...(user.app_metadata || {}), public_demo_viewer: true },
    });
    if (error) throw error;
    console.log(`Auth user already exists: ${user.id}`);
  }

  const { data: linked, error: linkError } = await admin.rpc("link_public_demo_viewer", { p_user_id: user.id });
  if (linkError) throw linkError;
  console.log("Linked to the Evergreen Demo Agency:", JSON.stringify(linked));
}

main().catch((err: unknown) => {
  console.error("seed_public_demo_viewer failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
