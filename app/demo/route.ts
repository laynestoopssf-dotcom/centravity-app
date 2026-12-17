import { NextResponse, type NextRequest } from "next/server";
import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "../../utils/supabaseEnv";
import { supabaseAdmin } from "../actions/supabaseAdmin";
import { PUBLIC_DEMO_VIEWER_EMAIL, findPublicDemoViewerId } from "../actions/publicDemo";
import { clientIp, createRateLimiter } from "../../utils/demoRateLimit";

// =============================================================================
// GET /demo — one click into the live Evergreen Demo Agency, read-only.
// -----------------------------------------------------------------------------
//   * Already the demo viewer            -> /dashboard
//   * Signed in as a real user           -> /demo/switch (keep your session, or switch), unless ?force=1
//   * Otherwise                          -> sign the viewer in here, server-side, and redirect to /dashboard
// The viewer has no password anywhere: a one-time magic-link token is minted with the service role and
// verified right here, so the session cookies are written onto the redirect. Each sign-in first re-asserts
// the viewer's email, app_metadata flag and zero MFA factors, so nothing a visitor changes sticks.
// The Jordan Price demo-manager login is a different user and is untouched.
// =============================================================================

const limiter = createRateLimiter({ max: 10, windowMs: 10 * 60_000 });

type PendingCookie = { name: string; value: string; options: CookieOptions };

async function healViewer(userId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin.auth.admin.getUserById(userId);
  if (error || !data?.user) {
    console.error("[demo] viewer auth user missing", error?.message);
    return false;
  }
  const user = data.user;
  const needsEmail = (user.email || "").toLowerCase() !== PUBLIC_DEMO_VIEWER_EMAIL || !user.email_confirmed_at;
  const needsFlag = user.app_metadata?.public_demo_viewer !== true;
  if (needsEmail || needsFlag || user.new_email) {
    const { error: updateError } = await supabaseAdmin.auth.admin.updateUserById(userId, {
      email: PUBLIC_DEMO_VIEWER_EMAIL,
      email_confirm: true,
      app_metadata: { ...(user.app_metadata || {}), public_demo_viewer: true },
    });
    if (updateError) {
      console.error("[demo] viewer heal failed", updateError.message);
      return false;
    }
  }
  for (const factor of user.factors || []) {
    const { error: factorError } = await supabaseAdmin.auth.admin.mfa.deleteFactor({ id: factor.id, userId });
    if (factorError) console.error("[demo] viewer MFA factor removal failed", factorError.message);
  }
  return true;
}

export async function GET(request: NextRequest) {
  const force = request.nextUrl.searchParams.get("force") === "1";
  const pending: PendingCookie[] = [];
  const supabase = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list) => {
        pending.push(...list);
      },
    },
  });

  const go = (path: string) => {
    const response = NextResponse.redirect(new URL(path, request.url), 303);
    for (const c of pending) response.cookies.set(c.name, c.value, c.options);
    response.headers.set("Cache-Control", "no-store");
    return response;
  };

  try {
    const viewerId = await findPublicDemoViewerId();
    if (!viewerId) return go("/?demo=unavailable");

    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (user?.id === viewerId) return go("/dashboard");
    if (user && !force) return go("/demo/switch");

    const limit = limiter.take(clientIp(request.headers));
    if (!limit.ok) return go(`/demo/switch?limited=${limit.retryAfterSeconds}`);

    if (!(await healViewer(viewerId))) return go("/?demo=unavailable");

    const { data: link, error: linkError } = await supabaseAdmin.auth.admin.generateLink({ type: "magiclink", email: PUBLIC_DEMO_VIEWER_EMAIL });
    const tokenHash = link?.properties?.hashed_token;
    if (linkError || !tokenHash) {
      console.error("[demo] could not mint a sign-in token", linkError?.message);
      return go("/?demo=unavailable");
    }
    const { error: verifyError } = await supabase.auth.verifyOtp({ type: "magiclink", token_hash: tokenHash });
    if (verifyError) {
      console.error("[demo] sign-in failed", verifyError.message);
      return go("/?demo=unavailable");
    }
    return go("/dashboard");
  } catch (err: unknown) {
    console.error("[demo] failed", err);
    return go("/?demo=unavailable");
  }
}
