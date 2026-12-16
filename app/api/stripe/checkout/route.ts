import { NextResponse, type NextRequest } from "next/server";
import { appOrigins } from "../../../actions/actionSafety";
import { handleCheckoutRequest } from "../../../actions/stripeAdmin";

// =============================================================================
// POST /api/stripe/checkout
// -----------------------------------------------------------------------------
// A plain HTTP wrapper around the exact same handleCheckoutRequest core used
// by app/actions/billing.ts's Server Action (the primary path the dashboard's
// own Settings/Billing UI calls) — this route exists for any non-Server-Action
// caller, e.g. a mobile client or an external integration. Both paths funnel
// through stripeAdmin.ts, so the owner-only rule, the cohort / seat-cap
// decision and the server-side price allowlist live in exactly one place.
// Any client-supplied price is rejected unless it's in that allowlist.
//
// Not a webhook — no signature verification needed here since the caller is
// authenticating as a real logged-in user via their own Supabase access
// token, not Stripe. Contrast with /api/stripe/webhook, which is the
// opposite: no user session at all, verified purely by Stripe's signature.
// =============================================================================

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const { result, status } = await handleCheckoutRequest(body, [...appOrigins(), request.nextUrl.origin]);
    return NextResponse.json(result, { status });
  } catch (err: unknown) {
    console.error("[api/stripe/checkout] failed", err);
    return NextResponse.json({ success: false, code: "FAILED", error: "Couldn't start checkout. Please try again or contact support." }, { status: 500 });
  }
}
