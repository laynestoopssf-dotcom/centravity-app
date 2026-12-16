import { NextResponse, type NextRequest } from "next/server";
import { appOrigins } from "../../../actions/actionSafety";
import { handleCheckoutRequest } from "../../../actions/stripeAdmin";

// =============================================================================
// POST /api/stripe/create-checkout
// -----------------------------------------------------------------------------
// Kept for callers of the original Beta Conversion Gate endpoint. It no longer
// has its own pricing rule: it's the same handleCheckoutRequest core as
// /api/stripe/checkout and the Settings Server Action, so the Beta 1.0 $50
// price can't be reached through it and every checkout goes through the
// Beta 2.0 seat reservation.
// =============================================================================

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const { result, status } = await handleCheckoutRequest(body, [...appOrigins(), request.nextUrl.origin]);
    return NextResponse.json(result, { status });
  } catch (err: unknown) {
    console.error("[api/stripe/create-checkout] failed", err);
    return NextResponse.json({ success: false, code: "FAILED", error: "Couldn't start checkout. Please try again or contact support." }, { status: 500 });
  }
}
